// Accounts and sessions. Passwords are hashed with scrypt (Node built-in); sessions are
// random tokens kept in an httpOnly cookie and stored only as SHA-256 hashes.
import crypto from "node:crypto";
import type { DB } from "./db";
import type { Role } from "../shared/platform";

export const SESSION_COOKIE = "sd_session";
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export class AuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, saltB64, hashB64] = stored.split("$");
  if (scheme !== "scrypt" || !n || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, { N: Number(n), r: SCRYPT.r, p: SCRYPT.p });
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
const DUMMY_HASH = hashPassword("timing-equalizer-1");

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export class Auth {
  constructor(private db: DB, private clock: () => number = Date.now) {}

  createUser(input: { email: string; name: string; password: string }): SessionUser {
    const problem = passwordProblem(input.password);
    if (problem) throw new AuthError(400, problem);
    const email = input.email.trim().toLowerCase();
    if (this.db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
      throw new AuthError(409, "An account with that email already exists. Try signing in.");
    }
    const id = crypto.randomUUID();
    this.db
      .prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, email, input.name.trim(), hashPassword(input.password), this.clock());
    return { id, email, name: input.name.trim() };
  }

  /** Returns the user, or null for a wrong email or password (same answer for both). */
  checkCredentials(email: string, password: string): SessionUser | null {
    const row = this.db.prepare("SELECT id, email, name, password_hash FROM users WHERE email = ?").get(email.trim().toLowerCase()) as
      | { id: string; email: string; name: string; password_hash: string }
      | undefined;
    if (!row) {
      verifyPassword(password, DUMMY_HASH); // similar timing for unknown emails
      return null;
    }
    return verifyPassword(password, row.password_hash) ? { id: row.id, email: row.email, name: row.name } : null;
  }

  createSession(userId: string): string {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = this.clock();
    this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").run(userId, now);
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(tokenHash(token), userId, now, now + SESSION_TTL_MS);
    return token;
  }

  userForToken(token: string | undefined): SessionUser | null {
    if (!token || token.length > 100) return null;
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
