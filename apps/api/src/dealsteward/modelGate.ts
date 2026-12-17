import { capReached } from "../services/ai/assist";
import { chatRequestBody, getAiProvider } from "../services/ai/provider";
import type { AppDeps, SessionUser } from "../services/types";
import { isDealStewardDemoCompany } from "./demo";

/**
 * Why a DealSteward draft used rules instead of the configured model.
 * Briefing and seller-feedback used getAiProvider() and kept the prose, so they
 * showed "From the configured model". The other tools either required the
 * provider string to be exactly openai_compatible, treated a failed or unusable
 * reply as "no model configured", or stored a rules label and never called again.
 */
export type AiLabelMode = "model" | "unconfigured" | "capped" | "demo" | "failed";

export function aiSourceLabel(mode: AiLabelMode): string {
  if (mode === "model") return "From the configured model";
  if (mode === "capped") return "Rule-based — today's AI limit is used up";
  if (mode === "demo") return "Rule-based — the demo stays on built-in rules";
  if (mode === "failed") return "Rule-based — the model call did not return usable text";
  return "Rule-based — no model configured";
}

/** openai_compatible and openai-compatible are the same setting. */
export function providerKind(): string {
  return (process.env.AI_PROVIDER || "demo").toLowerCase().replace(/-/g, "_");
}

export function textModelConfigured(): boolean {
  const kind = providerKind();
  const key = process.env.AI_API_KEY?.trim();
  const model = process.env.AI_MODEL?.trim();
  return (kind === "openai_compatible" || kind === "openai") && Boolean(key && model);
}

/** Audio only needs the OpenAI-compatible key. The model defaults to whisper-1. */
export function audioModelConfigured(): boolean {
  const kind = providerKind();
  const key = process.env.AI_API_KEY?.trim();
  return (kind === "openai_compatible" || kind === "openai") && Boolean(key);
}

export function audioModelName(): string {
  return process.env.AI_AUDIO_MODEL?.trim() || "whisper-1";
}

/**
 * Completion budget for DealSteward model calls. When AI_REASONING_EFFORT is set (OpenAI reasoning
 * models such as gpt-6-luna), max_completion_tokens covers the hidden reasoning tokens as well as the
 * visible reply. A 220-token budget at "medium" effort is spent entirely on reasoning and the reply comes
 * back empty (finish_reason "length"), which showed as "did not return usable text". Reasoning models get a
 * floor of 2,000 tokens; they are billed only for what they use. Other providers keep the requested budget.
 * DealSteward only: the shared provider and SPL Field's own calls are unchanged.
 */
export const REASONING_TOKEN_FLOOR = 2000;

export function dealstewardTokenBudget(requested: number): number {
  const effort = process.env.AI_REASONING_EFFORT?.trim().toLowerCase();
  if (!effort || effort === "none") return requested;
  return Math.max(requested, REASONING_TOKEN_FLOOR);
}

export const AUDIO_BYTE_LIMIT = 24 * 1024 * 1024;

export function audioFile(contentType: string): { filename: string; mime: string } {
  const raw = contentType.toLowerCase();
  const base = raw.split(";")[0].trim();
  if (base.includes("mp4") || base.includes("m4a") || base.includes("aac") || raw.includes("m4a")) return { filename: "note.m4a", mime: "audio/mp4" };
  if (base.includes("mpeg") || base.includes("mp3")) return { filename: "note.mp3", mime: "audio/mpeg" };
  if (base.includes("wav")) return { filename: "note.wav", mime: "audio/wav" };
  if (base.includes("ogg")) return { filename: "note.ogg", mime: "audio/ogg" };
  return { filename: "note.webm", mime: "audio/webm" };
}

/**
 * Harbor & Pine may use the configured model when either flag is 1.
 * DEALSTEWARD_AI_LIVE_IN_DEMO is read only here. AI_LIVE_IN_DEMO is still honored
 * so older deployments keep working. SPL Field's provider does not read the new flag.
 */
export function dealstewardDemoLive(): boolean {
  return process.env.DEALSTEWARD_AI_LIVE_IN_DEMO === "1" || process.env.AI_LIVE_IN_DEMO === "1";
}

/** Sample brokerage only. A real company is not blocked by DEMO_MODE. */
export function demoAiLocked(companyId: string): boolean {
  return isDealStewardDemoCompany(companyId) && !dealstewardDemoLive();
}

export function aiAvailability(deps: AppDeps, user: SessionUser): Exclude<AiLabelMode, "model" | "failed"> | "ready" {
  if (demoAiLocked(user.companyId)) return "demo";
  if (!textModelConfigured()) return "unconfigured";
  if (capReached(deps.db, user.companyId, deps.now())) return "capped";
  return "ready";
}

/**
 * One completion for a real brokerage. Uses the shared provider when it is live,
 * and the same chat endpoint directly when DEMO_MODE has forced that provider
 * into rules mode. The Harbor & Pine demo stays on rules unless
 * DEALSTEWARD_AI_LIVE_IN_DEMO=1 or, for older deployments, AI_LIVE_IN_DEMO=1.
 * The daily cap still applies when the demo is unlocked.
 */
export async function completeForCompany(deps: AppDeps, user: SessionUser, input: { system: string; user: string; maxTokens?: number }): Promise<{ text: string | null; mode: AiLabelMode }> {
  const gate = aiAvailability(deps, user);
  if (gate !== "ready") return { text: null, mode: gate };
  const provider = getAiProvider();
  const budgeted = { ...input, maxTokens: input.maxTokens === undefined ? undefined : dealstewardTokenBudget(input.maxTokens) };
  if (provider.live) {
    const text = await provider.complete(budgeted);
    return { text, mode: text ? "model" : "failed" };
  }
  try {
    const key = process.env.AI_API_KEY!.trim();
    const model = process.env.AI_MODEL!.trim();
    const base = (process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(chatRequestBody(model, [
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ], undefined, budgeted.maxTokens)),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { text: null, mode: "failed" };
    const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content?.trim() || null;
    return { text, mode: text ? "model" : "failed" };
  } catch {
    return { text: null, mode: "failed" };
  }
}
