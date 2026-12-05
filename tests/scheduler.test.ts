import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCHED_CONFIG, MIN, computeSchedule, quoteNewOrder, standaloneMinutes,
  type OvenBooking, type SchedConfig, type SchedOrder,
} from "../shared/scheduler";
import type { WorkUnit } from "../shared/pricing";
import { expandUnits, priceCart } from "../shared/pricing";
import { PIZZA_STARTER_MENU } from "../shared/menu";

const T0 = Date.UTC(2026, 11, 4, 23, 0, 0); // fixed clock: deterministic tests
const cfg = (over: Partial<SchedConfig> = {}): SchedConfig => ({ ...DEFAULT_SCHED_CONFIG, ...over });

const large = (sig = "pizza|large|pep"): WorkUnit => ({ sig, label: "Large", prepMin: 3, bakeMin: 10 });
const many = (n: number, sig?: string) => Array.from({ length: n }, () => large(sig));

let seq = 0;
function order(units: WorkUnit[], over: Partial<SchedOrder> = {}): SchedOrder {
  const createdAt = over.createdAt ?? T0;
  return {
    id: over.id ?? `o${++seq}`,
    createdAt,
    dueAt: over.dueAt ?? createdAt + standaloneMinutes(units, DEFAULT_SCHED_CONFIG) * MIN,
    status: over.status ?? "queued",
    startedAt: over.startedAt ?? null,
    bakeStartedAt: over.bakeStartedAt ?? null,
    units,
  };
}

const mins = (t: number) => Math.round(((t - T0) / MIN) * 100) / 100;

function maxOvenConcurrency(bookings: OvenBooking[]): number {
  const events = bookings.flatMap((b) => [[b.start, 1], [b.end, -1]] as const);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // ends before starts at the same instant
  let cur = 0;
  let max = 0;
  for (const [, d] of events) max = Math.max(max, (cur += d));
  return max;
}

describe("scheduling engine", () => {
  it("one small order: prep + bake + finish from an idle kitchen", () => {
    const o = order([large()], { id: "a" });
    const s = computeSchedule([o], cfg(), T0);
    const p = s.plans.get("a")!;
    expect(mins(p.prepEndAt)).toBe(3);
    expect(mins(p.ovenInAt!)).toBe(3);
    expect(mins(p.readyAt)).toBe(14);

    const q = quoteNewOrder([], [large()], cfg(), T0);
    expect(q.ok && q.waitMin).toBe(16); // 14 min + 2 min promise buffer
    expect(q.ok && q.mode).toBe("fast_track");
  });

  it("multiple simultaneous orders share cooks in parallel, then queue", () => {
    const a = order([large("a")], { id: "a" });
    const b = order([large("b")], { id: "b", createdAt: T0 + 1 });
    const c = order([large("c")], { id: "c", createdAt: T0 + 2 });
    const s = computeSchedule([a, b, c], cfg({ workers: 2 }), T0);
    expect(mins(s.plans.get("a")!.readyAt)).toBe(14);
    expect(mins(s.plans.get("b")!.readyAt)).toBe(14);
    expect(mins(s.plans.get("c")!.prepStartAt)).toBe(3);
    expect(mins(s.plans.get("c")!.readyAt)).toBe(17);
    expect(s.sequence).toEqual(["a", "b", "c"]);
  });

  it("large order: batches identical pizzas within the order and uses two oven rounds", () => {
    const big = order(many(10), { id: "big" });
    const s = computeSchedule([big], cfg({ ovenSlots: 6 }), T0);
    const p = s.plans.get("big")!;
    expect(mins(p.prepEndAt)).toBe(19.2); // 3 + 9 × (3 × 0.6)
    expect(mins(p.readyAt)).toBe(40.2); // 6 in at 19.2, 4 more at 29.2, out at 39.2, +1 finish
    expect(maxOvenConcurrency(s.oven)).toBeLessThanOrEqual(6);
  });

  it("different pizza sizes bake for different times; ready waits for the longest", () => {
    const priced = priceCart(PIZZA_STARTER_MENU, [
      { itemId: "cheese", size: "small", quantity: 1 },
      { itemId: "cheese", size: "xlarge", quantity: 1 },
    ]);
    if (!priced.ok) throw new Error(priced.errors.join());
    const units = expandUnits(PIZZA_STARTER_MENU, priced.lines);
    expect(units.map((u) => u.bakeMin)).toEqual([8, 11]);
    const s = computeSchedule([order(units, { id: "mix" })], cfg(), T0);
    const p = s.plans.get("mix")!;
    expect(mins(p.prepEndAt)).toBe(5.5); // 2 + 3.5
    expect(mins(p.readyAt)).toBe(17.5); // 5.5 + 11 + 1
  });

  it("limited oven capacity: never more items in the oven than slots", () => {
    const units = [large("a"), large("b"), large("c")];
    const s = computeSchedule([order(units, { id: "x" })], cfg({ ovenSlots: 1 }), T0);
    expect(maxOvenConcurrency(s.oven)).toBe(1);
    expect(mins(s.plans.get("x")!.readyAt)).toBe(40); // prep 9, bakes 9-19, 19-29, 29-39, +1

    // Stress: many orders, small oven.
    const lots = Array.from({ length: 12 }, (_, i) => order(many(1 + (i % 4), `s${i % 3}`), { id: `l${i}`, createdAt: T0 + i }));
    const s2 = computeSchedule(lots, cfg({ workers: 3, ovenSlots: 4 }), T0);
    expect(maxOvenConcurrency(s2.oven)).toBeLessThanOrEqual(4);
    expect(s2.plans.size).toBe(12);
  });

  it("identical pizzas across orders are made back-to-back, but orders stay separate", () => {
    const pep = "pizza|large|hand_tossed|pepperoni";
    const a = order([large(pep)], { id: "A", createdAt: T0 });
    const c = order([large("pizza|large|hand_tossed|")], { id: "C", createdAt: T0 + 1000 });
    const b = order([large(pep)], { id: "B", createdAt: T0 + 2000 });
    const s = computeSchedule([a, c, b], cfg({ workers: 1 }), T0);
    expect(s.sequence).toEqual(["A", "B", "C"]); // B pulled forward to batch with A
    expect(s.plans.get("B")!.batchedWith).toBe("A");
    expect(s.plans.get("B")!.prepMin).toBeCloseTo(1.8); // 3 × 0.6 set-up discount
    expect(s.plans.size).toBe(3);

    // The batching genuinely saves time versus no batching.
    const noBatch = computeSchedule([a, c, b], cfg({ workers: 1, batchFactor: 1 }), T0);
    const lastPrep = (x: typeof s) => Math.max(...x.prep.map((p) => p.end));
    expect(lastPrep(s)).toBeLessThan(lastPrep(noBatch));
    // C (not batchable) is delayed by at most the batch window.
    expect(s.plans.get("C")!.readyAt - noBatch.plans.get("C")!.readyAt).toBeLessThanOrEqual(DEFAULT_SCHED_CONFIG.affinityWindowMin * MIN);
  });

  it("new order arriving while others are baking waits for a free oven slot", () => {
    const baking = order(many(2, "x"), { id: "bk", status: "baking", startedAt: T0 - 8 * MIN, bakeStartedAt: T0 - 4 * MIN });
    const s = computeSchedule([baking], cfg({ ovenSlots: 2 }), T0);
    expect(mins(s.plans.get("bk")!.readyAt)).toBe(7); // 6 min of bake left + 1

    const q = quoteNewOrder([baking], [large()], cfg({ ovenSlots: 2 }), T0);
    if (!q.ok) throw new Error(q.reason);
    expect(mins(q.plan.ovenInAt!)).toBe(6); // prepped by 3, but the oven is full until 6
    expect(mins(q.estimatedReadyAt)).toBe(17);
    expect(q.waitMin).toBe(19);
  });

  it("delayed preparation pushes that order and the ones behind it later", () => {
    const slow = order([large("s")], { id: "slow", status: "preparing", startedAt: T0 - 10 * MIN });
    const next = order([large("n")], { id: "next", createdAt: T0 + 1 });
    const at = (now: number) => computeSchedule([slow, next], cfg({ workers: 1 }), now);
    const s1 = at(T0);
    expect(mins(s1.plans.get("slow")!.prepEndAt)).toBe(1); // overran: assume 1 more minute
    expect(mins(s1.plans.get("slow")!.readyAt)).toBe(12);
    const s2 = at(T0 + 5 * MIN); // still not in the oven 5 minutes later
    expect(mins(s2.plans.get("slow")!.readyAt)).toBe(17);
    expect(s2.plans.get("next")!.readyAt - s1.plans.get("next")!.readyAt).toBe(5 * MIN);
  });

  it("cancelling an order moves later orders earlier", () => {
    const a = order([large("a")], { id: "a" });
    const b = order(many(4, "b"), { id: "b", createdAt: T0 + 1 });
    const c = order([large("c")], { id: "c", createdAt: T0 + 2 });
    const before = computeSchedule([a, b, c], cfg({ workers: 1 }), T0);
    const after = computeSchedule([a, c], cfg({ workers: 1 }), T0);
    expect(after.plans.has("b")).toBe(false);
    expect(after.plans.get("c")!.readyAt).toBeLessThan(before.plans.get("c")!.readyAt);
    expect(after.plans.get("a")!.readyAt).toBe(before.plans.get("a")!.readyAt);
  });

  describe("fairness between small and large orders", () => {
    const one = cfg({ workers: 1 });

    it("a small order does not jump a large order if that would break its promise", () => {
      const q = quoteNewOrder([], many(8), one, T0);
      if (!q.ok) throw new Error(q.reason);
      const big = order(many(8), { id: "big", dueAt: q.promisedAt });
      const sq = quoteNewOrder([big], [large("small")], one, T0 + MIN, undefined, "small");
      if (!sq.ok) throw new Error(sq.reason);
      expect(sq.mode).toBe("queued");
      const s = computeSchedule([big, order([large("small")], { id: "small", createdAt: T0 + MIN, dueAt: sq.promisedAt })], one, T0 + MIN);
      expect(s.plans.get("big")!.lateByMin).toBe(0);
      expect(s.plans.get("small")!.lateByMin).toBe(0);
    });

    it("a small order is not stuck behind a large one when there is slack", () => {
      const big = order(many(8), { id: "big", dueAt: T0 + 60 * MIN });
      const sq = quoteNewOrder([big], [large("small")], one, T0, undefined, "small");
      if (!sq.ok) throw new Error(sq.reason);
      expect(sq.mode).toBe("fast_track");
      expect(sq.waitMin).toBeLessThan(20);
      const s = computeSchedule([big, order([large("small")], { id: "small", dueAt: sq.promisedAt })], one, T0);
      expect(s.plans.get("big")!.lateByMin).toBe(0);
    });

    it("a steady stream of small orders never starves a large order (kitchen follows the plan)", () => {
      const q = quoteNewOrder([], many(6), one, T0);
      if (!q.ok) throw new Error(q.reason);
      let active: SchedOrder[] = [order(many(6), { id: "big", dueAt: q.promisedAt })];
      const finished = new Map<string, { readyAt: number; dueAt: number }>();
      const step = MIN; // = overrunFloorMin, so an order waiting on the oven is picked up when a slot frees
      for (let now = T0; now <= T0 + 120 * MIN; now += step) {
        // A small order calls in every 2 minutes for the first 20 minutes.
        if (now > T0 && now <= T0 + 20 * MIN && (now - T0) % (2 * MIN) === 0) {
          const id = `s${(now - T0) / MIN}`;
          const sq = quoteNewOrder(active, [large(id)], one, now, undefined, id);
          if (!sq.ok) throw new Error(sq.reason);
          active.push(order([large(id)], { id, createdAt: now, dueAt: sq.promisedAt }));
        }
        // Cooks follow the plan: start, load the oven and finish on schedule.
        const plan = computeSchedule(active, one, now);
        active = active.flatMap((o) => {
          const p = plan.plans.get(o.id)!;
          // Staff pull items when the bake ends (a cook taps "Ready").
          if (o.status === "baking" && p.ovenOutAt !== null && p.ovenOutAt <= now + step) {
            finished.set(o.id, { readyAt: p.readyAt, dueAt: o.dueAt });
            return [];
          }
          if (o.status === "queued" && p.prepStartAt <= now + step) return [{ ...o, status: "preparing" as const, startedAt: p.prepStartAt }];
          if (o.status === "preparing" && p.ovenInAt !== null && p.ovenInAt <= now + step) return [{ ...o, status: "baking" as const, bakeStartedAt: p.ovenInAt }];
          return [o];
        });
      }
      expect(active).toHaveLength(0);
      expect(finished.size).toBe(11);
      for (const [id, f] of finished) expect({ id, lateMin: Math.max(0, (f.readyAt - f.dueAt) / MIN) }).toEqual({ id, lateMin: 0 });
      // The big order was not pushed to the back of the line.
      expect(finished.get("big")!.readyAt).toBeLessThan(finished.get("s20")!.readyAt);
    });
  });

  it("updated ready times follow actual kitchen pace and early finishes", () => {
    const a = order([large("a")], { id: "a" });
    const normal = computeSchedule([a], cfg(), T0);
    const slowPace = computeSchedule([a], cfg({ paceFactor: 1.5 }), T0);
    expect(slowPace.plans.get("a")!.readyAt - normal.plans.get("a")!.readyAt).toBe(1.5 * MIN);

    // Cook finished prep early and moved the order to the oven at T0+1 instead of T0+3.
    const prepping = order([large("p")], { id: "p", status: "preparing", startedAt: T0 });
    const queued = order([large("q")], { id: "q", createdAt: T0 + 1 });
    const planned = computeSchedule([prepping, queued], cfg({ workers: 1 }), T0 + MIN);
    const early = computeSchedule(
      [{ ...prepping, status: "baking", bakeStartedAt: T0 + MIN }, queued],
      cfg({ workers: 1 }),
      T0 + MIN,
    );
    expect(early.plans.get("q")!.readyAt).toBeLessThan(planned.plans.get("q")!.readyAt);
    expect(mins(early.plans.get("p")!.readyAt)).toBe(12);
  });

  it("is deterministic and independent of input order", () => {
    const orders = Array.from({ length: 9 }, (_, i) =>
      order(many(1 + (i % 3), `k${i % 2}`), { id: `d${i}`, createdAt: T0 + i * 1000 }),
    );
    const a = computeSchedule(orders, cfg(), T0);
    const b = computeSchedule([...orders].reverse(), cfg(), T0);
    expect(b.sequence).toEqual(a.sequence);
    expect([...b.plans.entries()].sort()).toEqual([...a.plans.entries()].sort());
  });

  it("refuses to quote when it cannot (no cooks / no oven)", () => {
    const q = quoteNewOrder([], [large()], cfg({ workers: 0 }), T0);
    expect(q.ok).toBe(false);
    const q2 = quoteNewOrder([], [large()], cfg({ ovenSlots: 0 }), T0);
    expect(q2.ok).toBe(false);
  });

  it("flags a busy kitchen and gives a range instead of a precise promise", () => {
    const backlog = Array.from({ length: 12 }, (_, i) => order(many(4, `b${i}`), { id: `b${i}`, createdAt: T0 + i }));
    const q = quoteNewOrder(backlog, [large()], cfg(), T0);
    if (!q.ok) throw new Error(q.reason);
    expect(q.confidence).toBe("busy");
    expect(q.rangeMaxAt).toBeGreaterThan(q.promisedAt);
  });
});
