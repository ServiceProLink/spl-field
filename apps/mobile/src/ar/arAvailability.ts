import type { ArSupport } from "./types";

/** Reasons that mean ARCore has not finished answering yet. */
export const TRANSIENT_AR_REASONS = new Set(["unknown_checking", "unknown_timed_out", "unknown_error"]);

export const FALLBACK_HINT = "AR measuring isn't available on this phone. Type length and width, or use Measure from satellite.";
export const CHECKING_HINT = "Checking AR on this phone…";
export const UNCONFIRMED_HINT = "Couldn't confirm AR measuring on this phone. Type length and width, or use Measure from satellite.";

export function isTransientArSupport(support: Pick<ArSupport, "supported" | "reason">): boolean {
  if (support.supported) return false;
  return TRANSIENT_AR_REASONS.has(support.reason ?? "");
}

export function fallbackHintFor(reason?: string | null): string {
  if (!reason || reason === "unsupported_device_not_capable" || reason === "arkit_unsupported" || reason === "feature_off" || reason === "module_missing") {
    return FALLBACK_HINT;
  }
  if (TRANSIENT_AR_REASONS.has(reason) || reason === "check_failed" || reason === "no_context") {
    return UNCONFIRMED_HINT;
  }
  return FALLBACK_HINT;
}

/** Re-check until ARCore returns a supported / unsupported answer, or attempts run out. */
export async function waitForDefinitiveSupport(
  check: () => Promise<ArSupport>,
  options: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ArSupport> {
  const attempts = options.attempts ?? 12;
  const delayMs = options.delayMs ?? 250;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let last = await check();
  for (let i = 1; i < attempts && isTransientArSupport(last); i += 1) {
    await sleep(delayMs);
    last = await check();
  }
  return last;
}
