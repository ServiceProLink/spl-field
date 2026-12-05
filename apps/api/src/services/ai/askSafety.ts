/**
 * Ask never needs a key, password or card number, so it refuses to take one. Checked before anything
 * else runs: the text is not logged, not sent to a model and not echoed back.
 */

function luhnOk(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

const PATTERNS: { kind: string; test: (text: string) => boolean }[] = [
  { kind: "a Stripe or API key", test: (t) => /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{6,}/.test(t) || /\bwhsec_[A-Za-z0-9]{6,}/.test(t) || /\bpit-[0-9a-f]{8}-[0-9a-f-]{12,}/i.test(t) || /\bBearer\s+[A-Za-z0-9._-]{20,}/.test(t) },
  { kind: "a password", test: (t) => /\b(?:my\s+)?(?:password|passcode|passwd|pwd)\s*(?:is|was|=|:)\s*\S{3,}/i.test(t) },
  { kind: "a key or token", test: (t) => /\b(?:secret|api|private|access|integration|webhook)[\s_-]*(?:key|token|secret)\b[^\n]{0,20}?[A-Za-z0-9_-]{24,}/i.test(t) },
  {
    kind: "a card number",
    test: (t) => {
      for (const match of t.matchAll(/(?<![\d.])(?:\d[ -]?){13,19}(?!\d)/g)) {
        const digits = match[0].replace(/\D/g, "");
        if (digits.length >= 13 && digits.length <= 19 && luhnOk(digits)) return true;
      }
      return false;
    },
  },
];

/** What the text looks like it contains (for example "a card number"), or null when it looks fine. */
export function detectSecret(text: string): string | null {
  return PATTERNS.find((pattern) => pattern.test(text))?.kind ?? null;
}

export const SECRET_LOG_PLACEHOLDER = "[withheld: looked like a key, password or card number]";

export function secretRefusal(kind: string): string {
  return `Please don't type ${kind} here. I never need it, and I don't want to see it. I've thrown that message away and nothing was saved or sent anywhere.\n\nFor Stripe, you sign in on Stripe's own page when you click the connect button in Settings > "Payments", so there are no keys to copy. For a password, use "My account" > "Change password". Customers enter their card on the secure payment page, never in chat.\n\nIf what you typed was real, change it now (for a Stripe key, roll it in the Stripe Dashboard; for a password, change it under "My account").`;
}
