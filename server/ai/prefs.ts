// How the owner wants Amicable to treat them (Settings → Amicable). Stored per business
// in the existing settings table ("amicable_prefs"), so there's no schema change.
import type { DB } from "../db";
import { getSetting, setSetting } from "../db";

export interface AmicablePrefs {
  /** What to call the owner ("Sam", "Chef", "boss"). Empty = their first name. */
  callMe: string;
  tone: "friendly" | "professional" | "playful";
  chattiness: "brief" | "normal" | "detailed";
  /** Free text, e.g. "keep food cost under 30%". */
  priorities: string;
  /** How emails end, e.g. "Thanks, Sam — Millburn Slice House". */
  signOff: string;
}

export const DEFAULT_PREFS: AmicablePrefs = { callMe: "", tone: "friendly", chattiness: "normal", priorities: "", signOff: "" };
const KEY = "amicable_prefs";

export function getPrefs(db: DB, bid: string): AmicablePrefs {
  return { ...DEFAULT_PREFS, ...(getSetting<Partial<AmicablePrefs>>(db, bid, KEY) ?? {}) };
}

/** Whether this database has ever stored prefs for the business (false = still the defaults). */
export function hasPrefs(db: DB, bid: string): boolean {
  return getSetting(db, bid, KEY) != null;
}

export function setPrefs(db: DB, bid: string, patch: Partial<AmicablePrefs>): AmicablePrefs {
  const clean = (x: unknown, max: number) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const cur = getPrefs(db, bid);
  const next: AmicablePrefs = {
    callMe: patch.callMe !== undefined ? clean(patch.callMe, 40) : cur.callMe,
    tone: patch.tone && ["friendly", "professional", "playful"].includes(patch.tone) ? patch.tone : cur.tone,
    chattiness: patch.chattiness && ["brief", "normal", "detailed"].includes(patch.chattiness) ? patch.chattiness : cur.chattiness,
    priorities: patch.priorities !== undefined ? clean(patch.priorities, 500) : cur.priorities,
    signOff: patch.signOff !== undefined ? String(patch.signOff ?? "").trim().slice(0, 200) : cur.signOff,
  };
  setSetting(db, bid, KEY, next);
  return next;
}

/** Lines for the system prompt. */
export function prefsPrompt(p: AmicablePrefs): string {
  const tone = {
    friendly: "Friendly and warm, like a trusted coworker.",
    professional: "Professional and composed: polite, clear, no jokes or slang.",
    playful: "Playful: upbeat, a bit cheeky, quick jokes when the moment is light.",
  }[p.tone];
  const chat = {
    brief: "Keep replies very short: the answer, nothing extra.",
    normal: "Keep replies short and to the point.",
    detailed: "Give a bit more detail and context when it helps.",
  }[p.chattiness];
  return [
    `- Tone the owner picked: ${tone}`,
    `- Length the owner picked: ${chat}`,
    p.priorities ? `- The owner's business priorities (weigh advice and tips toward these): "${p.priorities.replace(/"/g, "'")}"` : "",
    p.signOff ? `- Emails end with this sign-off, exactly: "${p.signOff.replace(/"/g, "'")}"` : "",
  ].filter(Boolean).join("\n");
}
