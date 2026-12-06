// Amicable's email (SMTP, optional) and phone calls (Twilio, optional): the draft is always
// shown first, nothing goes out without a clear yes, and both are logged.
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant, scriptedClient, text, toolUse, lastToolResults } from "./helpers";
import { Assistant } from "../server/ai/assistant";
import { Mailer, type SendFn } from "../server/mailer";

const EMAIL = { to: "Jersey Dairy", subject: "Reorder: 20 lb mozzarella", body: "Hi Jersey Dairy team,\n\nCould you send 20 pounds of whole-milk mozzarella with Friday's delivery?" };

async function setup(mailer: Mailer, plan: (t: string) => { name: string; input: unknown } | null) {
  const m = scriptedClient((req) => {
    if (lastToolResults(req.messages)) return text("ok");
    const call = plan(String(req.messages[req.messages.length - 1].content));
    return call ? toolUse(call) : text("Hey.");
  });
  const env = await makeEnv({ client: m.client, mailer });
  const r = await restaurant(env.s, "Slice Spot");
  env.s.workspace(r.business.id).createCustomer({ name: "Jersey Dairy", phone: null, email: "orders@jerseydairy.example", notes: "Supplier", stage: null, source: "manual" });
  const a = new Assistant(env.s);
  let sid: string | null = null;
  const say = async (t: string, mode: "text" | "voice" = "voice") => {
    const out = await a.chat(r.user.id, "Sam Rivera", r.business.id, sid, t, mode);
    sid = out.sessionId;
    return out;
  };
  return { ...env, ...r, say };
}

describe("send_email", () => {
  it("shows the draft, speaks one line, and sends only after yes", async () => {
    const sent: Parameters<SendFn>[0][] = [];
    const { say, s, business } = await setup(new Mailer("owner@slice.example", async (mail) => { sent.push(mail); return { messageId: "m1" }; }), (t) => (/mozzarella/i.test(t) ? { name: "send_email", input: EMAIL } : null));
    const first = await say("Email Jersey Dairy to reorder 20 pounds of mozzarella");
    expect(first.reply).toMatch(/^Here's the email to Jersey Dairy, about "Reorder: 20 lb mozzarella"\. Want me to send it\?/);
    expect(first.reply).toContain("```\nTo: Jersey Dairy <orders@jerseydairy.example>\nSubject: Reorder: 20 lb mozzarella");
    expect(sent).toHaveLength(0);

    const yes = await say("yes send it");
    expect(yes.reply).toBe("Sent. Jersey Dairy has it.");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "orders@jerseydairy.example", subject: "Reorder: 20 lb mozzarella", fromName: "Slice Spot" });
    const act = s.db.prepare("SELECT summary FROM activity WHERE business_id = ? AND summary LIKE 'Emailed%'").all(business.id) as { summary: string }[];
    expect(act.map((x) => x.summary)).toEqual(["Emailed Jersey Dairy: Reorder: 20 lb mozzarella"]);
  });

  it("adds the owner's sign-off, and a 'no' sends nothing", async () => {
    const sent: unknown[] = [];
    const { setPrefs } = await import("../server/ai/prefs");
    const env = await setup(new Mailer("o@x.example", async (mail) => { sent.push(mail); return {}; }), (t) => (/mozzarella/i.test(t) ? { name: "send_email", input: EMAIL } : null));
    setPrefs(env.s.db, env.business.id, { signOff: "Thanks,\nSam" });
    const first = await env.say("Email Jersey Dairy about the mozzarella");
    expect(first.reply).toContain("Thanks,\nSam");
    await env.say("no, hold on");
    expect(sent).toHaveLength(0);
  });

  it("without SMTP keys, still shows the draft and says email isn't connected", async () => {
    const { say } = await setup(new Mailer(null, null), (t) => (/mozzarella/i.test(t) ? { name: "send_email", input: EMAIL } : null));
    const out = await say("Email Jersey Dairy to reorder mozzarella", "text");
    expect(out.reply).toMatch(/I can't send it because SMTP_HOST, SMTP_USER, SMTP_PASS aren't set on the server/);
    expect(out.reply).toContain("Subject: Reorder: 20 lb mozzarella");
  });
});

describe("make_call", () => {
  const MSG = "Hi, this is Amicable calling for Slice Spot. Your catering order for 20 is confirmed for 6 PM.";
  const plan = (t: string) => (/call/i.test(t) ? { name: "make_call", input: { to: "(973) 555-0142", message: MSG } } : null);

  it("reads back the number and exact message, dials only after yes, and logs it", async () => {
    const calls: { url: string; body: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: String(init.body) });
      return new Response(JSON.stringify({ sid: "CA123", status: "queued" }), { status: 201 });
    }) as unknown as typeof fetch;
    const { Caller } = await import("../server/caller");
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text("ok") : plan(String(req.messages[req.messages.length - 1].content)) ? toolUse(plan("call")!) : text("Hey.")));
    const env = await makeEnv({ client: m.client, caller: new Caller({ sid: "AC1", token: "t", from: "+15550000000" }, fake) });
    const r = await restaurant(env.s, "Slice Spot");
    const a = new Assistant(env.s);
    const first = await a.chat(r.user.id, "Sam", r.business.id, null, "Call the Garcias to confirm the catering order", "voice");
    expect(first.reply).toBe(`I'll call 973-555-0142 and say: "${MSG}" Should I dial?`);
    expect(calls).toHaveLength(0);
    const yes = await a.chat(r.user.id, "Sam", r.business.id, first.sessionId, "yes", "voice");
    expect(yes.reply).toBe("Calling 973-555-0142 now.");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/Accounts/AC1/Calls.json");
    const body = new URLSearchParams(calls[0].body);
    expect(body.get("To")).toBe("+19735550142");
    expect(body.get("Twiml")).toContain("<Say voice=\"Polly.Joanna\">Hi, this is Amicable calling for Slice Spot.");
    const act = env.s.db.prepare("SELECT summary FROM activity WHERE business_id = ? AND summary LIKE 'Called%'").all(r.business.id);
    expect(act).toHaveLength(1);
  });

  it("without Twilio keys, says calling isn't connected and offers email", async () => {
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text("ok") : toolUse(plan("call")!)));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const out = await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "Call the Garcias", "voice");
    expect(out.reply).toBe(`I can't dial because TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER (or TWILIO_PHONE_NUMBER) aren't set on the server. The call would say: "${MSG}" Want me to email instead?`);
  });

  it("takes an order by voice: reads it back, places it only after yes", async () => {
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text("Done.") : toolUse({ name: "take_order", input: { customer_name: "John", phone: null, items: [{ item: "pepperonis", size: "large", quantity: 2 }], notes: null } })));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const a = new Assistant(env.s);
    const first = await a.chat(r.user.id, "Sam", r.business.id, null, "Take an order for 2 large pepperonis for John", "voice");
    expect(first.reply).toMatch(/^That's 2 .*Pepperoni.* for John, \$\d+\.\d\d with tax\. Should I send it to the kitchen\?/);
    expect(env.s.db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 0 });
    const yes = await a.chat(r.user.id, "Sam", r.business.id, first.sessionId, "yes", "voice");
    expect(yes.reply).toMatch(/^Done\. Order \d+ for John is in the kitchen, ready around \d{1,2}:\d{2} [AP]M\.$/);
    expect(yes.actions.filter((x) => x.kind === "order")).toMatchObject([{ kind: "order", label: expect.stringMatching(/^Order #\d+ for John$/) }]);
    expect(env.s.db.prepare("SELECT customer_name, source FROM orders").all()).toEqual([{ customer_name: "John", source: "phone" }]);
  });

  it("fills order-ready, running-late and catering templates from the real order", async () => {
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const { order } = env.s.orders(r.business.id).createOrder({ source: "web", customerName: "Maria Lopez", phone: "(973) 555-0142", lines: [{ itemId: "pepperoni", size: "large", quantity: 2 }], idempotencyKey: "tmpl-test-0001-abcdef" });
    const a = new Assistant(env.s);
    const ready = a.orderCallTemplate(r.business, "order_ready", order.number, null);
    expect(ready).toMatchObject({ message: `Hi Maria, this is Slice Spot. Your order number ${order.number} is ready for pickup. See you soon!`, customer: "Maria Lopez" });
    expect(a.orderCallTemplate(r.business, "running_late", order.number, 15)).toMatchObject({ message: expect.stringMatching(/running about 15 minutes late\. It should be ready around \d{1,2}:\d{2} [AP]M\.$/) });
    expect(a.orderCallTemplate(r.business, "catering_confirmation", order.number, null)).toMatchObject({ message: expect.stringContaining("2 large Pepperoni, total $") });
    expect(a.orderCallTemplate(r.business, "order_ready", 99999, null)).toEqual({ error: "Order #99999 isn't active on the kitchen board." });
  });
});
