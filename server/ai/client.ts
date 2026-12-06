// One place where the platform talks to the AI model (Gemini or Groq). Every AI feature (assistant,
// receptionist, website chat, document analysis, writers) goes through this class, so model
// choice, retries, error handling and per-business usage logging are consistent.
//
// Features speak one small internal message format (text / tool_use / tool_result / image
// blocks). This file translates it to and from Groq's OpenAI-compatible chat API, so the
// provider can change without touching any feature code.
import type { DB } from "../db";

// ---------- internal message format ----------

export type TextBlock = { type: "text"; text: string };
export type ToolUseBlock = {
  type: "tool_use"; id: string; name: string; input: unknown;
  /** Provider data that must go back with this call next turn (Gemini 3's thought signature). */
  extra?: Record<string, unknown>;
};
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
  /** "fast": a quick model with minimal thinking (simple voice turns); "smart" (default): the main model. */
  speed?: "fast" | "smart";
  system: string;
  messages: MessageParam[];
  tools?: ToolDef[];
  tool_choice?: { type: "auto" } | { type: "tool"; name: string };
  effort?: "low" | "medium" | "high";
  /** Longest one model call may take (ms); defaults to the client's own timeout. */
  timeoutMs?: number;
  /** Epoch ms by which the whole request (every fallback model included) must be done. */
  deadline?: number;
  /** The caller gave up (a newer voice turn replaced this one, or the browser hung up). */
  signal?: AbortSignal;
}
export interface ModelResponse {
  content: ContentBlock[];
  stop_reason: StopReason;
  usage?: { input_tokens: number; output_tokens: number };
}
/** Called with each piece of reply text as it's generated. */
export type OnText = (delta: string) => void;
/** Anything that can answer a model request: the Groq client in production, a scripted fake in tests. */
export interface ModelClient {
  create(req: ModelRequest): Promise<ModelResponse>;
  /** Same answer, with the reply text handed over piece by piece while it's generated. */
  stream?(req: ModelRequest, onText: OnText): Promise<ModelResponse>;
}

// ---------- errors ----------

export class AIUnavailableError extends Error {
  status = 503;
  constructor() {
    super("AI features aren't configured on this server yet (set GEMINI_API_KEY or GROQ_API_KEY). Everything else still works.");
  }
}

export class AIRequestError extends Error {
  constructor(message = "The AI service didn't respond properly. Please try again in a moment.", public status = 502) {
    super(message);
  }
}
/** Every model was rate-limited. */
export class AIRateLimitError extends AIRequestError {
  constructor() {
    super("The AI service is rate-limited for a few seconds. Please try again shortly.", 429);
  }
}
/** No model answered within the time allowed. */
export class AITimeoutError extends AIRequestError {
  constructor() {
    super("The AI took too long to answer. Please try again.", 504);
  }
}
/** The caller cancelled the request (it was replaced by a newer one). */
export class AIAbortedError extends Error {
  status = 499;
  constructor() {
    super("Cancelled: a newer message replaced this one.");
  }
}

/** Time left before a request's deadline, under the per-call cap. */
export function callBudget(req: Pick<ModelRequest, "timeoutMs" | "deadline">, fallbackMs: number, now = Date.now()): number {
  const cap = req.timeoutMs ?? fallbackMs;
  return req.deadline ? Math.max(0, Math.min(cap, req.deadline - now)) : cap;
}
/** Too little time left (or the caller gave up) to start another model. */
export function outOfTime(req: Pick<ModelRequest, "deadline" | "signal">, now = Date.now()): boolean {
  return !!req.signal?.aborted || (!!req.deadline && req.deadline - now < 1500);
}
/** The fetch signal for one model call: its own time limit, plus the caller's cancel. */
function callSignal(req: ModelRequest, fallbackMs: number): AbortSignal {
  const t = AbortSignal.timeout(Math.max(1, callBudget(req, fallbackMs)));
  return req.signal ? AbortSignal.any([t, req.signal]) : t;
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
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: Record<string, unknown> }[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface OAIResponse {
  choices?: { finish_reason: string; message: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string }; extra_content?: Record<string, unknown> }[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string };
}

class GroqHTTPError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
  }
}

/** Internal messages → OpenAI-style chat messages. */
/** keepExtra: send provider data back on tool calls (Gemini needs it; Groq would reject it). */
export function toOpenAIMessages(system: string, messages: MessageParam[], keepExtra = false): OAIMessage[] {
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
        .map((b) => ({ id: b.id, type: "function" as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) }, ...(keepExtra && b.extra ? { extra_content: b.extra } : {}) }));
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

/** A provider that speaks the OpenAI chat-completions format (Groq, Gemini). */
interface ProviderConfig {
  name: string;
  url: string;
  /** Extra request fields for a model (reasoning effort, token limit name). */
  extra: (model: string, req: ModelRequest) => Record<string, unknown>;
  /** Adjust tool schemas to what the provider accepts. */
  schema?: (s: Record<string, unknown>) => Record<string, unknown>;
  /** Send provider data (extra_content) back on tool calls. */
  keepExtra?: boolean;
}

const GROQ: ProviderConfig = {
  name: "Groq",
  url: GROQ_URL,
  extra: (model, req) => ({ max_completion_tokens: req.max_tokens, ...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: req.effort ?? "low" } : {}) }),
};

// ---------- Gemini (Google), through its OpenAI-compatible endpoint ----------

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
export const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
/** Retry model when the main one fails (and the one that reads images if the main can't). */
export const DEFAULT_GEMINI_FALLBACK_MODEL = "gemini-3.5-flash";
/** The quick model for simple voice turns (measured fastest with tools; see docs/eval-*.md). */
export const DEFAULT_GEMINI_FAST_MODEL = process.env.GEMINI_FAST_MODEL?.trim() || "gemini-3.5-flash-lite";

/**
 * Gemini accepts a subset of JSON Schema for tools: no type arrays (["string","null"]),
 * no null in enums, no additionalProperties. Rewrite those (nullable: true instead).
 */
export function geminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties" || k === "strict") continue;
    if (k === "type" && Array.isArray(v)) {
      const types = v.filter((t) => t !== "null");
      out.type = types[0] ?? "string";
      if (types.length < v.length) out.nullable = true;
    } else if (k === "enum" && Array.isArray(v)) {
      out.enum = v.filter((x) => x !== null);
    } else if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, Record<string, unknown>>).map(([p, s]) => [p, geminiSchema(s)]));
    } else if (k === "items" && v && typeof v === "object" && !Array.isArray(v)) {
      out.items = geminiSchema(v as Record<string, unknown>);
    } else out[k] = v;
  }
  return out;
}

const GEMINI: ProviderConfig = {
  name: "Gemini",
  url: GEMINI_URL,
  // Gemini counts its hidden thinking against max_tokens, so leave room for it.
  extra: (_model, req) => ({ max_tokens: req.max_tokens + 3000, reasoning_effort: req.speed === "fast" ? "minimal" : req.effort ?? "low" }),
  keepExtra: true,
  schema: geminiSchema,
};

export class GroqClient implements ModelClient {
  protected provider: ProviderConfig = GROQ;

  constructor(
    protected apiKey: string,
    readonly model = DEFAULT_GROQ_MODEL,
    readonly visionModel = DEFAULT_GROQ_VISION_MODEL,
    protected timeoutMs = 25_000,
  ) {}

  get name(): string {
    return this.provider.name;
  }

  async create(req: ModelRequest): Promise<ModelResponse> {
    const hasImage = req.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "image"));
    const first = hasImage ? this.visionModel : this.model;
    try {
      return await this.call(first, req);
    } catch (err) {
      // One retry: covers a model that skipped a forced tool call, returned unparseable tool
      // arguments, timed out, or was rate-limited / briefly unavailable.
      const retryable = !(err instanceof GroqHTTPError) || err.code === "tool_use_failed" || err.status === 429 || err.status >= 500;
      if (!retryable || outOfTime(req)) throw err;
      // Only the vision model can read images, so image requests retry on the same model.
      const second = hasImage ? first : first === this.model ? this.visionModel : this.model;
      console.warn(`[ai] ${first} failed (${err instanceof Error ? err.message.slice(0, 160) : String(err)}); retrying on ${second}`);
      return await this.call(second, req);
    }
  }

  async stream(req: ModelRequest, onText: OnText): Promise<ModelResponse> {
    const first = req.speed === "fast" ? this.fastModel() : this.model;
    let said = false;
    const tell: OnText = (d) => { said = true; onText(d); };
    try {
      return await streamCall(this.streamConfig(), first, req, tell);
    } catch (err) {
      const retryable = !said && (!(err instanceof GroqHTTPError) || err.code === "tool_use_failed" || err.status === 429 || err.status >= 500);
      if (!retryable || outOfTime(req)) throw err;
      const second = first === this.model ? this.visionModel : this.model;
      console.warn(`[ai] ${first} stream failed (${err instanceof Error ? err.message.slice(0, 160) : String(err)}); retrying on ${second}`);
      return await streamCall(this.streamConfig(), second, req, onText);
    }
  }

  /** The quickest model for simple voice turns. */
  protected fastModel(): string {
    return this.model;
  }

  protected streamConfig() {
    return { provider: this.provider, apiKey: this.apiKey, timeoutMs: this.timeoutMs };
  }

  protected async call(model: string, req: ModelRequest): Promise<ModelResponse> {
    const schemas = new Map((req.tools ?? []).map((t) => [t.name, t.input_schema]));
    const fixSchema = this.provider.schema ?? ((s: Record<string, unknown>) => s);
    const body: Record<string, unknown> = {
      model,
      messages: toOpenAIMessages(req.system, req.messages, this.provider.keepExtra === true),
      ...this.provider.extra(model, req),
    };
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: fixSchema(t.input_schema) } }));
      body.tool_choice = req.tool_choice?.type === "tool" ? { type: "function", function: { name: req.tool_choice.name } } : "auto";
    }

    const res = await fetch(this.provider.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: callSignal(req, this.timeoutMs),
    });
    // Gemini wraps errors in a list; Groq sends one object.
    const raw = (await res.json().catch(() => null)) as OAIResponse | OAIResponse[] | null;
    const json = Array.isArray(raw) ? raw[0] ?? null : raw;
    if (!res.ok) throw new GroqHTTPError(res.status, json?.error?.code ? String(json.error.code) : null, `${this.provider.name} HTTP ${res.status}: ${json?.error?.message ?? "no body"}`);
    const choice = json?.choices?.[0];
    if (!choice) throw new GroqHTTPError(502, null, "empty response");

    const content: ContentBlock[] = [];
    const text = choice.message.content?.trim();
    if (text) content.push({ type: "text", text });
    for (const [i, c] of (choice.message.tool_calls ?? []).entries()) {
      // Some providers leave the call id out; tool results still need one to point at.
      if (!c.id) c.id = `call_${Date.now().toString(36)}_${i}`;
      let input: unknown;
      try {
        input = c.function.arguments ? JSON.parse(c.function.arguments) : {};
      } catch {
        throw new GroqHTTPError(502, "tool_use_failed", `unparseable arguments for ${c.function.name}`);
      }
      content.push({ type: "tool_use", id: c.id, name: c.function.name, input: completeInput(input, schemas.get(c.function.name)), ...(c.extra_content ? { extra: c.extra_content } : {}) });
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

/** One streamed call: text deltas go to onText as they arrive; tool calls are stitched together. */
async function streamCall(
  client: { provider: ProviderConfig; apiKey: string; timeoutMs: number },
  model: string, req: ModelRequest, onText: OnText,
): Promise<ModelResponse> {
  const schemas = new Map((req.tools ?? []).map((t) => [t.name, t.input_schema]));
  const fixSchema = client.provider.schema ?? ((x: Record<string, unknown>) => x);
  const body: Record<string, unknown> = {
    model, stream: true, stream_options: { include_usage: true },
    messages: toOpenAIMessages(req.system, req.messages, client.provider.keepExtra === true),
    ...client.provider.extra(model, req),
  };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: fixSchema(t.input_schema) } }));
    body.tool_choice = req.tool_choice?.type === "tool" ? { type: "function", function: { name: req.tool_choice.name } } : "auto";
  }
  const res = await fetch(client.provider.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${client.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: callSignal(req, client.timeoutMs),
  });
  if (!res.ok || !res.body) {
    const raw = (await res.json().catch(() => null)) as OAIResponse | OAIResponse[] | null;
    const json = Array.isArray(raw) ? raw[0] ?? null : raw;
    throw new GroqHTTPError(res.status, json?.error?.code ? String(json.error.code) : null, `${client.provider.name} HTTP ${res.status}: ${json?.error?.message ?? "no body"}`);
  }
  let text = "";
  let finish = "";
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  const calls = new Map<number, { id: string; name: string; args: string; extra?: Record<string, unknown> }>();
  const decoder = new TextDecoder();
  let buf = "";
  const handle = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let chunk: { choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: Record<string, unknown> }[] }; finish_reason?: string | null }[]; usage?: typeof usage; error?: { message?: string } };
    try { chunk = JSON.parse(data); } catch { return; }
    if (chunk.error) throw new GroqHTTPError(502, null, `${client.provider.name} stream error: ${chunk.error.message ?? "unknown"}`);
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finish = choice.finish_reason;
    const d = choice.delta;
    if (d?.content) { text += d.content; onText(d.content); }
    for (const [i, tc] of (d?.tool_calls ?? []).entries()) {
      const idx = tc.index ?? i;
      const cur = calls.get(idx) ?? { id: "", name: "", args: "" };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name += tc.function.name;
      if (tc.function?.arguments) cur.args += tc.function.arguments;
      if (tc.extra_content) cur.extra = { ...cur.extra, ...tc.extra_content };
      calls.set(idx, cur);
    }
  };
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      handle(buf.slice(0, nl).trim());
      buf = buf.slice(nl + 1);
    }
  }
  handle(buf.trim());
  const content: ContentBlock[] = [];
  if (text.trim()) content.push({ type: "text", text: text.trim() });
  for (const [i, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
    let input: unknown;
    try {
      input = c.args ? JSON.parse(c.args) : {};
    } catch {
      throw new GroqHTTPError(502, "tool_use_failed", `unparseable arguments for ${c.name}`);
    }
    content.push({ type: "tool_use", id: c.id || `call_${Date.now().toString(36)}_${i}`, name: c.name, input: completeInput(input, schemas.get(c.name)), ...(c.extra ? { extra: c.extra } : {}) });
  }
  if (req.tool_choice?.type === "tool" && !content.some((b) => b.type === "tool_use")) {
    throw new GroqHTTPError(502, "tool_use_failed", `model did not call ${req.tool_choice.name}`);
  }
  return {
    content,
    stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : "end_turn",
    usage: { input_tokens: usage?.prompt_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 },
  };
}

export class GeminiClient extends GroqClient {
  protected override provider: ProviderConfig = GEMINI;

  /** Models that hit their quota, and until when to skip them. */
  private coolUntil = new Map<string, number>();

  constructor(apiKey: string, model = DEFAULT_GEMINI_MODEL, fallbackModel = DEFAULT_GEMINI_FALLBACK_MODEL, timeoutMs = 25_000, private extraModels: string[] = GEMINI_SPARE_MODELS, private fast = DEFAULT_GEMINI_FAST_MODEL) {
    super(apiKey, model, fallbackModel, timeoutMs);
  }

  /**
   * Gemini's free tier allows only a few requests a minute, counted per model. On a rate limit
   * (or outage) try the next model, and skip models that are cooling down.
   */
  override fastModel(): string {
    return this.fast;
  }

  override async stream(req: ModelRequest, onText: OnText): Promise<ModelResponse> {
    let said = false;
    const tell: OnText = (d) => { said = true; onText(d); };
    let last: unknown;
    for (const m of this.order(req)) {
      try {
        return await streamCall(this.streamConfig(), m, req, tell);
      } catch (err) {
        last = err;
        if (!this.nextAfter(m, err, req) || said || outOfTime(req)) throw err;
        console.warn(`[ai] ${m} stream failed (${err instanceof Error ? err.message.slice(0, 120) : String(err)}); trying the next Gemini model`);
      }
    }
    throw last;
  }

  /** Models to try, in order: the fast one first for fast turns; skipping ones cooling down. */
  private order(req: ModelRequest): string[] {
    const now = Date.now();
    const models = [...new Set([...(req.speed === "fast" ? [this.fast] : []), this.model, this.visionModel, ...this.extraModels])];
    const ready = models.filter((m) => (this.coolUntil.get(m) ?? 0) <= now);
    return (ready.length ? ready : models).slice(0, 3);
  }

  /**
   * After a failure, try the next model? Yes for rate limits, outages and bad tool calls; and for
   * anything at all when the quick model failed (a model name or setting it rejects must never
   * take voice down: the main model answers instead).
   */
  private nextAfter(m: string, err: unknown, req: ModelRequest): boolean {
    const retry = this.failed(m, err);
    return retry || (req.speed === "fast" && m === this.fast && !req.signal?.aborted);
  }

  /** Note a failure (rate limits cool the model down); true if the next model should be tried. */
  private failed(m: string, err: unknown): boolean {
    const status = err instanceof GroqHTTPError ? err.status : 0;
    if (status === 429) {
      const wait = Number(/retry in ([\d.]+)s/i.exec(err instanceof Error ? err.message : "")?.[1]) || 3600;
      this.coolUntil.set(m, Date.now() + wait * 1000);
    }
    return !(err instanceof GroqHTTPError) || (err as GroqHTTPError).code === "tool_use_failed" || status === 429 || status >= 500;
  }

  override async create(req: ModelRequest): Promise<ModelResponse> {
    const now = Date.now();
    const models = [...new Set([...(req.speed === "fast" ? [this.fast] : []), this.model, this.visionModel, ...this.extraModels])];
    const ready = models.filter((m) => (this.coolUntil.get(m) ?? 0) <= now);
    const order = (ready.length ? ready : models).slice(0, 3);
    let last: unknown;
    for (const m of order) {
      try {
        return await this.call(m, req);
      } catch (err) {
        last = err;
        const status = err instanceof GroqHTTPError ? err.status : 0;
        const retryable = !(err instanceof GroqHTTPError) || err.code === "tool_use_failed" || status === 429 || status >= 500;
        if (status === 429) {
          // Per-minute limits say "retry in Xs"; without that it's the daily quota: skip for an hour.
          const wait = Number(/retry in ([\d.]+)s/i.exec(err instanceof Error ? err.message : "")?.[1]) || 3600;
          this.coolUntil.set(m, Date.now() + wait * 1000);
        }
        const quickFailed = req.speed === "fast" && m === this.fast && !req.signal?.aborted;
        if ((!retryable && !quickFailed) || outOfTime(req)) throw err;
        console.warn(`[ai] ${m} failed (${err instanceof Error ? err.message.slice(0, 120) : String(err)}); trying the next Gemini model`);
      }
    }
    throw last;
  }
}

/** Extra Gemini models to fall back on when the main ones are rate-limited (each has its own quota). */
export const GEMINI_SPARE_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];

/** Tries the main provider; if it fails (rate limit, outage, bad answer), the backup answers. */
export class FallbackClient implements ModelClient {
  constructor(readonly primary: ModelClient & { name?: string }, readonly backup: ModelClient & { name?: string }) {}

  async create(req: ModelRequest): Promise<ModelResponse> {
    try {
      return await this.primary.create(req);
    } catch (err) {
      if (outOfTime(req)) throw err;
      console.warn(`[ai] ${this.primary.name ?? "main AI"} failed (${err instanceof Error ? err.message.slice(0, 160) : String(err)}); using ${this.backup.name ?? "the backup"}`);
      // The other provider can't take this one's tool-call history (Gemini wants its own thought
      // signatures, Groq its own call format), so earlier tool steps go over as plain text.
      return await this.backup.create({ ...req, messages: toolsAsText(req.messages) });
    }
  }

  async stream(req: ModelRequest, onText: OnText): Promise<ModelResponse> {
    let said = false;
    const tell: OnText = (d) => { said = true; onText(d); };
    try {
      return this.primary.stream ? await this.primary.stream(req, tell) : await this.primary.create(req).then((r) => { const t = textOf(r.content); if (t) tell(t); return r; });
    } catch (err) {
      if (said || outOfTime(req)) throw err;
      console.warn(`[ai] ${this.primary.name ?? "main AI"} failed (${err instanceof Error ? err.message.slice(0, 160) : String(err)}); using ${this.backup.name ?? "the backup"}`);
      const backupReq = { ...req, messages: toolsAsText(req.messages) };
      return this.backup.stream ? await this.backup.stream(backupReq, onText) : await this.backup.create(backupReq).then((r) => { const t = textOf(r.content); if (t) onText(t); return r; });
    }
  }
}

/** Earlier tool calls and results as plain text, so any provider can continue the conversation. */
export function toolsAsText(messages: MessageParam[]): MessageParam[] {
  const names = new Map<string, string>();
  const out: MessageParam[] = [];
  for (const m of messages) {
    if (typeof m.content === "string") { out.push(m); continue; }
    if (m.role === "assistant") {
      const parts: string[] = [];
      for (const b of m.content as ContentBlock[]) {
        if (b.type === "text" && b.text.trim()) parts.push(b.text.trim());
        if (b.type === "tool_use") {
          names.set(b.id, b.name);
          parts.push(`(I used the tool ${b.name} with ${JSON.stringify(b.input ?? {})})`);
        }
      }
      out.push({ role: "assistant", content: parts.join("\n") || "(working on it)" });
      continue;
    }
    const parts: string[] = [];
    let other = false;
    for (const b of m.content) {
      if (b.type === "tool_result") parts.push(`(Result of ${names.get(b.tool_use_id) ?? "the tool"}${b.is_error ? ", an error" : ""}: ${String(b.content).slice(0, 4000)})`);
      else if (b.type === "text") parts.push(b.text);
      else other = true;
    }
    if (other) out.push(m);
    else out.push({ role: "user", content: `${parts.join("\n")}\nContinue: answer the owner or call the next tool.` });
  }
  return out;
}

// ---------- the AI service used by features ----------

export interface AIOptions {
  /** Override the model client (tests pass a scripted fake; null turns AI off). */
  client?: ModelClient | null;
  db?: DB | null;
}

/**
 * Picks the AI from the environment. GEMINI_API_KEY → Gemini; GROQ_API_KEY → Groq. With both,
 * AI_PROVIDER (gemini | groq, default gemini) chooses the main one and the other is the backup.
 */
export function clientFromEnv(env: Record<string, string | undefined> = process.env): ModelClient | null {
  const geminiKey = env.GEMINI_API_KEY?.trim();
  const groqKey = env.GROQ_API_KEY?.trim();
  const gemini = geminiKey ? new GeminiClient(geminiKey, env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL, env.GEMINI_FALLBACK_MODEL?.trim() || DEFAULT_GEMINI_FALLBACK_MODEL) : null;
  const groq = groqKey ? new GroqClient(groqKey, env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL, env.GROQ_VISION_MODEL?.trim() || DEFAULT_GROQ_VISION_MODEL) : null;
  const [main, backup] = env.AI_PROVIDER?.trim().toLowerCase() === "groq" ? [groq, gemini] : [gemini, groq];
  if (main && backup) return new FallbackClient(main, backup);
  return main ?? backup;
}

/** Which AI answers (for the startup log). */
export function providerName(client: ModelClient | null): string {
  if (!client) return "none";
  if (client instanceof FallbackClient) return `${(client.primary as GroqClient).name} (backup: ${(client.backup as GroqClient).name})`;
  return (client as GroqClient).name ?? "custom";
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
      speed?: "fast" | "smart";
      /** Stream: called with each piece of reply text as it's generated. */
      onText?: OnText;
      /** Cap on one model call, the whole request's deadline, and the caller's cancel (see ModelRequest). */
      timeoutMs?: number;
      deadline?: number;
      signal?: AbortSignal;
    },
  ): Promise<ModelResponse> {
    if (!this.client) throw new AIUnavailableError();
    const started = Date.now();
    let response: ModelResponse;
    try {
      const req: ModelRequest = {
        max_tokens: params.maxTokens ?? 4000,
        system: params.system,
        messages: params.messages,
        ...(params.tools ? { tools: params.tools } : {}),
        ...(params.toolChoice ? { tool_choice: params.toolChoice } : {}),
        effort: params.effort ?? "low",
        ...(params.speed ? { speed: params.speed } : {}),
        ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
        ...(params.deadline ? { deadline: params.deadline } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      };
      const onText = params.onText;
      response = onText && this.client.stream ? await this.client.stream(req, onText) : await this.client.create(req);
      if (onText && !this.client.stream) { const t = textOf(response.content); if (t) onText(t); }
    } catch (err) {
      if (params.signal?.aborted) throw new AIAbortedError();
      console.error(`[ai] ${feature} failed after ${Date.now() - started} ms:`, err instanceof Error ? err.message : err);
      // Say what went wrong, so the voice can answer the right way (wait a few seconds, or just ask again).
      if (err instanceof GroqHTTPError && err.status === 429) throw new AIRateLimitError();
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) throw new AITimeoutError();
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
