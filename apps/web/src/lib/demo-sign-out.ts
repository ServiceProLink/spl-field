import { DEMO_SIGNED_OUT_KEY } from "@serviceprolink/shared";

/** Remember in this tab that the user chose to sign out, so the demo login page doesn't sign them straight back in. */
export function markDemoSignedOut(): void {
  try {
    sessionStorage.setItem(DEMO_SIGNED_OUT_KEY, "1");
  } catch {
    /* storage blocked: the ?signedout=1 on the login URL still keeps this visit signed out */
  }
}

export function clearDemoSignedOut(): void {
  try {
    sessionStorage.removeItem(DEMO_SIGNED_OUT_KEY);
  } catch {
    /* ignore */
  }
}

export function isDemoSignedOut(): boolean {
  try {
    return sessionStorage.getItem(DEMO_SIGNED_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Sign out: drop the token, mark this tab signed out (demo), and land on the sign-in page without leaving the old page in history. */
export function signOutToLogin(): void {
  localStorage.removeItem("spl.token");
  markDemoSignedOut();
  window.location.replace("/login?signedout=1");
}
