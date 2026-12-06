// Amicable: the renamed assistant. Covers the navigate tool, the server-enforced "yes" before
// risky actions, kitchen and menu actions, voice mode, the spoken greeting and the renamed labels.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant, scriptedClient, text, toolUse, lastToolResults, type ModelHandler } from "./helpers";
import { Assistant, PAGES, saysYes } from "../server/ai/assistant";
import { getSetting } from "../server/db";
import type { Menu } from "../shared/menu";

/** A model that answers each owner message with a scripted tool call, then echoes the tool result. */
function model(plan: (userText: string) => { name: string; input: unknown } | null) {
  const handler: ModelHandler = (req) => {
    const results = lastToolResults(req.messages);
    if (results) return text(JSON.stringify(results[0]));
    const last = req.messages[req.messages.length - 1];
    const call = plan(String(last.content));
    return call ? toolUse(call) : text("Hey there.");
  };
  return scriptedClient(handler);
}

async function setup(plan: (userText: string) => { name: string; input: unknown } | null) {
  const m = model(plan);
  const env = await makeEnv({ client: m.client });
  const r = await restaurant(env.s, "Slice Spot");
  const amicable = new Assistant(env.s);
  let sid: string | null = null;
  const say = async (t: string, mode: "text" | "voice" = "text") => {
    const out = await amicable.chat(r.user.id, "Sam Rivera", r.business.id, sid, t, mode);
    sid = out.sessionId;
    return { ...out, result: JSON.parse(out.reply.startsWith("{") ? out.reply : "{}") as Record<string, unknown> };
  };
  return { ...env, ...r, m, amicable, say };
}

const menuItem = (s: Parameters<typeof getSetting>[0], bid: string, id: string) => getSetting<Menu>(s, bid, "menu")!.items.find((x) => x.id === id)!;

describe("Amicable navigate", () => {
  it("opens a turned-on page and returns a navigate action", async () => {
    const { say } = await setup(() => ({ name: "navigate", input: { page: "kitchen" } }));
    const out = await say("Can I see how the kitchen looks?");
    expect(out.actions).toEqual([{ kind: "navigate", label: "Opened Kitchen Display", link: "/app/kitchen" }]);
    expect(out.result).toMatchObject({ ok: true });
  });

  it("only offers pages for tools that are on", async () => {
    const { say, m } = await setup(() => ({ name: "navigate", input: { page: "finance" } }));
    const out = await say("Open finance");
    const tool = m.calls[0].tools!.find((t) => t.name === "navigate") as unknown as { input_schema: { properties: { page: { enum: string[] } } } };
    expect(tool.input_schema.properties.page.enum).toContain("kitchen");
    expect(tool.input_schema.properties.page.enum).not.toContain("finance");
    expect(out.actions).toEqual([]);
    expect(out.result).toMatchObject({ ok: false });
    expect(PAGES.finance.path).toBe("/app/finance");
  });
});

describe("Amicable confirmation flow", () => {
  const plan = (t: string) => (/garlic|yes|no/i.test(t) ? { name: "set_menu_item_available", input: { item: "garlic knots", available: false } } : null);

  it("asks first, and acts only after a clear yes in a later message", async () => {
    const { say, s, business } = await setup(plan);
    const first = await say("Take the garlic knots off the menu");
    expect(first.result).toMatchObject({ needs_confirmation: true });
    expect(String(first.result.ask)).toMatch(/Garlic Knots.*Want me to go ahead\?/);
    expect(first.actions).toEqual([]);
    expect(menuItem(s.db, business.id, "garlic_knots").available).not.toBe(false);

    const yes = await say("Yes, go ahead");
    expect(yes.reply).toBe("Done, Garlic Knots (6) is off the menu.");
    expect(yes.actions).toEqual([{ kind: "menu", label: "Garlic Knots (6) is off the menu", link: "/app/menu", undo: { kind: "menu", id: expect.any(String), available: true } }]);
    expect(menuItem(s.db, business.id, "garlic_knots").available).toBe(false);
    expect(s.platform.activity(business.id, 5)[0]).toMatchObject({ actor: "Sam Rivera (via Amicable)" });
  });

  it("does nothing when the owner says no", async () => {
    const { say, s, business } = await setup(plan);
    await say("Take the garlic knots off the menu");
    const no = await say("No, don't");
    expect(no.result).toMatchObject({ needs_confirmation: true });
    expect(menuItem(s.db, business.id, "garlic_knots").available).not.toBe(false);
  });

  it("can't confirm in the same message that asked", async () => {
    const { say, s, business } = await setup(() => ({ name: "set_menu_item_available", input: { item: "garlic knots", available: false } }));
    // The model calls the tool, and is scripted to call it again right away; the server still waits.
    await say("yes take the garlic knots off");
    expect(menuItem(s.db, business.id, "garlic_knots").available).not.toBe(false);
  });

  it("putting an item back on needs no confirmation", async () => {
    const { say, s, business } = await setup((t) => (/back/.test(t) ? { name: "set_menu_item_available", input: { item: "garlic knots", available: true } } : plan(t)));
    await say("Take the garlic knots off the menu");
    await say("yes");
    const back = await say("Put them back on");
    expect(back.result).toMatchObject({ ok: true });
    expect(menuItem(s.db, business.id, "garlic_knots").available).toBe(true);
  });

  it("recognises yes and no", () => {
    for (const y of ["yes", "Yeah do it", "sure", "okay go ahead", "that's right"]) expect(saysYes(y)).toBe(true);
    for (const n of ["no", "yes... wait, no", "hold on", "what?", "never mind"]) expect(saysYes(n)).toBe(false);
  });
});

describe("Amicable kitchen actions", () => {
  it("marks an order ready, walking through the kitchen steps", async () => {
    let num = 0;
    const { say, orders } = await setup(() => ({ name: "set_order_status", input: { order_number: num, status: "ready" } }));
    orders.createOrder({ source: "web", customerName: "Ana", lines: [{ itemId: "pepperoni", size: "large", quantity: 1 }], idempotencyKey: "key-ready-0001" });
    num = orders.getBoard().active[0].number;
    const out = await say(`Order ${num} is done, can you move it to ready`);
    expect(out.result).toMatchObject({ ok: true, now: "ready" });
    expect(out.actions[0]).toMatchObject({ kind: "order", link: "/app/kitchen" });
    expect(orders.getBoard().ready.map((o) => o.number)).toContain(num);
  });

  it("cancelling an order needs a yes", async () => {
    let num = 0;
    const { say, orders } = await setup(() => ({ name: "set_order_status", input: { order_number: num, status: "cancelled" } }));
    orders.createOrder({ source: "web", customerName: "Bo", lines: [{ itemId: "soda_can", quantity: 1 }], idempotencyKey: "key-cancel-0001" });
    num = orders.getBoard().active[0].number;
    expect((await say(`Cancel order ${num}`)).result).toMatchObject({ needs_confirmation: true });
    expect(orders.getBoard().active).toHaveLength(1);
    expect((await say("yes")).reply).toMatch(/is cancelled/);
    expect(orders.getBoard().active).toHaveLength(0);
  });
});

describe("Amicable voice mode and greeting", () => {
  it("uses the short spoken style in voice mode only", async () => {
    const { say, m } = await setup(() => null);
    await say("How's today going?", "voice");
    await say("And tomorrow?", "text");
    expect(m.calls[0].system).toContain("You are Amicable");
    expect(m.calls[0].system).toContain("VOICE MODE");
    expect(m.calls[1].system).not.toContain("VOICE MODE");
  });

  it("greets by first name with live numbers and no model call", async () => {
    const { amicable, user, business, orders, m } = await setup(() => null);
    orders.createOrder({ source: "web", customerName: "Cy", lines: [{ itemId: "soda_can", quantity: 1 }], idempotencyKey: "key-greet-0001" });
    const g = amicable.greet(user.id, "Sam Rivera", business.id, null);
    expect(g.reply).toMatch(/^Hey Sam\. /);
    expect(g.reply).toMatch(/1 order/);
    expect(g.sessionId).toBeTruthy();
    expect(m.calls).toHaveLength(0);
  });
});

describe("renamed labels", () => {
  it("calls the assistant Amicable in the app", () => {
    const shell = fs.readFileSync("src/components/AppShell.tsx", "utf8");
    const page = fs.readFileSync("src/pages/app/AssistantPage.tsx", "utf8");
    const dash = fs.readFileSync("src/pages/app/DashboardPage.tsx", "utf8");
    expect(shell).toContain('label: "Amicable"');
    expect(shell).not.toMatch(/AI Assistant/);
    expect(page).toContain('title="Amicable"');
    expect(dash).toContain("Amicable's take on today");
    expect(dash).not.toMatch(/Ask AI\b/);
  });
});

describe("hands-free voice helpers", () => {
  it("splits replies into sentences without breaking prices", async () => {
    const { sentences } = await import("../src/voice");
    expect(sentences("Nice! You've got **3 orders** going. Garlic knots are $5.99 today. Want the kitchen?")).toEqual([
      "Nice!", "You've got 3 orders going.", "Garlic knots are $5.99 today.", "Want the kitchen?",
    ]);
  });

  it("ends on stop phrases only", async () => {
    const { STOP_PHRASE } = await import("../src/voice");
    for (const s of ["stop", "That's all", "bye Amicable", "okay, that's all.", "Goodbye Amicable", "thanks that's all"]) expect(STOP_PHRASE.test(s)).toBe(true);
    for (const s of ["stop the order", "is that all the orders?", "Show me the kitchen"]) expect(STOP_PHRASE.test(s)).toBe(false);
  });

  it("recognizes its own words coming back through the mic", async () => {
    const { isOwnVoice } = await import("../src/voice");
    const spoken = "Hey Sam. You've got three orders going. That's all for now.";
    expect(isOwnVoice("three orders going", spoken)).toBe(true);
    expect(isOwnVoice("That's all.", spoken)).toBe(true); // a stop phrase it said itself doesn't stop it
    expect(isOwnVoice("stop", spoken)).toBe(false);
    expect(isOwnVoice("show me the kitchen", spoken)).toBe(false);
    expect(isOwnVoice("", spoken)).toBe(false);
  });
});

describe("voice fast path and prompt size", () => {
  it("speaks simple actions straight from the result, with no second model call", async () => {
    const { say, m } = await setup(() => ({ name: "navigate", input: { page: "kitchen" } }));
    const out = await say("Kitchen board please, I want to look", "voice");
    expect(out.reply).toBe("Sure, here's Kitchen Display.");
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].system).toContain("VOICE MODE");
  });

  it("asks the exact confirmation question in voice mode, then acts on yes", async () => {
    const { say, s, business } = await setup(() => ({ name: "set_menu_item_available", input: { item: "garlic knots", available: false } }));
    expect((await say("Take the garlic knots off the menu", "voice")).reply).toBe("Take Garlic Knots (6) off the menu, so customers can't order it? Want me to go ahead?");
    expect((await say("yes", "voice")).reply).toBe("Done, Garlic Knots (6) is off the menu.");
    expect(menuItem(s.db, business.id, "garlic_knots").available).toBe(false);
  });

  it("accepts a yes to a question the model asked on its own", async () => {
    let n = 0;
    const handler: ModelHandler = (req) => {
      if (lastToolResults(req.messages)) return text("Done, they're off.");
      return ++n === 1 ? text("Want me to take the garlic knots off the menu?") : toolUse({ name: "set_menu_item_available", input: { item: "garlic knots", available: false } });
    };
    const m = scriptedClient(handler);
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Knot Shop");
    const a = new Assistant(env.s);
    const first = await a.chat(r.user.id, "Sam", r.business.id, null, "Garlic knots are out", "text");
    await a.chat(r.user.id, "Sam", r.business.id, first.sessionId, "yes please");
    expect(menuItem(env.s.db, r.business.id, "garlic_knots").available).toBe(false);
  });

  it("sends only recent history to the model", async () => {
    const { recent } = await import("../server/ai/assistant");
    const msgs = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` }));
    const out = recent(msgs);
    expect(out.length).toBeLessThanOrEqual(12);
    expect(out[0].role).toBe("user");
    expect(out[out.length - 1].content).toBe("m29");
  });
});

describe("zero-token shortcuts", () => {
  it("navigates, marks orders ready and confirms without calling the model", async () => {
    let num = 0;
    const { say, m, orders, s, business } = await setup(() => ({ name: "set_menu_item_available", input: { item: "garlic knots", available: false } }));
    const chats = () => m.calls.filter((c) => !c.tools?.some((x) => x.name === "save_notes"));
    expect((await say("Hey Amicable, show me the kitchen.")).actions).toEqual([{ kind: "navigate", label: "Opened Kitchen Display", link: "/app/kitchen" }]);
    expect((await say("Open the menu")).actions[0]).toMatchObject({ link: "/app/menu" });
    orders.createOrder({ source: "web", customerName: "Di", lines: [{ itemId: "pepperoni", size: "large", quantity: 1 }], idempotencyKey: "key-short-0001" });
    num = orders.getBoard().active[0].number;
    expect((await say(`Mark order ${num} as ready`)).reply).toMatch(new RegExp(`order ${num} for Di is ready`, "i"));
    expect(chats()).toHaveLength(0);
    await say("Take the garlic knots off the menu", "voice"); // one model call: the confirmation question
    expect(chats()).toHaveLength(1);
    expect((await say("yes")).reply).toBe("Done, Garlic Knots (6) is off the menu.");
    expect(chats()).toHaveLength(1);
    expect(menuItem(s.db, business.id, "garlic_knots").available).toBe(false);
  });

  it("leaves pages that are off, and longer requests, to the model", async () => {
    const { say, m } = await setup(() => null);
    await say("Open finance");
    await say("Show me the kitchen orders that are late and tell me why");
    expect(m.calls.filter((c) => !c.tools?.some((x) => x.name === "save_notes"))).toHaveLength(2);
  });
});
