// Demo data loader: two fictional businesses with separate owner accounts.
//   • Amicable (restaurant): 14 days of order history, a kitchen mid-rush
//     "right now", customers, tasks, a permit document, expenses, a message to answer.
//   • Harbor Point Realty (real estate): leads in every pipeline stage, listings,
//     showings, tasks, documents, conversations.
// Everything goes through the real services (real pricing, scheduler quotes, status
// transitions and validation) with a back-dated clock. Names, phone numbers (555-01xx)
// and addresses are made up.
//
// Safety: it only seeds an EMPTY database. If the target already has businesses it
// prints a message and exits without changing anything. For a fresh demo database:
//   DATABASE_FILE=data/demo.db npm run seed:demo
import { openDb } from "./db";
import { AI } from "./ai/client";
import { Services } from "./services";
import { setSetting } from "./db";
import { MIN } from "../shared/scheduler";
import { PIZZA_STARTER_MENU } from "../shared/menu";
import { recommendedTools } from "../shared/platform";
import { addDays, localDate, zonedToEpoch } from "../shared/time";
import type { CreateOrderInput, OrderStatus } from "../shared/types";

type CartLineInput = CreateOrderInput["lines"][number];

const DB_FILE = process.env.DATABASE_FILE ?? "data/stormdesk.db";
const UPLOADS_DIR = process.env.UPLOADS_DIR ?? "data/uploads";
/** Demo-only password for the two fictional owner accounts (documented in the README). */
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || "demo-pass-2026";
const DAYS = 14;
const TZ = "America/New_York";

// Deterministic PRNG so every seeded demo looks the same.
let seed = 20261206;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const between = (a: number, b: number) => a + rand() * (b - a);
const phoneNumber = () => `(555) 01${Math.floor(between(0, 10))}-${String(Math.floor(between(1000, 9999)))}`;

const db = openDb(DB_FILE);
const existing = (db.prepare("SELECT COUNT(*) AS n FROM businesses").get() as { n: number }).n;
if (existing > 0) {
  console.log(`[seed] ${DB_FILE} already has ${existing} businesses — leaving it untouched.`);
  console.log(`[seed] For a fresh demo database run: npm run demo:reset && npm run demo`);
  process.exit(0);
}

const realNow = Date.now();
let clock = realNow;
const s = new Services({ db, ai: new AI({ client: null }), uploadsDir: UPLOADS_DIR, clock: () => clock });
const today = localDate(realNow, TZ);
const at = (dayOffset: number, hhmm: string) => zonedToEpoch(addDays(today, dayOffset), hhmm, TZ);
/** Run fn as if it were time t. */
function asOf<T>(t: number, fn: () => T): T {
  const prev = clock;
  clock = t;
  try {
    return fn();
  } finally {
    clock = prev;
  }
}

// ============================ Amicable ============================

const alex = await s.auth.createUser({ email: "owner@amicable.example", name: "Alex Moreno", password: DEMO_PASSWORD });
const pizza = asOf(realNow - (DAYS + 2) * 86_400_000, () =>
  s.platform.createBusiness(alex.id, {
    name: "Amicable",
    categories: ["restaurant"],
    size: "6–20 people",
    description: "Neighborhood pizzeria making hand-stretched pies, garlic knots and wings since 2009. Pickup only.",
    services: "Pizza (small to extra-large, thin, deep dish and gluten-free crusts), wings, salads, garlic knots, cannoli, drinks. Pickup only; pay at pickup.",
    address: "214 Market Street", city: "Riverton, NJ", timezone: TZ, phone: "(555) 010-2200", email: "hello@amicable.example",
    hours: { mon: { open: "11:00", close: "22:00" }, tue: { open: "11:00", close: "22:00" }, wed: { open: "11:00", close: "22:00" }, thu: { open: "11:00", close: "22:00" }, fri: { open: "11:00", close: "23:00" }, sat: { open: "11:00", close: "23:00" }, sun: { open: "12:00", close: "21:00" } },
  }, { isDemo: true }),
);
const P = pizza.id;
asOf(realNow - (DAYS + 2) * 86_400_000, () => {
  setSetting(db, P, "menu", { ...PIZZA_STARTER_MENU, restaurant: pizza.name });
  s.platform.chooseTools(P, [...recommendedTools(["restaurant"]), "tasks", "documents", "email_assistant", "daily_briefing", "expenses", "inbox", "appointments", "invoices"], alex.name);
  s.platform.configureTool(P, "ai_receptionist", {
    greeting: "Thanks for calling Amicable! Are you calling to place a pickup order?",
    faq: "We're pickup only — no delivery. Pay at pickup with cash or card.\nGluten-free crust is available in small only and is prepared in a shared kitchen.\nLarge parties or catering: take a message for the manager.\nParking: free lot behind the building.",
    takeOrders: true,
  });
  s.platform.configureTool(P, "web_chat", { welcome: "Hi! Questions about our menu or hours? I can help — or tap “Order online” for pickup.", faq: "Pickup only. Gluten-free crust in small only (shared kitchen). Catering: leave your details and the manager will call you back." });
  s.platform.configureTool(P, "kitchen_display", { workers: 2, ovenSlots: 6 });
  s.platform.setOnboarding(P, "done");
});
const kitchen = s.orders(P);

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
  // The pricer rejects an "extra" topping that is already on the pizza; drop those.
  return lines.map((l) => {
    const item = PIZZA_STARTER_MENU.items.find((i) => i.id === l.itemId);
    const base = item && item.kind === "pizza" ? item.defaultToppings : [];
    return l.extraToppings ? { ...l, extraToppings: l.extraToppings.filter((t) => !base.includes(t)) } : l;
  });
}

type Ev = { at: number; run: () => void };
const events: Ev[] = [];
let keyN = 0;

function planOrder(createdAt: number, finalStatus: OrderStatus) {
  const cart = randomCart();
  const name = pick(NAMES);
  const withPhone = rand() < 0.6;
  const ref: { id?: string } = {};
  const key = `seed-${String(++keyN).padStart(6, "0")}`;
  events.push({
    at: createdAt,
    run: () => {
      ref.id = kitchen.createOrder({
        source: rand() < 0.4 ? "phone" : "web", customerName: name, phone: withPhone ? phoneNumber() : null,
        smsOptIn: withPhone && rand() < 0.4, lines: cart, idempotencyKey: key,
      }).order.id;
    },
  });
  if (finalStatus === "cancelled") {
    events.push({ at: createdAt + between(2, 6) * MIN, run: () => ref.id && kitchen.transition(ref.id, "cancelled", { actor: "Kitchen", reason: "customer called to cancel" }) });
    return;
  }
  const startAt = createdAt + between(1, 9) * MIN;
  const prep = between(3, 9) * MIN;
  const bake = between(9, 13) * MIN;
  const path: OrderStatus[] = ["preparing", "baking", "ready", "completed"];
  const times = [startAt, startAt + prep, startAt + prep + bake, startAt + prep + bake + between(2, 12) * MIN];
  path.forEach((to, i) => events.push({ at: times[i], run: () => { if (ref.id) kitchen.transition(ref.id, to, { actor: "Kitchen" }); } }));
}

for (let d = DAYS; d >= 1; d--) {
  const dow = new Date(at(-d, "12:00")).getUTCDay();
  const weekend = dow === 5 || dow === 6;
  for (const [from, to, count] of [[11.25, 13.75, weekend ? 9 : 6], [17, 20.5, weekend ? 22 : 13]] as const) {
    for (let i = 0; i < count; i++) planOrder(at(-d, "00:00") + between(from, to) * 60 * MIN, rand() < 0.04 ? "cancelled" : "completed");
  }
}

// "Right now": a kitchen in the middle of a rush, with step timings on pace with the plan.
const live: [number, OrderStatus, number[]][] = [
  [-26, "ready", [-24, -20.5, -9]],
  [-19, "baking", [-17, -13.5]],
  [-14, "baking", [-12, -8.5]],
  [-6, "preparing", [-2]],
  [-4, "scheduled", []],
  [-2, "scheduled", []],
  [-1, "scheduled", []],
];
for (const [ago, , stepTimes] of live) {
  const cart = randomCart();
  const name = pick(NAMES);
  const ref: { id?: string } = {};
  events.push({ at: realNow + ago * MIN, run: () => { ref.id = kitchen.createOrder({ source: rand() < 0.4 ? "phone" : "web", customerName: name, phone: phoneNumber(), lines: cart, idempotencyKey: `seed-live-${ago}` }).order.id; } });
  const path: OrderStatus[] = ["preparing", "baking", "ready"];
  stepTimes.forEach((t, i) => events.push({ at: realNow + t * MIN, run: () => { if (ref.id) kitchen.transition(ref.id, path[i], { actor: "Kitchen" }); } }));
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
kitchen.recompute("seed");

{
  const ws = s.workspace(P);
  asOf(at(-2, "15:10"), () => ws.createTask({ title: "Call Riverton Produce about the tomato delivery", priority: "normal", dueAt: at(-1, "10:00"), source: "manual" }));
  asOf(at(-1, "09:30"), () => ws.createTask({ title: "Order more 16-inch pizza boxes", priority: "high", dueAt: at(0, "17:00"), source: "manual" }));
  asOf(at(0, "09:00"), () => ws.createTask({ title: "Renew food service permit before it expires", priority: "high", dueAt: at(14, "17:00"), source: "manual" }));
  for (const [d, amt, vendor, desc, cat] of [
    [-12, 48_230, "Riverton Produce", "Weekly produce", "Inventory / Cost of Goods"], [-10, 61_500, "Garden State Cheese Co.", "Mozzarella, 6 cases", "Inventory / Cost of Goods"],
    [-7, 18_900, "PSE&G", "Electric bill", "Rent & Utilities"], [-5, 47_710, "Riverton Produce", "Weekly produce", "Inventory / Cost of Goods"],
    [-3, 12_400, "BoxCo", "Pizza boxes", "Inventory / Cost of Goods"], [-2, 6_500, "Riverton Gazette", "Coupon ad", "Marketing & Advertising"],
  ] as const) asOf(at(d, "10:00"), () => ws.createExpense({ spentAt: at(d, "10:00"), amountCents: amt, vendor, description: desc, category: cat }));
  // A supplier, and two earlier reorder emails on the same weekday as today, so Amicable has a
  // learned habit to offer in the demo ("You usually reorder mozzarella on Saturdays...").
  asOf(at(-30, "09:00"), () => ws.createCustomer({ name: "Jersey Dairy", email: "orders@jerseydairy.example", notes: "Supplier: mozzarella and dairy", source: "manual" }));
  // Team and suppliers Amicable can email or call by name or role.
  asOf(at(-30, "09:05"), () => {
    s.contacts.create(P, { kind: "supplier", name: "Jersey Dairy", role: "Mozzarella and dairy supplier", phone: "(555) 010-4410", email: "orders@jerseydairy.example", notes: "Reorder mozzarella in 20 lb lots." });
    s.contacts.create(P, { kind: "supplier", name: "Riverton Produce", role: "Produce supplier", phone: "(555) 010-3377", email: "sales@rivertonproduce.example", notes: "Weekly produce delivery." });
    s.contacts.create(P, { kind: "supplier", name: "BoxCo", role: "Pizza box supplier", phone: "(555) 010-9021", email: "orders@boxco.example", notes: null });
    s.contacts.create(P, { kind: "staff", name: "Sam Rivera", role: "Kitchen manager", phone: "(555) 010-5512", email: "sam@amicable.example", notes: null });
  });
  {
    const reorder = (daysAgo: number) => ({ item: "mozzarella", qty: 20, unit: "pounds", supplier: "Jersey Dairy", at: at(-daysAgo, "09:30"), weekday: new Date(at(-daysAgo, "12:00")).getUTCDay() });
    const emails = [14, 7].map((d) => ({ to: "Jersey Dairy", at: at(-d, "09:30"), greeting: "Hi {name} team,", closing: "Thanks, / Alex" }));
    setSetting(s.db, P, `amicable_habits:${alex.id}`, { emails, reorders: [reorder(14), reorder(7)], checkins: [], answers: {}, hidden: [] });
    s.learning.refreshNotes(P, alex.id);
  }
  // A caller asking about catering, waiting for the manager.
  asOf(at(0, "10:42"), () => {
    const cust = ws.createCustomer({ name: "Denise Park", phone: "(555) 014-7781", source: "phone" });
    const conv = ws.startConversation("phone", { customerName: "Denise Park", contact: "(555) 014-7781" });
    ws.addMessage(conv, "assistant", "Thanks for calling Amicable! Are you calling to place a pickup order?");
    ws.addMessage(conv, "customer", "Hi, I'm organizing a staff lunch for about 40 people next Friday. Do you do catering?");
    ws.addMessage(conv, "assistant", "I'd love to help with that. Catering is handled by our manager — can I take your name and number so they can call you back?");
    ws.addMessage(conv, "customer", "Sure, Denise Park, 555-014-7781.");
    ws.updateConversation(conv, { status: "needs_reply", summary: "Catering for ~40 people next Friday — wants a callback.", customerId: cust.id });
    ws.createTask({ title: "Get back to Denise Park: catering for ~40 next Friday", notes: "Contact: (555) 014-7781\nVia AI receptionist.", dueAt: at(0, "16:00"), priority: "high", customerId: cust.id, source: "receptionist" });
    s.platform.notify(P, "message", "Denise Park needs a reply", "Catering for ~40 people next Friday — wants a callback.", "/app/inbox");
  });
}
await asOf(at(-20, "11:00"), async () => {
  const permit = `RIVERTON TOWNSHIP HEALTH DEPARTMENT
RETAIL FOOD ESTABLISHMENT LICENSE

Licensee: Amicable LLC
Establishment: Amicable, 214 Market Street, Riverton, NJ
License No.: RFE-2026-0417
Risk type: 3
Issued: ${addDays(today, -345)}
Expires: ${addDays(today, 20)}

This license must be posted in public view. Renewal applications must be received 14 days before expiration.`;
  const doc = await s.docs.upload(P, { filename: "Food Establishment License.txt", buffer: Buffer.from(permit) }, { category: "Licenses & Permits" });
  s.docs.update(P, doc.id, { expiresAt: at(20, "12:00") });
});

// ============================ Harbor Point Realty ============================

const jordan = await s.auth.createUser({ email: "owner@harborpoint.example", name: "Jordan Ellis", password: DEMO_PASSWORD });
const realty = asOf(at(-30, "09:00"), () =>
  s.platform.createBusiness(jordan.id, {
    name: "Harbor Point Realty",
    categories: ["real_estate"],
    size: "2–5 people",
    description: "Independent residential brokerage helping buyers and sellers along the Bayview shoreline.",
    services: "Buyer representation, listing and selling homes, free home valuations, first-time buyer consultations.",
    address: "88 Harbor Avenue, Suite 2", city: "Bayview, NJ", timezone: TZ, phone: "(555) 010-4400", email: "team@harborpoint.example",
    hours: { mon: { open: "09:00", close: "18:00" }, tue: { open: "09:00", close: "18:00" }, wed: { open: "09:00", close: "18:00" }, thu: { open: "09:00", close: "18:00" }, fri: { open: "09:00", close: "18:00" }, sat: { open: "10:00", close: "16:00" }, sun: null },
  }, { isDemo: true }),
);
const R = realty.id;
asOf(at(-30, "09:05"), () => {
  s.platform.chooseTools(R, [...recommendedTools(["real_estate"]), "customers", "ai_receptionist", "doc_generator", "daily_briefing", "insights", "inbox", "marketing"], jordan.name);
  s.platform.configureTool(R, "appointments", { services: "Buyer consultation\nProperty showing\nListing appointment (home valuation)", durationMin: 60 });
  s.platform.configureTool(R, "ai_receptionist", {
    greeting: "Thank you for calling Harbor Point Realty. How can I help you today?",
    faq: "We work with buyers and sellers in Bayview and nearby shore towns.\nHome valuations are free and take about an hour at the property.\nWe don't manage rentals.\nFor offers or contract questions, take a message for Jordan.",
    allowBooking: true,
  });
  s.platform.configureTool(R, "web_chat", { welcome: "Hi! Looking to buy or sell along the Bayview shore? Ask me anything or book a time with our team.", faq: "Free home valuations. Buyer consultations take about an hour. We don't manage rentals." });
  s.platform.setOnboarding(R, "done");
});
{
  const ws = s.workspace(R);
  const leads: [string, string, "new" | "contacted" | "showing" | "offer" | "closed" | "lost", string, string, number][] = [
    ["Samantha Ortiz", "(555) 013-2290", "new", "buyer", "First-time buyer, pre-approved up to $450k. Wants 3 bed near the water.", -1],
    ["Kevin & Laura Bishop", "(555) 016-4471", "new", "seller", "Thinking of selling their 4-bed colonial on Dune Road this spring.", 0],
    ["Marcus Chen", "(555) 012-8834", "contacted", "buyer", "Relocating for work in March. Prefers condos with parking.", -4],
    ["Olivia Grant", "(555) 019-1102", "showing", "buyer", "Saw 41 Seagull Lane; wants a second look with her contractor.", -9],
    ["Henry Walsh", "(555) 015-6620", "offer", "buyer", "Offer submitted on 12 Bay Crest Ct at $612,000; waiting on seller response.", -15],
    ["Priya Raman", "(555) 017-3345", "closed", "seller", "Sold 7 Marina Way. Ask for a review and referrals.", -26],
    ["Tom Becker", "(555) 018-9001", "lost", "buyer", "Decided to keep renting for another year.", -22],
  ];
  const ids: Record<string, string> = {};
  for (const [name, phone, stage, type, notes, d] of leads) {
    ids[name] = asOf(at(d, "10:15"), () => ws.createCustomer({ name, phone, stage, leadType: type, notes, source: "manual" })).id;
  }
  const listings = [
    { address: "41 Seagull Lane, Bayview", priceCents: 529_000_00, beds: 3, baths: 2, sqft: 1650, features: "Renovated kitchen, screened porch, 2 blocks to the beach, detached garage", status: "active" as const },
    { address: "12 Bay Crest Ct, Bayview", priceCents: 625_000_00, beds: 4, baths: 2.5, sqft: 2300, features: "Water views from primary suite, new roof 2024, finished basement", status: "pending" as const },
    { address: "7 Marina Way, Bayview", priceCents: 449_000_00, beds: 2, baths: 2, sqft: 1200, features: "Boat slip included, open floor plan, updated baths", status: "sold" as const },
    { address: "301 Dune Road, Seacliff", priceCents: null, beds: 4, baths: 3, sqft: 2600, features: "Colonial on a corner lot, original hardwood floors", status: "coming_soon" as const },
  ];
  for (const l of listings) asOf(at(-18, "14:00"), () => ws.saveListing(null, l));
  // Past and upcoming appointments (all during opening hours).
  const appts: [number, string, string, string, string, "booked" | "completed"][] = [
    [-9, "11:00", "Property showing", "Olivia Grant", "(555) 019-1102", "completed"],
    [-6, "14:00", "Buyer consultation", "Marcus Chen", "(555) 012-8834", "completed"],
    [-3, "10:00", "Property showing", "Henry Walsh", "(555) 015-6620", "completed"],
    [1, "10:00", "Property showing", "Olivia Grant", "(555) 019-1102", "booked"],
    [1, "15:00", "Listing appointment (home valuation)", "Kevin & Laura Bishop", "(555) 016-4471", "booked"],
    [3, "11:00", "Buyer consultation", "Samantha Ortiz", "(555) 013-2290", "booked"],
  ];
  for (const [d, hhmm, service, name, contact, status] of appts) {
    let startsAt = at(d, hhmm);
    // Skip Sundays (closed) by moving to the next day.
    if (new Date(startsAt).getUTCDay() === 0) startsAt += 86_400_000;
    const a = asOf(at(Math.min(d, 0) - 1, "09:30"), () => ws.createAppointment({ customerName: name, contact, customerId: ids[name], service, startsAt, durationMin: 60, source: "manual" }));
    if (status === "completed") asOf(startsAt + 3600_000, () => ws.updateAppointment(a.id, { status: "completed" }));
  }
  asOf(at(-2, "16:00"), () => ws.createTask({ title: "Send Henry Walsh comparable sales for Bay Crest", dueAt: at(-1, "12:00"), priority: "high", customerId: ids["Henry Walsh"], source: "manual" }));
  asOf(at(-1, "09:00"), () => ws.createTask({ title: "Prepare CMA for the Bishops' listing appointment", dueAt: at(1, "12:00"), priority: "high", customerId: ids["Kevin & Laura Bishop"], source: "manual" }));
  asOf(at(-1, "09:05"), () => ws.createTask({ title: "Ask Priya Raman for a review", dueAt: at(2, "17:00"), priority: "normal", customerId: ids["Priya Raman"], source: "manual" }));
  asOf(at(0, "08:30"), () => ws.createTask({ title: "Order open-house signs for 41 Seagull Lane", dueAt: at(4, "17:00"), priority: "low", source: "manual" }));
  // Website chat that needs a human reply.
  asOf(at(0, "07:55"), () => {
    const conv = ws.startConversation("chat", { customerName: "Rachel Kim", contact: "rachel.kim@example.com" });
    ws.addMessage(conv, "assistant", "Hi! Looking to buy or sell along the Bayview shore? Ask me anything or book a time with our team.");
    ws.addMessage(conv, "customer", "Is the house on Seagull Lane in a flood zone? And what are the annual taxes?");
    ws.addMessage(conv, "assistant", "Good questions — I don't have flood-zone or tax details for that listing, so I'll have Jordan get back to you. What's the best way to reach you?");
    ws.addMessage(conv, "customer", "Email is best: rachel.kim@example.com");
    const cust = ws.upsertCustomerByContact({ name: "Rachel Kim", contact: "rachel.kim@example.com", source: "chat" });
    ws.updateCustomer(cust.id, { stage: "new", leadType: "buyer" });
    ws.updateConversation(conv, { status: "needs_reply", summary: "Asking whether 41 Seagull Lane is in a flood zone and its annual taxes.", customerId: cust.id });
    ws.createTask({ title: "Get back to Rachel Kim: flood zone + taxes for 41 Seagull Lane", notes: "Contact: rachel.kim@example.com\nVia website chat.", dueAt: at(0, "17:00"), priority: "normal", customerId: cust.id, source: "chat" });
    s.platform.notify(R, "message", "Rachel Kim needs a reply", "Flood zone and taxes for 41 Seagull Lane.", "/app/inbox");
  });
}
await asOf(at(-12, "13:00"), async () => {
  const eo = `CERTIFICATE OF PROFESSIONAL LIABILITY (ERRORS & OMISSIONS) INSURANCE

Named insured: Harbor Point Realty LLC
Policy number: EO-55-201934
Carrier: Shoreline Mutual Insurance Co. (fictional)
Coverage: $1,000,000 per claim / $1,000,000 aggregate
Deductible: $2,500
Policy period: ${addDays(today, -330)} to ${addDays(today, 35)}

Certificate holder: State Real Estate Commission`;
  const doc = await s.docs.upload(R, { filename: "E&O Insurance Certificate.txt", buffer: Buffer.from(eo) }, { category: "Insurance" });
  s.docs.update(R, doc.id, { expiresAt: at(35, "12:00") });
});

const orderCounts = db.prepare("SELECT status, COUNT(*) AS n FROM orders WHERE business_id = ? GROUP BY status").all(P) as { status: string; n: number }[];
console.log(`[seed] Seeded ${DB_FILE}`);
console.log(`[seed]   Amicable (/b/${pizza.slug}): ${orderCounts.map((c) => `${c.n} ${c.status}`).join(", ")}`);
console.log(`[seed]   Harbor Point Realty (/b/${realty.slug}): ${(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE business_id = ?").get(R) as { n: number }).n} contacts, ${(db.prepare("SELECT COUNT(*) AS n FROM listings WHERE business_id = ?").get(R) as { n: number }).n} listings`);
console.log(`[seed] Demo sign-ins (password "${DEMO_PASSWORD}"): owner@amicable.example, owner@harborpoint.example`);
db.close();
