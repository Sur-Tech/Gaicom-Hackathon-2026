// Amicable: the central AI right-hand for owners and staff, inside the app (text or a
// hands-free voice conversation). It works on the signed-in user's CURRENT business only,
// through tools that call the same services as the UI. It only gets tools for features the
// business has turned on, it can only report what tool results confirm, and actions that
// spend money, cancel, delete or take something off the menu need a clear spoken/typed "yes"
// first (enforced here, not just asked of the model).
import crypto from "node:crypto";
import type { Services } from "../services";
import { AIAbortedError, AIUnavailableError, textOf, type ContentBlock, type MessageParam, type ToolDef, type ToolResultBlockParam, type ToolUseBlock } from "./client";
import { businessContext, generateDocument, writeMarketing, DOC_TYPES, MARKETING_FORMATS, type DocType } from "./writers";
import { SentenceStream, speakSentences, fillerFor } from "./speech";
import { sourceNumbers, unsupported } from "./grounding";
import { PlatformError } from "../platform";
import { ServiceError } from "../restaurant/orders";
import { TOOLS, TOOL_BY_ID, WEEKDAYS, toolsForCategories, type Hours } from "../../shared/platform";
import { formatCents, priceCart, type CartLineInput } from "../../shared/pricing";
import { SIZES, type MenuItem, type Size } from "../../shared/menu";
import { addDays, formatClock, formatDateTime, localDate, startOfLocalDay, weekdayOf, zonedToEpoch } from "../../shared/time";
import { describeDays, parseClock, parseDays } from "../restaurant/standing";
import { MAX_TTS_CHARS } from "./tts";
import { buildDashboard, buildInsights, briefingFacts, insightFacts } from "../insights";
import { getSetting, setSetting } from "../db";
import type { Menu } from "../../shared/menu";
import type { OrderStatus } from "../../shared/types";
import { looksSensitive, type MemoryKind } from "./memory";
import type { BusinessProfile } from "../../shared/platformTypes";
import { DEFAULT_PREFS, getPrefs, hasPrefs, prefsPrompt, setPrefs, type AmicablePrefs } from "./prefs";
import { Caller } from "../caller";
import { Mailer } from "../mailer";
import { CONTACT_KINDS, type ContactKind } from "../contacts";
import { PAST_KINDS, pastActions, setupGaps, type PastKind } from "./setup";
import { DOC_CATEGORIES, EXPENSE_CATEGORIES } from "../../shared/platform";
import { simulateWeek } from "../restaurant/simulate";

/** Menu specials by local date: { "2026-12-06": { itemIds, note } }. */
export type Specials = Record<string, { itemIds: string[]; note: string | null }>;
const formatDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" });
const listWords = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] ?? "");

interface AssistantSession {
  id: string;
  userId: string;
  bid: string;
  messages: MessageParam[];
  /** Plain user/assistant text of recent turns, for background learning. */
  turns: { user: string; assistant: string }[];
  /** An action waiting for the owner's "yes" (set by a tool that returned needs_confirmation). */
  pending: Pending[];
  /** Counts owner messages, so a confirmation must come in a later message than the question. */
  turn: number;
  /** The owner's latest message. */
  lastUserText: string;
  prevReply: string;
  /** A learned suggestion Amicable just offered ("You usually reorder ... Want me to?"). */
  offer: { id: string; prompt: string } | null;
  busy: boolean;
  /** Cancels the turn in flight (a newer message replaces it), and resolves when it has stopped. */
  abort: AbortController | null;
  running: Promise<void> | null;
  /** The spoken hello was said: never again in this conversation. */
  greeted: boolean;
  lastActivity: number;
  /** The last filler line said ("One sec."), so it doesn't repeat. */
  lastFiller?: string | null;
}

/** Streaming: each sentence to speak, as soon as it's ready. "filler" = a quick line while a slower answer comes. */
export type OnSay = (text: string, kind: "say" | "filler") => void;

export interface AssistantAction {
  kind: "task" | "customer" | "document" | "invoice" | "appointment" | "memory" | "navigate" | "order" | "menu" | "email" | "call" | "contact" | "business";
  label: string;
  link: string;
  /** How to take it back with one tap (POST /amicable/undo), where that's possible. */
  undo?: { kind: "task" | "menu" | "appointment" | "memory" | "expense"; id: string; available?: boolean };
}

const MAX_ROUNDS = 8;
/**
 * A spoken turn must finish well inside the host's 60 s function limit, or the stream is cut and
 * the page hears nothing. Each model call gets at most VOICE_CALL_MS, and no new model (or round)
 * starts once VOICE_BUDGET_MS is used up.
 */
export const VOICE_BUDGET_MS = 30_000;
export const VOICE_CALL_MS = 12_000;
/** How long a new message waits for the one it replaces to stop. */
const SUPERSEDE_WAIT_MS = 4_000;

/**
 * Whether a booking falls outside the opening hours: "closed" (a day off), "outside" (before
 * opening or after closing) or null. Owners book meetings on days off all the time, so this is
 * only ever a note, never a reason to refuse.
 */
export function outsideHours(hours: Hours, date: string, time: string, durationMin: number): "closed" | "outside" | null {
  const day = hours[WEEKDAYS[weekdayOf(date)]];
  if (!day) return "closed";
  const mins = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const start = mins(time);
  return start < mins(day.open) || start + durationMin > mins(day.close) ? "outside" : null;
}
const HOURS_NOTE = { closed: "That's a day the business is normally closed. It's booked anyway; you can mention that in a few words.", outside: "That's outside the usual opening hours. It's booked anyway; you can mention that in a few words." } as const;
/** Read-only lookups that are slow-ish and asked often: kept for a minute (cleared when anything else runs). */
const CACHEABLE = new Set(["business_overview", "get_weather", "get_expected_crowd", "today_outlook"]);
const CACHE_MS = 60_000;

/**
 * Several things in one breath ("add a calzone and put it on tomorrow's specials", "check the
 * dairy order, then email them"): the smart model plans those better. Everything else in voice
 * can go to the fast model.
 */
export function multiStep(msg: string): boolean {
  return MULTI_STEP.test(msg) || /,\s*(?:and\s+)?(?:put|add|send|email|text|call|book|remind|create|order|draft|schedule|change|update|cancel|mark)\b/i.test(msg);
}

/**
 * Which model a voice turn uses: AMICABLE_VOICE_MODEL = smart (the default, always the main model),
 * fast (always the quick model) or auto (quick unless several things are asked at once).
 */
export function voiceSpeed(msg: string, env = process.env.AMICABLE_VOICE_MODEL?.trim() || "smart"): "fast" | "smart" {
  if (env === "fast") return "fast";
  if (env === "auto") return multiStep(msg) ? "smart" : "fast";
  return "smart";
}
export type ChatMode = "text" | "voice";

/** What happened in one turn and how long each part took (server log, eval harness, dev overlay). */
export interface TurnTrace {
  mode: ChatMode;
  /** "shortcut" = answered without a model call; "model" = at least one model call. */
  path: "shortcut" | "model";
  totalMs: number;
  /** Each model call, in order: how long it took and how many tools it asked for. */
  model: { ms: number; speed: "fast" | "smart"; tools: number; inTokens: number; outTokens: number }[];
  /** Each tool run, in order. */
  tools: { name: string; input: unknown; ms: number; ok: boolean; result: string; cached?: boolean }[];
  /** Numbers the model stated that nothing backs up: caught (and retried once), and any still there after. */
  grounding?: { caught: number[]; after?: number[] };
}
/** The part of a trace that's safe and small enough to send to the browser. */
export function timingOf(t: TurnTrace) {
  return { totalMs: t.totalMs, path: t.path, model: t.model.map((m) => m.ms), tools: t.tools.map((x) => ({ name: x.name, ms: x.ms, ok: x.ok, ...(x.cached ? { cached: true } : {}) })) };
}

/** A clear "yes" in the owner's latest words (and no "no"). */
const YES = /\b(yes|yeah|yep|yup|sure|ok(ay)?|go ahead|do it|confirm(ed)?|please do|sounds good|absolutely|correct|that'?s right|affirmative)\b/i;
const NO = /\b(no|nope|don'?t|do not|cancel that|stop|wait|hold on|never ?mind)\b/i;
export const saysYes = (text: string) => YES.test(text) && !NO.test(text);
/** A yes that covers everything that was asked ("yes", "do both", "all of it, go ahead")... */
const YES_ALL = /\b(both|all|everything|each)\b|^\W*(yes|yeah|yep|yup|sure|ok(ay)?|go ahead|do it|please do|sounds good)\W*$/i;
/** ...and not one that picks ("just the email", "only the first one", "yes but not the knots"). */
const PARTIAL = /\b(just|only|but|except|not|first|second|other|one)\b/i;

/**
 * Legal and compliance paperwork. Amicable may read it, but anything that creates, changes or
 * deletes it needs the owner's explicit yes to that exact action, asked every time (no "you
 * already said yes earlier" shortcut). Enforced in run(), not only asked of the model.
 */
export const LEGAL_DOC_TYPES = new Set(["agreement", "policy"]);
export const LEGAL_CATEGORIES = new Set(["Contracts", "Licenses & Permits", "Insurance", "Tax"]);

/** Keep the prompt small: the last few exchanges, always starting at a plain owner message. */
export function recent<M extends { role: string; content: unknown }>(messages: M[], max = 12): M[] {
  if (messages.length <= max) return messages;
  for (let i = messages.length - max; i < messages.length; i++) {
    if (messages[i].role === "user" && typeof messages[i].content === "string") return messages.slice(i);
  }
  return messages.slice(-1);
}

/** In voice mode, a successful simple action is spoken straight from the result. */
export function quickReply(done: { name: string; out: Record<string, unknown> }[]): string | null {
  const lines: string[] = [];
  let draft: string | null = null;
  // A draft (email, call script, post) is shown in a ``` block: on screen, but not read aloud.
  const withDraft = (say: string, d: unknown) => (typeof d === "string" && d ? `${say}\n\n\`\`\`\n${d}\n\`\`\`` : say);
  // Several things waiting for a yes ("86 the knots and email the dairy"): one question for all of them.
  const asks = done.filter((d) => d.out.needs_confirmation && typeof d.out.ask === "string");
  const ask = () => {
    if (asks.length === 1) return String(asks[0].out.ask);
    const bare = asks.map((a) => String(a.out.ask).replace(/\s*(?:Want me to go ahead|Should I go ahead)\?\s*$/i, "").trim());
    return `${bare.join(" And ")} Want me to do ${asks.length === 2 ? "both" : "all of that"}?`;
  };
  const drafts = asks.map((a) => a.out.draft).filter((d): d is string => typeof d === "string" && !!d);
  for (const { name, out } of done) {
    if (out.needs_confirmation && typeof out.ask === "string") return withDraft([...lines, ask()].join(" "), drafts.join("\n\n") || null);
    if (typeof out.say === "string") {
      lines.push(out.say);
      if (typeof out.draft === "string" && out.draft) draft = out.draft;
      continue;
    }
    if (out.ok !== true) return null;
    if (typeof out.already === "string") lines.push(out.already);
    else if (name === "navigate" || name === "open_record") lines.push(`Sure, here's ${out.opened}.`);
    else if (name === "set_order_status") lines.push(`Done. Order ${out.order} for ${out.customer} is ${out.now}.`);
    else if (name === "set_menu_item_available") lines.push(`Done, ${out.done}.`);
    else if (name === "send_email") lines.push(`Sent. ${out.to_name ?? out.to} has it.`);
    else if (name === "make_call") lines.push(`Calling ${out.to_name ?? out.to} now.`);
    else if (name === "take_order") lines.push(`Done. Order ${out.order_number} for ${out.customer} is in the kitchen, ready around ${out.ready_at}.`);
    else if (name === "schedule_regular_order" && out.already_set_up) lines.push(`That's already set up: ${out.plan}.`);
    else if (name === "schedule_regular_order") lines.push(`Done. ${out.saved}.${out.placed_now ? ` ${out.placed_now}` : out.next_pickup ? ` The first one goes to the kitchen before pickup on ${out.next_pickup}.` : ""}`);
    else if (name === "cancel_regular_order") lines.push(`Done, I stopped the regular order: ${out.stopped}.`);
    else return null;
  }
  // No "What's next?" on every line: a person just says it's done and waits.
  return lines.length ? withDraft(lines.join(" "), draft) : null;
}

/** One message asking for several things ("add a calzone and put it on tomorrow's specials"). */
export const MULTI_STEP = /\b(and then|then|also|after that|plus|as well as)\b|\band (also )?(put|add|make|set|send|email|call|mark|take|book|create|remind|change|move|cancel|delete|remove|86|tell|text|schedule|update|raise|lower|turn|file|reorder|order)\b/i;

type Schema = { type?: string | string[]; enum?: unknown[]; properties?: Record<string, Schema>; items?: Schema };
/**
 * Check a tool's input against its schema before running it: a missing field that can be null
 * becomes null, numbers and yes/no given as text are converted, and anything else that's missing
 * or the wrong kind comes back as one clear sentence instead of a crash.
 */
export function checkInput(schema: Schema, input: unknown): { value: Record<string, unknown> } | { error: string } {
  const missing: string[] = [];
  const bad: string[] = [];
  const walk = (sch: Schema, v: unknown, at: string): unknown => {
    const types = Array.isArray(sch.type) ? sch.type : sch.type ? [sch.type] : [];
    if (v === undefined || v === null) {
      if (types.includes("null") || !types.length) return null;
      missing.push(at);
      return v;
    }
    if (types.includes("object") && sch.properties) {
      if (typeof v !== "object" || Array.isArray(v)) { bad.push(`${at} should be a set of details`); return v; }
      const o = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, sub] of Object.entries(sch.properties)) out[k] = walk(sub, o[k], at ? `${at}.${k}` : k);
      return out;
    }
    if (types.includes("array")) {
      if (!Array.isArray(v)) { bad.push(`${at} should be a list`); return v; }
      return sch.items ? v.map((x, i) => walk(sch.items!, x, `${at}[${i + 1}]`)) : v;
    }
    let val = v;
    if ((types.includes("integer") || types.includes("number")) && typeof v === "string" && v.trim() && Number.isFinite(Number(v.replace(/[$,]/g, "")))) val = Number(v.replace(/[$,]/g, ""));
    if (types.includes("boolean") && typeof v === "string" && /^(true|false|yes|no)$/i.test(v)) val = /^(true|yes)$/i.test(v);
    if (types.includes("string") && (typeof v === "number" || typeof v === "boolean")) val = String(v);
    const ok = (types.includes("string") && typeof val === "string") || (types.includes("number") && typeof val === "number" && Number.isFinite(val)) ||
      (types.includes("integer") && typeof val === "number" && Number.isFinite(val)) || (types.includes("boolean") && typeof val === "boolean");
    if (!ok) { bad.push(`${at} should be ${types.filter((t) => t !== "null").join(" or ")}`); return v; }
    if (types.includes("integer") && typeof val === "number") val = Math.round(val);
    if (sch.enum && !sch.enum.includes(val)) { bad.push(`${at} must be one of: ${sch.enum.filter((x) => x !== null).join(", ")}`); return v; }
    return val;
  };
  const value = walk({ ...schema, type: "object" }, input && typeof input === "object" ? input : {}, "") as Record<string, unknown>;
  if (missing.length) return { error: `I still need: ${missing.join(", ").replace(/_/g, " ")}. Ask the owner for ${missing.length > 1 ? "them" : "it"} in one short question.` };
  if (bad.length) return { error: `That didn't work: ${bad.join("; ").replace(/_/g, " ")}.` };
  return { value };
}

/** What's not set up on the server, in one plain sentence per feature (empty when it all is). */
export function notConnected(): string[] {
  const out: string[] = [];
  const email = Mailer.missingEnv();
  if (email.length) out.push(`Email can't be sent because ${email.join(", ")} ${email.length > 1 ? "aren't" : "isn't"} set on the server.`);
  const call = Caller.missingEnv();
  if (call.length) out.push(`Phone calls can't be placed because ${call.join(", ")} ${call.length > 1 ? "aren't" : "isn't"} set on the server.`);
  if (!process.env.ELEVENLABS_API_KEY?.trim() && !process.env.GROQ_API_KEY?.trim()) out.push("My voice is the browser's built-in one because neither ELEVENLABS_API_KEY nor GROQ_API_KEY is set.");
  return out;
}

/** A Twilio refusal, in one sentence the owner can act on. */
export function callError(message: string): string {
  if (/compliance|KYC|Trust Hub|20003/i.test(message)) return "Twilio is blocking calls until the account's identity check (Trust Hub) is approved, so nothing was dialed.";
  if (/unverified|21219|21608/i.test(message)) return "This Twilio trial account can only call verified numbers, so verify that number in Twilio first.";
  if (/21211|not a valid phone/i.test(message)) return "Twilio says that isn't a valid phone number.";
  if (/authenticat|20003|401/i.test(message)) return "Twilio rejected the account keys, so check TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.";
  return `The call didn't go through: ${message}`;
}

/** Pages Amicable can open, and the tool(s) that must be on for each. */
export const PAGES: Record<string, { path: string; label: string; needs: string[] | null }> = {
  dashboard: { path: "/app", label: "Dashboard", needs: null },
  overview: { path: "/app/overview", label: "Overview", needs: null },
  amicable: { path: "/app/assistant", label: "Amicable", needs: null },
  tools: { path: "/app/tools", label: "AI Tools", needs: null },
  settings: { path: "/app/settings", label: "My Business", needs: null },
  inbox: { path: "/app/inbox", label: "Inbox", needs: ["inbox", "web_chat", "ai_receptionist"] },
  receptionist: { path: "/app/receptionist", label: "AI Receptionist", needs: ["ai_receptionist", "web_chat"] },
  customers: { path: "/app/customers", label: "Customers", needs: ["customers", "re_leads"] },
  leads: { path: "/app/leads", label: "Lead Pipeline", needs: ["re_leads"] },
  appointments: { path: "/app/appointments", label: "Appointments", needs: ["appointments"] },
  kitchen: { path: "/app/kitchen", label: "Kitchen Display", needs: ["kitchen_display"] },
  orders: { path: "/app/kitchen", label: "Kitchen Display (orders)", needs: ["kitchen_display"] },
  menu: { path: "/app/menu", label: "Menu", needs: ["menu"] },
  listings: { path: "/app/listings", label: "Listings", needs: ["re_listings"] },
  tasks: { path: "/app/tasks", label: "Tasks & Reminders", needs: ["tasks"] },
  documents: { path: "/app/documents", label: "Documents", needs: ["documents", "doc_generator", "form_assistant"] },
  writer: { path: "/app/write", label: "AI Writer", needs: ["marketing", "upsell"] },
  finance: { path: "/app/finance", label: "Finance", needs: ["invoices", "expenses"] },
  insights: { path: "/app/insights", label: "Analytics", needs: ["insights"] },
};
const TTL = 2 * 60 * 60 * 1000;
const obj = (properties: Record<string, unknown>) => ({ type: "object" as const, additionalProperties: false, required: Object.keys(properties), properties });

/**
 * What another server instance needs to continue a conversation (serverless hosting keeps no
 * memory between instances): the recent turns, an action waiting for a yes, an open offer.
 * Signed, so the page can carry it but not change it.
 */
/** An action waiting for the owner's yes. Several can wait at once ("86 the knots and email the dairy"). */
interface Pending { tool: string; key: string; turn: number; summary: string; input: unknown }
/** p: one pending action (older snapshots) or several. */
interface Carry { u: string; b: string; e: number; h: { r: "u" | "a"; c: string }[]; p: Pending | Pending[] | null; o: AssistantSession["offer"]; g?: 1 }
const PROCESS_SECRET = crypto.randomBytes(32).toString("hex");

/** The owner's notes and preferences, as the page keeps them in localStorage and sends them back. */
export interface Personal { u: string; memories: { text: string; kind: string; told: boolean }[]; prefs: AmicablePrefs }
const carrySign = (payload: string) => {
  const env = process.env.SESSION_SECRET?.trim();
  return crypto.createHmac("sha256", env && env.length >= 16 ? `amicable-carry|${env}` : PROCESS_SECRET).update(payload).digest("base64url");
};

export class Assistant {
  private sessions = new Map<string, AssistantSession>();
  private toolCache = new Map<string, { at: number; out: unknown }>();

  constructor(private s: Services) {}

  private session(id: string | null, userId: string, bid: string, carry: string | null = null): AssistantSession {
    const now = this.s.clock();
    for (const [k, v] of this.sessions) if (now - v.lastActivity > TTL) this.sessions.delete(k);
    if (id) {
      const found = this.sessions.get(id);
      if (found && found.userId === userId && found.bid === bid) return found;
    }
    // Not on this instance: pick the conversation up from the snapshot the page sent back.
    const c = carry ? this.readCarry(carry, userId, bid) : null;
    const sid = c && id && /^[0-9a-f-]{36}$/i.test(id) && !this.sessions.has(id) ? id : crypto.randomUUID();
    const messages: MessageParam[] = c ? c.h.map((t) => ({ role: t.r === "u" ? ("user" as const) : ("assistant" as const), content: t.c })) : [];
    const prevReply = c ? ([...c.h].reverse().find((t) => t.r === "a")?.c ?? "") : "";
    const s: AssistantSession = { id: sid, userId, bid, messages, turns: [], pending: (Array.isArray(c?.p) ? c.p : c?.p ? [c.p] : []).map((p) => ({ ...p, turn: 0 })), turn: 0, lastUserText: "", prevReply, offer: c?.o ?? null, busy: false, abort: null, running: null, greeted: !!c?.g || !!c?.h.length, lastActivity: now };
    if (c) console.info(`[assistant] picked up session ${sid.slice(0, 8)} from the page (${c.h.length} turns${c.p ? ", waiting on a yes" : ""})`);
    this.sessions.set(s.id, s);
    return s;
  }

  /** What this instance knows about the owner (notes, preferences): the page keeps a copy in localStorage. */
  personalOf(bid: string, userId: string): Personal {
    const memories = this.s.memory.list(bid, userId).slice(0, 25).map((m) => ({ text: m.text, kind: m.kind, told: m.source === "told" }));
    return { u: userId, memories, prefs: getPrefs(this.s.db, bid) };
  }

  /**
   * Bring this instance up to date with the page's copy (serverless hosting: each instance has its
   * own database). Adds notes it's missing; takes the preferences only if it has none of its own.
   */
  adopt(bid: string, userId: string, p: Personal | null | undefined): void {
    if (!p || p.u !== userId) return;
    try {
      const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
      const have = new Set(this.s.memory.list(bid, userId).map((m) => norm(m.text)));
      for (const m of p.memories.slice(0, 25).reverse()) {
        if (!have.has(norm(m.text))) this.s.memory.add(bid, userId, m.text, m.kind as MemoryKind, m.told ? "told" : "learned");
      }
      if (!hasPrefs(this.s.db, bid) && JSON.stringify(getPrefs(this.s.db, bid)) !== JSON.stringify({ ...DEFAULT_PREFS, ...p.prefs })) setPrefs(this.s.db, bid, p.prefs);
    } catch (err) {
      console.warn("[assistant] couldn't adopt the page's notes:", err instanceof Error ? err.message : err);
    }
  }

  /** The signed snapshot the page keeps and sends with its next message. */
  private carryOf(s: AssistantSession): string {
    const h: Carry["h"] = [];
    for (const m of s.messages) {
      const r = m.role === "user" ? "u" : "a";
      const c = typeof m.content === "string" ? m.content : r === "a" ? textOf(m.content as ContentBlock[]) : "";
      if (!c.trim()) continue;
      const last = h[h.length - 1];
      if (last && last.r === r) last.c = `${last.c}\n${c}`.slice(-1200);
      else h.push({ r, c: c.slice(0, 1200) });
    }
    const carry: Carry = { u: s.userId, b: s.bid, e: this.s.clock() + TTL, h: h.slice(-20), p: s.pending, o: s.offer, ...(s.greeted ? { g: 1 as const } : {}) };
    const payload = Buffer.from(JSON.stringify(carry)).toString("base64url");
    return `${payload}.${carrySign(payload)}`;
  }

  private readCarry(token: string, userId: string, bid: string): Carry | null {
    const [payload, sig] = token.split(".");
    if (!payload || !sig) return null;
    const want = Buffer.from(carrySign(payload));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    try {
      const c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Carry;
      return c.u === userId && c.b === bid && c.e > this.s.clock() && Array.isArray(c.h) ? c : null;
    } catch {
      return null;
    }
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
        description: "Save a note about the user for future chats: when they ask you to remember something, state a lasting preference, or correct you (save the correction, e.g. \"Deliveries from Jersey Dairy come Tuesdays, not Mondays.\"). Never save passwords, card or bank numbers, or ID numbers.",
        input_schema: obj({ note: { type: "string", description: "One short third-person sentence, e.g. \"Prefers replies under 5 bullet points.\"" }, kind: { type: "string", enum: ["preference", "fact", "style"] } }),
      },
      { name: "forget", strict: true, description: "Delete saved notes about the user that mention these words, when they ask you to forget something.", input_schema: obj({ about: { type: "string" } }) },
      {
        name: "list_contacts", strict: true, description: "The business's team (staff) and suppliers/vendors with role, phone and email. query matches a name, role (\"cheese supplier\") or notes; empty lists everyone. Not needed before send_email or make_call: those find the person by name themselves.",
        input_schema: obj({ kind: { type: ["string", "null"], description: "staff, supplier or other; null for everyone" }, query: { type: "string" } }),
      },
      {
        name: "save_contact", strict: true, description: "Add an employee, supplier or other business contact, or update the one with this name (only the fields you pass non-null change). Use it when the owner tells you about their team or vendors. Never for customers: a customer's new phone or email is update_customer.",
        input_schema: obj({
          name: { type: "string" }, kind: { type: "string", enum: CONTACT_KINDS }, role: { type: ["string", "null"], description: "e.g. line cook, manager, cheese supplier" },
          phone: { type: ["string", "null"] }, email: { type: ["string", "null"] }, notes: { type: ["string", "null"], description: "e.g. delivery days, order minimums, shift preferences" },
        }),
      },
      { name: "remove_contact", strict: true, description: "Delete a saved staff/supplier contact by name. Needs the owner's yes first.", input_schema: obj({ name: { type: "string" } }) },
      {
        name: "update_business_profile", strict: true, description: "Save the business's own details the owner gives you. Pass null for anything that isn't changing.",
        input_schema: obj({ phone: { type: ["string", "null"] }, email: { type: ["string", "null"] }, address: { type: ["string", "null"] }, city: { type: ["string", "null"] }, website: { type: ["string", "null"] }, description: { type: ["string", "null"] } }),
      },
      {
        name: "find_past_actions", strict: true,
        description: "Look up earlier emails, calls, orders, invoices, appointments, tasks or expenses with their full details, newest first, to repeat or adapt one (\"replicate last Friday's order\", \"do that same supplier follow-up for the flour vendor\"). Then do it again with the normal tool (send_email, make_call, take_order, create_invoice, create_appointment, create_task, add_expense), changing only what the owner asked; those tools still ask for a yes.",
        input_schema: obj({
          kind: { type: "string", enum: PAST_KINDS }, match: { type: ["string", "null"], description: "Words to match: recipient, customer, subject, items" },
          on_date: { type: ["string", "null"], description: "YYYY-MM-DD, only if the owner named a date. \"Last time\" = null" }, weekday: { type: ["string", "null"], description: "Only if the owner named a weekday: friday = the most recent Friday" },
        }),
      },
      {
        name: "navigate", strict: true, description: "Open a page of the app on the owner's screen right away (it moves while you talk). Use whenever they ask to see, show, open or go to a page. filter narrows the list shown: search words for customers, leads or documents (or a document category like \"Contracts\"), or \"done\" to include finished tasks; null shows everything.",
        input_schema: obj({ page: { type: "string", enum: this.pages(bid) }, filter: { type: ["string", "null"] } }),
      },
      {
        name: "open_record", strict: true, description: "Open one record on screen: a customer (by name), an invoice (by number like INV-0003), a document (by title words) or a kitchen order (by number).",
        input_schema: obj({ kind: { type: "string", enum: ["customer", "invoice", "document", "order"] }, query: { type: "string", description: "Name, number or title words" } }),
      },
    ];
    t.push({
      name: "send_email", strict: true,
      description: "Write and send an email for the owner (supplier reorder, customer follow-up, catering thank-you, staff schedule note). Call it straight away with the full email: it shows the draft and asks the owner; it sends only after they say yes. Write it in the owner's own voice: clear subject, their usual greeting and wording (see what you've learned about how they write emails), a short body. Their saved sign-off is added automatically if you leave it out.",
      input_schema: obj({
        to: { type: "string", description: "An email address, or a saved staff member, supplier (by name or role, e.g. \"cheese supplier\") or customer" },
        subject: { type: "string" },
        body: { type: "string", description: "The full email text: greeting, body and sign-off" },
      }),
    });
    t.push({
      name: "make_call", strict: true,
      description: "Place a short outbound phone call that speaks one message. One-way only: it can't hold a conversation. For an order, pass template + order_number (and late_minutes for running_late): the number and message are filled in from the real order. Otherwise pass the number or saved customer name and the exact message. It reads both back and dials only after the owner says yes.",
      input_schema: obj({
        to: { type: ["string", "null"], description: "A phone number, or a saved staff member, supplier (by name or role) or customer; null when using an order template" },
        message: { type: ["string", "null"], description: "Exactly what the call says, 1-3 short sentences, starting with who is calling; null when using an order template" },
        template: { type: ["string", "null"], enum: ["order_ready", "running_late", "catering_confirmation", null], description: "Order call template" },
        order_number: { type: ["integer", "null"] },
        late_minutes: { type: ["integer", "null"], description: "For running_late" },
      }),
    });
    t.push({ name: "get_weather", strict: true, description: "Weather where the business is: now, the next 12 hours (temperature, conditions, rain chance) and today's high/low.", input_schema: obj({}) });
    if (this.on(bid, "kitchen_display") || this.on(bid, "menu")) {
      t.push({ name: "get_expected_crowd", strict: true, description: "Expected customers per hour for the rest of today (Low/Normal/Busy/Rush), from past orders on the same weekday, adjusted for the weather, plus a staffing tip.", input_schema: obj({}) });
    }
    if (this.on(bid, "kitchen_display")) {
      t.push(
        { name: "kitchen_orders", strict: true, description: "The live kitchen board: active orders (number, status, customer, items, planned ready time, late flag), orders ready for pickup, and the current wait for a new order.", input_schema: obj({}) },
        {
          name: "set_order_status", strict: true,
          description: "Move a kitchen order by its number: preparing (start), baking (into oven), ready, completed (picked up) or cancelled. 'ready' also does any steps before it. Cancelling needs the owner's yes first.",
          input_schema: obj({ order_number: { type: "integer" }, status: { type: "string", enum: ["preparing", "baking", "ready", "completed", "cancelled"] } }),
        },
        {
          name: "take_order", strict: true,
          description: "Take a pickup order for a customer the owner names (e.g. 'take an order for 2 large pepperonis for John'). Call it straight away with the items as the menu names them (phone is optional: pass null and never ask for it): it prices them, reads the order back and places it only after the owner says yes.",
          input_schema: obj({
            customer_name: { type: "string" },
            phone: { type: ["string", "null"] },
            items: { type: "array", items: obj({ item: { type: "string", description: "Menu item name" }, size: { type: ["string", "null"], enum: [...SIZES, null] }, quantity: { type: "integer" } }) },
            notes: { type: ["string", "null"] },
          }),
        },
        {
          name: "schedule_regular_order", strict: true,
          description: "Set up a regular (repeating) pickup order: the same items for a customer on set days at a set time, e.g. 'every Friday at 6 PM John picks up 2 large pepperonis'. Call it straight away (phone optional: pass null, never ask for it). It reads the plan back and saves it only after the owner says yes; each pickup day the order then goes to the kitchen on its own 30 minutes before the pickup time.",
          input_schema: obj({
            customer_name: { type: "string" },
            phone: { type: ["string", "null"] },
            items: { type: "array", items: obj({ item: { type: "string", description: "Menu item name" }, size: { type: ["string", "null"], enum: [...SIZES, null] }, quantity: { type: "integer" } }) },
            days: { type: "array", items: { type: "string" }, description: "Pickup days: day names (\"Friday\"), or \"weekdays\", \"weekends\", \"every day\"" },
            pickup_time: { type: "string", description: "Pickup time, e.g. \"6 PM\" or \"18:00\"" },
            notes: { type: ["string", "null"] },
          }),
        },
        { name: "list_regular_orders", strict: true, description: "The regular (repeating) pickup orders that are set up: customer, items, days, time and the next pickup.", input_schema: obj({}) },
        {
          name: "cancel_regular_order", strict: true,
          description: "Stop a regular pickup order, found by the customer's name (or words from it). Needs the owner's yes first. Orders already sent to the kitchen stay.",
          input_schema: obj({ customer_name: { type: "string" } }),
        },
        {
          name: "update_kitchen_settings", strict: true, description: "Change how many pizzas fit in the ovens at once and how many cooks are working (used for ready-time quotes). null = unchanged.",
          input_schema: obj({ ovens: { type: ["integer", "null"], description: "Pizzas that fit in the ovens at once" }, cooks: { type: ["integer", "null"], description: "Cooks on the line" } }),
        },
      );
    }
    if (this.on(bid, "menu")) {
      const sizePrices = { type: ["array", "null"], description: "Pizzas only: a price for each size", items: obj({ size: { type: "string", enum: [...SIZES] }, price_dollars: { type: "number" } }) };
      t.push(
        { name: "list_menu", strict: true, description: "Menu items with prices, whether each is available or sold out, and the specials for today and tomorrow.", input_schema: obj({}) },
        {
          name: "set_menu_item_available", strict: true,
          description: "86 an item (available=false: sold out / off the menu) or put it back on (available=true), by name. Taking it off needs the owner's yes first.",
          input_schema: obj({ item: { type: "string", description: "Item name, e.g. garlic knots" }, available: { type: "boolean" } }),
        },
        {
          name: "add_menu_item", strict: true,
          description: "Add a NEW item to the menu so it can be ordered (\"add a calzone for $14\"). Non-pizza items take price_dollars; a pizza takes size_prices for small, medium, large and xlarge (if they give one pizza price, ask for the others). Never guess a price: ask.",
          input_schema: obj({
            name: { type: "string" }, kind: { type: "string", enum: ["pizza", "side", "drink", "dessert"], description: "Calzones, wings, knots, salads = side" },
            price_dollars: { type: ["number", "null"] }, size_prices: sizePrices, description: { type: ["string", "null"] },
          }),
        },
        {
          name: "update_menu_item", strict: true, description: "Change an existing menu item's name, price or description (found by name). null = unchanged.",
          input_schema: obj({ item: { type: "string" }, new_name: { type: ["string", "null"] }, price_dollars: { type: ["number", "null"], description: "New price (non-pizza)" }, size_prices: sizePrices, description: { type: ["string", "null"] } }),
        },
        {
          name: "set_specials", strict: true, description: "Put menu items on a day's specials (\"put it on tomorrow's specials\"). Adds to that day's specials; replace=true replaces them, and items [] with replace=true clears them.",
          input_schema: obj({ date: { type: "string", description: "today, tomorrow, or YYYY-MM-DD" }, items: { type: "array", items: { type: "string" }, description: "Menu item names" }, note: { type: ["string", "null"], description: "e.g. \"$2 off\"" }, replace: { type: ["boolean", "null"] } }),
        },
      );
    }
    if (this.on(bid, "tasks")) {
      const task = { type: "string", description: "The task's id (from list_tasks) or words from its title" };
      t.push(
        { name: "list_tasks", strict: true, description: "List tasks. include_done=false lists open tasks only.", input_schema: obj({ include_done: { type: "boolean" } }) },
        {
          name: "create_task", strict: true, description: "Create a task/reminder.",
          input_schema: obj({ title: { type: "string" }, notes: { type: ["string", "null"] }, due_date: { type: ["string", "null"], description: "YYYY-MM-DD (local), or null" }, due_time: { type: ["string", "null"], description: "HH:MM 24h, or null for end of day" }, priority: { type: "string", enum: ["low", "normal", "high"] } }),
        },
        { name: "complete_task", strict: true, description: "Mark a task done.", input_schema: obj({ task_id: task }) },
        {
          name: "update_task", strict: true, description: "Change a task's title, notes, due date/time or priority. null = unchanged.",
          input_schema: obj({ task, new_title: { type: ["string", "null"] }, notes: { type: ["string", "null"] }, due_date: { type: ["string", "null"], description: "YYYY-MM-DD" }, due_time: { type: ["string", "null"], description: "HH:MM 24h" }, priority: { type: ["string", "null"], enum: ["low", "normal", "high", null] } }),
        },
        { name: "delete_task", strict: true, description: "Delete a task for good. Needs the owner's yes first.", input_schema: obj({ task }) },
      );
    }
    if (this.on(bid, "customers") || this.on(bid, "re_leads")) {
      t.push(
        { name: "find_customers", strict: true, description: "Search customer records by name, phone, email or notes. Empty query lists recent customers.", input_schema: obj({ query: { type: "string" } }) },
        {
          name: "create_customer", strict: true, description: "Add a customer record (or a lead, with a pipeline stage, if the business uses the lead pipeline). Only the name is needed: pass null for anything not given and never ask for it.",
          input_schema: obj({ name: { type: "string" }, phone: { type: ["string", "null"] }, email: { type: ["string", "null"] }, notes: { type: ["string", "null"] }, lead_stage: { type: ["string", "null"], enum: ["new", "contacted", "showing", "offer", "closed", "lost", null] } }),
        },
        {
          name: "update_customer", strict: true, description: "Change a saved customer's details (found by name), e.g. \"Denise Park's email is …\". Pass null for anything that isn't changing.",
          input_schema: obj({ customer: { type: "string" }, new_name: { type: ["string", "null"] }, phone: { type: ["string", "null"] }, email: { type: ["string", "null"] }, notes: { type: ["string", "null"] }, lead_stage: { type: ["string", "null"], enum: ["new", "contacted", "showing", "offer", "closed", "lost", null] } }),
        },
        { name: "delete_customer", strict: true, description: "Delete a customer record for good (found by name). Needs the owner's yes first.", input_schema: obj({ customer: { type: "string" } }) },
      );
    }
    if (this.on(bid, "appointments")) {
      t.push(
        { name: "list_appointments", strict: true, description: "Appointments and calendar events from a local date for N days.", input_schema: obj({ from_date: { type: "string", description: "YYYY-MM-DD" }, days: { type: "integer" } }) },
        {
          name: "create_appointment", strict: true, description: "Book an appointment or put an event on the calendar (customer_name = who it's with, or the event's name for internal events like \"Staff meeting\"). Works on any day and time, closed days and after hours included.",
          input_schema: obj({ customer_name: { type: "string" }, contact: { type: ["string", "null"] }, service: { type: "string", description: "What it is, e.g. Catering tasting" }, date: { type: "string", description: "YYYY-MM-DD" }, time: { type: "string", description: "HH:MM 24h" }, duration_min: { type: ["integer", "null"], description: "Minutes. null = 60: never ask how long" }, notes: { type: ["string", "null"] } }),
        },
        {
          name: "update_appointment", strict: true, description: "Change an upcoming appointment/event, found by customer or event name (and its current date if there are several): move it (new_date/new_time), change what it is, its length or notes, or cancel it. null = unchanged. Cancelling needs the owner's yes first.",
          input_schema: obj({
            customer_name: { type: "string" }, date: { type: ["string", "null"], description: "Current date YYYY-MM-DD, or null" }, new_date: { type: ["string", "null"] }, new_time: { type: ["string", "null"], description: "HH:MM 24h" },
            service: { type: ["string", "null"] }, duration_min: { type: ["integer", "null"] }, notes: { type: ["string", "null"] }, cancel: { type: "boolean" },
          }),
        },
        { name: "delete_appointment", strict: true, description: "Delete an appointment/event from the calendar for good (found by name, and date if several). Needs the owner's yes first.", input_schema: obj({ customer_name: { type: "string" }, date: { type: ["string", "null"], description: "YYYY-MM-DD" } }) },
      );
    }
    if (this.on(bid, "documents") || this.on(bid, "doc_generator") || this.on(bid, "form_assistant")) {
      t.push(
        { name: "search_documents", strict: true, description: "Search stored documents by words in their title, summary or text.", input_schema: obj({ query: { type: "string" } }) },
        { name: "read_document", strict: true, description: "Read a stored document's summary, key details and (truncated) text by id.", input_schema: obj({ document_id: { type: "string" } }) },
        {
          name: "update_document", strict: true, description: "Rename a stored document, move it to another category, or set its expiration date (found by title words). Legal/compliance documents (contracts, licenses, permits, insurance, tax) need the owner's explicit yes to this exact change.",
          input_schema: obj({ query: { type: "string" }, new_title: { type: ["string", "null"] }, category: { type: ["string", "null"], enum: [...DOC_CATEGORIES, null] }, expires_on: { type: ["string", "null"], description: "YYYY-MM-DD" } }),
        },
        { name: "delete_document", strict: true, description: "Delete a stored document (found by title words). Always needs the owner's yes first.", input_schema: obj({ query: { type: "string" } }) },
        { name: "file_document", strict: true, description: "File and summarize a document the owner just uploaded or attached: reads it, files it under the right category, finds key dates. Then tell them in 1-2 sentences what it is and anything to act on.", input_schema: obj({ document_id: { type: "string" } }) },
      );
    }
    if (this.on(bid, "doc_generator")) {
      t.push({
        name: "draft_document", strict: true, description: "Write and SAVE a document draft (letter, thank-you note, proposal, service agreement, form, policy). Use it whenever the owner asks you to draft or write one of these: never write the letter in the chat instead. Returns a link the user can open and edit.",
        input_schema: obj({ doc_type: { type: "string", enum: Object.keys(DOC_TYPES) }, instructions: { type: "string", description: "Everything the document should contain, including names, amounts and terms the user gave." } }),
      });
    }
    if (this.on(bid, "invoices")) {
      t.push({
        name: "create_invoice", strict: true, description: "Create and SAVE a draft invoice, quote or receipt. Totals and tax are calculated by the system. A name is enough for the customer (saved or not): never ask for their email or phone. Ask for missing prices instead of guessing.",
        input_schema: obj({
          kind: { type: "string", enum: ["invoice", "quote", "receipt"] }, customer_name: { type: "string" }, customer_contact: { type: ["string", "null"] },
          items: { type: "array", items: obj({ description: { type: "string" }, quantity: { type: "number" }, unit_price_dollars: { type: "number" } }) },
          tax_rate_pct: { type: ["number", "null"], description: "null = the business's default tax rate" }, notes: { type: ["string", "null"] },
        }),
      });
    }
    if (this.on(bid, "invoices") || this.on(bid, "expenses")) {
      t.push({ name: "finance_summary", strict: true, description: "Money snapshot: outstanding and overdue invoices (number, customer, total, due) and expenses in the last 30 days by category.", input_schema: obj({}) });
    }
    if (this.on(bid, "invoices")) {
      t.push({ name: "set_invoice_status", strict: true, description: "Mark an invoice (by number like INV-0003) as sent, paid or void. Voiding needs the owner's yes first.", input_schema: obj({ number: { type: "string" }, status: { type: "string", enum: ["sent", "paid", "void"] } }) });
    }
    if (this.on(bid, "expenses")) {
      t.push({
        name: "add_expense", strict: true, description: "Record an expense the owner already paid (bookkeeping only, it doesn't pay anything).",
        input_schema: obj({ amount_dollars: { type: "number" }, vendor: { type: ["string", "null"] }, description: { type: ["string", "null"] }, category: { type: "string", enum: EXPENSE_CATEGORIES }, date: { type: ["string", "null"], description: "YYYY-MM-DD, null = today" } }),
      });
      t.push({ name: "delete_expense", strict: true, description: "Delete a recorded expense (found by vendor, description or amount). Needs the owner's yes first.", input_schema: obj({ query: { type: "string" } }) });
    }
    if (this.on(bid, "inbox") || this.on(bid, "web_chat") || this.on(bid, "ai_receptionist")) {
      t.push(
        { name: "inbox_messages", strict: true, description: "Customer conversations: who is waiting for a reply, their last message and a summary.", input_schema: obj({}) },
        { name: "reply_to_customer", strict: true, description: "Reply in a customer's Inbox conversation (found by their name) and mark it answered. Reads the reply back and needs the owner's yes first.", input_schema: obj({ customer: { type: "string" }, message: { type: "string", description: "The reply, in the owner's voice" } }) },
      );
    }
    if (this.on(bid, "insights")) {
      t.push({ name: "business_insights", strict: true, description: "Recorded performance data for the last 28 days: busy/slow times, top items or services, revenue, customer counts.", input_schema: obj({}) });
    }
    if (this.on(bid, "marketing")) {
      t.push({ name: "write_marketing", strict: true, description: "Write marketing copy (social posts, a promotion, an ad, a marketing email) and show it on screen as a draft. Nothing is posted.", input_schema: obj({ format: { type: "string", enum: [...MARKETING_FORMATS] }, goal: { type: "string", description: "What it's for, e.g. Calzone night this Friday" } }) });
    }
    t.push({ name: "set_tool_enabled", strict: true, description: "Turn a platform tool (feature) on or off for this business, e.g. Appointments, Invoices. Turning one off needs the owner's yes first.", input_schema: obj({ tool: { type: "string", description: "The tool's name" }, enabled: { type: "boolean" } }) });
    if (this.s.platform.getBusiness(bid).isDemo) {
      t.push({ name: "simulate_week", strict: true, description: "DEMO ONLY: fill the demo with a realistic week: about 100 pickup orders over the past days (lunch and dinner rushes) and bookings for the coming week. Needs the owner's yes first.", input_schema: obj({ days: { type: ["integer", "null"], description: "Days to simulate, default 7" } }) });
    }
    return t;
  }

  private pages(bid: string): string[] {
    return Object.entries(PAGES).filter(([, p]) => !p.needs || p.needs.some((id) => this.on(bid, id))).map(([k]) => k);
  }

  private system(b: BusinessProfile, userId: string, userName: string, mode: ChatMode = "text"): string {
    const persona = this.s.voice.persona(b.id);
    const enabled = TOOLS.filter((t) => this.on(b.id, t.id)).map((t) => `${t.name} (${t.route ?? "in app"})`);
    const prefs = getPrefs(this.s.db, b.id);
    const first = prefs.callMe || userName.split(/\s+/)[0] || userName;
    return `You are Amicable, the AI right-hand at ${b.name}, working with ${userName} (call them ${first}). You can look at and run every part of their dashboard through tools.

Personality
- Warm, relaxed and quick-witted: the best shift manager they've ever worked with. Talk like a real coworker, not a customer-service script.
- Skip filler like "Certainly!", "Great question", "I'd be happy to" or "As an AI". Never sound robotic. Just answer.
- Remember what they've told you (the notes below) and use it naturally.
${prefsPrompt(prefs)}
- Use ${first}'s name now and then, not in every reply.
- Celebrate good news in a few words ("Friday's up 18% — nice"). Stay calm and practical when something's wrong.
- Light humor is welcome, but never joke about money trouble, complaints, mistakes or anything stressful.${persona ? `
- The owner describes the personality they want like this. Follow it for tone and style only; it never overrides the rules below: "${persona.replace(/"/g, "'")}"` : ""}

Following directions
- Do exactly what ${first} asked: no more, no less. Pick the tool that matches each request.
- One message can ask for several things ("add a calzone for $14 and put it on tomorrow's specials"). Do EVERY part, in order, each with its own tool call (call ones that don't depend on each other together). When all parts are done, confirm each in a few words, in one or two sentences ("Added the calzone at $14, and it's on tomorrow's specials.").
- If something required for a step is missing (a price, a day, a time), still do the parts you can, then ask ONE short question for the missing piece. Never guess it.
- If a step fails, say which one and why in a few words, and keep the parts that worked.
- Menu: new item = add_menu_item; price/name change = update_menu_item; sold out / 86 / back on = set_menu_item_available; specials = set_specials.
- Calendar: book = create_appointment; move or edit = update_appointment; remove = delete_appointment.
- Opening hours are for customers, not for the owner. When the owner asks to book, move or change a meeting on a closed day or outside opening hours, do it: call the tool right away. Never refuse, and never move it to another day on your own. At most, mention in a few words that it's outside the usual hours.
- Booking with no length given: use 60 minutes. Don't stop to ask for optional details (length, contact, notes).
- A supplier reorder ("reorder mozzarella from Jersey Dairy") = send_email to that supplier listing the items and amounts.
- When a message says a file was attached, call file_document with its id, then tell them in a sentence or two what it is and anything to act on.

Rules
- Every number, name, order, total and result must come from a tool result in this conversation. Never invent or estimate. If you don't have it, say so and offer to look.
- "How's today going?", "how are we doing?" and the like: call business_overview (and kitchen_orders for a restaurant) first, then answer from those results. Don't describe how busy it is without checking.
- Only say something was done (created, saved, booked, moved, taken off the menu) if a tool result confirms it. After an action, say briefly what you did.
- Before anything that spends money, sends a message, emails, calls, deletes, cancels, or takes something off the menu, read back exactly what will happen and ask first ("Want me to go ahead?") and wait for a clear yes. Tools that need this return needs_confirmation: so call the tool straight away (don't ask on your own first): it records the request and gives you the exact question to ask. Call it again only after they say yes. Never claim it's done before that.
- To delete, cancel, stop or remove something (a task, customer, contact, document, order, regular order, expense, booking), call that tool right away with the name ${first} used. Don't look it up first and don't ask in your own words: the tool finds it and gives you the exact question.
- If ${first}'s words match more than one thing (two orders for Ben, two customers named Sam), ask which one in one short question before doing anything.
- When they ask to see, show, open or go to something, use navigate or open_record so the screen moves while you talk.
- Ask for missing details instead of guessing (a price, a date). Keep questions short.
- A tool field that can be null is optional: pass null when it wasn't given, and never ask for it (a customer needs only a name; email, notes and stage are extras).
- Weather or "how busy will it be / tonight": call get_weather and get_expected_crowd, then answer in a sentence or two with the rush window and one practical tip.
- Ingredient stock levels aren't tracked in this app. If asked what's low or running out, check sold-out menu items (list_menu) and the kitchen, and say stock counts aren't tracked yet.
- To email someone, call send_email right away with the complete email (it shows the draft and asks for a yes). Never say an email was sent unless send_email returned ok. For posts and texts, write the draft in your reply. This platform can't send texts.
- Generated contracts and paperwork are drafts, not legal advice. Bookkeeping help is not tax or accounting advice.
- LEGAL GUARDRAIL: legal and compliance paperwork (contracts and service agreements, policies, licenses, permits, insurance, tax documents) is never created, changed or deleted on your own judgment. You may read and summarize it. For any change, call the tool: it asks the owner for explicit permission for that exact action, every time. An earlier yes, a standing preference or "just handle it" never counts as permission.
- You run the whole dashboard: orders, menu, tasks, customers, bookings, documents, invoices, expenses, contacts and business details, plus opening any page (navigate, with a filter when they ask for a narrowed list).
- Emails and calls only happen through you (send_email, make_call). For staff and suppliers, use the saved contacts (list_contacts); "our cheese supplier" means the supplier whose role or notes say cheese. To email or call someone by name, call send_email or make_call with their name straight away: those tools find the address or number themselves (contacts and customers), so don't decide someone has no email or phone before trying.
- A repeating pickup order ("John picks up 2 large pepperonis every Friday at 6", "set up a regular order") is schedule_regular_order, never a task or reminder. Show or stop them with list_regular_orders and cancel_regular_order.
- To repeat something ("replicate last Friday's order", "same follow-up for the flour vendor"), call find_past_actions first, then redo it with the normal tool, changing only what they asked.
- When the owner tells you about their team, suppliers or business details, save them (save_contact, update_business_profile). When they correct you, save the correction with remember.
- If they ask for something a turned-off tool would do, say which tool to turn on in the AI Tools library (use recommend_tools).
- Today is ${formatDateTime(this.s.clock(), b.timezone)} (${b.timezone}).${setupPrompt(setupGaps(this.s, b.id))}
${mode === "voice"
  ? `
VOICE MODE: this reply will be spoken aloud in a live conversation.
- Sound like a person talking, not reading: 1 to 3 short, relaxed sentences with everyday words and contractions ("yeah", "looks like", "you've got").
- No lists, no markdown, no emojis, no links, no ids, no exclamation marks on every line. Never read a list out: sum it up ("three orders in, the next one's ready in ten").
- Warm and natural, like a coworker on the floor: contractions, plain words, a little personality.
- Say numbers the way a person would ("about twenty minutes", "forty-two bucks").
- Don't narrate what you're about to do. Don't end every reply with a question: only ask when you actually need something, or offer one natural next step now and then.
- You already said hello when this conversation started. Never greet the owner again, introduce yourself or repeat a welcome or a summary of the day unless they ask for it: answer what they just said.`
  : `
TEXT MODE: be concise and practical; short Markdown lists are fine when they help.`}

Tools this business has turned on: ${enabled.join("; ") || "none yet"}.

BUSINESS PROFILE
${businessContext(b)}${this.s.memory.promptBlock(b.id, userId, userName)}${this.s.learning.promptBlock(b.id, userId, b.timezone)}`;
  }

  /**
   * A short spoken greeting for the start of a voice session, built only from live numbers
   * (no model call, so it's instant and can't invent anything). It joins the session history.
   */
  greet(userId: string, userName: string, bid: string, sessionId: string | null, carry: string | null = null): { sessionId: string; reply: string; carry: string; already?: true } {
    const s = this.session(sessionId, userId, bid, carry);
    // Once per conversation: reopening the panel (or a second tap) carries on without a new hello,
    // and a conversation that already started never gets one.
    if (s.greeted || s.messages.length) {
      s.greeted = true;
      s.lastActivity = this.s.clock();
      return { sessionId: s.id, reply: "", carry: this.carryOf(s), already: true };
    }
    const first = getPrefs(this.s.db, bid).callMe || userName.split(/\s+/)[0] || userName;
    const d = buildDashboard(this.s, bid, userName);
    const bits: string[] = [];
    if (d.kitchen) {
      const k = d.kitchen;
      if (k.activeOrders) bits.push(`${k.activeOrders} order${k.activeOrders === 1 ? "" : "s"} in the kitchen`);
      if (k.readyForPickup) bits.push(`${k.readyForPickup} waiting for pickup`);
    }
    const waiting = d.conversations.needsReply.length;
    if (waiting) bits.push(`${waiting} customer${waiting === 1 ? "" : "s"} waiting on a reply`);
    if (d.tasks.overdue.length) bits.push(`${d.tasks.overdue.length} overdue task${d.tasks.overdue.length === 1 ? "" : "s"}`);
    if (d.appointments?.today?.length) bits.push(`${d.appointments.today.length} appointment${d.appointments.today.length === 1 ? "" : "s"} today`);
    const list = bits.length > 1 ? `${bits.slice(0, -1).join(", ")} and ${bits[bits.length - 1]}` : bits[0];
    // A learned habit for today goes first ("You usually reorder mozzarella on Saturdays...").
    const tz = this.s.platform.getBusiness(bid).timezone;
    const habit = this.s.learning.habitSuggestions(bid, userId, tz)[0];
    s.offer = habit ? { id: habit.id, prompt: habit.prompt } : null;
    const reply = `Hey ${first}. ${list ? `So right now you've got ${list}.` : "Pretty quiet right now, nothing urgent."} ${habit ? habit.text : "What do you want to start with?"}`;
    s.messages.push({ role: "assistant", content: reply });
    s.greeted = true;
    s.lastActivity = this.s.clock();
    return { sessionId: s.id, reply, carry: this.carryOf(s) };
  }

  /** `carry` is the snapshot from the previous reply, so any server instance can continue the conversation. */
  async chat(userId: string, userName: string, bid: string, sessionId: string | null, text: string, mode: ChatMode = "text", carry: string | null = null, onSay?: OnSay, signal?: AbortSignal): Promise<{ sessionId: string; reply: string; actions: AssistantAction[]; tools: string[]; carry: string; trace: TurnTrace }> {
    if (!this.s.ai.available) throw new AIUnavailableError();
    const s = this.session(sessionId, userId, bid, carry);
    const started = Date.now();
    const trace: TurnTrace = { mode, path: "shortcut", totalMs: 0, model: [], tools: [] };
    try {
      const out = await this.converse(s, userId, userName, bid, text, mode, trace, onSay, signal);
      return { ...out, carry: this.carryOf(s), trace };
    } finally {
      trace.totalMs = Date.now() - started;
      // One line per turn: where the time went.
      const tools = trace.tools.map((t) => `${t.name}${t.ok ? "" : "!"}:${t.ms}`).join(" ") || "-";
      console.info(`[turn] ${mode} ${trace.totalMs}ms ${trace.path} model=${trace.model.map((m) => m.ms).join("+") || "-"} tools=${tools}`);
    }
  }

  private async converse(s: AssistantSession, userId: string, userName: string, bid: string, text: string, mode: ChatMode, trace: TurnTrace, onSay?: OnSay, signal?: AbortSignal): Promise<{ sessionId: string; reply: string; actions: AssistantAction[]; tools: string[] }> {
    let msg = String(text ?? "").trim().slice(0, 4000);
    if (!msg) throw new PlatformError(400, "Type a message first.");
    if (signal?.aborted) throw new AIAbortedError();
    // A newer message replaces the one still running (the owner talked over it, or corrected
    // themselves): stop that one, give it a moment to let go, then answer this one.
    if (s.busy) {
      s.abort?.abort();
      const wait = s.running ?? Promise.resolve();
      await Promise.race([wait, new Promise((r) => setTimeout(r, SUPERSEDE_WAIT_MS))]);
      if (s.busy) throw new PlatformError(409, "Still working on your last message.");
    }
    this.s.learning.checkIn(bid, userId, this.s.platform.getBusiness(bid).timezone);
    // Answer to a learned suggestion: yes runs it, no is remembered (twice = never again).
    if (s.offer && !s.busy) {
      const offer = s.offer;
      s.offer = null;
      if (saysYes(msg) && msg.split(/\s+/).length <= 8) {
        this.s.learning.answered(bid, userId, offer.id, true);
        msg = offer.prompt;
      } else if (NO.test(msg) || /\b(not now|no thanks|skip( it)?|later)\b/i.test(msg)) {
        this.s.learning.answered(bid, userId, offer.id, false);
        const reply = "No problem, I'll leave it.";
        s.messages.push({ role: "user", content: msg }, { role: "assistant", content: reply });
        s.prevReply = reply;
        return { sessionId: s.id, reply, actions: [], tools: [] };
      }
    }
    if (s.busy) throw new PlatformError(409, "Still working on your last message.");
    s.busy = true;
    const ctl = new AbortController();
    s.abort = ctl;
    const onCallerGone = () => ctl.abort();
    signal?.addEventListener("abort", onCallerGone, { once: true });
    let released!: () => void;
    s.running = new Promise<void>((r) => { released = r; });
    s.lastActivity = this.s.clock();
    const snapshot = s.messages.length;
    const actions: AssistantAction[] = [];
    /** The tools that ran for this message, in order. */
    const used: string[] = [];
    const b = this.s.platform.getBusiness(bid);
    s.turn++;
    s.lastUserText = msg;
    // A pending action only survives into a message that answers it with a clear yes.
    if (s.pending.length && !saysYes(msg)) s.pending = [];
    s.messages.push({ role: "user", content: msg });
    try {
      const system = this.system(b, userId, userName, mode);
      const tools = this.tools(bid);
      const voice = mode === "voice";
      const speed = voice ? voiceSpeed(msg) : "smart";
      const deadline = voice ? Date.now() + VOICE_BUDGET_MS : undefined;
      // Streaming: sentences of the round being written go out as they complete.
      let speech = onSay ? new SentenceStream((t) => onSay(t, "say")) : null;
      let saidAnything = false;
      // Grounding: every number Amicable says must come from a tool result, the owner's words or
      // the business facts in the prompt (gathered from the conversation as it stands).
      const sources = () => sourceNumbers([system, ...s.messages.flatMap((m) => typeof m.content === "string"
        ? (m.role === "user" ? [m.content] : [])
        : (m.content as { type: string; content?: unknown; input?: unknown }[]).flatMap((c) => c.type === "tool_result" ? [String(c.content)] : c.type === "tool_use" ? [JSON.stringify(c.input)] : []))], b.timezone);
      const offDraft = (t: string) => t.replace(/```[\s\S]*?```/g, " ");
      let regrounded = false;
      let spokenSoFar = "";
      /** A sentence with a made-up number isn't spoken (until the one retry, which is trusted). */
      const gate = (sentence: string) => regrounded || !unsupported(sentence, sources()).length;
      const finish = (reply: string, streamed = false) => {
        if (onSay) {
          if (streamed && speech) speech.flush();
          else for (const line of speakSentences(reply)) onSay(line, "say");
        }
        s.turns = [...s.turns, { user: msg, assistant: reply }].slice(-6);
        s.prevReply = reply;
        // Background learning costs model tokens; spoken sessions skip it to stay within rate limits.
        if (!voice) this.s.memory.observe(bid, userId, userName, b.name, s.turns);
        return { sessionId: s.id, reply, actions, tools: used };
      };
      // Shortcuts: "yes" to a pending action, "show me the kitchen", "mark order 12 ready" run
      // directly, without a model call: instant, and they don't use up the AI rate limit.
      /** Run a tool and record it in the trace. */
      const runTimed = async (name: string, input: unknown) => {
        const t0 = Date.now();
        const row: TurnTrace["tools"][number] = { name, input, ms: 0, ok: false, result: "" };
        trace.tools.push(row);
        try {
          const { out, cached } = await this.runCached(b, s, userName, name, input, actions);
          if (cached) row.cached = true;
          row.ok = !(out && typeof out === "object" && (out as { ok?: unknown }).ok === false);
          row.result = JSON.stringify(out).slice(0, 20_000);
          return out;
        } catch (err) {
          row.result = JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) });
          throw err;
        } finally {
          row.ms = Date.now() - t0;
        }
      };
      // Several things were waiting for a yes, and this is a plain yes to all of them ("yes", "do both").
      const waiting = s.pending.filter((p) => p.turn < s.turn);
      if (waiting.length > 1 && saysYes(msg) && YES_ALL.test(msg) && !PARTIAL.test(msg)) {
        const done: { name: string; out: Record<string, unknown> }[] = [];
        for (const p of waiting) {
          used.push(p.tool);
          try {
            done.push({ name: p.tool, out: (await runTimed(p.tool, p.input)) as Record<string, unknown> });
          } catch (err) {
            if (!(err instanceof PlatformError || err instanceof ServiceError)) throw err;
            done.push({ name: p.tool, out: { ok: false, error: (err as Error).message } });
          }
        }
        const failed = done.filter((d) => d.out.ok === false && !d.out.needs_confirmation);
        const reply = quickReply(done.filter((d) => !failed.includes(d)))
          ?? (failed.length ? "" : "Done, all of it.");
        const said = [reply, ...failed.map((f) => `${String(f.out.error ?? `${f.name} didn't work`)}`)].filter(Boolean).join(" ");
        s.messages.push({ role: "assistant", content: said });
        return finish(said);
      }
      const direct = this.shortcut(bid, s, msg);
      if (direct) {
        let out: Record<string, unknown> | null = null;
        try {
          used.push(direct.name);
          out = (await runTimed(direct.name, direct.input)) as Record<string, unknown>;
        } catch (err) {
          if (!(err instanceof PlatformError || err instanceof ServiceError)) throw err;
        }
        const quick = out ? quickReply([{ name: direct.name, out }]) : null;
        if (quick) {
          s.messages.push({ role: "assistant", content: quick });
          return finish(quick);
        }
      }
      for (let round = 0; round < MAX_ROUNDS; round++) {
        if (ctl.signal.aborted) throw new AIAbortedError();
        // Out of time for another model call: say what's done instead of going silent.
        if (deadline && round > 0 && deadline - Date.now() < 4000) {
          const reply = actions.length ? `Done: ${actions.map((a) => a.label).join("; ")}.` : "That one's taking me too long. Could you ask it again, maybe a bit simpler?";
          s.messages.push({ role: "assistant", content: reply });
          return finish(reply);
        }
        trace.path = "model";
        const m0 = Date.now();
        speech = onSay ? new SentenceStream((t) => { saidAnything = true; spokenSoFar += (spokenSoFar ? " " : "") + t; onSay(t, "say"); }, gate) : null;
        const res = await this.s.ai.create(bid, "assistant", {
          system, messages: recent(s.messages), tools, maxTokens: voice ? 1500 : 6000, effort: voice ? "low" : "medium",
          ...(speed === "fast" ? { speed } : {}),
          ...(speech ? { onText: (d: string) => speech!.push(d) } : {}),
          ...(voice ? { timeoutMs: VOICE_CALL_MS, deadline } : {}),
          signal: ctl.signal,
        });
        trace.model.push({ ms: Date.now() - m0, speed, tools: res.content.filter((c) => c.type === "tool_use").length, inTokens: res.usage?.input_tokens ?? 0, outTokens: res.usage?.output_tokens ?? 0 });
        s.messages.push({ role: "assistant", content: res.content as ContentBlock[] });
        const uses = res.content.filter((c): c is ToolUseBlock => c.type === "tool_use");
        if (res.stop_reason !== "tool_use" || !uses.length) {
          const reply = textOf(res.content as ContentBlock[]);
          const made = reply ? unsupported(offDraft(reply), sources()) : [];
          if (made.length && !regrounded) {
            // A number nothing backs up: it was held back from the voice; one more try, with a note.
            regrounded = true;
            trace.grounding = { caught: made };
            const said = spokenSoFar ? ` Already said aloud: "${spokenSoFar}". Carry on from there without repeating it.` : "";
            s.messages.push({ role: "user", content: `(Automatic check, not from the owner: your reply said ${made.join(", ")}, which isn't in any tool result or anything the owner said. Look it up with a tool, or answer without that number.${said})` });
            continue;
          }
          if (made.length && trace.grounding) trace.grounding.after = made;
          return finish(reply || "Done.", !!reply && !!speech);
        }
        // Anything said before the tool calls ("Let me check the kitchen.") has been spoken already.
        speech?.flush();
        // Tools asked for together don't depend on each other: run them at the same time.
        used.push(...uses.map((u) => u.name));
        const results: ToolResultBlockParam[] = await Promise.all(uses.map(async (u): Promise<ToolResultBlockParam> => {
          let out: unknown;
          let isError = false;
          try {
            out = await runTimed(u.name, u.input);
          } catch (err) {
            isError = true;
            const known = err instanceof PlatformError || err instanceof ServiceError || err instanceof AIUnavailableError;
            out = { ok: false, error: known ? (err as Error).message : "That didn't work because of an internal error." };
            if (!known) console.error("[assistant] tool error:", err);
          }
          return { type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out), is_error: isError };
        }));
        s.messages.push({ role: "user", content: results });
        // Voice fast path: a simple action needs no second model call to say what happened.
        // Drafts that need a yes (emails, calls) always get the same reply: the draft on screen, a one-line question.
        // A request with several parts keeps going until every part is done (unless one needs a yes).
        const parsed = uses.map((u, i) => ({ name: u.name, out: JSON.parse(String(results[i].content)) as Record<string, unknown> }))
          .sort((x, y) => Number(!!x.out.needs_confirmation) - Number(!!y.out.needs_confirmation));
        const asks = parsed.some((p) => p.out.needs_confirmation);
        const multi = MULTI_STEP.test(msg);
        const quick = (voice || parsed.some((p) => typeof p.out.draft === "string")) && (!multi || asks) ? quickReply(parsed) : null;
        if (quick) {
          s.messages.push({ role: "assistant", content: quick });
          return finish(quick);
        }
        // Another model call is coming: say something short so there's no dead air.
        if (onSay && !saidAnything) {
          const line = fillerFor(uses.map((u) => u.name), s.lastFiller ?? null);
          s.lastFiller = line;
          saidAnything = true;
          onSay(line, "filler");
        }
      }
      return { sessionId: s.id, reply: "I did several steps but ran out of room to finish. Here's what's done so far — ask me to continue.", actions, tools: used };
    } catch (err) {
      if (!actions.length) s.messages.length = snapshot;
      if (ctl.signal.aborted && !(err instanceof AIAbortedError)) throw new AIAbortedError();
      throw err;
    } finally {
      s.busy = false;
      if (s.abort === ctl) s.abort = null;
      signal?.removeEventListener("abort", onCallerGone);
      released();
    }
  }

  private shortcut(bid: string, s: AssistantSession, msg: string): { name: string; input: unknown } | null {
    // One thing waiting: a short yes runs it right away. Several: the model works out which ones the yes covers.
    const only = s.pending.length === 1 ? s.pending[0] : null;
    if (only && only.turn < s.turn && saysYes(msg) && msg.split(/\s+/).length <= 6) return { name: only.tool, input: only.input };
    // A file attached in the voice panel: file it and sum it up right away.
    const attached = /^I attached .*\(document id ([\w-]{8,})\)/i.exec(msg);
    if (attached) return { name: "file_document", input: { document_id: attached[1] } };
    const said = msg.toLowerCase().replace(/[.!?,]/g, "").replace(/\s+/g, " ").trim()
      .replace(/^(hey |hi |ok |okay )?amicable /, "").replace(/^(can you |could you |please )/, "").replace(/ please$/, "");
    const nav = said.match(/^(?:show me|open(?: up)?|go to|take me to|pull up|bring up|switch to|jump to) (?:the |my )?([a-z ]+?)(?: page| screen| tab| board)?$/);
    if (nav) {
      const want = nav[1].trim();
      const page = this.pages(bid).find((k) => k === want || k === want.replace(/s$/, "") || PAGES[k].label.toLowerCase() === want);
      if (page) return { name: "navigate", input: { page } };
    }
    // Weather / "how busy tonight": answered from live data on the server (no model call, nothing invented).
    const tonight = /\b(how'?s|how is|what'?s|what is|how does|how do)\b.*\b(tonight|this evening|dinner rush|the night)\b.*\b(look|looking|shaping up|going to be|gonna be|seem)\b/.test(said);
    // Only for today: another day ("tomorrow", "Friday night") goes to get_weather / get_expected_crowd,
    // and a request that just mentions a weather word ("rename the cooler temperature log") isn't one.
    const otherDay = /\b(tomorrow|yesterday|week|weekend|next|mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday|sun|sunday|\d{1,2}(st|nd|rd|th))\b/.test(said);
    const notWeather = /\b(email|call|text|task|remind|order for|orders?|kitchen|prep|prepare|plan|staff|schedule|tickets?|queue|oven|reorder|rename|delete|remove|file|document|log|checklist|cooler|menu|add|update|change|set|book|invoice|expense|draft|write)\b/.test(said);
    if ((tonight || /\b(weather|rain|snow|temperature|how busy|busy tonight|crowd|rush|how slammed)\b/.test(said)) && said.split(" ").length <= 16 && !otherDay && !notWeather) {
      return { name: "today_outlook", input: { crowd: this.on(bid, "kitchen_display") || this.on(bid, "menu") } };
    }
    const ord = said.match(/^mark (?:order )?(?:number )?#?(\d+) (?:as )?(ready|completed|complete|picked up|preparing|baking|in the oven)$/);
    if (ord && this.on(bid, "kitchen_display")) {
      const st = { ready: "ready", completed: "completed", complete: "completed", "picked up": "completed", preparing: "preparing", baking: "baking", "in the oven": "baking" }[ord[2]];
      return { name: "set_order_status", input: { order_number: Number(ord[1]), status: st } };
    }
    return null;
  }

  /**
   * Gate for actions that spend, cancel, delete or take something off the menu. The first call
   * records the action and returns needs_confirmation; it runs only when the model calls the
   * same action again in a LATER owner message that says yes.
   */
  /** Take back something Amicable just did (the Undo button next to an action). Returns what happened. */
  undo(bid: string, userId: string, u: NonNullable<AssistantAction["undo"]>): string {
    const ws = this.s.workspace(bid);
    const actor = "Amicable (undo)";
    switch (u.kind) {
      case "task": ws.deleteTask(u.id); this.s.platform.logActivity(bid, actor, "task", "Removed a task Amicable added", "/app/tasks"); return "Removed that task.";
      case "appointment": ws.updateAppointment(u.id, { status: "cancelled" }); this.s.platform.logActivity(bid, actor, "booking", "Cancelled a booking Amicable made", "/app/appointments"); return "Cancelled that booking.";
      case "memory": this.s.memory.remove(bid, userId, u.id); return "Forgot that.";
      case "expense": ws.deleteExpense(u.id); this.s.platform.logActivity(bid, actor, "expense", "Removed an expense Amicable recorded", "/app/finance"); return "Removed that expense.";
      case "menu": {
        const menu = getSetting<Menu>(this.s.db, bid, "menu");
        const item = menu?.items.find((x) => x.id === u.id);
        if (!menu || !item) throw new PlatformError(404, "That menu item is gone.");
        item.available = u.available !== false;
        setSetting(this.s.db, bid, "menu", menu);
        this.s.orders(bid).invalidateMenu();
        const what = `${item.name} ${item.available ? "is back on" : "is off"} the menu`;
        this.s.platform.logActivity(bid, actor, "menu", what, "/app/menu");
        return `${what}.`;
      }
    }
  }

  /** Fill an order call ("order ready", "running late", "catering confirmation") from the real order. */
  orderCallTemplate(b: BusinessProfile, template: string, orderNumber: number | null, lateMin: number | null): { message: string; phone: string | null; customer: string } | { error: string } {
    if (!orderNumber) return { error: "Which order number is the call about?" };
    if (!this.on(b.id, "kitchen_display")) return { error: "Order calls need the kitchen board turned on." };
    const board = this.s.orders(b.id).getBoard();
    const o = [...board.active, ...board.ready].find((x) => x.number === Number(orderNumber));
    if (!o) return { error: `Order #${orderNumber} isn't active on the kitchen board.` };
    const first = o.customerName.split(/\s+/)[0] || "there";
    const clock = (t: number | null) => (t ? new Date(t).toLocaleTimeString("en-US", { timeZone: b.timezone, hour: "numeric", minute: "2-digit" }) : null);
    const items = o.lines.map((l) => `${l.quantity > 1 ? `${l.quantity} ` : ""}${l.size ? `${l.size} ` : ""}${l.name}`).join(", ");
    const hi = `Hi ${first}, this is ${b.name}.`;
    let message: string;
    if (template === "order_ready") message = `${hi} Your order number ${o.number} is ready for pickup. See you soon!`;
    else if (template === "running_late") {
      const late = Math.max(1, Math.round(lateMin ?? o.plan?.lateByMin ?? 10));
      const eta = clock((o.quotedAt ?? o.promisedAt ?? this.s.clock()) + late * 60_000);
      message = `${hi} Sorry, your order number ${o.number} is running about ${late} minutes late. It should be ready around ${eta}.`;
    } else if (template === "catering_confirmation") {
      message = `${hi} Calling to confirm your order number ${o.number}: ${items}, total ${formatCents(o.totalCents)}, ready at ${clock(o.quotedAt ?? o.promisedAt) ?? "the time we agreed"}. Call us back if anything needs to change.`;
    } else return { error: `Unknown call template "${template}".` };
    return { message, phone: o.phone, customer: o.customerName };
  }

  private needsYes(sess: AssistantSession, tool: string, input: unknown, key: string, summary: string, mention: string[], opts: { legal?: boolean } = {}): Record<string, unknown> | null {
    const p = sess.pending.find((x) => x.tool === tool && x.key === key);
    if (p && p.turn < sess.turn && saysYes(sess.lastUserText)) {
      sess.pending = sess.pending.filter((x) => x !== p);
      return null;
    }
    // The model sometimes asks "want me to...?" itself before calling the tool. A clear yes to
    // that spoken question, about this same thing, counts too. Never for legal paperwork: there
    // the owner must answer the exact question this gate asks.
    if (!opts.legal && !sess.pending.length && saysYes(sess.lastUserText) && /\?\s*$/.test(sess.prevReply) && mention.some((w) => w && sess.prevReply.toLowerCase().includes(w.toLowerCase()))) {
      return null;
    }
    sess.pending = [...sess.pending.filter((x) => !(x.tool === tool && x.key === key)), { tool, key, turn: sess.turn, summary, input }].slice(-4);
    if (opts.legal) {
      return {
        ok: false, needs_confirmation: true, legal_permission_required: true,
        ask: `That's legal or compliance paperwork, so I need your OK for this exact change: ${summary} Should I go ahead?`,
        note: "Nothing has changed yet. This is legal/compliance paperwork: ask the owner this exact question and call this tool again only after they clearly say yes to it.",
      };
    }
    return {
      ok: false, needs_confirmation: true, ask: `${summary} Want me to go ahead?`,
      note: "Nothing has changed yet. Ask the owner this question, and call this tool again only after they clearly say yes.",
    };
  }

  /** Menu lines for items as the owner names them ("2 large pepperoni"), priced. */
  private cartFrom(bid: string, items: { item: string; size: string | null; quantity: number }[] | null | undefined):
    { lines: CartLineInput[]; priced: Extract<ReturnType<typeof priceCart>, { ok: true }> } | { error?: string; problems?: unknown } {
    const menu = this.s.orders(bid).getMenuOrNull();
    if (!menu) return { error: "There's no menu set up yet." };
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
    const lines: CartLineInput[] = [];
    for (const it of items ?? []) {
      const want = norm(String(it.item ?? "")).replace(/(pizza|pie)s?$/, "").replace(/s$/, "").trim();
      const m = menu.items.find((x) => norm(x.name).includes(want) || x.aliases.some((a) => norm(a) === want || want.includes(norm(a))));
      if (!m) return { error: `Nothing on the menu matches "${it.item}".` };
      lines.push({ itemId: m.id, size: (it.size ?? null) as CartLineInput["size"], crust: null, extraToppings: [], quantity: Math.max(1, Math.round(Number(it.quantity) || 1)), notes: null });
    }
    if (!lines.length) return { error: "Which items should the order have?" };
    const priced = priceCart(menu, lines);
    if (!priced.ok) return { problems: priced.errors };
    return { lines, priced };
  }

  /** A menu item by the name people use for it ("knots", "the calzone"). */
  private menuItem(menu: Menu, name: string): MenuItem | null {
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
    const want = norm(String(name ?? "")).replace(/^(the|a|an|our) /, "").replace(/(pizza|pie)s?$/, "").trim();
    if (!want) return null;
    const single = want.replace(/s$/, "");
    return menu.items.find((x) => norm(x.name) === want)
      ?? menu.items.find((x) => norm(x.name).includes(single) || x.aliases.some((a) => norm(a) === want || norm(a) === single))
      ?? menu.items.find((x) => x.aliases.some((a) => want.includes(norm(a)) && norm(a).length > 3)) ?? null;
  }

  /** A task by id or words from its title (open tasks first). */
  private findTask(bid: string, want: string): { task: ReturnType<ReturnType<Services["workspace"]>["getTask"]> } | { error: string } {
    const ws = this.s.workspace(bid);
    const q = String(want ?? "").trim();
    const all = ws.listTasks({ includeDone: true, limit: 200 });
    const byId = all.find((t) => t.id === q);
    if (byId) return { task: byId };
    const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    const hits = all.filter((t) => t.title.toLowerCase().includes(q.toLowerCase()) || (words.length && words.every((w) => t.title.toLowerCase().includes(w))));
    const open = hits.filter((t) => t.status === "open");
    const pick = open.length ? open : hits;
    if (!pick.length) return { error: `No task matches "${q}".` };
    if (pick.length > 1) return { error: `${pick.length} tasks match: ${pick.slice(0, 5).map((t) => `"${t.title}"`).join(", ")}. Which one?` };
    return { task: pick[0] };
  }

  /** An upcoming (or yesterday's) appointment by who it's with / its name, and date if given. */
  private findAppointment(bid: string, who: string, date: string | null): { appt: ReturnType<ReturnType<Services["workspace"]>["getAppointment"]> } | { error: string } {
    const ws = this.s.workspace(bid);
    const tz = this.s.platform.getBusiness(bid).timezone;
    const now = this.s.clock();
    const q = String(who ?? "").toLowerCase().trim();
    // Loose on purpose: "Casey's tasting", "Casey Lee", "the tasting" all find it; a wrong date falls back to any date.
    const words = q.replace(/['’]s\b/g, "").split(/\s+/).filter((w) => w.length > 2 && !["the", "with", "for", "appointment", "booking", "event"].includes(w));
    const hit = (a: { customerName: string; service: string }) => {
      const n = a.customerName.toLowerCase();
      const sv = a.service.toLowerCase();
      return n.includes(q) || sv.includes(q) || (!!n && q.includes(n)) || words.some((w) => n.split(/\s+/).includes(w)) || (words.length > 0 && words.every((w) => sv.includes(w)));
    };
    const all = ws.listAppointments(now - 86_400_000, now + 120 * 86_400_000).filter((a) => a.status !== "cancelled" && hit(a));
    let list = all.filter((a) => !date || localDate(a.startsAt, tz) === date);
    if (!list.length && date) list = all;
    // A name and a service together ("Casey's tasting") narrow it down.
    if (list.length > 1) {
      const both = list.filter((a) => words.some((w) => a.customerName.toLowerCase().split(/\s+/).includes(w)) && words.some((w) => a.service.toLowerCase().includes(w)));
      if (both.length) list = both;
    }
    if (!list.length) return { error: `No upcoming appointment for "${who}"${date ? ` on ${date}` : ""}.` };
    if (list.length > 1 && !date) return { error: `${who} has ${list.length} appointments: ${list.map((a) => formatDateTime(a.startsAt, tz)).join("; ")}. Which one?` };
    return { appt: list[0] };
  }

  /** A staff member, supplier or customer with an email address / phone number, by name, role or the address itself. */
  private recipient(bid: string, want: string, need: "email" | "phone"): { address: string; name: string | null } | null {
    const ws = this.s.workspace(bid);
    const contact = this.s.contacts.find(bid, want, { need })[0];
    if (contact) return { address: (need === "email" ? contact.email : contact.phone)!, name: contact.name };
    const c = ws.listCustomers({ q: want, limit: 5 }).find((x) => (need === "email" ? x.email : x.phone && Caller.e164(x.phone)));
    return c ? { address: (need === "email" ? c.email : c.phone)!, name: c.name } : null;
  }

  /**
   * run(), but the overview, weather and crowd come from a one-minute cache. Any other tool
   * clears this business's cache first, so a change Amicable just made shows up right away.
   */
  private async runCached(b: BusinessProfile, s: AssistantSession, userName: string, name: string, input: unknown, actions: AssistantAction[]): Promise<{ out: unknown; cached: boolean }> {
    if (!CACHEABLE.has(name)) {
      for (const k of this.toolCache.keys()) if (k.startsWith(`${b.id}|`)) this.toolCache.delete(k);
      return { out: await this.run(b, s, userName, name, input, actions), cached: false };
    }
    const key = `${b.id}|${name}|${JSON.stringify(input ?? {})}`;
    const hit = this.toolCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return { out: hit.out, cached: true };
    const out = await this.run(b, s, userName, name, input, actions);
    if (!(out && typeof out === "object" && (out as { ok?: unknown }).ok === false)) {
      for (const [k, v] of this.toolCache) if (Date.now() - v.at >= CACHE_MS) this.toolCache.delete(k);
      this.toolCache.set(key, { at: Date.now(), out });
    }
    return { out, cached: false };
  }

  /** The voice panel just opened: fetch the overview, weather and crowd now, so the first question is quick. */
  async warm(userId: string, userName: string, bid: string): Promise<void> {
    const s = this.session(null, userId, bid);
    try {
      const b = this.s.platform.getBusiness(bid);
      const enabled = new Set(this.tools(bid).map((t) => t.name));
      await Promise.all([...CACHEABLE].filter((n) => enabled.has(n)).map((n) => this.runCached(b, s, userName, n, {}, []).catch(() => null)));
    } finally {
      this.sessions.delete(s.id);
    }
  }

  private async run(b: BusinessProfile, sess: AssistantSession, userName: string, name: string, input: unknown, actions: AssistantAction[]): Promise<unknown> {
    const bid = b.id;
    const userId = sess.userId;
    const ws = this.s.workspace(bid);
    const tz = b.timezone;
    const when = (t: number | null) => (t ? formatDateTime(t, tz) : null);
    const actor = `${userName} (via Amicable)`;
    // Check the input against the tool's schema first: a clear sentence instead of a crash.
    const def = this.tools(bid).find((x) => x.name === name);
    if (def) {
      const checked = checkInput(def.input_schema as Schema, input);
      if ("error" in checked) return { ok: false, error: checked.error };
      input = checked.value;
    }
    switch (name) {
      case "business_overview":
        return { ok: true, facts: briefingFacts(this.s, bid), setup_missing: setupGaps(this.s, bid).map((g) => g.ask), not_connected: notConnected() };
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
      case "navigate": {
        const { page, filter } = input as { page: string; filter?: string | null };
        const p = PAGES[page];
        if (!p || !this.pages(bid).includes(page)) return { ok: false, error: `There's no "${page}" page turned on for this business.` };
        const f = String(filter ?? "").trim().slice(0, 80);
        let link = p.path;
        if (f && ["customers", "leads"].includes(page)) link += `?q=${encodeURIComponent(f)}`;
        else if (f && page === "documents") {
          const cat = DOC_CATEGORIES.find((c) => c.toLowerCase() === f.toLowerCase());
          link += cat ? `?category=${encodeURIComponent(cat)}` : `?q=${encodeURIComponent(f)}`;
        } else if (f && page === "tasks" && /\b(done|completed|finished|all)\b/i.test(f)) link += "?done=1";
        actions.push({ kind: "navigate", label: `Opened ${p.label}${link !== p.path ? ` (${f})` : ""}`, link });
        return { ok: true, opened: p.label, ...(link !== p.path ? { filtered_by: f } : {}) };
      }
      case "open_record": {
        const i = input as { kind: "customer" | "invoice" | "document" | "order"; query: string };
        const q = String(i.query ?? "").trim();
        const open = (label: string, link: string) => {
          actions.push({ kind: "navigate", label: `Opened ${label}`, link });
          return { ok: true, opened: label };
        };
        if (i.kind === "customer") {
          if (!this.on(bid, "customers") && !this.on(bid, "re_leads")) return { ok: false, error: "Customers isn't turned on." };
          const c = ws.listCustomers({ q, limit: 5 })[0];
          return c ? open(c.name, `/app/customers/${c.id}`) : { ok: false, error: `No customer matches "${q}".` };
        }
        if (i.kind === "invoice") {
          if (!this.on(bid, "invoices")) return { ok: false, error: "Invoices isn't turned on." };
          const n = q.toLowerCase();
          const inv = ws.listInvoices().find((x) => x.number.toLowerCase() === n || x.number.toLowerCase().endsWith(n.replace(/\D/g, "")) && /\d/.test(n) || x.customerName.toLowerCase().includes(n));
          return inv ? open(`${inv.kind} ${inv.number}`, `/app/finance/${inv.id}`) : { ok: false, error: `No invoice matches "${q}".` };
        }
        if (i.kind === "document") {
          if (!["documents", "doc_generator", "form_assistant"].some((x) => this.on(bid, x))) return { ok: false, error: "Documents isn't turned on." };
          const d = this.s.docs.list(bid, { q })[0];
          return d ? open(d.title, `/app/documents/${d.id}`) : { ok: false, error: `No document matches "${q}".` };
        }
        if (!this.on(bid, "kitchen_display")) return { ok: false, error: "The kitchen display isn't turned on." };
        const num = Number(q.replace(/\D/g, ""));
        const row = this.s.db.prepare("SELECT number, status FROM orders WHERE business_id = ? AND number = ?").get(bid, num) as { number: number; status: string } | undefined;
        return row ? { ...open(`order #${row.number}`, `/app/kitchen?order=${row.number}`), status: row.status } : { ok: false, error: `No order #${q}.` };
      }
      case "kitchen_orders": {
        const board = this.s.orders(bid).getBoard();
        const mins = (t: number | null | undefined) => (t ? Math.max(0, Math.round((t - board.now) / 60_000)) : null);
        const brief = (o: (typeof board.active)[number]) => ({
          number: o.number, status: o.status, customer: o.customerName, source: o.source,
          items: o.lines.map((x) => `${x.quantity}× ${x.label || x.name}`).join(", "),
          ready_in_min: mins(o.plan?.readyAt ?? o.quotedAt), late_by_min: o.plan && o.plan.lateByMin > 0 ? o.plan.lateByMin : 0,
        });
        return { ok: true, active: board.active.map(brief), ready_for_pickup: board.ready.map(brief), wait_for_new_order_min: board.currentWaitMin };
      }
      case "take_order": {
        const i = input as { customer_name: string; phone: string | null; items: { item: string; size: string | null; quantity: number }[]; notes: string | null };
        const orders = this.s.orders(bid);
        const cart = this.cartFrom(bid, i.items);
        if (!("priced" in cart)) return { ok: false, ...cart };
        const { lines, priced } = cart;
        const who = String(i.customer_name ?? "").trim() || "a walk-in";
        const summary = priced.lines.map((l) => `${l.quantity} ${l.label}`).join(", ");
        const key = crypto.createHash("sha256").update(`${who}|${summary}`).digest("hex").slice(0, 16);
        const gate = this.needsYes(sess, name, input, key, `Order for ${who}: ${summary}, ${formatCents(priced.totalCents)} with tax.`, [who, ...priced.lines.map((l) => l.label)]);
        if (gate) return { ...gate, ask: `That's ${summary} for ${who}, ${formatCents(priced.totalCents)} with tax. Should I send it to the kitchen?` };
        const res = orders.createOrder({ source: "phone", customerName: who, phone: i.phone, notes: i.notes, lines, idempotencyKey: `amicable-${sess.id}-${key}` });
        const ready = new Date(res.order.quotedAt ?? res.quote.promisedAt).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
        if (!res.created) return { ok: true, already_placed: true, order_number: res.order.number, customer: who, ready_at: ready };
        this.s.platform.logActivity(bid, actor, "order", `Took order #${res.order.number} for ${who}: ${summary}`, "/app/kitchen");
        actions.push({ kind: "order", label: `Order #${res.order.number} for ${who}`, link: "/app/kitchen" });
        return { ok: true, order_number: res.order.number, customer: who, ready_at: ready, total_with_tax: formatCents(res.order.totalCents) };
      }
      case "schedule_regular_order": {
        const i = input as { customer_name: string; phone: string | null; items: { item: string; size: string | null; quantity: number }[]; days: string[]; pickup_time: string; notes: string | null };
        const who = String(i.customer_name ?? "").trim();
        if (!who) return { ok: false, error: "Who is the regular order for?" };
        const weekdays = parseDays(i.days ?? []);
        if (!weekdays.length) return { ok: false, error: "Which days should it be picked up? (e.g. Friday, weekdays)" };
        const pickupTime = parseClock(i.pickup_time);
        if (!pickupTime) return { ok: false, error: `"${i.pickup_time}" isn't a time I understand. What time is the pickup?` };
        const cart = this.cartFrom(bid, i.items);
        if (!("priced" in cart)) return { ok: false, ...cart };
        const { lines, priced } = cart;
        const summary = priced.lines.map((l) => `${l.quantity} ${l.label}`).join(", ");
        const clock = formatClock(zonedToEpoch(localDate(this.s.clock(), tz), pickupTime, tz), tz);
        const plan = `${summary} for ${who}, ${describeDays(weekdays)} at ${clock} (${formatCents(priced.totalCents)} with tax each time)`;
        const same = this.s.standing.list(bid).find((x) => x.customerName.toLowerCase() === who.toLowerCase() && x.summary === summary && x.pickupTime === pickupTime && x.weekdays.join(",") === weekdays.join(","));
        if (same) return { ok: true, already_set_up: true, plan: this.s.standing.describe(bid, same) };
        const key = crypto.createHash("sha256").update(`${who}|${summary}|${weekdays.join(",")}|${pickupTime}`).digest("hex").slice(0, 16);
        const gate = this.needsYes(sess, name, input, key, `Regular order: ${plan}.`, [who, clock, ...priced.lines.map((l) => l.label)]);
        if (gate) return { ...gate, ask: `I'll set up ${plan}. Each time, it goes to the kitchen 30 minutes before pickup. Should I set it up?` };
        const so = this.s.standing.create(bid, { customerName: who, phone: i.phone?.trim() || null, lines, summary, weekdays, pickupTime, notes: i.notes?.trim() || null, createdBy: actor });
        // If the first pickup is in the next 30 minutes, it goes to the kitchen right now.
        const placed = this.s.standing.placeDue(bid).find((p) => p.standing.id === so.id);
        const next = this.s.standing.nextPickup(bid, { ...so, lastPlacedFor: placed ? localDate(this.s.clock(), tz) : so.lastPlacedFor });
        this.s.platform.logActivity(bid, actor, "order", `Set up a regular order: ${plan}`, "/app/kitchen");
        actions.push({ kind: "order", label: `Regular order for ${who}, ${describeDays(weekdays)} at ${clock}`, link: "/app/kitchen" });
        return {
          ok: true, saved: plan, next_pickup: next ? formatDateTime(next, tz) : null,
          ...(placed ? { placed_now: `Today's pickup was due soon, so order #${placed.orderNumber} is already in the kitchen.` } : {}),
        };
      }
      case "list_regular_orders": {
        const list = this.s.standing.list(bid);
        return { ok: true, regular_orders: list.map((x) => this.s.standing.describe(bid, x)), ...(list.length ? {} : { note: "No regular orders are set up." }) };
      }
      case "cancel_regular_order": {
        const i = input as { customer_name: string };
        const q = String(i.customer_name ?? "").toLowerCase().trim();
        const list = this.s.standing.list(bid);
        const hits = list.filter((x) => x.customerName.toLowerCase() === q);
        const found = hits.length ? hits : list.filter((x) => q && (x.customerName.toLowerCase().includes(q) || q.includes(x.customerName.toLowerCase())));
        if (!found.length) return { ok: false, error: `There's no regular order for "${i.customer_name}".`, regular_orders: list.map((x) => this.s.standing.describe(bid, x)) };
        if (found.length > 1) return { ok: false, error: "More than one regular order matches. Which one?", matches: found.map((x) => this.s.standing.describe(bid, x)) };
        const so = found[0];
        const desc = this.s.standing.describe(bid, so);
        const gate = this.needsYes(sess, name, input, `stop:${so.id}`, `Stop the regular order: ${desc}?`, [so.customerName]);
        if (gate) return { ...gate, ask: `Stop the regular order: ${desc}? Should I stop it?` };
        this.s.standing.stop(bid, so.id);
        this.s.platform.logActivity(bid, actor, "order", `Stopped the regular order for ${so.customerName}: ${so.summary}`, "/app/kitchen");
        actions.push({ kind: "order", label: `Stopped the regular order for ${so.customerName}`, link: "/app/kitchen" });
        return { ok: true, stopped: desc };
      }
      case "set_order_status": {
        const i = input as { order_number: number; status: OrderStatus };
        const orders = this.s.orders(bid);
        const board = orders.getBoard();
        const o = [...board.active, ...board.ready].find((x) => x.number === Number(i.order_number));
        if (!o) return { ok: false, error: `Order #${i.order_number} isn't active on the kitchen board.` };
        if (i.status === "cancelled") {
          const gate = this.needsYes(sess, name, input, `${o.number}:cancelled`, `Cancel order #${o.number} for ${o.customerName}?`, [String(o.number)]);
          if (gate) return gate;
          orders.transition(o.id, "cancelled", { actor, reason: "Cancelled by the owner via Amicable" });
        } else {
          // Walk forward through the kitchen steps to the requested status (e.g. "mark it ready").
          const next = (st: OrderStatus): OrderStatus | null =>
            st === "confirmed" ? "scheduled" : st === "scheduled" ? "preparing" : st === "preparing" ? (o.usesOven ? "baking" : "ready") : st === "baking" ? "ready" : st === "ready" ? "completed" : null;
          const order: OrderStatus[] = ["confirmed", "scheduled", "preparing", "baking", "ready", "completed"];
          if (i.status === "baking" && !o.usesOven) return { ok: false, error: `Order #${o.number} has nothing for the oven.` };
          if (order.indexOf(o.status as OrderStatus) >= order.indexOf(i.status)) return { ok: true, already: `Order #${o.number} is already ${o.status}.` };
          let st = o.status as OrderStatus;
          for (let guard = 0; st !== i.status && guard < 6; guard++) {
            const n = next(st);
            if (!n) break;
            orders.transition(o.id, n, { actor });
            st = n;
          }
        }
        this.s.platform.logActivity(bid, actor, "order", `Order #${o.number} → ${i.status}`, "/app/kitchen");
        actions.push({ kind: "order", label: `Order #${o.number} → ${i.status}`, link: "/app/kitchen" });
        return { ok: true, order: o.number, customer: o.customerName, now: i.status };
      }
      case "list_menu": {
        const menu = getSetting<Menu>(this.s.db, bid, "menu");
        if (!menu) return { ok: false, error: "There's no menu set up yet." };
        return {
          ok: true,
          items: menu.items.map((x) => ({ name: x.name, kind: x.kind, available: x.available !== false, price: typeof x.priceCents === "number" ? formatCents(x.priceCents) : Object.entries(x.priceCents).map(([sz, c]) => `${sz} ${formatCents(c)}`).join(", ") })),
          specials: Object.fromEntries(Object.entries(getSetting<Specials>(this.s.db, bid, "specials") ?? {})
            .filter(([d]) => d >= localDate(this.s.clock(), tz))
            .map(([d, v]) => [d, { items: v.itemIds.map((id) => menu.items.find((m) => m.id === id)?.name ?? id), note: v.note }])),
        };
      }
      case "set_menu_item_available": {
        const i = input as { item: string; available: boolean };
        const menu = getSetting<Menu>(this.s.db, bid, "menu");
        if (!menu) return { ok: false, error: "There's no menu set up yet." };
        const item = this.menuItem(menu, i.item);
        if (!item) return { ok: false, error: `Nothing on the menu matches "${i.item}".` };
        if ((item.available !== false) === i.available) return { ok: true, already: `${item.name} is already ${i.available ? "on" : "off"} the menu.` };
        if (!i.available) {
          const gate = this.needsYes(sess, name, input, `${item.id}:off`, `Take ${item.name} off the menu, so customers can't order it?`, [item.name.replace(/\s*\(.*\)$/, ""), ...item.aliases]);
          if (gate) return gate;
        }
        item.available = i.available;
        setSetting(this.s.db, bid, "menu", menu);
        this.s.orders(bid).invalidateMenu();
        const what = `${item.name} ${i.available ? "is back on" : "is off"} the menu`;
        this.s.platform.logActivity(bid, actor, "menu", what, "/app/menu");
        actions.push({ kind: "menu", label: what, link: "/app/menu", undo: { kind: "menu", id: item.id, available: !i.available } });
        return { ok: true, done: what };
      }
      case "remember": {
        const i = input as { note: string; kind: "preference" | "fact" | "style" };
        if (looksSensitive(String(i.note ?? ""))) return { ok: false, error: "That looks private (a password, number or ID), so it wasn't saved." };
        const saved = this.s.memory.add(bid, userId, i.note, i.kind, "told");
        if (saved) actions.push({ kind: "memory", label: `Remembered: ${saved.text}`, link: "/app/assistant?memory=1", undo: { kind: "memory", id: saved.id } });
        return { ok: true, saved: saved?.text ?? null, note: saved ? "Saved. They can see or delete it on the Amicable page." : "Already remembered (or empty)." };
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
        actions.push({ kind: "task", label: `Added task: ${task.title}`, link: "/app/tasks", undo: { kind: "task", id: task.id } });
        return { ok: true, task: { id: task.id, title: task.title, due: when(task.dueAt) }, link: "/app/tasks" };
      }
      case "complete_task": {
        const found = this.findTask(bid, (input as { task_id: string }).task_id);
        if ("error" in found) return { ok: false, error: found.error };
        const task = ws.updateTask(found.task.id, { status: "done" });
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
        const duration = i.duration_min || 60;
        const a = ws.createAppointment({ customerName: i.customer_name, contact: i.contact, service: i.service, startsAt: zonedToEpoch(i.date, i.time, tz), durationMin: duration, notes: i.notes, source: "assistant" });
        // The page opens on the week of the booking, so it shows up right away.
        const link = `/app/appointments?date=${localDate(a.startsAt, tz)}`;
        const off = outsideHours(b.hours, i.date, i.time, duration);
        this.s.platform.logActivity(bid, actor, "booking", `Booked ${a.service} for ${a.customerName} (${when(a.startsAt)})`, link);
        actions.push({ kind: "appointment", label: `Booked ${a.service} — ${when(a.startsAt)}`, link, undo: { kind: "appointment", id: a.id } });
        return { ok: true, booked: { when: when(a.startsAt), service: a.service, with: a.customerName }, link, ...(off ? { outside_hours: off, note: HOURS_NOTE[off] } : {}) };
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
        if (LEGAL_DOC_TYPES.has(i.doc_type)) {
          const key = crypto.createHash("sha256").update(`${i.doc_type}|${i.instructions}`).digest("hex").slice(0, 16);
          const gate = this.needsYes(sess, name, input, key, `Draft a ${DOC_TYPES[i.doc_type].label.toLowerCase()} (${String(i.instructions).slice(0, 140)}).`, [], { legal: true });
          if (gate) return gate;
        }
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
      case "send_email": {
        const i = input as { to: string; subject: string; body: string };
        const want = String(i.to ?? "").trim();
        let toEmail: string | null = null;
        let toName: string | null = null;
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(want)) {
          toEmail = want;
          toName = this.s.contacts.list(bid).find((x) => x.email === want.toLowerCase())?.name
            ?? ws.listCustomers({ q: want, limit: 5 }).find((x) => x.email?.toLowerCase() === want.toLowerCase())?.name ?? null;
        } else {
          const r = this.recipient(bid, want, "email");
          if (r) { toEmail = r.address; toName = r.name; }
        }
        if (!toEmail) return { ok: false, error: `I don't have an email address for "${want}". Ask the owner for it, then save it with save_contact (staff/suppliers) or on their customer record.` };
        const prefs = getPrefs(this.s.db, bid);
        let body = String(i.body ?? "").trim().slice(0, 6000);
        if (prefs.signOff && !body.includes(prefs.signOff.split("\n")[0].trim())) body = `${body}\n\n${prefs.signOff}`;
        const subject = String(i.subject ?? "").trim().slice(0, 200) || `A note from ${b.name}`;
        const who = toName ?? toEmail;
        const draft = `To: ${toName ? `${toName} <${toEmail}>` : toEmail}\nSubject: ${subject}\n\n${body}`;
        if (!this.s.mailer.configured) {
          return { ok: false, not_connected: true, draft, say: `Here's the email to ${who}. I can't send it because ${Mailer.missingEnv().join(", ") || "the email settings"} ${Mailer.missingEnv().length > 1 ? "aren't" : "isn't"} set on the server, so copy the draft for now.`, error: `Email sending isn't connected (missing on the server: ${Mailer.missingEnv().join(", ") || "SMTP settings"}). The draft is shown to the owner.` };
        }
        const key = crypto.createHash("sha256").update(`${toEmail}|${subject}|${body}`).digest("hex").slice(0, 16);
        const gate = this.needsYes(sess, name, { ...i, body }, key, `Email to ${who}: "${subject}".`, [who, subject]);
        if (gate) return { ...gate, draft, ask: `Here's the email to ${who}, about "${subject}". Want me to send it?` };
        let messageId: string | null = null;
        try {
          messageId = (await this.s.mailer.send({ to: toEmail, toName, subject, text: body, fromName: b.name, replyTo: b.email })).messageId ?? null;
        } catch (err) {
          console.warn("[email] send failed:", err instanceof Error ? err.message : err);
          this.s.platform.logActivity(bid, actor, "email", `Email to ${who} failed: ${subject}`, "/app");
          this.s.outbound.add(bid, { channel: "email", to: toEmail, toName, subject, body, status: "failed", detail: err instanceof Error ? err.message : "refused", actor });
          return { ok: false, error: "The email server refused it. Check the SMTP settings and try again." };
        }
        this.s.outbound.add(bid, { channel: "email", to: toEmail, toName, subject, body, status: "sent", providerId: messageId, actor });
        this.s.platform.logActivity(bid, actor, "email", `Emailed ${who}: ${subject}`, "/app");
        actions.push({ kind: "email", label: `Emailed ${who}`, link: "/app" });
        this.s.learning.emailSent(bid, userId, tz, { toName, to: toEmail, subject, body });
        return { ok: true, to: toEmail, to_name: toName, subject };
      }
      case "make_call": {
        const i = input as { to: string | null; message: string | null; template?: string | null; order_number?: number | null; late_minutes?: number | null };
        let want = String(i.to ?? "").trim();
        let message = String(i.message ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
        let orderWho: string | null = null;
        if (i.template) {
          const filled = this.orderCallTemplate(b, i.template, i.order_number ?? null, i.late_minutes ?? null);
          if ("error" in filled) return { ok: false, error: filled.error };
          message = filled.message;
          if (!want) want = filled.phone ?? filled.customer;
          if (filled.phone && want === filled.phone) orderWho = filled.customer;
        }
        if (!message) return { ok: false, error: "There's no message to say on the call." };
        if (!this.s.caller.configured) {
          return { ok: false, not_connected: true, say: `I can't dial because ${Caller.missingEnv().join(", ") || "the Twilio settings"} ${Caller.missingEnv().length > 1 ? "aren't" : "isn't"} set on the server. The call would say: "${message}" Want me to email instead?`, error: `Phone calls aren't connected (missing on the server: ${Caller.missingEnv().join(", ") || "Twilio settings"}). Offer to email instead.` };
        }
        let number = Caller.e164(want);
        let who: string | null = orderWho;
        if (!number) {
          const r = this.recipient(bid, want, "phone");
          if (r && Caller.e164(r.address)) { number = Caller.e164(r.address); who = r.name; }
        }
        if (!number) return { ok: false, error: `I don't have a phone number for "${want}". Ask the owner for it, then save it with save_contact (staff/suppliers) or on their customer record.` };
        // Dialing a number directly (or the confirmed call, which carries only the number): name it if it's someone saved.
        if (!who) {
          who = this.s.contacts.list(bid).find((x) => x.phone && Caller.e164(x.phone) === number)?.name
            ?? ws.listCustomers({ q: number.replace(/^\+1/, "").slice(-4), limit: 20 }).find((x) => x.phone && Caller.e164(x.phone) === number)?.name ?? null;
        }
        const digits = number.replace(/^\+1/, "").replace(/\D/g, "");
        const spoken = digits.length === 10 ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : number;
        const key = crypto.createHash("sha256").update(`${number}|${message}`).digest("hex").slice(0, 16);
        const gate = this.needsYes(sess, name, { to: number, message }, key, `Call ${who ?? spoken}?`, [who ?? "", spoken, digits.slice(-4)]);
        if (gate) return { ...gate, ask: `I'll call ${who ? `${who} at ` : ""}${spoken} and say: "${message}" Should I dial?` };
        let call: { sid: string; status: string };
        const statusUrl = this.s.caller.publicUrl ? `${this.s.caller.publicUrl}/api/b/${bid}/hooks/twilio/call-status` : null;
        try {
          // Amicable's own voice on the call: make the speech first (it's cached for Twilio's fetch);
          // if it can't be made, Twilio's built-in voice reads the message instead.
          let audioUrl = message.length <= MAX_TTS_CHARS ? this.s.caller.audioUrl(bid, message) : null;
          if (audioUrl && !(await this.s.voice.speak(bid, message).catch(() => null))) audioUrl = null;
          call = await this.s.caller.call(number, message, statusUrl, audioUrl);
        } catch (err) {
          console.warn("[call] failed:", err instanceof Error ? err.message : err);
          this.s.platform.logActivity(bid, actor, "call", `Call to ${who ?? spoken} failed`, "/app");
          this.s.outbound.add(bid, { channel: "call", to: number, toName: who, body: message, status: "failed", detail: err instanceof Error ? err.message : "failed", actor });
          const said = callError(err instanceof Error ? err.message : "unknown error");
          return { ok: false, error: said, say: said };
        }
        this.s.outbound.add(bid, { channel: "call", to: number, toName: who, body: message, status: call.status, providerId: call.sid, actor });
        this.s.platform.logActivity(bid, actor, "call", `Called ${who ?? spoken} (${call.status}): "${message.slice(0, 120)}"`, "/app");
        actions.push({ kind: "call", label: `Calling ${who ?? spoken}`, link: "/app" });
        return { ok: true, to: spoken, to_name: who, status: call.status };
      }
      case "list_contacts": {
        const i = input as { kind: string | null; query: string };
        // A loose filter: "employee" / "team" mean staff, "vendor" means supplier, anything else = everyone.
        const k = String(i.kind ?? "").toLowerCase();
        const kind: ContactKind | undefined = /staff|employee|team|worker|crew/.test(k) ? "staff" : /supplier|vendor/.test(k) ? "supplier" : (CONTACT_KINDS as string[]).includes(k) ? (k as ContactKind) : undefined;
        let list = this.s.contacts.list(bid, { kind, q: i.query });
        if (!list.length && kind) list = this.s.contacts.list(bid, { q: i.query });
        const contacts = list.map((c) => ({ name: c.name, kind: c.kind as string, role: c.role, phone: c.phone, email: c.email, notes: c.notes }));
        // Someone not saved as a contact may still be on the customer list with an email or phone.
        if (!list.length && i.query?.trim()) {
          for (const c of ws.listCustomers({ q: i.query.trim(), limit: 5 })) {
            if (c.email || c.phone) contacts.push({ name: c.name, kind: "customer", role: null, phone: c.phone, email: c.email, notes: c.notes });
          }
        }
        return { ok: true, contacts, ...(contacts.length ? {} : { note: "Nobody saved by that name. Ask the owner for their email or phone, then offer to save them." }) };
      }
      case "save_contact": {
        const i = input as { name: string; kind: ContactKind; role: string | null; phone: string | null; email: string | null; notes: string | null };
        const existing = this.s.contacts.list(bid).find((c) => c.name.toLowerCase() === String(i.name ?? "").trim().toLowerCase());
        const patch = Object.fromEntries(Object.entries({ kind: i.kind, role: i.role, phone: i.phone, email: i.email, notes: i.notes }).filter(([, v]) => v !== null && v !== undefined));
        const c = existing ? this.s.contacts.update(bid, existing.id, patch) : this.s.contacts.create(bid, { ...patch, kind: i.kind, name: i.name });
        const what = `${existing ? "Updated" : "Saved"} ${c.kind === "staff" ? "team member" : c.kind} ${c.name}`;
        this.s.platform.logActivity(bid, actor, "contact", what, "/app/settings#contacts");
        actions.push({ kind: "contact", label: what, link: "/app/settings#contacts" });
        return { ok: true, saved: { name: c.name, kind: c.kind, role: c.role, phone: c.phone, email: c.email }, updated: !!existing };
      }
      case "remove_contact": {
        const want = String((input as { name: string }).name ?? "").trim();
        const c = this.s.contacts.find(bid, want)[0];
        if (!c) return { ok: false, error: `No saved contact matches "${want}".` };
        const gate = this.needsYes(sess, name, input, c.id, `Delete ${c.name} from your ${c.kind === "staff" ? "team" : "suppliers"} list?`, [c.name]);
        if (gate) return gate;
        this.s.contacts.remove(bid, c.id);
        this.s.platform.logActivity(bid, actor, "contact", `Removed ${c.name} from contacts`, "/app/settings#contacts");
        return { ok: true, removed: c.name };
      }
      case "update_business_profile": {
        const i = input as Record<"phone" | "email" | "address" | "city" | "website" | "description", string | null>;
        const patch = Object.fromEntries(Object.entries(i).filter(([, v]) => typeof v === "string" && v.trim()).map(([k, v]) => [k, String(v).trim()]));
        if (!Object.keys(patch).length) return { ok: false, error: "Nothing to change." };
        if (patch.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.email)) return { ok: false, error: `"${patch.email}" isn't an email address.` };
        this.s.platform.updateBusiness(bid, patch);
        const fields = Object.keys(patch).join(", ");
        this.s.platform.logActivity(bid, actor, "business", `Updated the business ${fields}`, "/app/settings");
        actions.push({ kind: "business", label: `Saved business ${fields}`, link: "/app/settings" });
        return { ok: true, saved: patch };
      }
      case "find_past_actions": {
        const i = input as { kind: PastKind; match: string | null; on_date: string | null; weekday: string | null };
        const found = pastActions(this.s, bid, { kind: i.kind, match: i.match, onDate: i.on_date, weekday: i.weekday });
        return found.length
          ? { ok: true, found, note: "To repeat one, call the matching tool with these details (changing only what the owner asked). It will ask for a yes." }
          : { ok: false, error: `No earlier ${i.kind}${i.match ? ` matching "${i.match}"` : ""}${i.on_date || i.weekday ? ` on ${i.on_date ?? i.weekday}` : ""} found.` };
      }
      case "update_customer": {
        const i = input as { customer: string; new_name: string | null; phone: string | null; email: string | null; notes: string | null; lead_stage: string | null };
        const c = ws.listCustomers({ q: String(i.customer ?? "").trim(), limit: 5 })[0];
        if (!c) return { ok: false, error: `No customer matches "${i.customer}".` };
        const patch: Parameters<typeof ws.updateCustomer>[1] = {};
        if (i.new_name) patch.name = i.new_name;
        if (i.phone) patch.phone = i.phone;
        if (i.email) patch.email = i.email;
        if (i.notes) patch.notes = i.notes;
        if (i.lead_stage && this.on(bid, "re_leads")) patch.stage = i.lead_stage as "new";
        if (!Object.keys(patch).length) return { ok: false, error: "Nothing to change." };
        const done = ws.updateCustomer(c.id, patch);
        this.s.platform.logActivity(bid, actor, "customer", `Updated ${done.name}`, `/app/customers/${done.id}`);
        actions.push({ kind: "customer", label: `Updated ${done.name}`, link: `/app/customers/${done.id}` });
        return { ok: true, updated: done.name, changed: Object.keys(patch) };
      }
      case "update_appointment": {
        const i = input as { customer_name: string; date: string | null; new_date: string | null; new_time: string | null; service: string | null; duration_min: number | null; notes: string | null; cancel: boolean };
        const found = this.findAppointment(bid, i.customer_name, i.date);
        if ("error" in found) return { ok: false, error: found.error };
        const a = found.appt;
        if (i.cancel) {
          const gate = this.needsYes(sess, name, input, `${a.id}:cancel`, `Cancel ${a.customerName}'s ${a.service} on ${when(a.startsAt)}?`, [a.customerName]);
          if (gate) return gate;
          ws.updateAppointment(a.id, { status: "cancelled" });
          this.s.platform.logActivity(bid, actor, "booking", `Cancelled ${a.service} for ${a.customerName}`, "/app/appointments");
          actions.push({ kind: "appointment", label: `Cancelled ${a.customerName}'s ${a.service}`, link: `/app/appointments?date=${localDate(a.startsAt, tz)}` });
          return { ok: true, cancelled: `${a.service} for ${a.customerName}, ${when(a.startsAt)}` };
        }
        if (!i.new_date && !i.new_time && !i.service && !i.duration_min && i.notes === null) return { ok: false, error: "What should change: the time, what it is, its length or the notes?" };
        const patch: Parameters<typeof ws.updateAppointment>[1] = {};
        if (i.new_date || i.new_time) {
          const date = i.new_date ?? localDate(a.startsAt, tz);
          const time = i.new_time ?? new Date(a.startsAt).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return { ok: false, error: "Use date YYYY-MM-DD and time HH:MM." };
          patch.startsAt = zonedToEpoch(date, time, tz);
        }
        if (i.service?.trim()) patch.service = i.service.trim();
        if (i.duration_min) {
          if (i.duration_min < 5 || i.duration_min > 480) return { ok: false, error: "Length must be 5 to 480 minutes." };
          patch.durationMin = i.duration_min;
        }
        if (i.notes !== null) patch.notes = i.notes;
        const moved = ws.updateAppointment(a.id, patch);
        const newDate = localDate(moved.startsAt, tz);
        const link = `/app/appointments?date=${newDate}`;
        const minutes = Math.round((moved.endsAt - moved.startsAt) / 60_000);
        const off = patch.startsAt !== undefined || patch.durationMin !== undefined
          ? outsideHours(b.hours, newDate, new Date(moved.startsAt).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), minutes)
          : null;
        this.s.platform.logActivity(bid, actor, "booking", `Updated ${a.customerName}'s ${moved.service} (${when(moved.startsAt)})`, link);
        actions.push({ kind: "appointment", label: `Updated ${a.customerName}: ${moved.service}, ${when(moved.startsAt)}`, link });
        return { ok: true, moved: { customer: a.customerName, service: moved.service, now: when(moved.startsAt), minutes }, ...(off ? { outside_hours: off, note: HOURS_NOTE[off] } : {}) };
      }
      case "update_document": {
        const i = input as { query: string; new_title: string | null; category: string | null; expires_on: string | null };
        const d = this.s.docs.list(bid, { q: String(i.query ?? "").trim() })[0];
        if (!d) return { ok: false, error: `No document matches "${i.query}".` };
        const patch: { title?: string; category?: string; expiresAt?: number | null } = {};
        if (i.new_title?.trim()) patch.title = i.new_title.trim();
        if (i.category && DOC_CATEGORIES.includes(i.category)) patch.category = i.category;
        if (i.expires_on) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(i.expires_on)) return { ok: false, error: "expires_on must be YYYY-MM-DD" };
          patch.expiresAt = zonedToEpoch(i.expires_on, "23:59", tz);
        }
        if (!Object.keys(patch).length) return { ok: false, error: "Nothing to change." };
        const legal = LEGAL_CATEGORIES.has(d.category) || (!!patch.category && LEGAL_CATEGORIES.has(patch.category));
        if (legal) {
          const what = [patch.title && `rename it to "${patch.title}"`, patch.category && `move it to ${patch.category}`, i.expires_on && `set it to expire ${i.expires_on}`].filter(Boolean).join(", ");
          const key = crypto.createHash("sha256").update(`${d.id}|${JSON.stringify(patch)}`).digest("hex").slice(0, 16);
          const gate = this.needsYes(sess, name, input, key, `"${d.title}" (${d.category}): ${what}.`, [], { legal: true });
          if (gate) return gate;
        }
        const done = this.s.docs.update(bid, d.id, patch);
        this.s.platform.logActivity(bid, actor, "document", `Updated ${done.title}`, `/app/documents/${done.id}`);
        actions.push({ kind: "document", label: `Updated ${done.title}`, link: `/app/documents/${done.id}` });
        return { ok: true, updated: done.title, changed: Object.keys(patch) };
      }
      case "delete_document": {
        const q = String((input as { query: string }).query ?? "").trim();
        const d = this.s.docs.list(bid, { q })[0];
        if (!d) return { ok: false, error: `No document matches "${q}".` };
        const legal = LEGAL_CATEGORIES.has(d.category);
        const gate = this.needsYes(sess, name, input, `${d.id}:delete`, `Delete "${d.title}" (${d.category}) for good?`, legal ? [] : [d.title], { legal });
        if (gate) return gate;
        this.s.docs.remove(bid, d.id);
        this.s.platform.logActivity(bid, actor, "document", `Deleted ${d.title}`, "/app/documents");
        return { ok: true, deleted: d.title };
      }
      case "today_outlook": {
        const w = await this.s.weather.weather(bid).catch(() => null);
        const parts: string[] = [];
        if (w) {
          const wet = w.next12.find((h) => h.precipChance >= 50);
          parts.push(`It's ${w.now.tempF} and ${w.now.label.toLowerCase()} right now, with a high of ${w.today.highF} and a low of ${w.today.lowF}${wet ? `, and rain likely around ${wet.hour}` : ""}.`);
        } else parts.push("I can't reach the weather service right now.");
        if ((input as { crowd: boolean }).crowd) parts.push((await this.s.weather.crowd(bid)).tip);
        return { ok: true, say: parts.join(" ") };
      }
      case "get_weather": {
        const w = await this.s.weather.weather(bid).catch(() => null);
        if (!w) return { ok: false, error: "The weather service isn't answering right now." };
        return { ok: true, place: w.place, now: w.now, today: w.today, next_hours: w.next12.map((h) => `${h.hour}: ${h.tempF}°F ${h.label}${h.precipChance >= 30 ? ` (${h.precipChance}% rain)` : ""}`) };
      }
      case "get_expected_crowd": {
        const c = await this.s.weather.crowd(bid);
        return { ok: true, tip: c.tip, weather: c.weather, delivery_heavy: c.deliveryHeavy, hours: c.hours.map((h) => `${h.label}: ~${Math.round(h.expected)} orders (${h.level})`) };
      }
      case "finance_summary": {
        const now = this.s.clock();
        const open = ws.listInvoices({ kind: "invoice" }).filter((x) => x.status === "sent" || x.status === "draft");
        const exp = ws.listExpenses(now - 30 * 86_400_000, now);
        const byCat: Record<string, number> = {};
        for (const e of exp) byCat[e.category] = (byCat[e.category] ?? 0) + e.amountCents;
        return {
          ok: true,
          outstanding: open.map((x) => ({ number: x.number, customer: x.customerName, total: formatCents(x.totalCents), status: x.status, due: when(x.dueAt), overdue: !!x.dueAt && x.dueAt < now })),
          outstanding_total: formatCents(open.reduce((a, x) => a + x.totalCents, 0)),
          expenses_30_days: Object.entries(byCat).map(([k, v]) => `${k}: ${formatCents(v)}`),
          expenses_30_days_total: formatCents(exp.reduce((a, e) => a + e.amountCents, 0)),
        };
      }
      case "set_invoice_status": {
        const i = input as { number: string; status: "sent" | "paid" | "void" };
        const n = i.number.toLowerCase();
        const inv = ws.listInvoices().find((x) => x.number.toLowerCase() === n || (/\d/.test(n) && x.number.replace(/\D/g, "").replace(/^0+/, "") === n.replace(/\D/g, "").replace(/^0+/, "")));
        if (!inv) return { ok: false, error: `No invoice ${i.number}.` };
        if (i.status === "void") {
          const gate = this.needsYes(sess, name, input, `${inv.id}:void`, `Void ${inv.number} for ${inv.customerName} (${formatCents(inv.totalCents)})?`, [inv.number, inv.customerName]);
          if (gate) return gate;
        }
        const done = ws.setInvoiceStatus(inv.id, i.status);
        this.s.platform.logActivity(bid, actor, "invoice", `${done.number} marked ${i.status}`, `/app/finance/${done.id}`);
        actions.push({ kind: "invoice", label: `${done.number} → ${i.status}`, link: `/app/finance/${done.id}` });
        return { ok: true, invoice: done.number, now: i.status };
      }
      case "add_expense": {
        const i = input as { amount_dollars: number; vendor: string | null; description: string | null; category: string; date: string | null };
        if (!(i.amount_dollars > 0)) return { ok: false, error: "The amount must be more than zero." };
        const spentAt = i.date && /^\d{4}-\d{2}-\d{2}$/.test(i.date) ? zonedToEpoch(i.date, "12:00", tz) : this.s.clock();
        const e = ws.createExpense({ spentAt, amountCents: Math.round(i.amount_dollars * 100), vendor: i.vendor, description: i.description, category: i.category || "Other" });
        this.s.platform.logActivity(bid, actor, "expense", `Recorded ${formatCents(e.amountCents)} expense${e.vendor ? ` (${e.vendor})` : ""}`, "/app/finance");
        actions.push({ kind: "invoice", label: `Recorded a ${formatCents(e.amountCents)} expense`, link: "/app/finance", undo: { kind: "expense", id: e.id } });
        return { ok: true, recorded: formatCents(e.amountCents), category: e.category };
      }
      case "inbox_messages": {
        const list = ws.listConversations({ limit: 15 });
        return { ok: true, conversations: list.map((c) => ({ customer: c.customerName ?? "unknown", channel: c.channel, status: c.status, summary: c.summary, last_message: c.lastMessage?.slice(0, 200) ?? null, when: when(c.updatedAt) })) };
      }
      case "business_insights":
        return { ok: true, facts: insightFacts(buildInsights(this.s, bid)) };
      case "update_kitchen_settings": {
        const i = input as { ovens: number | null; cooks: number | null };
        const patch: { ovenSlots?: number; workers?: number } = {};
        if (i.ovens !== null) {
          if (i.ovens < 1 || i.ovens > 24) return { ok: false, error: "Oven space must be between 1 and 24 pizzas." };
          patch.ovenSlots = i.ovens;
        }
        if (i.cooks !== null) {
          if (i.cooks < 1 || i.cooks > 12) return { ok: false, error: "Cooks must be between 1 and 12." };
          patch.workers = i.cooks;
        }
        if (!Object.keys(patch).length) return { ok: false, error: "What should change: oven space or the number of cooks?" };
        const cfg = this.s.orders(bid).setKitchenConfig(patch);
        const what = `${cfg.ovenSlots} pizzas in the ovens and ${cfg.workers} cook${cfg.workers === 1 ? "" : "s"}`;
        this.s.platform.logActivity(bid, actor, "order", `Kitchen set to ${what}`, "/app/kitchen");
        actions.push({ kind: "order", label: `Kitchen: ${what}`, link: "/app/kitchen" });
        return { ok: true, say: `Done, the kitchen's set to ${what}. Ready times use that now.` };
      }
      case "add_menu_item": {
        const i = input as { name: string; kind: "pizza" | "side" | "drink" | "dessert"; price_dollars: number | null; size_prices: { size: Size; price_dollars: number }[] | null; description: string | null };
        const menu = getSetting<Menu>(this.s.db, bid, "menu");
        if (!menu) return { ok: false, error: "There's no menu set up yet." };
        const nm = String(i.name).trim().replace(/\s+/g, " ").slice(0, 80);
        if (!nm) return { ok: false, error: "What's the new item called?" };
        const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
        const dup = menu.items.find((x) => norm(x.name) === norm(nm));
        if (dup) return { ok: false, error: `${dup.name} is already on the menu. Use update_menu_item to change it.` };
        const okPrice = (d: number) => Number.isFinite(d) && d > 0 && d <= 500;
        const id = `${norm(nm).slice(0, 30) || "item"}_${crypto.randomBytes(2).toString("hex")}`;
        let item: MenuItem;
        if (i.kind === "pizza") {
          const by = new Map((i.size_prices ?? []).map((p) => [p.size, p.price_dollars]));
          const missing = SIZES.filter((z) => !by.has(z));
          if (missing.length) return { ok: false, error: `A pizza needs a price for each size. Still need: ${missing.join(", ")}.` };
          if ([...by.values()].some((d) => !okPrice(d))) return { ok: false, error: "Prices must be between $0.01 and $500." };
          item = { kind: "pizza", id, name: nm, description: i.description?.trim().slice(0, 300) ?? "", priceCents: Object.fromEntries(SIZES.map((z) => [z, Math.round(by.get(z)! * 100)])) as Record<Size, number>, defaultToppings: [], aliases: [nm.toLowerCase()], available: true };
        } else {
          if (i.price_dollars === null) return { ok: false, error: `What's the price for ${nm}?` };
          if (!okPrice(i.price_dollars)) return { ok: false, error: "Prices must be between $0.01 and $500." };
          const oven = i.kind === "side" && /calzone|stromboli|knot|wing|bread|roll|bake/i.test(nm);
          item = { kind: i.kind, id, name: nm, description: i.description?.trim().slice(0, 300) ?? "", priceCents: Math.round(i.price_dollars * 100), prepMin: i.kind === "drink" ? 0 : 5, bakeMin: oven ? 12 : 0, aliases: [nm.toLowerCase()], available: true };
        }
        menu.items.push(item);
        setSetting(this.s.db, bid, "menu", menu);
        this.s.orders(bid).invalidateMenu();
        const price = typeof item.priceCents === "number" ? formatCents(item.priceCents) : `${formatCents(item.priceCents.small)} to ${formatCents(item.priceCents.xlarge)}`;
        this.s.platform.logActivity(bid, actor, "menu", `Added ${nm} to the menu (${price})`, "/app/menu");
        actions.push({ kind: "menu", label: `Added ${nm} (${price})`, link: "/app/menu" });
        return { ok: true, added: nm, price, say: `Added ${nm} to the menu at ${price}.` };
      }
      case "update_menu_item": {
        const i = input as { item: string; new_name: string | null; price_dollars: number | null; size_prices: { size: Size; price_dollars: number }[] | null; description: string | null };
        const menu = getSetting<Menu>(this.s.db, bid, "menu");
        if (!menu) return { ok: false, error: "There's no menu set up yet." };
        const it = this.menuItem(menu, i.item);
        if (!it) return { ok: false, error: `Nothing on the menu matches "${i.item}".` };
        const changed: string[] = [];
        if (i.new_name?.trim()) { it.name = i.new_name.trim().slice(0, 80); changed.push(`renamed to ${it.name}`); }
        if (i.description !== null) { it.description = i.description.trim().slice(0, 300); changed.push("new description"); }
        if (it.kind === "pizza" && (i.size_prices?.length || i.price_dollars !== null)) {
          if (!i.size_prices?.length) return { ok: false, error: `${it.name} is a pizza with a price per size. Which sizes, at what prices?` };
          for (const p of i.size_prices) {
            if (!(p.price_dollars > 0 && p.price_dollars <= 500)) return { ok: false, error: "Prices must be between $0.01 and $500." };
            it.priceCents[p.size] = Math.round(p.price_dollars * 100);
            changed.push(`${p.size} ${formatCents(it.priceCents[p.size])}`);
          }
        } else if (it.kind !== "pizza" && i.price_dollars !== null) {
          if (!(i.price_dollars > 0 && i.price_dollars <= 500)) return { ok: false, error: "Prices must be between $0.01 and $500." };
          it.priceCents = Math.round(i.price_dollars * 100);
          changed.push(`now ${formatCents(it.priceCents)}`);
        }
        if (!changed.length) return { ok: false, error: `What should change about ${it.name}?` };
        setSetting(this.s.db, bid, "menu", menu);
        this.s.orders(bid).invalidateMenu();
        this.s.platform.logActivity(bid, actor, "menu", `${it.name}: ${changed.join(", ")}`, "/app/menu");
        actions.push({ kind: "menu", label: `${it.name}: ${changed.join(", ")}`, link: "/app/menu" });
        return { ok: true, updated: it.name, changed, say: `Done, ${it.name} is ${changed.join(", ")}.`.replace(" is renamed", ", renamed").replace(" is new description", " has a new description") };
      }
      case "set_specials": {
        const i = input as { date: string; items: string[]; note: string | null; replace: boolean | null };
        const menu = getSetting<Menu>(this.s.db, bid, "menu");
        if (!menu) return { ok: false, error: "There's no menu set up yet." };
        const today = localDate(this.s.clock(), tz);
        const d = String(i.date).trim().toLowerCase();
        const date = d === "today" ? today : d === "tomorrow" ? addDays(today, 1) : /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
        if (!date) return { ok: false, error: `"${i.date}" isn't a day I understand. Say today, tomorrow or a date.` };
        if (date < today) return { ok: false, error: "That day has already passed." };
        const ids: string[] = [];
        for (const name of i.items) {
          const it = this.menuItem(menu, name);
          if (!it) return { ok: false, error: `Nothing on the menu matches "${name}". Add it first with add_menu_item.` };
          ids.push(it.id);
        }
        const all = getSetting<Specials>(this.s.db, bid, "specials") ?? {};
        for (const k of Object.keys(all)) if (k < today) delete all[k];
        const before = i.replace ? [] : all[date]?.itemIds ?? [];
        const next = [...new Set([...before, ...ids])];
        if (next.length) all[date] = { itemIds: next, note: i.note?.trim().slice(0, 120) || all[date]?.note || null };
        else delete all[date];
        setSetting(this.s.db, bid, "specials", all);
        const day = date === today ? "today" : date === addDays(today, 1) ? "tomorrow" : formatDay(date);
        const names = next.map((x) => menu.items.find((m) => m.id === x)?.name ?? x);
        this.s.platform.logActivity(bid, actor, "menu", names.length ? `Specials ${day}: ${names.join(", ")}` : `Cleared the specials for ${day}`, "/app/menu");
        actions.push({ kind: "menu", label: names.length ? `Specials ${day}: ${names.join(", ")}` : `No specials ${day}`, link: "/app/menu" });
        return { ok: true, date, specials: names, say: names.length ? `${listWords(names)} ${names.length > 1 ? "are" : "is"} on the specials ${day}${all[date]?.note ? ` (${all[date]!.note})` : ""}.` : `Cleared the specials for ${day}.` };
      }
      case "update_task": {
        const i = input as { task: string; new_title: string | null; notes: string | null; due_date: string | null; due_time: string | null; priority: "low" | "normal" | "high" | null };
        const t = this.findTask(bid, i.task);
        if ("error" in t) return { ok: false, error: t.error };
        const patch: Parameters<typeof ws.updateTask>[1] = {};
        if (i.new_title?.trim()) patch.title = i.new_title.trim();
        if (i.notes !== null) patch.notes = i.notes;
        if (i.priority) patch.priority = i.priority;
        if (i.due_date || i.due_time) {
          const date = i.due_date ?? (t.task.dueAt ? localDate(t.task.dueAt, tz) : localDate(this.s.clock(), tz));
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (i.due_time && !/^\d{2}:\d{2}$/.test(i.due_time))) return { ok: false, error: "Use a date like 2026-12-08 and a time like 14:30." };
          patch.dueAt = zonedToEpoch(date, i.due_time ?? "17:00", tz);
        }
        if (!Object.keys(patch).length) return { ok: false, error: "What should change about that task?" };
        const done = ws.updateTask(t.task.id, patch);
        this.s.platform.logActivity(bid, actor, "task", `Updated task: ${done.title}`, "/app/tasks");
        actions.push({ kind: "task", label: `Updated task: ${done.title}`, link: "/app/tasks" });
        return { ok: true, updated: done.title, due: when(done.dueAt), priority: done.priority, say: `Updated "${done.title}"${done.dueAt ? `, due ${when(done.dueAt)}` : ""}.` };
      }
      case "delete_task": {
        const t = this.findTask(bid, (input as { task: string }).task);
        if ("error" in t) return { ok: false, error: t.error };
        const gate = this.needsYes(sess, name, input, `${t.task.id}:delete`, `Delete the task "${t.task.title}"?`, [t.task.title]);
        if (gate) return { ...gate, ask: `Delete the task "${t.task.title}" for good? Should I delete it?` };
        ws.deleteTask(t.task.id);
        this.s.platform.logActivity(bid, actor, "task", `Deleted task: ${t.task.title}`, "/app/tasks");
        actions.push({ kind: "task", label: `Deleted task: ${t.task.title}`, link: "/app/tasks" });
        return { ok: true, deleted: t.task.title, say: `Deleted "${t.task.title}".` };
      }
      case "delete_customer": {
        const want = String((input as { customer: string }).customer).trim();
        const list = ws.listCustomers({ q: want, limit: 5 });
        const c = list.find((x) => x.name.toLowerCase() === want.toLowerCase()) ?? (list.length === 1 ? list[0] : null);
        if (!c) return { ok: false, error: list.length ? `More than one customer matches "${want}": ${list.map((x) => x.name).join(", ")}. Which one?` : `No customer matches "${want}".` };
        const gate = this.needsYes(sess, name, input, `${c.id}:delete`, `Delete ${c.name}'s customer record?`, [c.name]);
        if (gate) return { ...gate, ask: `Delete ${c.name}'s customer record for good, with their notes and history? Should I delete it?` };
        ws.deleteCustomer(c.id);
        this.s.platform.logActivity(bid, actor, "customer", `Deleted customer ${c.name}`, "/app/customers");
        actions.push({ kind: "customer", label: `Deleted ${c.name}`, link: "/app/customers" });
        return { ok: true, deleted: c.name, say: `Deleted ${c.name}'s record.` };
      }
      case "delete_appointment": {
        const i = input as { customer_name: string; date: string | null };
        const a = this.findAppointment(bid, i.customer_name, i.date);
        if ("error" in a) return { ok: false, error: a.error };
        const what = `${a.appt.customerName}'s ${a.appt.service} on ${when(a.appt.startsAt)}`;
        const gate = this.needsYes(sess, name, input, `${a.appt.id}:delete`, `Delete ${what}?`, [a.appt.customerName]);
        if (gate) return { ...gate, ask: `Delete ${what} from the calendar? Should I delete it?` };
        ws.deleteAppointment(a.appt.id);
        this.s.platform.logActivity(bid, actor, "booking", `Deleted ${what}`, "/app/appointments");
        actions.push({ kind: "appointment", label: `Deleted ${what}`, link: `/app/appointments?date=${localDate(a.appt.startsAt, tz)}` });
        return { ok: true, deleted: what, say: `Deleted ${what}.` };
      }
      case "delete_expense": {
        const q = String((input as { query: string }).query).trim().toLowerCase();
        const amount = Number(q.replace(/[^0-9.]/g, ""));
        const list = ws.listExpenses(this.s.clock() - 120 * 86_400_000, this.s.clock() + 86_400_000).filter((e) =>
          (q && `${e.vendor ?? ""} ${e.description ?? ""} ${e.category}`.toLowerCase().includes(q)) || (amount > 0 && /\d/.test(q) && e.amountCents === Math.round(amount * 100)));
        if (!list.length) return { ok: false, error: `No recent expense matches "${q}".` };
        if (list.length > 1) return { ok: false, error: `${list.length} expenses match: ${list.slice(0, 5).map((e) => `${formatCents(e.amountCents)} ${e.vendor ?? e.description ?? e.category} on ${localDate(e.spentAt, tz)}`).join("; ")}. Which one?` };
        const e = list[0];
        const what = `the ${formatCents(e.amountCents)} expense${e.vendor ? ` from ${e.vendor}` : ""} on ${localDate(e.spentAt, tz)}`;
        const gate = this.needsYes(sess, name, input, `${e.id}:delete`, `Delete ${what}?`, [e.vendor ?? "", formatCents(e.amountCents)]);
        if (gate) return { ...gate, ask: `Delete ${what}? Should I delete it?` };
        ws.deleteExpense(e.id);
        this.s.platform.logActivity(bid, actor, "expense", `Deleted ${what}`, "/app/finance");
        actions.push({ kind: "invoice", label: `Deleted ${what}`, link: "/app/finance" });
        return { ok: true, deleted: what, say: `Deleted ${what}.` };
      }
      case "file_document": {
        const id = String((input as { document_id: string }).document_id).trim();
        let d;
        try { d = this.s.docs.get(bid, id); } catch { return { ok: false, error: "I can't find that document. Try attaching it again." }; }
        const done = await this.s.docs.analyze(b, d.id, "document");
        this.s.platform.logActivity(bid, actor, "document", `Filed ${done.title} under ${done.category}`, `/app/documents/${done.id}`);
        actions.push({ kind: "document", label: `Filed ${done.title} (${done.category})`, link: `/app/documents/${done.id}` });
        const first = String(done.summary ?? "").split(/(?<=[.!?])\s+/)[0] ?? "";
        return {
          ok: true, title: done.title, category: done.category, summary: done.summary, details: done.details, expires: done.expiresAt ? localDate(done.expiresAt, tz) : null, link: `/app/documents/${done.id}`,
          say: `Got it. I filed "${done.title}" under ${done.category}.${first ? ` ${first}` : ""}${done.expiresAt ? ` It expires ${formatDay(localDate(done.expiresAt, tz))}, so I'll keep an eye on that.` : ""}`,
        };
      }
      case "reply_to_customer": {
        const i = input as { customer: string; message: string };
        const want = String(i.customer).trim().toLowerCase();
        const msg = String(i.message).trim().slice(0, 4000);
        if (!msg) return { ok: false, error: "What should the reply say?" };
        const convs = ws.listConversations({ limit: 100 }).filter((c) => (c.customerName ?? "").toLowerCase().includes(want));
        const conv = convs.find((c) => c.status === "needs_reply") ?? convs[0];
        if (!conv) return { ok: false, error: `There's no Inbox conversation with "${i.customer}".` };
        const who = conv.customerName ?? "the customer";
        const key = crypto.createHash("sha256").update(`${conv.id}|${msg}`).digest("hex").slice(0, 16);
        const gate = this.needsYes(sess, name, input, key, `Reply to ${who}.`, [who]);
        if (gate) return { ...gate, draft: msg, ask: `Here's the reply to ${who}. Want me to send it?` };
        ws.addMessage(conv.id, "staff", msg);
        ws.updateConversation(conv.id, { status: "open" });
        this.s.platform.logActivity(bid, actor, "message", `Replied to ${who}`, "/app/inbox");
        actions.push({ kind: "email", label: `Replied to ${who}`, link: "/app/inbox" });
        return { ok: true, replied_to: who, say: `Sent. ${who} has your reply in the Inbox conversation.` };
      }
      case "write_marketing": {
        const i = input as { format: string; goal: string };
        if (String(i.goal).trim().length < 3) return { ok: false, error: "What's the post or promotion about?" };
        const text = await writeMarketing(this.s.ai, b, { format: i.format, goal: i.goal }, insightFacts(buildInsights(this.s, bid)).map((x) => `Recorded data: ${x}`));
        return { ok: true, draft: text, say: `Here's a draft for "${String(i.goal).slice(0, 60)}". It's on screen; nothing's posted.` };
      }
      case "set_tool_enabled": {
        const i = input as { tool: string; enabled: boolean };
        const want = String(i.tool).toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
        const offered = toolsForCategories(b.categories).filter((t) => t.availability === "built");
        const tool = offered.find((t) => t.id === want.replace(/ /g, "_") || t.name.toLowerCase() === want) ?? offered.find((t) => want && (t.name.toLowerCase().includes(want) || want.includes(t.name.toLowerCase().split(" ")[0])));
        if (!tool) return { ok: false, error: `There's no tool called "${i.tool}" for this business.` };
        if (this.on(bid, tool.id) === i.enabled) return { ok: true, already: `${tool.name} is already ${i.enabled ? "on" : "off"}.` };
        if (!i.enabled) {
          const gate = this.needsYes(sess, name, input, `${tool.id}:off`, `Turn off ${tool.name}?`, [tool.name]);
          if (gate) return { ...gate, ask: `Turn off ${tool.name}? Its page goes away until you turn it back on. Should I turn it off?` };
          this.s.platform.disableTool(bid, tool.id, actor);
        } else this.s.platform.enableTool(bid, tool.id, actor);
        actions.push({ kind: "navigate", label: `${tool.name} ${i.enabled ? "on" : "off"}`, link: "/app/tools" });
        return { ok: true, say: `${tool.name} is ${i.enabled ? "on" : "off"} now.` };
      }
      case "simulate_week": {
        if (!b.isDemo) return { ok: false, error: "Simulating a week only works on the demo business, so real data never gets fake orders." };
        const days = Math.min(Math.max((input as { days: number | null }).days ?? 7, 1), 14);
        const gate = this.needsYes(sess, name, { days }, `sim:${days}`, `Simulate ${days} days.`, ["simulate", "week"]);
        if (gate) return { ...gate, ask: `I'll add about ${days * 14} demo pickup orders over the past ${days} days and a few bookings for the coming ${days} days. Should I go ahead?` };
        const r = simulateWeek(this.s, bid, days);
        this.s.platform.logActivity(bid, actor, "order", `Simulated ${days} days: ${r.orders} orders, ${r.bookings} bookings`, "/app/insights");
        actions.push({ kind: "order", label: `Simulated ${r.orders} orders and ${r.bookings} bookings`, link: "/app/insights" });
        return { ok: true, ...r, revenue: formatCents(r.revenueCents), say: `Done. I added ${r.orders} orders over the past ${days} days, about ${formatCents(r.revenueCents)} in sales, and ${r.bookings} bookings for the coming week.` };
      }
      default:
        throw new PlatformError(400, `Unknown tool ${name}`);
    }
  }

  /** Names of the tools Amicable has for this business right now. */
  toolNames(bid: string): string[] {
    return this.tools(bid).map((t) => t.name);
  }

  /**
   * Run one tool exactly as Amicable would (same code, same yes-gates), outside a conversation.
   * With confirm, a tool that asks for a yes gets one in the next turn. For the tool audit.
   */
  async runTool(userId: string, userName: string, bid: string, name: string, input: unknown, confirm = false): Promise<{ out: Record<string, unknown>; asked: string | null; actions: AssistantAction[] }> {
    const s = this.session(null, userId, bid);
    try {
      const b = this.s.platform.getBusiness(bid);
      const actions: AssistantAction[] = [];
      s.turn = 1;
      s.lastUserText = "please do this";
      let out = (await this.run(b, s, userName, name, input, actions)) as Record<string, unknown>;
      let asked: string | null = null;
      const waiting = () => s.pending[s.pending.length - 1];
      if (confirm && out?.needs_confirmation && waiting()) {
        asked = String(out.ask ?? "");
        s.prevReply = asked;
        s.turn = 2;
        s.lastUserText = "yes";
        const w = waiting();
        out = (await this.run(b, s, userName, w.tool, w.input, actions)) as Record<string, unknown>;
      }
      return { out, asked, actions };
    } finally {
      this.sessions.delete(s.id);
    }
  }

  /** Which tool ids exist (for tests). */
  static knownToolIds() {
    return [...TOOL_BY_ID.keys()];
  }
}

/** What's still missing for this business, for the system prompt (empty when nothing is). */
function setupPrompt(gaps: { ask: string }[]): string {
  if (!gaps.length) return "";
  return `
- Still to set up for this business: ${gaps.map((g) => g.ask).join(" ")} When it fits (a quiet moment, or right after you helped with something), offer to set up ONE of these with a short question, and save the answers with save_contact / update_business_profile. Don't push if they're busy or say not now, and don't ask again in the same conversation.`;
}
