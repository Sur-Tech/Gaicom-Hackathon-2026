// One place where the platform talks to the AI model (Groq). Every AI feature (assistant,
// receptionist, website chat, document analysis, writers) goes through this class, so model
// choice, retries, error handling and per-business usage logging are consistent.
//
// Features speak one small internal message format (text / tool_use / tool_result / image
// blocks). This file translates it to and from Groq's OpenAI-compatible chat API, so the
// provider can change without touching any feature code.
import type { DB } from "../db";

// ---------- internal message format ----------

export type TextBlock = { type: "text"; text: string };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
export type ToolResultBlockParam = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export type ImageBlockParam = { type: "image"; source: { type: "base64"; media_type: string; data: string } };
export type ContentBlock = TextBlock | ToolUseBlock;
export type ContentBlockParam = TextBlock | ToolUseBlock | ToolResultBlockParam | ImageBlockParam;
export type MessageParam = { role: "user" | "assistant"; content: string | ContentBlockParam[] };
export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Marks tools whose schemas list every field; missing nullable fields are filled with null below. */
  strict?: boolean;
}
export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal";

export interface ModelRequest {
  max_tokens: number;
  system: string;
  messages: MessageParam[];
  tools?: ToolDef[];
  tool_choice?: { type: "auto" } | { type: "tool"; name: string };
  effort?: "low" | "medium" | "high";
}
export interface ModelResponse {
  content: ContentBlock[];
  stop_reason: StopReason;
  usage?: { input_tokens: number; output_tokens: number };
}
/** Anything that can answer a model request: the Groq client in production, a scripted fake in tests. */
export interface ModelClient {
  create(req: ModelRequest): Promise<ModelResponse>;
}

// ---------- errors ----------

export class AIUnavailableError extends Error {
  status = 503;
  constructor() {
    super("AI features aren't configured on this server yet (GROQ_API_KEY is not set). Everything else still works.");
  }
}

export class AIRequestError extends Error {
  status = 502;
  constructor(message = "The AI service didn't respond properly. Please try again in a moment.") {
    super(message);
  }
}

// ---------- Groq ----------

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
/** Reads images and follows forced tool calls reliably; also the retry model. */
export const DEFAULT_GROQ_VISION_MODEL = "qwen/qwen3.8-27b";

type OAIUserPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type OAIMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | OAIUserPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface OAIResponse {
  choices?: { finish_reason: string; message: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string };
}

class GroqHTTPError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
  }
}

/** Internal messages → OpenAI-style chat messages. */
export function toOpenAIMessages(system: string, messages: MessageParam[]): OAIMessage[] {
  const out: OAIMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push(m.role === "user" ? { role: "user", content: m.content } : { role: "assistant", content: m.content });
      continue;
    }
    if (m.role === "assistant") {
      const text = m.content.filter((b): b is TextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
      const calls = m.content
        .filter((b): b is ToolUseBlock => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function" as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // User turn: tool results become "tool" messages (they must directly follow the assistant's calls).
    for (const b of m.content) {
      if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.is_error ? `ERROR: ${b.content}` : b.content });
    }
    const rest = m.content.filter((b): b is TextBlock | ImageBlockParam => b.type === "text" || b.type === "image");
    if (!rest.length) continue;
    if (rest.some((b) => b.type === "image")) {
      out.push({
        role: "user",
        content: rest.map((b): OAIUserPart =>
          b.type === "text" ? { type: "text", text: b.text } : { type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } },
        ),
      });
    } else {
      out.push({ role: "user", content: rest.map((b) => (b as TextBlock).text).join("\n\n") });
    }
  }
  return out;
}

/** Tool schemas list every field, with nullable ones typed ["x","null"]. Models sometimes leave a
 *  nullable field out; fill those with null so feature code always sees the full shape. */
export function completeInput(input: unknown, schema: Record<string, unknown> | undefined): unknown {
  if (!schema || !input || typeof input !== "object" || Array.isArray(input)) return input;
  const props = (schema.properties ?? {}) as Record<string, { type?: string | string[] }>;
  const required = (schema.required ?? []) as string[];
  const obj = { ...(input as Record<string, unknown>) };
  for (const key of required) {
    const t = props[key]?.type;
    if (obj[key] === undefined && Array.isArray(t) && t.includes("null")) obj[key] = null;
  }
  return obj;
}

export class GroqClient implements ModelClient {
  constructor(
    private apiKey: string,
    readonly model = DEFAULT_GROQ_MODEL,
    readonly visionModel = DEFAULT_GROQ_VISION_MODEL,
    private timeoutMs = 90_000,
  ) {}

  async create(req: ModelRequest): Promise<ModelResponse> {
    const hasImage = req.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "image"));
    const first = hasImage ? this.visionModel : this.model;
    try {
      return await this.call(first, req);
    } catch (err) {
      // One retry: covers a model that skipped a forced tool call, returned unparseable tool
      // arguments, timed out, or was rate-limited / briefly unavailable.
      const retryable = !(err instanceof GroqHTTPError) || err.code === "tool_use_failed" || err.status === 429 || err.status >= 500;
      if (!retryable) throw err;
      // Only the vision model can read images, so image requests retry on the same model.
      const second = hasImage ? first : first === this.model ? this.visionModel : this.model;
      console.warn(`[ai] ${first} failed (${err instanceof Error ? err.message.slice(0, 160) : String(err)}); retrying on ${second}`);
      return await this.call(second, req);
    }
  }

  private async call(model: string, req: ModelRequest): Promise<ModelResponse> {
    const schemas = new Map((req.tools ?? []).map((t) => [t.name, t.input_schema]));
    const body: Record<string, unknown> = {
      model,
      messages: toOpenAIMessages(req.system, req.messages),
      max_completion_tokens: req.max_tokens,
    };
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      body.tool_choice = req.tool_choice?.type === "tool" ? { type: "function", function: { name: req.tool_choice.name } } : "auto";
    }
    if (model.startsWith("openai/gpt-oss")) body.reasoning_effort = req.effort ?? "low";

    const res = await fetch(GROQ_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = (await res.json().catch(() => null)) as OAIResponse | null;
    if (!res.ok) throw new GroqHTTPError(res.status, json?.error?.code ?? null, `HTTP ${res.status}: ${json?.error?.message ?? "no body"}`);
    const choice = json?.choices?.[0];
    if (!choice) throw new GroqHTTPError(502, null, "empty response");

    const content: ContentBlock[] = [];
    const text = choice.message.content?.trim();
    if (text) content.push({ type: "text", text });
    for (const c of choice.message.tool_calls ?? []) {
      let input: unknown;
      try {
        input = c.function.arguments ? JSON.parse(c.function.arguments) : {};
      } catch {
        throw new GroqHTTPError(502, "tool_use_failed", `unparseable arguments for ${c.function.name}`);
      }
      content.push({ type: "tool_use", id: c.id, name: c.function.name, input: completeInput(input, schemas.get(c.function.name)) });
    }
    if (req.tool_choice?.type === "tool" && !content.some((b) => b.type === "tool_use")) {
      throw new GroqHTTPError(502, "tool_use_failed", `model did not call ${req.tool_choice.name}`);
    }
    const stop: StopReason = content.some((b) => b.type === "tool_use")
      ? "tool_use"
      : choice.finish_reason === "length" ? "max_tokens" : choice.finish_reason === "content_filter" ? "refusal" : "end_turn";
    return {
      content,
      stop_reason: stop,
      usage: { input_tokens: json?.usage?.prompt_tokens ?? 0, output_tokens: json?.usage?.completion_tokens ?? 0 },
    };
  }
}

// ---------- the AI service used by features ----------

export interface AIOptions {
  /** Override the model client (tests pass a scripted fake; null turns AI off). */
  client?: ModelClient | null;
  db?: DB | null;
}

function clientFromEnv(): ModelClient | null {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) return null;
  return new GroqClient(key, process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL, process.env.GROQ_VISION_MODEL?.trim() || DEFAULT_GROQ_VISION_MODEL);
}

export class AI {
  readonly client: ModelClient | null;
  private db: DB | null;

  constructor(opts: AIOptions = {}) {
    this.client = opts.client === undefined ? clientFromEnv() : opts.client;
    this.db = opts.db ?? null;
  }

  get available(): boolean {
    return this.client !== null;
  }

  /** One model call. Logs token usage against the business. */
  async create(
    businessId: string | null,
    feature: string,
    params: {
      system: string;
      messages: MessageParam[];
      tools?: ToolDef[];
      toolChoice?: { type: "auto" } | { type: "tool"; name: string };
      maxTokens?: number;
      effort?: "low" | "medium" | "high";
    },
  ): Promise<ModelResponse> {
    if (!this.client) throw new AIUnavailableError();
    const started = Date.now();
    let response: ModelResponse;
    try {
      response = await this.client.create({
        max_tokens: params.maxTokens ?? 4000,
        system: params.system,
        messages: params.messages,
        ...(params.tools ? { tools: params.tools } : {}),
        ...(params.toolChoice ? { tool_choice: params.toolChoice } : {}),
        effort: params.effort ?? "low",
      });
    } catch (err) {
      console.error(`[ai] ${feature} failed after ${Date.now() - started} ms:`, err instanceof Error ? err.message : err);
      throw new AIRequestError();
    }
    console.info(`[ai] ${feature}: ${response.stop_reason} in ${Date.now() - started} ms`);
    if (this.db) {
      try {
        this.db
          .prepare("INSERT INTO ai_usage (business_id, feature, input_tokens, output_tokens, created_at) VALUES (?, ?, ?, ?, ?)")
          .run(businessId, feature, response.usage?.input_tokens ?? 0, response.usage?.output_tokens ?? 0, Date.now());
      } catch {
        /* usage logging must never break a feature */
      }
    }
    return response;
  }

  /** Plain text generation. */
  async write(businessId: string, feature: string, system: string, prompt: string | ContentBlockParam[], maxTokens = 4000): Promise<string> {
    const res = await this.create(businessId, feature, { system, messages: [{ role: "user", content: prompt }], maxTokens });
    if (res.stop_reason === "refusal") throw new AIRequestError("The AI declined to write that. Try rephrasing your request.");
    const text = textOf(res.content);
    if (!text) throw new AIRequestError();
    return text;
  }

  /** Structured output via a forced tool call; returns the tool input. */
  async extract<T>(
    businessId: string,
    feature: string,
    system: string,
    content: string | ContentBlockParam[],
    tool: { name: string; description: string; schema: Record<string, unknown> },
    maxTokens = 4000,
  ): Promise<T> {
    const res = await this.create(businessId, feature, {
      system,
      messages: [{ role: "user", content }],
      tools: [{ name: tool.name, description: tool.description, input_schema: tool.schema, strict: true }],
      toolChoice: { type: "tool", name: tool.name },
      maxTokens,
    });
    if (res.stop_reason === "refusal") throw new AIRequestError("The AI declined to process that content.");
    if (res.stop_reason === "max_tokens") throw new AIRequestError("That was too long for the AI to finish. Try a shorter input.");
    const use = res.content.find((b): b is ToolUseBlock => b.type === "tool_use" && b.name === tool.name);
    if (!use) throw new AIRequestError();
    return use.input as T;
  }
}

/** Joined text blocks from a response. */
export function textOf(content: ContentBlock[]): string {
  return content
    .filter((b): b is TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}
