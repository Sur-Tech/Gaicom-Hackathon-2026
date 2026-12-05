// Smart suggestion chips for the Amicable page and voice panel: 3–4 short things worth doing
// right now, built from live data (late orders, weather, sold-out items, tasks due) plus
// habits Amicable has learned. Each chip carries the prompt Amicable runs when it's tapped.
import type { Services } from "./services";
import type { BusinessProfile } from "../shared/platformTypes";
import type { Suggestion } from "./ai/learning";

const WAITING_MIN = 15;

export async function liveSuggestions(s: Services, b: BusinessProfile, userId: string): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  const now = s.clock();
  const on = (t: string) => s.platform.isEnabled(b.id, t);

  // Learned habits first: they're the most personal.
  for (const h of s.learning.habitSuggestions(b.id, userId, b.timezone)) out.push({ ...h, text: shortHabit(h.text) });

  if (on("kitchen_display")) {
    const board = s.orders(b.id).getBoard();
    const waiting = board.active.filter((o) => now - o.createdAt >= WAITING_MIN * 60_000);
    if (waiting.length) {
      out.push({
        id: "live:waiting", tone: "urgent",
        text: `${waiting.length} order${waiting.length === 1 ? "" : "s"} waiting ${WAITING_MIN}+ min`,
        prompt: `Which orders have been waiting more than ${WAITING_MIN} minutes, and what should I do about them?`,
      });
    }
    const menu = s.orders(b.id).getMenuOrNull();
    const off = menu ? menu.items.filter((i) => i.available === false).map((i) => i.name) : [];
    if (off.length) {
      out.push({
        id: "live:soldout", tone: "info",
        text: off.length === 1 ? `Out of ${off[0].toLowerCase()}` : `${off.length} items turned off`,
        prompt: "Which menu items are turned off right now? Should any come back on?",
      });
    }
  }

  // Weather, but never let a slow weather service hold up the chips.
  const w = await Promise.race([s.weather.weather(b.id).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 2500))]);
  if (w) {
    const wet = w.next12.find((h) => h.precipChance >= 50);
    const snow = w.kind === "snow";
    if (wet || snow) {
      const food = on("kitchen_display") || on("online_ordering");
      out.push({
        id: "live:weather", tone: "info",
        text: `${snow ? "Snow" : "Rain"} ${wet ? `around ${wet.hour}` : "today"}${food ? ": expect a delivery rush" : ""}`,
        prompt: food ? "How busy will tonight be with the weather, and how should I staff it?" : "What's the weather doing today?",
      });
    }
  }

  const ws = s.workspace(b.id);
  const endOfDay = now + 12 * 3600_000;
  const due = ws.listTasks({ limit: 50 }).filter((t) => t.dueAt && t.dueAt <= endOfDay);
  if (due.length) {
    const overdue = due.filter((t) => t.dueAt! < now).length;
    out.push({
      id: "live:tasks", tone: overdue ? "urgent" : "info",
      text: overdue ? `${overdue} overdue follow-up${overdue === 1 ? "" : "s"}` : `${due.length} task${due.length === 1 ? "" : "s"} due today`,
      prompt: "What's on my task list for today? Start with what's overdue.",
    });
  }

  if (out.length < 3) out.push({ id: "live:today", tone: "info", text: "How's today going?", prompt: "Give me a quick rundown of today so far." });
  return out.slice(0, 4);
}

/** "You usually reorder mozzarella on Saturdays. Want me to do that now?" → "Reorder mozzarella (your Saturday habit)" */
function shortHabit(text: string): string {
  const m = /reorder (.+?) on (\w+?)s\./i.exec(text);
  return m ? `Reorder ${m[1]} (your ${m[2]} habit)` : text;
}
