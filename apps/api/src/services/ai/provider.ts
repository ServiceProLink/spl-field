/**
 * LLM provider interface for the AI rep and the Ask assistant.
 *
 * The rules (what to ask next, when to book, who may see what) never depend on the model.
 * The model only (a) rewords an AI rep reply in the company's tone and (b) picks which
 * read-only Ask tools to call and writes the answer from their results.
 *
 * Providers:
 *   demo               Deterministic. No network, no key, no cost. Always used in DEMO_MODE.
 *   openai_compatible  Any OpenAI-style /chat/completions endpoint with tool calling
 *                      (OpenAI, xAI, Groq, Together, a self-hosted gateway...). Needs
 *                      AI_PROVIDER=openai_compatible, AI_API_KEY, AI_MODEL, optional AI_BASE_URL.
 */

import { takePublicDemoModelCall } from "./publicDemoGuard";
import { emitAiUsage } from "./usage";

export type ToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type ToolCallRecord = { name: string; args: Record<string, unknown>; result: unknown };

export type AnswerInput = {
  system: string;
  question: string;
  tools: ToolSpec[];
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};

export type AnswerOutput = { text: string; toolCalls: ToolCallRecord[] };

export interface AiProvider {
  readonly name: "demo" | "openai_compatible";
  readonly live: boolean;
  phraseReply(input: { draft: string; tone: string; companyName: string; history: { author: string; body: string }[]; guide?: string }): Promise<string>;
  answer(input: AnswerInput, fallback: (input: AnswerInput) => Promise<AnswerOutput>): Promise<AnswerOutput>;
  /** One plain completion (no tools). Returns null when there's no model or the call fails, so callers fall back to rules. */
  complete(input: { system: string; user: string; maxTokens?: number }): Promise<string | null>;
}

class DemoProvider implements AiProvider {
  readonly name = "demo" as const;
  readonly live = false;
  async phraseReply(input: { draft: string }): Promise<string> {
    return input.draft;
  }
  async answer(input: AnswerInput, fallback: (input: AnswerInput) => Promise<AnswerOutput>): Promise<AnswerOutput> {
    return fallback(input);
  }
  async complete(): Promise<string | null> {
    return null;
  }
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

class OpenAiCompatibleProvider implements AiProvider {
  readonly name = "openai_compatible" as const;
  readonly live = true;
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl: string,
  ) {}

  async complete(input: { system: string; user: string; maxTokens?: number }): Promise<string | null> {
    try {
      const message = await this.chat([
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ], undefined, input.maxTokens);
      const text = (message.content ?? "").trim();
      return text || null;
    } catch {
      return null;
    }
  }

  private async chat(messages: ChatMessage[], tools?: ToolSpec[], maxTokens?: number) {
    // Public demo (GB-118): anonymous visitors share a small daily budget of live model calls. Over it, refuse before any
    // network call; every caller falls back to the built-in rules engine.
    if (!takePublicDemoModelCall()) throw new Error("Public demo AI budget for today is used up.");
    const response = await fetch(`${this.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify(chatRequestBody(this.model, messages, tools, maxTokens)),
      signal: AbortSignal.timeout(20_000),
    });
    return this.readResponse(response);
  }

  private async readResponse(response: Response) {
    if (!response.ok) throw new Error(`LLM request failed (${response.status}).`);
    const data = (await response.json()) as {
      model?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      choices?: { message?: ChatMessage & { tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
    };
    const promptTokens = Number(data.usage?.prompt_tokens) || 0;
    const completionTokens = Number(data.usage?.completion_tokens) || 0;
    if (promptTokens + completionTokens > 0) {
      emitAiUsage({ promptTokens, completionTokens, model: this.model || data.model || "", provider: this.name });
    }
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error("LLM returned no message.");
    return message as Extract<ChatMessage, { role: "assistant" }>;
  }

  async phraseReply(input: { draft: string; tone: string; companyName: string; history: { author: string; body: string }[]; guide?: string }): Promise<string> {
    try {
      const message = await this.chat([
        {
          role: "system",
          content: `You reword text messages for ${input.companyName}, a floor coating contractor. Tone: ${input.tone}. Keep every fact, time, price and question in the draft. Do not add promises, prices, discounts or new questions. Max 320 characters. Reply with the message only.${input.guide ? `\n\nThis company's writing rules (follow them for wording and what must not be said; never add a fact that isn't in the draft):\n${input.guide.slice(0, 8000)}` : ""}`,
        },
        { role: "user", content: `Conversation so far:\n${input.history.slice(-6).map((item) => `${item.author}: ${item.body}`).join("\n")}\n\nDraft to reword:\n${input.draft}` },
      ]);
      const text = (message.content ?? "").trim();
      return text && text.length <= 480 ? text : input.draft;
    } catch {
      return input.draft;
    }
  }

  async answer(input: AnswerInput, fallback: (input: AnswerInput) => Promise<AnswerOutput>): Promise<AnswerOutput> {
    const toolCalls: ToolCallRecord[] = [];
    const messages: ChatMessage[] = [
      { role: "system", content: input.system },
      { role: "user", content: input.question },
    ];
    try {
      for (let round = 0; round < 4; round += 1) {
        const message = await this.chat(messages, input.tools);
        messages.push({ role: "assistant", content: message.content ?? null, tool_calls: message.tool_calls });
        if (!message.tool_calls?.length) return { text: (message.content ?? "").trim() || "I could not find that.", toolCalls };
        for (const call of message.tool_calls) {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
          } catch {
            args = {};
          }
          // Tool permissions are enforced inside callTool, never by the model.
          const result = await input.callTool(call.function.name, args).catch((error: unknown) => ({ error: error instanceof Error ? error.message : "Tool failed." }));
          toolCalls.push({ name: call.function.name, args, result });
          messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 12_000) });
        }
      }
      return { text: "That needed too many lookups. Try a narrower question.", toolCalls };
    } catch {
      return fallback(input);
    }
  }
}

/**
 * The chat/completions body. AI_REASONING_EFFORT (optional, e.g. "none", "low", "medium") is for OpenAI reasoning models such as
 * gpt-6-luna: when it's set we send reasoning_effort, leave out temperature (reasoning models reject it) and use
 * max_completion_tokens. Tool calling on chat/completions needs reasoning_effort "none" on those models. When it's unset the
 * request is unchanged (temperature 0.2, max_tokens), which is what xAI grok and other OpenAI-style providers expect.
 */
export function chatRequestBody(model: string, messages: unknown[], tools?: ToolSpec[], maxTokens?: number): Record<string, unknown> {
  const effort = process.env.AI_REASONING_EFFORT?.trim().toLowerCase();
  return {
    model,
    ...(effort ? { reasoning_effort: effort } : { temperature: 0.2 }),
    ...(maxTokens ? { [effort ? "max_completion_tokens" : "max_tokens"]: maxTokens } : {}),
    messages,
    ...(tools?.length ? { tools: tools.map((tool) => ({ type: "function", function: tool })), tool_choice: "auto" } : {}),
  };
}

export function aiProviderStatus(): { provider: "demo" | "openai_compatible"; live: boolean; model: string | null; note: string } {
  const provider = getAiProvider();
  return {
    provider: provider.name,
    live: provider.live,
    model: provider.live ? process.env.AI_MODEL ?? null : null,
    note: provider.live
      ? "Answers are written by the configured model. Tool access and permissions are still enforced by ServiceProLink."
      : "Built-in demo engine. Rules-based, no AI key, no cost. Set AI_PROVIDER, AI_API_KEY and AI_MODEL on the API to use a model.",
  };
}

/** The env vars a live model needs. Reported by name only; values are never returned. */
export const AI_ENV_NEEDED = ["AI_PROVIDER=openai_compatible", "AI_API_KEY", "AI_MODEL", "AI_BASE_URL (optional; default OpenAI)"] as const;

/**
 * The public demo stays on the free built-in engine unless AI_LIVE_IN_DEMO=1 is also set, so a key added
 * to the demo by mistake can't run up a bill. The per-company daily cap still applies when it's on.
 */
export function getAiProvider(): AiProvider {
  const kind = (process.env.AI_PROVIDER || "demo").toLowerCase();
  const key = process.env.AI_API_KEY?.trim();
  const model = process.env.AI_MODEL?.trim();
  const demoBlocked = process.env.DEMO_MODE === "1" && process.env.AI_LIVE_IN_DEMO !== "1";
  if (demoBlocked || kind === "demo" || !key || !model) return new DemoProvider();
  return new OpenAiCompatibleProvider(key, model, process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1");
}
