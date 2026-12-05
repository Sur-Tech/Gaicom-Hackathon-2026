// The public storefront for each business (/b/:slug): profile, website chat, the phone
// call simulator, and — for restaurants — online ordering and live order status.
// Only features the business has turned on respond; nothing private is exposed.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Services } from "../services";
import type { CustomerAgent } from "../ai/customerAgent";
import { CRUSTS, SIZES } from "../../shared/menu";
import { HttpError, limiter, openStream, parse } from "../http";
import type { BusinessProfile } from "../../shared/platformTypes";

type S<T = object> = { Params: { slug: string } & T };

const cartLine = z.object({
  itemId: z.string().min(1).max(60),
  size: z.enum(SIZES).nullish(),
  crust: z.enum(CRUSTS).nullish(),
  extraToppings: z.array(z.string().max(40)).max(12).optional(),
  quantity: z.number().int().min(1).max(20),
  notes: z.string().max(300).nullish(),
});

export function publicRoutes(app: FastifyInstance, s: Services, agent: CustomerAgent, opts: { ordersPer10Min: number }) {
  const orderLimit = limiter(opts.ordersPer10Min, 10 * 60_000);
  const quoteLimit = limiter(240, 60_000);
  const startLimit = limiter(20, 10 * 60_000);
  const turnLimit = limiter(60, 60_000);

  // Live order-status streams stay open, so count them: a few per visitor, a ceiling overall.
  const MAX_STREAMS_PER_IP = 6;
  const MAX_STREAMS_TOTAL = 2000;
  const openStreams = new Map<string, number>();
  let streamsTotal = 0;
  const claimStream = (ip: string): (() => void) => {
    const mine = openStreams.get(ip) ?? 0;
    if (mine >= MAX_STREAMS_PER_IP) throw new HttpError(429, "Too many order pages are open. Close some and try again.");
    if (streamsTotal >= MAX_STREAMS_TOTAL) throw new HttpError(503, "We're very busy right now. Refresh in a moment.");
    openStreams.set(ip, mine + 1);
    streamsTotal++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      streamsTotal--;
      const left = (openStreams.get(ip) ?? 1) - 1;
      if (left > 0) openStreams.set(ip, left);
      else openStreams.delete(ip);
    };
  };

  const biz = (req: FastifyRequest): BusinessProfile => {
    const b = s.platform.getBySlug(String((req.params as { slug?: string }).slug ?? "").slice(0, 60));
    if (!b) throw new HttpError(404, "We couldn't find that business.");
    return b;
  };
  const ordering = (b: BusinessProfile) => {
    if (!s.platform.isEnabled(b.id, "online_ordering") || !s.platform.isEnabled(b.id, "kitchen_display")) {
      throw new HttpError(404, `${b.name} doesn't take online orders here.`);
    }
    return s.orders(b.id);
  };

  app.get<S>("/api/public/:slug", async (req) => {
    const b = biz(req);
    const on = (t: string) => s.platform.isEnabled(b.id, t);
    const canOrder = on("online_ordering") && on("kitchen_display") && !!s.orders(b.id).getMenuOrNull();
    return {
      name: b.name, slug: b.slug, categories: b.categories, description: b.description, services: b.services, address: b.address, city: b.city,
      phone: b.phone, email: b.email, website: b.website, hours: b.hours, timezone: b.timezone, isDemo: b.isDemo,
      features: { chat: on("web_chat"), phone: on("ai_receptionist"), ordering: canOrder, booking: on("appointments") && (on("web_chat") || on("ai_receptionist")) },
      chatWelcome: on("web_chat") ? String(s.platform.toolConfig(b.id, "web_chat").welcome ?? "") : null,
      aiAvailable: s.ai.available,
    };
  });

  // ---------- website chat & phone call simulator ----------

  app.post<S>("/api/public/:slug/agent", async (req) => {
    startLimit(req, "agent");
    const b = biz(req);
    const body = parse(z.object({ channel: z.enum(["phone", "chat"]), callerNumber: z.string().max(30).nullish() }), req.body);
    let caller: string | null = null;
    if (body.channel === "phone" && body.callerNumber) {
      const digits = body.callerNumber.replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15) caller = body.callerNumber;
    }
    return agent.start(b.id, body.channel, caller, req.ip);
  });

  app.post<S<{ sid: string }>>("/api/public/:slug/agent/:sid/turn", async (req) => {
    turnLimit(req, "turn");
    const b = biz(req);
    const { text, resume } = parse(z.object({
      text: z.string().min(1).max(600),
      // The recent transcript, so another server instance can pick the conversation up.
      resume: z.object({
        channel: z.enum(["phone", "chat"]),
        callerNumber: z.string().max(40).nullish(),
        history: z.array(z.object({ role: z.enum(["caller", "agent"]), text: z.string().max(1500) })).max(30),
      }).nullish(),
    }), req.body);
    return agent.turn(req.params.sid, b.id, text, resume ?? null);
  });

  app.post<S<{ sid: string }>>("/api/public/:slug/agent/:sid/end", async (req) => agent.end(req.params.sid, biz(req).id));

  // ---------- restaurant ordering ----------

  app.get<S>("/api/public/:slug/menu", async (req) => ordering(biz(req)).getMenu());

  app.post<S>("/api/public/:slug/quote", async (req) => {
    quoteLimit(req, "quote");
    const { lines } = parse(z.object({ lines: z.array(cartLine).min(1).max(25) }), req.body);
    return ordering(biz(req)).quote(lines);
  });

  app.post<S>("/api/public/:slug/orders", async (req, reply) => {
    orderLimit(req, "order");
    const orders = ordering(biz(req));
    const body = parse(
      z.object({
        customerName: z.string().min(1).max(60), phone: z.string().max(30).nullish(), notes: z.string().max(300).nullish(),
        lines: z.array(cartLine).min(1).max(25), idempotencyKey: z.string().min(8).max(120), smsOptIn: z.boolean().optional(),
      }),
      req.body,
    );
    const res = orders.createOrder({ ...body, source: "web" });
    return reply.status(res.created ? 201 : 200).send(res);
  });

  app.get<S<{ id: string }> & { Querystring: { token?: string } }>("/api/public/:slug/orders/:id", async (req) => {
    const order = ordering(biz(req)).getPublicOrder(req.params.id, req.query.token ?? "");
    if (!order) throw new HttpError(404, "Order not found.");
    return order;
  });

  app.get<S<{ id: string }> & { Querystring: { token?: string } }>("/api/public/:slug/orders/:id/stream", async (req, reply) => {
    const b = biz(req);
    const orders = ordering(b);
    const token = req.query.token ?? "";
    const first = orders.getPublicOrder(req.params.id, token);
    if (!first) throw new HttpError(404, "Order not found.");
    let last = JSON.stringify(first);
    const onChange = (changedBid: string, ids: string[]) => {
      if (changedBid !== b.id || (ids.length && !ids.includes(req.params.id))) return;
      const next = orders.getPublicOrder(req.params.id, token);
      if (!next) return;
      const json = JSON.stringify(next);
      if (json !== last) {
        last = json;
        send("order", next);
      }
    };
    const release = claimStream(req.ip);
    const send = openStream(req, reply, () => {
      s.events.off("orders", onChange);
      release();
    });
    s.events.on("orders", onChange);
    send("order", first);
  });
}
