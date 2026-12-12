"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { PUBLIC_DEMO_SIGNUP_URL, enterPublicDemo } from "@/lib/api";
import { clearDemoSignedOut } from "@/lib/demo-sign-out";

/**
 * /demo (GB-118): the public no-signup demo. Signs the visitor in to the made-up sample company
 * "Bayshore Concrete Coatings (Demo)" with no email, phone or password, then opens the pipeline.
 * Nothing in the demo texts, emails, charges a card or touches a real customer; it resets every night.
 */
export default function PublicDemoPage() {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);

  async function start() {
    setPending(true);
    setError("");
    try {
      await enterPublicDemo();
      clearDemoSignedOut();
      window.location.replace("/pipeline");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The demo is not available right now.");
      setPending(false);
    }
  }

  useEffect(() => {
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex min-h-screen items-center justify-center bg-panel px-6 py-16">
      <div className="w-full max-w-md rounded-xl border border-line bg-white p-8 text-center shadow-sm" data-testid="public-demo-start">
        <p className="display text-3xl">ServiceProLink</p>
        <h1 className="display mt-3 text-2xl">Try the demo</h1>
        <p className="mt-2 text-sm text-muted">
          You&apos;re about to explore a made-up coating company with sample leads, estimates, jobs and crews. No signup needed. Texts, emails and payments are turned off, and the sample data resets every night.
        </p>
        {pending ? <p className="mt-6 text-sm font-semibold text-ink">Opening the demo…</p> : null}
        {error ? (
          <div className="mt-6">
            <p className="text-sm text-attention">{error}</p>
            <Button className="mt-3 w-full" type="button" onClick={() => void start()}>
              Try again
            </Button>
          </div>
        ) : null}
        <p className="mt-6 text-xs text-muted">
          Like what you see? <a className="font-semibold text-accent" href={PUBLIC_DEMO_SIGNUP_URL} target="_blank" rel="noopener noreferrer">Get this for your company</a> · <a className="font-semibold text-accent" href="/login">Sign in</a>
        </p>
      </div>
    </div>
  );
}
