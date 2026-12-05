// Accounts and sessions. Passwords are hashed with scrypt (Node built-in); sessions are
// random tokens kept in an httpOnly cookie and stored only as SHA-256 hashes.
import crypto from "node:crypto";
import { tx, type DB } from "./db";
import type { Role } from "../shared/platform";

export const SESSION_COOKIE = "sd_session";
/** Stored as the password hash of Google-only accounts. Not a valid scrypt hash, so no password matches it. */
const NO_PASSWORD = "none$google";
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export class AuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// Async scrypt runs on libuv's thread pool, so hashing never blocks other requests.
function scrypt(password: string, salt: Buffer, keylen: number, N: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, keylen, { N, r: SCRYPT.r, p: SCRYPT.p }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, SCRYPT.keylen, SCRYPT.N);
  return `scrypt$${SCRYPT.N}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, saltB64, hashB64] = stored.split("$");
  if (scheme !== "scrypt" || !n || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, Number(n));
  return crypto.timingSafeEqual(expected, actual);
}

/** Basic strength rule: 8+ characters with a letter and a number. */
export function passwordProblem(password: string): string | null {
  if (password.length < 8) return "Use at least 8 characters for your password.";
  if (password.length > 200) return "That password is too long.";
  if (!/[a-z]/i.test(password) || !/\d/.test(password)) return "Use at least one letter and one number in your password.";
  return null;
}

const tokenHash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
let dummyHash: Promise<string> | null = null;
const DUMMY_HASH = () => (dummyHash ??= hashPassword("timing-equalizer-1"));

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

/** A validated sign-up with its password already hashed, ready to insert. */
export interface PreparedUser {
  email: string;
  name: string;
  passwordHash: string;
}

export class Auth {
  constructor(private db: DB, private clock: () => number = Date.now) {}

  private emailTaken(email: string): void {
    if (this.db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
      throw new AuthError(409, "An account with that email already exists. Try signing in.");
    }
  }

  /** Validate a sign-up and hash its password (the slow part), without writing anything. */
  async prepareUser(input: { email: string; name: string; password: string }): Promise<PreparedUser> {
    const problem = passwordProblem(input.password);
    if (problem) throw new AuthError(400, problem);
    const email = input.email.trim().toLowerCase();
    this.emailTaken(email);
    return { email, name: input.name.trim(), passwordHash: await hashPassword(input.password) };
  }

  /** Insert a prepared user. Synchronous, so it can run inside a database transaction. */
  insertUser(p: PreparedUser): SessionUser {
    this.emailTaken(p.email); // another sign-up may have taken the email while we were hashing
    const id = crypto.randomUUID();
    this.db
      .prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, p.email, p.name, p.passwordHash, this.clock());
    return { id, email: p.email, name: p.name };
  }

  async createUser(input: { email: string; name: string; password: string }): Promise<SessionUser> {
    return this.insertUser(await this.prepareUser(input));
  }

  /** Returns the user, or null for a wrong email or password (same answer for both). */
  async checkCredentials(email: string, password: string): Promise<SessionUser | null> {
    const row = this.db.prepare("SELECT id, email, name, password_hash FROM users WHERE email = ?").get(email.trim().toLowerCase()) as
      | { id: string; email: string; name: string; password_hash: string }
      | undefined;
    if (!row) {
      await verifyPassword(password, await DUMMY_HASH()); // similar timing for unknown emails
      return null;
    }
    return (await verifyPassword(password, row.password_hash)) ? { id: row.id, email: row.email, name: row.name } : null;
  }

  /**
   * The account for a verified Google profile. Order: an account already linked to this Google
   * id; else an account with the same (Google-verified) email, which gets linked; else a new
   * account. New Google-only accounts have no password, so password sign-in never matches them.
   */
  userForGoogle(profile: { sub: string; email: string; name: string }): SessionUser & { created: boolean } {
    return tx(this.db, () => {
      const linked = this.db
        .prepare("SELECT u.id, u.email, u.name FROM oauth_accounts o JOIN users u ON u.id = o.user_id WHERE o.provider = 'google' AND o.subject = ?")
        .get(profile.sub) as SessionUser | undefined;
      if (linked) return { ...linked, created: false };

      const email = profile.email.trim().toLowerCase();
      const existing = this.db.prepare("SELECT id, email, name FROM users WHERE email = ?").get(email) as SessionUser | undefined;
      const user = existing ?? { id: crypto.randomUUID(), email, name: profile.name.trim().slice(0, 80) || email };
      if (!existing) {
        this.db
          .prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
          .run(user.id, user.email, user.name, NO_PASSWORD, this.clock());
      }
      this.db
        .prepare("INSERT INTO oauth_accounts (provider, subject, user_id, email, created_at) VALUES ('google', ?, ?, ?, ?)")
        .run(profile.sub, user.id, email, this.clock());
      return { ...user, created: !existing };
    });
  }

  /**
   * With SESSION_SECRET set (serverless hosting, where each instance has its own database),
   * the session is a signed cookie any instance can check without a database row.
   */
  private secret(): string | null {
    const s = process.env.SESSION_SECRET?.trim();
    return s && s.length >= 16 ? s : null;
  }
  private sign(payload: string, secret: string) {
    return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  }

  createSession(userId: string): string {
    const secret = this.secret();
    if (secret) {
      const payload = Buffer.from(JSON.stringify({ u: userId, e: this.clock() + SESSION_TTL_MS })).toString("base64url");
      return `v1.${payload}.${this.sign(payload, secret)}`;
    }
    const token = crypto.randomBytes(32).toString("base64url");
    const now = this.clock();
    this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").run(userId, now);
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(tokenHash(token), userId, now, now + SESSION_TTL_MS);
    return token;
  }

  userForToken(token: string | undefined): SessionUser | null {
    if (!token || token.length > 400) return null;
    const secret = this.secret();
    if (token.startsWith("v1.")) {
      const [, payload, sig] = token.split(".");
      if (!secret || !payload || !sig) return null;
      const want = Buffer.from(this.sign(payload, secret));
      const got = Buffer.from(sig);
      if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
      let claims: { u?: string; e?: number };
      try { claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
      if (!claims.u || !claims.e || claims.e < this.clock()) return null;
      return (this.db.prepare("SELECT id, email, name FROM users WHERE id = ?").get(claims.u) as SessionUser | undefined) ?? null;
    }
    if (token.length > 100) return null;
    const row = this.db
      .prepare("SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
      .get(tokenHash(token)) as (SessionUser & { expires_at: number }) | undefined;
    if (!row || row.expires_at < this.clock()) return null;
    return { id: row.id, email: row.email, name: row.name };
  }

  endSession(token: string | undefined): void {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash(token));
  }

  /** The user's role in a business, or null if they are not a member. */
  roleIn(userId: string, businessId: string): Role | null {
    const row = this.db.prepare("SELECT role FROM memberships WHERE user_id = ? AND business_id = ?").get(userId, businessId) as { role: Role } | undefined;
    return row?.role ?? null;
  }
}

const RANK: Record<Role, number> = { staff: 1, manager: 2, owner: 3 };
export function roleAtLeast(role: Role, needed: Role): boolean {
  return RANK[role] >= RANK[needed];
}
