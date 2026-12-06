// Vercel entry: the whole Fastify API as one serverless function (bundled to api/index.js by
// scripts/bundle-vercel.mjs). Vercel's disk is read-only except /tmp, so each new instance
// seeds a fresh demo database there on its cold start. There's no always-on process, so the
// kitchen re-plan that runs every 15 s on a normal server runs on incoming requests instead.
import fs from "node:fs";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import type { IncomingMessage, ServerResponse } from "node:http";
import { openDb } from "./db";
import { AI, providerName } from "./ai/client";
import { Services } from "./services";
import { notConnected } from "./ai/assistant";
import { buildApp, parseTrustProxy } from "./app";
import { googleConfigFromEnv } from "./googleAuth";
import { cloudFromEnv } from "./cloudSync";

const DB_FILE = process.env.DATABASE_FILE ?? "/tmp/amicable-demo.db";
const UPLOADS_DIR = process.env.UPLOADS_DIR ?? "/tmp/amicable-uploads";

type App = Awaited<ReturnType<typeof buildApp>>["app"];
let ready: Promise<{ app: App; services: Services }> | null = null;
let lastTick = 0;
/** Which instance answered (x-amicable-instance header), to see how many Vercel is running. */
const INSTANCE = crypto.randomBytes(4).toString("hex");
/** Instances that start within the same window seed byte-for-byte the same demo. */
const SEED_WINDOW_MS = 15 * 60_000;

/**
 * Vercel runs several instances, each with its own /tmp database. Seed every one of them
 * identically: the same ids (users, businesses, orders, customers) from a fixed generator and
 * the same "now" (the start of the current window), so a request can land on any instance.
 */
async function seedSameEverywhere() {
  const realUUID = crypto.randomUUID;
  const realNow = Date.now;
  const now = Math.floor(realNow() / SEED_WINDOW_MS) * SEED_WINDOW_MS;
  let a = 0x2f6b1d3c;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const uuid = () => {
    const b = Buffer.alloc(16);
    for (let i = 0; i < 16; i += 4) b.writeUInt32BE(next(), i);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` as ReturnType<typeof crypto.randomUUID>;
  };
  crypto.randomUUID = uuid;
  Date.now = () => now;
  syncBuiltinESMExports();
  try {
    // The seed is a separate bundle next to api/index.js (a literal import, so Vercel's file
    // tracing ships it with the function); it seeds DATABASE_FILE and closes it.
    // @ts-expect-error api/_seed.js only exists beside the built bundle
    await import("./_seed.js");
  } finally {
    crypto.randomUUID = realUUID;
    Date.now = realNow;
    syncBuiltinESMExports();
  }
}

async function boot() {
  process.env.DATABASE_FILE = DB_FILE;
  process.env.UPLOADS_DIR = UPLOADS_DIR;
  if (!fs.existsSync(DB_FILE)) await seedSameEverywhere();
  const db = openDb(DB_FILE);
  const ai = new AI({ db });
  console.info(ai.available ? `[config] AI: ${providerName(ai.client)}` : "[config] No GEMINI_API_KEY or GROQ_API_KEY — AI features are off.");
  for (const line of notConnected()) console.info(`[config] ${line}`);
  const services = new Services({ db, ai, uploadsDir: UPLOADS_DIR });
  const { app } = await buildApp({
    services,
    staticDir: null, // Vercel serves dist/ itself
    secureCookies: true,
    google: googleConfigFromEnv(),
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY ?? "1"),
    cloud: cloudFromEnv(db, (bid) => services.forgetBusiness(bid)),
    // Links in emails (password reset) point at the live site.
    appUrl: process.env.APP_URL?.trim() || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "https://amicable-theta.vercel.app"),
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
    // With cloud storage a real business's regular orders are placed on its own requests (after
    // it's loaded fresh, then saved); the tick only handles the demo, which is never synced.
    const cloudOn = !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
    const isDemo = (bid: string) => (services.db.prepare("SELECT is_demo FROM businesses WHERE id = ?").get(bid) as { is_demo: number } | undefined)?.is_demo === 1;
    try { services.tickKitchens((bid) => !cloudOn || isDemo(bid)); } catch (err) { console.warn("[kitchen] tick failed:", err); }
  }
  res.setHeader("x-amicable-instance", INSTANCE);
  app.server.emit("request", req, res);
}
