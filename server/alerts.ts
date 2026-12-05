// Events for desktop notifications, polled by the browser: new orders, orders waiting too
// long, items selling out, and new customer messages. Each event has a stable key so the
// browser shows it once.
import type { DB } from "./db";
import { formatCents } from "../shared/pricing";

export interface Alert { key: string; type: "order" | "late" | "stock" | "message"; title: string; body: string; link: string; at: number }

/** An active order this many minutes late (or not started this long after it came in) counts as waiting too long. */
const LATE_MIN = 10;

export function alertsSince(db: DB, bid: string, since: number, now: number): Alert[] {
  const out: Alert[] = [];
  const orders = db.prepare("SELECT number, customer_name, total_cents, source, created_at FROM orders WHERE business_id = ? AND created_at > ? ORDER BY created_at LIMIT 20")
    .all(bid, since) as { number: number; customer_name: string; total_cents: number; source: string; created_at: number }[];
  for (const o of orders) out.push({ key: `order:${o.number}`, type: "order", title: `New order #${o.number}`, body: `${o.customer_name} · ${formatCents(o.total_cents)}${o.source === "phone" ? " · phone" : ""}`, link: "/app/kitchen", at: o.created_at });

  // Appointment-based businesses: a booking from the website chat or phone is their "new order".
  const bookings = db.prepare("SELECT id, customer_name, service, source, created_at FROM appointments WHERE business_id = ? AND created_at > ? AND source != 'assistant' ORDER BY created_at LIMIT 20")
    .all(bid, since) as { id: string; customer_name: string; service: string; source: string; created_at: number }[];
  for (const a of bookings) out.push({ key: `booking:${a.id}`, type: "order", title: `New booking: ${a.service}`, body: `${a.customer_name}${a.source === "receptionist" ? " · phone" : a.source === "chat" ? " · website chat" : ""}`, link: "/app/appointments", at: a.created_at });

  const late = db.prepare(`SELECT number, customer_name, late_by_min, created_at FROM orders WHERE business_id = ? AND status IN ('confirmed','scheduled','preparing','baking')
    AND (late_by_min >= ? OR (status IN ('confirmed','scheduled') AND created_at < ?)) ORDER BY created_at LIMIT 10`)
    .all(bid, LATE_MIN, now - 25 * 60_000) as { number: number; customer_name: string; late_by_min: number | null; created_at: number }[];
  for (const o of late) out.push({ key: `late:${o.number}`, type: "late", title: `Order #${o.number} is waiting too long`, body: o.late_by_min && o.late_by_min >= LATE_MIN ? `${o.customer_name} · running ${Math.round(o.late_by_min)} min late` : `${o.customer_name} · not started yet`, link: "/app/kitchen", at: now });

  const soldOut = db.prepare("SELECT id, summary, created_at FROM activity WHERE business_id = ? AND created_at > ? AND summary LIKE '%is off the menu%' ORDER BY created_at LIMIT 10")
    .all(bid, since) as { id: string; summary: string; created_at: number }[];
  for (const a of soldOut) out.push({ key: `stock:${a.id}`, type: "stock", title: "Running out", body: a.summary.replace(/^.*?:\s*/, ""), link: "/app/menu", at: a.created_at });

  const msgs = db.prepare(`SELECT m.id, m.content, m.created_at, c.id AS cid, c.customer_name FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.business_id = ? AND m.role = 'customer' AND m.created_at > ? ORDER BY m.created_at LIMIT 10`)
    .all(bid, since) as { id: number; content: string; created_at: number; cid: string; customer_name: string | null }[];
  for (const m of msgs) out.push({ key: `msg:${m.id}`, type: "message", title: `New message from ${m.customer_name ?? "a customer"}`, body: m.content.slice(0, 120), link: `/app/inbox?c=${m.cid}`, at: m.created_at });
  return out;
}
