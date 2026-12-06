// Tool audit: runs every Amicable tool the way Amicable calls it (the same code and yes-gates)
// with a correct input, a missing input and a bad input, against a throwaway COPY of the
// database, so nothing real changes and no email or call goes out. The same audit runs in a
// test, from a script on this machine, and on the live site (owner-only endpoint).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { openDb } from "../db";
import { Services } from "../services";
import { Assistant } from "./assistant";
import { Mailer } from "../mailer";
import { Caller } from "../caller";
import { VoiceService } from "./tts";
import { PlatformError } from "../platform";
import { ServiceError } from "../restaurant/orders";
import { AIUnavailableError } from "./client";
import { TOOLS } from "../../shared/platform";
import { addDays, localDate } from "../../shared/time";

export type CaseKind = "correct" | "missing" | "bad";
export interface CaseResult { kind: CaseKind; pass: boolean; result: string }
export interface ToolRow { tool: string; present: boolean; pass: boolean; error: string | null; needsEnv: string | null; voice: boolean; cases: CaseResult[] }
export interface AuditReport { ranAt: string; business: string; tools: ToolRow[]; env: { name: string; set: boolean; for: string }[]; uiActions: { page: string; action: string; tool: string | null; present: boolean }[] }

/** Server settings and what each one turns on (names only, never values). */
const ENV: { name: string; for: string }[] = [
  { name: "GEMINI_API_KEY", for: "Amicable's brain (or GROQ_API_KEY)" },
  { name: "GROQ_API_KEY", for: "backup brain + backup voice" },
  { name: "ELEVENLABS_API_KEY", for: "Amicable's main voice" },
  { name: "SMTP_HOST", for: "sending email" }, { name: "SMTP_USER", for: "sending email" }, { name: "SMTP_PASS", for: "sending email" },
  { name: "TWILIO_ACCOUNT_SID", for: "phone calls" }, { name: "TWILIO_AUTH_TOKEN", for: "phone calls" }, { name: "TWILIO_FROM_NUMBER", for: "phone calls" },
  { name: "PUBLIC_URL", for: "calls in Amicable's voice + call status" },
  { name: "SUPABASE_URL", for: "saving accounts across servers" }, { name: "SUPABASE_SERVICE_ROLE_KEY", for: "saving accounts across servers" },
  { name: "GOOGLE_CLIENT_ID", for: "Google sign-in" }, { name: "GOOGLE_CLIENT_SECRET", for: "Google sign-in" },
  { name: "SESSION_SECRET", for: "conversations that continue across servers" },
];

const NEEDS_ENV: Record<string, string> = {
  send_email: "SMTP_HOST, SMTP_USER, SMTP_PASS",
  make_call: "TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER (+ an approved Twilio account)",
  draft_document: "GEMINI_API_KEY or GROQ_API_KEY",
  file_document: "GEMINI_API_KEY or GROQ_API_KEY",
  write_marketing: "GEMINI_API_KEY or GROQ_API_KEY",
};

/** Every action a person can take in the app, and the Amicable tool that does the same. */
export const UI_ACTIONS: { page: string; action: string; tool: string | null }[] = [
  { page: "Dashboard", action: "See today's snapshot", tool: "business_overview" },
  { page: "Dashboard", action: "Weather & expected crowd", tool: "get_expected_crowd" },
  { page: "Kitchen", action: "See live orders", tool: "kitchen_orders" },
  { page: "Kitchen", action: "Move an order (start, oven, ready, picked up)", tool: "set_order_status" },
  { page: "Kitchen", action: "Cancel an order", tool: "set_order_status" },
  { page: "Kitchen", action: "Take a phone order", tool: "take_order" },
  { page: "Kitchen", action: "Regular (repeating) pickup orders", tool: "schedule_regular_order" },
  { page: "Kitchen", action: "Change ovens / staff settings", tool: "update_kitchen_settings" },
  { page: "Menu", action: "Add a menu item with a price", tool: "add_menu_item" },
  { page: "Menu", action: "Edit an item's name, price or description", tool: "update_menu_item" },
  { page: "Menu", action: "86 an item / put it back", tool: "set_menu_item_available" },
  { page: "Menu", action: "Set a day's specials", tool: "set_specials" },
  { page: "Customers", action: "Find a customer", tool: "find_customers" },
  { page: "Customers", action: "Add a customer", tool: "create_customer" },
  { page: "Customers", action: "Edit a customer", tool: "update_customer" },
  { page: "Customers", action: "Delete a customer", tool: "delete_customer" },
  { page: "Appointments", action: "See the calendar", tool: "list_appointments" },
  { page: "Appointments", action: "Book an appointment / event", tool: "create_appointment" },
  { page: "Appointments", action: "Move or edit an appointment", tool: "update_appointment" },
  { page: "Appointments", action: "Delete an appointment", tool: "delete_appointment" },
  { page: "Inbox", action: "Read customer conversations", tool: "inbox_messages" },
  { page: "Inbox", action: "Reply to a customer", tool: "reply_to_customer" },
  { page: "Tasks", action: "See tasks", tool: "list_tasks" },
  { page: "Tasks", action: "Add a task", tool: "create_task" },
  { page: "Tasks", action: "Edit a task", tool: "update_task" },
  { page: "Tasks", action: "Mark a task done", tool: "complete_task" },
  { page: "Tasks", action: "Delete a task", tool: "delete_task" },
  { page: "Documents", action: "Upload a document (file + summary)", tool: "file_document" },
  { page: "Documents", action: "Search / read a document", tool: "search_documents" },
  { page: "Documents", action: "Rename, re-file, set expiry", tool: "update_document" },
  { page: "Documents", action: "Delete a document", tool: "delete_document" },
  { page: "Documents", action: "Write a new document", tool: "draft_document" },
  { page: "Finance", action: "Create an invoice / quote / receipt", tool: "create_invoice" },
  { page: "Finance", action: "Mark an invoice sent / paid / void", tool: "set_invoice_status" },
  { page: "Finance", action: "Record an expense", tool: "add_expense" },
  { page: "Finance", action: "Delete an expense", tool: "delete_expense" },
  { page: "Finance", action: "Money summary", tool: "finance_summary" },
  { page: "Insights", action: "Busy times, top items, revenue", tool: "business_insights" },
  { page: "Write", action: "Write a marketing post", tool: "write_marketing" },
  { page: "Settings", action: "Business details", tool: "update_business_profile" },
  { page: "Settings", action: "Team & suppliers", tool: "save_contact" },
  { page: "Settings", action: "Remove a contact", tool: "remove_contact" },
  { page: "AI Tools", action: "Turn a tool on / off", tool: "set_tool_enabled" },
  { page: "Email", action: "Send an email (incl. supplier reorders)", tool: "send_email" },
  { page: "Calls", action: "Place a call", tool: "make_call" },
  { page: "Weather / crowd", action: "Weather", tool: "get_weather" },
  { page: "Demo", action: "Fill a realistic week of orders and bookings", tool: "simulate_week" },
];

interface Ctx { onItem: string; today: string; tomorrow: string; order: number; customer: string; customerId: string; doc: string; docId: string; invoice: string; taskId: string; apptCustomer: string; expense: string }
interface Case { kind: CaseKind; input: (c: Ctx) => unknown; expect?: "ok" | "refused" | "any"; confirm?: boolean }
const c3 = (correct: (c: Ctx) => unknown, missing: unknown = {}, bad: unknown = { nonsense: 42 }, opts: { tolerant?: boolean; confirm?: boolean } = {}): Case[] => [
  { kind: "correct", input: correct, confirm: opts.confirm },
  { kind: "missing", input: () => missing, expect: opts.tolerant ? "any" : "refused" },
  { kind: "bad", input: () => bad, expect: opts.tolerant ? "any" : "refused" },
];
const none = () => ({});
const item = (name: string, size: string | null, quantity = 1) => ({ item: name, size, quantity });

/** The audit's cases, in a safe order (things are created before they're changed or deleted). */
const CASES: Record<string, Case[]> = {
  business_overview: c3(none, {}, { x: 1 }, { tolerant: true }),
  recommend_tools: c3(none, {}, { x: 1 }, { tolerant: true }),
  kitchen_orders: c3(none, {}, { x: 1 }, { tolerant: true }),
  list_menu: c3(none, {}, { x: 1 }, { tolerant: true }),
  list_regular_orders: c3(none, {}, { x: 1 }, { tolerant: true }),
  finance_summary: c3(none, {}, { x: 1 }, { tolerant: true }),
  inbox_messages: c3(none, {}, { x: 1 }, { tolerant: true }),
  business_insights: c3(none, {}, { x: 1 }, { tolerant: true }),
  get_weather: c3(none, {}, { x: 1 }, { tolerant: true }),
  get_expected_crowd: c3(none, {}, { x: 1 }, { tolerant: true }),
  navigate: c3(() => ({ page: "kitchen", filter: null }), {}, { page: "the moon", filter: null }),
  open_record: c3((c) => ({ kind: "customer", query: c.customer }), {}, { kind: "spaceship", query: "zzz" }),
  remember: c3(() => ({ note: "Prefers short answers.", kind: "preference" }), {}, { note: "my card is 4111 1111 1111 1111", kind: "fact" }),
  forget: c3(() => ({ about: "short answers" }), {}, { about: 12345 }, { tolerant: true }),
  list_contacts: c3(() => ({ kind: null, query: "dairy" }), {}, { kind: "alien", query: 7 }, { tolerant: true }),
  save_contact: c3(() => ({ name: "Dana Flour Co", kind: "supplier", role: "flour supplier", phone: "(555) 010-7788", email: "orders@danaflour.example", notes: null }), {}, { name: "", kind: "supplier", role: null, phone: null, email: "not-an-email", notes: null }),
  remove_contact: c3(() => ({ name: "Dana Flour Co" }), {}, { name: "Nobody Atall" }, { confirm: true }),
  update_business_profile: c3(() => ({ phone: null, email: null, address: null, city: null, website: "https://amicable.example", description: null }), {}, { phone: null, email: "nope", address: null, city: null, website: null, description: null }),
  find_past_actions: c3(() => ({ kind: "order", match: null, on_date: null, weekday: null }), {}, { kind: "spells", match: null, on_date: "yesterday", weekday: null }),
  take_order: c3((c) => ({ customer_name: "Audit John", phone: null, items: [item("pepperoni", "large", 2)], notes: null }), {}, { customer_name: "X", phone: null, items: [item("unicorn steak", null, 1)], notes: null }, { confirm: true }),
  set_order_status: c3((c) => ({ order_number: c.order, status: "ready" }), {}, { order_number: 999999, status: "ready" }),
  schedule_regular_order: c3(() => ({ customer_name: "Audit Rae", phone: null, items: [item("cheese", "large", 1)], days: ["Friday"], pickup_time: "6 PM", notes: null }), {}, { customer_name: "Rae", phone: null, items: [item("cheese", "large", 1)], days: ["Blursday"], pickup_time: "noonish", notes: null }, { confirm: true }),
  cancel_regular_order: c3(() => ({ customer_name: "Audit Rae" }), {}, { customer_name: "Nobody Atall" }, { confirm: true }),
  add_menu_item: c3(() => ({ name: "Audit Stromboli", kind: "side", price_dollars: 14, size_prices: null, description: "Ricotta, mozzarella, ham" }), {}, { name: "Free Lunch", kind: "side", price_dollars: -5, size_prices: null, description: null }),
  update_menu_item: c3(() => ({ item: "audit stromboli", new_name: null, price_dollars: 15, size_prices: null, description: null }), {}, { item: "unicorn steak", new_name: null, price_dollars: 3, size_prices: null, description: null }),
  set_menu_item_available: c3((c) => ({ item: c.onItem, available: false }), {}, { item: "unicorn steak", available: false }, { confirm: true }),
  set_specials: c3((c) => ({ date: c.tomorrow, items: ["audit stromboli"], note: null, replace: null }), {}, { date: "someday", items: ["unicorn steak"], note: null, replace: null }),
  update_kitchen_settings: c3(() => ({ ovens: 8, cooks: null }), {}, { ovens: -3, cooks: null }),
  list_tasks: c3(() => ({ include_done: false }), {}, { include_done: "maybe" }, { tolerant: true }),
  create_task: c3((c) => ({ title: "Audit: call the plumber", notes: null, due_date: c.tomorrow, due_time: null, priority: "normal" }), {}, { title: "x", notes: null, due_date: "next blue moon", due_time: null, priority: "normal" }),
  update_task: c3((c) => ({ task: c.taskId, new_title: "Audit: call the plumber at 9", notes: null, due_date: null, due_time: null, priority: "high" }), {}, { task: "no-such-task", new_title: "x", notes: null, due_date: null, due_time: null, priority: null }),
  complete_task: c3((c) => ({ task_id: c.taskId }), {}, { task_id: "no-such-task" }),
  delete_task: c3((c) => ({ task: c.taskId }), {}, { task: "no-such-task" }, { confirm: true }),
  find_customers: c3((c) => ({ query: c.customer }), {}, { query: 99 }, { tolerant: true }),
  create_customer: c3(() => ({ name: "Audit Casey", phone: "(555) 010-3939", email: "audit.casey@example.com", notes: null, lead_stage: null }), {}, { name: "", phone: null, email: null, notes: null, lead_stage: null }),
  update_customer: c3(() => ({ customer: "Audit Casey", new_name: null, phone: null, email: null, notes: "Likes extra crispy", lead_stage: null }), {}, { customer: "Nobody Atall", new_name: null, phone: null, email: null, notes: "x", lead_stage: null }),
  delete_customer: c3(() => ({ customer: "Audit Casey" }), {}, { customer: "Nobody Atall" }, { confirm: true }),
  list_appointments: c3((c) => ({ from_date: c.today, days: 7 }), {}, { from_date: "whenever", days: -4 }, { tolerant: true }),
  create_appointment: c3((c) => ({ customer_name: "Audit Morgan", contact: null, service: "Catering tasting", date: c.tomorrow, time: "15:00", duration_min: 45, notes: null }), {}, { customer_name: "Morgan", contact: null, service: "x", date: "tomorrowish", time: "3pm", duration_min: 45, notes: null }),
  update_appointment: c3((c) => ({ customer_name: c.apptCustomer, date: null, new_date: null, new_time: "16:00", service: "Catering tasting for 20", duration_min: 60, notes: null, cancel: false }), {}, { customer_name: "Nobody Atall", date: null, new_date: null, new_time: "16:00", service: null, duration_min: null, notes: null, cancel: false }),
  delete_appointment: c3((c) => ({ customer_name: c.apptCustomer, date: null }), {}, { customer_name: "Nobody Atall", date: null }, { confirm: true }),
  search_documents: c3((c) => ({ query: c.doc }), {}, { query: 5 }, { tolerant: true }),
  read_document: c3((c) => ({ document_id: c.docId }), {}, { document_id: "no-such-doc" }),
  file_document: c3((c) => ({ document_id: c.docId }), {}, { document_id: "no-such-doc" }),
  update_document: c3((c) => ({ query: c.doc, new_title: "Audit renamed note", category: null, expires_on: null }), {}, { query: "zzzz no such doc", new_title: "x", category: null, expires_on: null }),
  delete_document: c3(() => ({ query: "Audit renamed note" }), {}, { query: "zzzz no such doc" }, { confirm: true }),
  draft_document: c3(() => ({ doc_type: "letter", instructions: "A short thank-you letter to Riverton Little League for the team party order." }), {}, { doc_type: "spellbook", instructions: "x" }),
  create_invoice: c3(() => ({ kind: "invoice", customer_name: "Audit Catering Co", customer_contact: null, items: [{ description: "Party tray", quantity: 2, unit_price_dollars: 45 }], tax_rate_pct: null, notes: null }), {}, { kind: "invoice", customer_name: "x", customer_contact: null, items: [{ description: "Bad", quantity: -1, unit_price_dollars: -9 }], tax_rate_pct: null, notes: null }),
  set_invoice_status: c3((c) => ({ number: c.invoice, status: "paid" }), {}, { number: "INV-99999", status: "paid" }),
  add_expense: c3(() => ({ amount_dollars: 42.5, vendor: "Audit Supply", description: "Pizza boxes", category: "Inventory / Cost of Goods", date: null }), {}, { amount_dollars: -10, vendor: null, description: null, category: "Other", date: null }),
  delete_expense: c3(() => ({ query: "Audit Supply" }), {}, { query: "zzzz no such expense" }, { confirm: true }),
  reply_to_customer: c3((c) => ({ customer: c.customer, message: "Thanks for reaching out, we'll have that ready!" }), {}, { customer: "Nobody Atall", message: "hi" }, { confirm: true }),
  write_marketing: c3(() => ({ format: "social media posts", goal: "Calzone night this Friday" }), {}, { format: "skywriting", goal: "" }),
  set_tool_enabled: c3(() => ({ tool: "appointments", enabled: true }), {}, { tool: "teleporter", enabled: true }),
  send_email: c3(() => ({ to: "Jersey Dairy", subject: "Mozzarella reorder", body: "Hi, please send 20 lbs of mozzarella with Tuesday's delivery. Thanks!" }), {}, { to: "Nobody Atall", subject: "x", body: "y" }, { confirm: true }),
  make_call: c3(() => ({ to: "Sam Rivera", message: "Hi Sam, this is Amicable. The oven repair is at 9 tomorrow.", template: null, order_number: null, late_minutes: null }), {}, { to: "Nobody Atall", message: "hi", template: null, order_number: null, late_minutes: null }, { confirm: true }),
  simulate_week: c3(() => ({ days: 7 }), {}, { days: "banana" }, { confirm: true }),
};

const known = (err: unknown) => err instanceof PlatformError || err instanceof ServiceError || err instanceof AIUnavailableError;
const short = (x: unknown) => {
  const s = typeof x === "string" ? x : JSON.stringify(x);
  return s.length > 160 ? `${s.slice(0, 157)}...` : s;
};

/**
 * Copies `s.db` to a temporary file and runs the audit there with outgoing email/calls captured
 * (never sent) and every built tool turned on for the business. `bid` is the business to audit.
 */
export async function runToolAudit(live: Services, bid: string, opts: { userId?: string; userName?: string } = {}): Promise<AuditReport> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amicable-audit-"));
  const file = path.join(dir, "audit.db");
  live.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const db = openDb(file);
  try {
    const sent: unknown[] = [];
    const twilio = (async () => new Response(JSON.stringify({ sid: "CA_AUDIT", status: "queued" }), { status: 201 })) as unknown as typeof fetch;
    const s = new Services({
      db, ai: live.ai, uploadsDir: path.join(dir, "uploads"), clock: live.clock,
      voice: new VoiceService(db, { groqModel: "x", groqVoice: "x" }, (async () => { throw new Error("no speech in the audit"); }) as unknown as typeof fetch, live.clock),
      mailer: new Mailer("audit@amicable.example", async (m) => { sent.push(m); return { messageId: "audit" }; }),
      caller: new Caller({ sid: "AC_AUDIT", token: "audit", from: "+15550000000" }, twilio, "https://audit.example"),
    });
    const b = s.platform.getBusiness(bid);
    const owner = s.db.prepare("SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = ? ORDER BY m.role = 'owner' DESC LIMIT 1").get(bid) as { id: string; name: string } | undefined;
    const userId = opts.userId ?? owner?.id ?? "audit";
    const userName = opts.userName ?? owner?.name ?? "Owner";
    s.platform.chooseTools(bid, TOOLS.map((t) => t.id), null);
    const ws = s.workspace(bid);
    const tz = b.timezone;
    const today = localDate(s.clock(), tz);
    // Things for the cases to work on.
    const order = s.orders(bid).getBoard().active[0]?.number
      ?? s.orders(bid).createOrder({ source: "phone", customerName: "Audit Walk-in", phone: null, notes: null, lines: [{ itemId: s.orders(bid).getMenu().items[0].id, size: "large", crust: null, extraToppings: [], quantity: 1, notes: null }], idempotencyKey: `audit-${crypto.randomUUID()}` }).order.number;
    const cust = ws.listCustomers({ limit: 50 }).find((x) => x.phone) ?? ws.createCustomer({ name: "Audit Pat", phone: "(555) 010-1212", email: "pat@example.com", source: "manual" });
    if (!ws.listConversations({ customerId: cust.id, limit: 1 }).length) {
      const conv = ws.startConversation("chat", { customerName: cust.name, contact: cust.email ?? cust.phone });
      ws.addMessage(conv, "customer", "Can I get a large cheese at 6?");
      ws.updateConversation(conv, { status: "needs_reply", customerId: cust.id });
    }
    const doc = s.docs.createGenerated(bid, { title: "Audit walk-in cooler checklist", content: "Check the walk-in cooler is at 38F or below every morning. Log it on the clipboard.", category: "Other", docType: "other", aiDraft: false });
    const inv = ws.createInvoice({ kind: "invoice", customerName: "Audit Party", items: [{ description: "Tray", quantity: 1, unitCents: 5000 }], taxRatePct: 6.625, dueInDays: 14, status: "sent" });
    const task = ws.createTask({ title: "Audit: restock napkins", priority: "normal", source: "manual" });
    // An item that's on the menu right now, to take off (and put back on afterwards in the copy).
    const menuNow = s.orders(bid).getMenuOrNull();
    const onItem = menuNow?.items.find((x) => x.available !== false && x.kind !== "pizza")?.name ?? "garlic knots";
    const ctx: Ctx = {
      onItem, today, tomorrow: addDays(today, 1), order, customer: cust.name, customerId: cust.id, doc: doc.title, docId: doc.id, invoice: inv.number,
      taskId: task.id, apptCustomer: "Audit Morgan", expense: "Audit Supply",
    };
    const a = new Assistant(s);
    const have = new Set(a.toolNames(bid));
    const rows: ToolRow[] = [];
    for (const [tool, cases] of Object.entries(CASES)) {
      const results: CaseResult[] = [];
      if (!have.has(tool)) {
        rows.push({ tool, present: false, pass: false, error: "Amicable has no such tool yet", needsEnv: NEEDS_ENV[tool] ?? null, voice: false, cases: [] });
        continue;
      }
      for (const c of cases) {
        const want = c.expect ?? "ok";
        let pass = false;
        let result = "";
        try {
          const { out, asked } = await a.runTool(userId, userName, bid, tool, c.input(ctx), c.kind === "correct" && !!c.confirm);
          const ok = out?.ok === true;
          const refused = !ok && (typeof out?.error === "string" || typeof out?.say === "string" || out?.needs_confirmation === true);
          pass = want === "any" ? true : want === "ok" ? ok : refused;
          if (c.kind === "correct" && c.confirm && !asked) pass = false; // outgoing / destructive: must ask first
          result = `${asked ? `asked "${short(asked)}" → yes → ` : ""}${short(ok ? out : out?.error ?? out?.say ?? out)}`;
          if (c.kind === "correct" && c.confirm && !asked) result = `did not ask for a yes first: ${result}`;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          pass = want === "refused" && known(err);
          result = `${known(err) ? "refused" : "CRASH"}: ${short(msg)}`;
        }
        results.push({ kind: c.kind, pass, result });
      }
      const failed = results.find((r) => !r.pass);
      rows.push({ tool, present: true, pass: !failed, error: failed ? `${failed.kind}: ${failed.result}` : null, needsEnv: NEEDS_ENV[tool] ?? null, voice: true, cases: results });
    }
    const env = ENV.map((e) => ({ name: e.name, for: e.for, set: !!process.env[e.name]?.trim() }));
    return { ranAt: new Date().toISOString(), business: b.name, tools: rows, env, uiActions: UI_ACTIONS.map((u) => ({ ...u, present: !!u.tool && have.has(u.tool) })) };
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The audit as a Markdown report. */
export function auditMarkdown(local: AuditReport, live: AuditReport | null): string {
  const liveBy = new Map(live?.tools.map((t) => [t.tool, t]) ?? []);
  const mark = (t: ToolRow | undefined) => (!t ? "not run" : !t.present ? "missing" : t.pass ? "yes" : "NO");
  const lines = [
    "# Amicable tool audit",
    "",
    `Local run: ${local.ranAt}${live ? ` · Vercel run: ${live.ranAt}` : ""} · business: ${local.business}`,
    "",
    "Each tool is called the way Amicable calls it (same code and yes-gates) with a correct input, a missing input and a bad input, on a throwaway copy of a freshly seeded demo database. Email and calls are captured, never sent. Actions that send, delete or spend must ask for a yes first; the correct case answers yes.",
    "",
    "| tool | works locally | works on Vercel | error message | needs env key | voice-usable |",
    "|---|---|---|---|---|---|",
    ...local.tools.map((t) => `| ${t.tool} | ${mark(t)} | ${live ? mark(liveBy.get(t.tool)) : "not run"} | ${(t.error ?? liveBy.get(t.tool)?.error ?? "").replace(/\|/g, "/").replace(/\n/g, " ")} | ${t.needsEnv ?? "none"} | ${t.present ? "yes" : "no"} |`),
    "",
    "## UI actions and the tool that does each",
    "",
    "| page | action | Amicable tool |",
    "|---|---|---|",
    ...local.uiActions.map((u) => `| ${u.page} | ${u.action} | ${u.tool && u.present ? u.tool : `MISSING (${u.tool ?? "none"})`} |`),
    "",
    "## Server settings",
    "",
    "| setting | what it's for | set locally | set on Vercel |",
    "|---|---|---|---|",
    ...local.env.map((e) => `| ${e.name} | ${e.for} | ${e.set ? "yes" : "no"} | ${live ? (live.env.find((x) => x.name === e.name)?.set ? "yes" : "no") : "?"} |`),
    "",
    `Missing on Vercel: ${live ? live.env.filter((e) => !e.set).map((e) => e.name).join(", ") || "none" : "not checked"}.`,
    "",
    "## Following directions",
    "",
    "tests/commands.test.ts runs 20 commands that cover every tool with a scripted model and checks the arguments and results; scripts/command-eval.ts runs the same 20 against the real model on the live site (results in docs/command-eval.md).",
    "",
    "## Still shaky: avoid in the demo",
    "",
    "- **Real phone calls.** Twilio refuses every call until the account's identity check (Trust Hub / KYC) is approved. Amicable reads the call back, and if you say yes it says in one sentence that Twilio is blocking it. Show the read-back and say \"no\".",
    "- **Follow-ups that depend on something you just changed, on the demo login.** Vercel runs several copies of the server and the demo restaurant isn't shared between them (on purpose, so visitors can't break each other's demo). Now and then a follow-up (\"move that booking\") lands on a copy that never saw the first step. Put multi-step requests in one sentence, or sign up a real business: real businesses are saved in Supabase and work across copies.",
    "- **Rapid-fire requests.** The free AI tiers allow only so many words a minute. Leave a few seconds between commands; if it's swamped Amicable says so and you can repeat. Switching providers mid-task now works.",
    "- **Wake word outside Chrome/Edge.** It uses the browser's speech service (Chrome, Edge, Safari; not Firefox), and the page needs one click before Amicable can talk. In a loud room it can't pick out one voice.",
    "- **Emailing made-up addresses.** Email really sends from the connected Gmail; demo suppliers use .example addresses that bounce. Email yourself for the demo.",
    "- **Simulate a week** only works on the demo restaurant and fills the server copy that ran it.",
    "",
  ];
  return lines.join("\n");
}
