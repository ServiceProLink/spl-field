import { AsyncLocalStorage } from "node:async_hooks";
import { id, many, run, type DB } from "../../db";

/** Tokens reported by a live provider. Demo engine emits nothing. */
export type LlmUsage = { promptTokens: number; completionTokens: number; model: string; provider: string };

/**
 * Default USD per million tokens for cost *estimates* only (not a customer invoice).
 * Override with AI_INPUT_USD_PER_MILLION and AI_OUTPUT_USD_PER_MILLION.
 * Defaults follow widely published gpt-4o-mini list prices ($0.15 in / $0.60 out).
 */
export function usageRates(): { inputUsdPerMillion: number; outputUsdPerMillion: number } {
  const input = Number(process.env.AI_INPUT_USD_PER_MILLION);
  const output = Number(process.env.AI_OUTPUT_USD_PER_MILLION);
  return {
    inputUsdPerMillion: Number.isFinite(input) && input >= 0 ? input : 0.15,
    outputUsdPerMillion: Number.isFinite(output) && output >= 0 ? output : 0.6,
  };
}

export function estimateCostMicros(promptTokens: number, completionTokens: number): number {
  const rates = usageRates();
  const usd = (Math.max(0, promptTokens) / 1_000_000) * rates.inputUsdPerMillion + (Math.max(0, completionTokens) / 1_000_000) * rates.outputUsdPerMillion;
  return Math.round(usd * 1_000_000);
}

export type AiUsageSummary = {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostMicros: number;
  monthRequests: number;
  monthPromptTokens: number;
  monthCompletionTokens: number;
  monthEstimatedCostMicros: number;
};

const empty = (): AiUsageSummary => ({
  requests: 0,
  promptTokens: 0,
  completionTokens: 0,
  estimatedCostMicros: 0,
  monthRequests: 0,
  monthPromptTokens: 0,
  monthCompletionTokens: 0,
  monthEstimatedCostMicros: 0,
});

export function summarizeAiUsage(db: DB, companyId: string, now = new Date()): AiUsageSummary {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const rows = many<{ n: number; prompt: number; completion: number; cost: number; month: number }>(
    db,
    `SELECT count(*) AS n,
            COALESCE(sum(prompt_tokens), 0) AS prompt,
            COALESCE(sum(completion_tokens), 0) AS completion,
            COALESCE(sum(estimated_cost_micros), 0) AS cost,
            0 AS month
     FROM ai_usage_events WHERE company_id = ?
     UNION ALL
     SELECT count(*) AS n,
            COALESCE(sum(prompt_tokens), 0) AS prompt,
            COALESCE(sum(completion_tokens), 0) AS completion,
            COALESCE(sum(estimated_cost_micros), 0) AS cost,
            1 AS month
     FROM ai_usage_events WHERE company_id = ? AND created_at >= ?`,
    companyId,
    companyId,
    monthStart,
  );
  const all = rows.find((row) => row.month === 0);
  const month = rows.find((row) => row.month === 1);
  if (!all && !month) return empty();
  return {
    requests: all?.n ?? 0,
    promptTokens: all?.prompt ?? 0,
    completionTokens: all?.completion ?? 0,
    estimatedCostMicros: all?.cost ?? 0,
    monthRequests: month?.n ?? 0,
    monthPromptTokens: month?.prompt ?? 0,
    monthCompletionTokens: month?.completion ?? 0,
    monthEstimatedCostMicros: month?.cost ?? 0,
  };
}

export function recordAiUsage(
  db: DB,
  companyId: string,
  source: string,
  usage: LlmUsage,
  now = new Date(),
): void {
  const prompt = Math.max(0, Math.floor(usage.promptTokens));
  const completion = Math.max(0, Math.floor(usage.completionTokens));
  if (prompt + completion <= 0) return;
  run(
    db,
    `INSERT INTO ai_usage_events (id, company_id, source, provider, model, prompt_tokens, completion_tokens, estimated_cost_micros, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("aiu"),
    companyId,
    source,
    usage.provider,
    usage.model || null,
    prompt,
    completion,
    estimateCostMicros(prompt, completion),
    now.toISOString(),
  );
}

const usageStore = new AsyncLocalStorage<(usage: LlmUsage) => void>();

export function withAiUsageLogging<T>(log: (usage: LlmUsage) => void, fn: () => Promise<T>): Promise<T> {
  return usageStore.run(log, fn);
}

export function emitAiUsage(usage: LlmUsage): void {
  const log = usageStore.getStore();
  if (log && usage.promptTokens + usage.completionTokens > 0) log(usage);
}

/** Start of "today" in the company's time zone, as a UTC ISO string. */
export function dayStartIso(now: Date, zone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  ) as Record<string, string>;
  const seconds = (Number(parts.hour) % 24) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  return new Date(now.getTime() - seconds * 1000 - now.getUTCMilliseconds()).toISOString();
}
