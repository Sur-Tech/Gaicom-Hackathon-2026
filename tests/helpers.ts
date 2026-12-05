// Test helpers: an in-memory platform with a controllable clock, a scripted stand-in
// for the language model, and shortcuts for creating businesses over the real HTTP API.
import fs from "node:fs";
import { Mailer } from "../server/mailer";
import { Caller } from "../server/caller";
import { VoiceService } from "../server/ai/tts";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { openDb, setSetting } from "../server/db";
import { AI, type ModelClient } from "../server/ai/client";
import { Services } from "../server/services";
import { buildApp } from "../server/app";
import type { GoogleConfig } from "../server/googleAuth";
import { PIZZA_STARTER_MENU } from "../shared/menu";

/** Fri 2026-12-04 18:00 America/New_York (a weekday evening, everything open). */
export const T0 = Date.UTC(2026, 11, 4, 23, 0, 0);

export type Block = { type: string; [k: string]: unknown };
export type Msg = { role: string; content: string | Block[] };
export type ModelHandler = (params: { system: string; messages: Msg[]; tools?: { name: string }[] }) => { content: Block[]; stop_reason: string };

/** A fake model client whose replies come from `handler`. Records every request. */
export function scriptedClient(handler: ModelHandler) {
  const calls: { system: string; messages: Msg[]; tools?: { name: string }[] }[] = [];
  let n = 0;
  const create = async (params: { system: string; messages: Msg[]; tools?: { name: string }[] }) => {
    calls.push(JSON.parse(JSON.stringify(params)));
    const r = handler(params);
    return { id: `msg_${++n}`, type: "message", role: "assistant", usage: { input_tokens: 10, output_tokens: 10 }, ...r };
  };
  return { client: { create } as unknown as ModelClient, calls };
}

export const text = (t: string) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn" });
export const toolUse = (...uses: { name: string; input: unknown }[]) => ({
  content: uses.map((u, i) => ({ type: "tool_use", id: `tu_${Math.random().toString(36).slice(2)}_${i}`, name: u.name, input: u.input })),
  stop_reason: "tool_use",
});
/** Tool results in the last message of a request (parsed). */
export function lastToolResults(messages: Msg[]): Record<string, unknown>[] | null {
  const last = messages[messages.length - 1];
  if (!Array.isArray(last.content) || !last.content.some((b) => b.type === "tool_result")) return null;
  return last.content.map((b) => JSON.parse(String(b.content)) as Record<string, unknown>);
}

export interface Env {
  s: Services;
  app: FastifyInstance;
  setNow: (t: number) => void;
  advance: (ms: number) => void;
  now: () => number;
}

export async function makeEnv(
  opts: { client?: ModelClient | null; voice?: (db: ReturnType<typeof openDb>, clock: () => number) => VoiceService; ordersPer10Min?: number; trustProxy?: number | string[] | false; google?: GoogleConfig | null; googleFetch?: typeof fetch; weatherFetch?: typeof fetch; mailer?: Mailer; caller?: Caller; appUrl?: string } = {},
): Promise<Env> {
  let now = T0;
  const db = openDb(":memory:");
  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "stormdesk-test-"));
  const ai = new AI({ client: opts.client ?? null, db });
  const clock = () => now;
  // Tests never reach a real speech service unless they bring their own.
  const voice = opts.voice ? opts.voice(db, clock) : new VoiceService(db, { groqModel: "x", groqVoice: "x" }, (() => { throw new Error("no network in tests"); }) as unknown as typeof fetch, clock);
  const weatherFetch = opts.weatherFetch ?? ((async () => { throw new Error("no network in tests"); }) as unknown as typeof fetch);
  const s = new Services({ db, ai, uploadsDir, clock, voice, weatherFetch, mailer: opts.mailer ?? new Mailer(null, null), caller: opts.caller ?? new Caller(null) });
  const { app } = await buildApp({
    services: s, ordersPer10Min: opts.ordersPer10Min ?? 1000, trustProxy: opts.trustProxy, google: opts.google, googleFetch: opts.googleFetch, appUrl: opts.appUrl,
  });
  return { s, app, setNow: (t) => (now = t), advance: (ms) => (now += ms), now: () => now };
}

/** Restaurant set up directly through services (menu loaded, ordering tools on). */
export async function restaurant(s: Services, name = "Amicable") {
  const user = await s.auth.createUser({ email: `${name.toLowerCase().replace(/\W+/g, "")}@test.example`, name: "Owner", password: "password123" });
  const b = s.platform.createBusiness(user.id, { name, categories: ["restaurant"], timezone: "America/New_York" });
  setSetting(s.db, b.id, "menu", { ...PIZZA_STARTER_MENU, restaurant: name });
  s.platform.chooseTools(b.id, ["menu", "online_ordering", "kitchen_display", "ai_receptionist", "web_chat", "tasks", "customers", "inbox"], null);
  s.platform.setOnboarding(b.id, "done");
  return { user, business: s.platform.getBusiness(b.id), orders: s.orders(b.id) };
}

/** Register a new owner over HTTP; returns the session cookie and the new business id. */
export async function register(app: FastifyInstance, input: { email: string; name?: string; business?: Record<string, unknown> }) {
  const res = await app.inject({
    method: "POST", url: "/api/auth/register",
    payload: { name: input.name ?? "Owner", email: input.email, password: "password123", ...(input.business ? { business: input.business } : {}) },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === "sd_session")!;
  return { cookies: { sd_session: cookie.value }, bid: res.json().createdBusinessId as string, cookie };
}
