// Streaming voice replies: sentences go out as soon as they're written (so speech starts early),
// a short filler covers a slower second model call, drafts are never read aloud, and errors come
// back as a line instead of a broken connection.
import { describe, expect, it } from "vitest";
import { makeEnv, register, scriptedClient, text, toolUse, lastToolResults } from "./helpers";
import { SentenceStream, sentenceEnd, speakSentences, fillerFor } from "../server/ai/speech";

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

  it("an AI outage comes back as an error line", async () => {
    const env = await makeEnv({ client: { create: async () => { throw new Error("503 overloaded"); } } as never });
    const { cookies, bid } = await register(env.app, { email: "stream2@test.example", business: { name: "Stream Slice", categories: ["restaurant"], timezone: "America/New_York" } });
    const res = await env.app.inject({ method: "POST", url: `/api/b/${bid}/assistant/stream`, cookies, payload: { text: "How's today going?", mode: "voice" } });
    const ev = lines(res.body);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: "error", status: 502 });
  });
});
