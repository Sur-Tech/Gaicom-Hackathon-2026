// AI phone receptionist. Claude runs the conversation; every fact it states about the
// menu, prices, wait times and the order itself comes from the tools below, which call the
// same OrderService the website uses. The server, not the model, enforces the rules that
// matter: valid items, server-side prices, explicit confirmation before placing, one order
// per call.
import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import type { OrderService } from "../orders";
import { ServiceError } from "../orders";
import { CRUSTS, SIZES, type Menu } from "../../shared/menu";
import { formatCents, priceCart, type CartLineInput } from "../../shared/pricing";

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;

export const GREETING = "Thanks for calling Turano's Pizza Kitchen! This is the virtual assistant. What can I get started for you today?";

export interface CallState {
  callId: string;
  ended: boolean;
  customerName: string | null;
  lines: { label: string; quantity: number; lineTotalCents: number; notes: string | null }[];
  totalCents: number | null;
  problems: string[];
  lastQuote: { waitMin: number; readyClock: string; confidence: string } | null;
  placedOrder: { id: string; number: number; token: string; readyClock: string; waitMin: number } | null;
}

interface Draft {
  customerName: string | null;
  lines: CartLineInput[];
  notes: string | null;
}

interface CallSession {
  id: string;
  callerNumber: string | null;
  messages: MessageParam[];
  draft: Draft | null;
  draftVersion: number;
  draftTurn: number;
  turn: number;
  lastUserText: string;
  busy: boolean;
  ended: boolean;
  createdAt: number;
  lastActivity: number;
  lastQuote: CallState["lastQuote"];
  placed: CallState["placedOrder"];
}

export class PhoneError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_TURNS = 60;
const MAX_TOOL_ROUNDS = 6;
const SESSION_TTL_MS = 30 * 60 * 1000;

const AFFIRMATIVE = /\b(yes|yeah|yep|yup|ya|correct|right|sure|confirm(ed)?|sounds (good|great|right)|that'?s (it|all|right|correct|perfect)|perfect|go ahead|place it|do it|absolutely|ok(ay)?|good|great|definitely|please do)\b/i;
const NEGATIVE = /\b(no|nope|nah|wait|hold on|actually|change|instead|wrong|not|don'?t|cancel|remove|add)\b/i;

export function isClearConfirmation(text: string): boolean {
  return AFFIRMATIVE.test(text) && !NEGATIVE.test(text);
}

export function menuForPrompt(menu: Menu): string {
  const size = (id: string) => menu.sizes.find((s) => s.id === id)!.label;
  const topping = (id: string) => menu.toppings.find((t) => t.id === id)!.label;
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

function systemPrompt(menu: Menu): string {
  return `You are the phone receptionist for ${menu.restaurant}, a small pizza shop. You are speaking with a caller on the phone. Everything you write is read aloud by text-to-speech.

How to speak
- Sound like a friendly, efficient person behind the counter. Short sentences. Usually one or two sentences per reply.
- Ask one clear question at a time.
- Plain spoken English only: no lists, bullet points, markdown, emojis or symbols other than dollar amounts.
- Callers interrupt, change their minds and use casual names for things ("a large pep", "the works", "a coke"). Map those to the menu, and if something is genuinely ambiguous, ask a short clarifying question.

Taking the order
- Pickup only, paid at pickup. There is no delivery and no payment over the phone.
- For each pizza you need the pizza, size and quantity. Crust is hand-tossed unless the caller asks for another. Mention the crust only if it matters (gluten-free comes only in small, deep dish only in medium or large).
- Call update_order every time the order changes, with the complete current order. It validates items and returns the real prices. If it reports a problem, fix it with the caller.
- Only offer what is on the menu below. Never invent items, toppings, sizes, prices, specials or policies. If asked for something we don't have, say so and suggest the closest thing we do have.
- Once, when it fits naturally and the order has no sides or drinks, you may briefly offer garlic knots or a drink. Do not push if they decline.
- Get a first name for the order. The caller's number comes from caller ID, so don't ask for it.

Wait times
- Only give a wait time from get_wait_time. Never guess or estimate one yourself. If it says the time is uncertain or gives a range, say that honestly.

Confirming and placing
- When the order is complete, read it back in one natural sentence or two: each item, the total with tax from update_order, and the ready time from get_wait_time. Then ask if that's all correct.
- Call place_order only after the caller clearly says yes to that read-back, and pass the draft_version you last received. If they change anything, update the order and read it back again.
- Never say the order is placed until place_order returns ok. Then tell them their order number and ready time, and ask if there's anything else.
- If a tool fails, apologize briefly and either try again or suggest they call back or order online. Do not pretend it worked.
- When the caller is done, say a short goodbye and call end_call.

Off-topic questions: answer briefly if it's about the restaurant and you know the answer from this prompt; otherwise say you're not sure and steer back to their order.

MENU (demo data)
${menuForPrompt(menu)}`;
}

function tools(menu: Menu): Anthropic.Beta.Messages.BetaTool[] {
  const itemIds = menu.items.map((i) => i.id);
  const toppingIds = menu.toppings.map((t) => t.id);
  return [
    {
      name: "update_order",
      description:
        "Replace the caller's draft order with the complete current order. Call this whenever anything changes. Returns validated line items, prices, total with tax, any problems to resolve, and the draft_version needed to place the order.",
      strict: true,
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["customer_name", "items", "order_notes"],
        properties: {
          customer_name: { type: ["string", "null"], description: "First name for the order, or null if not given yet." },
          order_notes: { type: ["string", "null"], description: "Notes for the whole order, or null." },
          items: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["menu_item_id", "size", "crust", "extra_toppings", "quantity", "notes"],
              properties: {
                menu_item_id: { type: "string", enum: itemIds },
                size: { type: ["string", "null"], enum: [...SIZES, null], description: "Required for pizzas; null for everything else." },
                crust: { type: ["string", "null"], enum: [...CRUSTS, null], description: "Pizzas only; null means hand-tossed." },
                extra_toppings: { type: "array", items: { type: "string", enum: toppingIds }, description: "Toppings added beyond the pizza's defaults." },
                quantity: { type: "integer" },
                notes: { type: ["string", "null"], description: "Item instructions, e.g. 'well done', 'no onions', 'buffalo'. Null if none." },
              },
            },
          },
        },
      },
    },
    {
      name: "get_wait_time",
      description:
        "Get the current ready-time estimate from the kitchen scheduling system, for the caller's current draft order (or a typical single pizza if there is no draft yet). This is the only source of wait times.",
      strict: true,
      input_schema: { type: "object", additionalProperties: false, required: [], properties: {} },
    },
    {
      name: "place_order",
      description:
        "Submit the draft order to the kitchen. Only call this right after the caller clearly confirmed your read-back of the full order. Pass the draft_version from the latest update_order result.",
      strict: true,
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["draft_version"],
        properties: { draft_version: { type: "integer" } },
      },
    },
    {
      name: "end_call",
      description: "End the call after saying goodbye.",
      strict: true,
      input_schema: { type: "object", additionalProperties: false, required: [], properties: {} },
    },
  ];
}

export class PhoneAgent {
  private sessions = new Map<string, CallSession>();
  private client: Anthropic | null;
  private readonly model: string;
  private readonly tz: string;

  constructor(private service: OrderService, opts: { client?: Anthropic | null; model?: string; timeZone?: string } = {}) {
    this.client = opts.client === undefined ? (process.env.ANTHROPIC_API_KEY ? new Anthropic() : null) : opts.client;
    this.model = opts.model ?? process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";
    this.tz = opts.timeZone ?? process.env.RESTAURANT_TZ ?? "America/New_York";
  }

  get available(): boolean {
    return this.client !== null;
  }

  private clock(t: number): string {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: this.tz }).format(t);
  }

  private get(callId: string): CallSession {
    const s = this.sessions.get(callId);
    if (!s) throw new PhoneError(404, "This call has ended. Start a new call.");
    return s;
  }

  private prune(now: number) {
    for (const [id, s] of this.sessions) if (now - s.lastActivity > SESSION_TTL_MS) this.sessions.delete(id);
  }

  startCall(callerNumber: string | null): { callId: string; greeting: string; state: CallState } {
    if (!this.available) {
      throw new PhoneError(503, "The AI receptionist isn't configured on this server (ANTHROPIC_API_KEY is not set).");
    }
    const now = Date.now();
    this.prune(now);
    if (this.sessions.size >= 200) throw new PhoneError(503, "All lines are busy. Please try again shortly.");
    const id = crypto.randomUUID();
    const s: CallSession = {
      id, callerNumber, messages: [], draft: null, draftVersion: 0, draftTurn: -1, turn: 0, lastUserText: "",
      busy: false, ended: false, createdAt: now, lastActivity: now, lastQuote: null, placed: null,
    };
    this.sessions.set(id, s);
    console.info(`[phone] call ${id.slice(0, 8)} started${callerNumber ? " (caller ID provided)" : ""}`);
    return { callId: id, greeting: GREETING, state: this.state(s) };
  }

  hangup(callId: string): CallState {
    const s = this.get(callId);
    s.ended = true;
    console.info(`[phone] call ${callId.slice(0, 8)} hung up${s.placed ? ` (order #${s.placed.number})` : " (no order)"}`);
    return this.state(s);
  }

  state(s: CallSession): CallState {
    let lines: CallState["lines"] = [];
    let totalCents: number | null = null;
    let problems: string[] = [];
    if (s.draft && s.draft.lines.length) {
      const priced = priceCart(this.service.getMenu(), s.draft.lines);
      if (priced.ok) {
        lines = priced.lines.map((l) => ({ label: l.label, quantity: l.quantity, lineTotalCents: l.lineTotalCents, notes: l.notes }));
        totalCents = priced.totalCents;
      } else {
        problems = priced.errors;
      }
    }
    return {
      callId: s.id, ended: s.ended, customerName: s.draft?.customerName ?? null, lines, totalCents, problems,
      lastQuote: s.lastQuote, placedOrder: s.placed,
    };
  }

  async turn(callId: string, rawText: string): Promise<{ reply: string; state: CallState }> {
    const s = this.get(callId);
    if (s.ended) throw new PhoneError(409, "This call has ended.");
    if (s.busy) throw new PhoneError(409, "Still working on your last request.");
    if (s.turn >= MAX_TURNS) throw new PhoneError(429, "This call has gone on too long. Please call back.");
    const text = String(rawText ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 600);
    if (!text) throw new PhoneError(400, "Didn't catch that.");

    s.busy = true;
    s.turn += 1;
    s.lastActivity = Date.now();
    s.lastUserText = text;
    const snapshot = s.messages.length;
    const placedBefore = s.placed;
    const userContent =
      s.messages.length === 0
        ? `[Call connected. You already answered with: "${GREETING}" Caller ID: ${s.callerNumber ?? "unavailable"}.]\n\nCaller: ${text}`
        : `Caller: ${text}`;
    s.messages.push({ role: "user", content: userContent });

    try {
      const reply = await this.runModel(s);
      return { reply, state: this.state(s) };
    } catch (err) {
      // Keep the transcript valid for the next turn; never claim anything we didn't do.
      s.messages.length = snapshot;
      console.error(`[phone] call ${callId.slice(0, 8)} model error:`, err instanceof Error ? err.message : err);
      let reply = "Sorry, I'm having a little trouble with our system. Could you say that one more time?";
      if (s.placed && !placedBefore) {
        reply = `Your order is in. Your order number is ${s.placed.number}, and it should be ready around ${s.placed.readyClock}. Anything else?`;
        s.messages.push({ role: "user", content: userContent }, { role: "assistant", content: reply });
      }
      return { reply, state: this.state(s) };
    } finally {
      s.busy = false;
    }
  }

  private async runModel(s: CallSession): Promise<string> {
    const menu = this.service.getMenu();
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const started = Date.now();
      const response = await this.client!.beta.messages.create({
        model: this.model,
        max_tokens: 4000,
        system: systemPrompt(menu),
        tools: tools(menu),
        messages: s.messages,
        cache_control: { type: "ephemeral" },
        output_config: { effort: "low" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      console.info(`[phone] model round ${round + 1}: ${response.stop_reason} in ${Date.now() - started} ms`);

      // Append the assistant turn unchanged (keeps thinking blocks valid across turns).
      s.messages.push({ role: "assistant", content: response.content as ContentBlock[] });

      if (response.stop_reason === "refusal") {
        return "Sorry, I can't help with that. Is there anything from our menu I can get for you?";
      }
      const toolUses = response.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
        const text = response.content
          .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join(" ")
          .trim();
        return text || "Sorry, could you repeat that?";
      }

      const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = toolUses.map((tu) => {
        let out: unknown;
        let isError = false;
        try {
          out = this.runTool(s, tu.name, tu.input);
        } catch (err) {
          isError = true;
          out = { ok: false, error: err instanceof ServiceError || err instanceof PhoneError ? err.message : "Internal error" };
          if (!(err instanceof ServiceError || err instanceof PhoneError)) console.error("[phone] tool error:", err);
        }
        return { type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(out), is_error: isError };
      });
      s.messages.push({ role: "user", content: results });
    }
    return "Sorry, give me just a moment. Could you repeat that last part?";
  }

  /** Executes one tool call. Exposed for tests. */
  runTool(s: CallSession, name: string, input: unknown): unknown {
    const menu = this.service.getMenu();
    switch (name) {
      case "update_order": {
        if (s.placed) return { ok: false, error: `Order #${s.placed.number} is already placed. Changes to it need a staff member.` };
        const inp = input as { customer_name: string | null; order_notes: string | null; items: { menu_item_id: string; size: string | null; crust: string | null; extra_toppings: string[]; quantity: number; notes: string | null }[] };
        const lines: CartLineInput[] = (inp.items ?? []).map((i) => ({
          itemId: i.menu_item_id,
          size: (i.size ?? null) as CartLineInput["size"],
          crust: (i.crust ?? null) as CartLineInput["crust"],
          extraToppings: i.extra_toppings ?? [],
          quantity: i.quantity,
          notes: i.notes,
        }));
        s.draft = { customerName: inp.customer_name?.trim() || null, lines, notes: inp.order_notes ?? null };
        s.draftVersion += 1;
        s.draftTurn = s.turn;
        if (!lines.length) return { ok: true, draft_version: s.draftVersion, items: [], note: "Order is empty." };
        const priced = priceCart(menu, lines);
        if (!priced.ok) return { ok: false, draft_version: s.draftVersion, problems: priced.errors };
        return {
          ok: true,
          draft_version: s.draftVersion,
          customer_name: s.draft.customerName,
          missing: s.draft.customerName ? [] : ["customer first name"],
          items: priced.lines.map((l) => ({ description: l.label, quantity: l.quantity, notes: l.notes, line_total: formatCents(l.lineTotalCents) })),
          subtotal: formatCents(priced.subtotalCents),
          tax: formatCents(priced.taxCents),
          total_with_tax: formatCents(priced.totalCents),
        };
      }
      case "get_wait_time": {
        const lines = s.draft?.lines.length ? s.draft.lines : [{ itemId: "cheese", size: "large" as const, quantity: 1 }];
        const basis = s.draft?.lines.length ? "the caller's current order" : "a typical single large pizza";
        const q = this.service.quote(lines);
        if (!q.ok) return { ok: false, error: "Fix the order problems first.", problems: q.errors };
        if (!q.quote.ok) return { ok: false, error: q.quote.reason };
        s.lastQuote = { waitMin: q.quote.waitMin, readyClock: this.clock(q.quote.promisedAt), confidence: q.quote.confidence };
        return {
          ok: true,
          basis,
          ready_in_minutes: q.quote.waitMin,
          ready_at: this.clock(q.quote.promisedAt),
          confidence: q.quote.confidence === "busy" ? "uncertain — the kitchen is busy" : "normal",
          range_up_to: q.quote.rangeMaxAt ? this.clock(q.quote.rangeMaxAt) : null,
        };
      }
      case "place_order": {
        if (s.placed) {
          return { ok: true, already_placed: true, order_number: s.placed.number, ready_at: s.placed.readyClock };
        }
        const version = (input as { draft_version: number }).draft_version;
        if (!s.draft || !s.draft.lines.length) return { ok: false, error: "There is no order to place yet." };
        if (version !== s.draftVersion) {
          return { ok: false, error: `That is not the latest version of the order (latest is ${s.draftVersion}). Read the current order back and confirm again.` };
        }
        if (!s.draft.customerName) return { ok: false, error: "Ask for the caller's first name first." };
        if (s.draftTurn >= s.turn) {
          return { ok: false, error: "The order changed during this turn. Read the updated order back and get a fresh confirmation." };
        }
        if (!isClearConfirmation(s.lastUserText)) {
          return { ok: false, error: "The caller has not clearly confirmed. Read the order back and ask them to confirm." };
        }
        const res = this.service.createOrder({
          source: "phone",
          customerName: s.draft.customerName,
          phone: s.callerNumber,
          notes: s.draft.notes,
          lines: s.draft.lines,
          idempotencyKey: `phone-${s.id}`,
          callId: s.id,
        });
        const readyClock = this.clock(res.order.quotedAt ?? res.quote.promisedAt);
        s.placed = { id: res.order.id, number: res.order.number, token: res.token, readyClock, waitMin: res.quote.waitMin };
        console.info(`[phone] call ${s.id.slice(0, 8)} placed order #${res.order.number}`);
        return { ok: true, order_number: res.order.number, ready_at: readyClock, ready_in_minutes: res.quote.waitMin, total_with_tax: formatCents(res.order.totalCents) };
      }
      case "end_call":
        s.ended = true;
        return { ok: true };
      default:
        throw new PhoneError(400, `Unknown tool ${name}`);
    }
  }

  /** Test helper: create a session without the model. */
  _testSession(callerNumber: string | null = null): CallSession {
    const id = crypto.randomUUID();
    const s: CallSession = {
      id, callerNumber, messages: [], draft: null, draftVersion: 0, draftTurn: -1, turn: 0, lastUserText: "",
      busy: false, ended: false, createdAt: Date.now(), lastActivity: Date.now(), lastQuote: null, placed: null,
    };
    this.sessions.set(id, s);
    return s;
  }
}
