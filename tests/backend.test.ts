import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../server/db";
import { OrderService } from "../server/orders";
import { PhoneAgent, isClearConfirmation } from "../server/phone/agent";
import { KitchenAuth } from "../server/security";
import { buildApp } from "../server/app";
import { MIN } from "../shared/scheduler";
import type { CartLineInput } from "../shared/pricing";

const T0 = Date.UTC(2026, 11, 4, 23, 0, 0);
let now = T0;
const clock = () => now;

function setup() {
  now = T0;
  const db = openDb(":memory:");
  const service = new OrderService(db, clock);
  const phone = new PhoneAgent(service, { client: null, timeZone: "UTC" });
  const auth = new KitchenAuth("4321", "test-secret");
  return { db, service, phone, auth };
}

const largePep: CartLineInput = { itemId: "pepperoni", size: "large", quantity: 1 };
let keyN = 0;
const key = () => `test-key-${++keyN}-${Math.random().toString(36).slice(2)}`;

describe("order service", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it("creates a website order with server-side prices, a promise and history", () => {
    const res = ctx.service.createOrder({ source: "web", customerName: "Ana", phone: "(555) 010-2030", lines: [largePep, { itemId: "soda_can", quantity: 2 }], idempotencyKey: key() });
    expect(res.created).toBe(true);
    expect(res.order.number).toBe(101);
    expect(res.order.status).toBe("scheduled");
    expect(res.order.subtotalCents).toBe(1900 + 2 * 199);
    expect(res.order.taxCents).toBe(Math.round(2298 * 0.06625));
    expect(res.order.promisedAt).toBeGreaterThan(T0);
    expect(res.quote.waitMin).toBe(Math.round((res.order.promisedAt! - T0) / MIN));
    const events = ctx.db.prepare("SELECT type, from_status, to_status FROM order_events WHERE order_id = ? ORDER BY id").all(res.order.id);
    expect(events.map((e) => (e as { to_status: string }).to_status)).toEqual(["confirmed", "scheduled"]);
    const customer = ctx.db.prepare("SELECT phone, sms_opt_in FROM customers").get() as { phone: string; sms_opt_in: number };
    expect(customer).toEqual({ phone: "+15550102030", sms_opt_in: 0 }); // no consent given = no promos
  });

  it("rejects invalid items, sizes and crusts with clear reasons", () => {
    expect(() => ctx.service.createOrder({ source: "web", customerName: "A", lines: [{ itemId: "calzone", quantity: 1 }], idempotencyKey: key() })).toThrow(/not valid/);
    const q = ctx.service.quote([{ itemId: "cheese", size: "large", crust: "gluten_free", quantity: 1 }]);
    expect(q.ok).toBe(false);
    expect(!q.ok && q.errors[0]).toMatch(/Gluten-free crust only comes in Small/);
    const q2 = ctx.service.quote([{ itemId: "pepperoni", size: "large", extraToppings: ["pepperoni"], quantity: 1 }]);
    expect(!q2.ok && q2.errors[0]).toMatch(/already come/);
  });

  it("prevents duplicate submissions with idempotency keys", () => {
    const k = key();
    const a = ctx.service.createOrder({ source: "web", customerName: "Bo", lines: [largePep], idempotencyKey: k });
    const b = ctx.service.createOrder({ source: "web", customerName: "Bo", lines: [largePep], idempotencyKey: k });
    expect(b.created).toBe(false);
    expect(b.order.id).toBe(a.order.id);
    expect(() => ctx.service.createOrder({ source: "web", customerName: "Bo", lines: [{ ...largePep, quantity: 2 }], idempotencyKey: k })).toThrow(/different details/);
    expect((ctx.db.prepare("SELECT COUNT(*) n FROM orders").get() as { n: number }).n).toBe(1);
  });

  it("enforces the status lifecycle and is safe against double taps", () => {
    const { order } = ctx.service.createOrder({ source: "web", customerName: "Cy", lines: [largePep], idempotencyKey: key() });
    expect(() => ctx.service.transition(order.id, "ready")).toThrow(/can't move to ready/);
    expect(ctx.service.transition(order.id, "preparing").changed).toBe(true);
    expect(ctx.service.transition(order.id, "preparing").changed).toBe(false); // double tap
    expect(() => ctx.service.transition(order.id, "ready")).toThrow(/mark it baking first/);
    now += 4 * MIN;
    ctx.service.transition(order.id, "baking");
    now += 10 * MIN;
    ctx.service.transition(order.id, "ready");
    ctx.service.transition(order.id, "completed");
    const row = ctx.db.prepare("SELECT status, actual_prep_min, started_at, ready_at FROM orders WHERE id = ?").get(order.id) as Record<string, number | string>;
    expect(row.status).toBe("completed");
    expect(row.actual_prep_min).toBe(4);
    expect(() => ctx.service.transition(order.id, "cancelled")).toThrow(/completed/);
  });

  it("rejects a stale update from another screen", () => {
    const { order } = ctx.service.createOrder({ source: "web", customerName: "Di", lines: [largePep], idempotencyKey: key() });
    ctx.service.transition(order.id, "preparing", { expectedVersion: 1 });
    expect(() => ctx.service.transition(order.id, "baking", { expectedVersion: 1 })).toThrow(/another screen/);
  });

  it("orders without oven items go straight from preparing to ready", () => {
    const { order } = ctx.service.createOrder({ source: "web", customerName: "Ed", lines: [{ itemId: "caesar_salad", quantity: 1 }], idempotencyKey: key() });
    ctx.service.transition(order.id, "preparing");
    expect(ctx.service.transition(order.id, "ready").order.status).toBe("ready");
  });

  it("revises the customer's ready time only for meaningful slips, and records it", () => {
    const { order, token } = ctx.service.createOrder({ source: "web", customerName: "Fi", lines: [largePep], idempotencyKey: key() });
    ctx.service.transition(order.id, "preparing");
    const promised = order.promisedAt!;
    now += 4 * MIN; // planned prep ~3 min; 1 min over, still within the buffer
    ctx.service.recompute();
    expect(ctx.service.getPublicOrder(order.id, token)!.quotedAt).toBe(promised);
    now += 6 * MIN; // badly delayed: still not in the oven after 10 minutes
    ctx.service.recompute();
    const after = ctx.service.getPublicOrder(order.id, token)!;
    expect(after.quotedAt!).toBeGreaterThanOrEqual(promised + 3 * MIN);
    expect(after.promisedAt).toBe(promised); // original promise kept for reporting
    expect(after.etaRevisions).toHaveLength(1);
  });

  it("cancelling an order gives later orders an earlier plan", () => {
    ctx.service.setKitchenConfig({ workers: 1 });
    const a = ctx.service.createOrder({ source: "web", customerName: "A", lines: [{ itemId: "supreme", size: "xlarge", quantity: 4 }], idempotencyKey: key() });
    const b = ctx.service.createOrder({ source: "web", customerName: "B", lines: [largePep], idempotencyKey: key() });
    const before = ctx.service.getBoard().active.find((o) => o.id === b.order.id)!.plan!.readyAt;
    ctx.service.transition(a.order.id, "cancelled", { reason: "customer called" });
    const after = ctx.service.getBoard().active.find((o) => o.id === b.order.id)!.plan!.readyAt;
    expect(after).toBeLessThan(before);
  });

  it("more cooks means shorter quotes; no cooks means no promise", () => {
    for (let i = 0; i < 6; i++) ctx.service.createOrder({ source: "web", customerName: `P${i}`, lines: [{ itemId: "meat_lovers", size: "large", quantity: 2 }], idempotencyKey: key() });
    ctx.service.setKitchenConfig({ workers: 1 });
    const slow = ctx.service.quote([largePep]);
    ctx.service.setKitchenConfig({ workers: 3 });
    const fast = ctx.service.quote([largePep]);
    expect(slow.ok && slow.quote.ok && fast.ok && fast.quote.ok).toBe(true);
    if (slow.ok && slow.quote.ok && fast.ok && fast.quote.ok) expect(fast.quote.waitMin).toBeLessThan(slow.quote.waitMin);
    ctx.service.setKitchenConfig({ workers: 0 });
    const none = ctx.service.quote([largePep]);
    expect(none.ok && none.quote.ok).toBe(false);
    expect(() => ctx.service.createOrder({ source: "web", customerName: "Z", lines: [largePep], idempotencyKey: key() })).toThrow(/No cooks/);
  });

  it("learns kitchen pace from actual prep times", () => {
    for (let i = 0; i < 3; i++) {
      const { order } = ctx.service.createOrder({ source: "web", customerName: `S${i}`, lines: [largePep], idempotencyKey: key() });
      ctx.service.transition(order.id, "preparing");
      now += 6 * MIN; // planned 3.3 min → running slow
      ctx.service.transition(order.id, "baking");
    }
    expect(ctx.service.pace().factor).toBe(1.5); // clamped
    expect(ctx.service.pace().samples).toBe(3);
  });
});

describe("phone agent tools (server-enforced rules, no model needed)", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  const draft = (name: string | null = "Gus") => ({
    customer_name: name,
    order_notes: null,
    items: [{ menu_item_id: "pepperoni", size: "large", crust: null, extra_toppings: ["mushrooms"], quantity: 1, notes: "well done" }],
  });

  it("recognises clear confirmations only", () => {
    for (const yes of ["Yes", "yeah that's right", "Yep, sounds good", "correct", "perfect thanks"]) expect(isClearConfirmation(yes)).toBe(true);
    for (const no of ["no", "wait, change it to medium", "actually add wings", "hmm", "not quite"]) expect(isClearConfirmation(no)).toBe(false);
  });

  it("prices drafts on the server and reports invalid items", () => {
    const s = ctx.phone._testSession("+15550001111");
    const ok = ctx.phone.runTool(s, "update_order", draft()) as { ok: boolean; total_with_tax: string };
    expect(ok.ok).toBe(true);
    expect(ok.total_with_tax).toBe("$22.39"); // $19.00 + $2.00 topping = $21.00, + $1.39 tax
    const bad = ctx.phone.runTool(s, "update_order", { ...draft(), items: [{ ...draft().items[0], size: null }] }) as { ok: boolean; problems: string[] };
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]).toMatch(/choose a size/);
  });

  it("gives the same wait time the website gets", () => {
    ctx.service.createOrder({ source: "web", customerName: "Web", lines: [{ itemId: "supreme", size: "large", quantity: 3 }], idempotencyKey: key() });
    const s = ctx.phone._testSession();
    ctx.phone.runTool(s, "update_order", draft());
    const phoneQuote = ctx.phone.runTool(s, "get_wait_time", {}) as { ready_in_minutes: number };
    const webQuote = ctx.service.quote([{ itemId: "pepperoni", size: "large", extraToppings: ["mushrooms"], quantity: 1, notes: "well done" }]);
    expect(webQuote.ok && webQuote.quote.ok && webQuote.quote.waitMin).toBe(phoneQuote.ready_in_minutes);
  });

  it("will not place an order without a fresh, clear confirmation", () => {
    const s = ctx.phone._testSession("+15550001111");
    s.turn = 1;
    s.lastUserText = "a large pepperoni with mushrooms, well done";
    const d = ctx.phone.runTool(s, "update_order", draft()) as { draft_version: number };
    // Same turn as the change → refused.
    expect((ctx.phone.runTool(s, "place_order", { draft_version: d.draft_version }) as { ok: boolean }).ok).toBe(false);
    // Next turn, caller hesitates → refused.
    s.turn = 2;
    s.lastUserText = "hmm, actually wait";
    expect((ctx.phone.runTool(s, "place_order", { draft_version: d.draft_version }) as { ok: boolean }).ok).toBe(false);
    // Caller says yes, but a stale version → refused.
    s.turn = 3;
    s.lastUserText = "yes that's right";
    expect((ctx.phone.runTool(s, "place_order", { draft_version: 0 }) as { ok: boolean }).ok).toBe(false);
    expect((ctx.db.prepare("SELECT COUNT(*) n FROM orders").get() as { n: number }).n).toBe(0);
    // Correct version + clear yes → placed, once.
    const placed = ctx.phone.runTool(s, "place_order", { draft_version: d.draft_version }) as { ok: boolean; order_number: number };
    expect(placed.ok).toBe(true);
    const again = ctx.phone.runTool(s, "place_order", { draft_version: d.draft_version }) as { already_placed: boolean; order_number: number };
    expect(again.already_placed).toBe(true);
    expect(again.order_number).toBe(placed.order_number);
    const rows = ctx.db.prepare("SELECT source, phone, customer_name, status FROM orders").all();
    expect(rows).toEqual([{ source: "phone", phone: "+15550001111", customer_name: "Gus", status: "scheduled" }]);
    // The order is in the same kitchen queue as website orders.
    expect(ctx.service.getBoard().active.map((o) => o.number)).toEqual([placed.order_number]);
  });

  it("requires a name before placing", () => {
    const s = ctx.phone._testSession();
    const d = ctx.phone.runTool(s, "update_order", draft(null)) as { draft_version: number; missing: string[] };
    expect(d.missing).toEqual(["customer first name"]);
    s.turn = 1;
    s.lastUserText = "yes";
    expect((ctx.phone.runTool(s, "place_order", { draft_version: d.draft_version }) as { error: string }).error).toMatch(/first name/);
  });

  it("reports clearly when the AI receptionist is not configured", () => {
    expect(() => ctx.phone.startCall(null)).toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe("HTTP API", () => {
  async function app(ordersPer10Min?: number) {
    const ctx = setup();
    const server = await buildApp({ service: ctx.service, phone: ctx.phone, auth: ctx.auth, ordersPer10Min });
    return { ...ctx, server };
  }

  it("handles many simultaneous website orders without duplicates or lost orders", async () => {
    const { server, db } = await app(100);
    const body = (k: string) => ({ customerName: "Rush", lines: [largePep], idempotencyKey: k });
    const keys = Array.from({ length: 10 }, (_, i) => `rush-key-${i}`);
    // 10 different customers + 5 retries of the first one, all at once.
    const results = await Promise.all([
      ...keys.map((k) => server.inject({ method: "POST", url: "/api/orders", payload: body(k) })),
      ...Array.from({ length: 5 }, () => server.inject({ method: "POST", url: "/api/orders", payload: body(keys[0]) })),
    ]);
    expect(results.every((r) => r.statusCode === 201 || r.statusCode === 200)).toBe(true);
    const rows = db.prepare("SELECT number FROM orders ORDER BY number").all() as { number: number }[];
    expect(rows.map((r) => r.number)).toEqual(Array.from({ length: 10 }, (_, i) => 101 + i));
  });

  it("rate-limits order spam from one address", async () => {
    const { server } = await app(3);
    const codes = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await server.inject({ method: "POST", url: "/api/orders", payload: { customerName: "S", lines: [largePep], idempotencyKey: `spam-key-${i}` } })).statusCode);
    }
    expect(codes).toEqual([201, 201, 201, 429, 429]);
  });

  it("rejects client-supplied prices and malformed input", async () => {
    const { server } = await app();
    const r = await server.inject({
      method: "POST", url: "/api/orders",
      payload: { customerName: "X", lines: [{ ...largePep, unitPriceCents: 1 }], idempotencyKey: "abcdefgh1", totalCents: 1 },
    });
    // Unknown fields are ignored; the server computes its own price.
    expect(r.statusCode).toBe(201);
    expect(r.json().order.subtotalCents).toBe(1900);
    const bad = await server.inject({ method: "POST", url: "/api/orders", payload: { customerName: "", lines: [], idempotencyKey: "x" } });
    expect(bad.statusCode).toBe(400);
  });

  it("only shows an order to someone with its token", async () => {
    const { server } = await app();
    const created = (await server.inject({ method: "POST", url: "/api/orders", payload: { customerName: "T", lines: [largePep], idempotencyKey: "token-test-1" } })).json();
    expect((await server.inject({ url: `/api/orders/${created.order.id}?token=${created.token}` })).statusCode).toBe(200);
    expect((await server.inject({ url: `/api/orders/${created.order.id}?token=wrong` })).statusCode).toBe(404);
    expect((await server.inject({ url: `/api/orders/${created.order.id}` })).statusCode).toBe(404);
  });

  it("protects kitchen controls behind the PIN", async () => {
    const { server } = await app();
    expect((await server.inject({ url: "/api/kitchen/board" })).statusCode).toBe(401);
    expect((await server.inject({ method: "PUT", url: "/api/kitchen/config", payload: { workers: 9 } })).statusCode).toBe(401);
    expect((await server.inject({ method: "POST", url: "/api/kitchen/login", payload: { pin: "0000" } })).statusCode).toBe(401);
    const login = await server.inject({ method: "POST", url: "/api/kitchen/login", payload: { pin: "4321" } });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies.find((c) => c.name === "kds_session")!;
    expect(cookie.httpOnly).toBe(true);
    const board = await server.inject({ url: "/api/kitchen/board", cookies: { kds_session: cookie.value } });
    expect(board.statusCode).toBe(200);
    expect(board.json().config.workers).toBe(2);
    const forged = await server.inject({ url: "/api/kitchen/board", cookies: { kds_session: `${Date.now() + 1e9}.forged` } });
    expect(forged.statusCode).toBe(401);
  });

  it("returns the same quote shape the phone agent uses", async () => {
    const { server } = await app();
    const r = await server.inject({ method: "POST", url: "/api/quote", payload: { lines: [largePep] } });
    expect(r.statusCode).toBe(200);
    expect(r.json().quote).toMatchObject({ ok: true, waitMin: 17, confidence: "normal" }) // 3.3 prep + 10 bake + 1 finish + 2 buffer, rounded up;
  });
});
