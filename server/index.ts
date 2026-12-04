import crypto from "node:crypto";
import { openDb } from "./db";
import { OrderService } from "./orders";
import { PhoneAgent } from "./phone/agent";
import { KitchenAuth } from "./security";
import { buildApp } from "./app";

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? "127.0.0.1";
const DB_FILE = process.env.DATABASE_FILE ?? "data/stormdesk.db";
const production = process.env.NODE_ENV === "production";

const secret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
if (!process.env.SESSION_SECRET) console.warn("[config] SESSION_SECRET not set — using a random one (kitchen sign-ins reset on restart).");
if (!process.env.KITCHEN_PIN) console.warn("[config] KITCHEN_PIN not set — the kitchen display cannot be unlocked.");
if (!process.env.ANTHROPIC_API_KEY) console.warn("[config] ANTHROPIC_API_KEY not set — the AI phone receptionist is disabled.");

const db = openDb(DB_FILE);
const service = new OrderService(db);
const phone = new PhoneAgent(service);
const auth = new KitchenAuth(process.env.KITCHEN_PIN, secret);

const app = await buildApp({
  service,
  phone,
  auth,
  staticDir: production ? "dist" : null,
  secureCookies: process.env.COOKIE_SECURE === "true",
});

// Time passing changes the plan (overruns, oven timers), so re-plan regularly.
service.recompute("startup");
const tick = setInterval(() => {
  try {
    service.recompute("tick");
  } catch (err) {
    console.error("[scheduler] recompute failed:", err);
  }
}, 15_000);

await app.listen({ port: PORT, host: HOST });
console.info(`[server] StormDesk API listening on http://${HOST}:${PORT} (${production ? "production: serving dist/" : "dev: frontend on http://localhost:5173"})`);

const shutdown = async () => {
  clearInterval(tick);
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
