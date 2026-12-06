// Streaming speech: the model's reply arrives a few words at a time; the voice can start on the
// first complete sentence while the rest is still being written. Drafts in ``` blocks (an email,
// a call script) are shown on screen, never read aloud, so they're held back from the speech.

/** Collects streamed text and hands over each complete, speakable sentence. */
export class SentenceStream {
  private buf = "";
  /** Everything handed over so far (for "was this reply already spoken?"). */
  spoken = "";
  /** A sentence failed the gate: it and everything after it are held back. */
  blocked: string | null = null;

  /** gate: a last check before a sentence is spoken (e.g. "are its numbers real?"). */
  constructor(private emit: (sentence: string) => void, private gate?: (sentence: string) => boolean) {}

  push(delta: string): void {
    this.buf += delta;
    for (;;) {
      // Inside an unfinished ``` block: wait for it to close.
      const fences = this.buf.match(/```/g)?.length ?? 0;
      const open = fences % 2 === 1 ? this.buf.lastIndexOf("```") : -1;
      const scan = open >= 0 ? this.buf.slice(0, open) : this.buf;
      const cut = sentenceEnd(scan);
      if (cut < 0) return;
      this.say(this.buf.slice(0, cut));
      this.buf = this.buf.slice(cut);
    }
  }

  /** The reply is complete: hand over whatever is left. */
  flush(): void {
    const rest = this.buf;
    this.buf = "";
    this.say(rest);
  }

  private say(text: string): void {
    const clean = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/\s+/g, " ").trim();
    if (!/[a-z0-9]/i.test(clean) || this.blocked !== null) return;
    if (this.gate && !this.gate(clean)) { this.blocked = clean; return; }
    this.spoken += (this.spoken ? " " : "") + clean;
    this.emit(clean);
  }
}

/**
 * Where the first complete sentence in `text` ends (index just past it), or -1. A sentence ends at
 * . ! ? or … followed by whitespace, once it has at least three words, so "Mr." or "St." halfway
 * through don't cut it short. A blank line also ends one.
 */
export function sentenceEnd(text: string): number {
  // Complete ``` blocks (drafts) are part of the sentence around them: never end inside one.
  const blocks: [number, number][] = [];
  for (const b of text.matchAll(/```[\s\S]*?```/g)) blocks.push([b.index, b.index + b[0].length]);
  const inBlock = (i: number) => blocks.some(([a, z]) => i >= a && i < z);
  let para = -1;
  for (let i = text.indexOf("\n\n"); i >= 0; i = text.indexOf("\n\n", i + 1)) if (!inBlock(i)) { para = i; break; }
  const re = /[.!?…]+["')\]]*(?=\s)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (inBlock(m.index)) continue;
    const end = m.index + m[0].length;
    const before = text.slice(0, end);
    if (/\b(?:mr|mrs|ms|dr|st|vs|etc|approx|no|e\.g|i\.e)\.$/i.test(before)) continue;
    if (before.trim().split(/\s+/).length < 3 && end < text.length - 1 && !/[!?]$/.test(before)) continue;
    return para >= 0 && para < end ? para + 2 : end;
  }
  return para >= 0 ? para + 2 : -1;
}

/** Split finished text into sentences the same way (for replies that weren't streamed). */
export function speakSentences(text: string): string[] {
  const out: string[] = [];
  const s = new SentenceStream((x) => out.push(x));
  s.push(text);
  s.flush();
  return out;
}

const FILLERS: Record<string, string[]> = {
  kitchen_orders: ["Checking the kitchen.", "One sec, looking at the kitchen."],
  list_menu: ["Let me look at the menu.", "Checking the menu."],
  finance_summary: ["Pulling up the numbers.", "Let me check the numbers."],
  business_insights: ["Let me look at the trends.", "Digging into the numbers."],
  business_overview: ["Let me take a look.", "Checking on things."],
  get_weather: ["Checking the forecast."],
  get_expected_crowd: ["Looking at how busy it'll be."],
  inbox_messages: ["Checking your messages."],
  list_appointments: ["Checking the calendar."],
  list_tasks: ["Looking at your list."],
  search_documents: ["Looking through your documents."],
  read_document: ["Reading it now."],
  find_customers: ["Looking them up."],
  list_contacts: ["Checking your contacts."],
  find_past_actions: ["Let me find that."],
};
const GENERIC = ["On it.", "One sec.", "Okay, give me a second.", "Sure, one moment."];

/** A short natural line to say while a slower answer is on its way (never the same one twice in a row). */
export function fillerFor(tools: string[], last: string | null): string {
  const pool = tools.flatMap((t) => FILLERS[t] ?? []);
  const options = (pool.length ? pool : GENERIC).filter((x) => x !== last);
  const list = options.length ? options : GENERIC;
  return list[Math.floor(Math.random() * list.length)];
}
