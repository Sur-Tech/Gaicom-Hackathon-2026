// Regular (standing) pickup orders: the same order for the same customer on set days at a set
// time ("a large pepperoni for John every Friday at 6 PM"). There's no always-on process on
// serverless hosting, so due orders are placed whenever the business is next touched (any
// request for it) and on the kitchen tick; the idempotency key (one per order per pickup day)
// keeps a pickup from being placed twice.
import crypto from "node:crypto";
import type { DB } from "../db";
import type { CreateOrderInput } from "../../shared/types";
import { addDays, formatClock, localDate, localParts, weekdayOf, zonedToEpoch } from "../../shared/time";
import type { OrderService } from "./orders";

type CartLine = CreateOrderInput["lines"][number];

/** The order goes to the kitchen this long before the pickup time, so it's ready about then. */
export const LEAD_MS = 30 * 60_000;
/** A pickup missed by more than this (nobody touched the business all day) isn't placed late. */
const STALE_MS = 60 * 60_000;

export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export interface StandingOrder {
  id: string;
  customerName: string;
  phone: string | null;
  lines: CartLine[];
  summary: string;
  /** 0 = Monday … 6 = Sunday. */
  weekdays: number[];
  /** "18:00", local time. */
  pickupTime: string;
  notes: string | null;
  active: boolean;
  lastPlacedFor: string | null;
  lastOrderNumber: number | null;
  createdAt: number;
}

interface Row {
  id: string; customer_name: string; phone: string | null; lines_json: string; summary: string; weekdays: string; pickup_time: string;
  notes: string | null; active: number; last_placed_for: string | null; last_order_number: number | null; created_at: number;
}

const toStanding = (r: Row): StandingOrder => ({
  id: r.id, customerName: r.customer_name, phone: r.phone, lines: JSON.parse(r.lines_json) as CartLine[], summary: r.summary,
  weekdays: r.weekdays.split(",").filter(Boolean).map(Number), pickupTime: r.pickup_time, notes: r.notes, active: r.active === 1,
  lastPlacedFor: r.last_placed_for, lastOrderNumber: r.last_order_number, createdAt: r.created_at,
});

/** "18:00" from "6 PM", "6:30pm", "18:00", "1800". Null if it isn't a time. */
export function parseClock(v: string): string | null {
  const m = /^\s*(\d{1,2})(?::?(\d{2}))?\s*([ap])?\.?\s*m?\.?\s*$/i.exec(String(v ?? ""));
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3]?.toLowerCase();
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** Day names ("friday", "Fri", "weekdays", "every day") to 0 = Monday … 6 = Sunday. */
export function parseDays(days: string[]): number[] {
  const out = new Set<number>();
  for (const raw of days ?? []) {
    const d = String(raw).toLowerCase().trim();
    if (/^(every ?day|daily|all)$/.test(d)) [0, 1, 2, 3, 4, 5, 6].forEach((x) => out.add(x));
    else if (/^week ?days?$/.test(d)) [0, 1, 2, 3, 4].forEach((x) => out.add(x));
    else if (/^week ?ends?$/.test(d)) [5, 6].forEach((x) => out.add(x));
    else {
      const i = DAY_NAMES.findIndex((n) => n.toLowerCase().startsWith(d.slice(0, 3)) && d.length >= 2);
      if (i >= 0) out.add(i);
    }
  }
  return [...out].sort((a, b) => a - b);
}

export function describeDays(weekdays: number[]): string {
  const k = weekdays.join(",");
  if (k === "0,1,2,3,4,5,6") return "every day";
  if (k === "0,1,2,3,4") return "every weekday";
  if (k === "5,6") return "every weekend";
  const names = weekdays.map((d) => DAY_NAMES[d]);
  return `every ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}`;
}

export interface PlacedStanding { standing: StandingOrder; orderNumber: number }

export class StandingOrders {
  constructor(
    private db: DB,
    private orders: (bid: string) => OrderService,
    private log: (bid: string, summary: string) => void,
    private clock: () => number = Date.now,
  ) {}

  private tz(bid: string): string {
    return (this.db.prepare("SELECT timezone FROM businesses WHERE id = ?").get(bid) as { timezone: string } | undefined)?.timezone ?? "America/New_York";
  }

  list(bid: string, opts: { includeStopped?: boolean } = {}): StandingOrder[] {
    const rows = this.db
      .prepare(`SELECT * FROM standing_orders WHERE business_id = ?${opts.includeStopped ? "" : " AND active = 1"} ORDER BY customer_name COLLATE NOCASE, created_at`)
      .all(bid) as unknown as Row[];
    return rows.map(toStanding);
  }

  get(bid: string, id: string): StandingOrder | null {
    const r = this.db.prepare("SELECT * FROM standing_orders WHERE business_id = ? AND id = ?").get(bid, id) as Row | undefined;
    return r ? toStanding(r) : null;
  }

  create(bid: string, input: { customerName: string; phone: string | null; lines: CartLine[]; summary: string; weekdays: number[]; pickupTime: string; notes: string | null; createdBy: string | null }): StandingOrder {
    const id = crypto.randomUUID();
    const now = this.clock();
    const tz = this.tz(bid);
    const today = localDate(now, tz);
    // Set up after today's pickup time: today's is skipped, the first pickup is the next one.
    const skipToday = zonedToEpoch(today, input.pickupTime, tz) <= now ? today : null;
    this.db
      .prepare("INSERT INTO standing_orders (id, business_id, customer_name, phone, lines_json, summary, weekdays, pickup_time, notes, active, last_placed_for, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)")
      .run(id, bid, input.customerName.slice(0, 60), input.phone, JSON.stringify(input.lines), input.summary.slice(0, 300), input.weekdays.join(","), input.pickupTime, input.notes?.slice(0, 200) ?? null, skipToday, input.createdBy, now, now);
    return this.get(bid, id)!;
  }

  stop(bid: string, id: string): boolean {
    return this.db.prepare("UPDATE standing_orders SET active = 0, updated_at = ? WHERE business_id = ? AND id = ? AND active = 1").run(this.clock(), bid, id).changes > 0;
  }

  /** When the next pickup is (epoch ms), counting today if it isn't placed yet and not past. */
  nextPickup(bid: string, so: StandingOrder): number | null {
    if (!so.weekdays.length) return null;
    const tz = this.tz(bid);
    const now = this.clock();
    const today = localDate(now, tz);
    for (let i = 0; i < 8; i++) {
      const date = addDays(today, i);
      if (!so.weekdays.includes(weekdayOf(date))) continue;
      if (date === so.lastPlacedFor) continue;
      const at = zonedToEpoch(date, so.pickupTime, tz);
      if (at > now) return at;
    }
    return null;
  }

  describe(bid: string, so: StandingOrder): string {
    const tz = this.tz(bid);
    const next = this.nextPickup(bid, so);
    const when = `${describeDays(so.weekdays)} at ${formatClock(zonedToEpoch(localDate(this.clock(), tz), so.pickupTime, tz), tz)}`;
    return `${so.summary} for ${so.customerName}, ${when}${next ? ` (next: ${new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: tz }).format(next)})` : ""}`;
  }

  /** Send every pickup that's due to the kitchen. Returns what was placed. */
  placeDue(bid: string): PlacedStanding[] {
    const list = this.list(bid);
    if (!list.length) return [];
    const tz = this.tz(bid);
    const now = this.clock();
    const today = localDate(now, tz);
    const wd = localParts(now, tz).weekday;
    const placed: PlacedStanding[] = [];
    for (const so of list) {
      if (!so.weekdays.includes(wd) || so.lastPlacedFor === today) continue;
      const pickupAt = zonedToEpoch(today, so.pickupTime, tz);
      if (now < pickupAt - LEAD_MS || now > pickupAt + STALE_MS) continue;
      // Claim the day first, so a failure isn't retried on every request.
      const claimed = this.db
        .prepare("UPDATE standing_orders SET last_placed_for = ?, updated_at = ? WHERE id = ? AND (last_placed_for IS NULL OR last_placed_for <> ?)")
        .run(today, now, so.id, today).changes;
      if (!claimed) continue;
      const clock = formatClock(pickupAt, tz);
      try {
        const res = this.orders(bid).createOrder({
          source: "phone", customerName: so.customerName, phone: so.phone, lines: so.lines,
          notes: `Regular order, pickup ${clock}${so.notes ? `. ${so.notes}` : ""}`,
          idempotencyKey: `standing-${so.id}-${today}`,
        });
        this.db.prepare("UPDATE standing_orders SET last_order_number = ? WHERE id = ?").run(res.order.number, so.id);
        if (res.created) this.log(bid, `Placed the regular order #${res.order.number} for ${so.customerName} (pickup ${clock}): ${so.summary}`);
        placed.push({ standing: { ...so, lastPlacedFor: today, lastOrderNumber: res.order.number }, orderNumber: res.order.number });
      } catch (err) {
        console.warn(`[standing] couldn't place the regular order for ${so.customerName}:`, err instanceof Error ? err.message : err);
        this.log(bid, `Couldn't place the regular order for ${so.customerName} (pickup ${clock}): ${err instanceof Error ? err.message : "error"}`);
      }
    }
    return placed;
  }

  /** Every business with a regular order (for the kitchen tick). */
  businessesWithStanding(): string[] {
    return (this.db.prepare("SELECT DISTINCT business_id FROM standing_orders WHERE active = 1").all() as { business_id: string }[]).map((r) => r.business_id);
  }
}
