// Serverless hosting with durable storage: two instances (two separate databases) share one
// store (Supabase Storage, faked here). A business registered on one is usable on the other.
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../server/db";
import { AI } from "../server/ai/client";
import { Services } from "../server/services";
import { buildApp } from "../server/app";
import { CloudSync } from "../server/cloudSync";
import { Mailer } from "../server/mailer";
import { Caller } from "../server/caller";
import crypto from "node:crypto";
import type { OutgoingEmail } from "../server/mailer";
import type { GoogleConfig } from "../server/googleAuth";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete process.env.SESSION_SECRET;
});

function fakeStorage() {
  const files = new Map<string, string>();
  /** Rows written to the Supabase tables, by table, keyed by the conflict columns. */
  const tables = new Map<string, Map<string, Record<string, unknown>>>();
  const fetchFn = async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/storage/v1/bucket")) return new Response("{}", { status: 200 });
    if (u.includes("/rest/v1/")) {
      const q = new URL(u);
      const table = q.pathname.split("/rest/v1/")[1];
      const keys = (q.searchParams.get("on_conflict") ?? "id").split(",");
      const t = tables.get(table) ?? new Map();
      tables.set(table, t);
      for (const row of JSON.parse(String(init?.body)) as Record<string, unknown>[]) t.set(keys.map((k) => row[k]).join("|"), row);
      return new Response(null, { status: 201 });
    }
    const key = u.split("/storage/v1/object/amicable/")[1].split("?")[0];
    if (init?.method === "DELETE") {
      files.delete(key);
      return new Response("{}", { status: 200 });
    }
    if ((init?.method ?? "GET") === "POST") {
      files.set(key, String(init?.body));
      return new Response("{}", { status: 200 });
    }
    const hit = files.get(key);
    return hit ? new Response(hit, { status: 200 }) : new Response('{"error":"not_found"}', { status: 400 });
  };
  return { files, tables, fetchFn };
}

async function instance(o: { mailer?: Mailer; google?: GoogleConfig; googleFetch?: typeof fetch; dbFile?: string } = {}) {
  const db = openDb(o.dbFile ?? ":memory:");
  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "amicable-cloud-"));
  const s = new Services({ db, ai: new AI({ client: null, db }), uploadsDir, mailer: o.mailer ?? new Mailer(null, null), caller: new Caller(null) });
  const { app } = await buildApp({
    services: s, ordersPer10Min: 1000, google: o.google, googleFetch: o.googleFetch, appUrl: "https://amicable.test",
    cloud: new CloudSync(db, "https://fake.supabase.co", "service-key", (bid) => s.forgetBusiness(bid)),
  });
  return { s, app };
}

/** A mail outbox: the reset link's token from the last email. */
function outbox() {
  const sent: OutgoingEmail[] = [];
  const mailer = new Mailer("amicable@test.example", async (m) => { sent.push(m); return { messageId: `m${sent.length}` }; });
  return { mailer, lastToken: () => /#token=([\w-]+)/.exec(sent[sent.length - 1]?.text ?? "")?.[1] ?? "" };
}

/** A stand-in for Google that signs in "sam@gmail.example" (ID token signed by a local key). */
const GOOGLE: GoogleConfig = { clientId: "client-123.apps.googleusercontent.com", clientSecret: "x", redirectUri: "http://localhost/api/auth/google/callback" };
function fakeGoogle() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  let nonce = "";
  const fetchFn = (async (url: string | URL) => {
    if (String(url).includes("/certs")) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const body = `${enc({ alg: "RS256", kid: "k1", typ: "JWT" })}.${enc({ iss: "https://accounts.google.com", aud: GOOGLE.clientId, sub: "g-sam", email: "sam@gmail.example", email_verified: true, name: "Sam", nonce, iat: now, exp: now + 3600 })}`;
    return new Response(JSON.stringify({ id_token: `${body}.${crypto.sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}` }), { status: 200 });
  }) as typeof fetch;
  type App = Awaited<ReturnType<typeof instance>>["app"];
  /** /start on one instance; Google sends the browser back to `back` (another instance on serverless hosting). */
  const signIn = async (app: App, back: App = app) => {
    const start = await app.inject({ method: "GET", url: "/api/auth/google/start" });
    const g = new URL(String(start.headers.location));
    nonce = g.searchParams.get("nonce")!;
    const cb = await back.inject({ method: "GET", url: `/api/auth/google/callback?code=c&state=${g.searchParams.get("state")}`, cookies: { sd_google: start.cookies.find((c) => c.name === "sd_google")!.value } });
    return cb.cookies.find((c) => c.name === "sd_session" && c.value)?.value ?? null;
  };
  return { fetchFn, signIn };
}

describe("registered businesses on serverless hosting (cloud sync)", () => {
  it("a business registered on one instance signs in, opens and updates on another", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = fakeStorage();
    vi.stubGlobal("fetch", store.fetchFn);
    const a = await instance();
    const b = await instance();

    const reg = await a.app.inject({
      method: "POST", url: "/api/auth/register",
      payload: { name: "Sam", email: "sam@lahmacun.example", password: "password123", business: { name: "Lahmacun And Skewers", categories: ["restaurant"], timezone: "America/New_York" } },
    });
    expect(reg.statusCode).toBe(201);
    const bid = reg.json().createdBusinessId as string;
    const cookie = { sd_session: reg.cookies.find((c) => c.name === "sd_session")!.value };
    expect([...store.files.keys()].sort()).toEqual(expect.arrayContaining([`ver/${bid}.json`, "slug/lahmacun-and-skewers.json"]));
    expect([...store.files.keys()].some((k) => k.startsWith(`biz/${bid}/`))).toBe(true);
    // The Supabase tables hold the business, the owner and the membership too.
    expect(store.tables.get("amicable_businesses")?.get(bid)).toMatchObject({ slug: "lahmacun-and-skewers" });
    const owner = [...(store.tables.get("amicable_users")?.values() ?? [])].find((u) => u.email === "sam@lahmacun.example");
    expect(owner).toMatchObject({ name: "Sam" });
    expect(String(owner?.password_hash)).not.toContain("password123");
    expect(store.tables.get("amicable_memberships")?.get(`${owner?.id}|${bid}`)).toMatchObject({ role: "owner" });

    // The other instance never saw this account: the cookie still works, and so does signing in.
    const me = await b.app.inject({ method: "GET", url: "/api/auth/me", cookies: cookie });
    expect(me.json().user?.name).toBe("Sam");
    expect(me.json().businesses.map((x: { id: string }) => x.id)).toContain(bid);
    const login = await b.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "sam@lahmacun.example", password: "password123" } });
    expect(login.statusCode).toBe(200);
    expect((await b.app.inject({ method: "GET", url: "/api/public/lahmacun-and-skewers" })).json().name).toBe("Lahmacun And Skewers");

    // A change on B reaches A once A checks again.
    const put = await b.app.inject({ method: "PUT", url: `/api/b/${bid}/profile`, cookies: cookie, payload: { name: "Lahmacun & Skewers" } });
    expect(put.statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 5000);
    const fresh = await a.app.inject({ method: "GET", url: "/api/auth/me", cookies: cookie });
    expect(fresh.json().businesses.find((x: { id: string }) => x.id === bid)?.name).toBe("Lahmacun & Skewers");
  });

  it("a password reset works across instances, and the new password wins everywhere", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubGlobal("fetch", fakeStorage().fetchFn);
    const box = outbox();
    const [a, b, c] = [await instance(), await instance({ mailer: box.mailer }), await instance()];
    const login = (x: typeof a, password: string) => x.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "sam@lahmacun.example", password } });
    const reg = await a.app.inject({ method: "POST", url: "/api/auth/register", payload: { name: "Sam", email: "sam@lahmacun.example", password: "old-password-123", business: { name: "Lahmacun", categories: ["restaurant"], timezone: "America/New_York" } } });
    expect(reg.statusCode).toBe(201);
    expect((await login(a, "old-password-123")).statusCode).toBe(200); // A now has the account locally

    vi.setSystemTime(Date.now() + 5000);
    expect((await b.app.inject({ method: "POST", url: "/api/auth/forgot", payload: { email: "sam@lahmacun.example" } })).statusCode).toBe(200);
    expect(box.lastToken()).not.toBe("");
    vi.setSystemTime(Date.now() + 5000);
    const reset = await c.app.inject({ method: "POST", url: "/api/auth/reset", payload: { token: box.lastToken(), password: "new-password-456" } });
    expect(reset.statusCode).toBe(200);

    vi.setSystemTime(Date.now() + 5000);
    expect((await login(a, "old-password-123")).statusCode).toBe(401);
    expect((await login(a, "new-password-456")).statusCode).toBe(200);
    expect((await login(b, "new-password-456")).statusCode).toBe(200);
  });

  it("Google sign-in on a second instance finds the same account instead of making another", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    vi.stubGlobal("fetch", fakeStorage().fetchFn);
    const g = fakeGoogle();
    const a = await instance({ google: GOOGLE, googleFetch: g.fetchFn });
    const b = await instance({ google: GOOGLE, googleFetch: g.fetchFn });
    const first = await g.signIn(a.app);
    expect(first).toBeTruthy();
    const uid = (await a.app.inject({ method: "GET", url: "/api/auth/me", cookies: { sd_session: first! } })).json().user.id;
    const second = await g.signIn(b.app);
    const meB = (await b.app.inject({ method: "GET", url: "/api/auth/me", cookies: { sd_session: second! } })).json();
    expect(meB.user.id).toBe(uid);
    expect(b.s.db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'sam@gmail.example'").get()).toEqual({ n: 1 });
  });

  it("Google sign-in started on one instance finishes on another (Vercel recycles instances while the visitor is at Google)", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    vi.stubGlobal("fetch", fakeStorage().fetchFn);
    const g = fakeGoogle();
    const a = await instance({ google: GOOGLE, googleFetch: g.fetchFn });
    const b = await instance({ google: GOOGLE, googleFetch: g.fetchFn });
    const session = await g.signIn(a.app, b.app);
    expect(session).toBeTruthy();
    // ...and the remembered session works on a third instance that never saw any of it.
    const c = await instance({ google: GOOGLE, googleFetch: g.fetchFn });
    expect((await c.app.inject({ method: "GET", url: "/api/auth/me", cookies: { sd_session: session! } })).json().user?.email).toBe("sam@gmail.example");
  });

  it("shares the demo restaurant across instances (starting over after 12 hours), never the demo account", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = fakeStorage();
    vi.stubGlobal("fetch", store.fetchFn);
    const a = await instance();
    const user = await a.s.auth.createUser({ email: "owner@demo.example", name: "Alex", password: "password123" });
    const biz = a.s.platform.createBusiness(user.id, { name: "Demo Pizza", categories: ["restaurant"], timezone: "America/New_York" });
    a.s.db.prepare("UPDATE businesses SET is_demo = 1 WHERE id = ?").run(biz.id);
    // Every instance seeds the same demo (same ids): here, a copy of A's database.
    const seed = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "amicable-demo-")), "seed.db");
    a.s.db.exec(`VACUUM INTO '${seed.replace(/'/g, "''")}'`);
    const copy = () => { const f = seed.replace(/seed.db$/, `i${crypto.randomBytes(3).toString("hex")}.db`); fs.copyFileSync(seed, f); return f; };
    const b = await instance({ dbFile: copy() });

    const signIn = async (x: typeof a) => ({ sd_session: (await x.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "owner@demo.example", password: "password123" } })).cookies.find((c) => c.name === "sd_session")!.value });
    const name = async (x: typeof a) => (await x.app.inject({ method: "GET", url: "/api/auth/me", cookies: await signIn(x) })).json().businesses.find((y: { id: string }) => y.id === biz.id)?.name;
    expect((await a.app.inject({ method: "PUT", url: `/api/b/${biz.id}/profile`, cookies: await signIn(a), payload: { name: "Demo Pizza 2" } })).statusCode).toBe(200);
    expect([...store.files.keys()].some((k) => k.startsWith(`biz/${biz.id}/`))).toBe(true);
    expect([...store.files.keys()].filter((k) => k.startsWith("user/") || k.startsWith("email/"))).toEqual([]);
    expect(store.tables.get("amicable_businesses")?.get(biz.id)).toMatchObject({ slug: biz.slug });

    // The change made on A is there on B.
    vi.setSystemTime(Date.now() + 5000);
    expect(await name(b)).toBe("Demo Pizza 2");
    // Half a day later a new instance starts over from its own fresh seed.
    vi.setSystemTime(Date.now() + 13 * 60 * 60_000);
    const c = await instance({ dbFile: copy() });
    expect(await name(c)).toBe("Demo Pizza");
  });

  it("a request that writes nothing (a voice clip, a timing log) uploads nothing; a real change still saves", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    const store = fakeStorage();
    vi.stubGlobal("fetch", store.fetchFn);
    const a = await instance();
    const reg = await a.app.inject({ method: "POST", url: "/api/auth/register", payload: { name: "Sam", email: "sam@quiet.example", password: "password123", business: { name: "Quiet Slice", categories: ["restaurant"], timezone: "America/New_York" } } });
    const bid = reg.json().createdBusinessId as string;
    const cookie = { sd_session: reg.cookies.find((c) => c.name === "sd_session")!.value };
    const versions = () => [...store.files.keys()].filter((k) => k.startsWith(`biz/${bid}/`)).length + (store.files.get(`ver/${bid}.json`) ?? "");
    const before = versions();
    const log = await a.app.inject({ method: "POST", url: `/api/b/${bid}/amicable/timing`, cookies: cookie, payload: { endpointMs: 1200, serverMs: 900, modelMs: 800, toolMs: 5, networkMs: 100, firstByteMs: 300, playMs: 20, totalMs: 2500, voice: "natural", path: "model", tools: ["kitchen_orders"] } });
    expect(log.statusCode).toBe(200);
    expect(versions()).toBe(before);
    await new Promise((ok) => setTimeout(ok, 5));
    expect((await a.app.inject({ method: "PUT", url: `/api/b/${bid}/profile`, cookies: cookie, payload: { name: "Quiet Slice 2" } })).statusCode).toBe(200);
    expect(versions()).not.toBe(before);
  });

  it("right after Amicable books something, the Appointments page on another instance shows it at once", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = fakeStorage();
    vi.stubGlobal("fetch", store.fetchFn);
    const a = await instance();
    const b = await instance();
    const reg = await a.app.inject({ method: "POST", url: "/api/auth/register", payload: { name: "Sam", email: "sam@fresh.example", password: "password123", business: { name: "Fresh Slice", categories: ["restaurant"], timezone: "America/New_York" } } });
    const bid = reg.json().createdBusinessId as string;
    const cookies = { sd_session: reg.cookies.find((c) => c.name === "sd_session")!.value };
    expect((await a.app.inject({ method: "POST", url: `/api/b/${bid}/tools/appointments/enable`, cookies })).statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 5000);
    const from = Date.now() - 86_400_000;
    const list = (app: typeof a.app, headers: Record<string, string> = {}) => app.inject({ method: "GET", url: `/api/b/${bid}/appointments?from=${from}&to=${from + 7 * 86_400_000}`, cookies, headers }).then((r) => r.json() as unknown[]);
    expect(await list(b.app)).toHaveLength(0); // B has looked at the business just now
    const book = await a.app.inject({ method: "POST", url: `/api/b/${bid}/appointments`, cookies, payload: { customerName: "Edwin Zheng", service: "Foot Washing", startsAt: Date.now() + 86_400_000, durationMin: 60 } });
    expect(book.statusCode).toBe(201);
    vi.setSystemTime(Date.now() + 10);
    // Within B's few-second window a plain read is still the old copy; the page's fresh read isn't.
    expect(await list(b.app)).toHaveLength(0);
    expect(await list(b.app, { "x-amicable-fresh": "1" })).toHaveLength(1);
  });
});
