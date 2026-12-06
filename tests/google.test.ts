// Sign in with Google: the full redirect flow over the real HTTP API, with Google's token and
// key endpoints faked by a locally generated RSA key. No network, no real Google account.
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { makeEnv, T0, type Env } from "./helpers";
import { safeNext, type GoogleConfig } from "../server/googleAuth";

const CONFIG: GoogleConfig = { clientId: "client-123.apps.googleusercontent.com", clientSecret: "test-secret", redirectUri: "http://localhost:5173/api/auth/google/callback" };

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-key-1";
const JWK = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };

function signIdToken(claims: Record<string, unknown>, kid = KID, key = privateKey): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${enc({ alg: "RS256", kid, typ: "JWT" })}.${enc(claims)}`;
  return `${body}.${crypto.sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

type Claims = Record<string, unknown>;

/** A stand-in for Google: answers the token exchange with an ID token built by `claims(nonce)`. */
function fakeGoogle() {
  const state = {
    claims: (nonce: string): Claims => ({
      iss: "https://accounts.google.com", aud: CONFIG.clientId, sub: "google-sub-1", email: "Sam@Example.com", email_verified: true,
      name: "Sam Rivera", nonce, iat: Math.floor(T0 / 1000), exp: Math.floor(T0 / 1000) + 3600,
    }),
    tokenRequests: [] as URLSearchParams[],
    certFetches: 0,
    nonce: "",
    idToken: null as ((claims: Claims) => string) | null,
  };
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u === "https://www.googleapis.com/oauth2/v3/certs") {
      state.certFetches++;
      return new Response(JSON.stringify({ keys: [JWK] }), { status: 200 });
    }
    if (u === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init?.body));
      state.tokenRequests.push(form);
      if (form.get("code") !== "good-code") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      const claims = state.claims(state.nonce);
      return new Response(JSON.stringify({ id_token: (state.idToken ?? signIdToken)(claims) }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as typeof fetch;
  return { state, fetchFn };
}

async function setup() {
  const g = fakeGoogle();
  const env = await makeEnv({ google: CONFIG, googleFetch: g.fetchFn });
  return { env, g };
}

/** /start, then the callback as Google would call it. Returns the final redirect and any session cookie. */
async function signIn(env: Env, g: ReturnType<typeof fakeGoogle>, o: { next?: string; code?: string; state?: string; dropCookie?: boolean; remember?: boolean } = {}) {
  const q = new URLSearchParams({ ...(o.next ? { next: o.next } : {}), ...(o.remember === false ? { remember: "0" } : {}) }).toString();
  const start = await env.app.inject({ method: "GET", url: `/api/auth/google/start${q ? `?${q}` : ""}` });
  expect(start.statusCode).toBe(302);
  const google = new URL(String(start.headers.location));
  g.state.nonce = google.searchParams.get("nonce")!;
  const pending = start.cookies.find((c) => c.name === "sd_google")!;
  const qs = new URLSearchParams({ code: o.code ?? "good-code", state: o.state ?? google.searchParams.get("state")! });
  const cb = await env.app.inject({ method: "GET", url: `/api/auth/google/callback?${qs}`, cookies: o.dropCookie ? {} : { sd_google: pending.value } });
  const session = cb.cookies.find((c) => c.name === "sd_session" && c.value);
  return { start, google, cb, location: String(cb.headers.location), session };
}

const me = async (env: Env, session?: { value: string }) =>
  (await env.app.inject({ method: "GET", url: "/api/auth/me", cookies: session ? { sd_session: session.value } : {} })).json();

describe("Sign in with Google", () => {
  it("is off unless configured", async () => {
    const env = await makeEnv();
    expect((await me(env)).googleSignIn).toBe(false);
    const res = await env.app.inject({ method: "GET", url: "/api/auth/google/start" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/login?google=off");
  });

  it("sends the browser to Google with state, nonce and a PKCE challenge, in a signed httpOnly cookie", async () => {
    const { env, g } = await setup();
    expect((await me(env)).googleSignIn).toBe(true);
    const { start, google } = await signIn(env, g);
    expect(google.origin + google.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(google.searchParams.get("client_id")).toBe(CONFIG.clientId);
    expect(google.searchParams.get("redirect_uri")).toBe(CONFIG.redirectUri);
    expect(google.searchParams.get("scope")).toBe("openid email profile");
    expect(google.searchParams.get("code_challenge_method")).toBe("S256");
    expect(google.searchParams.get("state")!.length).toBeGreaterThan(30);
    expect(google.toString()).not.toContain(CONFIG.clientSecret);
    const cookie = start.cookies.find((c) => c.name === "sd_google")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    expect(cookie.path).toBe("/api/auth/google");
  });

  it("creates an account on first sign-in, signs in, and redirects to a clean URL", async () => {
    const { env, g } = await setup();
    const { location, session, cb } = await signIn(env, g, { next: "/app/tasks" });
    expect(location).toBe("/app/tasks");
    expect(session).toBeTruthy();
    // The single-use cookie is cleared.
    expect(cb.cookies.find((c) => c.name === "sd_google")?.value).toBe("");
    const m = await me(env, session);
    expect(m.user).toMatchObject({ email: "sam@example.com", name: "Sam Rivera" });
    expect(m.businesses).toEqual([]); // the app sends them to /onboarding/new
    // The code was exchanged with the secret and the PKCE verifier that matches the challenge.
    const form = g.state.tokenRequests[0];
    expect(form.get("client_secret")).toBe(CONFIG.clientSecret);
    expect(form.get("redirect_uri")).toBe(CONFIG.redirectUri);
    expect(form.get("code_verifier")).toBeTruthy();
  });

  it("keeps the session for 14 days, or only until the browser closes when Remember me is unticked", async () => {
    const { env, g } = await setup();
    const kept = (await signIn(env, g)).session!;
    expect(kept.maxAge).toBe(14 * 24 * 3600);
    const browserOnly = (await signIn(env, g, { remember: false })).session!;
    expect(browserOnly.maxAge).toBeUndefined();
    expect((await me(env, browserOnly)).user).toMatchObject({ email: "sam@example.com" });
  });

  it("signs the same Google account into the same Amicable account next time", async () => {
    const { env, g } = await setup();
    const first = await me(env, (await signIn(env, g)).session);
    g.state.claims = ((orig) => (n: string) => ({ ...orig(n), email: "sam.new@example.com", name: "Sam R." }))(g.state.claims);
    const second = await me(env, (await signIn(env, g)).session);
    expect(second.user.id).toBe(first.user.id);
    expect((env.s.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n).toBe(1);
  });

  it("links to an existing password account with the same verified email, which keeps its password and businesses", async () => {
    const { env, g } = await setup();
    const reg = await env.app.inject({
      method: "POST", url: "/api/auth/register",
      payload: { name: "Sam", email: "sam@example.com", password: "password123", business: { name: "Sam's Salon", categories: ["beauty"] } },
    });
    expect(reg.statusCode).toBe(201);
    const m = await me(env, (await signIn(env, g)).session);
    expect(m.user.id).toBe(reg.json().user.id);
    expect(m.businesses.map((b: { name: string }) => b.name)).toEqual(["Sam's Salon"]);
    const login = await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "sam@example.com", password: "password123" } });
    expect(login.statusCode).toBe(200);
  });

  it("gives Google-only accounts no usable password", async () => {
    const { env, g } = await setup();
    await signIn(env, g);
    for (const password of ["", "none$google", "password123"]) {
      const res = await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "sam@example.com", password } });
      expect(res.statusCode).toBe(401);
    }
  });

  it("rejects a callback whose state doesn't match (CSRF)", async () => {
    const { env, g } = await setup();
    const r = await signIn(env, g, { state: "attacker-state" });
    expect(r.location).toBe("/login?google=failed");
    expect(r.session).toBeUndefined();
    expect(g.state.tokenRequests).toHaveLength(0); // stopped before talking to Google
  });

  it("rejects a callback without the browser's sign-in cookie", async () => {
    const { env, g } = await setup();
    const r = await signIn(env, g, { dropCookie: true });
    expect(r.location).toBe("/login?google=failed");
    expect(r.session).toBeUndefined();
  });

  it("rejects a tampered or expired sign-in cookie", async () => {
    const { env, g } = await setup();
    const start = await env.app.inject({ method: "GET", url: "/api/auth/google/start" });
    const state = new URL(String(start.headers.location)).searchParams.get("state")!;
    const value = start.cookies.find((c) => c.name === "sd_google")!.value;
    const [body, mac] = value.split(".");
    const forged = JSON.parse(Buffer.from(body, "base64url").toString());
    forged.next = "/app/settings";
    const tampered = `${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${mac}`;
    const cb = (cookie: string) => env.app.inject({ method: "GET", url: `/api/auth/google/callback?code=good-code&state=${state}`, cookies: { sd_google: cookie } });
    expect((await cb(tampered)).headers.location).toBe("/login?google=failed");
    env.advance(11 * 60_000);
    expect((await cb(value)).headers.location).toBe("/login?google=failed");
  });

  it.each([
    ["for another app (audience)", { aud: "someone-else.apps.googleusercontent.com" }],
    ["from another issuer", { iss: "https://evil.example" }],
    ["expired", { exp: Math.floor(T0 / 1000) - 3600 }],
    ["with an unverified email", { email_verified: false }],
    ["with a different nonce", { nonce: "replayed" }],
  ])("rejects an ID token %s", async (_label, override) => {
    const { env, g } = await setup();
    g.state.claims = ((orig) => (n: string) => ({ ...orig(n), ...override }))(g.state.claims);
    const r = await signIn(env, g);
    expect(r.location).toBe("/login?google=failed");
    expect(r.session).toBeUndefined();
  });

  it("rejects an ID token signed by a key that isn't Google's", async () => {
    const { env, g } = await setup();
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    g.state.idToken = (claims) => signIdToken(claims, KID, other);
    expect((await signIn(env, g)).location).toBe("/login?google=failed");
  });

  it("fails cleanly when Google rejects the code, and when the visitor cancels", async () => {
    const { env, g } = await setup();
    expect((await signIn(env, g, { code: "bad-code" })).location).toBe("/login?google=failed");
    const res = await env.app.inject({ method: "GET", url: "/api/auth/google/callback?error=access_denied&state=x" });
    expect(res.headers.location).toBe("/login?google=cancelled");
  });

  it("caches Google's keys between sign-ins", async () => {
    const { env, g } = await setup();
    await signIn(env, g);
    await signIn(env, g);
    expect(g.state.certFetches).toBe(1);
  });

  it("only redirects to paths on this site after sign-in", async () => {
    for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "evil.com", "", "/app\\..\\x"]) expect(safeNext(bad)).toBe("/app");
    expect(safeNext("/app/tasks?x=1")).toBe("/app/tasks?x=1");
    const { env, g } = await setup();
    expect((await signIn(env, g, { next: "//evil.com" })).location).toBe("/app");
  });
});
