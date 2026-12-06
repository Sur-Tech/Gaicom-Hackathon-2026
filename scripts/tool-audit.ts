// Runs the Amicable tool audit on a freshly seeded demo database here, and the same audit on
// the live site, then writes docs/tool-audit.md.
//   npx tsx --env-file-if-exists=.env scripts/tool-audit.ts [--no-live]
// The live run signs in as the demo owner (owner@amicable.example) and calls the owner-only
// audit endpoint, which works on a throwaway copy of the server's database.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { openDb } from "../server/db";
import { AI } from "../server/ai/client";
import { Services } from "../server/services";
import { auditMarkdown, runToolAudit, type AuditReport } from "../server/ai/toolAudit";

const LIVE = process.env.AUDIT_URL || "https://amicable-theta.vercel.app";
const PASSWORD = process.env.DEMO_PASSWORD || "demo-pass-2026";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amicable-seed-"));
const file = path.join(dir, "demo.db");
execFileSync(process.execPath, ["--import", "tsx", "server/seedDemo.ts"], { env: { ...process.env, DATABASE_FILE: file, UPLOADS_DIR: path.join(dir, "uploads") }, stdio: "inherit" });
const db = openDb(file);
const s = new Services({ db, ai: new AI({ db }), uploadsDir: path.join(dir, "uploads") });
const bid = (db.prepare("SELECT b.id FROM businesses b JOIN memberships m ON m.business_id = b.id JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@amicable.example'").get() as { id: string }).id;
const local = await runToolAudit(s, bid);
db.close();

let live: AuditReport | null = null;
if (!process.argv.includes("--no-live")) {
  const H = { "Content-Type": "application/json", Origin: LIVE };
  const login = await fetch(`${LIVE}/api/auth/login`, { method: "POST", headers: H, body: JSON.stringify({ email: "owner@amicable.example", password: PASSWORD }) });
  if (!login.ok) throw new Error(`live sign-in failed: ${login.status}`);
  const cookie = String(login.headers.get("set-cookie")).split(";")[0];
  const liveBid = ((await login.json()) as { businesses: { id: string }[] }).businesses[0].id;
  const r = await fetch(`${LIVE}/api/b/${liveBid}/amicable/audit`, { method: "POST", headers: { ...H, Cookie: cookie }, body: "{}" });
  if (!r.ok) console.warn(`live audit failed: ${r.status} ${(await r.text()).slice(0, 300)}`);
  else live = (await r.json()) as AuditReport;
}

fs.mkdirSync("docs", { recursive: true });
fs.writeFileSync("docs/tool-audit.md", auditMarkdown(local, live));
const count = (r: AuditReport | null) => (r ? `${r.tools.filter((t) => t.pass).length}/${r.tools.length} pass` : "not run");
console.log(`local: ${count(local)} · live: ${count(live)} → docs/tool-audit.md`);
for (const t of local.tools.filter((x) => !x.pass)) console.log(`  local FAIL ${t.tool}: ${t.error}`);
for (const t of live?.tools.filter((x) => !x.pass) ?? []) console.log(`  live  FAIL ${t.tool}: ${t.error}`);
fs.rmSync(dir, { recursive: true, force: true });
