// Vercel entry: the whole Fastify API as one serverless function (bundled to api/index.js by
// scripts/bundle-vercel.mjs). Vercel's disk is read-only except /tmp, so each new instance
// seeds a fresh demo database there on its cold start. There's no always-on process, so the
// kitchen re-plan that runs every 15 s on a normal server runs on incoming requests instead.
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { openDb } from "./db";
import { AI, providerName } from "./ai/client";
import { Services } from "./services";
import { buildApp, parseTrustProxy } from "./app";
import { googleConfigFromEnv } from "./googleAuth";

const DB_FILE = process.env.DATABASE_FILE ?? "/tmp/amicable-demo.db";
const UPLOADS_DIR = process.env.UPLOADS_DIR ?? "/tmp/amicable-uploads";

type App = Awaited<ReturnType<typeof buildApp>>["app"];
let ready: Promise<{ app: App; services: Services }> | null = null;
let lastTick = 0;

async function boot() {
  process.env.DATABASE_FILE = DB_FILE;
  process.env.UPLOADS_DIR = UPLOADS_DIR;
  if (!fs.existsSync(DB_FILE)) {
    // The seed is a separate bundle next to api/index.js (a literal import, so Vercel's file
    // tracing ships it with the function); it seeds DATABASE_FILE and closes it.
    // @ts-expect-error api/_seed.js only exists beside the built bundle
    await import("./_seed.js");
  }
  const db = openDb(DB_FILE);
  const ai = new AI({ db });
  console.info(ai.available ? `[config] AI: ${providerName(ai.client)}` : "[config] No GEMINI_API_KEY or GROQ_API_KEY — AI features are off.");
  const services = new Services({ db, ai, uploadsDir: UPLOADS_DIR });
  const { app } = await buildApp({
    services,
    staticDir: null, // Vercel serves dist/ itself
    secureCookies: true,
    google: googleConfigFromEnv(),
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY ?? "1"),
  });
  await app.ready();
  return { app, services };
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  ready ??= boot().catch((err) => { ready = null; throw err; });
  const { app, services } = await ready;
  const now = Date.now();
  if (now - lastTick > 15_000) {
    lastTick = now;
    try { services.tickKitchens(); } catch (err) { console.warn("[kitchen] tick failed:", err); }
  }
  app.server.emit("request", req, res);
}
