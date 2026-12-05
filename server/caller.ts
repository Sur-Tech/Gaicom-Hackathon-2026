// Outbound phone calls through Twilio (optional). Needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
// and TWILIO_FROM_NUMBER. The call speaks one short message with inline TwiML: no webhook,
// no two-way conversation.
export class Caller {
  constructor(private cfg: { sid: string; token: string; from: string } | null, private fetchFn: typeof fetch = fetch) {}

  static fromEnv(fetchFn: typeof fetch = fetch): Caller {
    const e = process.env;
    const sid = e.TWILIO_ACCOUNT_SID?.trim();
    const token = e.TWILIO_AUTH_TOKEN?.trim();
    const from = e.TWILIO_FROM_NUMBER?.trim();
    return new Caller(sid && token && from ? { sid, token, from } : null, fetchFn);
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

  async call(to: string, message: string): Promise<{ sid: string; status: string }> {
    if (!this.cfg) throw new Error("Calling isn't connected.");
    const body = new URLSearchParams({ To: to, From: this.cfg.from, Twiml: Caller.twiml(message) });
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
