import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Public demo (GB-118) cost guard for live AI model calls. Kept free of app imports so the AI provider can use it
 * without an import cycle.
 *
 * Every request made from a public demo session runs inside `runAsPublicDemo`. A live model call made inside that
 * context takes one slot from a global per-day budget (all anonymous demo visitors share it). Over the budget the call
 * is refused before any network request, and every caller already falls back to the built-in rules engine.
 * This is a backstop under the friendly per-company question cap (PUBLIC_DEMO_AI_DAILY_CAP).
 */
const store = new AsyncLocalStorage<{ publicDemo: true }>();

export function runAsPublicDemo<T>(fn: () => Promise<T>): Promise<T> {
  return store.run({ publicDemo: true }, fn);
}

export function inPublicDemoContext(): boolean {
  return store.getStore()?.publicDemo === true;
}

/** Live model calls the whole public demo may make per Central-time day (default 150, about 3-5 per question). */
export function publicDemoModelCallBudget(): number {
  const n = Number(process.env.PUBLIC_DEMO_AI_MODEL_CALLS_PER_DAY);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 150;
}

let window = { day: "", used: 0 };

function centralDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Takes one model-call slot when inside a public demo request. Returns false (and takes nothing) when the budget is used up. */
export function takePublicDemoModelCall(now = new Date()): boolean {
  if (!inPublicDemoContext()) return true;
  const day = centralDay(now);
  if (window.day !== day) window = { day, used: 0 };
  if (window.used >= publicDemoModelCallBudget()) return false;
  window.used += 1;
  return true;
}

export function publicDemoModelCallsUsed(): number {
  return window.used;
}

/** Tests only. */
export function resetPublicDemoModelCalls(): void {
  window = { day: "", used: 0 };
}
