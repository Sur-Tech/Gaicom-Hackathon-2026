// Amicable runs the business: staff & supplier contacts, emails and calls only through Amicable
// (logged, with Twilio call status), the legal/compliance guardrail, guided setup, repeating
// past actions, more dashboard control, and the cleaned-up tool library.
import { afterEach, describe, expect, it } from "vitest";
import { makeEnv, register, restaurant, scriptedClient, text, toolUse, lastToolResults, type Env } from "./helpers";
import { Assistant, LEGAL_CATEGORIES } from "../server/ai/assistant";
import { Mailer, type SendFn } from "../server/mailer";
import { Caller } from "../server/caller";
import { twilioSignature, validTwilioSignature } from "../server/outbound";
import { resolveDay, setupGaps } from "../server/ai/setup";
import { TOOLS } from "../shared/platform";
import { zonedToEpoch } from "../shared/time";

type Plan = (said: string) => { name: string; input: unknown } | null;

/** Amicable with a scripted model: `plan` picks the tool for each owner message; tool results are recorded. */
async function amicable(plan: Plan, opts: { mailer?: Mailer; caller?: Caller } = {}) {
  const results: Record<string, unknown>[] = [];
  const systems: string[] = [];
  const m = scriptedClient((req) => {
    systems.push(req.system);
    const done = lastToolResults(req.messages);
    if (done) {
      results.push(...done);
      return text("Done.");
    }
    const call = plan(String(req.messages[req.messages.length - 1].content));
    return call ? toolUse(call) : text("Hey.");
  });
  const env = await makeEnv({ client: m.client, mailer: opts.mailer, caller: opts.caller });
  const r = await restaurant(env.s, "Slice Spot");
  const a = new Assistant(env.s);
  let sid: string | null = null;
  const say = async (t: string, mode: "text" | "voice" = "voice") => {
    const out = await a.chat(r.user.id, "Sam Rivera", r.business.id, sid, t, mode);
    sid = out.sessionId;
    return out;
  };
  const last = () => results[results.length - 1];
  return { ...env, ...r, bid: r.business.id, a, say, results, last, systems };
}

const okMailer = (sent: Parameters<SendFn>[0][]) => new Mailer("owner@slice.example", async (mail) => { sent.push(mail); return { messageId: `m${sent.length}` }; });
function fakeTwilio() {
  const calls: URLSearchParams[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    calls.push(new URLSearchParams(String(init.body)));
    return new Response(JSON.stringify({ sid: `CA${calls.length}`, status: "queued" }), { status: 201 });
  }) as unknown as typeof fetch;
  return { calls, caller: new Caller({ sid: "AC1", token: "tok-123", from: "+15550000000" }, fetchFn, "https://amicable.test") };
}

describe("tool library", () => {
  it("has no placeholder tools left: everything in it works today", () => {
    expect(TOOLS.filter((t) => t.availability !== "built").map((t) => t.id)).toEqual([]);
    for (const gone of ["inventory", "payments", "staff_schedule", "automations", "campaigns", "email_inbox", "job_tracker"]) {
      expect(TOOLS.some((t) => t.id === gone)).toBe(false);
    }
    // The reply writer lives in the Inbox now; emails are sent by Amicable.
    expect(TOOLS.find((t) => t.id === "email_assistant")?.route).toBe("/app/inbox");
  });
});

describe("staff & supplier contacts", () => {
  it("can be added, edited, searched and removed over the API, only inside one business", async () => {
    const { app } = await makeEnv();
    const one = await register(app, { email: "one@x.example", business: { name: "One Pizza", categories: ["restaurant"], timezone: "America/New_York" } });
    const two = await register(app, { email: "two@x.example", business: { name: "Two Salon", categories: ["beauty"], timezone: "America/New_York" } });
    const add = await app.inject({ method: "POST", url: `/api/b/${one.bid}/contacts`, cookies: one.cookies, payload: { kind: "supplier", name: "Jersey Dairy", role: "cheese supplier", email: "Orders@JerseyDairy.example", phone: null, notes: "Delivers Tue/Fri" } });
    expect(add.statusCode).toBe(201);
    const c = add.json();
    expect(c.email).toBe("orders@jerseydairy.example");
    expect((await app.inject({ method: "POST", url: `/api/b/${one.bid}/contacts`, cookies: one.cookies, payload: { kind: "staff", name: "Bad", email: "nope" } })).statusCode).toBe(400);

    const put = await app.inject({ method: "PUT", url: `/api/b/${one.bid}/contacts/${c.id}`, cookies: one.cookies, payload: { phone: "(973) 555-0101" } });
    expect(put.json()).toMatchObject({ name: "Jersey Dairy", phone: "(973) 555-0101", role: "cheese supplier" });
    expect((await app.inject({ url: `/api/b/${one.bid}/contacts?q=cheese`, cookies: one.cookies })).json().map((x: { name: string }) => x.name)).toEqual(["Jersey Dairy"]);

    // Another business can't see or touch it.
    expect((await app.inject({ url: `/api/b/${two.bid}/contacts`, cookies: two.cookies })).json()).toEqual([]);
    expect((await app.inject({ method: "DELETE", url: `/api/b/${two.bid}/contacts/${c.id}`, cookies: two.cookies })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/b/${one.bid}/contacts`, cookies: two.cookies })).statusCode).toBe(404);

    expect((await app.inject({ method: "DELETE", url: `/api/b/${one.bid}/contacts/${c.id}`, cookies: one.cookies })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/b/${one.bid}/contacts`, cookies: one.cookies })).json()).toEqual([]);
  });

  it("finds people the way owners refer to them: by name, or by role (\"our cheese supplier\")", async () => {
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const bid = r.business.id;
    env.s.contacts.create(bid, { kind: "supplier", name: "Jersey Dairy", role: "cheese supplier", email: "orders@jerseydairy.example" });
    env.s.contacts.create(bid, { kind: "supplier", name: "Garden State Mills", role: "flour vendor", phone: "973-555-0177" });
    env.s.contacts.create(bid, { kind: "staff", name: "Sarah Kim", role: "shift manager", email: "sarah@slice.example" });
    expect(env.s.contacts.find(bid, "our cheese supplier")[0]?.name).toBe("Jersey Dairy");
    expect(env.s.contacts.find(bid, "the flour vendor")[0]?.name).toBe("Garden State Mills");
    expect(env.s.contacts.find(bid, "Sarah")[0]?.name).toBe("Sarah Kim");
    expect(env.s.contacts.find(bid, "flour vendor", { need: "email" })).toEqual([]);
    expect(env.s.contacts.find(bid, "plumber")).toEqual([]);
  });

  it("Amicable saves and updates contacts the owner tells it about", async () => {
    const env = await amicable((t) => {
      if (/sarah is/i.test(t)) return { name: "save_contact", input: { name: "Sarah Kim", kind: "staff", role: "shift manager", phone: null, email: "sarah@slice.example", notes: null } };
      if (/her number/i.test(t)) return { name: "save_contact", input: { name: "sarah kim", kind: "staff", role: null, phone: "973-555-0123", email: null, notes: null } };
      return null;
    });
    await env.say("Sarah is our shift manager, sarah@slice.example", "text");
    expect(env.last()).toMatchObject({ ok: true, updated: false });
    await env.say("her number is 973-555-0123", "text");
    expect(env.last()).toMatchObject({ ok: true, updated: true });
    expect(env.s.contacts.list(env.bid)).toMatchObject([{ name: "Sarah Kim", role: "shift manager", email: "sarah@slice.example", phone: "973-555-0123" }]);
  });
});

describe("emails and calls go through Amicable, by name or role, and are logged", () => {
  it("emails a supplier by role, logs the full email, and can repeat it for another vendor", async () => {
    const sent: Parameters<SendFn>[0][] = [];
    const env = await amicable((t) => {
      if (/^email our cheese/i.test(t)) return { name: "send_email", input: { to: "our cheese supplier", subject: "Delivery check", body: "Hi team,\n\nCan you confirm tomorrow's delivery?" } };
      if (/same follow-up/i.test(t)) return { name: "find_past_actions", input: { kind: "email", match: "delivery", on_date: null, weekday: null } };
      if (/^send it to the flour/i.test(t)) return { name: "send_email", input: { to: "flour vendor", subject: "Delivery check", body: "Hi team,\n\nCan you confirm tomorrow's delivery?" } };
      return null;
    }, { mailer: okMailer(sent) });
    env.s.contacts.create(env.bid, { kind: "supplier", name: "Jersey Dairy", role: "cheese supplier", email: "orders@jerseydairy.example" });
    env.s.contacts.create(env.bid, { kind: "supplier", name: "Garden State Mills", role: "flour vendor", email: "hello@gsmills.example" });

    const ask = await env.say("Email our cheese supplier to confirm tomorrow's delivery");
    expect(ask.reply).toMatch(/Here's the email to Jersey Dairy/);
    expect(sent).toHaveLength(0);
    expect((await env.say("yes")).reply).toBe("Sent. Jersey Dairy has it.");
    expect(sent[0].to).toBe("orders@jerseydairy.example");

    const log = env.s.outbound.list(env.bid);
    expect(log).toMatchObject([{ channel: "email", to: "orders@jerseydairy.example", toName: "Jersey Dairy", subject: "Delivery check", status: "sent", providerId: "m1" }]);
    expect(log[0].body).toContain("confirm tomorrow's delivery");

    await env.say("Do that same follow-up for our flour vendor", "text");
    expect(env.last()).toMatchObject({ ok: true, found: [{ to: "orders@jerseydairy.example", subject: "Delivery check" }] });
    await env.say("send it to the flour vendor");
    await env.say("yes");
    expect(sent.map((x) => x.to)).toEqual(["orders@jerseydairy.example", "hello@gsmills.example"]);
  });

  it("calls a contact by role with Twilio status updates, and the signed webhook records the outcome", async () => {
    const tw = fakeTwilio();
    const env = await amicable((t) => (/call our cheese/i.test(t) ? { name: "make_call", input: { to: "cheese supplier", message: "Hi, this is Slice Spot confirming tomorrow's delivery.", template: null, order_number: null, late_minutes: null } } : null), { caller: tw.caller });
    env.s.contacts.create(env.bid, { kind: "supplier", name: "Jersey Dairy", role: "cheese supplier", phone: "(973) 555-0101" });

    expect((await env.say("Hey Amicable, call our cheese supplier to confirm tomorrow's delivery")).reply).toMatch(/I'll call Jersey Dairy at 973-555-0101/);
    expect(tw.calls).toHaveLength(0);
    await env.say("yes, dial");
    expect(tw.calls).toHaveLength(1);
    const statusUrl = `https://amicable.test/api/b/${env.bid}/hooks/twilio/call-status`;
    expect(tw.calls[0].get("To")).toBe("+19735550101");
    expect(tw.calls[0].get("StatusCallback")).toBe(statusUrl);
    expect(tw.calls[0].getAll("StatusCallbackEvent")).toEqual(["initiated", "ringing", "answered", "completed"]);
    expect(env.s.outbound.list(env.bid, { channel: "call" })).toMatchObject([{ to: "+19735550101", toName: "Jersey Dairy", status: "queued", providerId: "CA1", body: "Hi, this is Slice Spot confirming tomorrow's delivery." }]);

    const post = (params: Record<string, string>, sig: string | undefined, bid = env.bid) =>
      env.app.inject({
        method: "POST", url: `/api/b/${bid}/hooks/twilio/call-status`, payload: new URLSearchParams(params).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded", ...(sig ? { "x-twilio-signature": sig } : {}) },
      });
    const done = { CallSid: "CA1", CallStatus: "completed", CallDuration: "14", AccountSid: "AC1" };
    expect((await post(done, undefined)).statusCode).toBe(403);
    expect((await post(done, twilioSignature("wrong-token", statusUrl, done))).statusCode).toBe(403);
    expect((await post({ ...done, CallStatus: "busy" }, twilioSignature("tok-123", statusUrl, done))).statusCode).toBe(403); // tampered
    expect((await post(done, twilioSignature("tok-123", statusUrl, done))).statusCode).toBe(204);
    expect(env.s.outbound.list(env.bid, { channel: "call" })[0]).toMatchObject({ status: "completed", detail: "14 s" });

    // Another business can't update this business's call, even with a valid signature for its own URL.
    const other = await restaurant(env.s, "Other Place");
    const otherUrl = `https://amicable.test/api/b/${other.business.id}/hooks/twilio/call-status`;
    const fake = { ...done, CallStatus: "failed" };
    expect((await post(fake, twilioSignature("tok-123", otherUrl, fake), other.business.id)).statusCode).toBe(204);
    expect(env.s.outbound.list(env.bid, { channel: "call" })[0].status).toBe("completed");
  });

  it("names exactly which settings are missing when calling or email isn't connected", async () => {
    const saved = { ...process.env };
    try {
      for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_PHONE_NUMBER", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
      process.env.TWILIO_ACCOUNT_SID = "AC1";
      expect(Caller.missingEnv()).toEqual(["TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER (or TWILIO_PHONE_NUMBER)"]);
      expect(Caller.fromEnv().configured).toBe(false);
      process.env.TWILIO_AUTH_TOKEN = "t";
      process.env.TWILIO_PHONE_NUMBER = "+15550001111"; // the other common name works too
      process.env.VERCEL_PROJECT_PRODUCTION_URL = "amicable-theta.vercel.app";
      const c = Caller.fromEnv();
      expect(c.configured).toBe(true);
      expect(c.publicUrl).toBe("https://amicable-theta.vercel.app");
      expect(Mailer.missingEnv()).toEqual(["SMTP_HOST", "SMTP_USER", "SMTP_PASS"]);
    } finally {
      process.env = saved;
    }
  });

  it("Twilio signatures: valid only for the same token, URL and parameters", () => {
    const p = { CallSid: "CA9", CallStatus: "ringing" };
    const sig = twilioSignature("tok", "https://a.test/x", p);
    expect(validTwilioSignature("tok", "https://a.test/x", p, sig)).toBe(true);
    expect(validTwilioSignature("tok", "https://a.test/y", p, sig)).toBe(false);
    expect(validTwilioSignature("tok", "https://a.test/x", { ...p, CallStatus: "busy" }, sig)).toBe(false);
    expect(validTwilioSignature("tok", "https://a.test/x", p, undefined)).toBe(false);
  });
});

describe("legal / compliance guardrail", () => {
  const agreement = { doc_type: "agreement", instructions: "Catering service agreement with Riverside Church, $1,200, Dec 20." };

  it("never drafts a contract without an explicit yes to that exact request, and an earlier yes doesn't count", async () => {
    const env = await amicable((t) => (/agreement/i.test(t) ? { name: "draft_document", input: agreement } : null));
    env.s.platform.chooseTools(env.bid, ["doc_generator", "documents"], null);
    const spoken = await env.say("Write the catering agreement for Riverside Church");
    expect(spoken.reply).toMatch(/legal or compliance paperwork, so I need your OK for this exact change/);
    await env.say("Write the catering agreement for Riverside Church", "text");
    expect(env.last()).toMatchObject({ needs_confirmation: true, legal_permission_required: true });
    expect(env.s.docs.list(env.bid)).toHaveLength(0);

    // Changing the subject drops the request: a later "yes" plus the same ask starts over.
    await env.say("actually, how's today going?", "text");
    await env.say("yes, write the agreement", "text");
    expect(env.last()).toMatchObject({ needs_confirmation: true, legal_permission_required: true });
  });

  it("asks before changing a license or permit, but edits everyday documents directly", async () => {
    const env = await amicable((t) => {
      if (/permit/i.test(t)) return { name: "update_document", input: { query: "health permit", new_title: null, category: null, expires_on: "2027-06-30" } };
      if (/menu flyer/i.test(t)) return { name: "update_document", input: { query: "menu flyer", new_title: "Winter menu flyer", category: null, expires_on: null } };
      if (/delete the insurance/i.test(t)) return { name: "delete_document", input: { query: "insurance" } };
      return null;
    });
    env.s.platform.chooseTools(env.bid, ["documents"], null);
    const permit = env.s.docs.createGenerated(env.bid, { title: "Health permit", content: "Permit #44", category: "Licenses & Permits", docType: "other", aiDraft: false });
    env.s.docs.createGenerated(env.bid, { title: "Menu flyer", content: "Flyer", category: "Marketing", docType: "other", aiDraft: false });
    env.s.docs.createGenerated(env.bid, { title: "Liability insurance", content: "Policy", category: "Insurance", docType: "other", aiDraft: false });

    await env.say("Set the health permit to expire June 30 2027", "text");
    expect(env.last()).toMatchObject({ legal_permission_required: true });
    expect(env.s.docs.get(env.bid, permit.id).expiresAt).toBeNull();
    await env.say("yes");
    expect(env.s.docs.get(env.bid, permit.id).expiresAt).toBe(zonedToEpoch("2027-06-30", "23:59", "America/New_York"));

    await env.say("Rename the menu flyer to Winter menu flyer", "text");
    expect(env.last()).toMatchObject({ ok: true, updated: "Winter menu flyer" });

    await env.say("Delete the insurance document", "text");
    expect(env.last()).toMatchObject({ legal_permission_required: true });
    await env.say("no wait");
    expect(env.s.docs.list(env.bid).map((d) => d.title)).toContain("Liability insurance");
  });

  it("is written into Amicable's instructions", async () => {
    const env = await amicable(() => null);
    await env.say("hi", "text");
    expect(env.systems[0]).toMatch(/LEGAL GUARDRAIL/);
    expect(env.systems[0]).toMatch(/An earlier yes, a standing preference or "just handle it" never counts as permission/);
    expect([...LEGAL_CATEGORIES]).toEqual(["Contracts", "Licenses & Permits", "Insurance", "Tax"]);
  });
});

describe("guided setup", () => {
  it("lists what's missing, tells Amicable to offer it, and shrinks as things are saved", async () => {
    const env = await amicable((t) => (/how's today/i.test(t) ? { name: "business_overview", input: {} } : null));
    const keys = () => setupGaps(env.s, env.bid).map((g) => g.key);
    expect(keys()).toEqual(expect.arrayContaining(["staff", "suppliers", "business_details"]));
    await env.say("how's today going?", "text");
    expect(env.systems[0]).toMatch(/Still to set up for this business: Who works here\?/);
    expect((env.last().setup_missing as string[]).length).toBeGreaterThan(0);

    env.s.contacts.create(env.bid, { kind: "staff", name: "Sarah Kim", role: "manager" });
    env.s.contacts.create(env.bid, { kind: "supplier", name: "Jersey Dairy", email: "o@jd.example" });
    env.s.platform.updateBusiness(env.bid, { phone: "973-555-0100", email: "hi@slice.example", address: "1 Main St" });
    expect(keys()).toEqual(["contact_details"]); // Sarah has no phone or email yet
    env.s.contacts.update(env.bid, env.s.contacts.list(env.bid, { kind: "staff" })[0].id, { phone: "973-555-0123" });
    expect(keys()).toEqual([]);
  });

  it("saves business details the owner gives", async () => {
    const env = await amicable((t) => (/our number/i.test(t) ? { name: "update_business_profile", input: { phone: "973-555-0100", email: null, address: null, city: null, website: null, description: null } } : null));
    await env.say("our number is 973-555-0100", "text");
    expect(env.s.platform.getBusiness(env.bid).phone).toBe("973-555-0100");
  });
});

describe("repeating past actions", () => {
  it("finds last Friday's order with its items, so it can be placed again", async () => {
    const env = await amicable((t) => (/replicate last friday/i.test(t) ? { name: "find_past_actions", input: { kind: "order", match: null, on_date: null, weekday: "friday" } } : null));
    const orders = env.s.orders(env.bid);
    const menu = orders.getMenuOrNull()!;
    const pie = menu.items.find((x) => x.kind === "pizza")!;
    // "now" in tests is Fri 2026-12-04 18:00 New York; the previous Friday is Nov 27.
    env.setNow(zonedToEpoch("2026-11-27", "17:30", "America/New_York"));
    orders.createOrder({ source: "web", customerName: "Riverside Church", phone: null, notes: "Prep order", lines: [{ itemId: pie.id, size: "large", crust: null, extraToppings: [], quantity: 6, notes: null }], idempotencyKey: "k-friday-1" });
    env.setNow(zonedToEpoch("2026-12-04", "18:00", "America/New_York"));
    await env.say("Replicate last Friday's prep order", "text");
    expect(env.last()).toMatchObject({ ok: true, found: [{ customer: "Riverside Church", items: [{ item: pie.name, size: "large", quantity: 6 }] }] });
  });

  it("resolves 'last Friday' to the Friday before today", () => {
    const now = zonedToEpoch("2026-12-04", "18:00", "America/New_York"); // a Friday
    const d = resolveDay(now, "America/New_York", null, "friday")!;
    expect(d.from).toBe(zonedToEpoch("2026-11-27", "00:00", "America/New_York"));
    expect(d.to).toBe(zonedToEpoch("2026-11-28", "00:00", "America/New_York"));
    expect(resolveDay(now, "America/New_York", null, "someday")).toBeNull();
  });
});

describe("more dashboard control", () => {
  let env: Awaited<ReturnType<typeof amicable>>;
  afterEach(() => undefined);

  it("opens pages already filtered", async () => {
    env = await amicable((t) => {
      if (/customers named/i.test(t)) return { name: "navigate", input: { page: "customers", filter: "Garcia" } };
      if (/contracts/i.test(t)) return { name: "navigate", input: { page: "documents", filter: "contracts" } };
      if (/finished tasks/i.test(t)) return { name: "navigate", input: { page: "tasks", filter: "done" } };
      return null;
    });
    env.s.platform.chooseTools(env.bid, ["documents"], null);
    expect((await env.say("show customers named Garcia")).actions[0].link).toBe("/app/customers?q=Garcia");
    expect((await env.say("show me our contracts")).actions[0].link).toBe("/app/documents?category=Contracts");
    expect((await env.say("show finished tasks")).actions[0].link).toBe("/app/tasks?done=1");
  });

  it("moves and cancels appointments (cancelling asks first) and edits customers", async () => {
    env = await amicable((t) => {
      if (/move/i.test(t)) return { name: "update_appointment", input: { customer_name: "Dana", date: null, new_date: "2026-12-08", new_time: "15:00", cancel: false } };
      if (/cancel/i.test(t)) return { name: "update_appointment", input: { customer_name: "Dana", date: null, new_date: null, new_time: null, cancel: true } };
      if (/phone/i.test(t)) return { name: "update_customer", input: { customer: "Dana", new_name: null, phone: "973-555-0199", email: null, notes: null, lead_stage: null } };
      return null;
    });
    env.s.platform.chooseTools(env.bid, ["appointments"], null);
    const ws = env.s.workspace(env.bid);
    const appt = ws.createAppointment({ customerName: "Dana Lee", contact: null, service: "Tasting", startsAt: zonedToEpoch("2026-12-07", "11:00", "America/New_York"), durationMin: 45, notes: null, source: "manual" });
    ws.createCustomer({ name: "Dana Lee", phone: null, email: null, notes: null, stage: null, source: "manual" });

    await env.say("move Dana to Tuesday at 3", "text");
    const moved = ws.getAppointment(appt.id);
    expect(moved.startsAt).toBe(zonedToEpoch("2026-12-08", "15:00", "America/New_York"));
    expect(moved.endsAt - moved.startsAt).toBe(45 * 60_000);

    expect((await env.say("cancel Dana's tasting")).reply).toMatch(/Cancel Dana Lee's Tasting/);
    expect(ws.getAppointment(appt.id).status).toBe("booked");
    await env.say("yes");
    expect(ws.getAppointment(appt.id).status).toBe("cancelled");

    await env.say("Dana's phone is 973-555-0199", "text");
    expect(ws.listCustomers({ q: "Dana" })[0].phone).toBe("+19735550199");
  });
});

// Keep Env referenced for type-only import tools.
export type { Env };
