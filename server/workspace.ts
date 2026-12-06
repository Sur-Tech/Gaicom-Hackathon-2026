// A business's private records: customers, tasks, appointments, conversations, invoices,
// expenses and listings. A Workspace is always bound to ONE business id, and every SQL
// statement below filters by it — including lookups by record id — so a record id from
// another business behaves exactly like a missing record.
import crypto from "node:crypto";
import { tx, type DB } from "./db";
import { EXPENSE_CATEGORIES, LEAD_STAGES, WEEKDAYS, type Hours, type LeadStage } from "../shared/platform";
import type { Appointment, Conversation, Customer, Expense, Invoice, InvoiceItem, Listing, Task } from "../shared/platformTypes";
import { addDays, localDate, weekdayOf, zonedToEpoch } from "../shared/time";
import { PlatformError } from "./platform";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const uuid = () => crypto.randomUUID();
const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return s ? s.slice(0, max) : null;
};

export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  throw new PlatformError(400, "That phone number doesn't look right.");
}

function normalizeEmail(raw: unknown): string | null {
  const s = clean(raw, 200);
  if (!s) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new PlatformError(400, "That email address doesn't look right.");
  return s.toLowerCase();
}

// ---------- row types ----------
interface CustomerRow {
  id: string; name: string; email: string | null; phone: string | null; notes: string | null; tags: string; source: string;
  stage: string | null; lead_type: string | null; marketing_opt_in: number; created_at: number; updated_at: number; last_activity_at: number | null;
}
interface TaskRow {
  id: string; title: string; notes: string | null; due_at: number | null; priority: Task["priority"]; status: Task["status"];
  customer_id: string | null; customer_name: string | null; source: string; created_at: number; completed_at: number | null;
}
interface ApptRow {
  id: string; customer_id: string | null; customer_name: string; contact: string | null; service: string; starts_at: number; ends_at: number;
  status: Appointment["status"]; notes: string | null; source: string; created_at: number;
}
interface InvoiceRow {
  id: string; kind: Invoice["kind"]; number: string; customer_id: string | null; customer_name: string; customer_contact: string | null;
  items: string; subtotal_cents: number; tax_rate_pct: number; tax_cents: number; total_cents: number; status: Invoice["status"];
  issued_at: number; due_at: number | null; paid_at: number | null; notes: string | null;
}

const INVOICE_STATUSES: Record<Invoice["kind"], Invoice["status"][]> = {
  invoice: ["draft", "sent", "paid", "void"],
  quote: ["draft", "sent", "accepted", "declined", "void"],
  receipt: ["paid", "void"],
};

export class Workspace {
  constructor(private db: DB, readonly bid: string, private clock: () => number = Date.now) {}

  private now() {
    return this.clock();
  }

  private timezone(): string {
    return (this.db.prepare("SELECT timezone FROM businesses WHERE id = ?").get(this.bid) as { timezone: string }).timezone;
  }

  // ======================= customers =======================

  private toCustomer(r: CustomerRow): Customer {
    return {
      id: r.id, name: r.name, email: r.email, phone: r.phone, notes: r.notes, tags: JSON.parse(r.tags), source: r.source,
      stage: r.stage as LeadStage | null, leadType: r.lead_type, marketingOptIn: !!r.marketing_opt_in,
      createdAt: r.created_at, updatedAt: r.updated_at, lastActivityAt: r.last_activity_at,
    };
  }

  listCustomers(opts: { q?: string; leadsOnly?: boolean; limit?: number } = {}): Customer[] {
    const where = ["business_id = ?"];
    const vals: (string | number)[] = [this.bid];
    if (opts.q) {
      where.push("(name LIKE ? OR email LIKE ? OR phone LIKE ? OR notes LIKE ?)");
      const like = `%${opts.q.replace(/[%_]/g, "")}%`;
      vals.push(like, like, like, like);
    }
    if (opts.leadsOnly) where.push("stage IS NOT NULL");
    const rows = this.db
      .prepare(`SELECT * FROM customers WHERE ${where.join(" AND ")} ORDER BY COALESCE(last_activity_at, updated_at) DESC LIMIT ?`)
      .all(...vals, opts.limit ?? 500) as unknown as CustomerRow[];
    return rows.map((r) => this.toCustomer(r));
  }

  getCustomer(id: string): Customer {
    const r = this.db.prepare("SELECT * FROM customers WHERE id = ? AND business_id = ?").get(id, this.bid) as CustomerRow | undefined;
    if (!r) throw new PlatformError(404, "Customer not found.");
    return this.toCustomer(r);
  }

  customerHistory(id: string) {
    this.getCustomer(id);
    return {
      tasks: this.listTasks({ customerId: id, includeDone: true }),
      appointments: (this.db.prepare("SELECT * FROM appointments WHERE business_id = ? AND customer_id = ? ORDER BY starts_at DESC LIMIT 20").all(this.bid, id) as unknown as ApptRow[]).map((r) => this.toAppt(r)),
      conversations: this.listConversations({ customerId: id }),
      invoices: this.listInvoices({ customerId: id }),
      orders: this.db
        .prepare("SELECT id, number, status, total_cents AS totalCents, created_at AS createdAt FROM orders WHERE business_id = ? AND customer_id = ? ORDER BY created_at DESC LIMIT 20")
        .all(this.bid, id),
    };
  }

  createCustomer(input: { name: string; email?: string | null; phone?: string | null; notes?: string | null; tags?: string[]; source?: string; stage?: LeadStage | null; leadType?: string | null; marketingOptIn?: boolean }): Customer {
    const name = clean(input.name, 100);
    if (!name) throw new PlatformError(400, "Enter the customer's name.");
    const phone = normalizePhone(input.phone);
    const email = normalizeEmail(input.email);
    if (phone && this.db.prepare("SELECT 1 FROM customers WHERE business_id = ? AND phone = ?").get(this.bid, phone)) {
      throw new PlatformError(409, "A customer with that phone number already exists.");
    }
    if (input.stage && !LEAD_STAGES.includes(input.stage)) throw new PlatformError(400, "Unknown pipeline stage.");
    const id = uuid();
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO customers (id, business_id, name, email, phone, notes, tags, source, stage, lead_type, marketing_opt_in, opt_in_at, created_at, updated_at, last_activity_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, this.bid, name, email, phone, clean(input.notes, 4000), JSON.stringify((input.tags ?? []).map((t) => String(t).slice(0, 30)).slice(0, 10)),
        input.source ?? "manual", input.stage ?? null, clean(input.leadType, 20), input.marketingOptIn ? 1 : 0, input.marketingOptIn ? now : null, now, now, now);
    return this.getCustomer(id);
  }

  /** Find by phone/email or create; used by the receptionist and website chat. */
  upsertCustomerByContact(input: { name: string; contact?: string | null; source: string }): Customer {
    let phone: string | null = null;
    let email: string | null = null;
    const contact = clean(input.contact, 200);
    if (contact) {
      if (contact.includes("@")) email = normalizeEmail(contact);
      else {
        try {
          phone = normalizePhone(contact);
        } catch {
          phone = null;
        }
      }
    }
    const existing = (phone
      ? this.db.prepare("SELECT * FROM customers WHERE business_id = ? AND phone = ?").get(this.bid, phone)
      : email
        ? this.db.prepare("SELECT * FROM customers WHERE business_id = ? AND email = ?").get(this.bid, email)
        : undefined) as CustomerRow | undefined;
    if (existing) {
      this.db.prepare("UPDATE customers SET last_activity_at = ?, updated_at = ? WHERE id = ? AND business_id = ?").run(this.now(), this.now(), existing.id, this.bid);
      return this.getCustomer(existing.id);
    }
    return this.createCustomer({ name: input.name, phone, email, source: input.source });
  }

  updateCustomer(id: string, patch: Partial<{ name: string; email: string | null; phone: string | null; notes: string | null; tags: string[]; stage: LeadStage | null; leadType: string | null; marketingOptIn: boolean }>): Customer {
    const cur = this.getCustomer(id);
    const name = patch.name !== undefined ? clean(patch.name, 100) : cur.name;
    if (!name) throw new PlatformError(400, "The customer's name can't be empty.");
    const phone = patch.phone !== undefined ? normalizePhone(patch.phone) : cur.phone;
    if (phone && phone !== cur.phone && this.db.prepare("SELECT 1 FROM customers WHERE business_id = ? AND phone = ? AND id != ?").get(this.bid, phone, id)) {
      throw new PlatformError(409, "Another customer already has that phone number.");
    }
    if (patch.stage && !LEAD_STAGES.includes(patch.stage)) throw new PlatformError(400, "Unknown pipeline stage.");
    const now = this.now();
    const optIn = patch.marketingOptIn !== undefined ? patch.marketingOptIn : cur.marketingOptIn;
    this.db
      .prepare(
        `UPDATE customers SET name = ?, email = ?, phone = ?, notes = ?, tags = ?, stage = ?, lead_type = ?, marketing_opt_in = ?,
           opt_in_at = CASE WHEN ? = 1 AND marketing_opt_in = 0 THEN ? ELSE opt_in_at END,
           opted_out_at = CASE WHEN ? = 0 AND marketing_opt_in = 1 THEN ? ELSE opted_out_at END,
           updated_at = ?, last_activity_at = ? WHERE id = ? AND business_id = ?`,
      )
      .run(
        name, patch.email !== undefined ? normalizeEmail(patch.email) : cur.email, phone,
        patch.notes !== undefined ? clean(patch.notes, 4000) : cur.notes, JSON.stringify(patch.tags ?? cur.tags),
        patch.stage !== undefined ? patch.stage : cur.stage, patch.leadType !== undefined ? clean(patch.leadType, 20) : cur.leadType,
        optIn ? 1 : 0, optIn ? 1 : 0, now, optIn ? 1 : 0, now, now, now, id, this.bid,
      );
    return this.getCustomer(id);
  }

  deleteCustomer(id: string): void {
    this.getCustomer(id);
    this.db.prepare("DELETE FROM customers WHERE id = ? AND business_id = ?").run(id, this.bid);
  }

  // ======================= tasks =======================

  private toTask(r: TaskRow): Task {
    return {
      id: r.id, title: r.title, notes: r.notes, dueAt: r.due_at, priority: r.priority, status: r.status, customerId: r.customer_id,
      customerName: r.customer_name, source: r.source, createdAt: r.created_at, completedAt: r.completed_at,
    };
  }

  listTasks(opts: { includeDone?: boolean; customerId?: string; limit?: number } = {}): Task[] {
    const where = ["t.business_id = ?"];
    const vals: (string | number)[] = [this.bid];
    if (!opts.includeDone) where.push("t.status = 'open'");
    if (opts.customerId) {
      where.push("t.customer_id = ?");
      vals.push(opts.customerId);
    }
    const rows = this.db
      .prepare(
        `SELECT t.*, c.name AS customer_name FROM tasks t LEFT JOIN customers c ON c.id = t.customer_id AND c.business_id = t.business_id
         WHERE ${where.join(" AND ")} ORDER BY t.status = 'done', t.due_at IS NULL, t.due_at, t.created_at DESC LIMIT ?`,
      )
      .all(...vals, opts.limit ?? 500) as unknown as TaskRow[];
    return rows.map((r) => this.toTask(r));
  }

  getTask(id: string): Task {
    const r = this.db
      .prepare("SELECT t.*, c.name AS customer_name FROM tasks t LEFT JOIN customers c ON c.id = t.customer_id WHERE t.id = ? AND t.business_id = ?")
      .get(id, this.bid) as TaskRow | undefined;
    if (!r) throw new PlatformError(404, "Task not found.");
    return this.toTask(r);
  }

  createTask(input: { title: string; notes?: string | null; dueAt?: number | null; priority?: Task["priority"]; customerId?: string | null; source?: string; createdBy?: string | null }): Task {
    const title = clean(input.title, 200);
    if (!title) throw new PlatformError(400, "Give the task a title.");
    if (input.customerId) this.getCustomer(input.customerId);
    const id = uuid();
    this.db
      .prepare("INSERT INTO tasks (id, business_id, title, notes, due_at, priority, customer_id, source, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, this.bid, title, clean(input.notes, 2000), input.dueAt ?? null, input.priority ?? "normal", input.customerId ?? null, input.source ?? "manual", input.createdBy ?? null, this.now());
    return this.getTask(id);
  }

  updateTask(id: string, patch: Partial<{ title: string; notes: string | null; dueAt: number | null; priority: Task["priority"]; status: Task["status"] }>): Task {
    const cur = this.getTask(id);
    const title = patch.title !== undefined ? clean(patch.title, 200) : cur.title;
    if (!title) throw new PlatformError(400, "The task title can't be empty.");
    const status = patch.status ?? cur.status;
    this.db
      .prepare("UPDATE tasks SET title = ?, notes = ?, due_at = ?, priority = ?, status = ?, completed_at = ? WHERE id = ? AND business_id = ?")
      .run(title, patch.notes !== undefined ? clean(patch.notes, 2000) : cur.notes, patch.dueAt !== undefined ? patch.dueAt : cur.dueAt,
        patch.priority ?? cur.priority, status, status === "done" ? (cur.completedAt ?? this.now()) : null, id, this.bid);
    return this.getTask(id);
  }

  deleteTask(id: string): void {
    this.getTask(id);
    this.db.prepare("DELETE FROM tasks WHERE id = ? AND business_id = ?").run(id, this.bid);
  }

  // ======================= appointments =======================

  private toAppt(r: ApptRow): Appointment {
    return {
      id: r.id, customerId: r.customer_id, customerName: r.customer_name, contact: r.contact, service: r.service, startsAt: r.starts_at,
      endsAt: r.ends_at, status: r.status, notes: r.notes, source: r.source, createdAt: r.created_at,
    };
  }

  listAppointments(from: number, to: number, includeCancelled = false): Appointment[] {
    const rows = this.db
      .prepare(`SELECT * FROM appointments WHERE business_id = ? AND starts_at < ? AND ends_at > ? ${includeCancelled ? "" : "AND status != 'cancelled'"} ORDER BY starts_at`)
      .all(this.bid, to, from) as unknown as ApptRow[];
    return rows.map((r) => this.toAppt(r));
  }

  getAppointment(id: string): Appointment {
    const r = this.db.prepare("SELECT * FROM appointments WHERE id = ? AND business_id = ?").get(id, this.bid) as ApptRow | undefined;
    if (!r) throw new PlatformError(404, "Appointment not found.");
    return this.toAppt(r);
  }

  private overlaps(startsAt: number, endsAt: number, exceptId?: string): boolean {
    const r = this.db
      .prepare("SELECT 1 FROM appointments WHERE business_id = ? AND status = 'booked' AND starts_at < ? AND ends_at > ? AND id != ?")
      .get(this.bid, endsAt, startsAt, exceptId ?? "");
    return !!r;
  }

  createAppointment(input: { customerName: string; contact?: string | null; customerId?: string | null; service: string; startsAt: number; durationMin: number; notes?: string | null; source?: string }): Appointment {
    const customerName = clean(input.customerName, 100);
    const service = clean(input.service, 120);
    if (!customerName) throw new PlatformError(400, "Enter who the appointment is for.");
    if (!service) throw new PlatformError(400, "Enter the service.");
    if (!Number.isFinite(input.startsAt)) throw new PlatformError(400, "Pick a start time.");
    if (!(input.durationMin >= 5 && input.durationMin <= 12 * 60)) throw new PlatformError(400, "Length must be between 5 minutes and 12 hours.");
    const endsAt = input.startsAt + input.durationMin * MIN;
    if (input.customerId) this.getCustomer(input.customerId);
    return tx(this.db, () => {
      if (this.overlaps(input.startsAt, endsAt)) throw new PlatformError(409, "That time overlaps another booking.");
      const id = uuid();
      this.db
        .prepare("INSERT INTO appointments (id, business_id, customer_id, customer_name, contact, service, starts_at, ends_at, notes, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, this.bid, input.customerId ?? null, customerName, clean(input.contact, 200), service, input.startsAt, endsAt, clean(input.notes, 1000), input.source ?? "manual", this.now());
      return this.getAppointment(id);
    });
  }

  updateAppointment(id: string, patch: Partial<{ status: Appointment["status"]; startsAt: number; durationMin: number; notes: string | null; service: string }>): Appointment {
    const cur = this.getAppointment(id);
    const startsAt = patch.startsAt ?? cur.startsAt;
    const endsAt = startsAt + (patch.durationMin ?? (cur.endsAt - cur.startsAt) / MIN) * MIN;
    const status = patch.status ?? cur.status;
    if (status === "booked" && (patch.startsAt !== undefined || patch.durationMin !== undefined || cur.status !== "booked") && this.overlaps(startsAt, endsAt, id)) {
      throw new PlatformError(409, "That time overlaps another booking.");
    }
    this.db
      .prepare("UPDATE appointments SET status = ?, starts_at = ?, ends_at = ?, notes = ?, service = ? WHERE id = ? AND business_id = ?")
      .run(status, startsAt, endsAt, patch.notes !== undefined ? clean(patch.notes, 1000) : cur.notes, patch.service?.trim() ? patch.service.trim().slice(0, 120) : cur.service, id, this.bid);
    return this.getAppointment(id);
  }

  deleteAppointment(id: string): void {
    const r = this.db.prepare("DELETE FROM appointments WHERE id = ? AND business_id = ?").run(id, this.bid);
    if (!r.changes) throw new PlatformError(404, "Appointment not found.");
  }

  /** Open start times on a local date, inside opening hours, not overlapping bookings. */
  availableSlots(date: string, durationMin: number, hours: Hours, stepMin = 30): number[] {
    const tz = this.timezone();
    const day = hours[WEEKDAYS[weekdayOf(date)]];
    if (!day) return [];
    const open = zonedToEpoch(date, day.open, tz);
    const close = zonedToEpoch(date, day.close, tz);
    const booked = this.listAppointments(open, close).filter((a) => a.status === "booked");
    const now = this.now();
    const out: number[] = [];
    for (let t = open; t + durationMin * MIN <= close; t += stepMin * MIN) {
      if (t < now + 30 * MIN) continue;
      if (booked.some((a) => a.startsAt < t + durationMin * MIN && a.endsAt > t)) continue;
      out.push(t);
    }
    return out;
  }

  /** The next few days with openings, for the AI to offer. */
  nextOpenings(hours: Hours, durationMin: number, days = 7, perDay = 4): { date: string; slots: number[] }[] {
    const tz = this.timezone();
    const today = localDate(this.now(), tz);
    const out: { date: string; slots: number[] }[] = [];
    for (let i = 0; i < days; i++) {
      const date = addDays(today, i);
      const slots = this.availableSlots(date, durationMin, hours);
      if (slots.length) out.push({ date, slots: slots.slice(0, perDay) });
    }
    return out;
  }

  // ======================= conversations =======================

  listConversations(opts: { status?: Conversation["status"]; customerId?: string; limit?: number } = {}): Conversation[] {
    const where = ["c.business_id = ?"];
    const vals: (string | number)[] = [this.bid];
    if (opts.status) {
      where.push("c.status = ?");
      vals.push(opts.status);
    }
    if (opts.customerId) {
      where.push("c.customer_id = ?");
      vals.push(opts.customerId);
    }
    const rows = this.db
      .prepare(
        `SELECT c.*, (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message
         FROM conversations c WHERE ${where.join(" AND ")} ORDER BY c.status = 'resolved', c.updated_at DESC LIMIT ?`,
      )
      .all(...vals, opts.limit ?? 200) as {
      id: string; channel: Conversation["channel"]; customer_id: string | null; customer_name: string | null; contact: string | null;
      status: Conversation["status"]; summary: string | null; created_at: number; updated_at: number; last_message: string | null;
    }[];
    return rows.map((r) => ({
      id: r.id, channel: r.channel, customerId: r.customer_id, customerName: r.customer_name, contact: r.contact, status: r.status,
      summary: r.summary, createdAt: r.created_at, updatedAt: r.updated_at, lastMessage: r.last_message,
    }));
  }

  getConversation(id: string): Conversation {
    const c = this.listConversations({ limit: 10_000 }).find((x) => x.id === id);
    if (!c) throw new PlatformError(404, "Conversation not found.");
    c.messages = (this.db
      .prepare("SELECT role, content, created_at AS createdAt FROM messages WHERE business_id = ? AND conversation_id = ? ORDER BY id")
      .all(this.bid, id) as unknown as NonNullable<Conversation["messages"]>);
    return c;
  }

  startConversation(channel: Conversation["channel"], init: { customerName?: string | null; contact?: string | null } = {}): string {
    const id = uuid();
    const now = this.now();
    this.db
      .prepare("INSERT INTO conversations (id, business_id, channel, customer_name, contact, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, this.bid, channel, clean(init.customerName, 100), clean(init.contact, 200), now, now);
    return id;
  }

  addMessage(conversationId: string, role: "customer" | "assistant" | "staff" | "system", content: string): void {
    const ok = this.db.prepare("SELECT 1 FROM conversations WHERE id = ? AND business_id = ?").get(conversationId, this.bid);
    if (!ok) throw new PlatformError(404, "Conversation not found.");
    const now = this.now();
    this.db.prepare("INSERT INTO messages (business_id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)").run(this.bid, conversationId, role, content.slice(0, 4000), now);
    this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ? AND business_id = ?").run(now, conversationId, this.bid);
  }

  updateConversation(id: string, patch: Partial<{ status: Conversation["status"]; summary: string | null; customerId: string | null; customerName: string | null; contact: string | null }>): Conversation {
    const cur = this.getConversation(id);
    if (patch.customerId) this.getCustomer(patch.customerId);
    this.db
      .prepare("UPDATE conversations SET status = ?, summary = ?, customer_id = ?, customer_name = ?, contact = ?, updated_at = ? WHERE id = ? AND business_id = ?")
      .run(patch.status ?? cur.status, patch.summary !== undefined ? clean(patch.summary, 1000) : cur.summary,
        patch.customerId !== undefined ? patch.customerId : cur.customerId, patch.customerName !== undefined ? clean(patch.customerName, 100) : cur.customerName,
        patch.contact !== undefined ? clean(patch.contact, 200) : cur.contact, this.now(), id, this.bid);
    return this.getConversation(id);
  }

  // ======================= invoices, quotes, receipts =======================

  private toInvoice(r: InvoiceRow): Invoice {
    return {
      id: r.id, kind: r.kind, number: r.number, customerId: r.customer_id, customerName: r.customer_name, customerContact: r.customer_contact,
      items: JSON.parse(r.items), subtotalCents: r.subtotal_cents, taxRatePct: r.tax_rate_pct, taxCents: r.tax_cents, totalCents: r.total_cents,
      status: r.status, issuedAt: r.issued_at, dueAt: r.due_at, paidAt: r.paid_at, notes: r.notes,
      overdue: r.kind === "invoice" && r.status === "sent" && r.due_at !== null && r.due_at < this.now(),
    };
  }

  listInvoices(opts: { kind?: Invoice["kind"]; customerId?: string } = {}): Invoice[] {
    const where = ["business_id = ?"];
    const vals: string[] = [this.bid];
    if (opts.kind) {
      where.push("kind = ?");
      vals.push(opts.kind);
    }
    if (opts.customerId) {
      where.push("customer_id = ?");
      vals.push(opts.customerId);
    }
    return (this.db.prepare(`SELECT * FROM invoices WHERE ${where.join(" AND ")} ORDER BY issued_at DESC, number DESC LIMIT 500`).all(...vals) as unknown as InvoiceRow[]).map((r) => this.toInvoice(r));
  }

  getInvoice(id: string): Invoice {
    const r = this.db.prepare("SELECT * FROM invoices WHERE id = ? AND business_id = ?").get(id, this.bid) as InvoiceRow | undefined;
    if (!r) throw new PlatformError(404, "Not found.");
    return this.toInvoice(r);
  }

  /** Totals are always computed here — never trusted from the client or the AI. */
  static totals(items: InvoiceItem[], taxRatePct: number) {
    const subtotal = items.reduce((s, i) => s + Math.round(i.quantity * i.unitCents), 0);
    const tax = Math.round((subtotal * taxRatePct) / 100);
    return { subtotal, tax, total: subtotal + tax };
  }

  createInvoice(input: { kind: Invoice["kind"]; customerName: string; customerContact?: string | null; customerId?: string | null; items: InvoiceItem[]; taxRatePct: number; dueInDays?: number | null; notes?: string | null; status?: Invoice["status"] }): Invoice {
    const customerName = clean(input.customerName, 120);
    if (!customerName) throw new PlatformError(400, "Enter who this is for.");
    if (!input.items.length) throw new PlatformError(400, "Add at least one line item.");
    const items = input.items.map((i) => {
      const description = clean(i.description, 300);
      if (!description) throw new PlatformError(400, "Every line needs a description.");
      if (!(i.quantity > 0 && i.quantity <= 100000)) throw new PlatformError(400, "Quantities must be more than zero.");
      if (!Number.isInteger(i.unitCents) || i.unitCents < 0 || i.unitCents > 1e10) throw new PlatformError(400, "Prices must be zero or more.");
      return { description, quantity: Math.round(i.quantity * 100) / 100, unitCents: i.unitCents };
    });
    if (!(input.taxRatePct >= 0 && input.taxRatePct <= 25)) throw new PlatformError(400, "Tax rate must be between 0% and 25%.");
    if (input.customerId) this.getCustomer(input.customerId);
    const { subtotal, tax, total } = Workspace.totals(items, input.taxRatePct);
    const now = this.now();
    const status = input.status ?? (input.kind === "receipt" ? "paid" : "draft");
    if (!INVOICE_STATUSES[input.kind].includes(status)) throw new PlatformError(400, "That status doesn't apply here.");
    return tx(this.db, () => {
      const prefix = input.kind === "invoice" ? "INV" : input.kind === "quote" ? "Q" : "R";
      const { n } = this.db.prepare("SELECT COUNT(*) + 1001 AS n FROM invoices WHERE business_id = ? AND kind = ?").get(this.bid, input.kind) as { n: number };
      const id = uuid();
      this.db
        .prepare(
          `INSERT INTO invoices (id, business_id, kind, number, customer_id, customer_name, customer_contact, items, subtotal_cents, tax_rate_pct, tax_cents, total_cents,
             status, issued_at, due_at, paid_at, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, this.bid, input.kind, `${prefix}-${n}`, input.customerId ?? null, customerName, clean(input.customerContact, 200), JSON.stringify(items),
          subtotal, input.taxRatePct, tax, total, status, now, input.kind === "invoice" && input.dueInDays != null ? now + input.dueInDays * DAY : null,
          status === "paid" ? now : null, clean(input.notes, 2000), now, now);
      return this.getInvoice(id);
    });
  }

  setInvoiceStatus(id: string, status: Invoice["status"]): Invoice {
    const cur = this.getInvoice(id);
    if (!INVOICE_STATUSES[cur.kind].includes(status)) throw new PlatformError(400, `A ${cur.kind} can't be marked ${status}.`);
    this.db
      .prepare("UPDATE invoices SET status = ?, paid_at = ?, updated_at = ? WHERE id = ? AND business_id = ?")
      .run(status, status === "paid" ? (cur.paidAt ?? this.now()) : null, this.now(), id, this.bid);
    return this.getInvoice(id);
  }

  /** Turn an accepted quote into an invoice. */
  invoiceFromQuote(quoteId: string, dueInDays: number): Invoice {
    const q = this.getInvoice(quoteId);
    if (q.kind !== "quote") throw new PlatformError(400, "Only quotes can be turned into invoices.");
    if (q.status === "declined" || q.status === "void") throw new PlatformError(400, `This quote was ${q.status === "void" ? "voided" : "declined"}, so it can't be invoiced.`);
    return tx(this.db, () => {
      const done = this.db.prepare("SELECT number FROM invoices WHERE business_id = ? AND kind = 'invoice' AND notes LIKE ?").get(this.bid, `From quote ${q.number}.%`) as { number: string } | undefined;
      if (done) throw new PlatformError(409, `This quote was already turned into invoice ${done.number}.`);
      if (q.status !== "accepted") this.setInvoiceStatus(quoteId, "accepted");
      return this.createInvoice({
        kind: "invoice", customerName: q.customerName, customerContact: q.customerContact, customerId: q.customerId, items: q.items,
        taxRatePct: q.taxRatePct, dueInDays, notes: q.notes ? `From quote ${q.number}. ${q.notes}` : `From quote ${q.number}.`,
      });
    });
  }

  // ======================= expenses =======================

  listExpenses(from = 0, to = Number.MAX_SAFE_INTEGER): Expense[] {
    return this.db
      .prepare("SELECT id, spent_at AS spentAt, amount_cents AS amountCents, vendor, description, category FROM expenses WHERE business_id = ? AND spent_at >= ? AND spent_at < ? ORDER BY spent_at DESC LIMIT 1000")
      .all(this.bid, from, to) as unknown as Expense[];
  }

  createExpense(input: { spentAt: number; amountCents: number; vendor?: string | null; description?: string | null; category: string }): Expense {
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new PlatformError(400, "Enter an amount greater than zero.");
    if (!EXPENSE_CATEGORIES.includes(input.category)) throw new PlatformError(400, "Pick a category from the list.");
    if (!Number.isFinite(input.spentAt)) throw new PlatformError(400, "Enter the date.");
    const id = uuid();
    this.db
      .prepare("INSERT INTO expenses (id, business_id, spent_at, amount_cents, vendor, description, category, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, this.bid, input.spentAt, input.amountCents, clean(input.vendor, 120), clean(input.description, 300), input.category, this.now());
    return this.listExpenses().find((e) => e.id === id)!;
  }

  deleteExpense(id: string): void {
    const r = this.db.prepare("DELETE FROM expenses WHERE id = ? AND business_id = ?").run(id, this.bid);
    if (!r.changes) throw new PlatformError(404, "Expense not found.");
  }

  /** Revenue (paid invoices/receipts + completed orders) vs expenses by month. */
  financeSummary(months = 6) {
    const tz = this.timezone();
    const out: { month: string; revenueCents: number; expensesCents: number }[] = [];
    const nowDate = localDate(this.now(), tz);
    let [y, m] = nowDate.split("-").map(Number);
    for (let i = 0; i < months; i++) {
      const start = zonedToEpoch(`${y}-${String(m).padStart(2, "0")}-01`, "00:00", tz);
      const nm = m === 12 ? 1 : m + 1;
      const ny = m === 12 ? y + 1 : y;
      const end = zonedToEpoch(`${ny}-${String(nm).padStart(2, "0")}-01`, "00:00", tz);
      const inv = (this.db.prepare("SELECT COALESCE(SUM(total_cents),0) AS s FROM invoices WHERE business_id = ? AND status = 'paid' AND paid_at >= ? AND paid_at < ?").get(this.bid, start, end) as { s: number }).s;
      const ord = (this.db.prepare("SELECT COALESCE(SUM(total_cents),0) AS s FROM orders WHERE business_id = ? AND status = 'completed' AND completed_at >= ? AND completed_at < ?").get(this.bid, start, end) as { s: number }).s;
      const exp = (this.db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS s FROM expenses WHERE business_id = ? AND spent_at >= ? AND spent_at < ?").get(this.bid, start, end) as { s: number }).s;
      out.unshift({ month: `${y}-${String(m).padStart(2, "0")}`, revenueCents: inv + ord, expensesCents: exp });
      m -= 1;
      if (m === 0) {
        m = 12;
        y -= 1;
      }
    }
    const byCategory = this.db
      .prepare("SELECT category, SUM(amount_cents) AS cents FROM expenses WHERE business_id = ? AND spent_at >= ? GROUP BY category ORDER BY cents DESC")
      .all(this.bid, this.now() - 90 * DAY) as { category: string; cents: number }[];
    const outstanding = this.db
      .prepare("SELECT COALESCE(SUM(total_cents),0) AS s, COUNT(*) AS n FROM invoices WHERE business_id = ? AND kind = 'invoice' AND status = 'sent'")
      .get(this.bid) as { s: number; n: number };
    const overdue = this.db
      .prepare("SELECT COUNT(*) AS n FROM invoices WHERE business_id = ? AND kind = 'invoice' AND status = 'sent' AND due_at < ?")
      .get(this.bid, this.now()) as { n: number };
    return { months: out, expensesByCategory90d: byCategory, outstandingCents: outstanding.s, outstandingCount: outstanding.n, overdueCount: overdue.n };
  }

  // ======================= listings (real estate) =======================

  listListings(): Listing[] {
    return this.db
      .prepare(
        `SELECT id, address, price_cents AS priceCents, beds, baths, sqft, features, description, status, created_at AS createdAt, updated_at AS updatedAt
         FROM listings WHERE business_id = ? ORDER BY status = 'sold', updated_at DESC`,
      )
      .all(this.bid) as unknown as Listing[];
  }

  getListing(id: string): Listing {
    const l = this.listListings().find((x) => x.id === id);
    if (!l) throw new PlatformError(404, "Listing not found.");
    return l;
  }

  saveListing(id: string | null, input: Partial<Omit<Listing, "id" | "createdAt" | "updatedAt">>): Listing {
    const cur = id ? this.getListing(id) : null;
    const address = input.address !== undefined ? clean(input.address, 200) : cur?.address;
    if (!address) throw new PlatformError(400, "Enter the property address.");
    const num = (v: unknown, fallback: number | null | undefined) => (v === undefined ? (fallback ?? null) : v === null || v === "" ? null : Number(v));
    const vals = {
      price: num(input.priceCents, cur?.priceCents), beds: num(input.beds, cur?.beds), baths: num(input.baths, cur?.baths), sqft: num(input.sqft, cur?.sqft),
      features: input.features !== undefined ? clean(input.features, 2000) : (cur?.features ?? null),
      description: input.description !== undefined ? clean(input.description, 6000) : (cur?.description ?? null),
      status: input.status ?? cur?.status ?? "active",
    };
    for (const [k, v] of Object.entries({ price: vals.price, beds: vals.beds, baths: vals.baths, sqft: vals.sqft })) {
      if (v !== null && (!Number.isFinite(v) || v < 0)) throw new PlatformError(400, `Check the ${k}.`);
    }
    const now = this.now();
    if (cur) {
      this.db
        .prepare("UPDATE listings SET address = ?, price_cents = ?, beds = ?, baths = ?, sqft = ?, features = ?, description = ?, status = ?, updated_at = ? WHERE id = ? AND business_id = ?")
        .run(address, vals.price, vals.beds, vals.baths, vals.sqft, vals.features, vals.description, vals.status, now, cur.id, this.bid);
      return this.getListing(cur.id);
    }
    const newId = uuid();
    this.db
      .prepare("INSERT INTO listings (id, business_id, address, price_cents, beds, baths, sqft, features, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(newId, this.bid, address, vals.price, vals.beds, vals.baths, vals.sqft, vals.features, vals.description, vals.status, now, now);
    return this.getListing(newId);
  }

  deleteListing(id: string): void {
    this.getListing(id);
    this.db.prepare("DELETE FROM listings WHERE id = ? AND business_id = ?").run(id, this.bid);
  }
}
