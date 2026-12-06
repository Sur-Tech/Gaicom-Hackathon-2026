// Builds the HTTP server: security headers, sessions, tenant isolation for /api/b/:bid,
// the route modules, error handling, and (in production) the built frontend.
import path from "node:path";
import fs from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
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
import { GoogleSignIn, type GoogleConfig } from "./googleAuth";
import type { CloudHooks } from "./cloudSync";

export interface AppDeps {
  services: Services;
  /** Serve the built frontend from this folder (production). */
  staticDir?: string | null;
  secureCookies?: boolean;
  /** "Sign in with Google" settings (from .env); null or missing turns it off. */
  google?: GoogleConfig | null;
  /** Tests only: stands in for the network calls to Google. */
  googleFetch?: typeof fetch;
  logger?: boolean;
  /** Where visitors open the site, for links in emails (password reset). Default http://localhost:5173. */
  appUrl?: string;
  /** Website orders allowed per IP per 10 minutes. */
  ordersPer10Min?: number;
  /**
   * Behind a reverse proxy, which proxies to believe about the visitor's real address
   * (X-Forwarded-For): a hop count or a list of proxy addresses/CIDRs. Without it every
   * visitor looks like the proxy, so all per-address rate limits are shared by everyone.
   */
  trustProxy?: number | string[] | false;
  /** Serverless hosting: load businesses from durable storage before a request, save them after a change. */
  cloud?: CloudHooks | null;
}

/** Parse TRUST_PROXY: "1" (hops), "10.0.0.0/8,127.0.0.1" (proxy addresses), or empty for none. */
export function parseTrustProxy(value: string | undefined): number | string[] | false {
  const v = (value ?? "").trim().toLowerCase();
  if (!v || v === "false" || v === "0") return false;
  // "true" would trust a forwarded header that any client can forge; treat it as one proxy hop.
  if (v === "true") return 1;
  if (/^\d+$/.test(v)) return Number(v);
  return v.split(",").map((x) => x.trim()).filter(Boolean);
}

/** Fastify's form of the setting: a hop count becomes "trust the nearest N addresses". */
function trustProxyOption(t: AppDeps["trustProxy"]): false | string[] | ((address: string, hop: number) => boolean) {
  if (typeof t === "number") return t > 0 ? (_address, hop) => hop < t : false;
  return t ?? false;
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
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 512 * 1024, trustProxy: trustProxyOption(deps.trustProxy) });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 1000 } });

  // Twilio posts call progress as a plain HTML form.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 64 * 1024 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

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
    if (deps.cloud) await deps.cloud.beforeRequest(req);
    if (req.url.startsWith("/api/")) await loadUser(req);
  });
  app.addHook("preHandler", async (req) => {
    if (deps.cloud) {
      const cloud = deps.cloud;
      // A streamed reply skips onSend, so the route saves to cloud storage itself with this.
      (req as typeof req & { saveCloud?: () => Promise<void> }).saveCloud = () => cloud.afterChange(req, { statusCode: 200, getHeader: () => undefined } as never, null);
      await cloud.beforeHandler(req);
    }
    // Provider webhooks (Twilio) aren't signed-in people: they prove themselves with a signature.
    if (req.routeOptions.url?.startsWith("/api/b/:bid") && !req.routeOptions.url.startsWith("/api/b/:bid/hooks/")) {
      await loadBusiness(req);
      // Regular pickup orders that came due go to the kitchen now (the business was just loaded
      // fresh, and a placed order marks the request so cloud storage saves it, even on a GET).
      const bid = (req.params as { bid?: string }).bid;
      if (bid) {
        try {
          if (s.standing.placeDue(bid).length) (req as typeof req & { standingPlaced?: boolean }).standingPlaced = true;
        } catch (err) {
          console.error("[standing] placing regular orders failed:", err);
        }
      }
    }
  });
  if (deps.cloud) {
    const cloud = deps.cloud;
    app.addHook("onSend", async (req, reply, payload) => {
      await cloud.afterChange(req, reply, payload);
      return payload;
    });
  }

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Permissions-Policy", "microphone=(self), camera=()");
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (deps.staticDir && !reply.getHeader("Content-Security-Policy")) {
      reply.header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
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

  const google = deps.google ? new GoogleSignIn(deps.google, deps.googleFetch ?? fetch, s.clock) : null;
  accountRoutes(app, s, assistant, { secureCookies: !!deps.secureCookies, google, appUrl: (deps.appUrl ?? "http://localhost:5173").replace(/\/+$/, ""), beforeAccount: deps.cloud ? (email) => deps.cloud!.ensureEmail(email) : undefined });
  workspaceRoutes(app, s);
  restaurantRoutes(app, s);
  publicRoutes(app, s, agent, { ordersPer10Min: deps.ordersPer10Min ?? 30 });

  if (deps.staticDir && fs.existsSync(path.join(deps.staticDir, "index.html"))) {
    // Loaded only when this server serves the built pages itself (not on Vercel, whose
    // module loader can't require one of its ES-module dependencies).
    const { default: fastifyStatic } = await import("@fastify/static");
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
