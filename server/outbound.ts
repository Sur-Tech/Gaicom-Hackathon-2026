// The log of every email Amicable sent and call it placed: full text (so "do that same
// follow-up for the flour vendor" can reuse it), provider id, and latest status. Twilio reports
// call progress to POST /api/b/:bid/hooks/twilio/call-status, checked with Twilio's signature.
import crypto from "node:crypto";
import type { DB } from "./db";

export type Channel = "email" | "call";
export interface OutboundEntry {
  id: string;
  channel: Channel;
  to: string;
  toName: string | null;
  subject: string | null;
  body: string;
  status: string;
  providerId: string | null;
  detail: string | null;
  actor: string | null;
  createdAt: number;
  updatedAt: number;
}
interface Row { id: string; channel: Channel; to_address: string; to_name: string | null; subject: string | null; body: string; status: string; provider_id: string | null; detail: string | null; actor: string | null; created_at: number; updated_at: number }
const toEntry = (r: Row): OutboundEntry => ({
  id: r.id, channel: r.channel, to: r.to_address, toName: r.to_name, subject: r.subject, body: r.body, status: r.status,
  providerId: r.provider_id, detail: r.detail, actor: r.actor, createdAt: r.created_at, updatedAt: r.updated_at,
});

/** Call statuses Twilio sends, in the order a call moves through them. */
export const CALL_STATUSES = ["queued", "initiated", "ringing", "in-progress", "completed", "busy", "no-answer", "failed", "canceled"];

export class OutboundLog {
  constructor(private db: DB, private clock: () => number = Date.now) {}

  add(bid: string, e: { channel: Channel; to: string; toName?: string | null; subject?: string | null; body: string; status: string; providerId?: string | null; detail?: string | null; actor?: string | null }): OutboundEntry {
    const id = crypto.randomUUID();
    const now = this.clock();
    this.db
      .prepare(
        "INSERT INTO outbound_log (id, business_id, channel, to_address, to_name, subject, body, status, provider_id, detail, actor, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, bid, e.channel, e.to, e.toName ?? null, e.subject ?? null, e.body.slice(0, 10_000), e.status, e.providerId ?? null, e.detail?.slice(0, 500) ?? null, e.actor ?? null, now, now);
    return this.get(bid, id)!;
  }

  get(bid: string, id: string): OutboundEntry | null {
    const r = this.db.prepare("SELECT * FROM outbound_log WHERE business_id = ? AND id = ?").get(bid, id) as Row | undefined;
    return r ? toEntry(r) : null;
  }

  list(bid: string, opts: { channel?: Channel; limit?: number } = {}): OutboundEntry[] {
    const rows = this.db
      .prepare(`SELECT * FROM outbound_log WHERE business_id = ?${opts.channel ? " AND channel = ?" : ""} ORDER BY created_at DESC LIMIT ?`)
      .all(...(opts.channel ? [bid, opts.channel] : [bid]), Math.min(Math.max(opts.limit ?? 50, 1), 500)) as unknown as Row[];
    return rows.map(toEntry);
  }

  /** A status update from Twilio for one of this business's calls. Returns the entry, or null if it isn't ours. */
  callStatus(bid: string, callSid: string, status: string, durationSec: number | null): OutboundEntry | null {
    const r = this.db.prepare("SELECT * FROM outbound_log WHERE business_id = ? AND channel = 'call' AND provider_id = ?").get(bid, callSid) as Row | undefined;
    if (!r || !CALL_STATUSES.includes(status)) return null;
    const detail = durationSec !== null && Number.isFinite(durationSec) ? `${durationSec} s` : r.detail;
    this.db.prepare("UPDATE outbound_log SET status = ?, detail = ?, updated_at = ? WHERE id = ?").run(status, detail, this.clock(), r.id);
    return this.get(bid, r.id);
  }
}

/**
 * Twilio's request signature (X-Twilio-Signature): base64 HMAC-SHA1, keyed by the auth token,
 * of the full URL followed by each POST parameter name and value, sorted by name.
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return crypto.createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function validTwilioSignature(authToken: string, url: string, params: Record<string, string>, given: string | undefined): boolean {
  if (!given) return false;
  const want = Buffer.from(twilioSignature(authToken, url, params));
  const got = Buffer.from(given);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
