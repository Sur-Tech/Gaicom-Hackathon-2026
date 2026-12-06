// Restaurant pack for signed-in staff: menu manager and the live kitchen display.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Services } from "../services";
import { getSetting, setSetting } from "../db";
import { PIZZA_STARTER_MENU, SIZES, type Menu } from "../../shared/menu";
import { localDate } from "../../shared/time";
import { ORDER_STATUSES } from "../../shared/types";
import { ctx, HttpError, openStream, parse, requireRole, requireTool } from "../http";

type P<T = object> = { Params: { bid: string } & T };

const cents = z.number().int().min(0).max(1_000_000);

export function restaurantRoutes(app: FastifyInstance, s: Services) {
  // ---------- menu manager ----------

  app.get("/api/b/:bid/menu", async (req) => {
    requireTool(s, req, "menu", "online_ordering");
    const bid = ctx(req).business.id;
    const today = localDate(s.clock(), ctx(req).business.timezone);
    const specials = Object.entries(getSetting<Record<string, { itemIds: string[]; note: string | null }>>(s.db, bid, "specials") ?? {})
      .filter(([d]) => d >= today).sort(([x], [y]) => x.localeCompare(y)).map(([date, v]) => ({ date, itemIds: v.itemIds, note: v.note }));
    return { menu: getSetting<Menu>(s.db, bid, "menu") ?? null, template: PIZZA_STARTER_MENU.items.length, specials, today };
  });

  app.post("/api/b/:bid/menu/template", async (req) => {
    requireTool(s, req, "menu");
    requireRole(req, "manager");
    const { replace } = parse(z.object({ replace: z.boolean().optional() }), req.body);
    const bid = ctx(req).business.id;
    if (getSetting(s.db, bid, "menu") && !replace) throw new HttpError(409, "You already have a menu. Confirm to replace it with the template.");
    setSetting(s.db, bid, "menu", { ...PIZZA_STARTER_MENU, restaurant: ctx(req).business.name });
    s.orders(bid).invalidateMenu();
    s.platform.logActivity(bid, ctx(req).user.name, "menu", "Loaded the pizzeria starter menu");
    return { menu: getSetting<Menu>(s.db, bid, "menu") };
  });

  app.put<P<{ itemId: string }>>("/api/b/:bid/menu/items/:itemId", async (req) => {
    requireTool(s, req, "menu");
    requireRole(req, "manager");
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(80).optional(),
        description: z.string().max(300).optional(),
        available: z.boolean().optional(),
        priceCents: z.union([cents, z.object(Object.fromEntries(SIZES.map((sz) => [sz, cents])) as Record<(typeof SIZES)[number], typeof cents>)]).optional(),
      }),
      req.body,
    );
    const bid = ctx(req).business.id;
    const menu = getSetting<Menu>(s.db, bid, "menu");
    if (!menu) throw new HttpError(404, "Set up a menu first.");
    const item = menu.items.find((i) => i.id === req.params.itemId);
    if (!item) throw new HttpError(404, "Menu item not found.");
    if (body.name !== undefined) item.name = body.name;
    if (body.description !== undefined) item.description = body.description;
    if (body.available !== undefined) item.available = body.available;
    if (body.priceCents !== undefined) {
      if (item.kind === "pizza") {
        if (typeof body.priceCents === "number") throw new HttpError(400, "Pizzas need a price for each size.");
        item.priceCents = body.priceCents;
      } else {
        if (typeof body.priceCents !== "number") throw new HttpError(400, "This item has a single price.");
        item.priceCents = body.priceCents;
      }
    }
    setSetting(s.db, bid, "menu", menu);
    s.orders(bid).invalidateMenu();
    return item;
  });

  // ---------- kitchen display ----------

  app.get("/api/b/:bid/kitchen/board", async (req) => {
    requireTool(s, req, "kitchen_display");
    s.orders(ctx(req).business.id).getMenu(); // clear message if no menu yet
    return s.orders(ctx(req).business.id).getBoard();
  });

  app.get("/api/b/:bid/kitchen/stream", async (req, reply) => {
    requireTool(s, req, "kitchen_display");
    const bid = ctx(req).business.id;
    const orders = s.orders(bid);
    orders.getMenu();
    let timer: NodeJS.Timeout | null = null;
    const onChange = (changedBid: string) => {
      if (changedBid !== bid || timer) return; // other businesses never leak in; coalesce bursts
      timer = setTimeout(() => {
        timer = null;
        send("board", orders.getBoard());
      }, 120);
    };
    const send = openStream(req, reply, () => {
      s.events.off("orders", onChange);
      if (timer) clearTimeout(timer);
    });
    s.events.on("orders", onChange);
    send("board", orders.getBoard());
  });

  app.post<P<{ id: string }>>("/api/b/:bid/kitchen/orders/:id/status", async (req) => {
    requireTool(s, req, "kitchen_display");
    const body = parse(z.object({ status: z.enum(ORDER_STATUSES), reason: z.string().max(200).nullish(), expectedVersion: z.number().int().optional() }), req.body);
    return s.orders(ctx(req).business.id).transition(req.params.id, body.status, { actor: ctx(req).user.name, reason: body.reason, expectedVersion: body.expectedVersion });
  });

  app.put("/api/b/:bid/kitchen/config", async (req) => {
    requireTool(s, req, "kitchen_display");
    requireRole(req, "manager");
    const body = parse(
      z.object({ workers: z.number().int().min(0).max(12), ovenSlots: z.number().int().min(0).max(24), finishMin: z.number().min(0).max(10), promiseBufferMin: z.number().min(0).max(15) }).partial(),
      req.body,
    );
    return s.orders(ctx(req).business.id).setKitchenConfig(body);
  });
}
