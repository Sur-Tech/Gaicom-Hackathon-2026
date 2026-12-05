// Accounts and sessions. Passwords are hashed with scrypt (Node built-in); sessions are
// random tokens kept in an httpOnly cookie and stored only as SHA-256 hashes.
import crypto from "node:crypto";
import { tx, type DB } from "./db";
import type { Role } from "../shared/platform";

export const SESSION_COOKIE = "sd_session";
/** Stored as the password hash of Google-only accounts. Not a valid scrypt hash, so no password matches it. */
const NO_PASSWORD = "none$google";
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** Sessions made with "Remember me" turned off: a browser-session cookie, and this long on the server. */
export const SHORT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** A password reset link works once, for this long. */
export const RESET_TTL_MS = 20 * 60 * 1000;
/** Reset emails one account can be sent per hour (more requests get the same answer, but no email). */
export const MAX_RESETS_PER_HOUR = 3;
/** Wrong passwords for one email (within LOCK_MS of the first) before sign-in is locked for LOCK_MS. */
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MS = 15 * 60 * 1000;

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

  /**
   * Returns the user, or null for a wrong email or password (same answer for both). After
   * MAX_FAILED_LOGINS wrong tries the email is locked for LOCK_MS; unknown emails are counted
   * and locked the same way, so a lock says nothing about whether an account exists.
   */
  async checkCredentials(email: string, password: string): Promise<SessionUser | null> {
    email = email.trim().toLowerCase();
    const locked = this.lockedFor(email);
    if (locked > 0) {
      const mins = Math.ceil(locked / 60_000);
      throw new AuthError(429, `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? "" : "s"}, or reset your password.`);
    }
    const row = this.db.prepare("SELECT id, email, name, password_hash FROM users WHERE email = ?").get(email) as
      | { id: string; email: string; name: string; password_hash: string }
      | undefined;
    let ok = false;
    if (row) ok = await verifyPassword(password, row.password_hash);
    else await verifyPassword(password, await DUMMY_HASH()); // similar timing for unknown emails
    if (!ok || !row) {
      this.recordFailure(email);
      return null;
    }
    this.db.prepare("DELETE FROM login_failures WHERE email = ?").run(email);
    return { id: row.id, email: row.email, name: row.name };
  }

  /** How long sign-in stays locked for this email (0 = not locked). */
  private lockedFor(email: string): number {
    const row = this.db.prepare("SELECT locked_until FROM login_failures WHERE email = ?").get(email) as { locked_until: number | null } | undefined;
    return Math.max(0, (row?.locked_until ?? 0) - this.clock());
  }

  private recordFailure(email: string): void {
    const now = this.clock();
    const row = this.db.prepare("SELECT count, first_at FROM login_failures WHERE email = ?").get(email) as { count: number; first_at: number } | undefined;
    // A fresh count once the last lock or LOCK_MS since the first wrong try has passed.
    const fresh = !row || now - row.first_at >= LOCK_MS || row.count >= MAX_FAILED_LOGINS;
    const count = fresh ? 1 : row.count + 1;
    this.db
      .prepare(
        "INSERT INTO login_failures (email, count, first_at, locked_until) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(email) DO UPDATE SET count = excluded.count, first_at = excluded.first_at, locked_until = excluded.locked_until",
      )
      .run(email, count, fresh ? now : row!.first_at, count >= MAX_FAILED_LOGINS ? now + LOCK_MS : null);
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

  /** A new signed-in session (also records the sign-in time). remember: false = a short session. */
  createSession(userId: string, opts: { remember?: boolean } = {}): string {
    const now = this.clock();
    const ttl = opts.remember === false ? SHORT_SESSION_TTL_MS : SESSION_TTL_MS;
    this.db
      .prepare("INSERT INTO user_state (user_id, last_login_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_login_at = excluded.last_login_at")
      .run(userId, now);
    const secret = this.secret();
    if (secret) {
      // i = when it was issued, so a password reset can sign out cookies made before it.
      const payload = Buffer.from(JSON.stringify({ u: userId, e: now + ttl, i: now })).toString("base64url");
      return `v1.${payload}.${this.sign(payload, secret)}`;
    }
    const token = crypto.randomBytes(32).toString("base64url");
    this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").run(userId, now);
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(tokenHash(token), userId, now, now + ttl);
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
      let claims: { u?: string; e?: number; i?: number };
      try { claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
      if (!claims.u || !claims.e || claims.e < this.clock()) return null;
      // A password reset signs out every session made before it (signed cookies have no row to delete).
      const reset = this.db.prepare("SELECT MAX(used_at) AS at FROM password_resets WHERE user_id = ? AND used_at IS NOT NULL").get(claims.u) as { at: number | null } | undefined;
      if (reset?.at && (claims.i ?? 0) < reset.at) return null;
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

  // ---------- forgot password ----------

  /**
   * Start a password reset. Returns the one-time token to send to the user, or null when there
   * is no such account or it has asked too often; callers must answer the visitor the same way
   * either way. Cancels the account's earlier unused links.
   */
  requestReset(email: string): { token: string; user: SessionUser } | null {
    const user = this.db.prepare("SELECT id, email, name FROM users WHERE email = ?").get(email.trim().toLowerCase()) as SessionUser | undefined;
    if (!user) return null;
    const now = this.clock();
    return tx(this.db, () => {
      this.db.prepare("DELETE FROM password_resets WHERE created_at < ?").run(now - 24 * 3600_000);
      const recent = this.db.prepare("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > ?").get(user.id, now - 3600_000) as { n: number };
      if (recent.n >= MAX_RESETS_PER_HOUR) return null;
      this.db.prepare("UPDATE password_resets SET expires_at = ? WHERE user_id = ? AND used_at IS NULL AND expires_at > ?").run(now, user.id, now);
      const token = crypto.randomBytes(32).toString("base64url");
      this.db.prepare("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(tokenHash(token), user.id, now, now + RESET_TTL_MS);
      return { token, user };
    });
  }

  /**
   * Finish a reset: check the token (unused, unexpired) and the new password, save it, use up
   * the token, and sign the account out everywhere. Also lifts a wrong-password lock.
   */
  async resetPassword(token: string, password: string): Promise<SessionUser> {
    const problem = passwordProblem(password);
    if (problem) throw new AuthError(400, problem);
    const live = () => {
      if (!token || token.length > 100) return undefined;
      const row = this.db
        .prepare("SELECT r.token_hash, u.id, u.email, u.name FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ?")
        .get(tokenHash(token), this.clock()) as (SessionUser & { token_hash: string }) | undefined;
      return row;
    };
    const expired = () => new AuthError(400, "This reset link has expired or was already used. Ask for a new one.");
    if (!live()) throw expired();
    const hash = await hashPassword(password);
    return tx(this.db, () => {
      const row = live(); // checked again: the link may have been used while we were hashing
      if (!row) throw expired();
      const now = this.clock();
      this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, row.id);
      this.db.prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ?").run(now, row.token_hash);
      this.db.prepare("UPDATE password_resets SET expires_at = ? WHERE user_id = ? AND used_at IS NULL AND expires_at > ?").run(now, row.id, now);
      this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.id);
      this.db.prepare("DELETE FROM login_failures WHERE email = ?").run(row.email);
      return { id: row.id, email: row.email, name: row.name };
    });
  }

  // ---------- the business a user last worked in (follows them to any browser) ----------

  lastBusiness(userId: string): string | null {
    const row = this.db.prepare("SELECT last_business_id FROM user_state WHERE user_id = ?").get(userId) as { last_business_id: string | null } | undefined;
    return row?.last_business_id ?? null;
  }

  /** Remember the business a user switched to. Only a business they belong to. */
  setLastBusiness(userId: string, businessId: string): void {
    if (!/^[0-9a-f-]{36}$/.test(businessId) || !this.roleIn(userId, businessId)) throw new AuthError(404, "Business not found.");
    this.db
      .prepare("INSERT INTO user_state (user_id, last_business_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_business_id = excluded.last_business_id")
      .run(userId, businessId);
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
