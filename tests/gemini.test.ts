// Gemini through its OpenAI-compatible endpoint, the Groq backup, and choosing from .env.
// fetch is stubbed, so these tests never call the real APIs.
import { afterEach, describe, expect, it, vi } from "vitest";
import { FallbackClient, GeminiClient, GroqClient, clientFromEnv, geminiSchema, providerName } from "../server/ai/client";

type Call = { url: string; auth: string; body: Record<string, unknown> };
function stubFetch(respond: (call: Call) => { status?: number; json: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string; headers: Record<string, string> }) => {
    const call = { url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) as Record<string, unknown> };
    calls.push(call);
    const r = respond(call);
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json };
  });
  return calls;
}
const ok = (message: Record<string, unknown>) => ({ json: { choices: [{ finish_reason: "stop", message }], usage: { prompt_tokens: 3, completion_tokens: 4 } } });
const TOOL = {
  name: "create_task", description: "Add a task", strict: true,
  input_schema: {
    type: "object", additionalProperties: false, required: ["title", "notes", "priority"],
    properties: { title: { type: "string" }, notes: { type: ["string", "null"] }, priority: { type: ["string", "null"], enum: ["low", "high", null] } },
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("Gemini client", () => {
  it("calls Gemini's OpenAI-compatible endpoint with a Gemini-safe tool schema", async () => {
    const calls = stubFetch(() => ok({ content: null, tool_calls: [{ function: { name: "create_task", arguments: '{"title":"Call Sam","priority":"high"}' } }] }));
    const out = await new GeminiClient("gm-key").create({ max_tokens: 500, system: "s", messages: [{ role: "user", content: "remind me to call Sam" }], tools: [TOOL], effort: "low" });
    expect(calls[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(calls[0].auth).toBe("Bearer gm-key");
    expect(calls[0].body).toMatchObject({ model: "gemini-3.6-flash", max_tokens: 3500, reasoning_effort: "low" });
    const params = (calls[0].body.tools as { function: { parameters: Record<string, unknown> } }[])[0].function.parameters;
    expect(params).toEqual({
      type: "object", required: ["title", "notes", "priority"],
      properties: { title: { type: "string" }, notes: { type: "string", nullable: true }, priority: { type: "string", nullable: true, enum: ["low", "high"] } },
    });
    // Missing call ids get one; missing nullable fields are filled with null.
    expect(out.stop_reason).toBe("tool_use");
    expect(out.content[0]).toMatchObject({ type: "tool_use", name: "create_task", input: { title: "Call Sam", priority: "high", notes: null } });
    expect((out.content[0] as { id: string }).id).toBeTruthy();
  });

  it("retries on the fallback Gemini model, then Groq answers if Gemini is down", async () => {
    const calls = stubFetch((c) => (c.url.includes("googleapis") ? { status: 429, json: [{ error: { code: 429, message: "Resource exhausted" } }] } : ok({ content: "Groq here." })));
    const client = new FallbackClient(new GeminiClient("gm"), new GroqClient("gq"));
    const out = await client.create({ max_tokens: 100, system: "s", messages: [{ role: "user", content: "hi" }] });
    expect(out.content).toEqual([{ type: "text", text: "Groq here." }]);
    expect(calls.map((c) => c.body.model)).toEqual(["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite", "openai/gpt-oss-120b"]);
  });

  it("sends Gemini's thought signature back with the tool call (Gemini 3 requires it); Groq never gets it", async () => {
    const sig = { google: { thought_signature: "SIG123" } };
    const calls = stubFetch((c) => (c.body.messages as unknown[]).length > 2 ? ok({ content: "It's 63." }) : ok({ content: null, tool_calls: [{ id: "t1", function: { name: "create_task", arguments: '{"title":"x"}' }, extra_content: sig }] }));
    const g = new GeminiClient("gm");
    const first = await g.create({ max_tokens: 100, system: "s", messages: [{ role: "user", content: "hi" }], tools: [TOOL] });
    expect(first.content[0]).toMatchObject({ type: "tool_use", extra: sig });
    const history = [{ role: "user" as const, content: "hi" }, { role: "assistant" as const, content: first.content }, { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "t1", content: "{}" }] }];
    await g.create({ max_tokens: 100, system: "s", messages: history, tools: [TOOL] });
    expect((calls[1].body.messages as { tool_calls?: { extra_content?: unknown }[] }[])[2].tool_calls![0].extra_content).toEqual(sig);
    await new GroqClient("gq").create({ max_tokens: 100, system: "s", messages: history, tools: [TOOL] });
    expect((calls[2].body.messages as { tool_calls?: { extra_content?: unknown }[] }[])[2].tool_calls![0].extra_content).toBeUndefined();
  });

  it("nested arrays of objects are cleaned too", () => {
    expect(geminiSchema({ type: "array", items: { type: "object", additionalProperties: false, properties: { q: { type: ["number", "null"] } } } }))
      .toEqual({ type: "array", items: { type: "object", properties: { q: { type: "number", nullable: true } } } });
  });
});

describe("choosing the AI from .env", () => {
  it("uses Gemini first with Groq as backup, or one alone, or none", () => {
    expect(providerName(clientFromEnv({ GEMINI_API_KEY: "a", GROQ_API_KEY: "b" }))).toBe("Gemini (backup: Groq)");
    expect(providerName(clientFromEnv({ GEMINI_API_KEY: "a", GROQ_API_KEY: "b", AI_PROVIDER: "groq" }))).toBe("Groq (backup: Gemini)");
    expect(providerName(clientFromEnv({ GEMINI_API_KEY: "a" }))).toBe("Gemini");
    expect(providerName(clientFromEnv({ GROQ_API_KEY: "b" }))).toBe("Groq");
    expect(clientFromEnv({})).toBeNull();
    expect((clientFromEnv({ GEMINI_API_KEY: "a", GEMINI_MODEL: "gemini-x" }) as GeminiClient).model).toBe("gemini-x");
  });
});
