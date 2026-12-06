// The command suite against the REAL model on the live site (voice mode, one conversation): one
// plain-English command for every Amicable tool. Did it pick the right tools, read back before
// acting, and finish multi-part requests?
//   npx tsx scripts/command-eval.ts            → docs/command-eval.md (all commands, every tool)
//   npx tsx scripts/command-eval.ts --core     → just the original 20
// It says "no" to the email, the call and the customer reply (so nothing real goes out) and
// "yes" to every other read-back.
import fs from "node:fs";
import { COMMAND_SUITE, FULL_SUITE } from "../server/ai/commandSuite";

const SUITE = process.argv.includes("--core") ? COMMAND_SUITE : FULL_SUITE;
const OUTGOING = new Set(["send_email", "make_call", "reply_to_customer"]);
const API = process.env.AUDIT_URL || "https://amicable-theta.vercel.app";
const H = { "Content-Type": "application/json", Origin: API };
const login = await fetch(`${API}/api/auth/login`, { method: "POST", headers: H, body: JSON.stringify({ email: "owner@amicable.example", password: process.env.DEMO_PASSWORD || "demo-pass-2026" }) });
if (!login.ok) throw new Error(`sign-in failed: ${login.status}`);
const cookie = String(login.headers.get("set-cookie")).split(";")[0];
const bid = ((await login.json()) as { businesses: { id: string }[] }).businesses[0].id;
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let sid: string | null = null;
let carry: string | null = null;
const say = async (text: string) => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(`${API}/api/b/${bid}/assistant`, { method: "POST", headers: { ...H, Cookie: cookie }, body: JSON.stringify({ sessionId: sid, text, mode: "voice", carry }) });
    const j = (await r.json().catch(() => ({}))) as { sessionId?: string; carry?: string; reply?: string; tools?: string[]; error?: string };
    if (r.status === 429 || r.status >= 500) { await wait(10_000 * (attempt + 1)); continue; }
    sid = j.sessionId ?? sid;
    carry = j.carry ?? carry;
    return { reply: j.reply ?? `[${r.status}] ${j.error ?? ""}`, tools: j.tools ?? [] };
  }
  return { reply: "[gave up after rate limits]", tools: [] };
};
const upload = async (f: { filename: string; text: string }) => {
  const form = new FormData();
  form.append("file", new Blob([f.text], { type: "text/plain" }), f.filename);
  const r = await fetch(`${API}/api/b/${bid}/documents/upload`, { method: "POST", headers: { Origin: API, Cookie: cookie }, body: form });
  if (!r.ok) throw new Error(`upload failed: ${r.status} ${await r.text()}`);
  return (await r.json()) as { id: string; title: string };
};

const rows: string[] = [];
let pass = 0;
for (const c of SUITE) {
  let text = c.say;
  if (c.upload) {
    const doc = await upload(c.upload);
    text = text.replace("{title}", doc.title).replace("{id}", doc.id);
  }
  const first = await say(text);
  const used = [...first.tools];
  let follow = "";
  const outgoing = c.tools.some((t) => OUTGOING.has(t));
  const asked = /\?\s*(```[\s\S]*```)?\s*$/.test(first.reply.trim());
  if (asked && (c.yes || !outgoing)) {
    const next = await say(outgoing ? "no, don't send it" : "yes");
    if (!outgoing) used.push(...next.tools);
    follow = ` → "${outgoing ? "no" : "yes"}": ${next.reply.replace(/\s+/g, " ").slice(0, 120)}`;
  }
  const ok = c.tools.every((t) => used.includes(t)) && (!c.yes || asked);
  if (ok) pass++;
  rows.push(`| ${ok ? "pass" : "FAIL"} | ${c.say.replace("{title}", "…").replace(" (document id {id})", "")} | ${c.tools.join(", ")} | ${[...new Set(used)].join(", ") || "none"} | ${c.yes ? (asked ? "yes" : "NO") : "n/a"} | ${(first.reply.replace(/```[\s\S]*```/, "[draft on screen]").replace(/\s+/g, " ").slice(0, 160) + follow).replace(/\|/g, "/")} |`);
  console.log(`${ok ? "pass" : "FAIL"}  ${c.say.slice(0, 70)}  →  ${[...new Set(used)].join(", ") || "none"}${ok ? "" : `  |  ${first.reply.replace(/\s+/g, " ").slice(0, 140)}`}`);
  await wait(2500); // free AI tiers: stay under the per-minute limit
}
const covered = new Set(SUITE.flatMap((c) => c.tools));
fs.writeFileSync("docs/command-eval.md", [
  "# Amicable command eval (real model, live site)",
  "",
  `${new Date().toISOString()} · ${API} · voice mode · ${pass}/${SUITE.length} pass · ${covered.size} tools driven by plain-English commands`,
  "",
  "A command passes when every expected tool ran and, for outgoing, destructive or money actions, Amicable read it back and asked before acting. The email, the call and the customer reply are answered \"no\" so nothing real is sent; every other read-back is answered \"yes\".",
  "",
  "| result | owner says | expected tools | tools that ran | asked first | Amicable said |",
  "|---|---|---|---|---|---|",
  ...rows,
  "",
].join("\n"));
console.log(`${pass}/${SUITE.length} pass → docs/command-eval.md`);
