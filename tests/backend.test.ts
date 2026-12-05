// Restaurant pack: orders, kitchen scheduling, the phone agent's server-enforced rules,
// and the public ordering API — now per business.
import { beforeEach, describe, expect, it } from "vitest";
import { isClearConfirmation } from "../server/ai/customerAgent";
import { CustomerAgent } from "../server/ai/customerAgent";
import { MIN } from "../shared/scheduler";
import type { CartLineInput } from "../shared/pricing";
import { makeEnv, restaurant, scriptedClient, T0, text, type Env } from "./helpers";

const largePep: CartLineInput = { itemId: "pepperoni", size: "large", quantity: 1 };
let keyN = 0;
const key = () => `test-key-${++keyN}-${Math.random().toString(36).slice(2)}`;

async function setup() {
  const env = await makeEnv();
  const r = await restaurant(env.s);
  return { ...env, ...r, service: r.orders, db: env.s.db, bid: r.business.id };
}

describe("order service", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("creates a website order with server-side prices, a promise, history and a customer record", () => {
    const res = ctx.service.createOrder({ source: "web", customerName: "Ana", phone: "(555) 010-2030", lines: [largePep, { itemId: "soda_can", quantity: 2 }], idempotencyKey: key() });
    expect(res.created).toBe(true);
    expect(res.order.number).toBe(101);
    expect(res.order.status).toBe("scheduled");
    expect(res.order.subtotalCents).toBe(1900 + 2 * 199);
    expect(res.order.taxCents).toBe(Math.round(2298 * 0.06625));
    expect(res.order.promisedAt).toBeGreaterThan(T0);
    expect(res.quote.waitMin).toBe(Math.round((res.order.promisedAt! - T0) / MIN));
    const events = ctx.db.prepare("SELECT to_status FROM order_events WHERE order_id = ? ORDER BY id").all(res.order.id) as { to_status: string }[];
    expect(events.map((e) => e.to_status)).toEqual(["confirmed", "scheduled"]);
    const customer = ctx.db.prepare("SELECT business_id, phone, marketing_opt_in FROM customers").get();
    expect(customer).toEqual({ business_id: ctx.bid, phone: "+15550102030", marketing_opt_in: 0 }); // no consent given = no promos
  });

  it("rejects invalid items, sizes and crusts with clear reasons", () => {
    expect(() => ctx.service.createOrder({ source: "web", customerName: "A", lines: [{ itemId: "calzone", quantity: 1 }], idempotencyKey: key() })).toThrow(/not valid/);
    const q = ctx.service.quote([{ itemId: "cheese", size: "large", crust: "gluten_free", quantity: 1 }]);
    expect(!q.ok && q.errors[0]).toMatch(/Gluten-free crust only comes in Small/);
    const q2 = ctx.service.quote([{ itemId: "pepperoni", size: "large", extraToppings: ["pepperoni"], quantity: 1 }]);
    expect(!q2.ok && q2.errors[0]).toMatch(/already come/);
  });

  it("hides sold-out items from ordering", () => {
    const menu = ctx.service.getMenuOrNull()!;
    expect(menu.items.some((i) => i.id === "wings")).toBe(true);
    const full = JSON.parse((ctx.db.prepare("SELECT value FROM business_settings WHERE business_id = ? AND key = 'menu'").get(ctx.bid) as { value: string }).value);
    full.items.find((i: { id: string }) => i.id === "wings").available = false;
    ctx.db.prepare("UPDATE business_settings SET value = ? WHERE business_id = ? AND key = 'menu'").run(JSON.stringify(full), ctx.bid);
    ctx.service.invalidateMenu();
    expect(ctx.service.getMenuOrNull()!.items.some((i) => i.id === "wings")).toBe(false);
    expect(() => ctx.service.createOrder({ source: "web", customerName: "W", lines: [{ itemId: "wings", quantity: 1 }], idempotencyKey: key() })).toThrow(/not valid/);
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
    expect(ctx.service.transition(order.id, "preparing").changed).toBe(false);
    expect(() => ctx.service.transition(order.id, "ready")).toThrow(/mark it baking first/);
    ctx.advance(4 * MIN);
    ctx.service.transition(order.id, "baking");
    ctx.advance(10 * MIN);
    ctx.service.transition(order.id, "ready");
    ctx.service.transition(order.id, "completed");
    const row = ctx.db.prepare("SELECT status, actual_prep_min FROM orders WHERE id = ?").get(order.id) as Record<string, number | string>;
    expect(row).toEqual({ status: "completed", actual_prep_min: 4 });
    expect(() => ctx.service.transition(order.id, "cancelled")).toThrow(/completed/);
  });

  it("rejects a stale update from another screen", () => {
    const { order } = ctx.service.createOrder({ source: "web", customerName: "Di", lines: [largePep], idempotencyKey: key() });
    ctx.service.transition(order.id, "preparing", { expectedVersion: 1 });
    expect(() => ctx.service.transition(order.id, "baking", { expectedVersion: 1 })).toThrow(/another screen/);
  });

  it("revises the customer's ready time only for meaningful slips, and records it", () => {
    const { order, token } = ctx.service.createOrder({ source: "web", customerName: "Fi", lines: [largePep], idempotencyKey: key() });
    ctx.service.transition(order.id, "preparing");
    const promised = order.promisedAt!;
    ctx.advance(4 * MIN);
    ctx.service.recompute();
    expect(ctx.service.getPublicOrder(order.id, token)!.quotedAt).toBe(promised);
    ctx.advance(6 * MIN);
    ctx.service.recompute();
    const after = ctx.service.getPublicOrder(order.id, token)!;
    expect(after.quotedAt!).toBeGreaterThanOrEqual(promised + 3 * MIN);
    expect(after.promisedAt).toBe(promised);
    expect(after.etaRevisions).toHaveLength(1);
  });

  it("more cooks means shorter quotes; no cooks means no promise", () => {
    for (let i = 0; i < 6; i++) ctx.service.createOrder({ source: "web", customerName: `P${i}`, lines: [{ itemId: "meat_lovers", size: "large", quantity: 2 }], idempotencyKey: key() });
    ctx.service.setKitchenConfig({ workers: 1 });
    const slow = ctx.service.quote([largePep]);
    ctx.service.setKitchenConfig({ workers: 3 });
    const fast = ctx.service.quote([largePep]);
    if (!(slow.ok && slow.quote.ok && fast.ok && fast.quote.ok)) throw new Error("expected quotes");
    expect(fast.quote.waitMin).toBeLessThan(slow.quote.waitMin);
    ctx.service.setKitchenConfig({ workers: 0 });
    const none = ctx.service.quote([largePep]);
    expect(none.ok && none.quote.ok).toBe(false);
    expect(() => ctx.service.createOrder({ source: "web", customerName: "Z", lines: [largePep], idempotencyKey: key() })).toThrow(/No cooks/);
  });

  it("learns kitchen pace from actual prep times", () => {
    for (let i = 0; i < 3; i++) {
      const { order } = ctx.service.createOrder({ source: "web", customerName: `S${i}`, lines: [largePep], idempotencyKey: key() });
      ctx.service.transition(order.id, "preparing");
      ctx.advance(6 * MIN);
      ctx.service.transition(order.id, "baking");
    }
    expect(ctx.service.pace()).toEqual({ factor: 1.5, samples: 3 });
  });

  it("keeps two restaurants' kitchens completely separate", async () => {
    const other = await restaurant(ctx.s, "Second Slice");
    for (let i = 0; i < 5; i++) ctx.service.createOrder({ source: "web", customerName: `Q${i}`, lines: [{ itemId: "supreme", size: "xlarge", quantity: 3 }], idempotencyKey: key() });
    const mine = ctx.service.quote([largePep]);
    const theirs = other.orders.quote([largePep]);
    if (!(mine.ok && mine.quote.ok && theirs.ok && theirs.quote.ok)) throw new Error("expected quotes");
    expect(theirs.quote.waitMin).toBeLessThan(mine.quote.waitMin); // their kitchen is empty
    const o = other.orders.createOrder({ source: "web", customerName: "X", lines: [largePep], idempotencyKey: key() });
    expect(o.order.number).toBe(101); // numbering is per restaurant
    expect(ctx.service.getBoard().active.some((x) => x.id === o.order.id)).toBe(false);
    expect(() => ctx.service.transition(o.order.id, "preparing")).toThrow(/not found/);
  });
});

describe("phone receptionist tools (server-enforced rules, no model needed)", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let agent: CustomerAgent;
  beforeEach(async () => {
    ctx = await setup();
    agent = new CustomerAgent(ctx.s);
  });
  const caps = () => agent.capabilities(ctx.business, "phone");
  const run = (sess: ReturnType<CustomerAgent["_testSession"]>, name: string, input: unknown) => agent.runTool(sess, ctx.business, caps(), name, input) as Record<string, unknown>;
  const draft = (name: string | null = "Gus") => ({
    customer_name: name, order_notes: null,
    items: [{ menu_item_id: "pepperoni", size: "large", crust: null, extra_toppings: ["mushrooms"], quantity: 1, notes: "well done" }],
  });

  it("recognises clear confirmations only", () => {
    for (const yes of ["Yes", "yeah that's right", "Yep, sounds good", "correct", "perfect thanks"]) expect(isClearConfirmation(yes)).toBe(true);
    for (const no of ["no", "wait, change it to medium", "actually add wings", "hmm", "not quite"]) expect(isClearConfirmation(no)).toBe(false);
  });

  it("prices drafts on the server and reports invalid items", () => {
    const sess = agent._testSession(ctx.bid, "phone", "+15550001111");
    const ok = run(sess, "update_order", draft());
    expect(ok.ok).toBe(true);
    expect(ok.total_with_tax).toBe("$22.39");
    const bad = run(sess, "update_order", { ...draft(), items: [{ ...draft().items[0], size: null }] });
    expect(bad.ok).toBe(false);
    expect((bad.problems as string[])[0]).toMatch(/choose a size/);
  });

  it("gives the same wait time the website gets", () => {
    ctx.service.createOrder({ source: "web", customerName: "Web", lines: [{ itemId: "supreme", size: "large", quantity: 3 }], idempotencyKey: key() });
    const sess = agent._testSession(ctx.bid, "phone");
    run(sess, "update_order", draft());
    const phoneQuote = run(sess, "get_wait_time", {});
    const webQuote = ctx.service.quote([{ itemId: "pepperoni", size: "large", extraToppings: ["mushrooms"], quantity: 1, notes: "well done" }]);
    expect(webQuote.ok && webQuote.quote.ok && webQuote.quote.waitMin).toBe(phoneQuote.ready_in_minutes);
  });

  it("will not place an order without a fresh, clear confirmation", () => {
    const sess = agent._testSession(ctx.bid, "phone", "+15550001111");
    sess.turn = 1;
    sess.lastUserText = "a large pepperoni with mushrooms, well done";
    const d = run(sess, "update_order", draft());
    expect(run(sess, "place_order", { draft_version: d.draft_version }).ok).toBe(false); // same turn as the change
    sess.turn = 2;
    sess.lastUserText = "hmm, actually wait";
    expect(run(sess, "place_order", { draft_version: d.draft_version }).ok).toBe(false); // hesitation
    sess.turn = 3;
    sess.lastUserText = "yes that's right";
    expect(run(sess, "place_order", { draft_version: 0 }).ok).toBe(false); // stale version
    expect((ctx.db.prepare("SELECT COUNT(*) n FROM orders").get() as { n: number }).n).toBe(0);
    const placed = run(sess, "place_order", { draft_version: d.draft_version });
    expect(placed.ok).toBe(true);
    const again = run(sess, "place_order", { draft_version: d.draft_version });
    expect(again.already_placed).toBe(true);
    expect(again.order_number).toBe(placed.order_number);
    expect(ctx.db.prepare("SELECT business_id, source, phone, customer_name, status FROM orders").all()).toEqual([
      { business_id: ctx.bid, source: "phone", phone: "+15550001111", customer_name: "Gus", status: "scheduled" },
    ]);
    expect(ctx.service.getBoard().active.map((o) => o.number)).toEqual([placed.order_number]);
  });

  it("requires a name before placing", () => {
    const sess = agent._testSession(ctx.bid, "phone");
    const d = run(sess, "update_order", draft(null));
    expect(d.missing).toEqual(["customer first name"]);
    sess.turn = 1;
    sess.lastUserText = "yes";
    expect(run(sess, "place_order", { draft_version: d.draft_version }).error).toMatch(/first name/);
  });

  it("takes orders end to end in website chat too, asking for a phone number", () => {
    expect(agent.capabilities(ctx.business, "chat").ordering).not.toBeNull();
    const sess = agent._testSession(ctx.bid, "chat");
    const d = run(sess, "update_order", draft());
    expect(d.missing).toEqual(["phone number"]);
    sess.turn = 1;
    sess.lastUserText = "yes";
    expect(run(sess, "place_order", { draft_version: d.draft_version }).error).toMatch(/phone number/);
    const d2 = run(sess, "update_order", { ...draft(), customer_phone: "555-010-2233" });
    sess.turn = 2;
    sess.lastUserText = "yes that's right";
    expect(run(sess, "place_order", { draft_version: d2.draft_version }).ok).toBe(true);
    expect(ctx.db.prepare("SELECT source, phone, customer_name FROM orders").all()).toEqual([{ source: "web", phone: "+15550102233", customer_name: "Gus" }]);
  });

  it("only offers order tools when the restaurant takes phone orders", () => {
    expect(caps().ordering).not.toBeNull();
    ctx.s.platform.configureTool(ctx.bid, "ai_receptionist", { takeOrders: false });
    expect(caps().ordering).toBeNull();
    const sess = agent._testSession(ctx.bid, "phone");
    expect(() => run(sess, "update_order", draft())).toThrow(/isn't available/);
  });

  it("reports clearly when AI isn't configured", () => {
    expect(() => agent.start(ctx.bid, "phone", null)).toThrow(/GROQ_API_KEY/);
  });
});

describe("public AI agent capacity (one visitor or business can't use up every slot)", () => {
  let env: Env;
  let bid: string;
  let agent: CustomerAgent;
  beforeEach(async () => {
    env = await makeEnv({ client: scriptedClient(() => text("Hi there!")).client });
    bid = (await restaurant(env.s)).business.id;
    agent = new CustomerAgent(env.s);
  });

  it("limits open conversations per visitor, and ended ones stop counting", () => {
    const opened = [1, 2, 3].map(() => agent.start(bid, "chat", null, "203.0.113.7"));
    expect(() => agent.start(bid, "chat", null, "203.0.113.7")).toThrow(/already have conversations open/);
    expect(() => agent.start(bid, "chat", null, "198.51.100.1")).not.toThrow(); // other visitors unaffected
    agent.end(opened[0].sessionId, bid);
    expect(() => agent.start(bid, "chat", null, "203.0.113.7")).not.toThrow();
  });

  it("frees conversations that were opened but never used after five minutes", () => {
    for (let i = 0; i < 3; i++) agent.start(bid, "chat", null, "203.0.113.7");
    env.advance(4 * MIN);
    expect(() => agent.start(bid, "chat", null, "203.0.113.7")).toThrow(/already have conversations open/);
    env.advance(2 * MIN);
    expect(() => agent.start(bid, "chat", null, "203.0.113.7")).not.toThrow();
  });

  it("caps open conversations per business so other businesses keep working", async () => {
    for (let i = 0; i < 60; i++) agent.start(bid, "chat", null, `10.0.${Math.floor(i / 3)}.${i % 3}`);
    expect(() => agent.start(bid, "chat", null, "10.9.9.9")).toThrow(/very busy/);
    const other = (await restaurant(env.s, "Second Slice")).business.id;
    expect(() => agent.start(other, "chat", null, "10.9.9.9")).not.toThrow();
  });

  it("caps how many AI turns one business's public agents take in ten minutes", async () => {
    const sessions = Array.from({ length: 11 }, (_, i) => agent.start(bid, "chat", null, `10.1.${i}.1`));
    let served = 0;
    let refused = 0;
    for (const sess of sessions) {
      for (let t = 0; t < 60 && served + refused < 601; t++) {
        try {
          await agent.turn(sess.sessionId, bid, "What are your hours?");
          served++;
        } catch (err) {
          expect(String(err)).toMatch(/very busy/);
          refused++;
        }
      }
    }
    expect(served).toBe(600);
    expect(refused).toBe(1);
  });
});

describe("public ordering API", () => {
  let env: Env;
  let bid: string;
  beforeEach(async () => {
    env = await makeEnv({ ordersPer10Min: 100 });
    bid = (await restaurant(env.s)).business.id;
  });
  const base = "/api/public/amicable";

  it("handles many simultaneous website orders without duplicates or lost orders", async () => {
    const body = (k: string) => ({ customerName: "Rush", lines: [largePep], idempotencyKey: k });
    const keys = Array.from({ length: 10 }, (_, i) => `rush-key-${i}`);
    const results = await Promise.all([
      ...keys.map((k) => env.app.inject({ method: "POST", url: `${base}/orders`, payload: body(k) })),
      ...Array.from({ length: 5 }, () => env.app.inject({ method: "POST", url: `${base}/orders`, payload: body(keys[0]) })),
    ]);
    expect(results.every((r) => r.statusCode === 201 || r.statusCode === 200)).toBe(true);
    const rows = env.s.db.prepare("SELECT number FROM orders WHERE business_id = ? ORDER BY number").all(bid) as { number: number }[];
    expect(rows.map((r) => r.number)).toEqual(Array.from({ length: 10 }, (_, i) => 101 + i));
  });

  it("rate-limits order spam from one address", async () => {
    const strict = await makeEnv({ ordersPer10Min: 3 });
    await restaurant(strict.s);
    const codes = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await strict.app.inject({ method: "POST", url: `${base}/orders`, payload: { customerName: "S", lines: [largePep], idempotencyKey: `spam-key-${i}` } })).statusCode);
    }
    expect(codes).toEqual([201, 201, 201, 429, 429]);
  });

  it("ignores client-supplied prices and rejects malformed input", async () => {
    const r = await env.app.inject({ method: "POST", url: `${base}/orders`, payload: { customerName: "X", lines: [{ ...largePep, unitPriceCents: 1 }], idempotencyKey: "abcdefgh1", totalCents: 1 } });
    expect(r.statusCode).toBe(201);
    expect(r.json().order.subtotalCents).toBe(1900);
    expect((await env.app.inject({ method: "POST", url: `${base}/orders`, payload: { customerName: "", lines: [], idempotencyKey: "x" } })).statusCode).toBe(400);
  });

  it("only shows an order to someone with its token", async () => {
    const created = (await env.app.inject({ method: "POST", url: `${base}/orders`, payload: { customerName: "T", lines: [largePep], idempotencyKey: "token-test-1" } })).json();
    expect((await env.app.inject({ url: `${base}/orders/${created.order.id}?token=${created.token}` })).statusCode).toBe(200);
    expect((await env.app.inject({ url: `${base}/orders/${created.order.id}?token=wrong` })).statusCode).toBe(404);
    expect((await env.app.inject({ url: `${base}/orders/${created.order.id}` })).statusCode).toBe(404);
  });

  it("quotes with the scheduler, and stops taking orders when the tool is off", async () => {
    const r = await env.app.inject({ method: "POST", url: `${base}/quote`, payload: { lines: [largePep] } });
    expect(r.json().quote).toMatchObject({ ok: true, waitMin: 17, confidence: "normal" });
    env.s.platform.disableTool(bid, "online_ordering");
    expect((await env.app.inject({ method: "POST", url: `${base}/quote`, payload: { lines: [largePep] } })).statusCode).toBe(404);
    expect((await env.app.inject({ url: base })).json().features.ordering).toBe(false);
  });
});
