import { openDb } from "./db";
import { AI, providerName } from "./ai/client";
import { Services } from "./services";
import { notConnected } from "./ai/assistant";
import { buildApp, parseTrustProxy } from "./app";
import { googleConfigFromEnv } from "./googleAuth";

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? "127.0.0.1";
const DB_FILE = process.env.DATABASE_FILE ?? "data/stormdesk.db";
const UPLOADS_DIR = process.env.UPLOADS_DIR ?? "data/uploads";
const production = process.env.NODE_ENV === "production";

const db = openDb(DB_FILE);
const ai = new AI({ db }); // reads GEMINI_API_KEY / GROQ_API_KEY from the environment; never logged
if (!ai.available) console.warn("[config] No GEMINI_API_KEY or GROQ_API_KEY — AI features are off; everything else works.");
else console.info(`[config] AI: ${providerName(ai.client)}`);
for (const line of notConnected()) console.info(`[config] ${line}`);
const services = new Services({ db, ai, uploadsDir: UPLOADS_DIR });

const { app } = await buildApp({
  services,
  staticDir: production ? "dist" : null,
  secureCookies: process.env.COOKIE_SECURE === "true",
  google: googleConfigFromEnv(),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // Links in emails must point at the site, never at whatever Host header a request sent.
  appUrl: process.env.APP_URL?.trim() || (production ? `http://localhost:${PORT}` : "http://localhost:5173"),
});

// Time passing changes kitchen plans (overruns, oven timers), so re-plan regularly.
services.tickKitchens();
const tick = setInterval(() => services.tickKitchens(), 15_000);

await app.listen({ port: PORT, host: HOST });
console.info(`[server] Amicable API listening on http://${HOST}:${PORT} (${production ? "production: serving dist/" : "dev: frontend on http://localhost:5173"})`);

const shutdown = async () => {
  clearInterval(tick);
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
