// Kitchen scheduling engine — pure and deterministic (no clock, no I/O).
//
// Model
//  - Prep stations: `workers` cooks. One cook assembles a whole order (keeps ownership
//    of toppings/packaging with one person). Prep time = sum of the order's units,
//    scaled by the measured kitchen pace.
//  - Oven: `ovenSlots` pizza positions. Every oven item occupies one slot for its own
//    bake time (sizes/crusts differ). Slots are reserved as time intervals, so the
//    engine can never put more items in the oven than it holds.
//  - An order's items go into the oven when its prep is finished; it is ready when the
//    last item comes out plus a finish step (cut, box, bag).
//
// Priority
//  - Waiting orders are ranked by latest-start-time: promised ready time minus the
//    work they still need. Because promises are anchored to arrival, an older order's
//    deadline always comes before a newer one's, so large orders cannot be starved,
//    while a small order may go first when it has the more urgent deadline.
//  - New orders are "fast-tracked" (ranked by their own natural deadline) only if
//    that makes no existing order miss its promise; otherwise they queue behind.
//  - Orders already preparing or baking are locked: only their *remaining* work is
//    scheduled, and overruns push their own and later estimates back.
//  - Identical pizzas: when a cook is free and an almost-equally-urgent order shares an
//    identical pizza with the one they just made, the engine hands them that order and
//    the shared pizzas get a set-up discount. Orders are never merged.
import type { WorkUnit } from "./pricing";

export const MIN = 60_000;

export type SchedStatus = "queued" | "preparing" | "baking";

export interface SchedOrder {
  id: string;
  createdAt: number;
  /** Promised ready time in ms. Infinity = lowest priority (no promise yet). */
  dueAt: number;
  status: SchedStatus;
  startedAt?: number | null;
  bakeStartedAt?: number | null;
  units: WorkUnit[];
}

export interface SchedConfig {
  workers: number;
  ovenSlots: number;
  /** Cut / box / bag time after the last item leaves the oven. */
  finishMin: number;
  /** Measured actual-vs-planned prep ratio (1 = on plan). */
  paceFactor: number;
  /** Prep cost multiplier for an identical unit made right after another (dough out, toppings open). */
  batchFactor: number;
  /** How much less urgent (minutes) an order may be and still be pulled forward to batch. */
  affinityWindowMin: number;
  /** Remaining prep assumed for an order that has overrun its plan. */
  overrunFloorMin: number;
  /** Remaining bake assumed for an item past its bake time that is still marked baking. */
  bakeOverrunFloorMin: number;
}

export const DEFAULT_SCHED_CONFIG: SchedConfig = {
  workers: 2,
  ovenSlots: 6,
  finishMin: 1,
  paceFactor: 1,
  batchFactor: 0.6,
  affinityWindowMin: 3,
  overrunFloorMin: 1,
  bakeOverrunFloorMin: 0.5,
};

export interface OvenBooking { slot: number; start: number; end: number; orderId: string; label: string }
export interface PrepBooking { worker: number; start: number; end: number; orderId: string }

export interface OrderPlan {
  id: string;
  status: SchedStatus;
  /** 1-based position in the recommended start sequence (locked orders first). */
  sequence: number;
  worker: number;
  prepStartAt: number;
  prepEndAt: number;
  /** Planned (remaining) prep minutes. */
  prepMin: number;
  ovenInAt: number | null;
  ovenOutAt: number | null;
  readyAt: number;
  /** Minutes past the promise (0 if on time or no promise). */
  lateByMin: number;
  /** Order made just before on the same station that shares identical pizzas. */
  batchedWith: string | null;
}

export interface Schedule {
  now: number;
  plans: Map<string, OrderPlan>;
  /** Order ids in recommended start sequence. */
  sequence: string[];
  oven: OvenBooking[];
  prep: PrepBooking[];
}

const EPS = 1e-6;

export function prepMinutes(units: WorkUnit[], cfg: SchedConfig, carrySigs?: Set<string>): { minutes: number; shared: boolean } {
  const seen = new Set(carrySigs ?? []);
  let total = 0;
  let shared = false;
  for (const u of units) {
    if (seen.has(u.sig) && u.prepMin > 0) {
      total += u.prepMin * cfg.batchFactor;
      if (carrySigs?.has(u.sig)) shared = true;
    } else {
      total += u.prepMin;
    }
    seen.add(u.sig);
  }
  return { minutes: total * cfg.paceFactor, shared };
}

function maxBake(units: WorkUnit[]): number {
  return units.reduce((m, u) => Math.max(m, u.bakeMin), 0);
}

/** Minutes of work an order needs from an idle kitchen (prep + longest bake + finish). */
export function standaloneMinutes(units: WorkUnit[], cfg: SchedConfig): number {
  return prepMinutes(units, cfg).minutes + maxBake(units) + cfg.finishMin;
}

class Oven {
  private slots: OvenBooking[][];
  constructor(n: number) {
    this.slots = Array.from({ length: Math.max(0, n) }, () => []);
  }
  /** Earliest interval of `dur` ms starting at or after `earliest` in any slot (no booking made). */
  find(earliest: number, dur: number): { slot: number; start: number } {
    let best: { slot: number; start: number } | null = null;
    this.slots.forEach((bookings, slot) => {
      let t = earliest;
      for (const b of bookings) {
        if (t + dur <= b.start + EPS) break;
        if (b.end > t) t = b.end;
      }
      if (!best || t < best.start - EPS) best = { slot, start: t };
    });
    if (!best) throw new Error("Oven has no slots");
    return best;
  }
  reserve(earliest: number, dur: number, orderId: string, label: string): OvenBooking {
    const { slot, start } = this.find(earliest, dur);
    const booking: OvenBooking = { slot, start, end: start + dur, orderId, label };
    const list = this.slots[slot];
    list.push(booking);
    list.sort((a, b) => a.start - b.start);
    return booking;
  }
  all(): OvenBooking[] {
    return this.slots.flat().sort((a, b) => a.start - b.start || a.slot - b.slot);
  }
}

function byStable<T extends { createdAt: number; id: string }>(a: T, b: T): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function computeSchedule(orders: SchedOrder[], cfg: SchedConfig, now: number): Schedule {
  if (cfg.workers < 1) throw new Error("At least one prep worker is required");
  const needsOven = orders.some((o) => o.units.some((u) => u.bakeMin > 0));
  if (needsOven && cfg.ovenSlots < 1) throw new Error("At least one oven slot is required");

  const oven = new Oven(cfg.ovenSlots);
  const prep: PrepBooking[] = [];
  const plans = new Map<string, OrderPlan>();
  const sequence: string[] = [];
  const freeAt = Array.from({ length: cfg.workers }, () => now);
  const lastSigs: Set<string>[] = Array.from({ length: cfg.workers }, () => new Set());

  const nextWorker = () => freeAt.reduce((best, t, i) => (t < freeAt[best] - EPS ? i : best), 0);

  const finalize = (o: SchedOrder, p: Omit<OrderPlan, "readyAt" | "lateByMin" | "ovenInAt" | "ovenOutAt" | "sequence">, ovenFrom: number | null) => {
    let ovenIn: number | null = null;
    let ovenOut: number | null = null;
    if (ovenFrom !== null) {
      // Longest bakes first so they get the earliest slots.
      const ovenUnits = o.units.filter((u) => u.bakeMin > 0).sort((a, b) => b.bakeMin - a.bakeMin);
      for (const u of ovenUnits) {
        const b = oven.reserve(ovenFrom, u.bakeMin * MIN, o.id, u.label);
        ovenIn = ovenIn === null ? b.start : Math.min(ovenIn, b.start);
        ovenOut = ovenOut === null ? b.end : Math.max(ovenOut, b.end);
      }
    }
    const readyAt = Math.max(ovenOut ?? p.prepEndAt, p.prepEndAt) + cfg.finishMin * MIN;
    const lateByMin = Number.isFinite(o.dueAt) ? Math.max(0, (readyAt - o.dueAt) / MIN) : 0;
    sequence.push(o.id);
    plans.set(o.id, { ...p, sequence: sequence.length, ovenInAt: ovenIn, ovenOutAt: ovenOut, readyAt, lateByMin });
  };

  // 1. Baking orders: their items are already in the oven (remaining time only).
  for (const o of orders.filter((x) => x.status === "baking").sort(byStable)) {
    const bakeStart = o.bakeStartedAt ?? now;
    const ovenUnits = o.units.filter((u) => u.bakeMin > 0).sort((a, b) => b.bakeMin - a.bakeMin);
    let ovenOut = now;
    for (const u of ovenUnits) {
      // On schedule: the real remaining bake. Past its bake time but not marked out: assume a little more.
      const plannedEnd = bakeStart + u.bakeMin * MIN;
      const end = plannedEnd > now ? plannedEnd : now + cfg.bakeOverrunFloorMin * MIN;
      const b = oven.reserve(now, end - now, o.id, u.label);
      ovenOut = Math.max(ovenOut, b.end);
    }
    const readyAt = ovenOut + cfg.finishMin * MIN;
    sequence.push(o.id);
    plans.set(o.id, {
      id: o.id, status: o.status, sequence: sequence.length, worker: -1,
      prepStartAt: o.startedAt ?? bakeStart, prepEndAt: bakeStart, prepMin: 0,
      ovenInAt: bakeStart, ovenOutAt: ovenOut, readyAt,
      lateByMin: Number.isFinite(o.dueAt) ? Math.max(0, (readyAt - o.dueAt) / MIN) : 0,
      batchedWith: null,
    });
  }

  // 2. Preparing orders: locked to a cook; only remaining prep is scheduled.
  for (const o of orders.filter((x) => x.status === "preparing").sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || byStable(a, b))) {
    const w = nextWorker();
    const planned = prepMinutes(o.units, cfg).minutes;
    const elapsed = Math.max(0, (now - (o.startedAt ?? now)) / MIN);
    // On schedule: the real remaining prep. Past the plan: if the oven is full the pizzas are
    // made and waiting for a slot (the cook is free); otherwise the cook is genuinely running
    // late, so assume another `overrunFloorMin`.
    const longestBake = maxBake(o.units);
    const waitingForOven =
      elapsed >= planned && longestBake > 0 && oven.find(now, longestBake * MIN).start > now + EPS;
    const remaining = elapsed < planned ? planned - elapsed : waitingForOven ? 0 : cfg.overrunFloorMin;
    const start = Math.max(now, freeAt[w]);
    const end = start + remaining * MIN;
    freeAt[w] = end;
    lastSigs[w] = new Set(o.units.map((u) => u.sig));
    prep.push({ worker: w, start, end, orderId: o.id });
    const usesOven = o.units.some((u) => u.bakeMin > 0);
    finalize(o, { id: o.id, status: o.status, worker: w, prepStartAt: o.startedAt ?? start, prepEndAt: end, prepMin: remaining, batchedWith: null }, usesOven ? end : null);
  }

  // 3. Queued orders: list scheduling by latest-start-time with batching affinity.
  const lastOrderOn: (string | null)[] = Array.from({ length: cfg.workers }, () => null);
  const keyOf = new Map<string, number>();
  for (const o of orders) {
    if (o.status !== "queued") continue;
    keyOf.set(o.id, Number.isFinite(o.dueAt) ? o.dueAt - standaloneMinutes(o.units, cfg) * MIN : Number.POSITIVE_INFINITY);
  }
  const remaining = orders
    .filter((o) => o.status === "queued")
    .sort((a, b) => {
      const ka = keyOf.get(a.id)!;
      const kb = keyOf.get(b.id)!;
      if (ka !== kb) return ka < kb ? -1 : 1;
      return byStable(a, b);
    });

  while (remaining.length) {
    const w = nextWorker();
    const best = remaining[0];
    let pickIdx = 0;
    const carry = lastSigs[w];
    if (carry.size) {
      const bestKey = keyOf.get(best.id)!;
      const limit = bestKey + cfg.affinityWindowMin * MIN;
      for (let i = 0; i < remaining.length; i++) {
        const k = keyOf.get(remaining[i].id)!;
        if (k > limit) break;
        if (remaining[i].units.some((u) => carry.has(u.sig) && u.prepMin > 0)) {
          pickIdx = i;
          break;
        }
      }
    }
    const o = remaining.splice(pickIdx, 1)[0];
    const { minutes, shared } = prepMinutes(o.units, cfg, carry);
    const start = Math.max(now, freeAt[w]);
    const end = start + minutes * MIN;
    freeAt[w] = end;
    prep.push({ worker: w, start, end, orderId: o.id });
    const batchedWith = shared ? lastOrderOn[w] : null;
    lastSigs[w] = new Set(o.units.map((u) => u.sig));
    lastOrderOn[w] = o.id;
    const usesOven = o.units.some((u) => u.bakeMin > 0);
    finalize(o, { id: o.id, status: o.status, worker: w, prepStartAt: start, prepEndAt: end, prepMin: minutes, batchedWith }, usesOven ? end : null);
  }

  return { now, plans, sequence, oven: oven.all(), prep };
}

export interface QuoteOptions {
  /** Safety margin added to the simulated ready time for the customer promise. */
  promiseBufferMin: number;
  /** Queue depth (minutes of prep per cook) above which the quote is flagged as busy. */
  busyBacklogMin: number;
}

export const DEFAULT_QUOTE_OPTIONS: QuoteOptions = { promiseBufferMin: 2, busyBacklogMin: 35 };

export type Quote =
  | {
      ok: true;
      /** Customer-facing promise (rounded up to the minute, includes buffer). */
      promisedAt: number;
      /** Raw simulated ready time. */
      estimatedReadyAt: number;
      waitMin: number;
      mode: "fast_track" | "queued";
      confidence: "normal" | "busy";
      /** Upper end of a range to communicate when busy. */
      rangeMaxAt: number | null;
      plan: OrderPlan;
    }
  | { ok: false; reason: string };

export function ceilToMinute(t: number): number {
  return Math.ceil(t / MIN - EPS) * MIN;
}

export const QUOTE_ID = "__quote__";

/**
 * Quote a new order against the current kitchen. Used by the website cart, checkout,
 * and the phone agent — the only place wait times are computed.
 */
export function quoteNewOrder(
  existing: SchedOrder[],
  units: WorkUnit[],
  cfg: SchedConfig,
  now: number,
  opts: QuoteOptions = DEFAULT_QUOTE_OPTIONS,
  id = QUOTE_ID,
): Quote {
  if (cfg.workers < 1) return { ok: false, reason: "No cooks are on the line right now, so the kitchen can't take a time estimate." };
  if (units.some((u) => u.bakeMin > 0) && cfg.ovenSlots < 1) return { ok: false, reason: "The oven is unavailable right now." };

  const baseline = computeSchedule(existing, cfg, now);
  const candidate = (dueAt: number): SchedOrder => ({ id, createdAt: now, dueAt, status: "queued", units });

  // Pass 1: fast-track using the order's own natural deadline.
  const natural = now + standaloneMinutes(units, cfg) * MIN;
  let mode: "fast_track" | "queued" = "fast_track";
  let schedule = computeSchedule([...existing, candidate(natural)], cfg, now);
  const harmed = existing.some((o) => {
    const before = baseline.plans.get(o.id)!;
    const after = schedule.plans.get(o.id)!;
    return after.readyAt > before.readyAt + 30_000 && after.readyAt > o.dueAt;
  });
  if (harmed) {
    // Pass 2: queue behind every existing promise.
    mode = "queued";
    schedule = computeSchedule([...existing, candidate(Number.POSITIVE_INFINITY)], cfg, now);
  }

  const plan = schedule.plans.get(id)!;
  const promisedAt = ceilToMinute(plan.readyAt + opts.promiseBufferMin * MIN);
  const waitMin = Math.round((promisedAt - now) / MIN);

  // Busy if the line is backed up or already running late.
  const backlogPerCook =
    existing.filter((o) => o.status === "queued").reduce((s, o) => s + prepMinutes(o.units, cfg).minutes, 0) / cfg.workers;
  const runningLate = [...baseline.plans.values()].some((p) => p.lateByMin > 5);
  const busy = backlogPerCook > opts.busyBacklogMin || runningLate || waitMin > 60;
  const rangeMaxAt = busy ? ceilToMinute(promisedAt + Math.max(10, waitMin * 0.25) * MIN) : null;

  return { ok: true, promisedAt, estimatedReadyAt: plan.readyAt, waitMin, mode, confidence: busy ? "busy" : "normal", rangeMaxAt, plan };
}
