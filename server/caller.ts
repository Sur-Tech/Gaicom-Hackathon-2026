// Outbound phone calls through Twilio (optional). Needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
// and TWILIO_FROM_NUMBER (or TWILIO_PHONE_NUMBER). The call speaks one short message with
// inline TwiML: no two-way conversation. When the app knows its public address (PUBLIC_URL, or
// Vercel's production URL), Twilio reports the call's progress back to it (see outbound.ts).
import { validTwilioSignature } from "./outbound";

export class Caller {
  constructor(
    private cfg: { sid: string; token: string; from: string } | null,
    private fetchFn: typeof fetch = fetch,
    /** https://your-app.example (no trailing slash): where Twilio can reach the status webhook. */
    readonly publicUrl: string | null = null,
  ) {}

  static fromEnv(fetchFn: typeof fetch = fetch): Caller {
    const e = process.env;
    const sid = e.TWILIO_ACCOUNT_SID?.trim();
    const token = e.TWILIO_AUTH_TOKEN?.trim();
    const from = (e.TWILIO_FROM_NUMBER || e.TWILIO_PHONE_NUMBER)?.trim();
    const vercel = e.VERCEL_PROJECT_PRODUCTION_URL?.trim();
    const publicUrl = (e.PUBLIC_URL?.trim() || (vercel ? `https://${vercel}` : "")).replace(/\/+$/, "") || null;
    return new Caller(sid && token && from ? { sid, token, from } : null, fetchFn, publicUrl && /^https:\/\//.test(publicUrl) ? publicUrl : null);
  }

  /** What's missing to place calls, for a clear message (empty when calling works). */
  static missingEnv(): string[] {
    const e = process.env;
    return [
      !e.TWILIO_ACCOUNT_SID?.trim() && "TWILIO_ACCOUNT_SID",
      !e.TWILIO_AUTH_TOKEN?.trim() && "TWILIO_AUTH_TOKEN",
      !(e.TWILIO_FROM_NUMBER || e.TWILIO_PHONE_NUMBER)?.trim() && "TWILIO_FROM_NUMBER (or TWILIO_PHONE_NUMBER)",
    ].filter((x): x is string => !!x);
  }

  /** Did this webhook request really come from our Twilio account? */
  verify(url: string, params: Record<string, string>, signature: string | undefined): boolean {
    return !!this.cfg && validTwilioSignature(this.cfg.token, url, params, signature);
  }

  get configured(): boolean {
    return !!this.cfg;
  }

  /** Normalise a US-style number to E.164 (+1...). Returns null if it doesn't look like a phone number. */
  static e164(raw: string): string | null {
    const d = String(raw ?? "").replace(/[^\d+]/g, "");
    if (/^\+\d{10,15}$/.test(d)) return d;
    const digits = d.replace(/\D/g, "");
    if (digits.length === 10) return `+1${digits}`;
    if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
    return null;
  }

  static twiml(message: string): string {
    const esc = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    return `<Response><Say voice="Polly.Joanna">${esc}</Say><Pause length="1"/><Say voice="Polly.Joanna">${esc}</Say></Response>`;
  }

  async call(to: string, message: string, statusCallback: string | null = null): Promise<{ sid: string; status: string }> {
    if (!this.cfg) throw new Error("Calling isn't connected.");
    const body = new URLSearchParams({ To: to, From: this.cfg.from, Twiml: Caller.twiml(message) });
    if (statusCallback) {
      body.set("StatusCallback", statusCallback);
      body.set("StatusCallbackMethod", "POST");
      for (const ev of ["initiated", "ringing", "answered", "completed"]) body.append("StatusCallbackEvent", ev);
    }
    const res = await this.fetchFn(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.cfg.sid)}/Calls.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${this.cfg.sid}:${this.cfg.token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const out = (await res.json().catch(() => ({}))) as { sid?: string; status?: string; message?: string };
    if (!res.ok || !out.sid) throw new Error(out.message ? `Twilio: ${out.message}` : `Twilio answered HTTP ${res.status}`);
    return { sid: out.sid, status: out.status ?? "queued" };
  }
}
