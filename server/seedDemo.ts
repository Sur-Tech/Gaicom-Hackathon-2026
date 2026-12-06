// Demo data loader: two fictional businesses with separate owner accounts.
//   • Amicable (restaurant): 14 days of order history, a kitchen mid-rush
//     "right now", customers, tasks, a permit document, expenses, a message to answer.
//   • For both, a full last 7 days: staff & suppliers, logged emails and calls, invoices,
//     quotes and receipts, appointments, inbox threads, finished and open tasks, documents
//     (including legal drafts), AI memories, regular pickup orders, notifications, activity.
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
  s.platform.chooseTools(P, [...recommendedTools(["restaurant"]), "tasks", "documents", "email_assistant", "daily_briefing", "expenses", "inbox", "appointments", "invoices", "doc_generator", "form_assistant"], alex.name);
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
  s.platform.chooseTools(R, [...recommendedTools(["real_estate"]), "customers", "ai_receptionist", "doc_generator", "daily_briefing", "insights", "inbox", "marketing", "expenses", "invoices", "form_assistant"], jordan.name);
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

// ===================== The last 7 days, in every part of the app =====================
// Contacts, the email & call log, invoices/quotes/receipts, appointments, inbox threads,
// tasks done and open, expenses, documents (including legal ones Amicable must ask about),
// AI memories, regular pickup orders, notifications and activity — for both businesses.
{
  const ws = s.workspace(P);
  const log = (t: number, kind: string, summary: string, link: string | null = "/app") => asOf(t, () => s.platform.logActivity(P, alex.name, kind, summary, link));
  const note = (t: number, kind: string, title: string, body: string | null, link: string | null) => asOf(t, () => s.platform.notify(P, kind, title, body, link));

  // --- Team & suppliers ---
  asOf(at(-7, "08:30"), () => {
    s.contacts.create(P, { kind: "staff", name: "Maya Lopez", role: "Shift lead / cashier", phone: "(555) 010-6120", email: "maya@amicable.example", notes: "Opens Mon–Wed. Handles the register count." });
    s.contacts.create(P, { kind: "staff", name: "Diego Santos", role: "Line cook", phone: "(555) 010-6184", email: "diego@amicable.example", notes: "Works Thu–Sun nights." });
    s.contacts.create(P, { kind: "staff", name: "Hannah Cole", role: "Prep cook", phone: "(555) 010-6233", email: "hannah@amicable.example", notes: "Mornings only; makes the dough." });
    s.contacts.create(P, { kind: "supplier", name: "Northeast Flour Mills", role: "Flour vendor", phone: "(555) 010-7701", email: "orders@neflour.example", notes: "00 flour in 50 lb bags. Minimum order 10 bags. Delivers Tuesdays." });
    s.contacts.create(P, { kind: "supplier", name: "Shore Beverage Co.", role: "Soda and drinks distributor", phone: "(555) 010-7755", email: "accounts@shorebev.example", notes: "Order by Wednesday noon for Friday delivery." });
    s.contacts.create(P, { kind: "other", name: "Riverton Fire Safety", role: "Hood and extinguisher inspection", phone: "(555) 010-8810", email: "service@rivertonfire.example", notes: "Hood cleaning every 6 months." });
    s.contacts.create(P, { kind: "other", name: "Gina Russo", role: "Accountant (CPA)", phone: "(555) 010-8842", email: "gina@russocpa.example", notes: "Wants receipts by the 5th of each month." });
  });
  log(at(-7, "08:31"), "contact", "Added 7 team members and suppliers", "/app/settings#contacts");

  // --- Regular customers ---
  const cust: Record<string, string> = {};
  const regulars: [number, string, string | null, string | null, string, string[], boolean][] = [
    [-7, "John Carter", "(555) 011-4420", "john.carter@example.com", "Picks up 2 large pepperonis every Friday at 6.", ["regular"], true],
    [-7, "Lisa Nguyen", "(555) 011-5531", "lisa.nguyen@example.com", "Gluten-free small with mushrooms. Celiac: remind kitchen about the shared oven.", ["regular", "gluten-free"], true],
    [-6, "Riverton High Boosters", "(555) 011-7012", "boosters@rivertonhigh.example", "Contact: Coach Amy Hart. Team dinners after home games.", ["catering"], false],
    [-6, "Riverton Fire Dept. Station 2", "(555) 011-9090", null, "Lunch pickup Tuesdays and Thursdays at noon.", ["regular", "catering"], false],
    [-4, "Bayview Office Park", "(555) 011-3300", "frontdesk@bayviewoffice.example", "Monthly staff lunch, ~25 people. Invoice to accounts payable.", ["catering"], false],
    [-3, "Carla Diaz", "(555) 011-2288", "carla.diaz@example.com", "Ordered for her daughter's birthday party.", [], true],
    [-1, "Mike O'Brien", "(555) 011-6677", "mike.obrien@example.com", "Complained about a cold pizza on " + addDays(today, -1) + "; given a $10 credit.", [], false],
  ];
  for (const [d, name, phone, email, notes, tags, optIn] of regulars) {
    cust[name] = asOf(at(d, "12:20"), () => ws.createCustomer({ name, phone, email, notes, tags, source: "manual", marketingOptIn: optIn })).id;
  }
  log(at(-2, "12:21"), "customer", "Added 7 customers this week", "/app/customers");

  // --- Regular pickup orders (0 = Monday) ---
  asOf(at(-6, "15:00"), () => {
    s.standing.create(P, { customerName: "John Carter", phone: "+15550114420", lines: [{ itemId: "pepperoni", size: "large", crust: "hand_tossed", extraToppings: [], quantity: 2 }], summary: "2 large pepperoni", weekdays: [4], pickupTime: "18:00", notes: null, createdBy: alex.name });
    s.standing.create(P, { customerName: "Riverton Fire Dept. Station 2", phone: "+15550119090", lines: [{ itemId: "supreme", size: "xlarge", crust: "hand_tossed", extraToppings: [], quantity: 2 }, { itemId: "cheese", size: "xlarge", crust: "hand_tossed", extraToppings: [], quantity: 1 }, { itemId: "wings", quantity: 2 }], summary: "2 XL supreme, 1 XL cheese, 2 orders of wings", weekdays: [1, 3], pickupTime: "12:00", notes: "Pays by card at pickup", createdBy: alex.name });
  });
  log(at(-6, "15:01"), "order", "Set up 2 regular pickup orders (John Carter, Fire Station 2)");

  // --- Quotes, invoices, receipts (NJ sales tax 6.625%) ---
  const boosterItems = [
    { description: "Extra-large pizzas, assorted", quantity: 10, unitCents: 2299 },
    { description: "Garlic knots, party tray", quantity: 4, unitCents: 1800 },
    { description: "Caesar salad, party tray", quantity: 2, unitCents: 3500 },
  ];
  const quote = asOf(at(-6, "16:10"), () => ws.createInvoice({ kind: "quote", customerName: "Riverton High Boosters", customerContact: "boosters@rivertonhigh.example", customerId: cust["Riverton High Boosters"], items: boosterItems, taxRatePct: 6.625, notes: "Team dinner after Friday's home game. Pickup 7:30 PM.", status: "sent" }));
  asOf(at(-5, "10:05"), () => ws.setInvoiceStatus(quote.id, "accepted"));
  note(at(-5, "10:05"), "invoice", "Riverton High Boosters accepted quote " + quote.number, "Team dinner: 10 XL pizzas, knots and salads.", `/app/invoices/${quote.id}`);
  const boosterInv = asOf(at(-5, "10:20"), () => ws.invoiceFromQuote(quote.id, 14));
  asOf(at(-5, "10:21"), () => ws.setInvoiceStatus(boosterInv.id, "sent"));
  log(at(-5, "10:21"), "invoice", `Sent invoice ${boosterInv.number} to Riverton High Boosters`, `/app/invoices/${boosterInv.id}`);
  asOf(at(-1, "14:40"), () => ws.setInvoiceStatus(boosterInv.id, "paid"));
  note(at(-1, "14:40"), "invoice", `Invoice ${boosterInv.number} was paid`, "Riverton High Boosters paid in full.", `/app/invoices/${boosterInv.id}`);
  const officeInv = asOf(at(-3, "11:00"), () => ws.createInvoice({ kind: "invoice", customerName: "Bayview Office Park", customerContact: "frontdesk@bayviewoffice.example", customerId: cust["Bayview Office Park"], items: [{ description: "Large pizzas, assorted", quantity: 8, unitCents: 1899 }, { description: "Wings (10 pc)", quantity: 4, unitCents: 1399 }, { description: "2-liter soda", quantity: 6, unitCents: 349 }], taxRatePct: 6.625, dueInDays: 7, notes: "Monthly staff lunch. Net 7.", status: "sent" }));
  log(at(-3, "11:01"), "invoice", `Sent invoice ${officeInv.number} to Bayview Office Park`, `/app/invoices/${officeInv.id}`);
  asOf(at(-2, "17:45"), () => ws.createInvoice({ kind: "receipt", customerName: "Carla Diaz", customerContact: "carla.diaz@example.com", customerId: cust["Carla Diaz"], items: [{ description: "Large cheese", quantity: 3, unitCents: 1599 }, { description: "Cannoli", quantity: 12, unitCents: 350 }], taxRatePct: 6.625 }));
  asOf(at(-1, "16:30"), () => ws.createInvoice({ kind: "quote", customerName: "Fire Station 2 holiday party", customerContact: "(555) 011-9090", customerId: cust["Riverton Fire Dept. Station 2"], items: [{ description: "Extra-large pizzas, assorted", quantity: 6, unitCents: 2299 }, { description: "Caesar salad, party tray", quantity: 1, unitCents: 3500 }], taxRatePct: 6.625, notes: "Draft — confirm headcount with the captain." }));

  // --- Appointments ---
  const appts: [number, string, string, string, string | null, number, "booked" | "completed" | "no_show"][] = [
    [-5, "15:00", "Catering tasting", "Riverton High Boosters", "(555) 011-7012", 45, "completed"],
    [-4, "14:30", "Job interview: weekend cashier", "Tyler Brooks", "(555) 019-4411", 30, "no_show"],
    [-3, "15:00", "Supplier meeting: new flour pricing", "Northeast Flour Mills", "(555) 010-7701", 45, "completed"],
    [-1, "10:00", "Hood cleaning and inspection", "Riverton Fire Safety", "(555) 010-8810", 120, "completed"],
    [1, "14:00", "Health inspection", "Riverton Township Health Dept.", null, 60, "booked"],
    [2, "15:30", "Catering tasting", "Denise Park", "(555) 014-7781", 45, "booked"],
    [4, "14:30", "Job interview: weekend cashier", "Ana Petrova", "(555) 019-5520", 30, "booked"],
  ];
  for (const [d, hhmm, service, name, contact, mins, status] of appts) {
    const startsAt = at(d, hhmm);
    const a = asOf(Math.min(at(d, "09:00") - 2 * 86_400_000, realNow), () => ws.createAppointment({ customerName: name, contact, customerId: cust[name] ?? null, service, startsAt, durationMin: mins, source: "manual" }));
    if (status !== "booked") asOf(startsAt + mins * MIN, () => ws.updateAppointment(a.id, { status }));
  }

  // --- Inbox: answered threads from the week, and one still open ---
  const thread = (t: number, channel: "chat" | "phone", name: string, contact: string | null, msgs: [string, string][], status: "open" | "needs_reply" | "resolved", summary: string) =>
    asOf(t, () => {
      const conv = ws.startConversation(channel, { customerName: name, contact });
      for (const [role, text] of msgs) ws.addMessage(conv, role as "customer" | "assistant" | "staff", text);
      ws.updateConversation(conv, { status, summary, customerId: cust[name] ?? null });
    });
  thread(at(-6, "13:12"), "chat", "Lisa Nguyen", "lisa.nguyen@example.com", [
    ["assistant", "Hi! Questions about our menu or hours? I can help — or tap “Order online” for pickup."],
    ["customer", "Is the gluten-free crust safe for celiac?"],
    ["assistant", "Our gluten-free crust comes in small only, and it's prepared in a shared kitchen, so we can't promise it's free of cross-contact. Many guests with sensitivities order it, but if you have celiac disease please use your judgment."],
    ["customer", "Ok thanks for being honest. I'll order one for pickup."],
  ], "resolved", "Asked whether the gluten-free crust is celiac-safe; told shared kitchen.");
  thread(at(-5, "18:40"), "phone", "Marcus", "(555) 012-7719", [
    ["assistant", "Thanks for calling Amicable! Are you calling to place a pickup order?"],
    ["customer", "Yeah, a large pepperoni and garlic knots."],
    ["assistant", "Got it: one large pepperoni and one garlic knots, $24.48 with tax. It'll be ready in about 25 minutes. Name for the order?"],
    ["customer", "Marcus. Thanks."],
  ], "resolved", "Phone order: large pepperoni + garlic knots, picked up.");
  thread(at(-3, "20:05"), "chat", "Visitor", null, [
    ["assistant", "Hi! Questions about our menu or hours? I can help — or tap “Order online” for pickup."],
    ["customer", "Are you open on Christmas Eve?"],
    ["assistant", "Holiday hours aren't posted yet — I'll pass this to the manager. Our regular Thursday hours are 11 AM to 10 PM."],
    ["staff", "Hi! Christmas Eve we're open 11 AM – 4 PM. Merry Christmas! — Alex"],
  ], "resolved", "Christmas Eve hours: 11–4 (answered by Alex).");
  thread(at(-1, "19:25"), "phone", "Mike O'Brien", "(555) 011-6677", [
    ["assistant", "Thanks for calling Amicable! Are you calling to place a pickup order?"],
    ["customer", "No, I picked up an hour ago and the pizza was cold by the time I got home. Pretty disappointed."],
    ["assistant", "I'm sorry about that. I'll let the manager know right away so they can make it right. Is this the best number to reach you?"],
    ["customer", "Yes."],
    ["staff", "Called Mike back, apologized, and put a $10 credit on his next order. — Sam"],
  ], "resolved", "Cold pizza complaint; Sam called back and gave a $10 credit.");
  thread(at(0, "08:20"), "chat", "Carla Diaz", "carla.diaz@example.com", [
    ["assistant", "Hi! Questions about our menu or hours? I can help — or tap “Order online” for pickup."],
    ["customer", "Thanks again for the party pizzas! Can I order half cheese / half pepperoni online?"],
    ["assistant", "Glad the party went well! Online orders are one topping style per pizza right now — you can add a note and the kitchen will see it. Want me to check with the manager?"],
  ], "open", "Wants half-and-half pizzas online.");

  // --- Tasks: done this week and still open ---
  const task = (created: number, title: string, due: number, priority: "low" | "normal" | "high", doneAt: number | null, customer?: string, notes?: string) => {
    const t = asOf(created, () => ws.createTask({ title, dueAt: due, priority, customerId: customer ? cust[customer] : null, notes: notes ?? null, source: "manual" }));
    if (doneAt) {
      asOf(doneAt, () => ws.updateTask(t.id, { status: "done" }));
      log(doneAt, "task", `Finished: ${title}`, "/app/tasks?done=1");
    }
  };
  task(at(-7, "10:00"), "Book the hood cleaning", at(-5, "17:00"), "high", at(-6, "11:15"));
  task(at(-6, "09:30"), "Post holiday hours on the door and website", at(-4, "17:00"), "normal", at(-4, "10:05"));
  task(at(-5, "16:00"), "Train Diego on the new oven timer", at(-2, "17:00"), "normal", at(-3, "16:40"));
  task(at(-5, "10:30"), "Confirm Boosters dinner headcount", at(-4, "12:00"), "high", at(-4, "11:30"), "Riverton High Boosters");
  task(at(-3, "11:05"), "Follow up: Bayview Office Park invoice", at(4, "12:00"), "normal", null, "Bayview Office Park");
  task(at(-1, "21:30"), "Fix the walk-in cooler door gasket", at(1, "12:00"), "high", null, undefined, "Door doesn't seal fully; temp drifted to 41°F at close.");
  task(at(-1, "19:50"), "Credit Mike O'Brien $10 on his next order", at(6, "21:00"), "low", null, "Mike O'Brien");
  task(at(0, "08:00"), "Send next week's schedule to the team", at(0, "18:00"), "normal", null);

  // --- Expenses ---
  for (const [d, amt, vendor, desc, cat] of [
    [-6, 38_500, "Northeast Flour Mills", "00 flour, 10 bags", "Inventory / Cost of Goods"],
    [-6, 412_000, "Gusto", "Payroll, week 1", "Payroll"],
    [-4, 21_450, "Shore Beverage Co.", "Soda restock", "Inventory / Cost of Goods"],
    [-4, 8_900, "Square", "Card processing fees", "Software & Subscriptions"],
    [-1, 22_500, "Riverton Fire Safety", "Hood cleaning and inspection", "Equipment"],
    [-1, 59_800, "Jersey Dairy", "Mozzarella, 20 lb x 4", "Inventory / Cost of Goods"],
    [-1, 3_480, "Costco", "Gloves, foil, cleaning supplies", "Materials & Supplies"],
  ] as const) asOf(at(d, "11:30"), () => ws.createExpense({ spentAt: at(d, "11:30"), amountCents: amt, vendor, description: desc, category: cat }));
  log(at(-1, "11:31"), "expense", "Logged 7 expenses this week", "/app/finance");

  // --- Emails and calls Amicable made (shown in Settings → Emails & calls) ---
  const out = (t: number, e: Parameters<typeof s.outbound.add>[1]) =>
    asOf(t, () => {
      const entry = s.outbound.add(P, { actor: alex.name, ...e });
      const who = e.toName ?? e.to;
      log(t, e.channel, e.channel === "email" ? `Emailed ${who}: ${e.subject}` : `Called ${who} (${entry.status}): "${e.body.slice(0, 100)}"`, "/app/settings#calls");
    });
  out(at(-7, "09:30"), { channel: "email", to: "orders@jerseydairy.example", toName: "Jersey Dairy", subject: "Mozzarella order for this week", body: "Hi Jersey Dairy team,\n\nPlease send 20 lb of whole-milk mozzarella with Tuesday's delivery.\n\nThanks,\nAlex", status: "sent", providerId: "<demo-7a1@amicable.example>" });
  out(at(-6, "10:15"), { channel: "call", to: "+15550103377", toName: "Riverton Produce", body: "Hi, this is Amicable calling for Alex Moreno. We'd like to confirm Thursday's tomato delivery, two cases of plum tomatoes. Thank you!", status: "completed", providerId: "CAdemo0000000000000000000000000001", detail: "48 s" });
  out(at(-6, "11:10"), { channel: "email", to: "service@rivertonfire.example", toName: "Riverton Fire Safety", subject: "Hood cleaning appointment", body: "Hi,\n\nCould you come out for our hood cleaning and inspection this week? Mornings before 11 work best.\n\nThanks,\nAlex Moreno\nAmicable, 214 Market Street", status: "sent", providerId: "<demo-6b2@amicable.example>" });
  out(at(-5, "10:22"), { channel: "email", to: "boosters@rivertonhigh.example", toName: "Riverton High Boosters", subject: `Invoice ${boosterInv.number} for Friday's team dinner`, body: `Hi Coach Hart,\n\nThanks for choosing Amicable! Your invoice ${boosterInv.number} is attached. Pickup is Friday at 7:30 PM.\n\nThanks,\nAlex`, status: "sent", providerId: "<demo-5c3@amicable.example>" });
  out(at(-5, "16:45"), { channel: "email", to: "maya@amicable.example", toName: "Maya Lopez", subject: "Schedule for next week", body: "Hi Maya,\n\nHere's next week: Mon–Wed open (10:30–5), Thursday off. Let me know if you need a swap.\n\nThanks,\nAlex", status: "sent", providerId: "<demo-5d4@amicable.example>" });
  out(at(-4, "09:40"), { channel: "call", to: "+15550109021", toName: "BoxCo", body: "Hi, this is Amicable calling for Alex Moreno. We need 300 sixteen-inch pizza boxes by Friday. Please call us back at 555-010-2200.", status: "no-answer", providerId: "CAdemo0000000000000000000000000002" });
  out(at(-4, "13:05"), { channel: "call", to: "+15550109021", toName: "BoxCo", body: "Hi, this is Amicable calling again for Alex Moreno. We need 300 sixteen-inch pizza boxes by Friday.", status: "completed", providerId: "CAdemo0000000000000000000000000003", detail: "62 s" });
  note(at(-4, "09:42"), "call", "BoxCo didn't answer", "Amicable tried to reorder pizza boxes. It tried again at 1 PM and got through.", "/app/settings#calls");
  out(at(-3, "11:02"), { channel: "email", to: "frontdesk@bayviewoffice.example", toName: "Bayview Office Park", subject: `Invoice ${officeInv.number}: staff lunch`, body: `Hello,\n\nAttached is invoice ${officeInv.number} for this month's staff lunch, due in 7 days.\n\nThank you,\nAlex Moreno\nAmicable`, status: "sent", providerId: "<demo-3e5@amicable.example>" });
  out(at(-2, "09:15"), { channel: "email", to: "gina@russocpa.example", toName: "Gina Russo", subject: "November receipts", body: "Hi Gina,\n\nNovember's receipts are in the shared folder. Let me know if anything's missing.\n\nThanks,\nAlex", status: "failed", detail: "Connection timeout talking to the mail server" });
  out(at(-2, "09:20"), { channel: "email", to: "gina@russocpa.example", toName: "Gina Russo", subject: "November receipts", body: "Hi Gina,\n\nNovember's receipts are in the shared folder. Let me know if anything's missing.\n\nThanks,\nAlex", status: "sent", providerId: "<demo-2f6@amicable.example>" });
  out(at(-1, "15:30"), { channel: "call", to: "+15550105512", toName: "Sam Rivera", body: "Hi Sam, it's Amicable for Alex. The walk-in cooler door isn't sealing. Can you check the gasket before close tonight?", status: "busy", providerId: "CAdemo0000000000000000000000000004" });
  out(at(-1, "16:10"), { channel: "email", to: "orders@neflour.example", toName: "Northeast Flour Mills", subject: "Flour order: 10 bags for Tuesday", body: "Hi,\n\nPlease send 10 bags of 00 flour with Tuesday's delivery, at the new price we discussed.\n\nThanks,\nAlex", status: "sent", providerId: "<demo-1g7@amicable.example>" });
  out(at(0, "08:10"), { channel: "call", to: "+15550104410", toName: "Jersey Dairy", body: "Hi, this is Amicable for Alex Moreno. Just confirming today's mozzarella delivery, 20 pounds, before 10 AM. Thank you!", status: "completed", providerId: "CAdemo0000000000000000000000000005", detail: "35 s" });

  // --- Documents: a legal agreement and policy (Amicable asks before drafting these), letters, uploads ---
  await asOf(at(-7, "14:00"), async () => {
    const lease = `COMMERCIAL LEASE — SUMMARY OF TERMS\n\nLandlord: Market Street Properties LLC (fictional)\nTenant: Amicable LLC\nPremises: 214 Market Street, Riverton, NJ (1,850 sq ft, ground floor)\nTerm: 5 years, ${addDays(today, -700)} to ${addDays(today, 1125)}\nBase rent: $4,200 per month, due on the 1st; 3% increase each year\nSecurity deposit: $8,400\nCAM charges: $350 per month\nRenewal option: one 5-year term, notice 180 days before expiration\nUse: restaurant (pizza, pickup only)`;
    await s.docs.upload(P, { filename: "Commercial Lease - 214 Market St.txt", buffer: Buffer.from(lease) }, { category: "Contracts" });
  });
  asOf(at(-6, "17:00"), () => s.docs.createGenerated(P, { title: "Staff Policy: Shifts, Breaks and Food Safety", category: "HR & Staff", docType: "policy", aiDraft: true, createdBy: alex.name, content: "# Staff Policy: Shifts, Breaks and Food Safety\n\n**Draft — review before sharing with staff.**\n\n## Shifts\n- Post availability by Wednesday for the following week.\n- Shift swaps need the shift lead's OK.\n\n## Breaks\n- A 30-minute meal break for shifts over 6 hours.\n\n## Food safety\n- Wash hands at the start of each shift and after handling raw meat.\n- Walk-in cooler must stay at or below 40°F; log the temperature at open and close.\n- Gluten-free pizzas: fresh gloves, separate cutter, tell the customer it's a shared kitchen." }));
  asOf(at(-5, "11:00"), () => s.docs.createGenerated(P, { title: "Catering Agreement — Riverton High Boosters", category: "Contracts", docType: "agreement", aiDraft: true, createdBy: alex.name, content: `# Catering Agreement (draft)\n\n**This is an AI draft, not legal advice. Have it reviewed before signing.**\n\n**Parties:** Amicable LLC ("Caterer") and Riverton High School Boosters ("Client").\n\n**Event:** Team dinner, pickup at 214 Market Street, ${addDays(today, -4)} at 7:30 PM.\n\n**Order:** 10 extra-large pizzas, 4 garlic-knot trays, 2 Caesar salad trays, per quote ${quote.number}.\n\n**Payment:** Invoice due within 14 days of the event.\n\n**Changes and cancellation:** Changes up to 48 hours before pickup at no charge. Cancellations within 24 hours are billed at 50%.\n\n**Allergens:** Food is prepared in a kitchen that handles wheat, dairy and nuts.` }));
  await asOf(at(-4, "10:00"), async () => {
    const gl = `CERTIFICATE OF LIABILITY INSURANCE\n\nInsured: Amicable LLC, 214 Market Street, Riverton, NJ\nCarrier: Garden State Mutual (fictional)\nPolicy: GL-88-430212\nGeneral liability: $1,000,000 each occurrence / $2,000,000 aggregate\nProduct liability: included\nPolicy period: ${addDays(today, -305)} to ${addDays(today, 60)}`;
    const doc = await s.docs.upload(P, { filename: "General Liability Insurance Certificate.txt", buffer: Buffer.from(gl) }, { category: "Insurance" });
    s.docs.update(P, doc.id, { expiresAt: at(60, "12:00") });
  });
  await asOf(at(-3, "09:30"), async () => {
    const tax = `NJ ST-50 SALES AND USE TAX RETURN — QUARTERLY (copy)\n\nBusiness: Amicable LLC\nPeriod: Q3 (Jul–Sep)\nGross receipts: $148,320.00\nTaxable sales: $148,320.00\nSales tax collected: $9,826.20\nFiled: ${addDays(today, -60)}\nNext due: Q4 return by January 20`;
    await s.docs.upload(P, { filename: "Q3 Sales Tax Return (ST-50).txt", buffer: Buffer.from(tax) }, { category: "Tax" });
  });
  asOf(at(-2, "15:00"), () => s.docs.createGenerated(P, { title: "Holiday Office Party Catering Packages", category: "Letters & Proposals", docType: "proposal", aiDraft: true, createdBy: alex.name, content: "# Holiday Office Party Packages\n\n| Package | Feeds | Includes | Price |\n|---|---|---|---|\n| Small team | 10–12 | 4 large pizzas, garlic knots, 2-liter soda | $95 |\n| Department | 20–25 | 8 large pizzas, wings, Caesar tray, 4 sodas | $210 |\n| Whole office | 40–50 | 15 XL pizzas, 2 knot trays, 2 salad trays, cannoli | $425 |\n\nOrder 48 hours ahead. Pickup only." }));
  asOf(at(-1, "17:00"), () => s.docs.createGenerated(P, { title: "Thank-you letter to Riverton High Boosters", category: "Letters & Proposals", docType: "letter", aiDraft: true, createdBy: alex.name, content: "Dear Coach Hart and the Boosters,\n\nThank you for having Amicable cater Friday's team dinner, and congratulations on the win! We'd love to feed the team again — mention this letter for 10% off your next order.\n\nWarmly,\nAlex Moreno\nAmicable" }));
  log(at(-1, "17:01"), "document", "Drafted a thank-you letter to Riverton High Boosters", "/app/documents");

  // --- What Amicable remembers about Alex ---
  for (const [d, text, kind, source] of [
    [-7, "Keep supplier emails short and sign them “Thanks, Alex”.", "style", "told"],
    [-6, "Sam Rivera is the kitchen manager and opens on weekends.", "fact", "told"],
    [-5, "Catering orders of 20 pizzas or more need 48 hours' notice.", "fact", "told"],
    [-4, "Wants to approve any discount over 10% personally.", "preference", "learned"],
    [-2, "Likes the morning briefing as short bullet points, money first.", "style", "learned"],
    [-1, "Gina Russo (CPA) wants receipts by the 5th of each month.", "fact", "learned"],
  ] as const) asOf(at(d, "21:00"), () => s.memory.add(P, alex.id, text, kind, source));

  note(at(-6, "11:16"), "task", "Hood cleaning booked", "Riverton Fire Safety is coming on " + addDays(today, -1) + " at 10 AM.", "/app/appointments");
  note(at(-1, "21:31"), "task", "Walk-in cooler is running warm", "Temp drifted to 41°F at close. Task added: fix the door gasket.", "/app/tasks");
}

{
  const ws = s.workspace(R);
  const log = (t: number, kind: string, summary: string, link: string | null = "/app") => asOf(t, () => s.platform.logActivity(R, jordan.name, kind, summary, link));
  const note = (t: number, kind: string, title: string, body: string | null, link: string | null) => asOf(t, () => s.platform.notify(R, kind, title, body, link));
  const id = (name: string) => ws.listCustomers({ q: name })[0]?.id ?? null;

  asOf(at(-7, "09:00"), () => {
    s.contacts.create(R, { kind: "staff", name: "Ava Martinez", role: "Buyer's agent", phone: "(555) 010-4421", email: "ava@harborpoint.example", notes: "Covers Saturday showings." });
    s.contacts.create(R, { kind: "staff", name: "Chris Dunn", role: "Transaction coordinator", phone: "(555) 010-4430", email: "chris@harborpoint.example", notes: null });
    s.contacts.create(R, { kind: "supplier", name: "Dave Kim", role: "Home inspector, ShoreLine Inspections", phone: "(555) 010-5560", email: "dave@shorelineinspect.example", notes: "Books 3–5 days out." });
    s.contacts.create(R, { kind: "supplier", name: "Bright Frame Photo", role: "Listing photographer", phone: "(555) 010-5577", email: "book@brightframe.example", notes: "Drone shots extra $150." });
    s.contacts.create(R, { kind: "supplier", name: "Signs Now Bayview", role: "Yard and open-house signs", phone: "(555) 010-5590", email: "orders@signsnow.example", notes: null });
    s.contacts.create(R, { kind: "other", name: "Beth Lane", role: "Mortgage lender, Coastal Mortgage", phone: "(555) 010-6602", email: "beth@coastalmortgage.example", notes: "Fast pre-approvals for first-time buyers." });
    s.contacts.create(R, { kind: "other", name: "Seaside Title Co.", role: "Title company", phone: "(555) 010-6650", email: "closings@seasidetitle.example", notes: null });
  });
  log(at(-7, "09:01"), "contact", "Added 7 team members and partners", "/app/settings#contacts");

  // New leads this week.
  for (const [d, name, phone, email, stage, type, notes] of [
    [-6, "Grace Liu", "(555) 013-7781", "grace.liu@example.com", "showing", "buyer", "Wants a 3-bed with a yard under $500k; works from home."],
    [-5, "Diane Foster", "(555) 016-2290", "diane.foster@example.com", "contacted", "seller", "Downsizing from 18 Pelican Drive. Wants to list after the holidays."],
    [-2, "Nate & Ella Brooks", "(555) 012-4418", "brooks.family@example.com", "new", "buyer", "Expecting a baby in spring; need 3 bed near a good school."],
  ] as const) {
    asOf(at(d, "11:40"), () => ws.createCustomer({ name, phone, email, stage, leadType: type, notes, source: "chat" }));
    note(at(d, "11:40"), "lead", `New lead: ${name}`, notes, "/app/leads");
  }

  const appts: [number, string, string, string, string, "booked" | "completed" | "no_show"][] = [
    [-5, "13:00", "Listing appointment (home valuation)", "Diane Foster", "(555) 016-2290", "completed"],
    [-4, "16:00", "Property showing", "Grace Liu", "(555) 013-7781", "completed"],
    [-2, "11:30", "Buyer consultation", "Nate & Ella Brooks", "(555) 012-4418", "completed"],
    [-1, "09:30", "Property showing", "Tom Becker", "(555) 018-9001", "no_show"],
    [2, "13:00", "Property showing", "Grace Liu", "(555) 013-7781", "booked"],
    [5, "10:00", "Listing appointment (home valuation)", "Diane Foster", "(555) 016-2290", "booked"],
  ];
  for (const [d, hhmm, service, name, contact, status] of appts) {
    let startsAt = at(d, hhmm);
    if (new Date(startsAt).getUTCDay() === 0) startsAt += 86_400_000;
    const a = asOf(Math.min(startsAt - 2 * 86_400_000, realNow), () => ws.createAppointment({ customerName: name, contact, customerId: id(name), service, startsAt, durationMin: 60, source: "manual" }));
    if (status !== "booked") asOf(startsAt + 3600_000, () => ws.updateAppointment(a.id, { status }));
  }

  for (const [t, channel, name, contact, msgs, summary] of [
    [at(-5, "19:10"), "chat", "Visitor", null, [["customer", "Do you handle rentals?"], ["assistant", "We don't manage rentals — Harbor Point works with buyers and sellers in Bayview and nearby shore towns. Anything I can help with on buying or selling?"], ["customer", "No that's it, thanks."]], "Asked about rentals; we don't manage them."],
    [at(-3, "10:05"), "phone", "Grace Liu", "(555) 013-7781", [["assistant", "Thank you for calling Harbor Point Realty. How can I help you today?"], ["customer", "Hi, I'd like a second look at 41 Seagull Lane this week."], ["assistant", "I can book that. Jordan has openings on " + addDays(today, 2) + " at 1 PM or 3 PM. Which works?"], ["customer", "1 PM please."]], "Booked a second showing of 41 Seagull Lane."],
    [at(-1, "12:15"), "phone", "Kevin & Laura Bishop", "(555) 016-4471", [["assistant", "Thank you for calling Harbor Point Realty. How can I help you today?"], ["customer", "Just confirming our home valuation appointment tomorrow."], ["assistant", "You're all set for tomorrow at 3 PM at 301 Dune Road. Jordan will bring a market analysis."], ["staff", "Called back to confirm and asked them to have the survey ready. — Jordan"]], "Confirmed tomorrow's listing appointment."],
  ] as const) {
    asOf(t, () => {
      const conv = ws.startConversation(channel, { customerName: name, contact });
      for (const [role, text] of msgs) ws.addMessage(conv, role, text);
      ws.updateConversation(conv, { status: "resolved", summary, customerId: name === "Visitor" ? null : id(name) });
    });
  }

  for (const [c, title, due, priority, doneAt, who] of [
    [at(-7, "10:00"), "Book photographer for 41 Seagull Lane", at(-5, "17:00"), "normal", at(-6, "09:40"), null],
    [at(-6, "15:00"), "Send Marcus Chen a list of condos with parking", at(-4, "12:00"), "normal", at(-3, "14:20"), "Marcus Chen"],
    [at(-5, "14:10"), "Pull comps for Diane Foster's valuation", at(-4, "17:00"), "high", at(-4, "16:30"), "Diane Foster"],
    [at(-2, "12:45"), "Send the Brookses school district info", at(1, "17:00"), "normal", null, "Nate & Ella Brooks"],
    [at(-1, "10:30"), "Check in with Tom Becker after the no-show", at(2, "12:00"), "low", null, "Tom Becker"],
  ] as const) {
    const t = asOf(c, () => ws.createTask({ title, dueAt: due, priority, customerId: who ? id(who) : null, source: "manual" }));
    if (doneAt) { asOf(doneAt, () => ws.updateTask(t.id, { status: "done" })); log(doneAt, "task", `Finished: ${title}`, "/app/tasks?done=1"); }
  }

  for (const [d, amt, vendor, desc, cat] of [
    [-6, 35_000, "Bright Frame Photo", "Listing photos + drone, 41 Seagull Lane", "Marketing & Advertising"],
    [-5, 49_900, "Zillow", "Premier Agent, monthly", "Marketing & Advertising"],
    [-3, 12_500, "Bayview MLS", "Quarterly MLS dues", "Software & Subscriptions"],
    [-2, 6_240, "Shell", "Gas, showings", "Vehicle & Fuel"],
    [-1, 4_850, "Harbor Cafe", "Lunch with the Brookses", "Meals & Travel"],
    [-1, 18_900, "Signs Now Bayview", "Open-house signs (4)", "Marketing & Advertising"],
  ] as const) asOf(at(d, "12:00"), () => ws.createExpense({ spentAt: at(d, "12:00"), amountCents: amt, vendor, description: desc, category: cat }));

  const priya = id("Priya Raman");
  asOf(at(-6, "10:00"), () => {
    const inv = ws.createInvoice({ kind: "invoice", customerName: "Priya Raman", customerContact: "(555) 017-3345", customerId: priya, items: [{ description: "Seller-paid staging consultation, 7 Marina Way", quantity: 1, unitCents: 45_000 }], taxRatePct: 0, dueInDays: 10, status: "sent" });
    asOf(at(-2, "15:00"), () => ws.setInvoiceStatus(inv.id, "paid"));
  });
  asOf(at(-3, "14:00"), () => ws.createInvoice({ kind: "quote", customerName: "Diane Foster", customerContact: "diane.foster@example.com", customerId: id("Diane Foster"), items: [{ description: "Professional photos + drone", quantity: 1, unitCents: 50_000 }, { description: "Staging consultation", quantity: 1, unitCents: 45_000 }], taxRatePct: 0, notes: "Optional listing prep package.", status: "sent" }));

  const out = (t: number, e: Parameters<typeof s.outbound.add>[1]) =>
    asOf(t, () => {
      const entry = s.outbound.add(R, { actor: jordan.name, ...e });
      const who = e.toName ?? e.to;
      log(t, e.channel, e.channel === "email" ? `Emailed ${who}: ${e.subject}` : `Called ${who} (${entry.status}): "${e.body.slice(0, 100)}"`, "/app/settings#calls");
    });
  out(at(-6, "09:35"), { channel: "email", to: "book@brightframe.example", toName: "Bright Frame Photo", subject: "Photos for 41 Seagull Lane", body: "Hi,\n\nCan you shoot 41 Seagull Lane, Bayview this week, with drone? Any morning works.\n\nBest,\nJordan Ellis\nHarbor Point Realty", status: "sent", providerId: "<demo-r6@harborpoint.example>" });
  out(at(-4, "11:20"), { channel: "call", to: "+15550105560", toName: "Dave Kim", body: "Hi Dave, this is Amicable calling for Jordan Ellis at Harbor Point Realty. Can you inspect 12 Bay Crest Court early next week? Please call Jordan back at 555-010-4400.", status: "completed", providerId: "CAdemo0000000000000000000000000011", detail: "54 s" });
  out(at(-3, "15:00"), { channel: "email", to: "closings@seasidetitle.example", toName: "Seaside Title Co.", subject: "Title order: 12 Bay Crest Ct", body: "Hello,\n\nPlease open a title order for 12 Bay Crest Ct, Bayview. Buyer: Henry Walsh. Contract attached once signed.\n\nBest,\nJordan Ellis", status: "sent", providerId: "<demo-r3@harborpoint.example>" });
  out(at(-2, "10:00"), { channel: "call", to: "+15550191102", toName: "Olivia Grant", body: "Hi Olivia, it's Amicable for Jordan at Harbor Point Realty, confirming your second look at 41 Seagull Lane with your contractor.", status: "no-answer", providerId: "CAdemo0000000000000000000000000012" });
  out(at(-1, "16:45"), { channel: "email", to: "brooks.family@example.com", toName: "Nate & Ella Brooks", subject: "Great meeting you today", body: "Hi Nate and Ella,\n\nGreat meeting you! I'll send homes near Bayview Elementary as they come up. Beth Lane at Coastal Mortgage can help with pre-approval: beth@coastalmortgage.example.\n\nBest,\nJordan Ellis", status: "sent", providerId: "<demo-r1@harborpoint.example>" });
  out(at(0, "08:45"), { channel: "call", to: "+15550132290", toName: "Samantha Ortiz", body: "Hi Samantha, it's Amicable for Jordan at Harbor Point Realty. Just confirming your buyer consultation this week. Call us at 555-010-4400 if anything changes.", status: "completed", providerId: "CAdemo0000000000000000000000000013", detail: "41 s" });

  asOf(at(-5, "16:00"), () => s.docs.createGenerated(R, { title: "Exclusive Listing Agreement — 18 Pelican Drive (draft)", category: "Contracts", docType: "agreement", aiDraft: true, createdBy: jordan.name, content: "# Exclusive Right-to-Sell Listing Agreement (draft)\n\n**AI draft, not legal advice. Use the state-approved form and have it reviewed before signing.**\n\n**Seller:** Diane Foster\n**Property:** 18 Pelican Drive, Bayview, NJ\n**Broker:** Harbor Point Realty LLC\n**List price:** to be set after the comparative market analysis\n**Term:** 6 months from signing\n**Commission:** to be agreed in writing\n**Marketing:** MLS, professional photos, open houses, online listings." }));
  asOf(at(-4, "09:00"), () => s.docs.createGenerated(R, { title: "Showing Safety Policy", category: "HR & Staff", docType: "policy", aiDraft: true, createdBy: jordan.name, content: "# Showing Safety Policy\n\n- Meet new clients at the office first and copy their ID.\n- Share your showing schedule in the team calendar.\n- Text the office when you arrive and leave each property.\n- Never show a vacant home alone after dark." }));
  asOf(at(-1, "18:00"), () => s.docs.createGenerated(R, { title: "Welcome letter for new buyers", category: "Letters & Proposals", docType: "letter", aiDraft: true, createdBy: jordan.name, content: "Dear Nate and Ella,\n\nWelcome to Harbor Point Realty! Here's what to expect: a pre-approval, a short list of homes each week, and showings at times that work for you.\n\nBest,\nJordan Ellis" }));
  await asOf(at(-3, "13:00"), async () => {
    const disc = `SELLER'S PROPERTY CONDITION DISCLOSURE (summary)\n\nProperty: 41 Seagull Lane, Bayview, NJ\nRoof: replaced 2019\nFlood zone: AE (flood insurance required by lender)\nWater in basement: minor seepage in 2021, sump pump installed\nAnnual property taxes: $9,840\nHOA: none`;
    await s.docs.upload(R, { filename: "Seller Disclosure - 41 Seagull Lane.txt", buffer: Buffer.from(disc) }, { category: "Customers" });
  });

  for (const [d, text, kind, source] of [
    [-7, "Doesn't show homes on Sundays.", "fact", "told"],
    [-6, "Prefers a text before a call for first contact with new leads.", "preference", "told"],
    [-4, "Signs emails “Best, Jordan Ellis”.", "style", "learned"],
    [-3, "Henry Walsh is pre-approved with Coastal Mortgage up to $650k.", "fact", "learned"],
    [-1, "Sends new buyers to Beth Lane at Coastal Mortgage for pre-approval.", "preference", "learned"],
  ] as const) asOf(at(d, "20:00"), () => s.memory.add(R, jordan.id, text, kind, source));

  note(at(-2, "10:02"), "call", "Olivia Grant didn't answer", "Amicable called to confirm her second showing.", "/app/settings#calls");
  note(at(-2, "15:00"), "invoice", "Priya Raman paid her invoice", "Staging consultation, $450.", "/app/invoices");
}

const orderCounts = db.prepare("SELECT status, COUNT(*) AS n FROM orders WHERE business_id = ? GROUP BY status").all(P) as { status: string; n: number }[];
console.log(`[seed] Seeded ${DB_FILE}`);
console.log(`[seed]   Amicable (/b/${pizza.slug}): ${orderCounts.map((c) => `${c.n} ${c.status}`).join(", ")}`);
console.log(`[seed]   Harbor Point Realty (/b/${realty.slug}): ${(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE business_id = ?").get(R) as { n: number }).n} contacts, ${(db.prepare("SELECT COUNT(*) AS n FROM listings WHERE business_id = ?").get(R) as { n: number }).n} listings`);
console.log(`[seed] Demo sign-ins (password "${DEMO_PASSWORD}"): owner@amicable.example, owner@harborpoint.example`);
db.close();
