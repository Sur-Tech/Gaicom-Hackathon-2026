// Accounts, businesses, onboarding, the tool library, team, dashboard and the AI assistant.
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Services } from "../services";
import type { Assistant } from "../ai/assistant";
import { SESSION_COOKIE, SESSION_TTL_MS, RESET_TTL_MS, AuthError } from "../auth";
import { BUSINESS_CATEGORIES, ROLES, TIMEZONES, WEEKDAYS } from "../../shared/platform";
import type { MeResponse } from "../../shared/platformTypes";
import { ctx, currentUser, HttpError, limiter, optText, parse, requireRole, requireTool } from "../http";
import { buildDashboard, briefingFacts } from "../insights";
import { tx } from "../db";
import { writeBriefing } from "../ai/writers";
import { GoogleAuthError, type GoogleSignIn } from "../googleAuth";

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

export function accountRoutes(app: FastifyInstance, s: Services, assistant: Assistant, opts: { secureCookies: boolean; google: GoogleSignIn | null; appUrl: string }) {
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

  app.get<{ Querystring: { next?: string } }>("/api/auth/google/start", async (req, reply) => {
    if (!opts.google) return reply.redirect("/login?google=off");
    googleLimit(req, "google-start");
    const { url, cookie } = opts.google.begin(req.query.next ?? "/app");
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
      const user = s.auth.userForGoogle(await opts.google.finish(code, pending));
      setSession(reply, user.id);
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
    const body = parse(z.object({ sessionId: z.string().max(80).nullish(), text: z.string().min(1).max(4000) }), req.body);
    return assistant.chat(c.user.id, c.user.name, c.business.id, body.sessionId ?? null, body.text);
  });
}
