// Multi-business platform: accounts, onboarding, roles, the tool library, tenant
// isolation, workspace tools, documents, and the AI agents (with a scripted model).
import { describe, expect, it } from "vitest";
import { lastToolResults, makeEnv, register, scriptedClient, text, toolUse, type Msg } from "./helpers";
import { parseTrustProxy } from "../server/app";

const REALTY = { name: "Harbor Point Realty", categories: ["real_estate"], timezone: "America/New_York" };
const PIZZA = { name: "Amicable", categories: ["restaurant"], timezone: "America/New_York" };

function multipart(filename: string, content: Buffer, fields: Record<string, string> = {}) {
  const boundary = "----stormdesk" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), content, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

describe("accounts and onboarding", () => {
  it("registers, signs in and out, and rejects weak passwords and wrong credentials", async () => {
    const { app } = await makeEnv();
    const weak = await app.inject({ method: "POST", url: "/api/auth/register", payload: { name: "A", email: "a@x.example", password: "short" } });
    expect(weak.statusCode).toBe(400);
    const { cookies, cookie } = await register(app, { email: "a@x.example" });
    expect(cookie.httpOnly).toBe(true);
    expect((await app.inject({ url: "/api/auth/me", cookies })).json().user.email).toBe("a@x.example");
    expect((await app.inject({ method: "POST", url: "/api/auth/register", payload: { name: "B", email: "A@x.example", password: "password123" } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "a@x.example", password: "wrongpass1" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "a@x.example", password: "password123" } })).statusCode).toBe(200);
    await app.inject({ method: "POST", url: "/api/auth/logout", cookies });
    expect((await app.inject({ url: "/api/auth/me", cookies })).json().user).toBeNull();
  });

  it("limits sign-in attempts from one address even when every email is different", async () => {
    const { app } = await makeEnv();
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) {
      codes.push((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: `spray${i}@x.example`, password: "wrongpass1" } })).statusCode);
    }
    expect(codes.slice(0, 30).every((c) => c === 401)).toBe(true);
    expect(codes.slice(30)).toEqual([429, 429]);
  });

  it("parses TRUST_PROXY safely", () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy("")).toBe(false);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("true")).toBe(1); // never "trust any forwarded header", which clients can forge
    expect(parseTrustProxy("2")).toBe(2);
    expect(parseTrustProxy("10.0.0.0/8, 127.0.0.1")).toEqual(["10.0.0.0/8", "127.0.0.1"]);
  });

  it("behind a trusted proxy, rate limits apply to each visitor rather than to the proxy", async () => {
    // A different email each time: one email is locked after 5 wrong passwords for everyone
    // (tests/auth.test.ts); this is about the per-address cap of 30 tries across all emails.
    let n = 0;
    const attempt = (app: Awaited<ReturnType<typeof makeEnv>>["app"], visitor: string) =>
      app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-forwarded-for": visitor }, payload: { email: `user${n++}@x.example`, password: "wrongpass1" } });
    const proxied = (await makeEnv({ trustProxy: 1 })).app;
    for (let i = 0; i < 30; i++) expect((await attempt(proxied, "198.51.100.1")).statusCode).toBe(401);
    expect((await attempt(proxied, "198.51.100.1")).statusCode).toBe(429);
    expect((await attempt(proxied, "198.51.100.2")).statusCode).toBe(401); // a different visitor isn't locked out
    // Without TRUST_PROXY the header is ignored, so a client can't dodge limits by forging it.
    const direct = (await makeEnv()).app;
    for (let i = 0; i < 30; i++) await attempt(direct, `203.0.113.${i}`);
    expect((await attempt(direct, "203.0.113.99")).statusCode).toBe(429);
  });

  it("leaves no half-made account when the business details on sign-up are invalid", async () => {
    const { app } = await makeEnv();
    const closed = { tue: null, wed: null, thu: null, fri: null, sat: null, sun: null };
    const bad = await app.inject({
      method: "POST", url: "/api/auth/register",
      payload: { name: "A", email: "half@x.example", password: "password123", business: { ...REALTY, hours: { mon: { open: "18:00", close: "09:00" }, ...closed } } },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.cookies.find((c) => c.name === "sd_session")).toBeUndefined();
    // The same email can sign up again once the details are fixed.
    const { bid } = await register(app, { email: "half@x.example", business: REALTY });
    expect(bid).toBeTruthy();
  });

  it("recommends different tools to a restaurant and a real estate office", async () => {
    const { app } = await makeEnv();
    const pizza = await register(app, { email: "p@x.example", business: PIZZA });
    const realty = await register(app, { email: "r@x.example", business: REALTY });
    const relevant = async (r: typeof pizza) => (await app.inject({ url: `/api/b/${r.bid}/tools`, cookies: r.cookies })).json().filter((t: { relevant: boolean }) => t.relevant).map((t: { id: string }) => t.id);
    const p = await relevant(pizza);
    const r = await relevant(realty);
    expect(p).toContain("kitchen_display");
    expect(p).not.toContain("re_listings");
    expect(r).toContain("re_listings");
    expect(r).not.toContain("kitchen_display");
  });

  it("walks through onboarding: categories, tools, setup, done", async () => {
    const { app } = await makeEnv();
    const { cookies, bid } = await register(app, { email: "o@x.example", business: { name: "Sparkle Cleaning" } });
    let b = (await app.inject({ url: `/api/b/${bid}`, cookies })).json().business;
    expect(b.onboarding).toBe("categories");
    await app.inject({ method: "POST", url: `/api/b/${bid}/onboarding`, cookies, payload: { step: "tools", categories: ["cleaning"] } });
    const res = await app.inject({ method: "POST", url: `/api/b/${bid}/onboarding`, cookies, payload: { step: "setup", toolIds: ["appointments", "tasks", "kitchen_display", "staff_schedule"] } });
    const enabled = res.json().tools.filter((t: { enabled: boolean }) => t.enabled).map((t: { id: string }) => t.id);
    expect(enabled.sort()).toEqual(["appointments", "tasks"]); // kitchen isn't offered to cleaners; coming-soon can't be on
    b = (await app.inject({ method: "POST", url: `/api/b/${bid}/onboarding`, cookies, payload: { step: "done" } })).json().business;
    expect(b.onboarding).toBe("done");
  });

  it("offers only working tools: the old placeholders are gone and can't be turned on", async () => {
    const { app } = await makeEnv();
    const { cookies, bid } = await register(app, { email: "o@x.example", business: PIZZA });
    for (const gone of ["inventory", "payments", "staff_schedule", "automations", "campaigns", "email_inbox", "job_tracker", "nonsense"]) {
      expect((await app.inject({ method: "POST", url: `/api/b/${bid}/tools/${gone}/enable`, cookies })).statusCode).toBe(404);
    }
    const tools = (await app.inject({ url: `/api/b/${bid}/tools`, cookies })).json() as { id: string; state: string }[];
    expect(tools.filter((t) => t.state === "coming_soon" || t.state === "integration")).toEqual([]);
  });

  it("lets one person run several businesses", async () => {
    const { app } = await makeEnv();
    const { cookies } = await register(app, { email: "multi@x.example", business: PIZZA });
    expect((await app.inject({ method: "POST", url: "/api/businesses", cookies, payload: REALTY })).statusCode).toBe(201);
    const me = (await app.inject({ url: "/api/auth/me", cookies })).json();
    expect(me.businesses.map((b: { name: string }) => b.name)).toEqual(["Amicable", "Harbor Point Realty"]);
  });
});

describe("tenant isolation and roles", () => {
  async function twoBusinesses() {
    const env = await makeEnv();
    const a = await register(env.app, { email: "a@x.example", business: REALTY });
    const b = await register(env.app, { email: "b@x.example", business: { ...REALTY, name: "Rival Realty" } });
    for (const x of [a, b]) {
      for (const t of ["customers", "tasks", "documents", "invoices", "appointments", "re_listings"]) {
        await env.app.inject({ method: "POST", url: `/api/b/${x.bid}/tools/${t}/enable`, cookies: x.cookies });
      }
    }
    return { ...env, a, b };
  }

  it("never shows one business's records to another, even with a guessed id", async () => {
    const { app, a, b } = await twoBusinesses();
    const post = (x: typeof a, path: string, payload: Record<string, unknown>) => app.inject({ method: "POST", url: `/api/b/${x.bid}${path}`, cookies: x.cookies, payload });
    const cust = (await post(a, "/customers", { name: "Secret Client", phone: "(555) 010-9999" })).json();
    const task = (await post(a, "/tasks", { title: "Private task" })).json();
    const inv = (await post(a, "/invoices", { kind: "invoice", customerName: "Secret Client", items: [{ description: "Fee", quantity: 1, unitCents: 50000 }] })).json();
    const listing = (await post(a, "/listings", { address: "1 Hidden Way" })).json();
    const doc = (await app.inject({ method: "POST", url: `/api/b/${a.bid}/documents/upload`, cookies: a.cookies, ...multipart("contract.txt", Buffer.from("Private terms")) })).json();

    // B can't open A's workspace at all…
    for (const path of ["", "/dashboard", "/customers", "/tasks", "/documents"]) {
      expect((await app.inject({ url: `/api/b/${a.bid}${path}`, cookies: b.cookies })).statusCode).toBe(404);
    }
    // …and A's record ids don't work through B's own workspace either.
    const via = (path: string, method: "GET" | "PUT" | "DELETE" = "GET") => app.inject({ method, url: `/api/b/${b.bid}${path}`, cookies: b.cookies, ...(method === "PUT" ? { payload: { title: "hijack", name: "hijack", address: "x" } } : {}) });
    for (const [path, methods] of [[`/customers/${cust.id}`, ["GET", "PUT", "DELETE"]], [`/tasks/${task.id}`, ["PUT", "DELETE"]], [`/invoices/${inv.id}`, ["GET"]], [`/listings/${listing.id}`, ["PUT", "DELETE"]], [`/documents/${doc.id}`, ["GET", "PUT", "DELETE"]], [`/documents/${doc.id}/file`, ["GET"]]] as const) {
      for (const m of methods) expect((await via(path, m)).statusCode, `${m} ${path}`).toBe(404);
    }
    expect((await via("/customers")).json()).toEqual([]);
    expect((await via("/documents?q=Private")).json()).toEqual([]);
    // A's data is untouched.
    expect((await app.inject({ url: `/api/b/${a.bid}/customers/${cust.id}`, cookies: a.cookies })).json().customer.name).toBe("Secret Client");
    expect((await app.inject({ url: `/api/b/${a.bid}/tasks`, cookies: a.cookies })).json()[0].title).toBe("Private task");
  });

  it("requires a session for business data", async () => {
    const { app, a } = await twoBusinesses();
    expect((await app.inject({ url: `/api/b/${a.bid}/customers` })).statusCode).toBe(401);
    expect((await app.inject({ url: `/api/b/${a.bid}/customers`, cookies: { sd_session: "forged" } })).statusCode).toBe(401);
  });

  it("enforces roles: staff use tools, managers configure, owners manage the team", async () => {
    const { app, a } = await twoBusinesses();
    const staff = await register(app, { email: "staff@x.example" });
    const mgr = await register(app, { email: "mgr@x.example" });
    expect((await app.inject({ method: "POST", url: `/api/b/${a.bid}/team`, cookies: a.cookies, payload: { email: "nobody@x.example", role: "staff" } })).statusCode).toBe(404);
    await app.inject({ method: "POST", url: `/api/b/${a.bid}/team`, cookies: a.cookies, payload: { email: "staff@x.example", role: "staff" } });
    await app.inject({ method: "POST", url: `/api/b/${a.bid}/team`, cookies: a.cookies, payload: { email: "mgr@x.example", role: "manager" } });
    expect((await app.inject({ method: "POST", url: `/api/b/${a.bid}/tasks`, cookies: staff.cookies, payload: { title: "Staff can add tasks" } })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: `/api/b/${a.bid}/tools/marketing/enable`, cookies: staff.cookies })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: `/api/b/${a.bid}/profile`, cookies: staff.cookies, payload: { name: "Hacked" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `/api/b/${a.bid}/tools/marketing/enable`, cookies: mgr.cookies })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/api/b/${a.bid}/team`, cookies: mgr.cookies, payload: { email: "b@x.example", role: "manager" } })).statusCode).toBe(403);
  });

  it("blocks a turned-off tool's API but keeps its data", async () => {
    const { app, a } = await twoBusinesses();
    await app.inject({ method: "POST", url: `/api/b/${a.bid}/tasks`, cookies: a.cookies, payload: { title: "Keep me" } });
    await app.inject({ method: "POST", url: `/api/b/${a.bid}/tools/tasks/disable`, cookies: a.cookies });
    expect((await app.inject({ url: `/api/b/${a.bid}/tasks`, cookies: a.cookies })).statusCode).toBe(403);
    await app.inject({ method: "POST", url: `/api/b/${a.bid}/tools/tasks/enable`, cookies: a.cookies });
    expect((await app.inject({ url: `/api/b/${a.bid}/tasks`, cookies: a.cookies })).json()[0].title).toBe("Keep me");
  });

  it("blocks cross-site form posts", async () => {
    const { app, a } = await twoBusinesses();
    const r = await app.inject({ method: "POST", url: `/api/b/${a.bid}/tasks`, cookies: a.cookies, headers: { origin: "https://evil.example", host: "localhost" }, payload: { title: "csrf" } });
    expect(r.statusCode).toBe(403);
  });

  it("rejects an unparseable Origin (e.g. sandboxed \"null\") with 403, not a crash", async () => {
    const { app, a } = await twoBusinesses();
    for (const origin of ["null", "not a url"]) {
      const r = await app.inject({ method: "POST", url: `/api/b/${a.bid}/tasks`, cookies: a.cookies, headers: { origin, host: "localhost" }, payload: { title: "x" } });
      expect(r.statusCode).toBe(403);
    }
  });
});

describe("workspace tools", () => {
  it("computes invoice totals on the server and turns an accepted quote into an invoice", async () => {
    const { app } = await makeEnv();
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    await app.inject({ method: "POST", url: `/api/b/${bid}/tools/invoices/enable`, cookies });
    await app.inject({ method: "PUT", url: `/api/b/${bid}/tools/invoices/config`, cookies, payload: { taxRatePct: 6.625 } });
    const q = (await app.inject({ method: "POST", url: `/api/b/${bid}/invoices`, cookies, payload: { kind: "quote", customerName: "Lee", items: [{ description: "Staging consult", quantity: 2, unitCents: 15000 }], totalCents: 1 } })).json();
    expect(q).toMatchObject({ number: "Q-1001", subtotalCents: 30000, taxCents: 1988, totalCents: 31988 });
    const inv = (await app.inject({ method: "POST", url: `/api/b/${bid}/invoices/${q.id}/convert`, cookies })).json();
    expect(inv).toMatchObject({ kind: "invoice", number: "INV-1001", totalCents: 31988, status: "draft" });
    expect((await app.inject({ url: `/api/b/${bid}/invoices/${q.id}`, cookies })).json().status).toBe("accepted");
    expect((await app.inject({ method: "POST", url: `/api/b/${bid}/invoices/${q.id}/convert`, cookies })).statusCode).toBe(409); // no double invoicing
    const q2 = (await app.inject({ method: "POST", url: `/api/b/${bid}/invoices`, cookies, payload: { kind: "quote", customerName: "Kim", items: [{ description: "Consult", quantity: 1, unitCents: 1000 }] } })).json();
    await app.inject({ method: "POST", url: `/api/b/${bid}/invoices/${q2.id}/status`, cookies, payload: { status: "declined" } });
    expect((await app.inject({ method: "POST", url: `/api/b/${bid}/invoices/${q2.id}/convert`, cookies })).statusCode).toBe(400);
  });

  it("refuses double-booked appointments and only offers open slots inside opening hours", async () => {
    const { app, s } = await makeEnv();
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    await app.inject({ method: "POST", url: `/api/b/${bid}/tools/appointments/enable`, cookies });
    const slots = (await app.inject({ url: `/api/b/${bid}/appointments/slots?date=2026-12-07&duration=60`, cookies })).json().slots as number[];
    expect(slots.length).toBe(15); // Mon 9:00–17:00, half-hour steps, last start 16:00
    const book = (startsAt: number) => app.inject({ method: "POST", url: `/api/b/${bid}/appointments`, cookies, payload: { customerName: "Ann", service: "Showing", startsAt, durationMin: 60 } });
    expect((await book(slots[2])).statusCode).toBe(201);
    expect((await book(slots[3])).statusCode).toBe(409);
    const after = (await app.inject({ url: `/api/b/${bid}/appointments/slots?date=2026-12-07&duration=60`, cookies })).json().slots as number[];
    expect(after).not.toContain(slots[2]);
    expect(after).not.toContain(slots[3]);
    expect((await app.inject({ url: `/api/b/${bid}/appointments/slots?date=2026-12-06`, cookies })).json().slots).toEqual(s.workspace(bid).availableSlots("2026-12-06", 60, { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }));
  });

  it("validates uploads by real file content and serves them only as downloads", async () => {
    const { app } = await makeEnv();
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    await app.inject({ method: "POST", url: `/api/b/${bid}/tools/documents/enable`, cookies });
    const up = (name: string, buf: Buffer) => app.inject({ method: "POST", url: `/api/b/${bid}/documents/upload`, cookies, ...multipart(name, buf, { category: "Contracts" }) });
    expect((await up("virus.exe", Buffer.from("MZ..."))).statusCode).toBe(415);
    expect((await up("fake.pdf", Buffer.from("not really a pdf"))).statusCode).toBe(415);
    expect((await up("../../etc/passwd.txt", Buffer.from("x"))).statusCode).toBe(201); // stored under a server-generated name
    const ok = await up("lease_terms.txt", Buffer.from("Lease ends 2027-06-30. Rent $2,400/month."));
    expect(ok.json()).toMatchObject({ title: "lease terms", category: "Contracts", analysisStatus: "unavailable" });
    const file = await app.inject({ url: `/api/b/${bid}/documents/${ok.json().id}/file`, cookies });
    expect(file.headers["content-disposition"]).toMatch(/^attachment/);
    expect(file.body).toContain("Rent $2,400");
    expect((await app.inject({ url: `/api/b/${bid}/documents?q=2,400`, cookies })).json()).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: `/api/b/${bid}/documents/${ok.json().id}/analyze`, cookies, payload: {} })).statusCode).toBe(503);
  });
});

describe("AI features (scripted model)", () => {
  it("document analysis saves what the model extracted and flags the expiration date", async () => {
    const { client } = scriptedClient(() =>
      toolUse({ name: "save_analysis", input: {
        suggested_title: "Lease", category: "Contracts", summary: "Residential lease for 12 months.",
        key_details: [{ label: "Rent", value: "$2,400/month" }], missing_information: ["Tenant signature"], action_items: ["Get tenant signature"],
        important_dates: [{ label: "Lease end", date: "2027-06-30" }], expiration_date: "2027-06-30", form_sections: [],
      } }),
    );
    const { app } = await makeEnv({ client });
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    await app.inject({ method: "POST", url: `/api/b/${bid}/tools/documents/enable`, cookies });
    const doc = (await app.inject({ method: "POST", url: `/api/b/${bid}/documents/upload`, cookies, ...multipart("scan.txt", Buffer.from("Lease ... rent $2,400 ...")) })).json();
    const analyzed = (await app.inject({ method: "POST", url: `/api/b/${bid}/documents/${doc.id}/analyze`, cookies, payload: {} })).json();
    expect(analyzed).toMatchObject({ title: "Lease", category: "Contracts", analysisStatus: "done", details: { missing: ["Tenant signature"] } });
    expect(analyzed.expiresAt).toBe(Date.parse("2027-06-30T12:00:00Z"));
    const notes = (await app.inject({ url: `/api/b/${bid}/notifications`, cookies })).json();
    expect(notes[0].title).toMatch(/expiration date/);
  });

  it("generated documents are saved as clearly labeled AI drafts", async () => {
    const { client } = scriptedClient(() => toolUse({ name: "save_document", input: { title: "Buyer Agency Agreement", content_markdown: "# Buyer Agency Agreement\n\nParties: [Buyer name] …" } }));
    const { app } = await makeEnv({ client });
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    await app.inject({ method: "POST", url: `/api/b/${bid}/tools/doc_generator/enable`, cookies });
    const doc = (await app.inject({ method: "POST", url: `/api/b/${bid}/documents/generate`, cookies, payload: { docType: "agreement", instructions: "Buyer agency agreement for a first-time buyer" } })).json();
    expect(doc).toMatchObject({ aiDraft: true, category: "Contracts", source: "generated" });
    expect(doc.content).toMatch(/^> ⚠️ AI-generated draft.*Not legal/);
  });

  it("website chat books an appointment only after the visitor confirms, then records everything", async () => {
    let phase = 0;
    const { client } = scriptedClient(({ messages }) => {
      const results = lastToolResults(messages as Msg[]);
      if (results) return text(results[0].ok ? `Booked: ${JSON.stringify(results[0].booked ?? results[0])}` : `Problem: ${results[0].error}`);
      phase++;
      const booking = { name: "book_appointment", input: { service: "Property showing", date: "2026-12-07", time: "10:00", customer_name: "Sam Ortiz", contact: "(555) 013-2290", notes: null } };
      if (phase === 1) return toolUse({ name: "check_availability", input: { date: "2026-12-07" } });
      return toolUse(booking); // tries to book on turns 2 and 3
    });
    const { app, s } = await makeEnv({ client });
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    for (const t of ["web_chat", "appointments", "tasks", "inbox"]) await app.inject({ method: "POST", url: `/api/b/${bid}/tools/${t}/enable`, cookies });
    await app.inject({ method: "PUT", url: `/api/b/${bid}/tools/appointments/config`, cookies, payload: { services: "Buyer consultation\nProperty showing" } });

    const start = (await app.inject({ method: "POST", url: "/api/public/harbor-point-realty/agent", payload: { channel: "chat" } })).json();
    const say = async (t: string) => (await app.inject({ method: "POST", url: `/api/public/harbor-point-realty/agent/${start.sessionId}/turn`, payload: { text: t } })).json();
    expect((await say("Can I see a house Monday morning?")).reply).toMatch(/Booked: .*open_times/s);
    const unconfirmed = await say("Sam Ortiz, 555-013-2290, 10am please");
    expect(unconfirmed.reply).toMatch(/hasn't clearly confirmed/);
    expect(unconfirmed.state.bookings).toEqual([]);
    const confirmed = await say("Yes, that's correct");
    expect(confirmed.state.bookings).toHaveLength(1);
    const appts = s.workspace(bid).listAppointments(0, Date.UTC(2030, 0, 1));
    expect(appts).toMatchObject([{ customerName: "Sam Ortiz", service: "Property showing", source: "chat" }]);
    expect(s.workspace(bid).listCustomers()[0].name).toBe("Sam Ortiz");
    await app.inject({ method: "POST", url: `/api/public/harbor-point-realty/agent/${start.sessionId}/end` });
    const conv = s.workspace(bid).listConversations()[0];
    expect(conv).toMatchObject({ channel: "chat", status: "resolved", customerName: "Sam Ortiz" });
    expect(conv.summary).toMatch(/booked Property showing/);
  });

  it("the phone receptionist takes a message: follow-up task, inbox item and notification", async () => {
    const { client } = scriptedClient(({ messages }) =>
      lastToolResults(messages as Msg[])
        ? text("Got it — I've passed that along and someone will call you back.")
        : toolUse({ name: "take_message", input: { customer_name: "Denise Park", contact: null, reason: "Catering for 40 people next Friday", urgent: false } }),
    );
    const { app, s } = await makeEnv({ client });
    const { cookies, bid } = await register(app, { email: "o@x.example", business: PIZZA });
    for (const t of ["ai_receptionist", "tasks", "inbox"]) await app.inject({ method: "POST", url: `/api/b/${bid}/tools/${t}/enable`, cookies });
    const call = (await app.inject({ method: "POST", url: "/api/public/amicable/agent", payload: { channel: "phone", callerNumber: "(555) 014-7781" } })).json();
    const r = (await app.inject({ method: "POST", url: `/api/public/amicable/agent/${call.sessionId}/turn`, payload: { text: "Do you do catering?" } })).json();
    expect(r.state.messageTaken).toBe(true);
    const ws = s.workspace(bid);
    expect(ws.listTasks()[0].title).toMatch(/Denise Park: Catering/);
    expect(ws.listConversations({ status: "needs_reply" })[0]).toMatchObject({ channel: "phone", customerName: "Denise Park", contact: "(555) 014-7781" });
    expect(ws.listCustomers()[0].phone).toBe("+15550147781");
    expect(s.platform.notifications(bid)[0].title).toBe("Denise Park needs a reply");
  });

  it("the assistant acts through tools, reports only confirmed results, and can't use turned-off tools", async () => {
    const { client, calls } = scriptedClient(({ messages }) => {
      const results = lastToolResults(messages as Msg[]);
      if (results) return text(results[0].ok ? `Done — added "${(results[0].task as { title: string }).title}".` : `That didn't work: ${results[0].error}`);
      return toolUse({ name: "create_task", input: { title: "Call the Bishops about their listing", notes: null, due_date: "2026-12-07", due_time: "10:00", priority: "high" } });
    });
    const { app, s } = await makeEnv({ client });
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    await app.inject({ method: "POST", url: `/api/b/${bid}/tools/tasks/enable`, cookies });
    const r = (await app.inject({ method: "POST", url: `/api/b/${bid}/assistant`, cookies, payload: { text: "Remind me to call the Bishops Monday at 10" } })).json();
    expect(r.reply).toMatch(/Done/);
    expect(r.actions).toMatchObject([{ kind: "task", label: "Added task: Call the Bishops about their listing", link: "/app/tasks", undo: { kind: "task" } }]);
    expect(s.workspace(bid).listTasks()[0]).toMatchObject({ priority: "high", source: "assistant" });
    expect(calls[0].system).toContain("Harbor Point Realty");
    const toolNames = calls[0].tools!.map((t) => t.name);
    expect(toolNames).toContain("create_task");
    expect(toolNames).not.toContain("create_invoice"); // invoices are off for this business
    expect(toolNames).not.toContain("list_appointments");
    // One tap takes it back.
    const undone = await app.inject({ method: "POST", url: `/api/b/${bid}/amicable/undo`, cookies, payload: r.actions[0].undo });
    expect(undone.json()).toEqual({ ok: true, said: "Removed that task." });
    expect(s.workspace(bid).listTasks()).toHaveLength(0);
  });

  it("AI endpoints say clearly when no API key is configured", async () => {
    const { app } = await makeEnv();
    const { cookies, bid } = await register(app, { email: "o@x.example", business: REALTY });
    await app.inject({ method: "POST", url: `/api/b/${bid}/tools/marketing/enable`, cookies });
    // The email writer page is gone (Amicable writes and sends emails); its route answers 404.
    expect((await app.inject({ method: "POST", url: `/api/b/${bid}/write/email`, cookies, payload: { purpose: "follow-up", context: "x" } })).statusCode).toBe(404);
    const r = await app.inject({ method: "POST", url: `/api/b/${bid}/write/marketing`, cookies, payload: { format: "promotion idea", goal: "Open house this weekend", channel: null, useData: false } });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatch(/GROQ_API_KEY/);
  });
});
