// The spec's 13-step end-to-end acceptance scenario, run over the real HTTP API
// against one shared database. The only stand-in is the language model itself:
// a scripted model that calls the phone agent's real tools (update_order,
// get_wait_time, place_order) the way Claude does. Everything behind the tools
// (pricing, confirmation guards, quoting, persistence, scheduling, kitchen
// state machine, re-planning) is the production code path.
import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { openDb } from "../server/db";
import { OrderService } from "../server/orders";
import { PhoneAgent } from "../server/phone/agent";
import { KitchenAuth } from "../server/security";
import { buildApp } from "../server/app";
import { MIN } from "../shared/scheduler";
import type { KitchenBoard, KitchenOrder, PublicOrder } from "../shared/types";

type Block = { type: string; [k: string]: unknown };
type Msg = { role: string; content: string | Block[] };

/** A scripted caller-facing model that drives the agent's real tools. */
function scriptedModel() {
  let latestDraft = 0;
  let n = 0;
  const transcript: string[] = [];
  const respond = (content: Block[], stop: string) => ({ id: `msg_${++n}`, type: "message", role: "assistant", content, stop_reason: stop, usage: {} });
  const create = async (params: { messages: Msg[] }) => {
    const last = params.messages[params.messages.length - 1];
    if (Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result")) {
      const results = last.content.map((b) => JSON.parse(String(b.content)) as Record<string, unknown>);
      for (const r of results) if (typeof r.draft_version === "number") latestDraft = r.draft_version;
      const placed = results.find((r) => r.order_number);
      const wait = results.find((r) => r.ready_at && !r.order_number);
      const draft = results.find((r) => r.items);
      let text: string;
      if (placed) text = `You're all set! Your order number is ${placed.order_number}, ready around ${placed.ready_at}. Pay at the counter.`;
      else if (wait && draft) text = `So that's ${(draft.items as { quantity: number; description: string }[]).map((i) => `${i.quantity} ${i.description}`).join(", ")} for ${draft.customer_name}, ${draft.total_with_tax} with tax. It'll be ready around ${wait.ready_at}, about ${wait.ready_in_minutes} minutes. Shall I place it?`;
      else text = "Sorry, could you repeat that?";
      transcript.push(`AGENT: ${text}`);
      return respond([{ type: "text", text }], "end_turn");
    }
    const said = String(last.content).split("Caller: ").pop() ?? "";
    transcript.push(`CALLER: ${said}`);
    if (/^yes/i.test(said)) {
      return respond([{ type: "tool_use", id: `tu_${n}_p`, name: "place_order", input: { draft_version: latestDraft } }], "tool_use");
    }
    // First turn: capture the order, then look up the wait time.
    return respond(
      [
        { type: "tool_use", id: `tu_${n}_u`, name: "update_order", input: { customer_name: "Dev", order_notes: null, items: [{ menu_item_id: "pepperoni", size: "large", crust: "thin", extra_toppings: ["mushrooms"], quantity: 1, notes: null }] } },
        { type: "tool_use", id: `tu_${n}_w`, name: "get_wait_time", input: {} },
      ],
      "tool_use",
    );
  };
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, transcript };
}

describe("end-to-end acceptance scenario (spec section 9)", () => {
  it("runs all 13 steps against one backend", async () => {
    let now = Date.UTC(2026, 11, 6, 23, 0, 0); // Sunday 6:00 PM Eastern, dinner rush
    const db = openDb(":memory:");
    const service = new OrderService(db, () => now);
    const model = scriptedModel();
    const phone = new PhoneAgent(service, { client: model.client, timeZone: "America/New_York" });
    const app = await buildApp({ service, phone, auth: new KitchenAuth("2468", "acceptance-secret"), staticDir: null, secureCookies: false, logger: false });
    const login = await app.inject({ method: "POST", url: "/api/kitchen/login", payload: { pin: "2468" } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    const board = async () => (await app.inject({ method: "GET", url: "/api/kitchen/board", headers: { cookie } })).json() as KitchenBoard;
    const kitchenOrder = (b: KitchenBoard, id: string) => [...b.active, ...b.ready, ...b.recent].find((o) => o.id === id) as KitchenOrder;
    const tap = async (id: string, status: string) => {
      const o = kitchenOrder(await board(), id);
      const r = await app.inject({ method: "POST", url: `/api/kitchen/orders/${id}/status`, headers: { cookie }, payload: { status, expectedVersion: o.version } });
      expect(r.statusCode).toBe(200);
    };
    // Tonight the kitchen runs with one cook (staff set this on the kitchen screen).
    expect((await app.inject({ method: "PUT", url: "/api/kitchen/config", headers: { cookie }, payload: { workers: 1 } })).statusCode).toBe(200);

    // 1. A customer places an order through the website.
    const webRes = await app.inject({
      method: "POST", url: "/api/orders",
      payload: { customerName: "Maria", phone: "(555) 014-2277", lines: [{ itemId: "supreme", size: "xlarge", quantity: 1 }, { itemId: "garlic_knots", quantity: 1 }], idempotencyKey: "acceptance-web-0001" },
    });
    expect(webRes.statusCode).toBe(201);
    const web = webRes.json() as { order: PublicOrder; token: string; quote: { waitMin: number; promisedAt: number } };

    // 2. The order is saved in the backend.
    const webRow = db.prepare("SELECT source, status, customer_name, total_cents FROM orders WHERE id = ?").get(web.order.id) as Record<string, unknown>;
    expect(webRow).toMatchObject({ source: "web", status: "scheduled", customer_name: "Maria" });
    expect(webRow.total_cents).toBe(web.order.totalCents);

    // 3. A second customer calls the AI phone agent.
    now += 2 * MIN;
    const call = (await app.inject({ method: "POST", url: "/api/phone/calls", payload: { callerNumber: "(555) 019-4410" } })).json() as { callId: string; greeting: string };
    expect(call.greeting).toMatch(/Turano/);

    // 4. The phone agent collects and confirms a pizza order.
    const t1 = (await app.inject({ method: "POST", url: `/api/phone/calls/${call.callId}/turn`, payload: { text: "Hi, can I get a large thin crust pepperoni with mushrooms? Name's Dev." } })).json() as { reply: string; state: { placedOrder: unknown; lastQuote: { readyClock: string; waitMin: number } } };
    expect(t1.reply).toMatch(/Shall I place it\?/);
    expect(t1.reply).toMatch(/Large 14" Pepperoni, thin & crispy crust \+ mushrooms/);
    expect(t1.state.placedOrder).toBeNull(); // nothing saved before the caller confirms
    expect((db.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n).toBe(1);
    const t2 = (await app.inject({ method: "POST", url: `/api/phone/calls/${call.callId}/turn`, payload: { text: "Yes, that's right." } })).json() as { reply: string; state: { placedOrder: { id: string; number: number; readyClock: string; waitMin: number } } };
    const placed = t2.state.placedOrder;
    expect(placed).toBeTruthy();

    // 5. The phone order is saved in the same backend.
    const phoneRow = db.prepare("SELECT source, status, customer_name, phone FROM orders WHERE id = ?").get(placed.id) as Record<string, unknown>;
    expect(phoneRow).toMatchObject({ source: "phone", status: "scheduled", customer_name: "Dev", phone: "+15550194410" });

    // 6. Both orders appear on the same kitchen screen.
    let b = await board();
    expect(b.active.map((o) => o.id).sort()).toEqual([web.order.id, placed.id].sort());

    // 7. The scheduling engine determines their preparation order.
    const seq = b.active.map((o) => o.plan!.sequence);
    expect(seq).toEqual([...seq].sort((x, y) => x - y)); // board lists them in plan order
    expect(new Set(seq).size).toBe(2);
    const [first, second] = b.active;
    expect(second.plan!.prepStartAt).toBeGreaterThanOrEqual(first.plan!.prepEndAt); // one cook: no overlap
    for (const s of new Set(b.oven.map((x) => x.slot))) {
      const slot = b.oven.filter((x) => x.slot === s).sort((x, y) => x.start - y.start);
      for (let i = 1; i < slot.length; i++) expect(slot[i].start).toBeGreaterThanOrEqual(slot[i - 1].end); // oven never overfilled
    }

    // 8. Both orders receive realistic ready-time estimates.
    for (const o of b.active) {
      const mins = (o.quotedAt! - now) / MIN;
      expect(mins).toBeGreaterThan(10);
      expect(mins).toBeLessThan(60);
      expect(o.plan!.readyAt).toBeLessThanOrEqual(o.promisedAt!); // the plan keeps the promise
    }

    // 9. The phone agent communicates its estimate to the caller.
    const phoneOrder = kitchenOrder(b, placed.id);
    expect(t2.reply).toContain(`order number is ${placed.number}`);
    expect(t2.reply).toContain(`ready around ${placed.readyClock}`);
    expect(placed.readyClock).toBe(new Date(phoneOrder.quotedAt!).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }));

    // 10. The website communicates its estimate to its customer.
    const pub = (await app.inject({ method: "GET", url: `/api/orders/${web.order.id}?token=${web.token}` })).json() as PublicOrder;
    expect(pub.quotedAt).toBe(web.quote.promisedAt);
    expect(Math.round((pub.quotedAt! - (now - 2 * MIN)) / MIN)).toBe(web.quote.waitMin);
    expect((await app.inject({ method: "GET", url: `/api/orders/${web.order.id}?token=wrong-token` })).statusCode).toBe(404);

    // 13 (set-up). Kitchen reality differs from the plan: the cook starts the
    // first order, but it takes 10 minutes longer than planned.
    const before = kitchenOrder(b, second.id);
    await tap(first.id, "preparing");
    const plannedPrep = kitchenOrder(await board(), first.id).plan!.prepEndAt - now;
    now += plannedPrep + 10 * MIN;
    service.recompute("tick"); // the server does this every 15 s

    // 13. Remaining estimates adjust when actual kitchen progress differs from the schedule.
    b = await board();
    const after = kitchenOrder(b, second.id);
    expect(after.plan!.readyAt - before.plan!.readyAt).toBeGreaterThanOrEqual(9 * MIN);
    expect(after.quotedAt).toBeGreaterThan(before.quotedAt!);
    expect(after.etaRevisions).toHaveLength(1);
    expect(after.promisedAt).toBe(before.promisedAt); // the original promise is kept for accountability

    // 11. A kitchen employee starts and completes an order.
    await tap(first.id, "baking");
    now += 10 * MIN;
    await tap(first.id, "ready");
    b = await board();
    expect(b.ready.map((o) => o.id)).toEqual([first.id]);
    now += 3 * MIN;
    await tap(first.id, "completed");

    // 12. The kitchen screen and shared queue update correctly.
    b = await board();
    expect(b.active.map((o) => o.id)).toEqual([second.id]);
    expect(b.ready).toHaveLength(0);
    expect(b.recent[0].id).toBe(first.id);
    expect(b.recent[0].status).toBe("completed");
    expect(kitchenOrder(b, second.id).plan!.prepStartAt).toBeLessThanOrEqual(now + 1); // cook is free: start it now
    const history = db.prepare("SELECT to_status FROM order_events WHERE order_id = ? AND type IN ('created', 'status') ORDER BY id").all(first.id) as { to_status: string }[];
    expect(history.map((h) => h.to_status)).toEqual(["confirmed", "scheduled", "preparing", "baking", "ready", "completed"]);

    console.log(model.transcript.join("\n"));
    await app.close();
  });
});
