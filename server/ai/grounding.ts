// Grounding: every number Amicable says should come from somewhere (a tool result, the owner's own
// words, or today's date). The eval uses this to count made-up answers.
const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** Numbers in a reply, as digits or words ("forty-two bucks", "nineteen ninety-nine" → 19, 99). */
export function spokenNumbers(text: string): number[] {
  const out: number[] = [];
  const clean = text.replace(/```[\s\S]*?```/g, " ");
  for (const m of clean.matchAll(/\d[\d,]*(?:\.\d+)?/g)) out.push(Number(m[0].replace(/,/g, "")));
  const words = clean.toLowerCase().replace(/-/g, " ").match(/[a-z]+/g) ?? [];
  let cur: number | null = null;
  let group = 0;
  const flush = () => { if (cur != null) out.push(group + cur); cur = null; group = 0; };
  for (const w of words) {
    if (w in UNITS) {
      if (cur != null && (cur % 10 !== 0 || cur === 0 || cur < 20)) flush();
      cur = (cur ?? 0) + UNITS[w];
    } else if (w in TENS) {
      if (cur != null) flush();
      cur = TENS[w];
    } else if (w === "hundred" && cur != null) cur *= 100;
    else if (w === "thousand" && cur != null) { group += cur * 1000; cur = 0; }
    else if (w === "and" && cur != null) continue;
    else flush();
  }
  flush();
  return out;
}
export function sourceNumbers(texts: string[], tz: string): number[] {
  const nums: number[] = [];
  const add = (n: number) => { if (Number.isFinite(n)) nums.push(n); };
  let calendarOnly = false;
  const walk = (v: unknown) => {
    if (typeof v === "number") {
      add(v);
      if (Number.isInteger(v) && Math.abs(v) >= 100) { add(v / 100); add(Math.floor(v / 100)); add(v % 100); }
      if (v > 1_500_000_000_000) {
        // A timestamp: its local date and clock parts.
        const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, day: "numeric", month: "numeric", hour: "numeric", minute: "numeric", hour12: true }).formatToParts(v);
        for (const x of p) if (/^\d+$/.test(x.value)) add(Number(x.value));
        if (!calendarOnly) add(Math.round((v - Date.now()) / 60_000));
      }
    } else if (typeof v === "string") {
      for (const m of v.matchAll(/\d[\d,]*(?:\.\d+)?/g)) { const n = Number(m[0].replace(/,/g, "")); add(n); if (m[0].includes(".")) { add(Math.floor(n)); add(Number(m[0].split(".")[1])); } }
      // Phone numbers are stored as +15550147781 but said as 555-014-7781: add the parts.
      for (const m of v.matchAll(/\+?\d[\d\s().-]{8,}\d/g)) {
        const d = m[0].replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
        if (d.length === 10) for (const part of [d.slice(0, 3), d.slice(3, 6), d.slice(6), d.slice(3)]) add(Number(part));
      }
    } else if (Array.isArray(v)) {
      add(v.length);
      const byStatus = new Map<string, number>();
      for (const x of v) if (x && typeof x === "object" && typeof (x as { status?: unknown }).status === "string") byStatus.set((x as { status: string }).status, (byStatus.get((x as { status: string }).status) ?? 0) + 1);
      for (const c of byStatus.values()) add(c);
      v.forEach(walk);
    } else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  for (const t of texts) { try { walk(JSON.parse(t)); } catch { walk(t); } }
  // Today and tomorrow (dates, weekdays) are always fair game.
  // (Only their calendar parts: "in 10080 minutes" would excuse any number near it.)
  calendarOnly = true;
  for (const d of [0, 1, 2, 7]) walk(Date.now() + d * 86_400_000);
  return nums;
}
/** Numbers in the reply (above 2, not a year) that no source backs up, allowing for rounding. */
export function unsupported(reply: string, sources: number[]): number[] {
  return spokenNumbers(reply).filter((n) => n > 2 && !(n >= 2020 && n <= 2035) && !sources.some((s) => Math.abs(n - s) <= Math.max(0.5, Math.abs(s) * 0.05) || (n % 5 === 0 && Math.abs(n - s) <= Math.max(2.5, Math.abs(s) * 0.1))));
}

