// Shared HTTP helpers: errors, validation, Server-Sent Events, and the per-request
// business context that every /api/b/:bid route relies on for tenant isolation.
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Role } from "../shared/platform";
import type { BusinessProfile } from "../shared/platformTypes";
import { roleAtLeast, SESSION_COOKIE, type SessionUser } from "./auth";
import type { Services } from "./services";
import { RateLimiter } from "./security";

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    throw new HttpError(400, "Some of the information isn't valid.", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  }
  return r.data;
}

/** Open a Server-Sent Events stream; returns a send function and registers cleanup. */
export function openStream(req: FastifyRequest, reply: FastifyReply, onClose: () => void) {
  reply.hijack();
  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  reply.raw.write("retry: 2000\n\n");
  const heartbeat = setInterval(() => reply.raw.write(": ping\n\n"), 20_000);
  req.raw.on("close", () => {
    clearInterval(heartbeat);
    onClose();
  });
  return (event: string, data: unknown) => {
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

export interface BizContext {
  user: SessionUser;
  role: Role;
  business: BusinessProfile;
}

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
    biz: BizContext | null;
  }
}

export function currentUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, "Please sign in.");
  return req.user;
}

export function ctx(req: FastifyRequest): BizContext {
  if (!req.biz) throw new HttpError(500, "Business context missing.");
  return req.biz;
}

export function requireRole(req: FastifyRequest, needed: Role) {
  const c = ctx(req);
  if (!roleAtLeast(c.role, needed)) {
    throw new HttpError(403, needed === "owner" ? "Only the business owner can do that." : "Only an owner or manager can do that.");
  }
}

/** Resolve the session user (every request) and, for /api/b/:bid, the membership. */
export function makeAuthHooks(s: Services) {
  const loadUser = async (req: FastifyRequest) => {
    req.user = s.auth.userForToken(req.cookies[SESSION_COOKIE]);
    req.biz = null;
  };
  const loadBusiness = async (req: FastifyRequest) => {
    const user = currentUser(req);
    const bid = (req.params as { bid?: string }).bid ?? "";
    // Not a member (or no such business) look identical: no hint that the id exists.
    const role = /^[0-9a-f-]{36}$/.test(bid) ? s.auth.roleIn(user.id, bid) : null;
    if (!role) throw new HttpError(404, "Business not found.");
    req.biz = { user, role, business: s.platform.getBusiness(bid) };
  };
  return { loadUser, loadBusiness };
}

/** Throw unless the business has turned on at least one of these tools. */
export function requireTool(s: Services, req: FastifyRequest, ...toolIds: string[]) {
  const { business } = ctx(req);
  if (!toolIds.some((t) => s.platform.isEnabled(business.id, t))) {
    throw new HttpError(403, "That tool isn't turned on for this business. Turn it on in AI Tools.");
  }
}

export function limiter(limit: number, windowMs: number) {
  const rl = new RateLimiter(limit, windowMs);
  return (req: FastifyRequest, key = "") => {
    if (!rl.hit(`${req.ip}|${key}`)) throw new HttpError(429, "Too many requests. Please wait a moment and try again.");
  };
}

// ---------- common schemas ----------

export const id = z.string().min(1).max(80);
export const optText = (max: number) => z.string().max(max).nullish();
export const epoch = z.number().int().min(0).max(8_640_000_000_000);
