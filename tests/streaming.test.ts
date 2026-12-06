// Streaming voice replies: sentences go out as soon as they're written (so speech starts early),
// a short filler covers a slower second model call, drafts are never read aloud, and errors come
// back as a line instead of a broken connection.
import { describe, expect, it } from "vitest";
import { makeEnv, register, scriptedClient, text, toolUse, lastToolResults } from "./helpers";
import { SentenceStream, sentenceEnd, speakSentences, fillerFor } from "../server/ai/speech";
import { endpointMs } from "../src/voice";
import { multiStep, voiceSpeed } from "../server/ai/assistant";

describe("sentence stream", () => {
  it("hands over each sentence as soon as it's complete", () => {
    const out: string[] = [];
    const s = new SentenceStream((x) => out.push(x));
    s.push("You've got three ord");
    expect(out).toEqual([]);
    s.push("ers in the kitchen. The next o");
    expect(out).toEqual(["You've got three orders in the kitchen."]);
    s.push("ne's ready in about ten minutes.");
    s.flush();
    expect(out).toEqual(["You've got three orders in the kitchen.", "The next one's ready in about ten minutes."]);
  });
  it("doesn't cut at Mr. or a two-word opener, and never reads a draft aloud", () => {
    expect(sentenceEnd("Mr. Park called about the order today. Then")).toBe("Mr. Park called about the order today.".length);
    expect(speakSentences("Here's the email to Jersey Dairy:\n```\nHi team,\nPlease send 20 lb of mozzarella.\n```\nWant me to send it?")).toEqual(["Here's the email to Jersey Dairy: Want me to send it?"]);
    const out: string[] = [];
    const s = new SentenceStream((x) => out.push(x));
    s.push("Draft below. ```\nHi team. Please send. Thanks.");
    expect(out).toEqual(["Draft below."]); // the open draft is held back
    s.push("\n``` Send it?");
    s.flush();
    expect(out).toEqual(["Draft below.", "Send it?"]);
  });
  it("fillers fit the tool and don't repeat", () => {
    expect(["Checking the kitchen.", "One sec, looking at the kitchen."]).toContain(fillerFor(["kitchen_orders"], null));
    for (let i = 0; i < 20; i++) expect(fillerFor(["kitchen_orders"], "Checking the kitchen.")).toBe("One sec, looking at the kitchen.");
  });
});

describe("endpointing (how long a pause means 'done talking')", () => {
  it("is quick after a complete sentence and patient mid-thought", () => {
    expect(endpointMs("What's on the menu today")).toBe(700);
    expect(endpointMs("yes")).toBe(700);
    expect(endpointMs("Order twenty pounds of")).toBe(1600);
    expect(endpointMs("Text Maria and")).toBe(1600);
    expect(endpointMs("Remind me tomorrow,")).toBe(1600);
    expect(endpointMs("Add")).toBe(1100);
  });
});

describe("fast or smart model for a voice turn", () => {
  it("sends several-things-at-once requests to the smart model", () => {
    expect(multiStep("Add a calzone for $14 and put it on tomorrow's specials")).toBe(true);
    expect(multiStep("Email the dairy, then remind me Friday")).toBe(true);
    expect(multiStep("What's in the kitchen?")).toBe(false);
    expect(multiStep("Remind me to call the plumber tomorrow")).toBe(false);
    expect(multiStep("Mark order 12 ready")).toBe(false);
    expect(voiceSpeed("What's in the kitchen?", "auto")).toBe("fast");
    expect(voiceSpeed("Add a calzone and put it on the specials", "auto")).toBe("smart");
    expect(voiceSpeed("What's in the kitchen?", "smart")).toBe("smart");
  });
});

describe("one-minute cache for the overview, weather and crowd", () => {
  type M = { role: string; content: unknown };
  const lastUser = (ms: M[]) => [...ms].reverse().find((m) => m.role === "user" && typeof m.content === "string")?.content as string;
  it("reuses a fresh overview, and drops it once Amicable changes something", async () => {
    const m = scriptedClient((req) => {
      if (lastToolResults(req.messages)) return text("Done and dusted.");
      return /remind/i.test(lastUser(req.messages as M[]))
        ? toolUse({ name: "create_task", input: { title: "Call the dairy", notes: null, due_date: null, due_time: null, priority: "normal" } })
        : toolUse({ name: "business_overview", input: {} });
    });
    const env = await makeEnv({ client: m.client });
    const { cookies, bid } = await register(env.app, { email: "cache@test.example", business: { name: "Cache Cafe", categories: ["restaurant"], timezone: "America/New_York" } });
    let sessionId: string | null = null;
    let carry: string | null = null;
    const ask = async (t: string) => {
      const res = await env.app.inject({ method: "POST", url: `/api/b/${bid}/assistant`, cookies, payload: { text: t, mode: "voice", sessionId, carry } });
      const body = res.json() as { sessionId: string; carry: string; timing: { tools: { name: string; cached?: boolean }[] } };
      sessionId = body.sessionId;
      carry = body.carry;
      return body.timing.tools;
    };
    const warm = await env.app.inject({ method: "POST", url: `/api/b/${bid}/amicable/warm`, cookies, payload: {} });
    expect(warm.statusCode).toBe(200);
    expect(await ask("Give me the rundown")).toEqual([{ name: "business_overview", ms: expect.any(Number), ok: true, cached: true }]);
    expect(await ask("Remind me to call the dairy")).toEqual([expect.objectContaining({ name: "create_task", ok: true })]);
    expect((await ask("And the rundown again?"))[0]).not.toHaveProperty("cached");
    expect((await ask("Rundown once more"))[0]).toHaveProperty("cached", true);
  });
});

describe("POST /assistant/stream", () => {
  const lines = (body: string) => body.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

  it("streams a filler, then each sentence, then the full reply", async () => {
    const m = scriptedClient((req) => (lastToolResults(req.messages)
      ? text("You've got a quiet kitchen right now. Nothing's in the oven, so it's a good time to prep.")
      : toolUse({ name: "kitchen_orders", input: {} })));
    const env = await makeEnv({ client: m.client });
    const { cookies, bid } = await register(env.app, { email: "stream@test.example", business: { name: "Stream Slice", categories: ["restaurant"], timezone: "America/New_York" } });
    const res = await env.app.inject({ method: "POST", url: `/api/b/${bid}/assistant/stream`, cookies, payload: { text: "What's in the kitchen?", mode: "voice" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/x-ndjson");
    const ev = lines(res.body);
    expect(ev.map((e) => e.type)).toEqual(["filler", "say", "say", "done"]);
    expect(ev[0].text).toMatch(/kitchen/i);
    expect(ev[1].text).toBe("You've got a quiet kitchen right now.");
    const done = ev[3] as { reply: string; tools: string[]; timing: { path: string; model: number[] }; sessionId: string };
    expect(done.reply).toMatch(/quiet kitchen/);
    expect(done.tools).toEqual(["kitchen_orders"]);
    expect(done.timing.path).toBe("model");
    expect(done.timing.model).toHaveLength(2);
    expect(done.sessionId).toBeTruthy();
  });

  it("never says a made-up number: holds the sentence back and retries once", async () => {
    let calls = 0;
    const m = scriptedClient((req) => {
      calls++;
      if (lastToolResults(req.messages)) return text("You've got 1 order in the kitchen right now.");
      const last = req.messages[req.messages.length - 1];
      if (typeof last.content === "string" && last.content.startsWith("(Automatic check")) return toolUse({ name: "kitchen_orders", input: {} });
      return text("Sales are strong. You did 157 orders today!");
    });
    const env = await makeEnv({ client: m.client });
    const { cookies, bid } = await register(env.app, { email: "ground@test.example", business: { name: "Ground Grill", categories: ["restaurant"], timezone: "America/New_York" } });
    await env.app.inject({ method: "POST", url: `/api/b/${bid}/orders`, cookies, payload: { channel: "phone", customer: { name: "Ann" }, items: [{ name: "Cheese pizza", qty: 1, price_cents: 1500 }] } });
    const res = await env.app.inject({ method: "POST", url: `/api/b/${bid}/assistant/stream`, cookies, payload: { text: "How are sales today?", mode: "voice" } });
    const ev = lines(res.body);
    const said = ev.filter((e) => e.type === "say").map((e) => e.text);
    expect(said.join(" ")).not.toMatch(/157/);
    expect(said[0]).toBe("Sales are strong."); // the sentence before the made-up number still went out
    expect((ev.at(-1) as { reply: string }).reply).not.toMatch(/157/);
    expect(calls).toBe(3); // the reply, the retry (which looked it up), the answer from the tool
  });

  it("an AI outage comes back as an error line", async () => {
    const env = await makeEnv({ client: { create: async () => { throw new Error("503 overloaded"); } } as never });
    const { cookies, bid } = await register(env.app, { email: "stream2@test.example", business: { name: "Stream Slice", categories: ["restaurant"], timezone: "America/New_York" } });
    const res = await env.app.inject({ method: "POST", url: `/api/b/${bid}/assistant/stream`, cookies, payload: { text: "How's today going?", mode: "voice" } });
    const ev = lines(res.body);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: "error", status: 502 });
  });
});
