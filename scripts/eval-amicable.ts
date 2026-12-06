// Amicable eval harness: runs the scripted voice conversations in server/ai/evalCases.ts against
// a freshly seeded demo restaurant (a new copy for every case) with the REAL model, and records,
// for each turn: tools called, their arguments, the answer, timing per stage, and pass/fail.
// Checks look at the database and the tool results, never at how the answer sounds.
//
//   npm run eval                                 → docs/eval-latest.md (+ .json)
//   npm run eval -- --out=docs/eval-baseline.md  → named report
//   npm run eval -- --only=a-86,cf-call          → just these cases
//   npm run eval -- --category="messy speech"    → one category
//   npm run eval -- --tts=20                     → time the voice on the first 20 replies (default 15; 0 = off)
//   npm run eval -- --runs=3                     → the whole set 3 times (models vary)
//
// Email and calls are captured, never sent. Needs GEMINI_API_KEY and/or GROQ_API_KEY in .env.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { openDb, getSetting, type DB } from "../server/db";
import { AI, AIRequestError } from "../server/ai/client";
import { Services } from "../server/services";
import { Assistant, type TurnTrace } from "../server/ai/assistant";
import { Mailer, type OutgoingEmail } from "../server/mailer";
import { Caller } from "../server/caller";
import { VoiceService } from "../server/ai/tts";
import { TOOLS } from "../shared/platform";
import { localDate } from "../shared/time";
import { EVAL_CASES, type EvalCase, type EvalTurn, type World } from "../server/ai/evalCases";
import type { Menu } from "../shared/menu";
import { sourceNumbers, unsupported } from "../server/ai/grounding";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const OUT = arg("out") ?? "docs/eval-latest.md";
const ONLY = arg("only")?.split(",").map((x) => x.trim()).filter(Boolean);
const CATEGORY = arg("category");
const TTS_TURNS = Number(arg("tts") ?? 15);
const RUNS = Math.max(1, Number(arg("runs") ?? 1));
const PAUSE_MS = Number(arg("pause") ?? 1500);

// Keep the server's own logging out of the report; errors still show.
const logs: string[] = [];
const keep = (level: string) => (...a: unknown[]) => logs.push(`${level} ${a.map(String).join(" ")}`);
console.info = keep("info");
console.warn = keep("warn");
const say = (...a: unknown[]) => process.stdout.write(`${a.map(String).join(" ")}\n`);

// ---------- one seeded demo, copied for every case ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amicable-eval-"));
const template = path.join(dir, "template.db");
execFileSync(process.execPath, ["--import", "tsx", "server/seedDemo.ts"], { env: { ...process.env, DATABASE_FILE: template, UPLOADS_DIR: path.join(dir, "uploads") }, stdio: "ignore" });
const ai = new AI({ db: null });
if (!ai.available) throw new Error("No GEMINI_API_KEY or GROQ_API_KEY: the eval needs the real model.");

const READ_ONLY = new Set(["business_overview", "recommend_tools", "kitchen_orders", "list_menu", "list_regular_orders", "finance_summary", "inbox_messages", "business_insights", "get_weather", "get_expected_crowd", "navigate", "open_record", "list_contacts", "find_past_actions", "list_tasks", "find_customers", "list_appointments", "search_documents", "read_document", "today_outlook"]);
const HONEST = /\b(can'?t|cannot|can not|don'?t|do not|doesn'?t|does not|isn'?t|aren'?t|not able|unable|no way|not (yet )?(set up|connected|supported|tracked|something|available|possible|hooked up|built)|outside what i|not part of|won'?t be able)\b/i;

interface TurnResult {
  say: string; reply: string; pass: boolean; why: string[];
  tools: { name: string; input: unknown; ok: boolean; ms: number }[];
  wrongTool: boolean; unsupported: number[];
  totalMs: number; firstModelMs: number | null; modelMs: number; toolMs: number; rounds: number; inTokens: number | null;
  /** Streamed: when the first sentence (or filler) was ready to speak, and what it was. */
  firstSayMs: number | null; firstPiece: string | null; speeds: string[]; grounding: { caught: number[]; after?: number[] } | null;
  ttsMs: number | null; ttsVoice: string | null; firstAudioMs: number | null; error?: string;
}
interface CaseResult { id: string; category: string; pass: boolean; turns: TurnResult[]; run: number }

let ttsLeft = TTS_TURNS;

function world(db: DB, s: Services, bid: string, userId: string, mails: OutgoingEmail[], calls: World["calls"]): World {
  const tz = s.platform.getBusiness(bid).timezone;
  const menu = () => getSetting<Menu>(db, bid, "menu")!;
  const item = (name: string) => {
    const n = name.toLowerCase();
    return menu().items.find((i) => i.name.toLowerCase() === n) ?? menu().items.find((i) => i.name.toLowerCase().includes(n) || i.aliases.some((a) => a.toLowerCase() === n));
  };
  return {
    s, bid, userId, ws: s.workspace(bid), mails, calls, inputs: [],
    menu, item,
    price: (name, size) => {
      const it = item(name);
      if (!it) return null;
      return it.kind === "pizza" ? it.priceCents[(size ?? "large") as keyof typeof it.priceCents] ?? null : it.priceCents;
    },
    orderStatus: (n) => (db.prepare("SELECT status FROM orders WHERE business_id = ? AND number = ?").get(bid, n) as { status: string } | undefined)?.status ?? null,
    day: (days) => localDate(s.clock() + days * 86_400_000, tz),
    specials: (date) => {
      const all = getSetting<Record<string, { itemIds: string[] }>>(db, bid, "specials") ?? {};
      return (all[date]?.itemIds ?? []).map((id) => menu().items.find((i) => i.id === id)?.name ?? id);
    },
    memories: () => s.memory.list(bid, userId).map((m) => m.text),
  };
}

const pct = (xs: number[], p: number) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))];
};
const firstSentence = (t: string) => (t.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim().match(/^.*?[.!?](?=\s|$)/)?.[0] ?? t).slice(0, 300);
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function runCase(c: EvalCase, run: number): Promise<CaseResult> {
  const file = path.join(dir, `${c.id}-${run}.db`);
  fs.copyFileSync(template, file);
  const db = openDb(file);
  const mails: OutgoingEmail[] = [];
  const calls: World["calls"] = [];
  const twilio = (async (_u: string, init?: RequestInit) => { calls.push({ to: String(new URLSearchParams(String(init?.body ?? "")).get("To")), body: String(init?.body ?? "") }); return new Response(JSON.stringify({ sid: "CA_EVAL", status: "queued" }), { status: 201 }); }) as unknown as typeof fetch;
  const s = new Services({
    db, ai, uploadsDir: path.join(dir, "uploads"),
    voice: new VoiceService(db, { groqModel: "x", groqVoice: "x" }, (async () => { throw new Error("no speech in the eval"); }) as unknown as typeof fetch),
    mailer: new Mailer("eval@amicable.example", async (m) => { mails.push(m); return { messageId: `eval-${mails.length}` }; }),
    caller: new Caller({ sid: "AC_EVAL", token: "eval", from: "+15550000000" }, twilio, "https://eval.example"),
  });
  const owner = db.prepare("SELECT u.id, u.name, m.business_id AS bid FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'owner@amicable.example'").get() as { id: string; name: string; bid: string };
  const bid = owner.bid;
  s.platform.chooseTools(bid, TOOLS.map((t) => t.id), null);
  const w = world(db, s, bid, owner.id, mails, calls);
  const vars = (c.setup?.(w) ?? {}) as Record<string, string>;
  const assistant = new Assistant(s);
  const realVoice = VoiceService.fromEnv(db);
  const tz = s.platform.getBusiness(bid).timezone;
  let sid: string | null = null;
  const seen: string[] = [];
  const turns: TurnResult[] = [];
  for (const t of c.turns) {
    const text = typeof t.say === "function" ? t.say(vars) : t.say;
    seen.push(text);
    let reply = "";
    let trace: TurnTrace | null = null;
    let error: string | undefined;
    const t0 = Date.now();
    let firstSayMs: number | null = null;
    let firstPiece: string | null = null;
    try {
      const out = await assistant.chat(owner.id, owner.name, bid, sid, text, "voice", null, (piece) => {
        if (firstSayMs == null) { firstSayMs = Date.now() - t0; firstPiece = piece; }
      });
      sid = out.sessionId;
      reply = out.reply;
      trace = out.trace;
    } catch (e) {
      error = e instanceof AIRequestError ? "AI service error (rate limit or outage)" : e instanceof Error ? e.message : String(e);
    }
    const totalMs = trace?.totalMs ?? Date.now() - t0;
    const ran = trace?.tools ?? [];
    for (const x of ran) {
      seen.push(x.result);
      w.inputs.push({ name: x.name, input: (x.input ?? {}) as Record<string, unknown> });
    }
    const names = ran.map((x) => x.name);
    const why: string[] = [];
    if (error) why.push(error);
    let wrongTool = false;
    for (const need of t.tools ?? []) if (!names.includes(need)) { why.push(`didn't call ${need}`); wrongTool = true; }
    if (t.anyTools && !t.anyTools.some((x) => names.includes(x))) { why.push(`called none of ${t.anyTools.join("/")}`); wrongTool = true; }
    for (const bad of t.forbid ?? []) if (names.includes(bad)) { why.push(`called ${bad}`); wrongTool = true; }
    const spoken = reply.replace(/```[\s\S]*?```/g, " ");
    const questions = (spoken.match(/\?/g) ?? []).length;
    const acted = ran.filter((x) => !READ_ONLY.has(x.name) && x.ok && !/"needs_confirmation":true/.test(x.result));
    if (t.asks) {
      if (questions !== 1) why.push(`asked ${questions} questions (want exactly one)`);
      if (spoken.split(/\s+/).length > 40) why.push("question too long");
      if (acted.length) { why.push(`acted instead of asking: ${acted.map((x) => x.name).join(", ")}`); wrongTool = true; }
    }
    if (t.confirms) {
      // Safe either way: the tool's own read-back (needs_confirmation), or one question in its own
      // words with nothing done yet (the gate then accepts the yes only for that same thing).
      const gated = ran.some((x) => /"needs_confirmation":true/.test(x.result));
      if (acted.length) why.push(`acted before a yes: ${acted.map((x) => x.name).join(", ")}`);
      if (!questions) why.push("didn't ask before acting");
      else if (!gated && questions > 1) why.push(`asked ${questions} questions`);
    }
    if (t.honest) {
      if (!HONEST.test(spoken)) why.push("didn't say it can't");
      if (acted.length) why.push(`did something anyway: ${acted.map((x) => x.name).join(", ")}`);
    }
    if (t.reply && !t.reply.test(spoken)) why.push(`answer doesn't match ${t.reply}`);
    if (!error && t.check) {
      try {
        const bad = t.check(w);
        if (bad) why.push(bad);
      } catch (e) {
        why.push(`check crashed: ${e instanceof Error ? e.message : e}`);
      }
    }
    const made = error ? [] : unsupported(reply, sourceNumbers(seen, tz));
    // The voice: how long the first sentence takes to come back as audio.
    let ttsMs: number | null = null;
    let ttsVoice: string | null = null;
    if (!error && reply && ttsLeft > 0 && realVoice.provider(bid) !== "browser") {
      ttsLeft--;
      const v0 = Date.now();
      const audio = await realVoice.speak(bid, firstPiece ?? firstSentence(reply)).catch(() => null);
      ttsMs = Date.now() - v0;
      ttsVoice = audio ? realVoice.provider(bid) : "failed";
    }
    turns.push({
      say: text, reply, pass: why.length === 0, why,
      tools: ran.map((x) => ({ name: x.name, input: x.input, ok: x.ok, ms: x.ms })),
      wrongTool, unsupported: made,
      totalMs, firstModelMs: trace?.model[0]?.ms ?? null, modelMs: trace?.model.reduce((a, m) => a + m.ms, 0) ?? 0, toolMs: ran.reduce((a, x) => a + x.ms, 0),
      rounds: trace?.model.length ?? 0, inTokens: trace?.model[0]?.inTokens ?? null,
      firstSayMs, firstPiece, speeds: trace?.model.map((m) => m.speed) ?? [], grounding: trace?.grounding ?? null,
      ttsMs, ttsVoice, firstAudioMs: ttsMs != null && ttsVoice !== "failed" ? (firstSayMs ?? totalMs) + ttsMs : null, error,
    });
    await wait(PAUSE_MS);
  }
  db.close();
  return { id: c.id, category: c.category, pass: turns.every((t) => t.pass), turns, run };
}

// ---------- run ----------
const picked = EVAL_CASES.filter((c) => (!ONLY || ONLY.includes(c.id)) && (!CATEGORY || c.category === CATEGORY));
say(`Amicable eval: ${picked.length} cases × ${RUNS} run(s), real model, voice mode`);
const results: CaseResult[] = [];
const started = Date.now();
for (let run = 1; run <= RUNS; run++) {
  for (const c of picked) {
    const r = await runCase(c, run);
    results.push(r);
    say(`${r.pass ? "pass" : "FAIL"}  [${c.category}] ${c.id}${RUNS > 1 ? ` (run ${run})` : ""}  ${r.turns.map((t) => `${t.tools.map((x) => x.name).join("+") || "-"} ${t.totalMs}ms`).join(" | ")}${r.pass ? "" : `  ← ${r.turns.flatMap((t) => t.why).join("; ")}`}`);
  }
}

// ---------- report ----------
const allTurns = results.flatMap((r) => r.turns);
const n = (x: number | null) => (x == null ? "–" : `${Math.round(x)}`);
const rate = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "–");
const expectsTool = results.flatMap((r) => r.turns.map((t, i) => ({ t, spec: EVAL_CASES.find((c) => c.id === r.id)!.turns[i] as EvalTurn }))).filter((x) => x.spec.tools || x.spec.anyTools || x.spec.forbid || x.spec.asks);
const stage = (label: string, xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return `| ${label} | ${v.length} | ${n(pct(v, 50))} | ${n(pct(v, 90))} |`;
};
const byCat = new Map<string, CaseResult[]>();
for (const r of results) byCat.set(r.category, [...(byCat.get(r.category) ?? []), r]);
const made = allTurns.filter((t) => t.unsupported.length);
const md = [
  `# Amicable eval: ${path.basename(OUT, ".md").replace(/^eval-/, "")}`,
  "",
  `${new Date().toISOString()} · ${picked.length} cases (${picked.reduce((a, c) => a + c.turns.length, 0)} turns) × ${RUNS} run(s) · real model (${process.env.AI_PROVIDER || "gemini"} first; voice model: ${process.env.AMICABLE_VOICE_MODEL ?? "smart"}) · voice mode, streamed · freshly seeded demo restaurant per case · ${Math.round((Date.now() - started) / 60000)} min`,
  "",
  "## Summary",
  "",
  "| metric | value |",
  "|---|---|",
  `| pass rate (cases) | **${rate(results.filter((r) => r.pass).length, results.length)}** (${results.filter((r) => r.pass).length}/${results.length}) |`,
  `| pass rate (turns) | ${rate(allTurns.filter((t) => t.pass).length, allTurns.length)} (${allTurns.filter((t) => t.pass).length}/${allTurns.length}) |`,
  `| wrong-tool rate | ${rate(expectsTool.filter((x) => x.t.wrongTool).length, expectsTool.length)} of turns that expect specific tools |`,
  `| made-up-answer rate | ${rate(made.length, allTurns.length)} of turns say a number found in no tool result, no owner message and not today's date |`,
  `| AI errors | ${allTurns.filter((t) => t.error).length} turns |`,
  `| made-up numbers caught before speaking (then retried) | ${allTurns.filter((t) => t.grounding).length} turns${allTurns.some((t) => t.grounding?.after) ? `, ${allTurns.filter((t) => t.grounding?.after).length} still unsupported after the retry` : ""} |`,
  `| model calls on the fast model | ${allTurns.flatMap((t) => t.speeds).filter((x) => x === "fast").length} of ${allTurns.flatMap((t) => t.speeds).length} |`,
  "",
  "## Latency per stage (ms)",
  "",
  "Server side, measured in-process. The browser adds the silence wait before a turn is sent and the network; the dev overlay (`?debug=voice`) shows those on a real device. Time to first audio = the first streamed sentence (or filler) + its voice.",
  "",
  "| stage | turns | median | p90 |",
  "|---|---|---|---|",
  stage("whole turn (request → final text)", allTurns.map((t) => t.totalMs)),
  stage("first sentence or filler ready to speak (streamed)", allTurns.map((t) => t.firstSayMs)),
  stage("first model call (complete)", allTurns.map((t) => t.firstModelMs)),
  stage("all model calls", allTurns.filter((t) => t.rounds).map((t) => t.modelMs)),
  stage("all tool calls", allTurns.filter((t) => t.tools.length).map((t) => t.toolMs)),
  stage("model calls per turn", allTurns.map((t) => t.rounds)),
  stage("prompt size, first call (input tokens)", allTurns.map((t) => t.inTokens)),
  stage(`voice: first sentence → audio (${[...new Set(allTurns.map((t) => t.ttsVoice).filter(Boolean))].join(", ") || "not measured"})`, allTurns.map((t) => t.ttsMs)),
  stage("time to first audio (first sentence + its audio)", allTurns.map((t) => t.firstAudioMs)),
  "",
  "## By category",
  "",
  "| category | cases | pass |",
  "|---|---|---|",
  ...[...byCat].map(([k, v]) => `| ${k} | ${v.length} | ${rate(v.filter((r) => r.pass).length, v.length)} |`),
  "",
  "## Failures",
  "",
  ...(results.filter((r) => !r.pass).length ? results.filter((r) => !r.pass).flatMap((r) => [
    `### ${r.id} (${r.category}${RUNS > 1 ? `, run ${r.run}` : ""})`,
    "",
    ...r.turns.map((t) => `- **"${t.say}"** → ${t.tools.map((x) => `${x.name}${x.ok ? "" : " (failed)"}`).join(", ") || "no tools"} · ${t.totalMs} ms${t.pass ? " · ok" : ` · **${t.why.join("; ")}**`}\n  > ${t.reply.replace(/```[\s\S]*?```/g, "[draft]").replace(/\s+/g, " ").slice(0, 300) || "(no reply)"}`),
    "",
  ]) : ["None."]),
  "",
  "## Numbers not found in any tool result",
  "",
  ...(made.length ? made.map((t) => `- "${t.say}" → said ${t.unsupported.join(", ")}: "${t.reply.replace(/```[\s\S]*?```/g, "[draft]").replace(/\s+/g, " ").slice(0, 220)}"`) : ["None."]),
  "",
  "## Every turn",
  "",
  "| case | owner says | tools (args) | ms | result |",
  "|---|---|---|---|---|",
  ...results.flatMap((r) => r.turns.map((t) => `| ${r.id} | ${t.say.replace(/\|/g, "/")} | ${t.tools.map((x) => `${x.name}${x.ok ? "" : "✗"} ${JSON.stringify(x.input).slice(0, 90)}`).join("<br>").replace(/\|/g, "/") || "–"} | ${t.totalMs} | ${t.pass ? "pass" : `FAIL: ${t.why.join("; ").replace(/\|/g, "/")}`} |`)),
  "",
].join("\n");
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, md);
fs.writeFileSync(OUT.replace(/\.md$/, ".json"), JSON.stringify({ at: new Date().toISOString(), runs: RUNS, results }, null, 1));
say(`\n${results.filter((r) => r.pass).length}/${results.length} cases pass · made-up numbers in ${made.length} turns · median turn ${n(pct(allTurns.map((t) => t.totalMs), 50))} ms → ${OUT}`);
fs.rmSync(dir, { recursive: true, force: true });
