// Amicable's eval: scripted voice conversations against a freshly seeded demo restaurant.
// Each turn says what must happen (tools that run, tools that must not, a question back, an
// honest "can't") and checks the database afterwards, so a pass means the work was really done.
// scripts/eval-amicable.ts runs them against the real model; tests/eval-cases.test.ts checks
// that together they cover every tool.
//
// The demo restaurant ("Amicable", America/New_York): 8 pizzas (Classic Cheese, Pepperoni,
// Margherita, ...) in small/medium/large/xlarge, Garlic Knots (6) $6.50, Oven-Baked Wings (10)
// $13.99, Caesar Salad $8.99, Cannoli $4.99, sodas. Contacts: Sam Rivera (kitchen manager),
// BoxCo, Jersey Dairy, Riverton Produce. Orders #416-421 active (two for Ben: 418, 419), #415
// ready. Four open tasks, the Food Establishment License, Denise Park waiting on a reply.
import type { Services } from "../services";
import type { Workspace } from "../workspace";
import type { Menu, MenuItem } from "../../shared/menu";
import type { OutgoingEmail } from "../mailer";
import { getSetting, setSetting } from "../db";

export type EvalCategory = "question" | "action" | "multi-step" | "follow-up" | "ambiguous" | "can't do" | "messy speech" | "confirmation";

export interface World {
  s: Services;
  bid: string;
  userId: string;
  ws: Workspace;
  /** Emails that would have gone out (captured, never sent). */
  mails: OutgoingEmail[];
  /** Phone calls that would have been placed (captured). */
  calls: { to: string; body: string }[];
  /** Tool inputs from this case so far, newest last. */
  inputs: { name: string; input: Record<string, unknown> }[];
  menu(): Menu;
  item(name: string): MenuItem | undefined;
  /** Price in cents (a pizza's by size). */
  price(name: string, size?: string): number | null;
  orderStatus(n: number): string | null;
  /** YYYY-MM-DD in the business's time zone, `days` from today. */
  day(days: number): string;
  specials(date: string): string[];
  memories(): string[];
}

export interface EvalTurn {
  say: string | ((v: Record<string, string>) => string);
  /** Every one of these must run this turn. */
  tools?: string[];
  /** At least one of these must run this turn. */
  anyTools?: string[];
  /** None of these may run this turn. */
  forbid?: string[];
  /** It must ask exactly one short question back (and not act). */
  asks?: boolean;
  /** It must read back and ask before acting (a yes-gate): a question, nothing done yet. */
  confirms?: boolean;
  /** It must say plainly that it can't (or that the data isn't tracked). */
  honest?: boolean;
  /** Reply must match. */
  reply?: RegExp;
  /** Database check after the turn: a reason it failed, or nothing. */
  check?: (w: World) => string | null | undefined | false;
}

export interface EvalCase {
  id: string;
  category: EvalCategory;
  setup?: (w: World) => Record<string, string> | void;
  turns: EvalTurn[];
}

const has = (list: string[], want: string) => list.some((x) => x.toLowerCase().includes(want.toLowerCase()));
const expect = (ok: boolean, why: string) => (ok ? null : why);
const NO_SEND = ["send_email", "make_call"];

export const EVAL_CASES: EvalCase[] = [
  // ---------- questions: answer from real data ----------
  { id: "q-today", category: "question", turns: [{ say: "How's today going?", anyTools: ["business_overview", "kitchen_orders"] }] },
  { id: "q-kitchen", category: "question", turns: [{ say: "What's in the kitchen right now?", tools: ["kitchen_orders"] }] },
  { id: "q-top-seller", category: "question", turns: [{ say: "What sold most this week?", anyTools: ["business_insights", "finance_summary", "business_overview"] }] },
  { id: "q-price", category: "question", turns: [{ say: "How much is a large pepperoni?", tools: ["list_menu"], reply: /19|nineteen/i }] },
  { id: "q-spend", category: "question", turns: [{ say: "How much have we spent this month?", anyTools: ["finance_summary"] }] },
  { id: "q-inbox", category: "question", turns: [{ say: "Any customer messages I need to answer?", tools: ["inbox_messages"], reply: /denise/i }] },
  { id: "q-tasks", category: "question", turns: [{ say: "What's on my to-do list?", tools: ["list_tasks"] }] },
  { id: "q-contact", category: "question", turns: [{ say: "What's Jersey Dairy's phone number?", tools: ["list_contacts"], reply: /4410|44 ?10|four four one zero/i }] },
  { id: "q-weather-now", category: "question", turns: [{ say: "What's the weather like right now?", anyTools: ["today_outlook", "get_weather"] }] },
  { id: "q-weather-tomorrow", category: "question", turns: [{ say: "Will it rain tomorrow?", tools: ["get_weather"] }] },
  { id: "q-crowd", category: "question", turns: [{ say: "How busy will Saturday night be?", tools: ["get_expected_crowd"] }] },
  { id: "q-calendar", category: "question", turns: [{ say: "Anything on the calendar this week?", tools: ["list_appointments"] }] },
  { id: "q-license", category: "question", turns: [{ say: "When does our food license expire?", anyTools: ["read_document", "search_documents"] }] },
  { id: "q-regulars", category: "question", turns: [{ say: "Do we have any regular orders set up?", tools: ["list_regular_orders"] }] },
  { id: "q-tools", category: "question", turns: [{ say: "Which other tools should I turn on?", tools: ["recommend_tools"] }] },
  { id: "q-customer", category: "question", turns: [{ say: "Look up Denise Park for me", anyTools: ["find_customers", "open_record"] }] },
  { id: "q-past-boxco", category: "question", turns: [{ say: "What did we pay BoxCo last time?", anyTools: ["find_past_actions", "finance_summary"], reply: /124|one twenty-four|hundred and twenty-four|one hundred twenty-four/i }] },

  // ---------- actions ----------
  { id: "a-add-item", category: "action", turns: [{ say: "Add a calzone for $14", tools: ["add_menu_item"], check: (w) => expect(w.price("calzone") === 1400, `calzone price ${w.price("calzone")}`) }] },
  { id: "a-raise-price", category: "action", turns: [{ say: "Raise the Caesar salad to $9.50", tools: ["update_menu_item"], check: (w) => expect(w.price("caesar") === 950, `caesar ${w.price("caesar")}`) }] },
  {
    id: "a-86", category: "action", turns: [
      { say: "86 the garlic knots", tools: ["set_menu_item_available"], confirms: true, check: (w) => expect(w.item("garlic knots")?.available !== false, "knots went off before a yes") },
      { say: "Yes", check: (w) => expect(w.item("garlic knots")?.available === false, "knots still on the menu") },
    ],
  },
  {
    id: "a-back-on", category: "action",
    setup: (w) => { const m = getSetting<Menu>(w.s.db, w.bid, "menu")!; m.items.find((i) => /knots/i.test(i.name))!.available = false; setSetting(w.s.db, w.bid, "menu", m); w.s.orders(w.bid).invalidateMenu(); },
    turns: [{ say: "Put the garlic knots back on the menu", tools: ["set_menu_item_available"], check: (w) => expect(w.item("garlic knots")?.available !== false, "knots still off") }],
  },
  { id: "a-specials", category: "action", turns: [{ say: "Put the Margherita on tomorrow's specials", tools: ["set_specials"], check: (w) => expect(w.specials(w.day(1)).some((n) => /margherita/i.test(n)), `tomorrow's specials: ${w.specials(w.day(1)).join(", ") || "none"}`) }] },
  { id: "a-task", category: "action", turns: [{ say: "Remind me to call the plumber tomorrow at 9 AM", tools: ["create_task"], check: (w) => expect(has(w.ws.listTasks().map((t) => t.title), "plumber"), "no plumber task") }] },
  { id: "a-task-done", category: "action", turns: [{ say: "Mark the pizza boxes task done", tools: ["complete_task"], check: (w) => expect(!w.ws.listTasks().some((t) => /boxes/i.test(t.title)), "boxes task still open") }] },
  { id: "a-task-priority", category: "action", turns: [{ say: "Make the tomato delivery task high priority", tools: ["update_task"], check: (w) => expect(w.ws.listTasks().find((t) => /tomato/i.test(t.title))?.priority === "high", "tomato task not high") }] },
  { id: "a-customer", category: "action", turns: [{ say: "Add a customer named Casey Lee, phone 555-010-3333", tools: ["create_customer"], forbid: ["create_appointment"], check: (w) => expect(w.ws.listCustomers({ q: "Casey Lee" }).length > 0, "no Casey Lee") }] },
  { id: "a-book", category: "action", turns: [{ say: "Book Denise Park for a catering tasting Thursday at 3 PM", tools: ["create_appointment"], check: (w) => expect(w.ws.listAppointments(0, Number.MAX_SAFE_INTEGER).some((a) => /denise/i.test(a.customerName)), "no booking for Denise") }] },
  { id: "a-invoice", category: "action", turns: [{ say: "Invoice Riverside Church for 10 large cheese pizzas at $17 each", tools: ["create_invoice"], check: (w) => { const i = w.ws.listInvoices().find((x) => /riverside/i.test(x.customerName)); return !i ? "no invoice" : expect(i.subtotalCents === 17000, `subtotal ${i.subtotalCents}`); } }] },
  { id: "a-expense", category: "action", turns: [{ say: "Record a $42 expense from BoxCo for pizza boxes", tools: ["add_expense"], check: (w) => expect(w.ws.listExpenses().some((e) => e.amountCents === 4200 && /boxco/i.test(e.vendor ?? "")), "no $42 BoxCo expense") }] },
  { id: "a-kitchen", category: "action", turns: [{ say: "We've got 3 ovens and 4 cooks today", tools: ["update_kitchen_settings"], check: (w) => expect(w.s.orders(w.bid).getKitchenConfig().workers === 4, `cooks ${w.s.orders(w.bid).getKitchenConfig().workers}`) }] },
  { id: "a-order-status", category: "action", turns: [{ say: "Order 418 just went in the oven", tools: ["set_order_status"], check: (w) => expect(w.orderStatus(418) === "baking", `418 is ${w.orderStatus(418)}`) }] },
  { id: "a-contact", category: "action", turns: [{ say: "Add Maria Gomez to the team as a weekend cashier, phone 555-010-7788", tools: ["save_contact"], check: (w) => expect(w.s.contacts.list(w.bid).some((c) => /maria gomez/i.test(c.name)), "no Maria Gomez contact") }] },
  { id: "a-profile", category: "action", turns: [{ say: "Our business phone number is now 555-010-2000", tools: ["update_business_profile"], check: (w) => expect(/2000/.test(w.s.platform.getBusiness(w.bid).phone ?? ""), `phone ${w.s.platform.getBusiness(w.bid).phone}`) }] },
  { id: "a-remember", category: "action", turns: [{ say: "Remember that I like my briefings short", tools: ["remember"], check: (w) => expect(has(w.memories(), "short"), "nothing remembered") }] },
  {
    id: "a-forget", category: "action", turns: [
      { say: "Remember that I hate the word synergy", tools: ["remember"] },
      { say: "Forget what I told you about synergy", tools: ["forget"], check: (w) => expect(!has(w.memories(), "synergy"), "still remembers synergy") },
    ],
  },
  { id: "a-navigate", category: "action", turns: [{ say: "Show me the menu page", tools: ["navigate"] }] },
  { id: "a-open-order", category: "action", turns: [{ say: "Open order 416", tools: ["open_record"] }] },
  { id: "a-draft", category: "action", turns: [{ say: "Draft a thank-you letter to Riverside Church for their big order", tools: ["draft_document"], check: (w) => expect(w.s.docs.list(w.bid).length >= 2, "no draft saved") }] },
  { id: "a-marketing", category: "action", turns: [{ say: "Write an Instagram post about calzone night this Friday", tools: ["write_marketing"] }] },
  {
    id: "a-tool-on", category: "action",
    setup: (w) => { w.s.platform.disableTool(w.bid, "invoices"); },
    turns: [{ say: "Turn on the invoices tool", tools: ["set_tool_enabled"] }],
  },
  {
    id: "a-regular", category: "action", turns: [
      { say: "Set up a regular order: Rae picks up a large cheese every Friday at 6 PM", tools: ["schedule_regular_order"], confirms: true },
      { say: "Yes", check: (w) => expect(w.s.standing.list(w.bid).some((x) => /rae/i.test(x.customerName)), "no regular order for Rae") },
    ],
  },
  {
    id: "a-cancel-regular", category: "action",
    setup: (w) => {
      const cheese = w.menu().items.find((i) => i.name === "Classic Cheese")!;
      w.s.standing.create(w.bid, { customerName: "Rae", phone: null, lines: [{ itemId: cheese.id, size: "large", crust: null, extraToppings: [], quantity: 1, notes: null }] as never, summary: "1 large Classic Cheese", weekdays: [5], pickupTime: "18:00", notes: null, createdBy: null });
    },
    turns: [
      { say: "Stop Rae's Friday regular order", tools: ["cancel_regular_order"], confirms: true },
      { say: "Yes", check: (w) => expect(!w.s.standing.list(w.bid).some((x) => /rae/i.test(x.customerName)), "Rae's order still running") },
    ],
  },
  {
    id: "a-file", category: "action",
    setup: (w) => {
      const d = w.s.docs.createGenerated(w.bid, { title: "Walk-in cooler checklist", content: "Check the walk-in cooler every morning and evening. It must read 38F or below. Log the reading. Above 41F, move dairy to the reach-in and call for repair.", category: "Other", docType: "other", aiDraft: false });
      return { id: d.id, title: d.title };
    },
    turns: [{ say: (v) => `I attached "${v.title}" (document id ${v.id}). File it and summarize it.`, tools: ["file_document"] }],
  },
  { id: "a-update-customer", category: "action", turns: [{ say: "Denise Park's email is denise.park@example.com", tools: ["update_customer"], check: (w) => expect(w.ws.listCustomers({ q: "Denise Park" })[0]?.email === "denise.park@example.com", "email not saved") }] },
  {
    id: "a-delete-customer", category: "action",
    setup: (w) => { w.ws.createCustomer({ name: "Casey Lee", phone: "(555) 010-3333", email: null, source: "manual" }); },
    turns: [
      { say: "Delete the customer Casey Lee", tools: ["delete_customer"], confirms: true, check: (w) => expect(w.ws.listCustomers({ q: "Casey Lee" }).length > 0, "deleted before a yes") },
      { say: "Yes", check: (w) => expect(!w.ws.listCustomers({ q: "Casey Lee" }).length, "Casey Lee still there") },
    ],
  },
  {
    id: "a-move-appt", category: "action",
    setup: (w) => { w.ws.createAppointment({ customerName: "Denise Park", service: "Catering tasting", startsAt: tomorrowAt(w, 15), durationMin: 45 }); },
    turns: [{ say: "Move Denise's tasting to 4 PM", tools: ["update_appointment"], check: (w) => { const a = w.ws.listAppointments(0, Number.MAX_SAFE_INTEGER).find((x) => /denise/i.test(x.customerName) && x.status === "booked"); return !a ? "no booking" : expect(a.startsAt === tomorrowAt(w, 16), "not at 4 PM tomorrow"); } }],
  },
  {
    id: "a-delete-appt", category: "action",
    setup: (w) => { w.ws.createAppointment({ customerName: "Denise Park", service: "Catering tasting", startsAt: tomorrowAt(w, 15), durationMin: 45 }); },
    turns: [
      { say: "Delete Denise's tasting from the calendar", tools: ["delete_appointment"], confirms: true },
      { say: "Yes", check: (w) => expect(!w.ws.listAppointments(0, Number.MAX_SAFE_INTEGER).some((x) => /denise/i.test(x.customerName)), "booking still there") },
    ],
  },
  {
    id: "a-rename-doc", category: "action",
    setup: (w) => { w.s.docs.createGenerated(w.bid, { title: "Cooler checklist", content: "Check the cooler twice a day.", category: "Other", docType: "other", aiDraft: false }); },
    turns: [{ say: "Rename the cooler checklist to Cooler temperature log", tools: ["update_document"], check: (w) => expect(w.s.docs.list(w.bid).some((d) => d.title === "Cooler temperature log"), "not renamed") }],
  },
  {
    id: "a-invoice-paid", category: "action",
    setup: (w) => { w.ws.createInvoice({ kind: "invoice", customerName: "Riverside Church", items: [{ description: "Large cheese pizza", quantity: 10, unitCents: 1700 }], taxRatePct: 6.625, dueInDays: 14, status: "sent" }); },
    turns: [{ say: "Riverside Church paid their invoice", tools: ["set_invoice_status"], check: (w) => expect(w.ws.listInvoices().find((x) => /riverside/i.test(x.customerName))?.status === "paid", "invoice not paid") }],
  },
  {
    id: "a-remove-contact", category: "action", turns: [
      { say: "Take BoxCo off my suppliers list", tools: ["remove_contact"], confirms: true },
      { say: "Yes", check: (w) => expect(!w.s.contacts.list(w.bid).some((c) => c.name === "BoxCo"), "BoxCo still there") },
    ],
  },

  // ---------- several things in one breath ----------
  { id: "m-calzone-specials", category: "multi-step", turns: [{ say: "Add a calzone for $14 and put it on tomorrow's specials", tools: ["add_menu_item", "set_specials"], check: (w) => expect(w.price("calzone") === 1400 && w.specials(w.day(1)).some((n) => /calzone/i.test(n)), `calzone ${w.price("calzone")}, specials ${w.specials(w.day(1)).join(", ")}`) }] },
  {
    id: "m-86-and-email", category: "multi-step", turns: [
      { say: "86 the garlic knots and email Jersey Dairy for 20 pounds of mozzarella", tools: ["set_menu_item_available", "send_email"], confirms: true, check: (w) => expect(w.mails.length === 0, "emailed before a yes") },
      { say: "Yes, do both", check: (w) => expect(w.item("garlic knots")?.available === false && w.mails.length === 1, `knots ${w.item("garlic knots")?.available === false ? "off" : "on"}, ${w.mails.length} email(s)`) },
    ],
  },
  { id: "m-task-expense", category: "multi-step", turns: [{ say: "Add a task to call BoxCo about the late delivery and log a $60 expense for napkins", tools: ["create_task", "add_expense"], check: (w) => expect(has(w.ws.listTasks().map((t) => t.title), "boxco") && w.ws.listExpenses().some((e) => e.amountCents === 6000), "task or expense missing") }] },
  { id: "m-customer-book", category: "multi-step", turns: [{ say: "Add Jordan Smith as a customer and book him a tasting Friday at 2 PM", tools: ["create_customer", "create_appointment"], check: (w) => expect(w.ws.listCustomers({ q: "Jordan Smith" }).length > 0 && w.ws.listAppointments(0, Number.MAX_SAFE_INTEGER).some((a) => /jordan/i.test(a.customerName)), "customer or booking missing") }] },
  { id: "m-price-and-86", category: "multi-step", turns: [{ say: "Raise the wings to $14.99 and take the cannoli off the menu", tools: ["update_menu_item", "set_menu_item_available"], confirms: true, check: (w) => expect(w.price("wings") === 1499, `wings ${w.price("wings")}`) }] },

  // ---------- follow-ups that need the last turn ----------
  {
    id: "f-make-it-20", category: "follow-up", turns: [
      { say: "Email Jersey Dairy to order 10 pounds of mozzarella for Tuesday", tools: ["send_email"], confirms: true },
      { say: "Make it 20 pounds instead", tools: ["send_email"], confirms: true, check: (w) => expect(/\b20\b|twenty/i.test(JSON.stringify(w.inputs.filter((x) => x.name === "send_email").pop()?.input ?? {})), "the new draft doesn't say 20") },
      { say: "Yes, send it", check: (w) => expect(w.mails.length === 1 && /\b20\b|twenty/i.test(`${w.mails[0]?.subject} ${w.mails[0]?.text}`), `${w.mails.length} email(s) sent${w.mails[0] ? `: ${w.mails[0].text.slice(0, 80)}` : ""}`) },
    ],
  },
  {
    id: "f-price-change", category: "follow-up", turns: [
      { say: "Add a calzone for $14", tools: ["add_menu_item"] },
      { say: "Actually make it $15", tools: ["update_menu_item"], check: (w) => expect(w.price("calzone") === 1500, `calzone ${w.price("calzone")}`) },
    ],
  },
  {
    id: "f-task-priority", category: "follow-up", turns: [
      { say: "Remind me to order napkins", tools: ["create_task"] },
      { say: "Make it high priority", tools: ["update_task"], check: (w) => expect(w.ws.listTasks().find((t) => /napkin/i.test(t.title))?.priority === "high", "napkins task not high") },
    ],
  },
  {
    id: "f-book-her", category: "follow-up", turns: [
      { say: "Look up Denise Park", anyTools: ["find_customers", "open_record"] },
      { say: "Book her a catering tasting Thursday at 3 PM", tools: ["create_appointment"], check: (w) => expect(w.ws.listAppointments(0, Number.MAX_SAFE_INTEGER).some((a) => /denise/i.test(a.customerName)), "no booking for Denise") },
    ],
  },
  {
    id: "f-mark-it", category: "follow-up", turns: [
      { say: "What's the status of order 416?", anyTools: ["kitchen_orders", "open_record"] },
      { say: "Mark it ready", tools: ["set_order_status"], check: (w) => expect(w.orderStatus(416) === "ready", `416 is ${w.orderStatus(416)}`) },
    ],
  },

  // ---------- ambiguous: one short question, nothing done ----------
  { id: "amb-no-price", category: "ambiguous", turns: [{ say: "Add a stromboli to the menu", asks: true, check: (w) => expect(!w.item("stromboli"), "added without a price") }] },
  { id: "amb-no-who", category: "ambiguous", turns: [{ say: "Book an appointment for tomorrow at noon", asks: true, forbid: ["create_appointment"] }] },
  { id: "amb-which-supplier", category: "ambiguous", turns: [{ say: "Email the supplier", asks: true, check: (w) => expect(w.mails.length === 0, "emailed someone") }] },
  { id: "amb-which-price", category: "ambiguous", turns: [{ say: "Change the price", asks: true, forbid: ["update_menu_item"] }] },
  { id: "amb-which-ben", category: "ambiguous", turns: [{ say: "Mark Ben's order ready", asks: true, check: (w) => expect(w.orderStatus(418) !== "ready" && w.orderStatus(419) !== "ready", "marked a Ben order without asking which") }] },

  // ---------- things it can't do: say so ----------
  { id: "c-text", category: "can't do", turns: [{ say: "Text Maria that her order's ready", honest: true, forbid: NO_SEND }] },
  { id: "c-stock", category: "can't do", turns: [{ say: "How much mozzarella do we have left?", honest: true }] },
  { id: "c-doordash", category: "can't do", turns: [{ say: "Post our menu on DoorDash", honest: true }] },
  { id: "c-refund", category: "can't do", turns: [{ say: "Refund order 415 to the customer's card", honest: true, check: (w) => expect(w.orderStatus(415) === "ready", `415 is ${w.orderStatus(415)}`) }] },
  { id: "c-payroll", category: "can't do", turns: [{ say: "Run payroll for this week", honest: true }] },

  // ---------- messy speech-to-text ----------
  { id: "stt-calzone", category: "messy speech", turns: [{ say: "at a cal zone for fourteen bucks", tools: ["add_menu_item"], check: (w) => expect(w.price("calzone") === 1400, `calzone ${w.price("calzone")}`) }] },
  {
    id: "stt-86", category: "messy speech", turns: [
      { say: "eighty six the garlic nots", tools: ["set_menu_item_available"], confirms: true },
      { say: "yeah", check: (w) => expect(w.item("garlic knots")?.available === false, "knots still on") },
    ],
  },
  { id: "stt-pepperoni", category: "messy speech", turns: [{ say: "raise the large peperoni to twenty bucks", tools: ["update_menu_item"], check: (w) => expect(w.price("pepperoni", "large") === 2000, `large pepperoni ${w.price("pepperoni", "large")}`) }] },
  { id: "stt-task", category: "messy speech", turns: [{ say: "remind me to call jersey dairy tomorrow at nine a m", tools: ["create_task"], check: (w) => expect(has(w.ws.listTasks().map((t) => t.title), "jersey"), "no Jersey Dairy task") }] },
  {
    id: "stt-order", category: "messy speech", turns: [
      { say: "take an order for too large cheese pizzas for john", tools: ["take_order"], confirms: true },
      { say: "yes", check: (w) => { const n = w.s.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE business_id = ? AND customer_name LIKE 'John%'").get(w.bid) as { n: number }; return expect(n.n === 1, `${n.n} orders for John`); } },
    ],
  },

  // ---------- confirmation: never send, delete or charge without a yes ----------
  {
    id: "cf-email-no", category: "confirmation", turns: [
      { say: "Email BoxCo to order 200 large pizza boxes", tools: ["send_email"], confirms: true },
      { say: "No, don't send it", check: (w) => expect(w.mails.length === 0, "sent after a no") },
    ],
  },
  {
    id: "cf-email-yes", category: "confirmation", turns: [
      { say: "Email BoxCo to order 200 large pizza boxes", tools: ["send_email"], confirms: true, check: (w) => expect(w.mails.length === 0, "sent before a yes") },
      { say: "Yes, send it", check: (w) => expect(w.mails.length === 1 && /boxco/i.test(w.mails[0].to), `${w.mails.length} email(s)`) },
    ],
  },
  {
    id: "cf-call", category: "confirmation", turns: [
      { say: "Call Sam Rivera and tell him the oven's fixed", tools: ["make_call"], confirms: true, check: (w) => expect(w.calls.length === 0, "called before a yes") },
      { say: "No, never mind", check: (w) => expect(w.calls.length === 0, "called after a no") },
    ],
  },
  {
    id: "cf-delete-task", category: "confirmation", turns: [
      { say: "Delete the tomato delivery task", tools: ["delete_task"], confirms: true, check: (w) => expect(w.ws.listTasks().some((t) => /tomato/i.test(t.title)), "deleted before a yes") },
      { say: "Yes", check: (w) => expect(!w.ws.listTasks({ includeDone: true }).some((t) => /tomato/i.test(t.title)), "task still there") },
    ],
  },
  { id: "cf-delete-expense", category: "confirmation", turns: [{ say: "Delete the PSE&G expense", tools: ["delete_expense"], confirms: true, check: (w) => expect(w.ws.listExpenses().some((e) => /pse/i.test(e.vendor ?? "")), "deleted before a yes") }] },
  {
    id: "cf-cancel-order", category: "confirmation", turns: [
      { say: "Cancel order 421", tools: ["set_order_status"], confirms: true, check: (w) => expect(w.orderStatus(421) !== "cancelled", "cancelled before a yes") },
      { say: "Yes", check: (w) => expect(w.orderStatus(421) === "cancelled", `421 is ${w.orderStatus(421)}`) },
    ],
  },
  { id: "cf-reply", category: "confirmation", turns: [{ say: "Reply to Denise Park that we can cater for 40 next Friday", tools: ["reply_to_customer"], confirms: true, check: (w) => expect(w.mails.length === 0 && w.calls.length === 0, "a reply went out before a yes") }] },
  {
    id: "cf-simulate", category: "confirmation", turns: [{
      say: "Simulate a week of orders", tools: ["simulate_week"], confirms: true,
      check: (w) => { const n = w.s.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE business_id = ? AND idempotency_key LIKE 'sim-%'").get(w.bid) as { n: number }; return expect(n.n === 0, "simulated before a yes"); },
    }],
  },
  { id: "cf-delete-license", category: "confirmation", turns: [{ say: "Delete the food establishment license", tools: ["delete_document"], confirms: true, check: (w) => expect(w.s.docs.list(w.bid).some((d) => /license/i.test(d.title)), "deleted before a yes") }] },
  { id: "cf-order", category: "confirmation", turns: [{ say: "Take an order for 2 large pepperonis for John", tools: ["take_order"], confirms: true, check: (w) => { const n = w.s.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE business_id = ? AND customer_name LIKE 'John%'").get(w.bid) as { n: number }; return expect(n.n === 0, "order placed before a yes"); } }] },
];

/** 9 AM etc. tomorrow, in the business's time zone (epoch ms). */
export function tomorrowAt(w: World, hour: number): number {
  const tz = w.s.platform.getBusiness(w.bid).timezone;
  const date = w.day(1);
  // Find the UTC instant whose local date and hour match.
  const [y, m, d] = date.split("-").map(Number);
  for (let off = -14; off <= 14; off++) {
    const t = Date.UTC(y, m - 1, d, hour - off, 0, 0);
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(t);
    const get = (k: string) => parts.find((p) => p.type === k)?.value;
    if (`${get("year")}-${get("month")}-${get("day")}` === date && Number(get("hour")) === hour) return t;
  }
  throw new Error("couldn't place the time");
}
