// Restaurant pack: the order service for ONE restaurant business. Online ordering, the AI
// phone receptionist and the kitchen display all create, read, update and schedule that
// business's orders through its instance. Every query is filtered by this.bid.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { getSetting, setSetting, tx, type DB } from "../db";
import type { Menu } from "../../shared/menu";
import { cleanText, expandUnits, priceCart, type CartLineInput, type PricedLine } from "../../shared/pricing";
import {
  DEFAULT_SCHED_CONFIG, MIN, ceilToMinute, computeSchedule, prepMinutes, quoteNewOrder,
  type SchedConfig, type SchedOrder, type Schedule,
} from "../../shared/scheduler";
import type {
  CreateOrderInput, KitchenBoard, KitchenConfigDTO, KitchenOrder, OrderLine, OrderStatus, PublicOrder, QuoteInfo, QuoteResponse,
} from "../../shared/types";

export class ServiceError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

const DEFAULT_KITCHEN: KitchenConfigDTO = { workers: 2, ovenSlots: 6, finishMin: 1, promiseBufferMin: 2 };

/** A later ready time is shown to the customer only if it moves by at least this much. */
const REVISE_LATER_MIN = 3;
/** An earlier time is shown only for a big improvement on an order not yet started. */
const REVISE_EARLIER_MIN = 10;

const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  confirmed: ["scheduled", "cancelled"],
  scheduled: ["preparing", "cancelled"],
  preparing: ["baking", "ready", "scheduled", "cancelled"], // scheduled = undo an accidental start
  baking: ["ready", "cancelled"],
  ready: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

interface OrderRow {
  id: string; number: number; idempotency_key: string; payload_hash: string; source: "web" | "phone"; call_id: string | null;
  customer_name: string; phone: string | null; notes: string | null; status: OrderStatus;
  subtotal_cents: number; tax_cents: number; total_cents: number; created_at: number;
  promised_at: number | null; quoted_at: number | null; quote_mode: string | null;
  est_start_at: number | null; est_oven_at: number | null; est_ready_at: number | null; sequence: number | null;
  late_by_min: number | null; batched_with: string | null; base_prep_min: number | null; actual_prep_min: number | null;
  started_at: number | null; bake_started_at: number | null; ready_at: number | null; completed_at: number | null;
  cancelled_at: number | null; cancel_reason: string | null; access_token: string; version: number;
}
interface ItemRow {
  order_id: string; line_no: number; menu_item_id: string; name: string; kind: string; size: string | null; crust: string | null;
  toppings: string; extra_toppings: string; quantity: number; unit_price_cents: number; line_total_cents: number;
  notes: string | null; label: string;
}

export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  throw new ServiceError(400, "That phone number doesn't look right.");
}

function stableHash(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export class OrderService {
  /** "changed" (orderIds: string[]) after any order or schedule change. */
  readonly events = new EventEmitter();
  private menuCache: Menu | null = null;

  constructor(private db: DB, readonly bid: string, private clock: () => number = Date.now) {
    this.events.setMaxListeners(0);
  }

  now(): number {
    return this.clock();
  }

  /** The menu customers can order from (available items only), or null if not set up. */
  getMenuOrNull(): Menu | null {
    if (!this.menuCache) {
      const full = getSetting<Menu>(this.db, this.bid, "menu");
      if (!full) return null;
      const biz = this.db.prepare("SELECT name, is_demo FROM businesses WHERE id = ?").get(this.bid) as { name: string; is_demo: number };
      this.menuCache = { ...full, restaurant: biz.name, isDemoData: !!biz.is_demo, items: full.items.filter((i) => i.available !== false) };
    }
    return this.menuCache;
  }

  getMenu(): Menu {
    const m = this.getMenuOrNull();
    if (!m) throw new ServiceError(409, "This restaurant hasn't set up its menu yet.");
    return m;
  }

  private get menu(): Menu {
    return this.getMenu();
  }

  /** Call after the menu changes. */
  invalidateMenu(): void {
    this.menuCache = null;
  }

  // ---------- kitchen configuration ----------

  getKitchenConfig(): KitchenConfigDTO {
    return { ...DEFAULT_KITCHEN, ...(getSetting<Partial<KitchenConfigDTO>>(this.db, this.bid, "kitchen") ?? {}) };
  }

  setKitchenConfig(patch: Partial<KitchenConfigDTO>): KitchenConfigDTO {
    const next = { ...this.getKitchenConfig(), ...patch };
    const intIn = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
    if (!intIn(next.workers, 0, 12)) throw new ServiceError(400, "Cooks must be a whole number from 0 to 12.");
    if (!intIn(next.ovenSlots, 0, 24)) throw new ServiceError(400, "Oven slots must be a whole number from 0 to 24.");
    if (!(next.finishMin >= 0 && next.finishMin <= 10)) throw new ServiceError(400, "Finish time must be 0–10 minutes.");
    if (!(next.promiseBufferMin >= 0 && next.promiseBufferMin <= 15)) throw new ServiceError(400, "Promise buffer must be 0–15 minutes.");
    setSetting(this.db, this.bid, "kitchen", next);
    console.info(`[kitchen] config updated: ${next.workers} cooks, ${next.ovenSlots} oven slots`);
    this.recompute("config");
    return next;
  }

  /** Median actual/planned prep ratio over recent orders (clamped), or 1 with too little data. */
  pace(): { factor: number; samples: number } {
    const since = this.now() - 3 * 60 * MIN;
    const rows = this.db
      .prepare(
        `SELECT base_prep_min AS b, actual_prep_min AS a FROM orders
         WHERE business_id = ? AND actual_prep_min IS NOT NULL AND base_prep_min > 0 AND started_at >= ?
         ORDER BY started_at DESC LIMIT 10`,
      )
      .all(this.bid, since) as { a: number; b: number }[];
    if (rows.length < 3) return { factor: 1, samples: rows.length };
    const ratios = rows.map((r) => Math.min(2.5, Math.max(0.5, r.a / r.b))).sort((x, y) => x - y);
    const mid = Math.floor(ratios.length / 2);
    const median = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
    return { factor: Math.round(Math.min(1.5, Math.max(0.75, median)) * 100) / 100, samples: rows.length };
  }

  private schedConfig(): SchedConfig {
    const k = this.getKitchenConfig();
    return { ...DEFAULT_SCHED_CONFIG, workers: k.workers, ovenSlots: k.ovenSlots, finishMin: k.finishMin, paceFactor: this.pace().factor };
  }

  private quoteOptions() {
    return { promiseBufferMin: this.getKitchenConfig().promiseBufferMin, busyBacklogMin: 35 };
  }

  // ---------- reading ----------

  private row(id: string): OrderRow | undefined {
    return this.db.prepare("SELECT * FROM orders WHERE id = ? AND business_id = ?").get(id, this.bid) as OrderRow | undefined;
  }

  private items(orderIds: string[]): Map<string, OrderLine[]> {
    const out = new Map<string, OrderLine[]>();
    if (!orderIds.length) return out;
    const rows = this.db
      .prepare(`SELECT * FROM order_items WHERE order_id IN (${orderIds.map(() => "?").join(",")}) ORDER BY order_id, line_no`)
      .all(...orderIds) as unknown as ItemRow[];
    for (const r of rows) {
      const list = out.get(r.order_id) ?? [];
      list.push({
        itemId: r.menu_item_id, name: r.name, kind: r.kind, size: r.size as OrderLine["size"], crust: r.crust as OrderLine["crust"],
        toppings: JSON.parse(r.toppings), extraToppings: JSON.parse(r.extra_toppings), quantity: r.quantity,
        unitPriceCents: r.unit_price_cents, lineTotalCents: r.line_total_cents, notes: r.notes, label: r.label,
      });
      out.set(r.order_id, list);
    }
    return out;
  }

  private etaRevisions(orderIds: string[]): Map<string, PublicOrder["etaRevisions"]> {
    const out = new Map<string, PublicOrder["etaRevisions"]>();
    if (!orderIds.length) return out;
    const rows = this.db
      .prepare(`SELECT order_id, at, detail FROM order_events WHERE type = 'eta_revised' AND order_id IN (${orderIds.map(() => "?").join(",")}) ORDER BY at`)
      .all(...orderIds) as { order_id: string; at: number; detail: string }[];
    for (const r of rows) {
      const d = JSON.parse(r.detail) as { from: number; to: number };
      const list = out.get(r.order_id) ?? [];
      list.push({ at: r.at, from: d.from, to: d.to });
      out.set(r.order_id, list);
    }
    return out;
  }

  private toPublic(r: OrderRow, lines: OrderLine[], revisions: PublicOrder["etaRevisions"]): PublicOrder {
    return {
      id: r.id, number: r.number, source: r.source, status: r.status, customerName: r.customer_name, lines, notes: r.notes,
      subtotalCents: r.subtotal_cents, taxCents: r.tax_cents, totalCents: r.total_cents, createdAt: r.created_at,
      promisedAt: r.promised_at, quotedAt: r.quoted_at, readyAt: r.ready_at, completedAt: r.completed_at,
      cancelledAt: r.cancelled_at, etaRevisions: revisions,
    };
  }

  getPublicOrder(id: string, token: string): PublicOrder | null {
    const r = this.row(id);
    if (!r) return null;
    const a = Buffer.from(r.access_token);
    const b = Buffer.from(String(token));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return this.toPublic(r, this.items([id]).get(id) ?? [], this.etaRevisions([id]).get(id) ?? []);
  }

  getOrderByCall(callId: string): PublicOrder | null {
    const r = this.db.prepare("SELECT * FROM orders WHERE business_id = ? AND call_id = ? ORDER BY created_at DESC LIMIT 1").get(this.bid, callId) as OrderRow | undefined;
    return r ? this.toPublic(r, this.items([r.id]).get(r.id) ?? [], this.etaRevisions([r.id]).get(r.id) ?? []) : null;
  }

  private activeRows(): OrderRow[] {
    return this.db
      .prepare("SELECT * FROM orders WHERE business_id = ? AND status IN ('confirmed','scheduled','preparing','baking') ORDER BY created_at, id")
      .all(this.bid) as unknown as OrderRow[];
  }

  private toSchedOrders(rows: OrderRow[]): SchedOrder[] {
    const lines = this.items(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      dueAt: r.promised_at ?? Number.POSITIVE_INFINITY,
      status: r.status === "preparing" ? "preparing" : r.status === "baking" ? "baking" : "queued",
      startedAt: r.started_at,
      bakeStartedAt: r.bake_started_at,
      units: expandUnits(this.menu, lines.get(r.id) ?? []),
    }));
  }

  // ---------- quoting (the only wait-time calculation in the system) ----------

  quote(lines: CartLineInput[]): QuoteResponse {
    const priced = priceCart(this.menu, lines);
    if (!priced.ok) return priced;
    const units = expandUnits(this.menu, priced.lines);
    const q = quoteNewOrder(this.toSchedOrders(this.activeRows()), units, this.schedConfig(), this.now(), this.quoteOptions());
    const quote: QuoteInfo | { ok: false; reason: string } = q.ok
      ? { ok: true, waitMin: q.waitMin, promisedAt: q.promisedAt, confidence: q.confidence, rangeMaxAt: q.rangeMaxAt, mode: q.mode }
      : q;
    return { ok: true, subtotalCents: priced.subtotalCents, taxCents: priced.taxCents, totalCents: priced.totalCents, lines: priced.lines, quote };
  }

  // ---------- creating ----------

  createOrder(input: CreateOrderInput): { order: PublicOrder; token: string; created: boolean; quote: QuoteInfo } {
    const key = cleanText(input.idempotencyKey, 120);
    if (!key || key.length < 8) throw new ServiceError(400, "A valid idempotency key is required.");
    const customerName = cleanText(input.customerName, 60);
    if (!customerName) throw new ServiceError(400, "Please enter a name for the order.");
    const phone = normalizePhone(input.phone);
    const notes = cleanText(input.notes, 300);
    if (input.source !== "web" && input.source !== "phone") throw new ServiceError(400, "Unknown order source.");
    const payloadHash = stableHash({ source: input.source, customerName, phone, notes, lines: input.lines });

    const result = tx(this.db, () => {
      // Duplicate submission (double click, network retry, call retry): return the original.
      const existing = this.db.prepare("SELECT * FROM orders WHERE business_id = ? AND idempotency_key = ?").get(this.bid, key) as OrderRow | undefined;
      if (existing) {
        if (existing.payload_hash !== payloadHash) throw new ServiceError(409, "This order was already submitted with different details.");
        return { row: existing, created: false };
      }

      const priced = priceCart(this.menu, input.lines);
      if (!priced.ok) throw new ServiceError(400, "Some items in the order are not valid.", priced.errors);

      const now = this.now();
      const id = crypto.randomUUID();
      const units = expandUnits(this.menu, priced.lines);
      const q = quoteNewOrder(this.toSchedOrders(this.activeRows()), units, this.schedConfig(), now, this.quoteOptions(), id);
      if (!q.ok) throw new ServiceError(503, q.reason);

      const { n } = this.db.prepare("SELECT COALESCE(MAX(number), 100) + 1 AS n FROM orders WHERE business_id = ?").get(this.bid) as { n: number };
      let customerId: string | null = null;
      if (phone) {
        this.db
          .prepare(
            `INSERT INTO customers (id, business_id, phone, name, source, created_at, updated_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(business_id, phone) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, last_activity_at = excluded.last_activity_at`,
          )
          .run(crypto.randomUUID(), this.bid, phone, customerName, input.source === "phone" ? "phone" : "web_order", now, now, now);
        if (input.smsOptIn === true) {
          // Promotional messages only with explicit consent, recorded with a timestamp.
          this.db.prepare("UPDATE customers SET marketing_opt_in = 1, opt_in_at = ?, opted_out_at = NULL WHERE business_id = ? AND phone = ?").run(now, this.bid, phone);
        }
        customerId = (this.db.prepare("SELECT id FROM customers WHERE business_id = ? AND phone = ?").get(this.bid, phone) as { id: string }).id;
      }

      this.db
        .prepare(
          `INSERT INTO orders (id, business_id, number, idempotency_key, payload_hash, source, call_id, customer_id, customer_name, phone, notes,
             status, subtotal_cents, tax_cents, total_cents, created_at, promised_at, quoted_at, quote_mode, base_prep_min, access_token)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, this.bid, n, key, payloadHash, input.source, input.callId ?? null, customerId, customerName, phone, notes,
          priced.subtotalCents, priced.taxCents, priced.totalCents, now, q.promisedAt, q.promisedAt, q.mode,
          prepMinutes(units, { ...DEFAULT_SCHED_CONFIG, paceFactor: 1 }).minutes, crypto.randomBytes(18).toString("base64url"),
        );
      const insItem = this.db.prepare(
        `INSERT INTO order_items (order_id, line_no, menu_item_id, name, kind, size, crust, toppings, extra_toppings, quantity,
           unit_price_cents, line_total_cents, notes, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      priced.lines.forEach((l: PricedLine, i) =>
        insItem.run(id, i + 1, l.itemId, l.name, l.kind, l.size, l.crust, JSON.stringify(l.toppings), JSON.stringify(l.extraToppings),
          l.quantity, l.unitPriceCents, l.lineTotalCents, l.notes, l.label),
      );
      this.event(id, now, "created", null, "confirmed", input.source, { promisedAt: q.promisedAt, waitMin: q.waitMin, mode: q.mode, confidence: q.confidence, rangeMaxAt: q.rangeMaxAt });
      this.db.prepare("UPDATE orders SET status = 'scheduled' WHERE id = ?").run(id);
      this.event(id, now, "status", "confirmed", "scheduled", "scheduler", null);
      this.db
        .prepare("INSERT INTO activity (business_id, actor, kind, summary, link, created_at) VALUES (?, ?, 'order', ?, '/app/kitchen', ?)")
        .run(this.bid, input.source === "phone" ? "AI receptionist" : "Online ordering", `Order #${n} from ${customerName} — ${(priced.totalCents / 100).toFixed(2)} USD`, now);
      console.info(`[orders] #${n} created via ${input.source}: ${priced.lines.length} line(s), ${(priced.totalCents / 100).toFixed(2)} USD, promised in ${q.waitMin} min (${q.mode})`);
      return { row: this.row(id)!, created: true };
    });

    if (result.created) this.recompute("order_created", [result.row.id]);
    const row = this.row(result.row.id)!;
    const order = this.toPublic(row, this.items([row.id]).get(row.id) ?? [], this.etaRevisions([row.id]).get(row.id) ?? []);
    const created = this.db.prepare("SELECT detail FROM order_events WHERE order_id = ? AND type = 'created'").get(row.id) as { detail: string };
    const d = JSON.parse(created.detail) as { waitMin: number; mode: QuoteInfo["mode"]; confidence: QuoteInfo["confidence"]; rangeMaxAt: number | null };
    return {
      order,
      token: row.access_token,
      created: result.created,
      quote: { ok: true, waitMin: d.waitMin, promisedAt: row.promised_at!, confidence: d.confidence, rangeMaxAt: d.rangeMaxAt ?? null, mode: d.mode },
    };
  }

  private event(orderId: string, at: number, type: string, from: string | null, to: string | null, actor: string | null, detail: unknown) {
    this.db
      .prepare("INSERT INTO order_events (order_id, at, type, from_status, to_status, actor, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(orderId, at, type, from, to, actor, detail == null ? null : JSON.stringify(detail));
  }

  // ---------- kitchen status changes ----------

  transition(
    id: string,
    to: OrderStatus,
    opts: { actor?: string; reason?: string | null; expectedVersion?: number } = {},
  ): { order: PublicOrder; changed: boolean } {
    const changed = tx(this.db, () => {
      const r = this.row(id);
      if (!r) throw new ServiceError(404, "Order not found.");
      if (r.status === to) return false; // double tap / retry: already done
      if (opts.expectedVersion !== undefined && opts.expectedVersion !== r.version) {
        throw new ServiceError(409, `Order #${r.number} was just updated on another screen. Refreshing.`);
      }
      if (!TRANSITIONS[r.status].includes(to)) {
        throw new ServiceError(409, `Order #${r.number} is ${r.status}; it can't move to ${to}.`);
      }
      const usesOven = expandUnits(this.menu, this.items([id]).get(id) ?? []).some((u) => u.bakeMin > 0);
      if (r.status === "preparing" && to === "ready" && usesOven) {
        throw new ServiceError(409, `Order #${r.number} has oven items — mark it baking first.`);
      }

      const now = this.now();
      const sets: string[] = ["status = ?", "version = version + 1"];
      const vals: (string | number | null)[] = [to];
      const actualPrep = r.started_at ? (now - r.started_at) / MIN : null;
      switch (to) {
        case "preparing":
          sets.push("started_at = ?");
          vals.push(now);
          break;
        case "scheduled": // undo start
          sets.push("started_at = NULL");
          break;
        case "baking":
          sets.push("bake_started_at = ?", "actual_prep_min = ?");
          vals.push(now, actualPrep);
          if (!r.started_at) {
            sets.push("started_at = ?");
            vals.push(now);
          }
          break;
        case "ready":
          sets.push("ready_at = ?");
          vals.push(now);
          if (r.status === "preparing") {
            sets.push("actual_prep_min = ?");
            vals.push(actualPrep);
          }
          break;
        case "completed":
          sets.push("completed_at = ?");
          vals.push(now);
          break;
        case "cancelled":
          sets.push("cancelled_at = ?", "cancel_reason = ?");
          vals.push(now, cleanText(opts.reason, 200));
          break;
      }
      this.db.prepare(`UPDATE orders SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
      this.event(id, now, "status", r.status, to, opts.actor ?? "kitchen", opts.reason ? { reason: cleanText(opts.reason, 200) } : null);
      console.info(`[kitchen] #${r.number}: ${r.status} -> ${to}`);
      return true;
    });
    if (changed) this.recompute(`status:${to}`, [id]);
    const r = this.row(id)!;
    return { order: this.toPublic(r, this.items([id]).get(id) ?? [], this.etaRevisions([id]).get(id) ?? []), changed };
  }

  // ---------- re-planning ----------

  private lastSchedule: Schedule | null = null;

  /**
   * Re-plan every active order from the current kitchen state, store the estimates, and
   * revise customer-facing times only when they move meaningfully. Emits "changed".
   */
  recompute(reason = "tick", touched: string[] = []): void {
    const rows = this.activeRows();
    const cfg = this.schedConfig();
    const now = this.now();
    const changedIds = new Set(touched);
    if (!rows.length || cfg.workers < 1 || cfg.ovenSlots < 1) {
      this.lastSchedule = null;
      this.events.emit("changed", [...changedIds]);
      return;
    }
    const schedule = computeSchedule(this.toSchedOrders(rows), cfg, now);
    this.lastSchedule = schedule;
    const buffer = this.getKitchenConfig().promiseBufferMin;
    tx(this.db, () => {
      const upd = this.db.prepare(
        `UPDATE orders SET est_start_at = ?, est_oven_at = ?, est_ready_at = ?, sequence = ?, late_by_min = ?, batched_with = ?, quoted_at = ?
         WHERE id = ?`,
      );
      for (const r of rows) {
        const p = schedule.plans.get(r.id);
        if (!p) continue;
        const target = ceilToMinute(p.readyAt + buffer * MIN);
        let quoted = r.quoted_at ?? target;
        if (r.quoted_at !== null) {
          const laterBy = (target - r.quoted_at) / MIN;
          if (laterBy >= REVISE_LATER_MIN || (r.status === "scheduled" && -laterBy >= REVISE_EARLIER_MIN)) {
            quoted = target;
            this.event(r.id, now, "eta_revised", null, null, "scheduler", { from: r.quoted_at, to: target, reason });
            console.info(`[scheduler] #${r.number} ready time revised ${laterBy > 0 ? "+" : ""}${Math.round(laterBy)} min (${reason})`);
          }
        }
        const estChanged = r.est_ready_at === null || Math.abs(r.est_ready_at - p.readyAt) >= 1000 || r.sequence !== p.sequence;
        if (estChanged || quoted !== r.quoted_at) {
          upd.run(p.prepStartAt, p.ovenInAt, p.readyAt, p.sequence, p.lateByMin, p.batchedWith, quoted, r.id);
          changedIds.add(r.id);
        }
      }
    });
    this.events.emit("changed", [...changedIds]);
  }

  // ---------- kitchen board ----------

  getBoard(): KitchenBoard {
    const now = this.now();
    const cfg = this.schedConfig();
    const active = this.activeRows();
    const ready = this.db.prepare("SELECT * FROM orders WHERE business_id = ? AND status = 'ready' ORDER BY ready_at").all(this.bid) as unknown as OrderRow[];
    const recent = this.db
      .prepare("SELECT * FROM orders WHERE business_id = ? AND status IN ('completed','cancelled') AND COALESCE(completed_at, cancelled_at) >= ? ORDER BY COALESCE(completed_at, cancelled_at) DESC LIMIT 12")
      .all(this.bid, now - 3 * 60 * MIN) as unknown as OrderRow[];
    const all = [...active, ...ready, ...recent];
    const lines = this.items(all.map((r) => r.id));
    const revisions = this.etaRevisions(all.map((r) => r.id));
    const schedule = active.length && cfg.workers >= 1 && cfg.ovenSlots >= 1 ? computeSchedule(this.toSchedOrders(active), cfg, now) : null;
    const numberOf = new Map(all.map((r) => [r.id, r.number]));

    const toKitchen = (r: OrderRow): KitchenOrder => {
      const p = schedule?.plans.get(r.id);
      const ls = lines.get(r.id) ?? [];
      return {
        ...this.toPublic(r, ls, revisions.get(r.id) ?? []),
        phone: r.phone, version: r.version, startedAt: r.started_at, bakeStartedAt: r.bake_started_at,
        usesOven: expandUnits(this.menu, ls).some((u) => u.bakeMin > 0),
        plan: p
          ? {
              sequence: p.sequence, worker: p.worker, prepStartAt: p.prepStartAt, prepEndAt: p.prepEndAt, ovenInAt: p.ovenInAt,
              ovenOutAt: p.ovenOutAt, readyAt: p.readyAt, lateByMin: Math.round(p.lateByMin * 10) / 10,
              batchedWith: p.batchedWith, batchedWithNumber: p.batchedWith ? numberOf.get(p.batchedWith) ?? null : null,
            }
          : null,
      };
    };

    const activeOrders = active.map(toKitchen).sort((a, b) => (a.plan?.sequence ?? 1e9) - (b.plan?.sequence ?? 1e9));
    const probe = this.quote(this.probeLines());
    const pace = this.pace();
    return {
      now,
      config: this.getKitchenConfig(),
      paceFactor: pace.factor,
      paceSamples: pace.samples,
      active: activeOrders,
      ready: ready.map(toKitchen),
      recent: recent.map(toKitchen),
      oven: (schedule?.oven ?? []).map((b) => ({ ...b, number: numberOf.get(b.orderId) ?? 0 })),
      prep: (schedule?.prep ?? []).map((b) => ({ ...b, number: numberOf.get(b.orderId) ?? 0 })),
      currentWaitMin: probe.ok && probe.quote.ok ? probe.quote.waitMin : null,
    };
  }

  /** A typical single item, used for "what would a new order be quoted right now". */
  probeLines(): CartLineInput[] {
    const menu = this.getMenuOrNull();
    const pizza = menu?.items.find((i) => i.kind === "pizza");
    if (pizza) return [{ itemId: pizza.id, size: "large", quantity: 1 }];
    const any = menu?.items[0];
    return any ? [{ itemId: any.id, quantity: 1 }] : [];
  }

  // ---------- analytics (stored data only) ----------

  ordersBetween(from: number, to: number) {
    const rows = this.db
      .prepare("SELECT * FROM orders WHERE business_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at")
      .all(this.bid, from, to) as unknown as OrderRow[];
    const lines = this.items(rows.map((r) => r.id));
    return rows.map((r) => ({ row: r, lines: lines.get(r.id) ?? [] }));
  }
}
