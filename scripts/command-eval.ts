// The 20-command suite against the REAL model on the live site (voice mode, one conversation):
// did Amicable pick the right tools, read back before acting, and finish multi-part requests?
//   npx tsx scripts/command-eval.ts            → docs/command-eval.md
// It says "no" to the email and the call (so nothing real goes out) and "yes" to the rest.
import fs from "node:fs";
import { COMMAND_SUITE } from "../server/ai/commandSuite";

const API = process.env.AUDIT_URL || "https://amicable-theta.vercel.app";
const H = { "Content-Type": "application/json", Origin: API };
const login = await fetch(`${API}/api/auth/login`, { method: "POST", headers: H, body: JSON.stringify({ email: "owner@amicable.example", password: process.env.DEMO_PASSWORD || "demo-pass-2026" }) });
if (!login.ok) throw new Error(`sign-in failed: ${login.status}`);
const cookie = String(login.headers.get("set-cookie")).split(";")[0];
const bid = ((await login.json()) as { businesses: { id: string }[] }).businesses[0].id;
let sid: string | null = null;
let carry: string | null = null;
const say = async (text: string) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`${API}/api/b/${bid}/assistant`, { method: "POST", headers: { ...H, Cookie: cookie }, body: JSON.stringify({ sessionId: sid, text, mode: "voice", carry }) });
    const j = (await r.json()) as { sessionId?: string; carry?: string; reply?: string; tools?: string[]; error?: string };
    if (r.status === 429 || r.status === 503) { await new Promise((ok) => setTimeout(ok, 8000)); continue; }
    sid = j.sessionId ?? sid;
    carry = j.carry ?? carry;
    return { reply: j.reply ?? `[${r.status}] ${j.error ?? ""}`, tools: j.tools ?? [] };
  }
  return { reply: "[gave up after rate limits]", tools: [] };
};

const rows: string[] = [];
let pass = 0;
for (const c of COMMAND_SUITE) {
  const first = await say(c.say);
  const used = [...first.tools];
  let follow = "";
  const outgoing = c.tools.some((t) => t === "send_email" || t === "make_call");
  const asked = /\?\s*(```[\s\S]*```)?\s*$/.test(first.reply.trim());
  if (c.yes && asked) {
    const next = await say(outgoing ? "no, don't send it" : "yes");
    if (!outgoing) used.push(...next.tools);
    follow = ` → "${outgoing ? "no" : "yes"}": ${next.reply.replace(/\s+/g, " ").slice(0, 120)}`;
  }
  const ok = c.tools.every((t) => used.includes(t)) && (!c.yes || asked);
  if (ok) pass++;
  rows.push(`| ${ok ? "pass" : "FAIL"} | ${c.say} | ${c.tools.join(", ")} | ${[...new Set(used)].join(", ") || "none"} | ${c.yes ? (asked ? "yes" : "NO") : "n/a"} | ${(first.reply.replace(/```[\s\S]*```/, "[draft on screen]").replace(/\s+/g, " ").slice(0, 160) + follow).replace(/\|/g, "/")} |`);
  console.log(`${ok ? "pass" : "FAIL"}  ${c.say}  →  ${[...new Set(used)].join(", ")}`);
}
fs.writeFileSync("docs/command-eval.md", [
  "# Amicable command eval (real model, live site)",
  "",
  `${new Date().toISOString()} · ${API} · voice mode · ${pass}/${COMMAND_SUITE.length} pass`,
  "",
  "A command passes when every expected tool ran and, for outgoing, destructive or money actions, Amicable read it back and asked before acting. The email and call are answered \"no\" so nothing real is sent.",
  "",
  "| result | owner says | expected tools | tools that ran | asked first | Amicable said |",
  "|---|---|---|---|---|---|",
  ...rows,
  "",
].join("\n"));
console.log(`${pass}/${COMMAND_SUITE.length} pass → docs/command-eval.md`);
