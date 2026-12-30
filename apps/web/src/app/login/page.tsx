"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { PasswordInput } from "@/components/password-input";
import { API_URL, ApiError, DEMO_MODE, SIGNUP_CLOSED_TEXT, SUPPORT_EMAIL, SUPPORT_PHONE, SUPPORT_PHONE_TEL, enterDemo, fetchSignupOpen, fetchWithTimeout } from "@/lib/api";
import { clearDemoSignedOut, isDemoSignedOut, markDemoSignedOut } from "@/lib/demo-sign-out";
import { shouldAutoEnterDemo } from "@serviceprolink/shared";

/** "Try the demo" on the real sign-in page opens /demo: the public sample company, no signup, nothing is sent (GB-118). */

const LIVE_WEB_URL = process.env.NEXT_PUBLIC_LIVE_WEB_URL || "https://serviceprolink-web.fly.dev/login";

export default function LoginPage() {
  const router = useRouter();
  const [signupOpen, setSignupOpen] = useState<boolean | null>(null);
  useEffect(() => { void fetchSignupOpen().then(setSignupOpen); }, []);
  const [email, setEmail] = useState("");
  const [choices, setChoices] = useState<{ companyId: string; companyName: string; role: string }[] | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const showHint = process.env.NEXT_PUBLIC_DEMO_HINT !== "0";

  async function demo() {
    setPending(true);
    setError("");
    try {
      await enterDemo(new URLSearchParams(window.location.search).get("as"));
      clearDemoSignedOut();
      router.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The demo is not available right now.");
      setPending(false);
    }
  }

  useEffect(() => {
    // ?manual=1 shows the normal sign-in (used to demo the company picker).
    // ?signedout=1 (or the tab's signed-out mark) means the user pressed Sign out: stay on the sign-in page.
    const params = new URLSearchParams(window.location.search);
    const signedOut = params.get("signedout") === "1" || isDemoSignedOut();
    if (signedOut) markDemoSignedOut();
    if (shouldAutoEnterDemo({ demoMode: DEMO_MODE, manual: params.get("manual") === "1", signedOut })) void demo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(event: FormEvent | null, companyId?: string) {
    event?.preventDefault();
    setPending(true);
    setError("");
    try {
      const response = await fetchWithTimeout(`${API_URL}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, companyId }),
      });
      const data = (await response.json()) as {
        token?: string;
        mustChangePassword?: boolean;
        user?: { mustChangePassword?: boolean };
        chooseCompany?: boolean;
        companies?: { companyId: string; companyName: string; role: string }[];
        error?: { message?: string };
      };
      if (response.ok && data.chooseCompany && data.companies) {
        setChoices(data.companies);
        setPending(false);
        return;
      }
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "Sign-in failed.", response.status);
      localStorage.setItem("spl.token", data.token);
      clearDemoSignedOut();
      router.replace(data.mustChangePassword || data.user?.mustChangePassword ? "/account/password" : "/");
    } catch (err) {
      setError(err instanceof DOMException && err.name === "AbortError" ? "The server didn't answer in time (it may be waking up). Wait a few seconds and try again." : err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <LoginHero className="h-[300px] sm:h-[340px] lg:hidden" />
      <section className="relative hidden overflow-hidden bg-ink text-paper lg:block">
        <LoginHero className="absolute inset-0 h-full" large />
      </section>
      <section className="relative -mt-5 flex items-center justify-center rounded-t-2xl bg-paper px-6 pb-16 pt-10 lg:mt-0 lg:rounded-none lg:py-16">
        {choices ? (
          <div className="w-full max-w-sm" data-testid="company-picker">
            <h1 className="display mt-2 text-4xl">Pick a company</h1>
            <p className="mt-2 text-sm text-muted">{email} works for more than one company. Which one do you want to open?</p>
            <div className="mt-6 space-y-2">
              {choices.map((item) => (
                <button key={item.companyId} type="button" disabled={pending} className="flex w-full items-center justify-between rounded-lg border border-line bg-white px-4 py-3 text-left hover:border-accent" onClick={() => void submit(null, item.companyId)}>
                  <span className="font-semibold">{item.companyName}</span>
                  <span className="text-xs text-muted">{item.role.replace("_", " ")}</span>
                </button>
              ))}
            </div>
            <button type="button" className="mt-4 text-xs text-accent" onClick={() => setChoices(null)}>Use a different account</button>
            {error ? <p className="mt-3 text-sm text-attention">{error}</p> : null}
          </div>
        ) : (
        <form onSubmit={submit} className="w-full max-w-sm">
          <h1 className="display mt-2 text-4xl">Sign in</h1>
          <p className="mt-2 text-sm text-muted">Office and crew use the same sign-in. The crew app is the phone; this is the board.</p>
          {DEMO_MODE ? (
            <div className="mt-6 rounded-lg border border-accent bg-panel p-4 text-sm">
              <p className="font-semibold text-ink">Demo – sample data</p>
              <p className="mt-1 text-muted">No password needed. Every customer, job, and person here is made up, and nothing sends texts or emails.</p>
              <Button className="mt-3 w-full" type="button" disabled={pending} onClick={() => void demo()}>
                {pending ? "Opening the demo…" : "Enter demo"}
              </Button>
              <p className="mt-3 text-xs text-muted">Have a real account? <a className="font-semibold text-accent" href={LIVE_WEB_URL} data-testid="demo-real-signin">Sign in at ServiceProLink</a></p>
            </div>
          ) : null}
          <div className="mt-8 space-y-4">
            <div>
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </div>
            <div>
              <Label htmlFor="password">Password</Label>
              <PasswordInput id="password" autoComplete="current-password" value={password} onChange={setPassword} required />
            </div>
            {error ? <p className="text-sm text-attention">{error}</p> : null}
            <Button className="w-full" type="submit" disabled={pending}>
              {pending ? "Signing in…" : "Sign in"}
            </Button>
          </div>
          {!DEMO_MODE ? (
            <div className="mt-6 grid gap-2" data-testid="login-paths">
              <a className="block rounded-lg border border-accent bg-white px-4 py-3 text-center hover:bg-panel" href="/demo" data-testid="login-try-demo">
                <span className="block font-semibold text-ink">Try the demo</span>
                <span className="block text-xs text-muted">No signup. Explore a sample coating company; nothing is texted, emailed or charged.</span>
              </a>
<a className="block rounded-lg border border-line bg-white px-4 py-3 text-center hover:border-accent" href="/signup" data-testid="login-create-account">
                <span className="block font-semibold text-ink">Create account</span>
                <span className="block text-xs text-muted">{signupOpen === false ? "New company? Contact us to get set up." : "New company? Start a free trial."}</span>
              </a>
            </div>
          ) : null}
          <p className="mt-6 text-center text-xs text-muted" data-testid="login-signup-line">
            {signupOpen === false ? (
              <>New contractor? {SIGNUP_CLOSED_TEXT} <a className="font-semibold text-accent" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> or <a className="font-semibold text-accent" href={`tel:${SUPPORT_PHONE_TEL}`}>{SUPPORT_PHONE}</a>.</>
            ) : (
              <>New contractor? <a className="font-semibold text-accent" href="/signup">Start your free month</a></>
            )}
          </p>
          <p className="mt-2 text-center text-[11px] text-muted">
            <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/delete-account">Delete an account</a>
          </p>
          {DEMO_MODE ? (
            <div className="mt-6 rounded-lg border border-line bg-panel p-4 text-xs text-muted">
              <p className="font-semibold text-ink">Demo: one person, two companies</p>
              <p className="mt-1">Sign in as the made-up Morgan Multi to see the company picker: morgan.multi@demo.example / demo-picker-2026</p>
            </div>
          ) : showHint ? (
            <div className="mt-8 rounded-lg border border-line bg-panel p-4 text-sm text-muted">
              <p className="font-semibold text-ink">Local sign-in</p>
              <p className="mt-2">Local seed password: pilot-demo. The first sign-in asks for a new one. Hosted installs use PILOT_SEED_PASSWORD instead.</p>
            </div>
          ) : null}
        </form>
        )}
      </section>
    </div>
  );
}

/**
 * Login hero (Dec 16, 2026, Michael picked "Option A"): floor-coating photo with a navy fade, the ServiceProLink globe
 * logo with a soft dark glow, "SPL Field" and "MANAGEMENT APP". Same look as the store app's sign-in screen.
 */
function LoginHero({ className = "", large = false }: { className?: string; large?: boolean }) {
  return (
    <div className={`relative overflow-hidden bg-ink ${className}`} data-testid={large ? "login-hero-desktop" : "login-hero"}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/login-hero.jpg" alt="" className="absolute inset-0 h-full w-full object-cover" />
      <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgba(14,28,51,0.15) 0%, rgba(14,28,51,0.35) 40%, rgba(14,28,51,0.92) 82%, #0e1c33 100%)" }} />
      <div className={`relative flex h-full flex-col items-center justify-end text-center ${large ? "pb-24" : "pb-10"}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/spl-logo-glow.png" alt="ServiceProLink logo" className={large ? "-mb-6 h-56 w-56" : "-mb-4 h-36 w-36"} data-testid="login-logo" />
        <p className={`display leading-none text-white drop-shadow ${large ? "text-7xl" : "text-5xl"}`}>SPL Field</p>
        <p className={`mt-2 font-semibold uppercase text-white/90 ${large ? "text-lg tracking-[0.3em]" : "text-sm tracking-[0.25em]"}`}>Management app</p>
        {large ? <p className="mt-6 max-w-md px-6 text-base text-white/80">Jobs, estimates, scheduling and crews for coating and home-service contractors.</p> : null}
      </div>
    </div>
  );
}
