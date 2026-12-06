// "Sign in with Google": the OAuth 2.0 authorization-code flow with PKCE, done on the server.
// No extra packages: Node's crypto checks the ID token's RS256 signature against Google's
// published keys. The client secret is only ever read from the environment (.env).
//
// Flow: /api/auth/google/start sends the browser to Google with a random `state`, `nonce` and
// PKCE challenge, and keeps those in a short-lived signed cookie. Google sends the browser back
// to /api/auth/google/callback, which checks `state` (CSRF), swaps the code for tokens, verifies
// the ID token (signature, issuer, audience = our client id, expiry, nonce) and starts a normal
// Amicable session. The callback always ends in a redirect to a clean URL.
import crypto from "node:crypto";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Must exactly match an "Authorized redirect URI" on the Google OAuth client. */
  redirectUri: string;
}

/** The parts of a verified Google account that Amicable uses. */
export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
}

export class GoogleAuthError extends Error {}

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const CLOCK_SKEW_MS = 60_000;
const KEYS_TTL_MS = 60 * 60_000;

/** Read GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI. Null (feature off) unless all three are set. */
export function googleConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GoogleConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const redirectUri = env.GOOGLE_REDIRECT_URI?.trim();
  if (!clientId && !clientSecret && !redirectUri) return null;
  if (!clientId || !clientSecret || !redirectUri) {
    console.warn("[config] Google sign-in is off: set all of GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI.");
    return null;
  }
  return { clientId, clientSecret, redirectUri };
}

/** Where to send the user after sign-in: only paths on this site ("/app"), never "//evil" or "/\evil". */
export function safeNext(next: unknown): string {
  return typeof next === "string" && next.length <= 500 && /^\/(?![/\\])/.test(next) && !/[\\\r\n]/.test(next) ? next : "/app";
}

const b64url = (buf: Buffer) => buf.toString("base64url");
const random = (bytes = 32) => b64url(crypto.randomBytes(bytes));

/** What the browser carries (in a signed, httpOnly cookie) between /start and /callback. */
export interface PendingLogin {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  expires: number;
  /** The sign-in page's "Remember me" box. false = a session that ends when the browser closes. */
  remember?: boolean;
}

type Jwk = crypto.JsonWebKeyInput["key"] & { kid?: string };

export class GoogleSignIn {
  /**
   * Signs the pending-login cookie. Derived from the client secret, so every server copy has the
   * same key: on serverless hosting (Vercel) the callback is often answered by a different
   * instance than /start was, or by a fresh one, because idle instances are recycled within
   * minutes while the visitor is choosing an account at Google.
   */
  private readonly cookieKey: Buffer;
  private keys: { at: number; list: Jwk[] } | null = null;

  constructor(
    readonly config: GoogleConfig,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly clock: () => number = Date.now,
  ) {
    this.cookieKey = crypto.createHmac("sha256", config.clientSecret).update("amicable|google-sign-in-cookie|v1").digest();
  }

  /** Start a login: the Google URL to redirect to, and the cookie value that must come back with it. */
  begin(next: string, opts: { remember?: boolean } = {}): { url: string; cookie: string; pending: PendingLogin } {
    const pending: PendingLogin = {
      state: random(), nonce: random(), verifier: random(48), next: safeNext(next), expires: this.clock() + 10 * 60_000, remember: opts.remember !== false,
    };
    const challenge = b64url(crypto.createHash("sha256").update(pending.verifier).digest());
    const url = new URL(AUTH_URL);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return { url: url.toString(), cookie: this.sealCookie(pending), pending };
  }

  /** Check the cookie's signature and expiry and that Google returned the same `state`. */
  checkCallback(cookie: string | undefined, state: unknown): PendingLogin {
    const pending = this.openCookie(cookie);
    if (!pending) throw new GoogleAuthError("missing or expired sign-in cookie");
    if (typeof state !== "string" || !safeEqual(state, pending.state)) throw new GoogleAuthError("state mismatch");
    return pending;
  }

  /** Swap the authorization code for tokens and return the verified profile. */
  async finish(code: string, pending: PendingLogin): Promise<GoogleProfile> {
    const res = await this.fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        redirect_uri: this.config.redirectUri,
        grant_type: "authorization_code",
        code_verifier: pending.verifier,
      }).toString(),
    });
    if (!res.ok) throw new GoogleAuthError(`token exchange failed (${res.status})`);
    const body = (await res.json()) as { id_token?: unknown };
    if (typeof body.id_token !== "string") throw new GoogleAuthError("no ID token in the token response");
    return this.verifyIdToken(body.id_token, pending.nonce);
  }

  /** Verify an ID token: RS256 signature by a current Google key, issuer, audience, expiry, nonce, verified email. */
  async verifyIdToken(token: string, nonce: string): Promise<GoogleProfile> {
    const parts = token.split(".");
    if (parts.length !== 3) throw new GoogleAuthError("malformed ID token");
    const [h, p, sig] = parts;
    const header = parseJson(h) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new GoogleAuthError("unexpected ID token algorithm");

    const jwk = await this.keyFor(header.kid);
    const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
    if (!crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), key, Buffer.from(sig, "base64url"))) {
      throw new GoogleAuthError("bad ID token signature");
    }

    const c = parseJson(p) as Record<string, unknown>;
    const now = this.clock();
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!ISSUERS.has(String(c.iss))) throw new GoogleAuthError("wrong issuer");
    if (!aud.includes(this.config.clientId)) throw new GoogleAuthError("ID token is for a different client");
    if (aud.length > 1 && c.azp !== this.config.clientId) throw new GoogleAuthError("wrong authorized party");
    if (typeof c.exp !== "number" || c.exp * 1000 < now - CLOCK_SKEW_MS) throw new GoogleAuthError("ID token expired");
    if (typeof c.iat === "number" && c.iat * 1000 > now + CLOCK_SKEW_MS) throw new GoogleAuthError("ID token issued in the future");
    if (typeof c.nonce !== "string" || !safeEqual(c.nonce, nonce)) throw new GoogleAuthError("nonce mismatch");
    if (typeof c.sub !== "string" || !c.sub || c.sub.length > 255) throw new GoogleAuthError("no account id");
    if (typeof c.email !== "string" || !c.email.includes("@")) throw new GoogleAuthError("no email");
    if (c.email_verified !== true && c.email_verified !== "true") throw new GoogleAuthError("email not verified");

    const email = c.email.trim().toLowerCase();
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 80) : email.split("@")[0];
    return { sub: c.sub, email, name };
  }

  private async keyFor(kid: string): Promise<Jwk> {
    const fresh = this.keys && this.clock() - this.keys.at < KEYS_TTL_MS;
    let key = fresh ? this.keys!.list.find((k) => k.kid === kid) : undefined;
    if (!key) {
      // Unknown key id: Google may have rotated its keys, so fetch them again.
      const res = await this.fetchFn(CERTS_URL);
      if (!res.ok) throw new GoogleAuthError(`could not load Google's keys (${res.status})`);
      const { keys } = (await res.json()) as { keys?: Jwk[] };
      this.keys = { at: this.clock(), list: Array.isArray(keys) ? keys : [] };
      key = this.keys.list.find((k) => k.kid === kid);
    }
    if (!key) throw new GoogleAuthError("ID token signed with an unknown key");
    return key;
  }

  private sealCookie(p: PendingLogin): string {
    const body = b64url(Buffer.from(JSON.stringify(p)));
    return `${body}.${b64url(crypto.createHmac("sha256", this.cookieKey).update(body).digest())}`;
  }

  private openCookie(value: string | undefined): PendingLogin | null {
    if (!value || value.length > 2000) return null;
    const [body, mac] = value.split(".");
    if (!body || !mac) return null;
    const expected = b64url(crypto.createHmac("sha256", this.cookieKey).update(body).digest());
    if (!safeEqual(mac, expected)) return null;
    try {
      const p = JSON.parse(Buffer.from(body, "base64url").toString()) as PendingLogin;
      return p.expires > this.clock() ? p : null;
    } catch {
      return null;
    }
  }
}

function parseJson(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString());
  } catch {
    throw new GoogleAuthError("malformed ID token");
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
