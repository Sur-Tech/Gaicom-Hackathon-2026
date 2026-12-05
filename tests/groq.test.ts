// The Groq client: message translation, tool-call parsing and the one-retry rule.
// fetch is stubbed, so these tests never call the real API.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroqClient, completeInput, toOpenAIMessages, type MessageParam } from "../server/ai/client";

type Body = { model: string; messages: { role: string; content: unknown; tool_calls?: unknown[]; tool_call_id?: string }[]; tools?: unknown[]; tool_choice?: unknown; reasoning_effort?: string };

function stubFetch(replies: ((body: Body) => { status?: number; json: unknown })[]) {
  const bodies: Body[] = [];
  let i = 0;
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body;
    bodies.push(body);
    const r = replies[Math.min(i++, replies.length - 1)](body);
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json };
  });
  return bodies;
}
const reply = (message: Record<string, unknown>, finish_reason = "stop") => () => ({
  json: { choices: [{ finish_reason, message }], usage: { prompt_tokens: 5, completion_tokens: 7 } },
});

afterEach(() => vi.unstubAllGlobals());

describe("Groq client", () => {
  it("translates a tool-using conversation into OpenAI chat messages", () => {
    const messages: MessageParam[] = [
      { role: "user", content: "Remind me to call Sam" },
      { role: "assistant", content: [{ type: "text", text: "On it." }, { type: "tool_use", id: "c1", name: "create_task", input: { title: "Call Sam" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: '{"ok":false}', is_error: true }] },
    ];
    const out = toOpenAIMessages("sys", messages);
    expect(out[0]).toEqual({ role: "system", content: "sys" });
    expect(out[1]).toEqual({ role: "user", content: "Remind me to call Sam" });
    expect(out[2]).toEqual({
      role: "assistant", content: "On it.",
      tool_calls: [{ id: "c1", type: "function", function: { name: "create_task", arguments: '{"title":"Call Sam"}' } }],
    });
    expect(out[3]).toEqual({ role: "tool", tool_call_id: "c1", content: 'ERROR: {"ok":false}' });
  });

  it("sends images as data URLs", () => {
    const out = toOpenAIMessages("s", [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }, { type: "text", text: "Read it" }] }]);
    expect(out[1]).toEqual({ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }, { type: "text", text: "Read it" }] });
  });

  it("fills nullable fields the model left out", () => {
    const schema = { type: "object", properties: { title: { type: "string" }, due: { type: ["string", "null"] } }, required: ["title", "due"] };
    expect(completeInput({ title: "x" }, schema)).toEqual({ title: "x", due: null });
  });

  it("returns tool calls as tool_use blocks with usage", async () => {
    const bodies = stubFetch([reply({ content: null, tool_calls: [{ id: "t1", function: { name: "create_task", arguments: '{"title":"Call Sam"}' } }] }, "tool_calls")]);
    const c = new GroqClient("k", "main-model", "vision-model");
    const r = await c.create({
      max_tokens: 100, system: "s", messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "create_task", description: "d", input_schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } }],
    });
    expect(r.stop_reason).toBe("tool_use");
    expect(r.content).toEqual([{ type: "tool_use", id: "t1", name: "create_task", input: { title: "Call Sam" } }]);
    expect(r.usage).toEqual({ input_tokens: 5, output_tokens: 7 });
    expect(bodies[0].model).toBe("main-model");
    expect(bodies[0].tool_choice).toBe("auto");
  });

  it("retries once on the second model when a forced tool call is skipped", async () => {
    const bodies = stubFetch([
      reply({ content: "Here is a summary instead." }),
      reply({ tool_calls: [{ id: "t2", function: { name: "save", arguments: '{"a":1}' } }] }, "tool_calls"),
    ]);
    const c = new GroqClient("k", "main-model", "vision-model");
    const r = await c.create({
      max_tokens: 100, system: "s", messages: [{ role: "user", content: "x" }],
      tools: [{ name: "save", description: "d", input_schema: { type: "object", properties: { a: { type: "number" } }, required: ["a"] } }],
      tool_choice: { type: "tool", name: "save" },
    });
    expect(bodies.map((b) => b.model)).toEqual(["main-model", "vision-model"]);
    expect(bodies[0].tool_choice).toEqual({ type: "function", function: { name: "save" } });
    expect(r.content[0]).toMatchObject({ type: "tool_use", name: "save", input: { a: 1 } });
  });

  it("sends image requests to the vision model", async () => {
    const bodies = stubFetch([reply({ content: "A receipt." })]);
    await new GroqClient("k", "main-model", "vision-model").create({
      max_tokens: 10, system: "s", messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "A" } }] }],
    });
    expect(bodies[0].model).toBe("vision-model");
    expect(bodies[0].reasoning_effort).toBeUndefined();
  });

  it("does not retry a bad request, and surfaces it as an error", async () => {
    const bodies = stubFetch([() => ({ status: 401, json: { error: { message: "Invalid API Key", code: "invalid_api_key" } } })]);
    await expect(new GroqClient("bad", "m", "v").create({ max_tokens: 10, system: "s", messages: [{ role: "user", content: "x" }] })).rejects.toThrow(/401/);
    expect(bodies.length).toBe(1);
  });
});
