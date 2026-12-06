// Everyday business tools, all scoped to the business in the URL (membership checked
// in the /api/b/:bid preHandler) and gated on the tool being turned on.
import fs from "node:fs";
import type {} from "@fastify/multipart";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Services } from "../services";
import { DOC_CATEGORIES, EXPENSE_CATEGORIES, LEAD_STAGES } from "../../shared/platform";
import { ctx, epoch, HttpError, limiter, optText, parse, requireRole, requireTool } from "../http";
import { buildInsights, insightFacts } from "../insights";
import {
  DOC_TYPES, MARKETING_FORMATS, generateDocument, suggestExpenseCategory, writeEmail, writeInsightAdvice,
  writeListingDescription, writeMarketing, writeUpsell,
} from "../ai/writers";
import { formatCents } from "../../shared/pricing";
import { CONTACT_KINDS } from "../contacts";
import { SIZES } from "../../shared/menu";

type P<T = object> = { Params: { bid: string } & T };

export function workspaceRoutes(app: FastifyInstance, s: Services) {
  const aiLimit = limiter(30, 60_000);
  const uploadLimit = limiter(40, 10 * 60_000);
  const ws = (req: FastifyRequest) => s.workspace(ctx(req).business.id);
  const actor = (req: FastifyRequest) => ctx(req).user.name;
  const log = (req: FastifyRequest, kind: string, summary: string, link: string | null = null) =>
    s.platform.logActivity(ctx(req).business.id, actor(req), kind, summary, link);

  // ---------- customers & leads ----------

  const customerFields = {
    name: z.string().trim().min(1).max(100),
    email: optText(120),
    phone: optText(30),
    notes: optText(4000),
    tags: z.array(z.string().max(30)).max(20).optional(),
    stage: z.enum(LEAD_STAGES).nullish(),
    leadType: optText(30),
    marketingOptIn: z.boolean().optional(),
  };

  app.get<P & { Querystring: { q?: string; leads?: string } }>("/api/b/:bid/customers", async (req) => {
    requireTool(s, req, "customers", "re_leads");
    return ws(req).listCustomers({ q: req.query.q?.slice(0, 100), leadsOnly: req.query.leads === "1", limit: 500 });
  });

  app.post("/api/b/:bid/customers", async (req, reply) => {
    requireTool(s, req, "customers", "re_leads");
    const body = parse(z.object(customerFields), req.body);
    const c = ws(req).createCustomer({ ...body, source: "manual" });
    log(req, "customer", `Added ${c.stage ? "lead" : "customer"} ${c.name}`, `/app/customers/${c.id}`);
    return reply.status(201).send(c);
  });

  app.get<P<{ id: string }>>("/api/b/:bid/customers/:id", async (req) => {
    requireTool(s, req, "customers", "re_leads");
    const w = ws(req);
    return { customer: w.getCustomer(req.params.id), history: w.customerHistory(req.params.id) };
  });

  app.put<P<{ id: string }>>("/api/b/:bid/customers/:id", async (req) => {
    requireTool(s, req, "customers", "re_leads");
    const body = parse(z.object(customerFields).partial(), req.body);
    const before = ws(req).getCustomer(req.params.id);
    const c = ws(req).updateCustomer(req.params.id, body);
    if (body.stage !== undefined && body.stage !== before.stage) log(req, "lead", `Moved ${c.name} to ${c.stage ?? "no stage"}`, `/app/customers/${c.id}`);
    return c;
  });

  app.delete<P<{ id: string }>>("/api/b/:bid/customers/:id", async (req) => {
    requireTool(s, req, "customers", "re_leads");
    requireRole(req, "manager");
    const c = ws(req).getCustomer(req.params.id);
    ws(req).deleteCustomer(req.params.id);
    log(req, "customer", `Deleted customer ${c.name}`);
    return { ok: true };
  });

  // ---------- tasks ----------

  const taskFields = {
    title: z.string().trim().min(1).max(200),
    notes: optText(4000),
    dueAt: epoch.nullish(),
    priority: z.enum(["low", "normal", "high"]).optional(),
    customerId: z.string().max(80).nullish(),
  };

  app.get<P & { Querystring: { done?: string; customerId?: string } }>("/api/b/:bid/tasks", async (req) => {
    requireTool(s, req, "tasks");
    return ws(req).listTasks({ includeDone: req.query.done === "1", customerId: req.query.customerId, limit: 300 });
  });

  app.post("/api/b/:bid/tasks", async (req, reply) => {
    requireTool(s, req, "tasks");
    const body = parse(z.object(taskFields), req.body);
    if (body.customerId) ws(req).getCustomer(body.customerId); // must belong to this business
    const t = ws(req).createTask({ ...body, source: "manual", createdBy: ctx(req).user.id });
    log(req, "task", `Added task: ${t.title}`, "/app/tasks");
    return reply.status(201).send(t);
  });

  app.put<P<{ id: string }>>("/api/b/:bid/tasks/:id", async (req) => {
    requireTool(s, req, "tasks");
    const body = parse(z.object({ ...taskFields, status: z.enum(["open", "done"]) }).partial().omit({ customerId: true }), req.body);
    const t = ws(req).updateTask(req.params.id, body);
    if (body.status === "done") log(req, "task", `Completed: ${t.title}`, "/app/tasks");
    return t;
  });

  app.delete<P<{ id: string }>>("/api/b/:bid/tasks/:id", async (req) => {
    requireTool(s, req, "tasks");
    ws(req).deleteTask(req.params.id);
    return { ok: true };
  });

  // ---------- appointments ----------

  app.get<P & { Querystring: { from?: string; to?: string } }>("/api/b/:bid/appointments", async (req) => {
    requireTool(s, req, "appointments");
    const now = s.clock();
    const from = Number(req.query.from) || now - 86_400_000;
    const to = Number(req.query.to) || from + 14 * 86_400_000;
    if (to - from > 92 * 86_400_000) throw new HttpError(400, "Pick a range of at most 3 months.");
    return ws(req).listAppointments(from, to, true);
  });

  app.get<P & { Querystring: { date?: string; duration?: string } }>("/api/b/:bid/appointments/slots", async (req) => {
    requireTool(s, req, "appointments");
    const date = req.query.date ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "Pick a date.");
    const cfg = s.platform.toolConfig(ctx(req).business.id, "appointments");
    const duration = Math.min(Math.max(Number(req.query.duration) || Number(cfg.durationMin) || 60, 5), 480);
    return { date, durationMin: duration, slots: ws(req).availableSlots(date, duration, ctx(req).business.hours) };
  });

  app.post("/api/b/:bid/appointments", async (req, reply) => {
    requireTool(s, req, "appointments");
    const body = parse(
      z.object({
        customerName: z.string().trim().min(1).max(100), contact: optText(120), customerId: z.string().max(80).nullish(),
        service: z.string().trim().min(1).max(120), startsAt: epoch, durationMin: z.number().int().min(5).max(480), notes: optText(2000),
      }),
      req.body,
    );
    if (body.customerId) ws(req).getCustomer(body.customerId);
    const a = ws(req).createAppointment({ ...body, source: "manual" });
    log(req, "booking", `Booked ${a.service} for ${a.customerName}`, "/app/appointments");
    return reply.status(201).send(a);
  });

  app.put<P<{ id: string }>>("/api/b/:bid/appointments/:id", async (req) => {
    requireTool(s, req, "appointments");
    const body = parse(
      z.object({ status: z.enum(["booked", "completed", "cancelled", "no_show"]), startsAt: epoch, durationMin: z.number().int().min(5).max(480), notes: optText(2000) }).partial(),
      req.body,
    );
    return ws(req).updateAppointment(req.params.id, body);
  });

  // ---------- inbox (customer conversations) ----------

  const inboxTools = ["inbox", "web_chat", "ai_receptionist"];

  app.get<P & { Querystring: { status?: string } }>("/api/b/:bid/conversations", async (req) => {
    requireTool(s, req, ...inboxTools);
    const status = ["open", "needs_reply", "resolved"].includes(req.query.status ?? "") ? (req.query.status as "open") : undefined;
    return ws(req).listConversations({ status, limit: 200 });
  });

  app.get<P<{ id: string }>>("/api/b/:bid/conversations/:id", async (req) => {
    requireTool(s, req, ...inboxTools);
    return ws(req).getConversation(req.params.id);
  });

  app.put<P<{ id: string }>>("/api/b/:bid/conversations/:id", async (req) => {
    requireTool(s, req, ...inboxTools);
    const body = parse(z.object({ status: z.enum(["open", "needs_reply", "resolved"]) }), req.body);
    return ws(req).updateConversation(req.params.id, body);
  });

  // Staff record the reply they sent themselves (this platform can't send email/SMS yet).
  app.post<P<{ id: string }>>("/api/b/:bid/conversations/:id/notes", async (req) => {
    requireTool(s, req, ...inboxTools);
    const { content, resolve } = parse(z.object({ content: z.string().trim().min(1).max(4000), resolve: z.boolean().optional() }), req.body);
    const w = ws(req);
    w.getConversation(req.params.id);
    w.addMessage(req.params.id, "staff", content);
    if (resolve) w.updateConversation(req.params.id, { status: "resolved" });
    return w.getConversation(req.params.id);
  });

  app.post<P<{ id: string }>>("/api/b/:bid/conversations/:id/draft-reply", async (req) => {
    requireTool(s, req, ...inboxTools);
    requireTool(s, req, "email_assistant");
    aiLimit(req, "write");
    const conv = ws(req).getConversation(req.params.id);
    const transcript = (conv.messages ?? []).slice(-20).map((m) => `${m.role}: ${m.content}`).join("\n");
    const tone = String(s.platform.toolConfig(ctx(req).business.id, "email_assistant").tone ?? "friendly and professional");
    const text = await writeEmail(s.ai, ctx(req).business, {
      purpose: "reply to a customer", tone, recipient: conv.customerName,
      context: `${conv.summary ? `What they need: ${conv.summary}\n` : ""}Conversation so far:\n${transcript}`,
    });
    return { text };
  });

  // ---------- documents ----------

  const docTools = ["documents", "doc_generator", "form_assistant"];

  app.get<P & { Querystring: { q?: string; category?: string } }>("/api/b/:bid/documents", async (req) => {
    requireTool(s, req, ...docTools);
    return s.docs.list(ctx(req).business.id, { q: req.query.q, category: req.query.category });
  });

  app.post("/api/b/:bid/documents/upload", async (req, reply) => {
    requireTool(s, req, "documents", "form_assistant");
    uploadLimit(req, "upload");
    const file = await req.file();
    if (!file) throw new HttpError(400, "Choose a file to upload.");
    const buffer = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, "Files can be up to 10 MB.");
    const category = typeof (file.fields.category as { value?: unknown } | undefined)?.value === "string" ? String((file.fields.category as { value: string }).value) : null;
    const doc = await s.docs.upload(ctx(req).business.id, { filename: file.filename, buffer }, { category, createdBy: ctx(req).user.id });
    log(req, "document", `Uploaded ${doc.title}`, `/app/documents/${doc.id}`);
    return reply.status(201).send(doc);
  });

  app.post<P<{ id: string }>>("/api/b/:bid/documents/:id/analyze", async (req) => {
    const { mode } = parse(z.object({ mode: z.enum(["document", "form"]).optional() }), req.body);
    requireTool(s, req, mode === "form" ? "form_assistant" : "documents");
    aiLimit(req, "analyze");
    const doc = await s.docs.analyze(ctx(req).business, req.params.id, mode ?? "document");
    log(req, "document", `AI read ${doc.title}`, `/app/documents/${doc.id}`);
    if (doc.expiresAt) {
      s.platform.notify(ctx(req).business.id, "document", `${doc.title} has an expiration date`, `Expires ${new Date(doc.expiresAt).toISOString().slice(0, 10)}`, `/app/documents/${doc.id}`);
    }
    return doc;
  });

  app.post("/api/b/:bid/documents/generate", async (req, reply) => {
    requireTool(s, req, "doc_generator");
    aiLimit(req, "generate");
    const body = parse(z.object({ docType: z.enum(Object.keys(DOC_TYPES) as [keyof typeof DOC_TYPES]), instructions: z.string().trim().min(5).max(6000) }), req.body);
    const c = ctx(req);
    const sig = s.platform.toolConfig(c.business.id, "doc_generator").signature;
    const gen = await generateDocument(s.ai, c.business, { ...body, signature: typeof sig === "string" ? sig : null });
    const doc = s.docs.createGenerated(c.business.id, { title: gen.title, content: gen.content, category: DOC_TYPES[body.docType].category, docType: body.docType, aiDraft: true, createdBy: c.user.id });
    log(req, "document", `Drafted ${doc.title}`, `/app/documents/${doc.id}`);
    return reply.status(201).send(doc);
  });

  app.post("/api/b/:bid/documents/note", async (req, reply) => {
    requireTool(s, req, ...docTools);
    const body = parse(z.object({ title: z.string().trim().min(1).max(160), content: z.string().max(200_000), category: z.enum(DOC_CATEGORIES as [string, ...string[]]) }), req.body);
    const doc = s.docs.createGenerated(ctx(req).business.id, { ...body, docType: "other", aiDraft: false, createdBy: ctx(req).user.id });
    log(req, "document", `Saved ${doc.title}`, `/app/documents/${doc.id}`);
    return reply.status(201).send(doc);
  });

  app.get<P<{ id: string }>>("/api/b/:bid/documents/:id", async (req) => {
    requireTool(s, req, ...docTools);
    return s.docs.get(ctx(req).business.id, req.params.id);
  });

  app.put<P<{ id: string }>>("/api/b/:bid/documents/:id", async (req) => {
    requireTool(s, req, ...docTools);
    const body = parse(
      z.object({ title: z.string().max(160), category: z.string().max(40), content: z.string().max(200_000), expiresAt: epoch.nullable() }).partial(),
      req.body,
    );
    return s.docs.update(ctx(req).business.id, req.params.id, body);
  });

  app.delete<P<{ id: string }>>("/api/b/:bid/documents/:id", async (req) => {
    requireTool(s, req, ...docTools);
    requireRole(req, "manager");
    const d = s.docs.get(ctx(req).business.id, req.params.id);
    s.docs.remove(ctx(req).business.id, req.params.id);
    log(req, "document", `Deleted ${d.title}`);
    return { ok: true };
  });

  app.get<P<{ id: string }>>("/api/b/:bid/documents/:id/file", async (req, reply) => {
    requireTool(s, req, ...docTools);
    const f = s.docs.file(ctx(req).business.id, req.params.id);
    reply.header("Content-Disposition", `attachment; filename="${f.downloadName.replace(/"/g, "")}"`);
    reply.header("Content-Security-Policy", "default-src 'none'; sandbox");
    return reply.type(f.mime).send(fs.createReadStream(f.path));
  });

  // ---------- team & suppliers ----------

  const contactBody = z.object({
    kind: z.enum(CONTACT_KINDS as [string, ...string[]]), name: z.string().trim().min(1).max(80),
    role: optText(80), phone: optText(30), email: optText(120), notes: optText(1000),
  });

  app.get<{ Querystring: { kind?: string; q?: string } }>("/api/b/:bid/contacts", async (req) => {
    const kind = CONTACT_KINDS.find((k) => k === req.query.kind);
    return s.contacts.list(ctx(req).business.id, { kind, q: req.query.q });
  });

  app.post("/api/b/:bid/contacts", async (req, reply) => {
    requireRole(req, "manager");
    const body = parse(contactBody, req.body) as Parameters<typeof s.contacts.create>[1];
    const c = s.contacts.create(ctx(req).business.id, body);
    s.platform.logActivity(ctx(req).business.id, ctx(req).user.name, "contact", `Added ${c.name} (${c.kind})`, "/app/settings#contacts");
    return reply.status(201).send(c);
  });

  app.put<P<{ id: string }>>("/api/b/:bid/contacts/:id", async (req) => {
    requireRole(req, "manager");
    const body = parse(contactBody.partial(), req.body) as Parameters<typeof s.contacts.update>[2];
    return s.contacts.update(ctx(req).business.id, req.params.id, body);
  });

  app.delete<P<{ id: string }>>("/api/b/:bid/contacts/:id", async (req) => {
    requireRole(req, "manager");
    s.contacts.remove(ctx(req).business.id, req.params.id);
    return { ok: true };
  });

  // ---------- emails sent and calls placed by Amicable ----------

  app.get<{ Querystring: { channel?: string } }>("/api/b/:bid/outbound", async (req) => {
    const channel = req.query.channel === "email" || req.query.channel === "call" ? req.query.channel : undefined;
    return {
      entries: s.outbound.list(ctx(req).business.id, { channel, limit: 100 }),
      emailConnected: s.mailer.configured, callsConnected: s.caller.configured, callStatusUpdates: !!s.caller.publicUrl,
    };
  });

  // Twilio reports call progress here (StatusCallback). Not a signed-in person, so the signature
  // decides: only requests signed with our Twilio auth token for this exact URL are accepted.
  app.post<P<{}>>("/api/b/:bid/hooks/twilio/call-status", async (req, reply) => {
    const params = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, string>;
    const url = `${s.caller.publicUrl ?? ""}${req.url}`;
    if (!s.caller.publicUrl || !s.caller.verify(url, params, req.headers["x-twilio-signature"] as string | undefined)) {
      return reply.status(403).send({ error: "Bad signature." });
    }
    const bid = (req.params as { bid: string }).bid;
    const dur = params.CallDuration !== undefined ? Number(params.CallDuration) : null;
    const e = s.outbound.callStatus(bid, String(params.CallSid ?? ""), String(params.CallStatus ?? ""), dur);
    if (e && ["busy", "no-answer", "failed", "canceled"].includes(e.status)) {
      s.platform.logActivity(bid, "Phone", "call", `Call to ${e.toName ?? e.to} ended: ${e.status}`, "/app/settings#calls");
    }
    return reply.status(204).send();
  });

  // Twilio fetches a call's message here, spoken in Amicable's voice. Only links Amicable made
  // work (signed with the Twilio token), so nobody else can make it speak.
  app.get<P<{}> & { Querystring: { m?: string; s?: string } }>("/api/b/:bid/hooks/twilio/say", async (req, reply) => {
    const text = s.caller.checkAudio(req.query.m ?? "", req.query.s ?? "");
    if (!text) return reply.status(403).send({ error: "Bad link." });
    const bid = (req.params as { bid: string }).bid;
    const out = await s.voice.speak(bid, text).catch(() => null);
    if (!out) return reply.status(503).send({ error: "The voice isn't available." });
    return reply.header("Content-Type", out.type).header("Cache-Control", "public, max-age=3600").send(out.audio);
  });

  // ---------- AI writing tools ----------

  app.post("/api/b/:bid/write/marketing", async (req) => {
    requireTool(s, req, "marketing");
    aiLimit(req, "write");
    const body = parse(z.object({ format: z.enum(MARKETING_FORMATS), goal: z.string().trim().min(3).max(3000), channel: optText(60), useData: z.boolean().optional() }), req.body);
    const notes = body.useData ? insightFacts(buildInsights(s, ctx(req).business.id)).map((x) => `Recorded data: ${x}`) : [];
    return { text: await writeMarketing(s.ai, ctx(req).business, body, notes) };
  });

  app.post("/api/b/:bid/write/upsell", async (req) => {
    requireTool(s, req, "upsell");
    aiLimit(req, "write");
    const { focus } = parse(z.object({ focus: z.string().max(500).optional() }), req.body);
    const bid = ctx(req).business.id;
    let catalog = "";
    const menu = s.platform.isEnabled(bid, "menu") ? s.orders(bid).getMenuOrNull() : null;
    if (menu) {
      catalog = menu.items
        .map((i) => `${i.name} (${i.kind}) — ${i.kind === "pizza" ? SIZES.map((z) => formatCents(i.priceCents[z])).join("/") : formatCents(i.priceCents)}`)
        .join("\n");
    } else if (s.platform.isEnabled(bid, "appointments")) {
      catalog = String(s.platform.toolConfig(bid, "appointments").services ?? "");
    }
    return { text: await writeUpsell(s.ai, ctx(req).business, { focus: focus ?? "" }, catalog, insightFacts(buildInsights(s, bid))) };
  });

  // ---------- finance ----------

  const itemSchema = z.object({ description: z.string().trim().min(1).max(200), quantity: z.number().positive().max(100_000), unitCents: z.number().int().min(0).max(100_000_000) });

  app.get<P & { Querystring: { kind?: string } }>("/api/b/:bid/invoices", async (req) => {
    requireTool(s, req, "invoices");
    const kind = ["invoice", "quote", "receipt"].includes(req.query.kind ?? "") ? (req.query.kind as "invoice") : undefined;
    return ws(req).listInvoices({ kind });
  });

  app.post("/api/b/:bid/invoices", async (req, reply) => {
    requireTool(s, req, "invoices");
    const body = parse(
      z.object({
        kind: z.enum(["invoice", "quote", "receipt"]), customerName: z.string().trim().min(1).max(100), customerContact: optText(120),
        customerId: z.string().max(80).nullish(), items: z.array(itemSchema).min(1).max(50), taxRatePct: z.number().min(0).max(30).nullish(),
        dueInDays: z.number().int().min(0).max(365).nullish(), notes: optText(2000),
      }),
      req.body,
    );
    if (body.customerId) ws(req).getCustomer(body.customerId);
    const cfg = s.platform.toolConfig(ctx(req).business.id, "invoices");
    const inv = ws(req).createInvoice({
      ...body, taxRatePct: body.taxRatePct ?? Number(cfg.taxRatePct ?? 0),
      dueInDays: body.dueInDays ?? Number(cfg.paymentTermsDays ?? 14),
      notes: body.notes ?? (body.kind === "invoice" && cfg.paymentInstructions ? String(cfg.paymentInstructions) : null),
    });
    log(req, "invoice", `Created ${inv.kind} ${inv.number} for ${inv.customerName} (${formatCents(inv.totalCents)})`, `/app/finance/${inv.id}`);
    return reply.status(201).send(inv);
  });

  app.get<P<{ id: string }>>("/api/b/:bid/invoices/:id", async (req) => {
    requireTool(s, req, "invoices");
    return ws(req).getInvoice(req.params.id);
  });

  app.post<P<{ id: string }>>("/api/b/:bid/invoices/:id/status", async (req) => {
    requireTool(s, req, "invoices");
    const { status } = parse(z.object({ status: z.enum(["draft", "sent", "paid", "void", "accepted", "declined"]) }), req.body);
    const inv = ws(req).setInvoiceStatus(req.params.id, status);
    log(req, "invoice", `Marked ${inv.kind} ${inv.number} as ${status}`, `/app/finance/${inv.id}`);
    return inv;
  });

  app.post<P<{ id: string }>>("/api/b/:bid/invoices/:id/convert", async (req) => {
    requireTool(s, req, "invoices");
    const cfg = s.platform.toolConfig(ctx(req).business.id, "invoices");
    const inv = ws(req).invoiceFromQuote(req.params.id, Number(cfg.paymentTermsDays ?? 14));
    log(req, "invoice", `Turned a quote into invoice ${inv.number}`, `/app/finance/${inv.id}`);
    return inv;
  });

  app.get("/api/b/:bid/expenses", async (req) => {
    requireTool(s, req, "expenses");
    return ws(req).listExpenses();
  });

  app.post("/api/b/:bid/expenses", async (req, reply) => {
    requireTool(s, req, "expenses");
    const body = parse(
      z.object({ spentAt: epoch, amountCents: z.number().int().min(1).max(100_000_000), vendor: optText(120), description: optText(500), category: z.enum(EXPENSE_CATEGORIES as [string, ...string[]]) }),
      req.body,
    );
    const e = ws(req).createExpense(body);
    log(req, "expense", `Recorded ${formatCents(e.amountCents)} expense${e.vendor ? ` (${e.vendor})` : ""}`, "/app/finance");
    return reply.status(201).send(e);
  });

  app.delete<P<{ id: string }>>("/api/b/:bid/expenses/:id", async (req) => {
    requireTool(s, req, "expenses");
    ws(req).deleteExpense(req.params.id);
    return { ok: true };
  });

  app.post("/api/b/:bid/expenses/suggest", async (req) => {
    requireTool(s, req, "expenses");
    aiLimit(req, "expense");
    const { text } = parse(z.object({ text: z.string().trim().min(2).max(2000) }), req.body);
    return suggestExpenseCategory(s.ai, ctx(req).business.id, text);
  });

  app.get("/api/b/:bid/finance/summary", async (req) => {
    requireTool(s, req, "invoices", "expenses");
    return ws(req).financeSummary(6);
  });

  // ---------- real estate listings ----------

  const listingFields = {
    address: z.string().trim().min(1).max(200), priceCents: z.number().int().min(0).max(100_000_000_000).nullish(),
    beds: z.number().min(0).max(100).nullish(), baths: z.number().min(0).max(100).nullish(), sqft: z.number().int().min(0).max(1_000_000).nullish(),
    features: optText(3000), description: optText(5000), status: z.enum(["coming_soon", "active", "pending", "sold", "off_market"]).optional(),
  };

  app.get("/api/b/:bid/listings", async (req) => {
    requireTool(s, req, "re_listings");
    return ws(req).listListings();
  });

  app.post("/api/b/:bid/listings", async (req, reply) => {
    requireTool(s, req, "re_listings");
    const body = parse(z.object(listingFields), req.body);
    const l = ws(req).saveListing(null, body);
    log(req, "listing", `Added listing ${l.address}`, "/app/listings");
    return reply.status(201).send(l);
  });

  app.put<P<{ id: string }>>("/api/b/:bid/listings/:id", async (req) => {
    requireTool(s, req, "re_listings");
    const body = parse(z.object(listingFields).partial(), req.body);
    return ws(req).saveListing(req.params.id, body);
  });

  app.delete<P<{ id: string }>>("/api/b/:bid/listings/:id", async (req) => {
    requireTool(s, req, "re_listings");
    requireRole(req, "manager");
    ws(req).deleteListing(req.params.id);
    return { ok: true };
  });

  app.post<P<{ id: string }>>("/api/b/:bid/listings/:id/describe", async (req) => {
    requireTool(s, req, "re_listings");
    aiLimit(req, "write");
    const { style } = parse(z.object({ style: z.string().max(100).optional() }), req.body);
    const l = ws(req).getListing(req.params.id);
    return { text: await writeListingDescription(s.ai, ctx(req).business, l, style || "warm and professional") };
  });

  // ---------- insights ----------

  app.get<P & { Querystring: { days?: string } }>("/api/b/:bid/insights", async (req) => {
    requireTool(s, req, "insights");
    const days = [7, 28, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 28;
    return buildInsights(s, ctx(req).business.id, days);
  });

  app.post("/api/b/:bid/insights/advice", async (req) => {
    requireTool(s, req, "insights");
    aiLimit(req, "advice");
    const i = buildInsights(s, ctx(req).business.id, 28);
    if (!i.hasData) return { text: null, reason: "There isn't enough recorded activity yet for data-based suggestions." };
    return { text: await writeInsightAdvice(s.ai, ctx(req).business, insightFacts(i).join("\n")) };
  });
}
