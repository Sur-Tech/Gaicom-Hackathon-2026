import crypto from "node:crypto";

/** Fixed-window in-memory rate limiter (single process). */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private limit: number, private windowMs: number) {}

  /** Returns true if the request is allowed. */
  hit(key: string, now = Date.now()): boolean {
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 10_000) this.prune(now);
      return true;
    }
    cur.count += 1;
    return cur.count <= this.limit;
  }

  private prune(now: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Kitchen staff sign in with a PIN and get a signed, expiring session cookie.
 * The PIN only lives in the server environment (KITCHEN_PIN).
 */
export class KitchenAuth {
  readonly cookieName = "kds_session";
  private readonly ttlMs = 12 * 60 * 60 * 1000;

  constructor(private pin: string | undefined, private secret: string) {}

  get configured(): boolean {
    return !!this.pin && this.pin.length >= 4;
  }

  login(candidate: unknown, now = Date.now()): string | null {
    if (!this.configured || typeof candidate !== "string") return null;
    if (!safeEqual(candidate, this.pin!)) return null;
    const exp = String(now + this.ttlMs);
    return `${exp}.${this.sign(exp)}`;
  }

  verify(token: string | undefined, now = Date.now()): boolean {
    if (!token) return false;
    const [exp, sig] = token.split(".");
    if (!exp || !sig || !safeEqual(sig, this.sign(exp))) return false;
    return Number(exp) > now;
  }

  private sign(value: string): string {
    return crypto.createHmac("sha256", this.secret).update(value).digest("base64url");
  }
}
