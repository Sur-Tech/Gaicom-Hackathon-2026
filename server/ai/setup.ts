// Two things Amicable uses to get better over time without the owner filling in forms:
//  • setupGaps: what's still missing for this business (no staff or suppliers saved, no
//    business phone/email/address, contacts without a phone or email). Amicable offers to fill
//    these in during a conversation, one question at a time, and saves the answers.
//  • pastActions: earlier emails, calls, orders, invoices, bookings, tasks and expenses with
//    their full details, so "do that same follow-up for the flour vendor" or "replicate last
//    Friday's order" can be repeated through the normal tools (which still ask for a yes).
import type { Services } from "../services";
import { formatCents } from "../../shared/pricing";
import { formatDateTime, localDate, zonedToEpoch } from "../../shared/time";

export interface SetupGap { key: string; ask: string }

export function setupGaps(s: Services, bid: string): SetupGap[] {
  const b = s.platform.getBusiness(bid);
  const gaps: SetupGap[] = [];
  const contacts = s.contacts.list(bid);
  const staff = contacts.filter((c) => c.kind === "staff");
  const suppliers = contacts.filter((c) => c.kind === "supplier");
  if (!staff.length) gaps.push({ key: "staff", ask: "Who works here? Names, roles, and a phone or email for each, so I can reach them (\"email the schedule to Sarah\")." });
  if (!suppliers.length) gaps.push({ key: "suppliers", ask: "Who are your main suppliers or vendors? Name, what they supply, and their email or phone." });
  const unreachable = contacts.filter((c) => !c.phone && !c.email).map((c) => c.name);
  if (unreachable.length) gaps.push({ key: "contact_details", ask: `There's no phone or email saved for ${unreachable.slice(0, 4).join(", ")}${unreachable.length > 4 ? " and others" : ""}.` });
  const missing = [!b.phone && "phone number", !b.email && "email", !b.address && "street address"].filter(Boolean);
  if (missing.length) gaps.push({ key: "business_details", ask: `The business's ${missing.join(", ")} ${missing.length > 1 ? "aren't" : "isn't"} saved (customers and emails use them).` });
  return gaps;
}

export type PastKind = "email" | "call" | "order" | "invoice" | "appointment" | "task" | "expense";
export const PAST_KINDS: PastKind[] = ["email", "call", "order", "invoice", "appointment", "task", "expense"];

/**
 * Earlier actions of one kind, newest first, with everything needed to do them again.
 * `match` filters by words (recipient, customer, subject, items...); `onDate` (YYYY-MM-DD, local)
 * or `weekday` ("friday": the most recent one) narrows to a day.
 */
export function pastActions(s: Services, bid: string, opts: { kind: PastKind; match?: string | null; onDate?: string | null; weekday?: string | null; limit?: number }): Record<string, unknown>[] {
  const b = s.platform.getBusiness(bid);
  const tz = b.timezone;
  const ws = s.workspace(bid);
  const when = (t: number | null | undefined) => (t ? formatDateTime(t, tz) : null);
  const day = resolveDay(s.clock(), tz, opts.onDate ?? null, opts.weekday ?? null);
  const inDay = (t: number | null | undefined) => !day || (!!t && t >= day.from && t < day.to);
  const words = String(opts.match ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !["the", "our", "for", "and", "last", "that", "same"].includes(w));
  const matches = (...fields: (string | null | undefined)[]) => {
    if (!words.length) return true;
    const hay = fields.filter(Boolean).join(" ").toLowerCase();
    return words.some((w) => hay.includes(w));
  };
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 20);
  const out: Record<string, unknown>[] = [];
  const push = (r: Record<string, unknown>) => out.length < limit && out.push(r);

  switch (opts.kind) {
    case "email":
    case "call":
      for (const e of s.outbound.list(bid, { channel: opts.kind, limit: 200 })) {
        if (inDay(e.createdAt) && matches(e.toName, e.to, e.subject, e.body)) {
          push({ when: when(e.createdAt), to: e.to, to_name: e.toName, ...(e.subject ? { subject: e.subject } : {}), [opts.kind === "email" ? "body" : "message"]: e.body, status: e.status });
        }
      }
      break;
    case "order": {
      const rows = s.db
        .prepare("SELECT id, number, customer_name, phone, notes, created_at, total_cents, status FROM orders WHERE business_id = ? ORDER BY created_at DESC LIMIT 300")
        .all(bid) as { id: string; number: number; customer_name: string; phone: string | null; notes: string | null; created_at: number; total_cents: number; status: string }[];
      for (const o of rows) {
        if (!inDay(o.created_at)) continue;
        const items = s.db.prepare("SELECT name, size, quantity FROM order_items WHERE order_id = ?").all(o.id) as { name: string; size: string | null; quantity: number }[];
        if (!matches(o.customer_name, o.notes, ...items.map((i) => i.name))) continue;
        push({ when: when(o.created_at), order_number: o.number, customer: o.customer_name, phone: o.phone, status: o.status, total: formatCents(o.total_cents), items: items.map((i) => ({ item: i.name, size: i.size, quantity: i.quantity })), notes: o.notes });
      }
      break;
    }
    case "invoice":
      for (const inv of ws.listInvoices()) {
        if (inDay(inv.issuedAt) && matches(inv.customerName, inv.number, ...inv.items.map((i) => i.description))) {
          push({ when: when(inv.issuedAt), kind: inv.kind, number: inv.number, customer: inv.customerName, contact: inv.customerContact, items: inv.items.map((i) => ({ description: i.description, quantity: i.quantity, unit_price_dollars: i.unitCents / 100 })), tax_rate_pct: inv.taxRatePct, total: formatCents(inv.totalCents), notes: inv.notes });
        }
      }
      break;
    case "appointment": {
      const now = s.clock();
      for (const a of ws.listAppointments(now - 180 * 86_400_000, now + 60 * 86_400_000).reverse()) {
        if (inDay(a.startsAt) && matches(a.customerName, a.service, a.notes)) {
          push({ when: when(a.startsAt), date: localDate(a.startsAt, tz), customer: a.customerName, contact: a.contact, service: a.service, duration_min: Math.round((a.endsAt - a.startsAt) / 60_000), status: a.status, notes: a.notes });
        }
      }
      break;
    }
    case "task":
      for (const t of ws.listTasks({ includeDone: true, limit: 200 })) {
        if (inDay(t.createdAt) && matches(t.title, t.notes)) push({ when: when(t.createdAt), title: t.title, notes: t.notes, priority: t.priority, due: when(t.dueAt), status: t.status });
      }
      break;
    case "expense": {
      const now = s.clock();
      for (const e of ws.listExpenses(now - 365 * 86_400_000, now + 86_400_000)) {
        if (inDay(e.spentAt) && matches(e.vendor, e.description, e.category)) push({ when: when(e.spentAt), amount: formatCents(e.amountCents), amount_dollars: e.amountCents / 100, vendor: e.vendor, description: e.description, category: e.category });
      }
      break;
    }
  }
  return out;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** A local day: an exact date, or the most recent given weekday before today ("last Friday"). */
export function resolveDay(now: number, tz: string, onDate: string | null, weekday: string | null): { from: number; to: number } | null {
  let date: string | null = null;
  if (onDate && /^\d{4}-\d{2}-\d{2}$/.test(onDate)) date = onDate;
  else if (weekday) {
    const want = WEEKDAYS.indexOf(weekday.toLowerCase().trim());
    if (want < 0) return null;
    for (let back = 1; back <= 7; back++) {
      const d = localDate(now - back * 86_400_000, tz);
      const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
      if (dow === want) { date = d; break; }
    }
  }
  if (!date) return null;
  const from = zonedToEpoch(date, "00:00", tz);
  const next = new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { from, to: zonedToEpoch(next, "00:00", tz) };
}
