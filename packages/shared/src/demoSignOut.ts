/**
 * Demo web only: the public demo opens straight into the sample board from /login.
 * After someone presses Sign out, that auto-open must stop, or Sign out just bounces back into the demo.
 * The "signed out" mark lives in sessionStorage (this tab only), so a fresh visit in a new tab still opens the demo.
 */
export const DEMO_SIGNED_OUT_KEY = "spl.demoSignedOut";

export function shouldAutoEnterDemo(input: { demoMode: boolean; manual: boolean; signedOut: boolean }): boolean {
  return input.demoMode && !input.manual && !input.signedOut;
}
