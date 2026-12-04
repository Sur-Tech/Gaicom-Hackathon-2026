// Demo data loader. Creates two weeks of order history plus a kitchen that is
// mid-rush "right now", all through the real OrderService (real pricing,
// real scheduler quotes, real status transitions with back-dated clocks).
//
// Safety: it only seeds an EMPTY database. If the target already has orders it
// prints a message and exits without changing anything. To get a fresh demo
// database, point DATABASE_FILE at a new file, e.g.
//   DATABASE_FILE=data/demo.db npm run seed:demo
process.env.TZ = process.env.RESTAURANT_TZ || process.env.TZ || "America/New_York";

import { openDb } from "./db";
import { OrderService } from "./orders";
import { MIN } from "../shared/scheduler";
import { DEMO_MENU } from "../shared/menu";
import type { CreateOrderInput, OrderStatus } from "../shared/types";

type CartLineInput = CreateOrderInput["lines"][number];

const DB_FILE = process.env.DATABASE_FILE ?? "data/stormdesk.db";
const DAYS = 14;

// Deterministic PRNG so every seeded demo looks the same.
let seed = 20261206;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const between = (a: number, b: number) => a + rand() * (b - a);

const NAMES = ["Maria", "Tony", "Jess", "Priya", "Marcus", "Dana", "Luis", "Kim", "Owen", "Aisha", "Ben", "Sofia", "Raj", "Elena", "Chris", "Nina", "Sam", "Grace"];
const PIZZAS = ["cheese", "pepperoni", "pepperoni", "pepperoni", "margherita", "supreme", "meat_lovers", "veggie", "bbq_chicken", "white"];
const SIZES = ["small", "medium", "large", "large", "large", "xlarge"] as const;
const EXTRAS = ["mushrooms", "sausage", "onions", "green_peppers", "jalapenos", "extra_cheese", "bacon", "black_olives"];
const SIDES = ["garlic_knots", "wings", "caesar_salad", "cannoli", "soda_can", "soda_2l"];

function randomCart(): CartLineInput[] {
  const lines: CartLineInput[] = [];
  const pizzas = rand() < 0.55 ? 1 : rand() < 0.75 ? 2 : 3;
  for (let i = 0; i < pizzas; i++) {
    const size = pick(SIZES);
    const crust = size === "small" && rand() < 0.08 ? "gluten_free" : (size === "medium" || size === "large") && rand() < 0.12 ? "deep_dish" : rand() < 0.2 ? "thin" : "hand_tossed";
    const extra = rand() < 0.35 ? [pick(EXTRAS)] : [];
    lines.push({ itemId: pick(PIZZAS), size, crust, extraToppings: extra, quantity: rand() < 0.15 ? 2 : 1, notes: rand() < 0.08 ? "well done" : null });
  }
  if (rand() < 0.45) lines.push({ itemId: pick(SIDES), quantity: 1 });
  return dedupe(lines);
}

// The pricer rejects an "extra" topping that is already on the pizza; drop those.
function dedupe(lines: CartLineInput[]): CartLineInput[] {
  return lines.map((l) => {
    const item = DEMO_MENU.items.find((i) => i.id === l.itemId);
    const base = item && "defaultToppings" in item ? (item.defaultToppings as string[]) : [];
    return l.extraToppings ? { ...l, extraToppings: l.extraToppings.filter((t: string) => !base.includes(t)) } : l;
  });
}

function phoneNumber() {
  return `(555) 01${Math.floor(between(0, 10))}-${String(Math.floor(between(1000, 9999)))}`;
}

const db = openDb(DB_FILE);
const existing = (db.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n;
if (existing > 0) {
  console.log(`[seed] ${DB_FILE} already has ${existing} orders — leaving it untouched.`);
  console.log(`[seed] For a fresh demo database run: DATABASE_FILE=data/demo.db npm run seed:demo`);
  process.exit(0);
}

let clock = Date.now();
const service = new OrderService(db, () => clock);
const realNow = Date.now();

type Ev = { at: number; run: () => void };
const events: Ev[] = [];
let keyN = 0;

/** Schedules one order's whole life as timed events. */
function planOrder(createdAt: number, opts: { finalStatus: OrderStatus; source?: "web" | "phone" }) {
  const cart = randomCart();
  const name = pick(NAMES);
  const withPhone = rand() < 0.6;
  const ref: { id?: string } = {};
  const key = `seed-${String(++keyN).padStart(6, "0")}`;
  events.push({
    at: createdAt,
    run: () => {
      try {
        const r = service.createOrder({
          source: opts.source ?? (rand() < 0.4 ? "phone" : "web"),
          customerName: name,
          phone: withPhone ? phoneNumber() : null,
          smsOptIn: withPhone && rand() < 0.4,
          lines: cart,
          idempotencyKey: key,
        });
        ref.id = r.order.id;
      } catch (err) {
        console.warn(`[seed] skipped an order: ${(err as Error).message}`);
      }
    },
  });
  if (opts.finalStatus === "cancelled") {
    events.push({ at: createdAt + between(2, 6) * MIN, run: () => ref.id && service.transition(ref.id, "cancelled", { actor: "kitchen", reason: "customer called to cancel" }) });
    return;
  }
  const steps: [OrderStatus, number][] = [];
  const startAt = createdAt + between(1, 9) * MIN;
  const prep = between(3, 9) * MIN;
  const bake = between(9, 13) * MIN;
  const order: OrderStatus[] = ["preparing", "baking", "ready", "completed"];
  const times = [startAt, startAt + prep, startAt + prep + bake, startAt + prep + bake + between(2, 12) * MIN];
  for (let i = 0; i < order.length; i++) {
    steps.push([order[i], times[i]]);
    if (order[i] === opts.finalStatus) break;
  }
  for (const [to, at] of steps) {
    events.push({ at, run: () => { if (ref.id) service.transition(ref.id, to, { actor: "kitchen" }); } });
  }
}

// History: lunch and dinner rushes for each past day.
const today = new Date(realNow);
for (let d = DAYS; d >= 1; d--) {
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - d);
  const weekend = day.getDay() === 5 || day.getDay() === 6;
  const windows: [number, number, number][] = [
    [11.25, 13.75, weekend ? 9 : 6], // lunch: hours, order count
    [17, 20.5, weekend ? 22 : 13], // dinner
  ];
  for (const [from, to, count] of windows) {
    for (let i = 0; i < count; i++) {
      const at = day.getTime() + between(from, to) * 60 * MIN;
      planOrder(at, { finalStatus: rand() < 0.04 ? "cancelled" : "completed" });
    }
  }
}

// "Right now": a kitchen in the middle of a rush.
// [minutes ago created, final status, minutes ago each step happened (preparing, baking, ready)]
// Step timings are on pace with the plan so the board opens healthy.
const live: [number, OrderStatus, number[]][] = [
  [-26, "ready", [-24, -20.5, -9]], // waiting on the pickup shelf
  [-19, "baking", [-17, -13.5]],
  [-14, "baking", [-12, -8.5]],
  [-6, "preparing", [-2]],
  [-4, "scheduled", []],
  [-2, "scheduled", []],
  [-1, "scheduled", []],
];
// For live orders, keep every step in the past.
for (const [ago, status, stepTimes] of live) {
  const createdAt = realNow + ago * MIN;
  const cart = randomCart();
  const name = pick(NAMES);
  const key = `seed-live-${ago}`;
  const ref: { id?: string } = {};
  events.push({
    at: createdAt,
    run: () => {
      ref.id = service.createOrder({ source: ago === -2 ? "phone" : rand() < 0.4 ? "phone" : "web", customerName: name, phone: phoneNumber(), lines: cart, idempotencyKey: key }).order.id;
    },
  });
  const path: OrderStatus[] = ["preparing", "baking", "ready"];
  stepTimes.forEach((t, i) => {
    events.push({ at: realNow + t * MIN, run: () => { if (ref.id) service.transition(ref.id, path[i], { actor: "kitchen" }); } });
  });
}

events.sort((a, b) => a.at - b.at);
for (const ev of events) {
  clock = ev.at;
  try {
    ev.run();
  } catch (err) {
    console.warn(`[seed] event skipped: ${(err as Error).message}`);
  }
}
clock = realNow;
service.recompute("seed");

const counts = db.prepare("SELECT status, COUNT(*) AS n FROM orders GROUP BY status").all() as { status: string; n: number }[];
console.log(`[seed] Seeded ${DB_FILE}: ${counts.map((c) => `${c.n} ${c.status}`).join(", ")}`);
