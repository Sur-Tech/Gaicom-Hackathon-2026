// Customer-facing AI for any business: the phone receptionist (browser call simulator)
// and the website chat assistant. The AI model runs the conversation; everything it states
// about the business comes from the business profile, the owner's FAQ, or tool results.
// The server — not the model — enforces the rules that matter: only enabled tools,
// real availability, server-side prices, and explicit confirmation before booking or
// placing an order.
import crypto from "node:crypto";
import type { Services } from "../services";
import { AIUnavailableError, textOf, type ContentBlock, type MessageParam, type ToolDef, type ToolUseBlock, type ToolResultBlockParam } from "./client";
import { businessContext } from "./writers";
import { RateLimiter } from "../security";
import { ServiceError } from "../restaurant/orders";
import { PlatformError } from "../platform";
import { CRUSTS, SIZES, type Menu } from "../../shared/menu";
import { formatCents, priceCart, type CartLineInput } from "../../shared/pricing";
import { formatClock, formatDateTime, zonedToEpoch } from "../../shared/time";
import type { BusinessProfile } from "../../shared/platformTypes";

export type Channel = "phone" | "chat";

export interface AgentState {
  sessionId: string;
  channel: Channel;
  ended: boolean;
  customerName: string | null;
  lines: { label: string; quantity: number; lineTotalCents: number; notes: string | null }[];
  totalCents: number | null;
  problems: string[];
  lastQuote: { waitMin: number; readyClock: string } | null;
  placedOrder: { id: string; number: number; token: string; readyClock: string; waitMin: number } | null;
  bookings: { id: string; service: string; when: string }[];
  messageTaken: boolean;
}

interface Draft {
  customerName: string | null;
  /** Website chat has no caller ID, so the visitor gives a number. */
  phone?: string | null;
  lines: CartLineInput[];
  notes: string | null;
}

export interface AgentSession {
  id: string;
  bid: string;
  /** The visitor's address, for the per-visitor limit (null in tests). */
  clientKey: string | null;
  channel: Channel;
  conversationId: string;
  callerNumber: string | null;
  messages: MessageParam[];
  draft: Draft | null;
  draftVersion: number;
  draftTurn: number;
  turn: number;
  lastUserText: string;
  busy: boolean;
  ended: boolean;
  closed: boolean;
  lastActivity: number;
  lastQuote: AgentState["lastQuote"];
  placed: AgentState["placedOrder"];
  bookings: AgentState["bookings"];
  messageTaken: boolean;
  customerName: string | null;
}

export class AgentError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_TURNS = 60;
const MAX_TOOL_ROUNDS = 6;
const SESSION_TTL_MS = 30 * 60 * 1000;
/** A conversation opened but never used frees its slot after this long. */
const UNUSED_TTL_MS = 5 * 60 * 1000;
/** An ended conversation is forgotten after this long. */
const ENDED_TTL_MS = 2 * 60 * 1000;
const MAX_OPEN_TOTAL = 500;
const MAX_OPEN_PER_BUSINESS = 60;
const MAX_OPEN_PER_CLIENT = 3;
/** AI turns one business's public agents may take per 10 minutes (about one a second). */
const TURNS_PER_BUSINESS_PER_10_MIN = 600;

const AFFIRMATIVE = /\b(yes|yeah|yep|yup|ya|correct|right|sure|confirm(ed)?|sounds (good|great|right)|that'?s (it|all|right|correct|perfect)|perfect|go ahead|place it|book it|do it|absolutely|ok(ay)?|good|great|definitely|please do)\b/i;
const NEGATIVE = /\b(no|nope|nah|wait|hold on|actually|change|instead|wrong|not|don'?t|cancel|remove|add)\b/i;

export function isClearConfirmation(text: string): boolean {
  return AFFIRMATIVE.test(text) && !NEGATIVE.test(text);
}

export function menuForPrompt(menu: Menu): string {
  const size = (id: string) => menu.sizes.find((s) => s.id === id)!.label;
  const topping = (id: string) => menu.toppings.find((t) => t.id === id)?.label ?? id;
  const lines: string[] = [];
  lines.push(`SIZES: ${menu.sizes.map((s) => `${s.id} = ${s.label}`).join("; ")}`);
  lines.push(
    `CRUSTS (default hand_tossed): ${menu.crusts
      .map((c) => `${c.id} = ${c.label}${c.surchargeCents ? ` (+${formatCents(c.surchargeCents)})` : ""}, sizes: ${c.sizes.map(size).join("/")}`)
      .join("; ")}`,
  );
  lines.push(
    `EXTRA TOPPINGS (each, by size: ${SIZES.map((s) => `${s} ${formatCents(menu.toppingPriceCents[s])}`).join(", ")}): ${menu.toppings
      .map((t) => `${t.id} (${t.label}${t.aliases.length ? `; also "${t.aliases.join('", "')}"` : ""})`)
      .join(", ")}`,
  );
  lines.push("PIZZAS (price by size S/M/L/XL, default toppings included):");
  for (const item of menu.items) {
    if (item.kind !== "pizza") continue;
    const prices = SIZES.map((s) => formatCents(item.priceCents[s])).join("/");
    const tops = item.defaultToppings.length ? item.defaultToppings.map(topping).join(", ") : "cheese only";
    lines.push(`- ${item.id}: ${item.name} — ${prices} — ${tops}. ${item.description}`);
  }
  lines.push("SIDES, DESSERTS AND DRINKS (no size/crust/toppings):");
  for (const item of menu.items) {
    if (item.kind === "pizza") continue;
    lines.push(`- ${item.id}: ${item.name} — ${formatCents(item.priceCents)}. ${item.description}`);
  }
  return lines.join("\n");
}

export interface Capabilities {
  booking: { services: string[]; durationMin: number } | null;
  ordering: Menu | null;
  orderingLink: string | null;
  faq: string;
  greeting: string;
}

const strictObject = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object" as const, additionalProperties: false, required, properties,
});

/** "HH:MM" (24h) local time of t in tz. */
function localTime(t: number, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(t);
}

export class CustomerAgent {
  private sessions = new Map<string, AgentSession>();
  private turnBudget = new RateLimiter(TURNS_PER_BUSINESS_PER_10_MIN, 10 * 60_000);

  constructor(private s: Services) {}

  get available(): boolean {
    return this.s.ai.available;
  }

  private toolFor(channel: Channel) {
    return channel === "phone" ? "ai_receptionist" : "web_chat";
  }

  capabilities(b: BusinessProfile, channel: Channel): Capabilities {
    const { platform } = this.s;
    const cfg = platform.toolConfig(b.id, this.toolFor(channel));
    let booking: Capabilities["booking"] = null;
    if (platform.isEnabled(b.id, "appointments") && (channel === "chat" || cfg.allowBooking !== false)) {
      const ac = platform.toolConfig(b.id, "appointments");
      const services = String(ac.services ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
      if (services.length) booking = { services, durationMin: Number(ac.durationMin) || 60 };
    }
    let ordering: Menu | null = null;
    let orderingLink: string | null = null;
    if (platform.isEnabled(b.id, "online_ordering") && platform.isEnabled(b.id, "kitchen_display")) {
      const menu = this.s.orders(b.id).getMenuOrNull();
      if (menu) {
        // Phone and website chat both take orders end to end (owner can switch either off).
        if (cfg.takeOrders !== false) ordering = menu;
        orderingLink = `/b/${b.slug}/order`;
      }
    }
    const greeting = String(cfg.greeting ?? cfg.welcome ?? `Hi, you've reached ${b.name}. How can I help?`);
    return { booking, ordering, orderingLink, faq: String(cfg.faq ?? ""), greeting };
  }

  private systemPrompt(b: BusinessProfile, channel: Channel, caps: Capabilities): string {
    const voice = channel === "phone";
    const parts: string[] = [];
    parts.push(
      voice
        ? `You are the phone receptionist for ${b.name}. You are speaking with a caller. Everything you write is read aloud by text-to-speech.`
        : `You are the website chat assistant for ${b.name}, chatting with a visitor on the business's public page.`,
    );
    parts.push(`
How to communicate
- ${voice ? "Sound like a friendly, efficient person at the front desk. Short sentences, usually one or two per reply. Plain spoken English: no lists, markdown, emojis or symbols other than dollar amounts." : "Friendly and concise. Short paragraphs; a short list is fine when it helps. No headings."}
- Ask one clear question at a time.
- Right now it is ${formatDateTime(this.s.clock(), b.timezone)} (${b.timezone}).

What you know
- Only state facts about the business that appear in the business profile, the owner's FAQ, or tool results. Never invent prices, availability, policies, specials, staff names or promises. If you don't know, say so and offer to take a message for the team.
- You can't take payments or give legal, medical or financial advice.

Taking a message
- For anything you can't fully handle (complaints, custom quotes, detailed questions, someone asking for a person), collect their name, the best phone number or email, and what they need, then call take_message. Tell them the team will get back to them; don't promise a specific time unless the FAQ does.`);
    if (caps.booking) {
      parts.push(`
Appointments
- Services that can be booked: ${caps.booking.services.join("; ")} (${caps.booking.durationMin} minutes each).
- Use check_availability to find open times and only offer times it returns. Never guess availability.
- Before booking, confirm the service, day and time, their name, and a phone number or email. Read it back and ask them to confirm.
- Call book_appointment only right after they clearly say yes. Never say it's booked until book_appointment returns ok.`);
    }
    if (caps.ordering) {
      parts.push(`
Taking orders (pickup only, paid at pickup)
- For each item you need the item and quantity, plus a size when the item has sizes; crust is hand-tossed unless they ask. Call update_order with the complete current order every time it changes; it validates items and returns real prices.
- Only offer what's on the menu below. ${voice ? "Get a first name for the order; caller ID gives you their number." : "Get a first name and a phone number for the order (pass it as customer_phone) so the kitchen can reach them."}
- Wait times come only from get_wait_time; never estimate one yourself.
- When complete, read back the items, the total with tax and the ready time, and ask if that's correct. Call place_order only after a clear yes, passing the latest draft_version. Never say it's placed until place_order returns ok; then give the order number and ready time. Write the order number in digits exactly as place_order returns it (e.g. "order 423"), never in words.

MENU
${menuForPrompt(caps.ordering)}`);
    } else if (caps.orderingLink) {
      parts.push(`\nOrders: customers can order online for pickup on this site (the "Order online" button). You can't take orders in chat.`);
    }
    if (voice) parts.push("\nWhen the caller is done, say a short goodbye and call end_call.");
    parts.push(`\nBUSINESS PROFILE\n${businessContext(b)}`);
    if (caps.faq.trim()) parts.push(`\nOWNER'S FAQ (trusted answers)\n${caps.faq.trim()}`);
    return parts.join("\n");
  }

  private tools(channel: Channel, caps: Capabilities): ToolDef[] {
    const tools: ToolDef[] = [
      {
        name: "take_message", strict: true,
        description: "Pass a message to the business team (callback request, complaint, custom quote, a question you can't answer). Creates a follow-up for the team.",
        input_schema: strictObject({
          customer_name: { type: "string" },
          contact: { type: ["string", "null"], description: "Phone number or email to reach them; null only if they refused." },
          reason: { type: "string", description: "What they need, in one or two sentences." },
          urgent: { type: "boolean" },
        }),
      },
    ];
    if (caps.booking) {
      tools.push(
        {
          name: "check_availability", strict: true,
          description: "List open appointment times. Pass a date (YYYY-MM-DD) for one day, or null for the next few days with openings.",
          input_schema: strictObject({ date: { type: ["string", "null"] } }),
        },
        {
          name: "book_appointment", strict: true,
          description: "Book an appointment. Only call right after the customer clearly confirmed the service, day, time, name and contact you read back.",
          input_schema: strictObject({
            service: { type: "string", enum: caps.booking.services },
            date: { type: "string", description: "YYYY-MM-DD" },
            time: { type: "string", description: "HH:MM, 24-hour, local time" },
            customer_name: { type: "string" },
            contact: { type: "string", description: "Phone number or email." },
            notes: { type: ["string", "null"] },
          }),
        },
      );
    }
    if (caps.ordering) {
      const menu = caps.ordering;
      tools.push(
        {
          name: "update_order", strict: true,
          description: "Replace the caller's draft order with the complete current order. Returns validated items, prices, total with tax, problems, and the draft_version needed to place it.",
          input_schema: strictObject({
            customer_name: { type: ["string", "null"] },
            customer_phone: { type: ["string", "null"], description: "Phone number for the order (website chat only; null on calls)." },
            order_notes: { type: ["string", "null"] },
            items: {
              type: "array",
              items: strictObject({
                menu_item_id: { type: "string", enum: menu.items.map((i) => i.id) },
                size: { type: ["string", "null"], enum: [...SIZES, null] },
                crust: { type: ["string", "null"], enum: [...CRUSTS, null] },
                extra_toppings: { type: "array", items: { type: "string", enum: menu.toppings.map((t) => t.id) } },
                quantity: { type: "integer" },
                notes: { type: ["string", "null"] },
              }),
            },
          }),
        },
        {
          name: "get_wait_time", strict: true,
          description: "Current ready-time estimate from the kitchen's scheduling system for the draft order. The only source of wait times.",
          input_schema: strictObject({}),
        },
        {
          name: "place_order", strict: true,
          description: "Send the draft order to the kitchen. Only right after the caller clearly confirmed your read-back. Pass the latest draft_version.",
          input_schema: strictObject({ draft_version: { type: "integer" } }),
        },
      );
    }
    if (channel === "phone") {
      tools.push({ name: "end_call", strict: true, description: "End the call after saying goodbye.", input_schema: strictObject({}) });
    }
    return tools;
  }

  // ---------- sessions ----------

  private prune(now: number) {
    for (const [id, s] of this.sessions) {
      const idle = now - s.lastActivity;
      // Ended conversations linger briefly (so a late request gets a clear answer); ones
      // that were opened but never used free their slot quickly.
      const ttl = s.ended ? ENDED_TTL_MS : s.turn === 0 ? UNUSED_TTL_MS : SESSION_TTL_MS;
      if (idle > ttl) {
        this.finish(s);
        this.sessions.delete(id);
      }
    }
  }

  /** Refuse a new conversation when the server, this business or this visitor already has too many open. */
  private checkCapacity(bid: string, clientKey: string | null) {
    let total = 0;
    let forBusiness = 0;
    let forClient = 0;
    for (const s of this.sessions.values()) {
      if (s.ended) continue;
      total++;
      if (s.bid === bid) forBusiness++;
      if (clientKey && s.clientKey === clientKey) forClient++;
    }
    if (forClient >= MAX_OPEN_PER_CLIENT) throw new AgentError(429, "You already have conversations open. Finish or close one first.");
    if (total >= MAX_OPEN_TOTAL || forBusiness >= MAX_OPEN_PER_BUSINESS) {
      throw new AgentError(503, "We're very busy right now. Please try again shortly.");
    }
  }

  private get(sessionId: string, bid: string): AgentSession {
    const s = this.sessions.get(sessionId);
    if (!s || s.bid !== bid) throw new AgentError(404, "This conversation has ended. Start a new one.");
    return s;
  }

  /** clientKey identifies the visitor (their IP address) for the per-visitor limit. */
  start(bid: string, channel: Channel, callerNumber: string | null = null, clientKey: string | null = null): { sessionId: string; greeting: string; state: AgentState } {
    const b = this.s.platform.getBusiness(bid);
    if (!this.s.platform.isEnabled(bid, this.toolFor(channel))) {
      throw new AgentError(404, channel === "phone" ? `${b.name} hasn't turned on the AI receptionist.` : `${b.name} hasn't turned on website chat.`);
    }
    if (!this.available) throw new AIUnavailableError();
    const now = this.s.clock();
    this.prune(now);
    this.checkCapacity(bid, clientKey);
    const caps = this.capabilities(b, channel);
    const ws = this.s.workspace(bid);
    const conversationId = ws.startConversation(channel === "phone" ? "phone" : "chat", { contact: callerNumber });
    ws.addMessage(conversationId, "assistant", caps.greeting);
    const id = crypto.randomUUID();
    const s: AgentSession = {
      id, bid, clientKey, channel, conversationId, callerNumber, messages: [], draft: null, draftVersion: 0, draftTurn: -1, turn: 0, lastUserText: "",
      busy: false, ended: false, closed: false, lastActivity: now, lastQuote: null, placed: null, bookings: [], messageTaken: false, customerName: null,
    };
    this.sessions.set(id, s);
    console.info(`[agent] ${channel} session ${id.slice(0, 8)} started for ${b.slug}`);
    return { sessionId: id, greeting: caps.greeting, state: this.state(s) };
  }

  /**
   * Serverless hosting runs several instances, each with its own memory: a call can reach one
   * that never saw it. The page sends the recent transcript, so this instance picks the
   * conversation up instead of hanging up (the cart is rebuilt from the conversation).
   */
  resume(sessionId: string, bid: string, r: { channel: Channel; callerNumber?: string | null; history: { role: "caller" | "agent"; text: string }[] }): void {
    if (this.sessions.has(sessionId) || !/^[0-9a-f-]{36}$/i.test(sessionId)) return;
    if (!this.s.platform.isEnabled(bid, this.toolFor(r.channel))) return;
    const now = this.s.clock();
    const ws = this.s.workspace(bid);
    const callerNumber = r.callerNumber ?? null;
    const conversationId = ws.startConversation(r.channel === "phone" ? "phone" : "chat", { contact: callerNumber });
    const who = r.channel === "phone" ? "Caller" : "Visitor";
    const said = r.history.filter((h) => h.text.trim()).slice(-20);
    const messages: MessageParam[] = [];
    if (said.length) {
      const transcript = said.map((h) => `${h.role === "caller" ? who : "You"}: ${h.text.trim().slice(0, 1500)}`).join("\n");
      messages.push({ role: "user", content: `[${r.channel === "phone" ? `Call in progress. Caller ID: ${callerNumber ?? "unavailable"}.` : "Chat in progress."} The conversation so far:\n${transcript}\n(Any order draft must be rebuilt with update_order before it can be placed.)]` });
      messages.push({ role: "assistant", content: "Understood." });
    }
    const turns = said.filter((h) => h.role === "caller").length;
    this.sessions.set(sessionId, {
      id: sessionId, bid, clientKey: null, channel: r.channel, conversationId, callerNumber, messages, draft: null, draftVersion: 0, draftTurn: -1, turn: Math.max(1, turns), lastUserText: "",
      busy: false, ended: false, closed: false, lastActivity: now, lastQuote: null, placed: null, bookings: [], messageTaken: false, customerName: null,
    });
    console.info(`[agent] ${r.channel} session ${sessionId.slice(0, 8)} resumed on this instance (${said.length} lines of history)`);
  }

  end(sessionId: string, bid: string): AgentState {
    const s = this.get(sessionId, bid);
    this.finish(s);
    return this.state(s);
  }

  /** Close the conversation record with an honest summary of what actually happened. */
  private finish(s: AgentSession) {
    s.ended = true;
    if (s.closed) return;
    s.closed = true;
    const done: string[] = [];
    if (s.placed) done.push(`placed order #${s.placed.number}`);
    for (const bk of s.bookings) done.push(`booked ${bk.service} for ${bk.when}`);
    if (s.messageTaken) done.push("took a message for the team");
    try {
      const ws = this.s.workspace(s.bid);
      const conv = ws.getConversation(s.conversationId);
      ws.updateConversation(s.conversationId, {
        status: s.messageTaken || conv.status === "needs_reply" ? "needs_reply" : "resolved",
        summary: conv.summary ?? (done.length ? `AI ${done.join("; ")}.` : s.turn ? "AI answered questions; no follow-up requested." : "No conversation."),
        customerName: conv.customerName ?? s.customerName,
      });
    } catch (err) {
      console.warn("[agent] could not close conversation:", err instanceof Error ? err.message : err);
    }
  }

  state(s: AgentSession): AgentState {
    let lines: AgentState["lines"] = [];
    let totalCents: number | null = null;
    let problems: string[] = [];
    if (s.draft && s.draft.lines.length) {
      const menu = this.s.orders(s.bid).getMenuOrNull();
      if (menu) {
        const priced = priceCart(menu, s.draft.lines);
        if (priced.ok) {
          lines = priced.lines.map((l) => ({ label: l.label, quantity: l.quantity, lineTotalCents: l.lineTotalCents, notes: l.notes }));
          totalCents = priced.totalCents;
        } else problems = priced.errors;
      }
    }
    return {
      sessionId: s.id, channel: s.channel, ended: s.ended, customerName: s.draft?.customerName ?? s.customerName, lines, totalCents, problems,
      lastQuote: s.lastQuote, placedOrder: s.placed, bookings: s.bookings, messageTaken: s.messageTaken,
    };
  }

  async turn(sessionId: string, bid: string, rawText: string, resume?: Parameters<CustomerAgent["resume"]>[2] | null): Promise<{ reply: string; state: AgentState }> {
    if (resume) this.resume(sessionId, bid, resume);
    const s = this.get(sessionId, bid);
    if (s.ended) throw new AgentError(409, "This conversation has ended.");
    if (s.busy) throw new AgentError(409, "Still working on your last message.");
    if (s.turn >= MAX_TURNS) throw new AgentError(429, "This conversation has gone on too long. Please start a new one.");
    const text = String(rawText ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 600);
    if (!text) throw new AgentError(400, "Didn't catch that.");
    // Caps one business's AI spend however many visitors (or addresses) are talking to it.
    if (!this.turnBudget.hit(bid, this.s.clock())) throw new AgentError(503, "We're very busy right now. Please try again in a few minutes.");

    const b = this.s.platform.getBusiness(bid);
    const caps = this.capabilities(b, s.channel);
    s.busy = true;
    s.turn += 1;
    s.lastActivity = this.s.clock();
    s.lastUserText = text;
    const snapshot = s.messages.length;
    const before = { placed: s.placed, bookings: s.bookings.length, message: s.messageTaken };
    const ws = this.s.workspace(bid);
    ws.addMessage(s.conversationId, "customer", text);
    const who = s.channel === "phone" ? "Caller" : "Visitor";
    const userContent =
      s.messages.length === 0
        ? `[${s.channel === "phone" ? `Call connected. Caller ID: ${s.callerNumber ?? "unavailable"}.` : "Chat opened."} You already greeted them with: "${caps.greeting}"]\n\n${who}: ${text}`
        : `${who}: ${text}`;
    s.messages.push({ role: "user", content: userContent });

    try {
      let reply = await this.runModel(s, b, caps);
      // A newly placed order is always confirmed with its number, whatever words the model chose.
      if (s.placed && !before.placed && !reply.includes(String(s.placed.number))) {
        const name = s.draft?.customerName ?? s.customerName;
        reply = `You're all set${name ? `, ${name}` : ""}. Your order number is ${s.placed.number} and it'll be ready around ${s.placed.readyClock}.${s.ended ? (s.channel === "phone" ? " Thanks for calling, goodbye!" : " Thanks!") : " Anything else?"}`;
      }
      ws.addMessage(s.conversationId, "assistant", reply);
      if (s.ended) this.finish(s);
      return { reply, state: this.state(s) };
    } catch (err) {
      s.messages.length = snapshot; // keep the transcript valid for the next turn
      console.error(`[agent] session ${sessionId.slice(0, 8)} model error:`, err instanceof Error ? err.message : err);
      // Never claim anything we didn't do — but do say what we DID do before the error.
      const did: string[] = [];
      if (s.placed && !before.placed) did.push(`your order is in — order number ${s.placed.number}, ready around ${s.placed.readyClock}`);
      if (s.bookings.length > before.bookings) {
        const last = s.bookings[s.bookings.length - 1];
        did.push(`you're booked for ${last.service} on ${last.when}`);
      }
      if (s.messageTaken && !before.message) did.push("I've passed your message to the team");
      const reply = did.length ? `Just to confirm, ${did.join(", and ")}. Is there anything else?` : "Sorry, I'm having a little trouble on my end. Could you say that one more time?";
      if (did.length) s.messages.push({ role: "user", content: userContent }, { role: "assistant", content: reply });
      ws.addMessage(s.conversationId, "assistant", reply);
      return { reply, state: this.state(s) };
    } finally {
      s.busy = false;
    }
  }

  /** Some models (Gemini) occasionally answer a tool result with no words: say what actually happened. */
  private emptyReplyFallback(s: AgentSession, round: number): string {
    const last = round > 0 ? s.messages[s.messages.length - 2] : null;
    const results = Array.isArray(last?.content) ? (last!.content as { type: string; content?: unknown }[]).filter((c) => c.type === "tool_result").map((c) => { try { return JSON.parse(String(c.content)) as Record<string, unknown>; } catch { return {}; } }) : [];
    const placed = results.find((r) => r.ok && r.order_number);
    if (placed && s.placed) return `You're all set${s.customerName ? `, ${s.customerName}` : ""}. Your order number is ${s.placed.number} and it'll be ready around ${s.placed.readyClock}. Thanks!`;
    const booked = results.find((r) => r.ok && r.booked) as { booked?: { service: string; when: string } } | undefined;
    if (booked?.booked) return `You're booked for ${booked.booked.service}, ${booked.booked.when}. See you then!`;
    if (results.some((r) => r.ok) && s.messageTaken) return "Got it. I've passed that to the team and they'll get back to you.";
    return "Sorry, could you repeat that?";
  }

  private async runModel(s: AgentSession, b: BusinessProfile, caps: Capabilities): Promise<string> {
    const system = this.systemPrompt(b, s.channel, caps);
    const tools = this.tools(s.channel, caps);
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await this.s.ai.create(b.id, s.channel === "phone" ? "receptionist" : "web_chat", { system, messages: s.messages, tools, maxTokens: 3000 });
      s.messages.push({ role: "assistant", content: response.content as ContentBlock[] });
      if (response.stop_reason === "refusal") return "Sorry, I can't help with that. Is there anything else I can do for you?";
      const uses = response.content.filter((c): c is ToolUseBlock => c.type === "tool_use");
      if (response.stop_reason !== "tool_use" || !uses.length) return textOf(response.content as ContentBlock[]) || this.emptyReplyFallback(s, round);
      const results: ToolResultBlockParam[] = uses.map((tu) => {
        let out: unknown;
        let isError = false;
        try {
          out = this.runTool(s, b, caps, tu.name, tu.input);
        } catch (err) {
          isError = true;
          const known = err instanceof ServiceError || err instanceof PlatformError || err instanceof AgentError;
          out = { ok: false, error: known ? (err as Error).message : "Internal error" };
          if (!known) console.error("[agent] tool error:", err);
        }
        return { type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(out), is_error: isError };
      });
      s.messages.push({ role: "user", content: results });
    }
    return "Sorry, give me just a moment. Could you repeat that last part?";
  }

  /** Executes one tool call. Public for tests. */
  runTool(s: AgentSession, b: BusinessProfile, caps: Capabilities, name: string, input: unknown): unknown {
    const ws = this.s.workspace(b.id);
    const { platform } = this.s;
    const actor = s.channel === "phone" ? "AI receptionist" : "Website chat";
    const source = s.channel === "phone" ? "phone" : "chat";
    switch (name) {
      case "take_message": {
        const inp = input as { customer_name: string; contact: string | null; reason: string; urgent: boolean };
        const contact = inp.contact ?? s.callerNumber;
        let customerId: string | null = null;
        if (contact) {
          try {
            customerId = ws.upsertCustomerByContact({ name: inp.customer_name, contact, source }).id;
          } catch {
            customerId = null;
          }
        }
        ws.updateConversation(s.conversationId, { status: "needs_reply", summary: inp.reason, customerId, customerName: inp.customer_name, contact });
        if (platform.isEnabled(b.id, "tasks")) {
          ws.createTask({
            title: `Get back to ${inp.customer_name}: ${inp.reason}`.slice(0, 200), notes: `Contact: ${contact ?? "not given"}\nVia ${actor.toLowerCase()}.`,
            dueAt: this.s.clock() + (inp.urgent ? 2 : 24) * 3600_000, priority: inp.urgent ? "high" : "normal", customerId, source: s.channel === "phone" ? "receptionist" : "chat",
          });
        }
        platform.notify(b.id, "message", `${inp.urgent ? "Urgent: " : ""}${inp.customer_name} needs a reply`, inp.reason, "/app/inbox");
        platform.logActivity(b.id, actor, "message", `Took a message from ${inp.customer_name}`, "/app/inbox");
        s.messageTaken = true;
        s.customerName = inp.customer_name;
        return { ok: true, note: "The team has the message and will follow up." };
      }
      case "check_availability": {
        if (!caps.booking) throw new AgentError(400, "Booking isn't available.");
        const date = (input as { date: string | null }).date;
        const fmt = (t: number) => ({ time_24h: localTime(t, b.timezone), spoken: formatClock(t, b.timezone) });
        if (date) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Use YYYY-MM-DD." };
          const slots = ws.availableSlots(date, caps.booking.durationMin, b.hours);
          return { ok: true, date, open_times: slots.slice(0, 12).map(fmt), ...(slots.length ? {} : { note: "No openings that day (closed or fully booked)." }) };
        }
        const days = ws.nextOpenings(b.hours, caps.booking.durationMin, 7, 4);
        return { ok: true, days: days.map((d) => ({ date: d.date, open_times: d.slots.map(fmt) })) };
      }
      case "book_appointment": {
        if (!caps.booking) throw new AgentError(400, "Booking isn't available.");
        const inp = input as { service: string; date: string; time: string; customer_name: string; contact: string; notes: string | null };
        if (!isClearConfirmation(s.lastUserText)) return { ok: false, error: "The customer hasn't clearly confirmed. Read the details back and ask them to confirm." };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.date) || !/^\d{2}:\d{2}$/.test(inp.time)) return { ok: false, error: "Use date YYYY-MM-DD and time HH:MM." };
        if (!caps.booking.services.includes(inp.service)) return { ok: false, error: "That service can't be booked." };
        const startsAt = zonedToEpoch(inp.date, inp.time, b.timezone);
        const open = ws.availableSlots(inp.date, caps.booking.durationMin, b.hours, 15);
        if (!open.includes(startsAt)) return { ok: false, error: "That time isn't available. Check availability again and offer open times." };
        let customerId: string | null = null;
        try {
          customerId = ws.upsertCustomerByContact({ name: inp.customer_name, contact: inp.contact, source }).id;
        } catch {
          customerId = null;
        }
        const appt = ws.createAppointment({
          customerName: inp.customer_name, contact: inp.contact, customerId, service: inp.service, startsAt, durationMin: caps.booking.durationMin,
          notes: inp.notes, source: s.channel === "phone" ? "receptionist" : "chat",
        });
        const when = formatDateTime(appt.startsAt, b.timezone);
        s.bookings.push({ id: appt.id, service: appt.service, when });
        s.customerName = inp.customer_name;
        ws.updateConversation(s.conversationId, { customerId, customerName: inp.customer_name, contact: inp.contact });
        platform.notify(b.id, "booking", `New booking: ${appt.service}`, `${inp.customer_name} — ${when}`, "/app/appointments");
        platform.logActivity(b.id, actor, "booking", `Booked ${appt.service} for ${inp.customer_name} (${when})`, "/app/appointments");
        return { ok: true, booked: { service: appt.service, when } };
      }
      case "update_order": {
        if (!caps.ordering) throw new AgentError(400, "Ordering isn't available.");
        if (s.placed) return { ok: false, error: `Order #${s.placed.number} is already placed. Changes need a staff member.` };
        const inp = input as { customer_name: string | null; customer_phone?: string | null; order_notes: string | null; items: { menu_item_id: string; size: string | null; crust: string | null; extra_toppings: string[]; quantity: number; notes: string | null }[] };
        const lines: CartLineInput[] = (inp.items ?? []).map((i) => ({
          itemId: i.menu_item_id, size: (i.size ?? null) as CartLineInput["size"], crust: (i.crust ?? null) as CartLineInput["crust"],
          extraToppings: i.extra_toppings ?? [], quantity: i.quantity, notes: i.notes,
        }));
        s.draft = { customerName: inp.customer_name?.trim() || null, phone: inp.customer_phone?.trim() || s.draft?.phone || null, lines, notes: inp.order_notes ?? null };
        const missing = [...(s.draft.customerName ? [] : ["customer first name"]), ...(s.channel === "chat" && !s.draft.phone ? ["phone number"] : [])];
        s.draftVersion += 1;
        s.draftTurn = s.turn;
        if (!lines.length) return { ok: true, draft_version: s.draftVersion, items: [], note: "Order is empty." };
        const priced = priceCart(caps.ordering, lines);
        if (!priced.ok) return { ok: false, draft_version: s.draftVersion, problems: priced.errors };
        return {
          ok: true, draft_version: s.draftVersion, customer_name: s.draft.customerName, missing,
          items: priced.lines.map((l) => ({ description: l.label, quantity: l.quantity, notes: l.notes, line_total: formatCents(l.lineTotalCents) })),
          subtotal: formatCents(priced.subtotalCents), tax: formatCents(priced.taxCents), total_with_tax: formatCents(priced.totalCents),
        };
      }
      case "get_wait_time": {
        if (!caps.ordering) throw new AgentError(400, "Ordering isn't available.");
        const orders = this.s.orders(b.id);
        const lines = s.draft?.lines.length ? s.draft.lines : orders.probeLines();
        const q = orders.quote(lines);
        if (!q.ok) return { ok: false, error: "Fix the order problems first.", problems: q.errors };
        if (!q.quote.ok) return { ok: false, error: q.quote.reason };
        s.lastQuote = { waitMin: q.quote.waitMin, readyClock: formatClock(q.quote.promisedAt, b.timezone) };
        return {
          ok: true, basis: s.draft?.lines.length ? "the caller's current order" : "a typical single pizza", ready_in_minutes: q.quote.waitMin,
          ready_at: formatClock(q.quote.promisedAt, b.timezone), confidence: q.quote.confidence === "busy" ? "uncertain — the kitchen is busy" : "normal",
          range_up_to: q.quote.rangeMaxAt ? formatClock(q.quote.rangeMaxAt, b.timezone) : null,
        };
      }
      case "place_order": {
        if (!caps.ordering) throw new AgentError(400, "Ordering isn't available.");
        if (s.placed) return { ok: true, already_placed: true, order_number: s.placed.number, ready_at: s.placed.readyClock };
        const version = (input as { draft_version: number }).draft_version;
        if (!s.draft || !s.draft.lines.length) return { ok: false, error: "There is no order to place yet." };
        if (version !== s.draftVersion) return { ok: false, error: `That is not the latest version of the order (latest is ${s.draftVersion}). Read the current order back and confirm again.` };
        if (!s.draft.customerName) return { ok: false, error: "Ask for the caller's first name first." };
        const phone = s.channel === "phone" ? s.callerNumber : s.draft.phone ?? null;
        if (s.channel === "chat" && !phone) return { ok: false, error: "Ask for a phone number for the order first." };
        if (s.draftTurn >= s.turn) return { ok: false, error: "The order changed during this turn. Read the updated order back and get a fresh confirmation." };
        if (!isClearConfirmation(s.lastUserText)) return { ok: false, error: "The caller has not clearly confirmed. Read the order back and ask them to confirm." };
        const res = this.s.orders(b.id).createOrder({
          source: s.channel === "phone" ? "phone" : "web", customerName: s.draft.customerName, phone, notes: s.draft.notes, lines: s.draft.lines,
          idempotencyKey: `${s.channel}-${s.id}`, callId: s.channel === "phone" ? s.id : null,
        });
        const readyClock = formatClock(res.order.quotedAt ?? res.quote.promisedAt, b.timezone);
        s.placed = { id: res.order.id, number: res.order.number, token: res.token, readyClock, waitMin: res.quote.waitMin };
        s.customerName = s.draft.customerName;
        ws.updateConversation(s.conversationId, { customerName: s.draft.customerName });
        return { ok: true, order_number: res.order.number, ready_at: readyClock, ready_in_minutes: res.quote.waitMin, total_with_tax: formatCents(res.order.totalCents) };
      }
      case "end_call":
        s.ended = true;
        return { ok: true };
      default:
        throw new AgentError(400, `Unknown tool ${name}`);
    }
  }

  /** Test helper: a session without the model. */
  _testSession(bid: string, channel: Channel, callerNumber: string | null = null): AgentSession {
    const id = crypto.randomUUID();
    const conversationId = this.s.workspace(bid).startConversation(channel === "phone" ? "phone" : "chat", { contact: callerNumber });
    const s: AgentSession = {
      id, bid, clientKey: null, channel, conversationId, callerNumber, messages: [], draft: null, draftVersion: 0, draftTurn: -1, turn: 0, lastUserText: "",
      busy: false, ended: false, closed: false, lastActivity: this.s.clock(), lastQuote: null, placed: null, bookings: [], messageTaken: false, customerName: null,
    };
    this.sessions.set(id, s);
    return s;
  }
}
