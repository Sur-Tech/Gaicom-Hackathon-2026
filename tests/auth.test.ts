// Accounts over the real HTTP API: remember me, sessions that survive a restart, forgot
// password (token lifecycle, no account enumeration, email or console delivery), the
// wrong-password lock, the saved last business, and access without a valid session.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeEnv, register, T0, type Env } from "./helpers";
import { openDb } from "../server/db";
import { AI } from "../server/ai/client";
import { Services } from "../server/services";
import { buildApp } from "../server/app";
import { Mailer, type OutgoingEmail } from "../server/mailer";

const PASSWORD = "password123"; // what helpers.register() signs up with

/** A mailer that keeps what it would have sent. */
function fakeMailer() {
  const sent: OutgoingEmail[] = [];
  const mailer = new Mailer("amicable@test.example", async (m) => {
    sent.push(m);
    return { messageId: `m${sent.length}` };
  });
  const tokenIn = (m: OutgoingEmail) => /#token=([\w-]+)/.exec(m.text)?.[1] ?? "";
  return { mailer, sent, tokenIn, lastToken: () => tokenIn(sent[sent.length - 1]) };
}

const login = (env: Env, email: string, password: string, remember?: boolean) =>
  env.app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password, ...(remember === undefined ? {} : { remember }) } });
const me = async (env: Env, cookie?: string) =>
  (await env.app.inject({ url: "/api/auth/me", cookies: cookie ? { sd_session: cookie } : {} })).json();
const sessionCookie = (res: { cookies: { name: string; value: string; maxAge?: number }[] }) => res.cookies.find((c) => c.name === "sd_session");
const forgot = (env: Env, email: string) => env.app.inject({ method: "POST", url: "/api/auth/forgot", payload: { email } });
const reset = (env: Env, token: string, password: string) => env.app.inject({ method: "POST", url: "/api/auth/reset", payload: { token, password } });
/** The forgot-password request has sent its email in the background; let it finish. */
const flush = () => new Promise((r) => setImmediate(r));

afterEach(() => vi.restoreAllMocks());

describe("registration, sign-in and remember me", () => {
  it("signs up and signs in; a wrong password and an unknown email get the same answer", async () => {
    const env = await makeEnv();
    const { cookies } = await register(env.app, { email: "pat@test.example", name: "Pat" });
    expect((await me(env, cookies.sd_session)).user.email).toBe("pat@test.example");

    const ok = await login(env, "PAT@test.example", PASSWORD);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.name).toBe("Pat");
    const wrong = await login(env, "pat@test.example", "nope12345");
    const unknown = await login(env, "nobody@test.example", "nope12345");
    expect([wrong.statusCode, unknown.statusCode]).toEqual([401, 401]);
    expect(wrong.json()).toEqual(unknown.json());
  });

  it("remember me (the default) keeps a 14-day cookie; turned off, a browser-session cookie and a 12-hour session", async () => {
    const env = await makeEnv();
    await register(env.app, { email: "pat@test.example" });

    const kept = sessionCookie(await login(env, "pat@test.example", PASSWORD))!;
    expect(kept.maxAge).toBe(14 * 24 * 3600);
    const brief = sessionCookie(await login(env, "pat@test.example", PASSWORD, false))!;
    expect(brief.maxAge).toBeUndefined();

    env.advance(13 * 3600_000);
    expect((await me(env, kept.value)).user).not.toBeNull();
    expect((await me(env, brief.value)).user).toBeNull();
    env.advance(14 * 24 * 3600_000);
    expect((await me(env, kept.value)).user).toBeNull();
  });

  it("stays signed in, in the same business, after the server restarts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amicable-auth-"));
    const file = path.join(dir, "app.db");
    const boot = async () => {
      const db = openDb(file);
      const s = new Services({ db, ai: new AI({ client: null, db }), uploadsDir: dir, clock: () => T0, mailer: new Mailer(null, null) });
      return { db, app: (await buildApp({ services: s })).app };
    };

    const first = await boot();
    const { cookies, bid } = await register(first.app, { email: "pat@test.example", business: { name: "Pat's Place" } });
    const other = await first.app.inject({ method: "POST", url: "/api/businesses", cookies, payload: { name: "Second Shop" } });
    await first.app.inject({ method: "PUT", url: "/api/auth/last-business", cookies, payload: { businessId: other.json().id } });
    await first.app.close();
    first.db.close();

    const second = await boot();
    const after = (await second.app.inject({ url: "/api/auth/me", cookies })).json();
    expect(after.user.email).toBe("pat@test.example");
    expect(after.lastBusinessId).toBe(other.json().id);
    expect(after.businesses.map((b: { id: string }) => b.id).sort()).toEqual([bid, other.json().id].sort());
    await second.app.close();
    second.db.close();
  });
});

describe("forgot password", () => {
  it("answers exactly the same for an unknown email, and only emails real accounts", async () => {
    const m = fakeMailer();
    const env = await makeEnv({ mailer: m.mailer, appUrl: "https://amicable.test/" });
    await register(env.app, { email: "pat@test.example", name: "Pat" });

    const known = await forgot(env, "Pat@Test.example");
    const unknown = await forgot(env, "nobody@test.example");
    await flush();
    expect([known.statusCode, unknown.statusCode]).toEqual([200, 200]);
    expect(known.json()).toEqual(unknown.json());
    expect(known.json()).toEqual({ ok: true, delivery: "email" });
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0].to).toBe("pat@test.example");
    expect(m.sent[0].text).toContain("https://amicable.test/reset-password#token=");
  });

  it("stores only a hash of the token, and only hashes of session tokens", async () => {
    const m = fakeMailer();
    const env = await makeEnv({ mailer: m.mailer });
    const { cookies } = await register(env.app, { email: "pat@test.example" });
    await forgot(env, "pat@test.example");
    await flush();
    const token = m.lastToken();
    expect(token.length).toBeGreaterThanOrEqual(40);

    const dump = JSON.stringify([
      env.s.db.prepare("SELECT * FROM password_resets").all(),
      env.s.db.prepare("SELECT * FROM sessions").all(),
      env.s.db.prepare("SELECT * FROM users").all(),
    ]);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(cookies.sd_session);
    expect(dump).not.toContain(PASSWORD);
  });

  it("resets the password once: signs out every old session, then signs this browser in", async () => {
    const m = fakeMailer();
    const env = await makeEnv({ mailer: m.mailer });
    const { cookies } = await register(env.app, { email: "pat@test.example" });
    await forgot(env, "pat@test.example");
    await flush();
    const token = m.lastToken();

    const weak = await reset(env, token, "short");
    expect(weak.statusCode).toBe(400);
    expect((await reset(env, "not-a-real-token", "newpassword9")).statusCode).toBe(400);

    const done = await reset(env, token, "newpassword9"); // the weak try didn't use up the link
    expect(done.statusCode).toBe(200);
    expect(done.json().user.email).toBe("pat@test.example");
    expect((await me(env, sessionCookie(done)!.value)).user.email).toBe("pat@test.example");
    expect((await me(env, cookies.sd_session)).user).toBeNull();

    expect((await login(env, "pat@test.example", PASSWORD)).statusCode).toBe(401);
    expect((await login(env, "pat@test.example", "newpassword9")).statusCode).toBe(200);

    const again = await reset(env, token, "anotherpass7");
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toMatch(/expired or was already used/);
  });

  it("links expire after 20 minutes, and a new request cancels the earlier link", async () => {
    const m = fakeMailer();
    const env = await makeEnv({ mailer: m.mailer });
    await register(env.app, { email: "pat@test.example" });

    await forgot(env, "pat@test.example");
    await flush();
    const first = m.lastToken();
    await forgot(env, "pat@test.example");
    await flush();
    const second = m.lastToken();
    expect(second).not.toBe(first);
    expect((await reset(env, first, "newpassword9")).statusCode).toBe(400);

    env.advance(21 * 60_000);
    expect((await reset(env, second, "newpassword9")).statusCode).toBe(400);
  });

  it("sends at most 3 links an hour per account, with the same answer either way", async () => {
    const m = fakeMailer();
    const env = await makeEnv({ mailer: m.mailer });
    await register(env.app, { email: "pat@test.example" });
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push((await forgot(env, "pat@test.example")).json());
    await flush();
    expect(m.sent).toHaveLength(3);
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);

    env.advance(61 * 60_000);
    await forgot(env, "pat@test.example");
    await flush();
    expect(m.sent).toHaveLength(4);
  });

  it("without email set up, prints the link in the server terminal and never returns it", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const env = await makeEnv(); // no SMTP
    await register(env.app, { email: "pat@test.example" });
    const res = await forgot(env, "pat@test.example");
    await flush();
    expect(res.json()).toEqual({ ok: true, delivery: "console" });
    expect(res.body).not.toContain("token");

    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes("password reset link"))!;
    const token = /#token=([\w-]+)/.exec(line)![1];
    expect((await reset(env, token, "newpassword9")).statusCode).toBe(200);
  });

  it("rate-limits requests from one address", async () => {
    const env = await makeEnv();
    vi.spyOn(console, "info").mockImplementation(() => {});
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await forgot(env, "someone@test.example")).statusCode);
    expect(codes.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(codes[5]).toBe(429);
  });
});

describe("wrong-password lock", () => {
  it("locks an email after 5 wrong passwords, even with the right one, for 15 minutes", async () => {
    const env = await makeEnv();
    await register(env.app, { email: "pat@test.example" });
    for (let i = 0; i < 5; i++) expect((await login(env, "pat@test.example", "wrong-pass1")).statusCode).toBe(401);

    const locked = await login(env, "pat@test.example", PASSWORD);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toMatch(/Too many wrong passwords/);

    env.advance(15 * 60_000);
    expect((await login(env, "pat@test.example", PASSWORD)).statusCode).toBe(200);
  });

  it("locks unknown emails the same way, so a lock doesn't reveal an account", async () => {
    const env = await makeEnv();
    await register(env.app, { email: "pat@test.example" });
    for (let i = 0; i < 5; i++) {
      await login(env, "pat@test.example", "wrong-pass1");
      await login(env, "ghost@test.example", "wrong-pass1");
    }
    const real = await login(env, "pat@test.example", "wrong-pass1");
    const ghost = await login(env, "ghost@test.example", "wrong-pass1");
    expect([real.statusCode, ghost.statusCode]).toEqual([429, 429]);
    expect(real.json()).toEqual(ghost.json());
  });

  it("a password reset lifts the lock", async () => {
    const m = fakeMailer();
    const env = await makeEnv({ mailer: m.mailer });
    await register(env.app, { email: "pat@test.example" });
    for (let i = 0; i < 5; i++) await login(env, "pat@test.example", "wrong-pass1");
    await forgot(env, "pat@test.example");
    await flush();
    await reset(env, m.lastToken(), "newpassword9");
    expect((await login(env, "pat@test.example", "newpassword9")).statusCode).toBe(200);
  });
});

describe("access without a valid session", () => {
  it("can't read or change a business, or save a business that isn't yours", async () => {
    const env = await makeEnv();
    const pat = await register(env.app, { email: "pat@test.example", business: { name: "Pat's Place" } });
    const sam = await register(env.app, { email: "sam@test.example", business: { name: "Sam's Shop" } });

    expect((await env.app.inject({ url: `/api/b/${pat.bid}` })).statusCode).toBe(401);
    expect((await env.app.inject({ url: `/api/b/${pat.bid}`, cookies: { sd_session: "made-up" } })).statusCode).toBe(401);
    expect((await env.app.inject({ url: `/api/b/${pat.bid}`, cookies: sam.cookies })).statusCode).toBe(404);
    const rename = (cookies: Record<string, string>) => env.app.inject({ method: "PUT", url: `/api/b/${pat.bid}/profile`, cookies, payload: { name: "Mine now" } });
    expect((await rename({})).statusCode).toBe(401);
    expect((await rename(sam.cookies)).statusCode).toBe(404);
    expect(env.s.platform.getBusiness(pat.bid).name).toBe("Pat's Place");

    const put = (cookies: Record<string, string>, businessId: string) =>
      env.app.inject({ method: "PUT", url: "/api/auth/last-business", cookies, payload: { businessId } });
    expect((await put({}, pat.bid)).statusCode).toBe(401);
    expect((await put(sam.cookies, pat.bid)).statusCode).toBe(404);
    expect((await put(pat.cookies, pat.bid)).statusCode).toBe(200);
    expect((await me(env, pat.cookies.sd_session)).lastBusinessId).toBe(pat.bid);
  });

  it("signing out ends the session on the server", async () => {
    const env = await makeEnv();
    const { cookies } = await register(env.app, { email: "pat@test.example" });
    await env.app.inject({ method: "POST", url: "/api/auth/logout", cookies });
    expect((await me(env, cookies.sd_session)).user).toBeNull();
  });
});
