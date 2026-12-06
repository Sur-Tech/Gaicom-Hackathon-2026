// "Simulate a week" for the demo: a realistic past week of pickup orders (lunch and dinner
// rushes, busier on Friday/Saturday, a few cancellations) that go through the real kitchen
// steps, plus bookings for the coming week. It runs the real services with a back-dated clock,
// the same way the demo seed does, so prices, quotes and statuses are all real.
import os from "node:os";
import path from "node:path";
import { Services } from "../services";
import { getSetting } from "../db";
import { MIN } from "../../shared/scheduler";
import { addDays, localDate, zonedToEpoch } from "../../shared/time";
import type { Menu } from "../../shared/menu";
import type { CreateOrderInput, OrderStatus } from "../../shared/types";

const NAMES = ["Maria", "Tony", "Jess", "Priya", "Marcus", "Dana", "Luis", "Kim", "Owen", "Aisha", "Ben", "Sofia", "Raj", "Elena", "Chris", "Nina", "Grace", "Theo"];
const BOOKINGS = ["Catering tasting", "Birthday party pickup (6 pies)", "Supplier visit: Jersey Dairy", "Little League team order", "Staff training", "Office lunch catering", "Oven maintenance"];

export interface WeekResult { orders: number; cancelled: number; revenueCents: number; bookings: number; from: string; to: string }

export function simulateWeek(live: Services, bid: string, days = 7): WeekResult {
  const b = live.platform.getBusiness(bid);
  const tz = b.timezone;
  const menu = getSetting<Menu>(live.db, bid, "menu");
  if (!menu) throw new Error("There's no menu to make orders from.");
  const pizzas = menu.items.filter((i) => i.kind === "pizza" && i.available !== false);
  const sides = menu.items.filter((i) => i.kind !== "pizza" && i.available !== false);
  if (!pizzas.length && !sides.length) throw new Error("Every menu item is sold out.");
  const realNow = live.clock();
  let clock = realNow;
  const s = new Services({ db: live.db, ai: live.ai, uploadsDir: path.join(os.tmpdir(), "amicable-sim"), clock: () => clock, voice: live.voice, mailer: live.mailer, caller: live.caller, weatherFetch: (async () => { throw new Error("offline"); }) as unknown as typeof fetch });
  const kitchen = s.orders(bid);
  const today = localDate(realNow, tz);
  const at = (d: number, hhmm: string) => zonedToEpoch(addDays(today, d), hhmm, tz);
  const rand = Math.random;
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  const between = (a: number, z: number) => a + rand() * (z - a);
  const sizes = ["small", "medium", "large", "large", "large", "xlarge"] as const;
  const cart = (): CreateOrderInput["lines"] => {
    const lines: CreateOrderInput["lines"] = [];
    const n = pizzas.length ? (rand() < 0.55 ? 1 : rand() < 0.75 ? 2 : 3) : 0;
    for (let i = 0; i < n; i++) lines.push({ itemId: pick(pizzas).id, size: pick(sizes), crust: null, extraToppings: [], quantity: rand() < 0.15 ? 2 : 1, notes: null });
    if (sides.length && (rand() < 0.45 || !lines.length)) lines.push({ itemId: pick(sides).id, quantity: 1 });
    return lines;
  };
  const events: { at: number; run: () => void }[] = [];
  let made = 0;
  let cancelled = 0;
  const stamp = realNow.toString(36);
  for (let d = days; d >= 1; d--) {
    const dow = new Date(at(-d, "12:00")).getUTCDay();
    const weekend = dow === 5 || dow === 6;
    for (const [from, to, count] of [[11.25, 13.75, weekend ? 8 : 5], [17, 20.5, weekend ? 18 : 11]] as const) {
      for (let i = 0; i < count; i++) {
        const createdAt = at(-d, "00:00") + between(from, to) * 60 * MIN;
        const lines = cart();
        const name = pick(NAMES);
        const ref: { id?: string } = {};
        const key = `sim-${stamp}-${d}-${from}-${i}`;
        events.push({ at: createdAt, run: () => { ref.id = kitchen.createOrder({ source: rand() < 0.4 ? "phone" : "web", customerName: name, phone: null, lines, idempotencyKey: key }).order.id; made++; } });
        if (rand() < 0.04) {
          events.push({ at: createdAt + between(2, 6) * MIN, run: () => { if (ref.id) { kitchen.transition(ref.id, "cancelled", { actor: "Kitchen", reason: "customer called to cancel" }); cancelled++; } } });
          continue;
        }
        const start = createdAt + between(1, 9) * MIN;
        const prep = between(3, 9) * MIN;
        const bake = between(9, 13) * MIN;
        const steps: [OrderStatus, number][] = [["preparing", start], ["baking", start + prep], ["ready", start + prep + bake], ["completed", start + prep + bake + between(2, 12) * MIN]];
        for (const [to, t] of steps) events.push({ at: t, run: () => { if (!ref.id) return; try { kitchen.transition(ref.id, to, { actor: "Kitchen" }); } catch { /* nothing for the oven: skips baking */ } } });
      }
    }
  }
  events.sort((x, y) => x.at - y.at);
  for (const ev of events) {
    clock = ev.at;
    try { ev.run(); } catch { /* an order the kitchen couldn't take at that moment is skipped */ }
  }
  clock = realNow;
  const revenue = (live.db.prepare("SELECT COALESCE(SUM(total_cents), 0) AS c FROM orders WHERE business_id = ? AND idempotency_key LIKE ? AND status = 'completed'").get(bid, `sim-${stamp}-%`) as { c: number }).c;
  // Bookings for the coming week.
  const ws = live.workspace(bid);
  const customers = ws.listCustomers({ limit: 30 });
  let bookings = 0;
  for (let d = 1; d <= days; d++) {
    for (let k = 0; k < (rand() < 0.5 ? 1 : 2); k++) {
      const hh = 10 + Math.floor(rand() * 6);
      try {
        ws.createAppointment({ customerName: customers.length ? pick(customers).name : pick(NAMES), service: pick(BOOKINGS), startsAt: at(d, `${String(hh).padStart(2, "0")}:${rand() < 0.5 ? "00" : "30"}`), durationMin: 45, source: "assistant" });
        bookings++;
      } catch { /* overlaps an existing booking */ }
    }
  }
  live.events.emit("orders", bid, []);
  return { orders: made, cancelled, revenueCents: revenue, bookings, from: addDays(today, -days), to: addDays(today, days) };
}
