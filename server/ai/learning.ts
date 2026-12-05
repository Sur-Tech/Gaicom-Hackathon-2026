// Amicable learns from the owner, without extra AI calls:
//  - habits from what they actually do (emails they send, reorders, when they check in,
//    which suggestions they take or turn down), turned into memory notes;
//  - patterns in the business's own data (best sellers, busy and slow times, regulars,
//    typical order size).
// It uses them proactively ("You usually reorder mozzarella on Saturdays. Want me to do that
// now?"). A suggestion turned down twice stops appearing. Everything learned can be deleted.
// Stored in the existing tables: ai_memories (notes) and business_settings (habit log).
import type { DB } from "../db";
import { getSetting, setSetting } from "../db";
import type { MemoryStore } from "./memory";
import { formatCents } from "../../shared/pricing";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MAX_LOG = 200;

export interface Reorder { item: string; qty: number; unit: string; supplier: string; at: number; weekday: number }
export interface Habits {
  emails: { to: string; at: number; greeting: string | null; closing: string | null }[];
  reorders: Reorder[];
  checkins: number[];
  /** Suggestion id → how often it was taken / turned down. */
  answers: Record<string, { yes: number; no: number }>;
  /** Business-data insights the owner deleted. */
  hidden: string[];
}
export interface Learned { id: string; text: string; from: "you" | "data"; kind: string }
export interface Suggestion { id: string; text: string; prompt: string; tone: "learned" | "urgent" | "info" }

const key = (userId: string) => `amicable_habits:${userId}`;
const empty = (): Habits => ({ emails: [], reorders: [], checkins: [], answers: {}, hidden: [] });

function hourLabel(h: number) {
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}
function local(at: number, tz: string) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(at);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.find((x) => x.type === "weekday")!.value);
  return { weekday: wd, hour: Number(p.find((x) => x.type === "hour")!.value) % 24 };
}
function mostCommon<T>(xs: T[]): { value: T; count: number } | null {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  let best: { value: T; count: number } | null = null;
  for (const [value, count] of m) if (!best || count > best.count) best = { value, count };
  return best;
}

/** "20 pounds of mozzarella", "3 cases of pizza boxes" in a reorder email. */
export function parseReorder(text: string): { item: string; qty: number; unit: string } | null {
  if (!/\b(re-?order|order more|restock|send (us|over)|could you send|please send|need more)\b/i.test(text)) return null;
  const m = /\b(\d{1,4})\s*(pounds?|lbs?|cases?|boxes|box|bags?|gallons?|dozen|cartons?|packs?|kg|units?)\s+(?:of\s+)?(?:(?:whole[- ]milk|fresh|shredded|low[- ]moisture)\s+)?([a-z][a-z' -]{2,28}?)(?=[.,;!?\n]| with| for| by| from| on|$)/i.exec(text);
  if (!m) return null;
  const unit = m[2].toLowerCase().replace(/^lbs?$/, "pounds").replace(/^pound$/, "pounds");
  return { qty: Number(m[1]), unit, item: m[3].trim().toLowerCase() };
}

export class Learning {
  constructor(private db: DB, private memory: MemoryStore, private clock: () => number) {}

  habits(bid: string, userId: string): Habits {
    return { ...empty(), ...(getSetting<Partial<Habits>>(this.db, bid, key(userId)) ?? {}) };
  }
  private save(bid: string, userId: string, h: Habits) {
    h.emails = h.emails.slice(-MAX_LOG);
    h.reorders = h.reorders.slice(-MAX_LOG);
    h.checkins = h.checkins.slice(-MAX_LOG);
    setSetting(this.db, bid, key(userId), h);
  }

  /** Each time the owner talks to Amicable (for "when they check in"). */
  checkIn(bid: string, userId: string, tz: string) {
    const h = this.habits(bid, userId);
    const now = this.clock();
    if (h.checkins.length && now - h.checkins[h.checkins.length - 1] < 30 * 60_000) return;
    h.checkins.push(now);
    this.save(bid, userId, h);
    const hours = h.checkins.map((t) => local(t, tz).hour);
    const top = mostCommon(hours);
    if (top && top.count >= 4 && top.count / hours.length >= 0.4) {
      this.note(bid, userId, `checkin`, `Usually checks in with Amicable around ${hourLabel(top.value)}.`, "fact");
    }
  }

  /** After an email goes out: supplier, reorder amounts and how they write. */
  emailSent(bid: string, userId: string, tz: string, mail: { toName: string | null; to: string; subject: string; body: string }) {
    const h = this.habits(bid, userId);
    const now = this.clock();
    const lines = mail.body.split("\n").map((l) => l.trim()).filter(Boolean);
    const greeting = lines[0] && /^(hi|hello|hey|dear|good (morning|afternoon))\b/i.test(lines[0]) ? lines[0].replace(/[A-Z][\w'-]*( [A-Z][\w'-]*)*(?=[,!]?$)/, "{name}").slice(0, 40) : null;
    const closing = lines.length > 2 ? lines.slice(-2).join(" / ").slice(0, 80) : null;
    const who = mail.toName ?? mail.to;
    h.emails.push({ to: who, at: now, greeting, closing });
    const r = parseReorder(`${mail.subject}\n${mail.body}`);
    if (r) h.reorders.push({ ...r, supplier: who, at: now, weekday: local(now, tz).weekday });
    this.save(bid, userId, h);
    this.refreshNotes(bid, userId);
  }

  /** The owner took (yes) or turned down (no) a suggestion. */
  answered(bid: string, userId: string, id: string, yes: boolean) {
    const h = this.habits(bid, userId);
    const a = (h.answers[id] ??= { yes: 0, no: 0 });
    if (yes) a.yes++;
    else a.no++;
    this.save(bid, userId, h);
  }

  /** Turn the habit log into memory notes (deduplicated by the memory store). */
  refreshNotes(bid: string, userId: string) {
    const h = this.habits(bid, userId);
    const sup = mostCommon(h.emails.map((e) => e.to));
    if (sup && sup.count >= 2) this.note(bid, userId, `supplier`, `Emails ${sup.value} most often.`, "fact");
    for (const [item, list] of groupBy(h.reorders, (r) => r.item)) {
      if (list.length < 2) continue;
      const qty = mostCommon(list.map((r) => `${r.qty} ${r.unit}`))!;
      const day = mostCommon(list.map((r) => r.weekday))!;
      const from = mostCommon(list.map((r) => r.supplier))!;
      const when = day.count >= 2 ? ` on ${DAYS[day.value]}s` : "";
      this.note(bid, userId, `reorder:${item}`, `Usually reorders ${qty.value} of ${item} from ${from.value}${when}.`, "fact");
    }
    const greet = mostCommon(h.emails.map((e) => e.greeting).filter(Boolean) as string[]);
    if (greet && greet.count >= 2) this.note(bid, userId, `greeting`, `Starts emails with "${greet.value.replace("{name}", "<name>")}".`, "style");
  }

  /** One note per topic: replace the older note on the same topic. */
  private note(bid: string, userId: string, topic: string, text: string, kind: "fact" | "style") {
    const tag = topicTag(topic);
    for (const m of this.memory.list(bid, userId)) {
      if (m.source === "learned" && topicTag(topicOf(m.text)) === tag && m.text !== text) this.memory.remove(bid, userId, m.id);
    }
    this.memory.add(bid, userId, text, kind, "learned");
  }

  /** Patterns in the business's own orders over the last 4 weeks. */
  dataInsights(bid: string, tz: string): Learned[] {
    const since = this.clock() - 28 * 86_400_000;
    const orders = this.db.prepare("SELECT id, customer_name, total_cents, created_at FROM orders WHERE business_id = ? AND status != 'cancelled' AND created_at >= ?")
      .all(bid, since) as { id: string; customer_name: string; total_cents: number; created_at: number }[];
    if (orders.length < 10) return [];
    const out: Learned[] = [];
    const items = this.db.prepare(`SELECT i.name, SUM(i.quantity) AS n FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.business_id = ? AND o.status != 'cancelled' AND o.created_at >= ? GROUP BY i.name ORDER BY n DESC LIMIT 3`).all(bid, since) as { name: string; n: number }[];
    if (items.length) out.push({ id: "data:best", kind: "best sellers", from: "data", text: `Best sellers lately: ${items.map((i) => `${i.name} (${i.n})`).join(", ")}.` });
    const slots = new Map<string, number>();
    const days = new Map<number, number>();
    for (const o of orders) {
      const l = local(o.created_at, tz);
      slots.set(`${l.weekday}:${l.hour}`, (slots.get(`${l.weekday}:${l.hour}`) ?? 0) + 1);
      days.set(l.weekday, (days.get(l.weekday) ?? 0) + 1);
    }
    const busiest = [...slots].sort((a, b) => b[1] - a[1])[0];
    if (busiest) {
      const [wd, hr] = busiest[0].split(":").map(Number);
      out.push({ id: "data:busy", kind: "busy times", from: "data", text: `Busiest hour is usually ${DAYS[wd]} ${hourLabel(hr)}–${hourLabel((hr + 1) % 24)}.` });
    }
    const openDays = [...days].sort((a, b) => a[1] - b[1]);
    if (openDays.length >= 3) out.push({ id: "data:slow", kind: "slow periods", from: "data", text: `Slowest day is usually ${DAYS[openDays[0][0]]}, busiest is ${DAYS[openDays[openDays.length - 1][0]]}.` });
    const regulars = mostCommonList(orders.map((o) => o.customer_name)).filter((r) => r.count >= 3).slice(0, 3);
    if (regulars.length) out.push({ id: "data:regulars", kind: "regulars", from: "data", text: `Regulars: ${regulars.map((r) => `${r.value} (${r.count} orders)`).join(", ")}.` });
    const avg = Math.round(orders.reduce((a, o) => a + o.total_cents, 0) / orders.length);
    out.push({ id: "data:size", kind: "order size", from: "data", text: `A typical order is about ${formatCents(avg)} (${orders.length} orders in 4 weeks).` });
    return out;
  }

  /** Everything learned, for Settings → Amicable (hidden data insights left out). */
  list(bid: string, userId: string, tz: string): Learned[] {
    const hidden = new Set(this.habits(bid, userId).hidden);
    const mine: Learned[] = this.memory.list(bid, userId).map((m) => ({ id: m.id, text: m.text, from: "you", kind: m.kind }));
    return [...mine, ...this.dataInsights(bid, tz).filter((d) => !hidden.has(d.id))];
  }

  remove(bid: string, userId: string, id: string): boolean {
    if (id.startsWith("data:")) {
      const h = this.habits(bid, userId);
      if (!h.hidden.includes(id)) h.hidden.push(id);
      this.save(bid, userId, h);
      return true;
    }
    return this.memory.remove(bid, userId, id);
  }

  /** For the system prompt: what the data shows (the owner's own notes come from memory). */
  promptBlock(bid: string, userId: string, tz: string): string {
    const hidden = new Set(this.habits(bid, userId).hidden);
    const d = this.dataInsights(bid, tz).filter((x) => !hidden.has(x.id));
    return d.length ? `\n\nWHAT THE BUSINESS DATA SHOWS (from real orders, last 4 weeks)\n${d.map((x) => `- ${x.text}`).join("\n")}` : "";
  }

  /** Habit-based offers for right now. Suggestions turned down twice never come back. */
  habitSuggestions(bid: string, userId: string, tz: string): Suggestion[] {
    const h = this.habits(bid, userId);
    const now = this.clock();
    const today = local(now, tz).weekday;
    const out: Suggestion[] = [];
    for (const [item, list] of groupBy(h.reorders, (r) => r.item)) {
      if (list.length < 2) continue;
      const day = mostCommon(list.map((r) => r.weekday))!;
      if (day.count < 2 || day.value !== today) continue;
      if (list.some((r) => now - r.at < 20 * 3600_000)) continue; // already done today
      const id = `reorder:${item}:${DAYS[today]}`;
      if ((h.answers[id]?.no ?? 0) >= 2) continue;
      const qty = mostCommon(list.map((r) => `${r.qty} ${r.unit}`))!.value;
      const from = mostCommon(list.map((r) => r.supplier))!.value;
      out.push({ id, tone: "learned", text: `You usually reorder ${item} on ${DAYS[today]}s. Want me to do that now?`, prompt: `Email ${from} to reorder ${qty} of ${item}` });
    }
    return out;
  }

  /** True once a suggestion has been turned down twice. */
  muted(bid: string, userId: string, id: string): boolean {
    return (this.habits(bid, userId).answers[id]?.no ?? 0) >= 2;
  }
}

function groupBy<T>(xs: T[], k: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(k(x), [...(m.get(k(x)) ?? []), x]);
  return m;
}
function mostCommonList<T>(xs: T[]): { value: T; count: number }[] {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}
/** Which learned topic a note is about, so a newer note replaces the older one. */
function topicOf(text: string): string {
  if (/^Usually checks in/.test(text)) return "checkin";
  if (/^Emails .* most often\.$/.test(text)) return "supplier";
  const r = /^Usually reorders .*? of (.+?) from /.exec(text);
  if (r) return `reorder:${r[1]}`;
  if (/^Starts emails with/.test(text)) return "greeting";
  return `other:${text}`;
}
const topicTag = (t: string) => t.toLowerCase();
