// One place where the platform talks to Claude. Every AI feature (assistant, receptionist,
// website chat, document analysis, writers) goes through this class, so model choice,
// error handling and per-business usage logging are consistent.
import Anthropic from "@anthropic-ai/sdk";
import type { DB } from "../db";

export type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type ContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
export type ToolDef = Anthropic.Beta.Messages.BetaTool;
export type ToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
export type ToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export class AIUnavailableError extends Error {
  status = 503;
  constructor() {
    super("AI features aren't configured on this server yet (ANTHROPIC_API_KEY is not set). Everything else still works.");
  }
}

export class AIRequestError extends Error {
  status = 502;
  constructor(message = "The AI service didn't respond properly. Please try again in a moment.") {
    super(message);
  }
}

export interface AIOptions {
  client?: Anthropic | null;
  model?: string;
  db?: DB | null;
}

export class AI {
  readonly client: Anthropic | null;
  readonly model: string;
  private db: DB | null;

  constructor(opts: AIOptions = {}) {
    this.client = opts.client === undefined ? (process.env.ANTHROPIC_API_KEY ? new Anthropic() : null) : opts.client;
    this.model = opts.model ?? process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";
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
  ) {
    if (!this.client) throw new AIUnavailableError();
    const started = Date.now();
    let response;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: params.maxTokens ?? 4000,
        system: params.system,
        messages: params.messages,
        ...(params.tools ? { tools: params.tools } : {}),
        ...(params.toolChoice ? { tool_choice: params.toolChoice } : {}),
        cache_control: { type: "ephemeral" },
        output_config: { effort: params.effort ?? "low" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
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
      tools: [{ name: tool.name, description: tool.description, input_schema: tool.schema as ToolDef["input_schema"], strict: true }],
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
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}
