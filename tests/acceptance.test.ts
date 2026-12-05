// End-to-end acceptance scenarios over the real HTTP API with one shared database.
// The only stand-in is the language model: a scripted model that calls the agents'
// real tools the way the AI model does. Everything behind the tools is production code.
//
//  A. Platform success criteria — the 12 user steps, run for two different business
//     types (a pizza restaurant and a real estate office) that get different tools.
//  B. The original restaurant scenario (13 steps): website + AI phone orders sharing
//     one kitchen, scheduling, estimates, and re-planning when the kitchen slips.
import { describe, expect, it } from "vitest";
import { MIN } from "../shared/scheduler";
import type { KitchenBoard, KitchenOrder, PublicOrder } from "../shared/types";
import { lastToolResults, makeEnv, register, scriptedClient, text, toolUse, type Msg } from "./helpers";

/** One scripted model for every AI feature, routed by the tools each request offers. */
function platformModel() {
  return scriptedClient(({ messages, tools }) => {
    const names = (tools ?? []).map((t) => t.name);
    const results = lastToolResults(messages as Msg[]);
    if (names.includes("save_analysis")) {
      return toolUse({ name: "save_analysis", input: {
        suggested_title: "Supplier agreement", category: "Contracts", summary: "Twelve-month supply agreement.",
        key_details: [{ label: "Term", value: "12 months" }], missing_information: ["Countersignature"], action_items: ["Return signed copy"],
        important_dates: [{ label: "Renewal", date: "2027-12-01" }], expiration_date: "2027-12-01", form_sections: [],
      } });
    }
    if (names.includes("create_task")) {
      if (results) return text(results[0].ok ? `Added "${(results[0].task as { title: string }).title}" to your tasks.` : `Couldn't add it: ${results[0].error}`);
      return toolUse({ name: "create_task", input: { title: "Follow up with today's new customers", notes: null, due_date: "2026-12-07", due_time: null, priority: "normal" } });
    }
    if (names.includes("take_message")) {
      if (results) return text("Thanks — I've passed that to the team and they'll get back to you.");
      return toolUse({ name: "take_message", input: { customer_name: "Robin", contact: "robin@example.com", reason: "Wants to talk to a person about a large request", urgent: false } });
    }
    return text("Here is a draft for you to review.");
  });
}

describe("A. platform success criteria (12 user steps, two business types)", () => {
  for (const kind of [
    { label: "pizza restaurant", business: { name: "Amicable", categories: ["restaurant"], timezone: "America/New_York" }, expectTool: "kitchen_display", notTool: "re_listings" },
    { label: "real estate office", business: { name: "Harbor Point Realty", categories: ["real_estate"], timezone: "America/New_York" }, expectTool: "re_listings", notTool: "kitchen_display" },
  ]) {
    it(`a ${kind.label} owner goes from sign-up to a working AI workspace`, async () => {
      const { client } = platformModel();
      const { app, s } = await makeEnv({ client });
      const email = `owner-${kind.expectTool}@example.com`;

      // 1. Visit the platform (public health + it is up).
      expect((await app.inject({ url: "/api/health" })).json()).toMatchObject({ ok: true, aiAvailable: true });

      // 2–3. Create an account and enter business information.
      const { cookies, bid } = await register(app, { email, name: "Sam Owner", business: { name: kind.business.name, timezone: kind.business.timezone, city: "Riverton, NJ", phone: "(555) 010-1000" } });
      const me = (await app.inject({ url: "/api/auth/me", cookies })).json();
      expect(me.user.name).toBe("Sam Owner");
      expect(me.businesses[0]).toMatchObject({ name: kind.business.name, role: "owner", onboarding: "categories" });

      // 4. Choose the business category.
      const step4 = (await app.inject({ method: "POST", url: `/api/b/${bid}/onboarding`, cookies, payload: { step: "tools", categories: kind.business.categories } })).json();
      expect(step4.business.categories).toEqual(kind.business.categories);

      // 5. See recommended tools for that industry (and not another industry's tools).
      const library = step4.tools as { id: string; relevant: boolean; state: string }[];
      const relevant = library.filter((t) => t.relevant).map((t) => t.id);
      expect(relevant).toContain(kind.expectTool);
      expect(relevant).not.toContain(kind.notTool);
      // Every tool in the library works today: no placeholders.
      expect(library.some((t) => t.state === "coming_soon" || t.state === "integration")).toBe(false); // shown honestly, not as active

      // 6. Activate selected tools.
      const chosen = [kind.expectTool, "tasks", "documents", "web_chat", "inbox", "customers", ...(kind.expectTool === "re_listings" ? ["re_leads", "appointments"] : ["menu", "online_ordering"])];
      const step6 = (await app.inject({ method: "POST", url: `/api/b/${bid}/onboarding`, cookies, payload: { step: "setup", toolIds: chosen } })).json();
      expect(step6.tools.filter((t: { enabled: boolean }) => t.enabled).map((t: { id: string }) => t.id).sort()).toEqual([...chosen].sort());

      // 7. Configure tools. (Chat reports "needs setup" until bookable services are listed.)
      if (chosen.includes("appointments")) {
        const pending = (await app.inject({ url: `/api/b/${bid}/tools`, cookies })).json().find((t: { id: string }) => t.id === "web_chat");
        expect(pending.issues[0]).toMatch(/bookable services/);
        await app.inject({ method: "PUT", url: `/api/b/${bid}/tools/appointments/config`, cookies, payload: { services: "Buyer consultation\nProperty showing" } });
      }
      const chat = (await app.inject({ method: "PUT", url: `/api/b/${bid}/tools/web_chat/config`, cookies, payload: { welcome: `Welcome to ${kind.business.name}!`, faq: "We reply within one business day." } })).json();
      expect(chat).toMatchObject({ state: "active", config: { welcome: `Welcome to ${kind.business.name}!` } });
      await app.inject({ method: "POST", url: `/api/b/${bid}/onboarding`, cookies, payload: { step: "done" } });

      // 8. See a personalized dashboard (real data only — a brand-new business shows zeros, not made-up numbers).
      const dash = (await app.inject({ url: `/api/b/${bid}/dashboard`, cookies })).json();
      expect(dash.greetingName).toBe("Sam");
      expect(dash.business.name).toBe(kind.business.name);
      expect(dash.stats.find((x: { label: string }) => /New customers/.test(x.label)).value).toBe("0");
      expect(dash.kitchen === null).toBe(kind.expectTool !== "kitchen_display");

      // 9. Use the central AI assistant to get something done.
      const asst = (await app.inject({ method: "POST", url: `/api/b/${bid}/assistant`, cookies, payload: { text: "Remind me to follow up with today's new customers on Monday" } })).json();
      expect(asst.reply).toMatch(/Added/);
      expect(asst.actions[0]).toMatchObject({ kind: "task", link: "/app/tasks" });

      // 10. Upload a document and get AI analysis.
      const boundary = "----accept";
      const payload = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="supplier agreement.txt"\r\nContent-Type: text/plain\r\n\r\nSupply agreement, 12 months...\r\n--${boundary}--\r\n`);
      const doc = (await app.inject({ method: "POST", url: `/api/b/${bid}/documents/upload`, cookies, payload, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } })).json();
      const analyzed = (await app.inject({ method: "POST", url: `/api/b/${bid}/documents/${doc.id}/analyze`, cookies, payload: {} })).json();
      expect(analyzed).toMatchObject({ analysisStatus: "done", details: { missing: ["Countersignature"] } });

      // 11. A customer reaches the business through its public page; the AI hands off to the team.
      const pub = (await app.inject({ url: `/api/public/${s.platform.getBusiness(bid).slug}` })).json();
      expect(pub.features.chat).toBe(true);
      const sess = (await app.inject({ method: "POST", url: `/api/public/${pub.slug}/agent`, payload: { channel: "chat" } })).json();
      expect(sess.greeting).toBe(`Welcome to ${kind.business.name}!`);
      await app.inject({ method: "POST", url: `/api/public/${pub.slug}/agent/${sess.sessionId}/turn`, payload: { text: "Can a person call me about a big request?" } });
      const inbox = (await app.inject({ url: `/api/b/${bid}/conversations?status=needs_reply`, cookies })).json();
      expect(inbox[0]).toMatchObject({ channel: "chat", customerName: "Robin" });

      // 12. Manage the resulting work, and see it reflected on the dashboard.
      const tasks = (await app.inject({ url: `/api/b/${bid}/tasks`, cookies })).json() as { id: string; title: string }[];
      expect(tasks.map((t) => t.title).sort()).toEqual(["Follow up with today's new customers", "Get back to Robin: Wants to talk to a person about a large request"]);
      await app.inject({ method: "PUT", url: `/api/b/${bid}/tasks/${tasks[0].id}`, cookies, payload: { status: "done" } });
      await app.inject({ method: "POST", url: `/api/b/${bid}/conversations/${inbox[0].id}/notes`, cookies, payload: { content: "Called Robin back.", resolve: true } });
      const after = (await app.inject({ url: `/api/b/${bid}/dashboard`, cookies })).json();
      expect(after.tasks.open).toBe(1);
      expect(after.conversations.needsReply).toHaveLength(0);
      expect(after.activity.length).toBeGreaterThan(3);
      expect(after.stats.find((x: { label: string }) => /New customers/.test(x.label)).value).toBe("1");
    });
  }

  it("keeps the two businesses' workspaces separate", async () => {
    const { client } = platformModel();
    const { app } = await makeEnv({ client });
    const pizza = await register(app, { email: "p@example.com", business: { name: "Amicable", categories: ["restaurant"] } });
    const realty = await register(app, { email: "r@example.com", business: { name: "Harbor Point Realty", categories: ["real_estate"] } });
    await app.inject({ method: "POST", url: `/api/b/${pizza.bid}/tools/tasks/enable`, cookies: pizza.cookies });
    await app.inject({ method: "POST", url: `/api/b/${pizza.bid}/tasks`, cookies: pizza.cookies, payload: { title: "Pizza-only task" } });
    expect((await app.inject({ url: `/api/b/${pizza.bid}/tasks`, cookies: realty.cookies })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/b/${pizza.bid}/assistant`, cookies: realty.cookies, payload: { text: "list tasks" } })).statusCode).toBe(404);
  });
});

describe("B. restaurant scenario: website + AI phone orders through one kitchen", () => {
  it("runs all 13 steps against one backend", async () => {
    let latestDraft = 0;
    const transcript: string[] = [];
    const { client } = scriptedClient(({ messages }) => {
      const results = lastToolResults(messages as Msg[]);
      if (results) {
        for (const r of results) if (typeof r.draft_version === "number") latestDraft = r.draft_version;
        const placed = results.find((r) => r.order_number);
        const wait = results.find((r) => r.ready_at && !r.order_number);
        const draft = results.find((r) => r.items);
        let t: string;
        if (placed) t = `You're all set! Your order number is ${placed.order_number}, ready around ${placed.ready_at}. Pay at the counter.`;
        else if (wait && draft) t = `So that's ${(draft.items as { quantity: number; description: string }[]).map((i) => `${i.quantity} ${i.description}`).join(", ")} for ${draft.customer_name}, ${draft.total_with_tax} with tax. It'll be ready around ${wait.ready_at}, about ${wait.ready_in_minutes} minutes. Shall I place it?`;
        else t = "Sorry, could you repeat that?";
        transcript.push(`AGENT: ${t}`);
        return text(t);
      }
      const last = messages[messages.length - 1];
      const said = String(last.content).split("Caller: ").pop() ?? "";
      transcript.push(`CALLER: ${said}`);
      if (/^yes/i.test(said)) return toolUse({ name: "place_order", input: { draft_version: latestDraft } });
      return toolUse(
        { name: "update_order", input: { customer_name: "Dev", order_notes: null, items: [{ menu_item_id: "pepperoni", size: "large", crust: "thin", extra_toppings: ["mushrooms"], quantity: 1, notes: null }] } },
        { name: "get_wait_time", input: {} },
      );
    });
    const env = await makeEnv({ client });
    const { app, s } = env;
    env.setNow(Date.UTC(2026, 11, 6, 23, 0, 0)); // Sunday 6:00 PM Eastern, dinner rush
    const { cookies, bid } = await register(app, { email: "owner@amicable.example", business: { name: "Amicable", categories: ["restaurant"], timezone: "America/New_York" } });
    const slug = s.platform.getBusiness(bid).slug;
    for (const t of ["menu", "kitchen_display", "online_ordering", "ai_receptionist"]) await app.inject({ method: "POST", url: `/api/b/${bid}/tools/${t}/enable`, cookies });
    expect((await app.inject({ method: "POST", url: `/api/b/${bid}/menu/template`, cookies, payload: {} })).statusCode).toBe(200);
    await app.inject({ method: "PUT", url: `/api/b/${bid}/tools/ai_receptionist/config`, cookies, payload: { greeting: "Thanks for calling Amicable!" } });
    const db = s.db;
    const board = async () => (await app.inject({ url: `/api/b/${bid}/kitchen/board`, cookies })).json() as KitchenBoard;
    const kitchenOrder = (b: KitchenBoard, id: string) => [...b.active, ...b.ready, ...b.recent].find((o) => o.id === id) as KitchenOrder;
    const tap = async (id: string, status: string) => {
      const o = kitchenOrder(await board(), id);
      const r = await app.inject({ method: "POST", url: `/api/b/${bid}/kitchen/orders/${id}/status`, cookies, payload: { status, expectedVersion: o.version } });
      expect(r.statusCode).toBe(200);
    };
    // Tonight the kitchen runs with one cook.
    expect((await app.inject({ method: "PUT", url: `/api/b/${bid}/kitchen/config`, cookies, payload: { workers: 1 } })).statusCode).toBe(200);

    // 1. A customer places an order through the website.
    const webRes = await app.inject({
      method: "POST", url: `/api/public/${slug}/orders`,
      payload: { customerName: "Maria", phone: "(555) 014-2277", lines: [{ itemId: "supreme", size: "xlarge", quantity: 1 }, { itemId: "garlic_knots", quantity: 1 }], idempotencyKey: "acceptance-web-0001" },
    });
    expect(webRes.statusCode).toBe(201);
    const web = webRes.json() as { order: PublicOrder; token: string; quote: { waitMin: number; promisedAt: number } };

    // 2. The order is saved in the backend, under this business.
    const webRow = db.prepare("SELECT business_id, source, status, customer_name, total_cents FROM orders WHERE id = ?").get(web.order.id) as Record<string, unknown>;
    expect(webRow).toMatchObject({ business_id: bid, source: "web", status: "scheduled", customer_name: "Maria", total_cents: web.order.totalCents });

    // 3. A second customer calls the AI phone receptionist.
    env.advance(2 * MIN);
    const call = (await app.inject({ method: "POST", url: `/api/public/${slug}/agent`, payload: { channel: "phone", callerNumber: "(555) 019-4410" } })).json() as { sessionId: string; greeting: string };
    expect(call.greeting).toBe("Thanks for calling Amicable!");

    // 4. The agent collects and confirms a pizza order.
    const turn = async (t: string) => (await app.inject({ method: "POST", url: `/api/public/${slug}/agent/${call.sessionId}/turn`, payload: { text: t } })).json();
    const t1 = await turn("Hi, can I get a large thin crust pepperoni with mushrooms? Name's Dev.");
    expect(t1.reply).toMatch(/Shall I place it\?/);
    expect(t1.reply).toMatch(/Large 14" Pepperoni, thin & crispy crust \+ mushrooms/);
    expect(t1.state.placedOrder).toBeNull(); // nothing saved before the caller confirms
    expect((db.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n).toBe(1);
    const t2 = await turn("Yes, that's right.");
    const placed = t2.state.placedOrder as { id: string; number: number; readyClock: string };
    expect(placed).toBeTruthy();

    // 5. The phone order is saved in the same backend.
    expect(db.prepare("SELECT source, status, customer_name, phone FROM orders WHERE id = ?").get(placed.id)).toMatchObject({ source: "phone", status: "scheduled", customer_name: "Dev", phone: "+15550194410" });

    // 6. Both orders appear on the same kitchen screen.
    let b = await board();
    expect(b.active.map((o) => o.id).sort()).toEqual([web.order.id, placed.id].sort());

    // 7. The scheduling engine determines their preparation order.
    const seq = b.active.map((o) => o.plan!.sequence);
    expect(seq).toEqual([...seq].sort((x, y) => x - y));
    const [first, second] = b.active;
    expect(second.plan!.prepStartAt).toBeGreaterThanOrEqual(first.plan!.prepEndAt); // one cook: no overlap
    for (const slot of new Set(b.oven.map((x) => x.slot))) {
      const runs = b.oven.filter((x) => x.slot === slot).sort((x, y) => x.start - y.start);
      for (let i = 1; i < runs.length; i++) expect(runs[i].start).toBeGreaterThanOrEqual(runs[i - 1].end);
    }

    // 8. Both orders receive realistic ready-time estimates.
    for (const o of b.active) {
      const mins = (o.quotedAt! - env.now()) / MIN;
      expect(mins).toBeGreaterThan(10);
      expect(mins).toBeLessThan(60);
      expect(o.plan!.readyAt).toBeLessThanOrEqual(o.promisedAt!);
    }

    // 9. The phone agent communicates its estimate to the caller.
    const phoneOrder = kitchenOrder(b, placed.id);
    expect(t2.reply).toContain(`order number is ${placed.number}`);
    expect(t2.reply).toContain(`ready around ${placed.readyClock}`);
    expect(placed.readyClock).toBe(new Date(phoneOrder.quotedAt!).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }));

    // 10. The website communicates its estimate to its customer.
    const pub = (await app.inject({ url: `/api/public/${slug}/orders/${web.order.id}?token=${web.token}` })).json() as PublicOrder;
    expect(pub.quotedAt).toBe(web.quote.promisedAt);
    expect((await app.inject({ url: `/api/public/${slug}/orders/${web.order.id}?token=wrong-token` })).statusCode).toBe(404);

    // 13 (set-up). The cook starts the first order but takes 10 minutes longer than planned.
    const before = kitchenOrder(b, second.id);
    await tap(first.id, "preparing");
    const plannedPrep = kitchenOrder(await board(), first.id).plan!.prepEndAt - env.now();
    env.advance(plannedPrep + 10 * MIN);
    s.tickKitchens(); // the server does this every 15 s

    // 13. Remaining estimates adjust when kitchen progress differs from the schedule.
    b = await board();
    const after = kitchenOrder(b, second.id);
    expect(after.plan!.readyAt - before.plan!.readyAt).toBeGreaterThanOrEqual(9 * MIN);
    expect(after.quotedAt).toBeGreaterThan(before.quotedAt!);
    expect(after.etaRevisions).toHaveLength(1);
    expect(after.promisedAt).toBe(before.promisedAt);

    // 11. A kitchen employee starts and completes an order.
    await tap(first.id, "baking");
    env.advance(10 * MIN);
    await tap(first.id, "ready");
    expect((await board()).ready.map((o) => o.id)).toEqual([first.id]);
    env.advance(3 * MIN);
    await tap(first.id, "completed");

    // 12. The kitchen screen and shared queue update correctly.
    b = await board();
    expect(b.active.map((o) => o.id)).toEqual([second.id]);
    expect(b.ready).toHaveLength(0);
    expect(b.recent[0]).toMatchObject({ id: first.id, status: "completed" });
    expect(kitchenOrder(b, second.id).plan!.prepStartAt).toBeLessThanOrEqual(env.now() + 1);
    const history = db.prepare("SELECT to_status FROM order_events WHERE order_id = ? AND type IN ('created', 'status') ORDER BY id").all(first.id) as { to_status: string }[];
    expect(history.map((h) => h.to_status)).toEqual(["confirmed", "scheduled", "preparing", "baking", "ready", "completed"]);

    console.log(transcript.join("\n"));
  });
});
