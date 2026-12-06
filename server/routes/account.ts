// Accounts, businesses, onboarding, the tool library, team, dashboard and the AI assistant.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Services } from "../services";
import { timingOf, type Assistant } from "../ai/assistant";
import { SESSION_COOKIE, SESSION_TTL_MS, RESET_TTL_MS, AuthError } from "../auth";
import { BUSINESS_CATEGORIES, ROLES, TIMEZONES, WEEKDAYS } from "../../shared/platform";
import type { MeResponse } from "../../shared/platformTypes";
import { ctx, currentUser, HttpError, limiter, optText, parse, requireRole, requireTool } from "../http";
import { buildDashboard, briefingFacts } from "../insights";
import { tx } from "../db";
import { writeBriefing } from "../ai/writers";
import { looksSensitive } from "../ai/memory";
import { GoogleAuthError, type GoogleSignIn } from "../googleAuth";
import { MAX_PERSONA, MAX_TTS_CHARS, TTSError } from "../ai/tts";
import { getPrefs, setPrefs } from "../ai/prefs";
import { providerName } from "../ai/client";
import { alertsSince } from "../alerts";
import { liveSuggestions } from "../suggestions";
import { runToolAudit } from "../ai/toolAudit";
import type {} from "@fastify/multipart";

const GOOGLE_COOKIE = "sd_google";
const GOOGLE_COOKIE_PATH = "/api/auth/google";

const dayHours = z.object({ open: z.string().max(5), close: z.string().max(5) }).nullable();
const hoursSchema = z.object(Object.fromEntries(WEEKDAYS.map((d) => [d, dayHours])) as Record<(typeof WEEKDAYS)[number], typeof dayHours>);
const businessFields = {
  name: z.string().trim().min(1).max(80),
  categories: z.array(z.string().max(30)).max(BUSINESS_CATEGORIES.length).optional(),
  size: optText(40),
  description: optText(1000),
  services: optText(2000),
  address: optText(200),
  city: optText(100),
  timezone: z.enum(TIMEZONES as [string, ...string[]]).optional(),
  phone: optText(30),
  email: optText(120),
  website: optText(200),
  hours: hoursSchema.optional(),
};
const businessBody = z.object(businessFields);
const businessPatch = z.object(businessFields).partial();

/** The owner's notes and preferences as the page kept them (localStorage). Anything malformed is ignored. */
const personalBody = z.object({
  u: z.string().max(80),
  memories: z.array(z.object({ text: z.string().max(300), kind: z.string().max(20), told: z.boolean() })).max(30),
  prefs: z.object({
    callMe: z.string().max(60), tone: z.enum(["friendly", "professional", "playful"]), chattiness: z.enum(["brief", "normal", "detailed"]),
    priorities: z.string().max(600), signOff: z.string().max(300),
  }),
});
const personalFrom = (raw: unknown) => {
  const p = personalBody.safeParse(raw);
  return p.success ? p.data : null;
};

export function accountRoutes(app: FastifyInstance, s: Services, assistant: Assistant, opts: { secureCookies: boolean; google: GoogleSignIn | null; appUrl: string; beforeAccount?: (email: string) => Promise<void> }) {
  const authLimit = limiter(10, 10 * 60_000);
  // authLimit on login is per address + email; this caps one address across all emails.
  const loginIpLimit = limiter(30, 10 * 60_000);
  const aiLimit = limiter(30, 60_000);

  // remember: false = a cookie that ends when the browser closes (and a short session on the server).
  const setSession = (reply: FastifyReply, userId: string, remember = true) => {
    reply.setCookie(SESSION_COOKIE, s.auth.createSession(userId, { remember }), {
      httpOnly: true, sameSite: "lax", secure: opts.secureCookies, path: "/", ...(remember ? { maxAge: Math.floor(SESSION_TTL_MS / 1000) } : {}),
    });
  };

  const me = (userId: string | null): MeResponse => {
    const user = userId ? (s.db.prepare("SELECT id, email, name FROM users WHERE id = ?").get(userId) as MeResponse["user"] | undefined) : null;
    return {
      user: user ?? null, businesses: user ? s.platform.businessesForUser(user.id) : [], lastBusinessId: user ? s.auth.lastBusiness(user.id) : null,
      aiAvailable: s.ai.available, googleSignIn: !!opts.google,
    };
  };

  // ---------- accounts ----------

  app.get("/api/auth/me", async (req) => me(req.user?.id ?? null));

  app.post("/api/auth/register", async (req, reply) => {
    authLimit(req, "register");
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(80),
        email: z.string().trim().email().max(120),
        password: z.string().min(1).max(200),
        business: businessBody.optional(),
      }),
      req.body,
    );
    // Hash the password first (async, off the main thread), then write account + business in
    // one transaction: if the business details are invalid, no half-made account is left behind.
    const prepared = await s.auth.prepareUser(body);
    const { user, business } = tx(s.db, () => {
      const user = s.auth.insertUser(prepared);
      return { user, business: body.business ? s.platform.createBusiness(user.id, body.business) : null };
    });
    setSession(reply, user.id);
    console.info(`[auth] new account ${user.id.slice(0, 8)}${business ? ` with ${business.slug}` : ""}`);
    return reply.status(201).send({ ...me(user.id), createdBusinessId: business?.id ?? null });
  });

  app.post("/api/auth/login", async (req, reply) => {
    const body = parse(z.object({ email: z.string().max(120), password: z.string().max(200), remember: z.boolean().optional() }), req.body);
    loginIpLimit(req, "login");
    authLimit(req, body.email.toLowerCase());
    const user = await s.auth.checkCredentials(body.email, body.password);
    if (!user) {
      console.warn(`[auth] failed sign-in from ${req.ip}`);
      throw new AuthError(401, "That email and password don't match.");
    }
    setSession(reply, user.id, body.remember !== false);
    return me(user.id);
  });

  app.post("/api/auth/logout", async (req, reply) => {
    s.auth.endSession(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return me(null);
  });

  // ---------- forgot password ----------

  const forgotLimit = limiter(5, 15 * 60_000);
  const forgotIpLimit = limiter(20, 15 * 60_000);
  const resetLimit = limiter(10, 15 * 60_000);

  // Always the same answer, whether or not the email has an account. The email goes out in the
  // background, so the response time doesn't give that away either.
  app.post("/api/auth/forgot", async (req) => {
    const body = parse(z.object({ email: z.string().trim().email().max(120) }), req.body);
    forgotIpLimit(req, "forgot");
    forgotLimit(req, `forgot|${body.email.toLowerCase()}`);
    const reset = s.auth.requestReset(body.email);
    if (reset) {
      // A fragment (#), not a query: the token never reaches server logs or a Referer header.
      const link = `${opts.appUrl}/reset-password#token=${reset.token}`;
      sendResetLink(reset.user, link).catch((err) => console.error("[auth] couldn't send the password reset email:", err));
    }
    return { ok: true, delivery: s.mailer.configured ? "email" : "console" };
  });

  const sendResetLink = async (user: { email: string; name: string }, link: string) => {
    if (!s.mailer.configured) {
      // Local/dev fallback: printed for whoever runs the server, never shown in the browser.
      console.info(`[auth] Email isn't set up (SMTP_* in .env), so here is the password reset link for ${user.email}:\n  ${link}`);
      return;
    }
    const mins = Math.round(RESET_TTL_MS / 60_000);
    await s.mailer.send({
      to: user.email, toName: user.name, fromName: "Amicable", subject: "Reset your Amicable password",
      text: `Hi ${user.name},\n\nSomeone (hopefully you) asked to reset the password for your Amicable account. ` +
        `Open this link within ${mins} minutes to choose a new one:\n\n${link}\n\n` +
        "The link works once. If you didn't ask for this, ignore this email; your password stays the same.\n",
    });
  };

  app.post("/api/auth/reset", async (req, reply) => {
    resetLimit(req, "reset");
    const body = parse(z.object({ token: z.string().min(1).max(100), password: z.string().min(1).max(200) }), req.body);
    const user = await s.auth.resetPassword(body.token, body.password);
    // Every old session was just signed out; this browser gets a fresh one.
    setSession(reply, user.id);
    console.info(`[auth] password reset for ${user.id.slice(0, 8)}`);
    return me(user.id);
  });

  // The business the user last switched to, so it opens first in any browser.
  app.put("/api/auth/last-business", async (req) => {
    const user = currentUser(req);
    const body = parse(z.object({ businessId: z.string().max(80) }), req.body);
    s.auth.setLastBusiness(user.id, body.businessId);
    return { ok: true };
  });

  // ---------- Sign in with Google (see server/googleAuth.ts) ----------

  const googleLimit = limiter(30, 10 * 60_000);

  app.get<{ Querystring: { next?: string; remember?: string } }>("/api/auth/google/start", async (req, reply) => {
    if (!opts.google) return reply.redirect("/login?google=off");
    googleLimit(req, "google-start");
    // ?remember=0 when the sign-in page's "Remember me" box is unticked.
    const { url, cookie } = opts.google.begin(req.query.next ?? "/app", { remember: req.query.remember !== "0" });
    // SameSite=Lax: the cookie still comes back on Google's top-level redirect to the callback.
    reply.setCookie(GOOGLE_COOKIE, cookie, { httpOnly: true, sameSite: "lax", secure: opts.secureCookies, path: GOOGLE_COOKIE_PATH, maxAge: 600 });
    return reply.redirect(url);
  });

  // Every outcome ends in a redirect to a clean URL (no code or state left in the address bar),
  // so refreshing the page afterwards is harmless. The cookie is single-use.
  app.get<{ Querystring: Record<string, string | undefined> }>("/api/auth/google/callback", async (req, reply) => {
    if (!opts.google) return reply.redirect("/login?google=off");
    googleLimit(req, "google-callback");
    const cookie = req.cookies[GOOGLE_COOKIE];
    reply.clearCookie(GOOGLE_COOKIE, { path: GOOGLE_COOKIE_PATH });
    const { code, state, error } = req.query;
    if (error) return reply.redirect("/login?google=cancelled");
    try {
      const pending = opts.google.checkCallback(cookie, state);
      if (typeof code !== "string" || !code || code.length > 2000) throw new GoogleAuthError("no authorization code");
      const profile = await opts.google.finish(code, pending);
      // Serverless: the account may only exist in durable storage so far; load it so it's matched, not duplicated.
      await opts.beforeAccount?.(profile.email);
      const user = s.auth.userForGoogle(profile);
      setSession(reply, user.id, pending.remember !== false);
      console.info(`[auth] Google sign-in ${user.id.slice(0, 8)}${user.created ? " (new account)" : ""}`);
      return reply.redirect(pending.next);
    } catch (err) {
      // Never show the details to the visitor; a network failure reaching Google lands here too.
      if (err instanceof GoogleAuthError) console.warn(`[auth] Google sign-in failed from ${req.ip}: ${err.message}`);
      else console.error("[auth] Google sign-in error:", err);
      return reply.redirect("/login?google=failed");
    }
  });

  app.post("/api/businesses", async (req, reply) => {
    const user = currentUser(req);
    const body = parse(businessBody, req.body);
    if (s.platform.businessesForUser(user.id).length >= 20) throw new HttpError(400, "You can have up to 20 businesses.");
    const b = s.platform.createBusiness(user.id, body);
    return reply.status(201).send(b);
  });

  // ---------- one business (membership checked in the /api/b/:bid preHandler) ----------

  app.get("/api/b/:bid", async (req) => {
    const c = ctx(req);
    return { business: c.business, role: c.role, tools: s.platform.toolStatuses(c.business.id), aiAvailable: s.ai.available };
  });

  app.put("/api/b/:bid/profile", async (req) => {
    requireRole(req, "manager");
    const c = ctx(req);
    const b = s.platform.updateBusiness(c.business.id, parse(businessPatch, req.body));
    s.platform.logActivity(b.id, c.user.name, "business", "Updated the business profile");
    return b;
  });

  app.post("/api/b/:bid/onboarding", async (req) => {
    requireRole(req, "manager");
    const c = ctx(req);
    const body = parse(
      z.object({
        step: z.enum(["categories", "tools", "setup", "done"]),
        categories: z.array(z.string().max(30)).max(BUSINESS_CATEGORIES.length).optional(),
        toolIds: z.array(z.string().max(40)).max(60).optional(),
      }),
      req.body,
    );
    const bid = c.business.id;
    if (body.categories) {
      if (!body.categories.length) throw new HttpError(400, "Pick at least one business type.");
      s.platform.updateBusiness(bid, { categories: body.categories });
    }
    if (body.toolIds) s.platform.chooseTools(bid, body.toolIds, c.user.name);
    s.platform.setOnboarding(bid, body.step);
    return { business: s.platform.getBusiness(bid), tools: s.platform.toolStatuses(bid) };
  });

  // ---------- tool library ----------

  app.get("/api/b/:bid/tools", async (req) => s.platform.toolStatuses(ctx(req).business.id));

  app.post<{ Params: { bid: string; toolId: string } }>("/api/b/:bid/tools/:toolId/enable", async (req) => {
    requireRole(req, "manager");
    const c = ctx(req);
    return s.platform.enableTool(c.business.id, req.params.toolId, c.user.name);
  });

  app.post<{ Params: { bid: string; toolId: string } }>("/api/b/:bid/tools/:toolId/disable", async (req) => {
    requireRole(req, "manager");
    const c = ctx(req);
    s.platform.disableTool(c.business.id, req.params.toolId, c.user.name);
    return s.platform.toolStatuses(c.business.id).find((t) => t.id === req.params.toolId) ?? null;
  });

  app.put<{ Params: { bid: string; toolId: string } }>("/api/b/:bid/tools/:toolId/config", async (req) => {
    requireRole(req, "manager");
    const body = parse(z.record(z.string().max(40), z.union([z.string().max(4000), z.number(), z.boolean(), z.null()])), req.body);
    return s.platform.configureTool(ctx(req).business.id, req.params.toolId, body);
  });

  app.put("/api/b/:bid/tools-order", async (req) => {
    requireRole(req, "manager");
    const { ids } = parse(z.object({ ids: z.array(z.string().max(40)).max(60) }), req.body);
    s.platform.reorderTools(ctx(req).business.id, ids);
    return s.platform.toolStatuses(ctx(req).business.id);
  });

  // ---------- team ----------

  app.get("/api/b/:bid/team", async (req) => s.platform.team(ctx(req).business.id));

  app.post("/api/b/:bid/team", async (req) => {
    requireRole(req, "owner");
    const body = parse(z.object({ email: z.string().trim().max(120), role: z.enum(ROLES) }), req.body);
    s.platform.addMember(ctx(req).business.id, body.email, body.role);
    return s.platform.team(ctx(req).business.id);
  });

  app.delete<{ Params: { bid: string; userId: string } }>("/api/b/:bid/team/:userId", async (req) => {
    requireRole(req, "owner");
    s.platform.removeMember(ctx(req).business.id, req.params.userId);
    return s.platform.team(ctx(req).business.id);
  });

  // ---------- dashboard, notifications, activity ----------

  app.get("/api/b/:bid/dashboard", async (req) => {
    const c = ctx(req);
    return { ...buildDashboard(s, c.business.id, c.user.name), tools: s.platform.toolStatuses(c.business.id) };
  });

  app.post("/api/b/:bid/briefing", async (req) => {
    requireTool(s, req, "daily_briefing");
    aiLimit(req, "briefing");
    const c = ctx(req);
    return { text: await writeBriefing(s.ai, c.business, briefingFacts(s, c.business.id)) };
  });

  app.get("/api/b/:bid/notifications", async (req) => s.platform.notifications(ctx(req).business.id, 30));
  app.post("/api/b/:bid/notifications/read", async (req) => {
    s.platform.markNotificationsRead(ctx(req).business.id);
    return { ok: true };
  });
  app.get("/api/b/:bid/activity", async (req) => s.platform.activity(ctx(req).business.id, 50));

  // ---------- central AI assistant ----------

  app.post("/api/b/:bid/assistant", async (req) => {
    aiLimit(req, "assistant");
    const c = ctx(req);
    // carry: the signed snapshot from the last reply, so another server instance can continue the conversation.
    const body = parse(z.object({ sessionId: z.string().max(80).nullish(), text: z.string().min(1).max(4000), mode: z.enum(["text", "voice"]).optional(), carry: z.string().max(120_000).nullish(), personal: z.unknown().optional() }), req.body);
    assistant.adopt(c.business.id, c.user.id, personalFrom(body.personal));
    const { trace, ...out } = await assistant.chat(c.user.id, c.user.name, c.business.id, body.sessionId ?? null, body.text, body.mode ?? "text", body.carry ?? null);
    // timing: where the server's time went (model calls, each tool), for the dev overlay.
    return { ...out, timing: timingOf(trace), personal: assistant.personalOf(c.business.id, c.user.id) };
  });

  // The browser's side of a voice turn's timing (dev overlay on): into the server log, one line.
  const timingLimit = limiter(120, 60_000);
  // The voice panel opened: look up the overview, weather and crowd now (kept a minute), so the
  // first question doesn't wait on them.
  app.post("/api/b/:bid/amicable/warm", async (req) => {
    timingLimit(req, "warm");
    const c = ctx(req);
    await assistant.warm(c.user.id, c.user.name, c.business.id);
    return { ok: true };
  });

  app.post("/api/b/:bid/amicable/timing", async (req) => {
    timingLimit(req, "timing");
    const n = z.number().int().min(0).max(600_000).nullable();
    const t = parse(z.object({
      endpointMs: n, serverMs: n, modelMs: n, toolMs: n, networkMs: n, firstTextMs: n.optional(), firstByteMs: n, playMs: n, totalMs: n,
      voice: z.enum(["natural", "browser", "none"]), path: z.enum(["shortcut", "model"]).nullable(), tools: z.array(z.string().max(60)).max(20),
    }), req.body);
    const f = (x: number | null) => (x == null ? "-" : String(x));
    console.info(`[voice-turn] total=${f(t.totalMs)} silence=${f(t.endpointMs)} server=${f(t.serverMs)} (model=${f(t.modelMs)} tools=${f(t.toolMs)}) net=${f(t.networkMs)} firstText=${f(t.firstTextMs ?? null)} firstByte=${f(t.firstByteMs)} play=${f(t.playMs)} voice=${t.voice} path=${t.path ?? "-"} ${t.tools.join(",")}`);
    return { ok: true };
  });

  // The same, streamed: one JSON line per event, so speech starts on the first sentence.
  //   {"type":"say","text":"..."}     a sentence to speak, as soon as it's written
  //   {"type":"filler","text":"..."}  a quick line while a slower answer is on its way
  //   {"type":"done", ...}            the whole reply, actions, carry, timing (same as /assistant)
  //   {"type":"error","status":502,"message":"..."}
  app.post("/api/b/:bid/assistant/stream", async (req, reply) => {
    aiLimit(req, "assistant");
    const c = ctx(req);
    const body = parse(z.object({ sessionId: z.string().max(80).nullish(), text: z.string().min(1).max(4000), mode: z.enum(["text", "voice"]).optional(), carry: z.string().max(120_000).nullish(), personal: z.unknown().optional() }), req.body);
    assistant.adopt(c.business.id, c.user.id, personalFrom(body.personal));
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no" });
    const send = (o: Record<string, unknown>) => { raw.write(`${JSON.stringify(o)}
`); };
    // The page gave up on this turn (a newer one replaced it, or the tab closed): stop working on it.
    const gone = new AbortController();
    raw.on("close", () => { if (!raw.writableEnded) gone.abort(); });
    try {
      const { trace, ...out } = await assistant.chat(c.user.id, c.user.name, c.business.id, body.sessionId ?? null, body.text, body.mode ?? "voice", body.carry ?? null, (text, kind) => { if (!gone.signal.aborted) send({ type: kind, text }); }, gone.signal);
      send({ type: "done", ...out, timing: timingOf(trace), personal: assistant.personalOf(c.business.id, c.user.id) });
    } catch (err) {
      const e = err as Error & { status?: number };
      const known = typeof e.status === "number" && e.status < 600;
      if (!known) console.error("[assistant] stream failed:", err);
      if (!gone.signal.aborted) send({ type: "error", status: known ? e.status : 500, message: known ? e.message : "Something went wrong on our side. Please try again." });
    }
    try {
      await (req as typeof req & { saveCloud?: () => Promise<void> }).saveCloud?.();
    } finally {
      raw.end();
    }
  });

  // Undo something Amicable just did (task, booking, menu toggle, expense, memory note).
  app.post("/api/b/:bid/amicable/undo", async (req) => {
    const c = ctx(req);
    const body = parse(z.object({ kind: z.enum(["task", "menu", "appointment", "memory", "expense"]), id: z.string().min(1).max(80), available: z.boolean().optional() }), req.body);
    return { ok: true, said: assistant.undo(c.business.id, c.user.id, body) };
  });

  // Tool audit (owner only): every Amicable tool with a correct, missing and bad input, on a
  // throwaway copy of this server's database. Nothing real changes; no email or call goes out.
  app.post("/api/b/:bid/amicable/audit", async (req) => {
    requireRole(req, "owner");
    aiLimit(req, "assistant");
    const c = ctx(req);
    return runToolAudit(s, c.business.id, { userId: c.user.id, userName: c.user.name });
  });

  // The spoken hello when a voice session starts (built from live numbers, no model call).
  app.post("/api/b/:bid/assistant/greeting", async (req) => {
    aiLimit(req, "assistant");
    const c = ctx(req);
    const body = parse(z.object({ sessionId: z.string().max(80).nullish(), carry: z.string().max(120_000).nullish(), personal: z.unknown().optional() }), req.body ?? {});
    assistant.adopt(c.business.id, c.user.id, personalFrom(body.personal));
    const out = assistant.greet(c.user.id, c.user.name, c.business.id, body.sessionId ?? null, body.carry ?? null);
    return { ...out, personal: assistant.personalOf(c.business.id, c.user.id) };
  });

  // ---------- Amicable's voice and personality ----------

  const ttsLimit = limiter(90, 60_000);
  const cloneLimit = limiter(5, 60 * 60_000);
  const voiceErr = (err: unknown) => (err instanceof TTSError ? new HttpError(err.status, err.message) : err);
  app.get("/api/b/:bid/voice", async (req) => s.voice.status(ctx(req).business.id));
  // Events for desktop notifications since a time (the browser polls this).
  app.get("/api/b/:bid/alerts", async (req) => {
    const bid = ctx(req).business.id;
    const now = s.clock();
    const since = Math.max(Number((req.query as { since?: string }).since) || now - 60_000, now - 24 * 3600_000);
    return { now, alerts: alertsSince(s.db, bid, since, now) };
  });
  // What Amicable has learned (the owner's habits + business data); each item can be deleted.
  app.get("/api/b/:bid/amicable/learned", async (req) => {
    const c = ctx(req);
    return { items: s.learning.list(c.business.id, c.user.id, c.business.timezone) };
  });
  app.delete<{ Params: { bid: string; id: string } }>("/api/b/:bid/amicable/learned/:id", async (req) => {
    const c = ctx(req);
    return { ok: s.learning.remove(c.business.id, c.user.id, req.params.id) };
  });
  // 3–4 smart suggestion chips from what's happening right now.
  app.get("/api/b/:bid/amicable/suggestions", async (req) => {
    const c = ctx(req);
    return { items: await liveSuggestions(s, c.business, c.user.id) };
  });
  // The owner took or turned down a suggestion chip.
  app.post<{ Params: { bid: string; id: string } }>("/api/b/:bid/amicable/suggestions/:id", async (req) => {
    const c = ctx(req);
    const body = parse(z.object({ yes: z.boolean() }), req.body);
    s.learning.answered(c.business.id, c.user.id, req.params.id.slice(0, 120), body.yes);
    return { ok: true };
  });
  // How the owner wants Amicable to talk to them.
  app.get("/api/b/:bid/amicable/prefs", async (req) => ({ ...getPrefs(s.db, ctx(req).business.id), poweredBy: providerName(s.ai.client) }));
  app.put("/api/b/:bid/amicable/prefs", async (req) => {
    requireRole(req, "manager");
    const c = ctx(req);
    const body = parse(z.object({
      callMe: z.string().max(40).optional(), tone: z.enum(["friendly", "professional", "playful"]).optional(),
      chattiness: z.enum(["brief", "normal", "detailed"]).optional(), priorities: z.string().max(500).optional(), signOff: z.string().max(200).optional(),
    }), req.body);
    if ([body.callMe, body.priorities, body.signOff].some((x) => x && looksSensitive(x))) throw new HttpError(400, "That looks like private information (a password, card or ID number). Leave it out.");
    return setPrefs(s.db, c.business.id, body);
  });
  // Weather + expected crowd. A weather outage still returns the crowd (from past orders).
  app.get("/api/b/:bid/forecast", async (req) => {
    const bid = ctx(req).business.id;
    const [weather, crowd] = await Promise.all([s.weather.weather(bid).catch(() => null), s.weather.crowd(bid)]);
    return { weather, crowd };
  });
  app.post("/api/b/:bid/tts", async (req, reply) => {
    const c = ctx(req);
    ttsLimit(req, "tts");
    const body = parse(z.object({
      text: z.string().min(1).max(MAX_TTS_CHARS),
      prev: z.string().max(1000).optional(),
      next: z.string().max(1000).optional(),
    }), req.body);
    const t0 = Date.now();
    const out = await s.voice.speak(c.business.id, body.text, { prev: body.prev, next: body.next });
    const ms = Date.now() - t0;
    console.info(`[tts] ${out ? "audio" : "browser voice"} for ${body.text.length} chars in ${ms}ms`);
    reply.header("x-tts-ms", String(ms));
    if (!out) return reply.status(204).send();
    return reply.header("Content-Type", out.type).header("Cache-Control", "private, max-age=3600").send(out.audio);
  });
  app.put("/api/b/:bid/voice/persona", async (req) => {
    requireRole(req, "manager");
    const c = ctx(req);
    const body = parse(z.object({ persona: z.string().max(MAX_PERSONA) }), req.body);
    if (looksSensitive(body.persona)) throw new HttpError(400, "That looks like it contains a password or account number. Leave those out.");
    s.voice.setPersona(c.business.id, body.persona);
    return s.voice.status(c.business.id);
  });
  app.post("/api/b/:bid/voice/clone", async (req) => {
    requireRole(req, "manager");
    const c = ctx(req);
    cloneLimit(req, "clone");
    const file = await req.file();
    if (!file) throw new HttpError(400, "Record or choose a voice sample first.");
    const buffer = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, "Voice samples can be up to 10 MB.");
    if (!/^audio\/|^video\/webm/.test(file.mimetype)) throw new HttpError(400, "That isn't an audio file.");
    const field = (k: string) => String((file.fields[k] as { value?: unknown } | undefined)?.value ?? "");
    if (field("consent") !== "yes") throw new HttpError(400, "Please confirm this is your voice, or that you have the speaker's permission.");
    try {
      return await s.voice.clone(c.business.id, { name: field("name") || `${c.user.name}'s voice`, filename: file.filename, buffer, mime: file.mimetype, by: c.user.id });
    } catch (err) {
      throw voiceErr(err);
    }
  });
  app.delete("/api/b/:bid/voice/clone", async (req) => {
    requireRole(req, "manager");
    return s.voice.removeClone(ctx(req).business.id);
  });

  // ---------- what the assistant remembers (the signed-in person's own notes, this business only) ----------

  const memoryView = (bid: string, userId: string) => ({ learning: s.memory.learning(bid, userId), memories: s.memory.list(bid, userId) });
  const memoryLimit = limiter(60, 60_000);

  app.get("/api/b/:bid/memory", async (req) => {
    const c = ctx(req);
    return memoryView(c.business.id, c.user.id);
  });
  app.post("/api/b/:bid/memory", async (req) => {
    memoryLimit(req, "memory");
    const c = ctx(req);
    const body = parse(z.object({ text: z.string().trim().min(3).max(200), kind: z.enum(["preference", "fact", "style"]).default("fact") }), req.body);
    if (looksSensitive(body.text)) throw new HttpError(400, "That looks private (a password, card or ID number), so it isn't stored.");
    s.memory.add(c.business.id, c.user.id, body.text, body.kind, "told");
    return memoryView(c.business.id, c.user.id);
  });
  app.put("/api/b/:bid/memory/settings", async (req) => {
    memoryLimit(req, "memory");
    const c = ctx(req);
    const body = parse(z.object({ learning: z.boolean() }), req.body);
    s.memory.setLearning(c.business.id, c.user.id, body.learning);
    return memoryView(c.business.id, c.user.id);
  });
  app.delete<{ Params: { bid: string; memoryId: string } }>("/api/b/:bid/memory/:memoryId", async (req) => {
    memoryLimit(req, "memory");
    const c = ctx(req);
    if (!s.memory.remove(c.business.id, c.user.id, req.params.memoryId)) throw new HttpError(404, "That note doesn't exist.");
    return memoryView(c.business.id, c.user.id);
  });
  app.delete("/api/b/:bid/memory", async (req) => {
    memoryLimit(req, "memory");
    const c = ctx(req);
    s.memory.clear(c.business.id, c.user.id);
    return memoryView(c.business.id, c.user.id);
  });
}
