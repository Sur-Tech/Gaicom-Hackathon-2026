import path from "node:path";
import fs from "node:fs";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { z } from "zod";
import { CRUSTS, SIZES } from "../shared/menu";
import { ORDER_STATUSES } from "../shared/types";
import { OrderService, ServiceError } from "./orders";
import { PhoneAgent, PhoneError } from "./phone/agent";
import { KitchenAuth, RateLimiter } from "./security";

export interface AppDeps {
  service: OrderService;
  phone: PhoneAgent;
  auth: KitchenAuth;
  /** Serve the built frontend from this folder (production). */
  staticDir?: string | null;
  secureCookies?: boolean;
  logger?: boolean;
  /** Website orders allowed per IP per 10 minutes. */
  ordersPer10Min?: number;
}

const cartLine = z.object({
  itemId: z.string().min(1).max(60),
  size: z.enum(SIZES).nullish(),
  crust: z.enum(CRUSTS).nullish(),
  extraToppings: z.array(z.string().max(40)).max(12).optional(),
  quantity: z.number().int().min(1).max(20),
  notes: z.string().max(300).nullish(),
});
const quoteBody = z.object({ lines: z.array(cartLine).min(1).max(25) });
const orderBody = z.object({
  customerName: z.string().min(1).max(60),
  phone: z.string().max(30).nullish(),
  notes: z.string().max(300).nullish(),
  lines: z.array(cartLine).min(1).max(25),
  idempotencyKey: z.string().min(8).max(120),
  smsOptIn: z.boolean().optional(),
});
const statusBody = z.object({
  status: z.enum(ORDER_STATUSES),
  reason: z.string().max(200).nullish(),
  expectedVersion: z.number().int().optional(),
});
const configBody = z.object({
  workers: z.number().int().min(0).max(12).optional(),
  ovenSlots: z.number().int().min(0).max(24).optional(),
  finishMin: z.number().min(0).max(10).optional(),
  promiseBufferMin: z.number().min(0).max(15).optional(),
});

class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(400, "Invalid request.", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  }
  return r.data;
}

/** Open a Server-Sent Events stream; returns a send function and registers cleanup. */
function openStream(req: FastifyRequest, reply: FastifyReply, onClose: () => void) {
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

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { service, phone, auth } = deps;
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 64 * 1024, trustProxy: false });
  await app.register(cookie);

  const orderLimiter = new RateLimiter(deps.ordersPer10Min ?? 30, 10 * 60_000);
  const quoteLimiter = new RateLimiter(240, 60_000);
  const loginLimiter = new RateLimiter(10, 10 * 60_000);
  const callLimiter = new RateLimiter(20, 10 * 60_000);
  const turnLimiter = new RateLimiter(60, 60_000);
  const limit = (limiter: RateLimiter, req: FastifyRequest) => {
    if (!limiter.hit(req.ip)) throw new HttpError(429, "Too many requests. Please wait a moment and try again.");
  };

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Permissions-Policy", "microphone=(self), camera=()");
    if (deps.staticDir) {
      reply.header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError || err instanceof ServiceError || err instanceof PhoneError) {
      const details = err instanceof PhoneError ? undefined : err.details;
      return reply.status(err.status).send({ error: err.message, details });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: (err as Error).message });
    req.log.error(err);
    console.error("[api] unhandled error:", err);
    return reply.status(500).send({ error: "Something went wrong on our side. Please try again." });
  });

  const requireKitchen = async (req: FastifyRequest) => {
    if (!auth.verify(req.cookies[auth.cookieName])) throw new HttpError(401, "Kitchen sign-in required.");
  };

  // ---------- public ----------

  app.get("/api/health", async () => ({ ok: true, phoneAgent: phone.available, kitchenPinConfigured: auth.configured }));

  app.get("/api/menu", async () => service.getMenu());

  app.post("/api/quote", async (req) => {
    limit(quoteLimiter, req);
    const body = parse(quoteBody, req.body);
    return service.quote(body.lines);
  });

  app.post("/api/orders", async (req, reply) => {
    limit(orderLimiter, req);
    const body = parse(orderBody, req.body);
    const res = service.createOrder({ ...body, source: "web" });
    return reply.status(res.created ? 201 : 200).send(res);
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>("/api/orders/:id", async (req) => {
    const order = service.getPublicOrder(req.params.id, req.query.token ?? "");
    if (!order) throw new HttpError(404, "Order not found.");
    return order;
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>("/api/orders/:id/stream", async (req, reply) => {
    const token = req.query.token ?? "";
    const first = service.getPublicOrder(req.params.id, token);
    if (!first) throw new HttpError(404, "Order not found.");
    let last = JSON.stringify(first);
    const onChange = (ids: string[]) => {
      if (ids.length && !ids.includes(req.params.id)) return;
      const next = service.getPublicOrder(req.params.id, token);
      if (!next) return;
      const json = JSON.stringify(next);
      if (json !== last) {
        last = json;
        send("order", next);
      }
    };
    const send = openStream(req, reply, () => service.events.off("changed", onChange));
    service.events.on("changed", onChange);
    send("order", first);
  });

  // ---------- kitchen ----------

  app.get("/api/kitchen/session", async (req) => ({
    signedIn: auth.verify(req.cookies[auth.cookieName]),
    pinConfigured: auth.configured,
  }));

  app.post("/api/kitchen/login", async (req, reply) => {
    limit(loginLimiter, req);
    const { pin } = parse(z.object({ pin: z.string().min(1).max(32) }), req.body);
    if (!auth.configured) throw new HttpError(503, "Kitchen PIN is not configured on the server (set KITCHEN_PIN).");
    const token = auth.login(pin);
    if (!token) {
      console.warn(`[kitchen] failed sign-in from ${req.ip}`);
      throw new HttpError(401, "Wrong PIN.");
    }
    reply.setCookie(auth.cookieName, token, {
      httpOnly: true, sameSite: "strict", secure: !!deps.secureCookies, path: "/api", maxAge: 12 * 60 * 60,
    });
    return { signedIn: true };
  });

  app.post("/api/kitchen/logout", async (_req, reply) => {
    reply.clearCookie(auth.cookieName, { path: "/api" });
    return { signedIn: false };
  });

  app.get("/api/kitchen/board", { preHandler: requireKitchen }, async () => service.getBoard());

  app.get("/api/kitchen/stream", { preHandler: requireKitchen }, async (req, reply) => {
    let timer: NodeJS.Timeout | null = null;
    const onChange = () => {
      if (timer) return; // coalesce bursts of changes into one push
      timer = setTimeout(() => {
        timer = null;
        send("board", service.getBoard());
      }, 120);
    };
    const send = openStream(req, reply, () => {
      service.events.off("changed", onChange);
      if (timer) clearTimeout(timer);
    });
    service.events.on("changed", onChange);
    send("board", service.getBoard());
  });

  app.post<{ Params: { id: string } }>("/api/kitchen/orders/:id/status", { preHandler: requireKitchen }, async (req) => {
    const body = parse(statusBody, req.body);
    return service.transition(req.params.id, body.status, { actor: "kitchen", reason: body.reason, expectedVersion: body.expectedVersion });
  });

  app.put("/api/kitchen/config", { preHandler: requireKitchen }, async (req) => {
    const body = parse(configBody, req.body);
    return service.setKitchenConfig(body);
  });

  // ---------- phone simulator (browser voice client) ----------

  app.post("/api/phone/calls", async (req) => {
    limit(callLimiter, req);
    const { callerNumber } = parse(z.object({ callerNumber: z.string().max(30).nullish() }), req.body ?? {});
    let normalized: string | null = null;
    if (callerNumber) {
      const digits = callerNumber.replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15) normalized = callerNumber;
    }
    return phone.startCall(normalized);
  });

  app.post<{ Params: { id: string } }>("/api/phone/calls/:id/turn", async (req) => {
    limit(turnLimiter, req);
    const { text } = parse(z.object({ text: z.string().min(1).max(600) }), req.body);
    return phone.turn(req.params.id, text);
  });

  app.post<{ Params: { id: string } }>("/api/phone/calls/:id/hangup", async (req) => phone.hangup(req.params.id));

  // ---------- built frontend ----------

  if (deps.staticDir && fs.existsSync(path.join(deps.staticDir, "index.html"))) {
    await app.register(fastifyStatic, { root: path.resolve(deps.staticDir), wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.status(404).send({ error: "Not found." });
      return reply.type("text/html").sendFile("index.html");
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: "Not found." }));
  }

  return app;
}
