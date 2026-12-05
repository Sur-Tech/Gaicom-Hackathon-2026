// Builds the HTTP server: security headers, sessions, tenant isolation for /api/b/:bid,
// the route modules, error handling, and (in production) the built frontend.
import path from "node:path";
import fs from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import type { Services } from "./services";
import { CustomerAgent, AgentError } from "./ai/customerAgent";
import { Assistant } from "./ai/assistant";
import { ServiceError } from "./restaurant/orders";
import { PlatformError } from "./platform";
import { AuthError } from "./auth";
import { AIRequestError, AIUnavailableError } from "./ai/client";
import { MAX_UPLOAD_BYTES } from "./documents";
import { HttpError, makeAuthHooks } from "./http";
import { accountRoutes } from "./routes/account";
import { workspaceRoutes } from "./routes/workspace";
import { restaurantRoutes } from "./routes/restaurant";
import { publicRoutes } from "./routes/public";

export interface AppDeps {
  services: Services;
  /** Serve the built frontend from this folder (production). */
  staticDir?: string | null;
  secureCookies?: boolean;
  logger?: boolean;
  /** Website orders allowed per IP per 10 minutes. */
  ordersPer10Min?: number;
}

export interface BuiltApp {
  app: FastifyInstance;
  agent: CustomerAgent;
  assistant: Assistant;
}

const KNOWN_ERRORS = [HttpError, ServiceError, PlatformError, AuthError, AgentError, AIUnavailableError, AIRequestError];

export async function buildApp(deps: AppDeps): Promise<BuiltApp> {
  const s = deps.services;
  const agent = new CustomerAgent(s);
  const assistant = new Assistant(s);
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 512 * 1024, trustProxy: false });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 1000 } });

  app.decorateRequest("user", null);
  app.decorateRequest("biz", null);
  const { loadUser, loadBusiness } = makeAuthHooks(s);

  app.addHook("onRequest", async (req) => {
    // CSRF defence in depth (session cookie is SameSite=Lax): state-changing API calls
    // from a browser must come from this site.
    if (req.url.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && req.headers.host) {
        let originHost: string | null = null;
        try {
          originHost = new URL(origin).host;
        } catch {
          /* "null" (sandboxed pages, file://) or garbage: not this site */
        }
        if (originHost !== req.headers.host) throw new HttpError(403, "Cross-site request blocked.");
      }
    }
    if (req.url.startsWith("/api/")) await loadUser(req);
  });
  app.addHook("preHandler", async (req) => {
    if (req.routeOptions.url?.startsWith("/api/b/:bid")) await loadBusiness(req);
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Permissions-Policy", "microphone=(self), camera=()");
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (deps.staticDir && !reply.getHeader("Content-Security-Policy")) {
      reply.header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (KNOWN_ERRORS.some((E) => err instanceof E)) {
      const e = err as Error & { status: number; details?: unknown };
      return reply.status(e.status).send({ error: e.message, details: e.details });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      const msg = status === 413 ? "That upload is too large (10 MB max)." : (err as Error).message;
      return reply.status(status).send({ error: msg });
    }
    req.log.error(err);
    console.error("[api] unhandled error:", err);
    return reply.status(500).send({ error: "Something went wrong on our side. Please try again." });
  });

  app.get("/api/health", async () => ({ ok: true, aiAvailable: s.ai.available }));

  accountRoutes(app, s, assistant, { secureCookies: !!deps.secureCookies });
  workspaceRoutes(app, s);
  restaurantRoutes(app, s);
  publicRoutes(app, s, agent, { ordersPer10Min: deps.ordersPer10Min ?? 30 });

  if (deps.staticDir && fs.existsSync(path.join(deps.staticDir, "index.html"))) {
    await app.register(fastifyStatic, { root: path.resolve(deps.staticDir), wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.status(404).send({ error: "Not found." });
      return reply.type("text/html").sendFile("index.html");
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: "Not found." }));
  }

  return { app, agent, assistant };
}
