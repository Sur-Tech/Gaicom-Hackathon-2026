// Outgoing email through SMTP (optional). Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and
// EMAIL_FROM in .env (a Gmail app password works: smtp.gmail.com, port 465). Without them,
// Amicable still writes the draft but says email isn't connected yet.
import nodemailer from "nodemailer";

export interface OutgoingEmail { to: string; toName?: string | null; subject: string; text: string; replyTo?: string | null; fromName?: string | null }
export type SendFn = (mail: OutgoingEmail & { from: string }) => Promise<{ messageId?: string }>;

export class Mailer {
  constructor(private from: string | null, private sendFn: SendFn | null) {}

  static fromEnv(): Mailer {
    const e = process.env;
    const host = e.SMTP_HOST?.trim();
    const user = e.SMTP_USER?.trim();
    const pass = e.SMTP_PASS?.trim();
    if (!host || !user || !pass) return new Mailer(null, null);
    const port = Number(e.SMTP_PORT) || 465;
    const transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
    const from = e.EMAIL_FROM?.trim() || user;
    return new Mailer(from, async (m) => {
      const info = await transport.sendMail({
        from: m.fromName ? { name: m.fromName, address: m.from } : m.from,
        to: m.toName ? { name: m.toName, address: m.to } : m.to,
        subject: m.subject, text: m.text, replyTo: m.replyTo ?? undefined,
      });
      return { messageId: info.messageId };
    });
  }

  get configured(): boolean {
    return !!this.sendFn && !!this.from;
  }

  /** Which SMTP settings are missing on the server (empty when email can be sent). */
  static missingEnv(): string[] {
    const e = process.env;
    return (["SMTP_HOST", "SMTP_USER", "SMTP_PASS"] as const).filter((k) => !e[k]?.trim());
  }

  async send(mail: OutgoingEmail): Promise<{ messageId?: string }> {
    if (!this.sendFn || !this.from) throw new Error("Email isn't connected.");
    return this.sendFn({ ...mail, from: this.from });
  }
}
