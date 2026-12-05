// The central AI business assistant (for owners and staff, inside the app). It works on
// the signed-in user's CURRENT business only, through tools that call the same services
// as the UI. It only gets tools for features the business has turned on, and it can only
// report what tool results confirm.
import crypto from "node:crypto";
import type { Services } from "../services";
import { AIUnavailableError, textOf, type ContentBlock, type MessageParam, type ToolDef, type ToolResultBlockParam, type ToolUseBlock } from "./client";
import { businessContext, generateDocument, DOC_TYPES, type DocType } from "./writers";
import { PlatformError } from "../platform";
import { ServiceError } from "../restaurant/orders";
import { TOOLS, TOOL_BY_ID, toolsForCategories } from "../../shared/platform";
import { formatCents } from "../../shared/pricing";
import { formatDateTime, localDate, startOfLocalDay, zonedToEpoch } from "../../shared/time";
import { buildInsights, briefingFacts, insightFacts } from "../insights";
import { looksSensitive } from "./memory";
import type { BusinessProfile } from "../../shared/platformTypes";

interface AssistantSession {
  id: string;
  userId: string;
  bid: string;
  messages: MessageParam[];
  /** Plain user/assistant text of recent turns, for background learning. */
  turns: { user: string; assistant: string }[];
  busy: boolean;
  lastActivity: number;
}

export interface AssistantAction {
  kind: "task" | "customer" | "document" | "invoice" | "appointment" | "memory";
  label: string;
  link: string;
}

const MAX_ROUNDS = 8;
const TTL = 2 * 60 * 60 * 1000;
const obj = (properties: Record<string, unknown>) => ({ type: "object" as const, additionalProperties: false, required: Object.keys(properties), properties });

export class Assistant {
  private sessions = new Map<string, AssistantSession>();

  constructor(private s: Services) {}

  private session(id: string | null, userId: string, bid: string): AssistantSession {
    const now = this.s.clock();
    for (const [k, v] of this.sessions) if (now - v.lastActivity > TTL) this.sessions.delete(k);
    if (id) {
      const found = this.sessions.get(id);
      if (found && found.userId === userId && found.bid === bid) return found;
    }
    const s: AssistantSession = { id: crypto.randomUUID(), userId, bid, messages: [], turns: [], busy: false, lastActivity: now };
    this.sessions.set(s.id, s);
    return s;
  }

  private on(bid: string, toolId: string) {
    return this.s.platform.isEnabled(bid, toolId);
  }

  private tools(bid: string): ToolDef[] {
    const t: ToolDef[] = [
      { name: "business_overview", strict: true, description: "Today's snapshot: tasks, overdue items, appointments, customers waiting for replies, expiring documents, kitchen/invoice/lead status.", input_schema: obj({}) },
      { name: "recommend_tools", strict: true, description: "List platform tools this business hasn't turned on yet that fit its industry, with what each does.", input_schema: obj({}) },
      {
        name: "remember", strict: true,
        description: "Save a note about the user for future chats, when they ask you to remember something or state a lasting preference. Never save passwords, card or bank numbers, or ID numbers.",
        input_schema: obj({ note: { type: "string", description: "One short third-person sentence, e.g. \"Prefers replies under 5 bullet points.\"" }, kind: { type: "string", enum: ["preference", "fact", "style"] } }),
      },
      { name: "forget", strict: true, description: "Delete saved notes about the user that mention these words, when they ask you to forget something.", input_schema: obj({ about: { type: "string" } }) },
    ];
    if (this.on(bid, "tasks")) {
      t.push(
        { name: "list_tasks", strict: true, description: "List tasks. include_done=false lists open tasks only.", input_schema: obj({ include_done: { type: "boolean" } }) },
        {
          name: "create_task", strict: true, description: "Create a task/reminder.",
          input_schema: obj({ title: { type: "string" }, notes: { type: ["string", "null"] }, due_date: { type: ["string", "null"], description: "YYYY-MM-DD (local), or null" }, due_time: { type: ["string", "null"], description: "HH:MM 24h, or null for end of day" }, priority: { type: "string", enum: ["low", "normal", "high"] } }),
        },
        { name: "complete_task", strict: true, description: "Mark a task done by its id (from list_tasks).", input_schema: obj({ task_id: { type: "string" } }) },
      );
    }
    if (this.on(bid, "customers") || this.on(bid, "re_leads")) {
      t.push(
        { name: "find_customers", strict: true, description: "Search customer records by name, phone, email or notes. Empty query lists recent customers.", input_schema: obj({ query: { type: "string" } }) },
        {
          name: "create_customer", strict: true, description: "Add a customer record (or a lead, with a pipeline stage, if the business uses the lead pipeline).",
          input_schema: obj({ name: { type: "string" }, phone: { type: ["string", "null"] }, email: { type: ["string", "null"] }, notes: { type: ["string", "null"] }, lead_stage: { type: ["string", "null"], enum: ["new", "contacted", "showing", "offer", "closed", "lost", null] } }),
        },
      );
    }
    if (this.on(bid, "appointments")) {
      t.push(
        { name: "list_appointments", strict: true, description: "Appointments from a local date for N days.", input_schema: obj({ from_date: { type: "string", description: "YYYY-MM-DD" }, days: { type: "integer" } }) },
        {
          name: "create_appointment", strict: true, description: "Book an appointment the owner asked you to add.",
          input_schema: obj({ customer_name: { type: "string" }, contact: { type: ["string", "null"] }, service: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" }, time: { type: "string", description: "HH:MM 24h" }, duration_min: { type: "integer" }, notes: { type: ["string", "null"] } }),
        },
      );
    }
    if (this.on(bid, "documents") || this.on(bid, "doc_generator") || this.on(bid, "form_assistant")) {
      t.push(
        { name: "search_documents", strict: true, description: "Search stored documents by words in their title, summary or text.", input_schema: obj({ query: { type: "string" } }) },
        { name: "read_document", strict: true, description: "Read a stored document's summary, key details and (truncated) text by id.", input_schema: obj({ document_id: { type: "string" } }) },
      );
    }
    if (this.on(bid, "doc_generator")) {
      t.push({
        name: "draft_document", strict: true, description: "Write and SAVE a document draft (letter, proposal, service agreement, form, policy). Returns a link the user can open and edit.",
        input_schema: obj({ doc_type: { type: "string", enum: Object.keys(DOC_TYPES) }, instructions: { type: "string", description: "Everything the document should contain, including names, amounts and terms the user gave." } }),
      });
    }
    if (this.on(bid, "invoices")) {
      t.push({
        name: "create_invoice", strict: true, description: "Create and SAVE a draft invoice, quote or receipt. Totals and tax are calculated by the system. Ask for missing prices instead of guessing.",
        input_schema: obj({
          kind: { type: "string", enum: ["invoice", "quote", "receipt"] }, customer_name: { type: "string" }, customer_contact: { type: ["string", "null"] },
          items: { type: "array", items: obj({ description: { type: "string" }, quantity: { type: "number" }, unit_price_dollars: { type: "number" } }) },
          tax_rate_pct: { type: ["number", "null"], description: "null = the business's default tax rate" }, notes: { type: ["string", "null"] },
        }),
      });
    }
    if (this.on(bid, "insights")) {
      t.push({ name: "business_insights", strict: true, description: "Recorded performance data for the last 28 days: busy/slow times, top items or services, revenue, customer counts.", input_schema: obj({}) });
    }
    return t;
  }

  private system(b: BusinessProfile, userId: string, userName: string): string {
    const enabled = TOOLS.filter((t) => this.on(b.id, t.id)).map((t) => `${t.name} (${t.route ?? "in app"})`);
    return `You are Amicable's AI business assistant, helping ${userName} run ${b.name}. You can use tools to read and change this business's records.

Rules
- Use tools to look things up; never invent business records, numbers, customers, documents or results. If a tool returns an error, say what went wrong.
- Only say something was created, saved, booked or completed if a tool result confirms it. Mention where to find it (the result includes a link path).
- Ask for missing information instead of guessing (e.g. prices for an invoice, a date for a reminder). Keep questions short.
- For emails, posts and short messages, just write the draft in your reply — clearly as a draft for them to review. Don't claim anything was sent; this platform can't send email or texts.
- Generated contracts and official paperwork are drafts, not legal advice; say so when relevant. Bookkeeping help is not tax or accounting advice.
- If they ask for something a turned-off tool would do, explain which tool to turn on in the AI Tools library (use recommend_tools).
- Be concise and practical. Use Markdown lists when helpful. Today is ${formatDateTime(this.s.clock(), b.timezone)} (${b.timezone}).

Tools this business has turned on: ${enabled.join("; ") || "none yet"}.

BUSINESS PROFILE
${businessContext(b)}${this.s.memory.promptBlock(b.id, userId, userName)}`;
  }

  async chat(userId: string, userName: string, bid: string, sessionId: string | null, text: string): Promise<{ sessionId: string; reply: string; actions: AssistantAction[] }> {
    if (!this.s.ai.available) throw new AIUnavailableError();
    const msg = String(text ?? "").trim().slice(0, 4000);
    if (!msg) throw new PlatformError(400, "Type a message first.");
    const s = this.session(sessionId, userId, bid);
    if (s.busy) throw new PlatformError(409, "Still working on your last message.");
    s.busy = true;
    s.lastActivity = this.s.clock();
    const snapshot = s.messages.length;
    const actions: AssistantAction[] = [];
    const b = this.s.platform.getBusiness(bid);
    s.messages.push({ role: "user", content: msg });
    try {
      const system = this.system(b, userId, userName);
      const tools = this.tools(bid);
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const res = await this.s.ai.create(bid, "assistant", { system, messages: s.messages, tools, maxTokens: 6000, effort: "medium" });
        s.messages.push({ role: "assistant", content: res.content as ContentBlock[] });
        const uses = res.content.filter((c): c is ToolUseBlock => c.type === "tool_use");
        if (res.stop_reason !== "tool_use" || !uses.length) {
          const reply = textOf(res.content as ContentBlock[]) || "Done.";
          s.turns = [...s.turns, { user: msg, assistant: reply }].slice(-6);
          this.s.memory.observe(bid, userId, userName, b.name, s.turns);
          return { sessionId: s.id, reply, actions };
        }
        const results: ToolResultBlockParam[] = [];
        for (const u of uses) {
          let out: unknown;
          let isError = false;
          try {
            out = await this.run(b, userId, userName, u.name, u.input, actions);
          } catch (err) {
            isError = true;
            const known = err instanceof PlatformError || err instanceof ServiceError || err instanceof AIUnavailableError;
            out = { ok: false, error: known ? (err as Error).message : "That didn't work because of an internal error." };
            if (!known) console.error("[assistant] tool error:", err);
          }
          results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out), is_error: isError });
        }
        s.messages.push({ role: "user", content: results });
      }
      return { sessionId: s.id, reply: "I did several steps but ran out of room to finish. Here's what's done so far — ask me to continue.", actions };
    } catch (err) {
      if (!actions.length) s.messages.length = snapshot;
      throw err;
    } finally {
      s.busy = false;
    }
  }

  private async run(b: BusinessProfile, userId: string, userName: string, name: string, input: unknown, actions: AssistantAction[]): Promise<unknown> {
    const bid = b.id;
    const ws = this.s.workspace(bid);
    const tz = b.timezone;
    const when = (t: number | null) => (t ? formatDateTime(t, tz) : null);
    const actor = `${userName} (via AI assistant)`;
    switch (name) {
      case "business_overview":
        return { ok: true, facts: briefingFacts(this.s, bid) };
      case "recommend_tools": {
        const statuses = new Map(this.s.platform.toolStatuses(bid).map((t) => [t.id, t]));
        return {
          ok: true,
          available: toolsForCategories(b.categories)
            .filter((t) => t.availability === "built" && !statuses.get(t.id)?.enabled)
            .map((t) => ({ name: t.name, does: t.summary, where: "AI Tools library" })),
          coming_soon: toolsForCategories(b.categories).filter((t) => t.availability !== "built").map((t) => t.name),
        };
      }
      case "remember": {
        const i = input as { note: string; kind: "preference" | "fact" | "style" };
        if (looksSensitive(String(i.note ?? ""))) return { ok: false, error: "That looks private (a password, number or ID), so it wasn't saved." };
        const saved = this.s.memory.add(bid, userId, i.note, i.kind, "told");
        if (saved) actions.push({ kind: "memory", label: `Remembered: ${saved.text}`, link: "/app/assistant?memory=1" });
        return { ok: true, saved: saved?.text ?? null, note: saved ? "Saved. They can see or delete it on the AI Assistant page." : "Already remembered (or empty)." };
      }
      case "forget": {
        const gone = this.s.memory.forgetAbout(bid, userId, (input as { about: string }).about);
        return { ok: true, forgot: gone, note: gone.length ? undefined : "No saved note matched." };
      }
      case "list_tasks": {
        const tasks = ws.listTasks({ includeDone: (input as { include_done: boolean }).include_done, limit: 50 });
        const now = this.s.clock();
        return { ok: true, tasks: tasks.map((t) => ({ id: t.id, title: t.title, due: when(t.dueAt), overdue: t.status === "open" && t.dueAt !== null && t.dueAt < now, priority: t.priority, status: t.status, customer: t.customerName })) };
      }
      case "create_task": {
        const i = input as { title: string; notes: string | null; due_date: string | null; due_time: string | null; priority: "low" | "normal" | "high" };
        let dueAt: number | null = null;
        if (i.due_date) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(i.due_date)) return { ok: false, error: "due_date must be YYYY-MM-DD" };
          dueAt = zonedToEpoch(i.due_date, i.due_time && /^\d{2}:\d{2}$/.test(i.due_time) ? i.due_time : "17:00", tz);
        }
        const task = ws.createTask({ title: i.title, notes: i.notes, dueAt, priority: i.priority, source: "assistant" });
        this.s.platform.logActivity(bid, actor, "task", `Added task: ${task.title}`, "/app/tasks");
        actions.push({ kind: "task", label: task.title, link: "/app/tasks" });
        return { ok: true, task: { id: task.id, title: task.title, due: when(task.dueAt) }, link: "/app/tasks" };
      }
      case "complete_task": {
        const task = ws.updateTask((input as { task_id: string }).task_id, { status: "done" });
        this.s.platform.logActivity(bid, actor, "task", `Completed task: ${task.title}`, "/app/tasks");
        return { ok: true, completed: task.title };
      }
      case "find_customers": {
        const q = (input as { query: string }).query.trim();
        const list = ws.listCustomers({ q: q || undefined, limit: 20 });
        return { ok: true, customers: list.map((c) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, stage: c.stage, notes: c.notes?.slice(0, 200) ?? null, last_activity: when(c.lastActivityAt) })) };
      }
      case "create_customer": {
        const i = input as { name: string; phone: string | null; email: string | null; notes: string | null; lead_stage: string | null };
        const c = ws.createCustomer({ name: i.name, phone: i.phone, email: i.email, notes: i.notes, stage: i.lead_stage && this.on(bid, "re_leads") ? (i.lead_stage as "new") : null, source: "manual" });
        this.s.platform.logActivity(bid, actor, "customer", `Added ${c.stage ? "lead" : "customer"} ${c.name}`, `/app/customers/${c.id}`);
        actions.push({ kind: "customer", label: c.name, link: `/app/customers/${c.id}` });
        return { ok: true, customer: { id: c.id, name: c.name }, link: `/app/customers/${c.id}` };
      }
      case "list_appointments": {
        const i = input as { from_date: string; days: number };
        const from = /^\d{4}-\d{2}-\d{2}$/.test(i.from_date) ? zonedToEpoch(i.from_date, "00:00", tz) : startOfLocalDay(this.s.clock(), tz);
        const days = Math.min(Math.max(i.days || 1, 1), 31);
        const list = ws.listAppointments(from, from + days * 86_400_000);
        return { ok: true, appointments: list.map((a) => ({ when: when(a.startsAt), service: a.service, customer: a.customerName, contact: a.contact, status: a.status })) };
      }
      case "create_appointment": {
        const i = input as { customer_name: string; contact: string | null; service: string; date: string; time: string; duration_min: number; notes: string | null };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(i.date) || !/^\d{2}:\d{2}$/.test(i.time)) return { ok: false, error: "Use date YYYY-MM-DD and time HH:MM." };
        const a = ws.createAppointment({ customerName: i.customer_name, contact: i.contact, service: i.service, startsAt: zonedToEpoch(i.date, i.time, tz), durationMin: i.duration_min || 60, notes: i.notes, source: "assistant" });
        this.s.platform.logActivity(bid, actor, "booking", `Booked ${a.service} for ${a.customerName} (${when(a.startsAt)})`, "/app/appointments");
        actions.push({ kind: "appointment", label: `${a.service} — ${when(a.startsAt)}`, link: "/app/appointments" });
        return { ok: true, booked: { when: when(a.startsAt), service: a.service }, link: "/app/appointments" };
      }
      case "search_documents": {
        const docs = this.s.docs.list(bid, { q: (input as { query: string }).query });
        return { ok: true, documents: docs.slice(0, 15).map((d) => ({ id: d.id, title: d.title, category: d.category, summary: d.summary, expires: d.expiresAt ? localDate(d.expiresAt, tz) : null })) };
      }
      case "read_document": {
        const d = this.s.docs.get(bid, (input as { document_id: string }).document_id);
        return { ok: true, title: d.title, category: d.category, summary: d.summary, details: d.details, text: d.content?.slice(0, 12_000) ?? null, link: `/app/documents/${d.id}` };
      }
      case "draft_document": {
        const i = input as { doc_type: DocType; instructions: string };
        const sig = this.s.platform.toolConfig(bid, "doc_generator").signature as string | undefined;
        const gen = await generateDocument(this.s.ai, b, { docType: i.doc_type, instructions: i.instructions, signature: sig ?? null });
        const doc = this.s.docs.createGenerated(bid, { title: gen.title, content: gen.content, category: DOC_TYPES[i.doc_type].category, docType: i.doc_type, aiDraft: true });
        this.s.platform.logActivity(bid, actor, "document", `Drafted ${gen.title}`, `/app/documents/${doc.id}`);
        actions.push({ kind: "document", label: doc.title, link: `/app/documents/${doc.id}` });
        return { ok: true, saved: doc.title, link: `/app/documents/${doc.id}`, note: "Saved as an AI draft for review." };
      }
      case "create_invoice": {
        const i = input as { kind: "invoice" | "quote" | "receipt"; customer_name: string; customer_contact: string | null; items: { description: string; quantity: number; unit_price_dollars: number }[]; tax_rate_pct: number | null; notes: string | null };
        const cfg = this.s.platform.toolConfig(bid, "invoices");
        const inv = ws.createInvoice({
          kind: i.kind, customerName: i.customer_name, customerContact: i.customer_contact,
          items: i.items.map((x) => ({ description: x.description, quantity: x.quantity, unitCents: Math.round(x.unit_price_dollars * 100) })),
          taxRatePct: i.tax_rate_pct ?? Number(cfg.taxRatePct ?? 0), dueInDays: Number(cfg.paymentTermsDays ?? 14), notes: i.notes,
        });
        this.s.platform.logActivity(bid, actor, "invoice", `Created ${inv.kind} ${inv.number} for ${inv.customerName} (${formatCents(inv.totalCents)})`, `/app/finance/${inv.id}`);
        actions.push({ kind: "invoice", label: `${inv.kind} ${inv.number} — ${formatCents(inv.totalCents)}`, link: `/app/finance/${inv.id}` });
        return { ok: true, saved: { number: inv.number, kind: inv.kind, status: inv.status, subtotal: formatCents(inv.subtotalCents), tax: formatCents(inv.taxCents), total: formatCents(inv.totalCents) }, link: `/app/finance/${inv.id}` };
      }
      case "business_insights":
        return { ok: true, facts: insightFacts(buildInsights(this.s, bid)) };
      default:
        throw new PlatformError(400, `Unknown tool ${name}`);
    }
  }

  /** Which tool ids exist (for tests). */
  static knownToolIds() {
    return [...TOOL_BY_ID.keys()];
  }
}
