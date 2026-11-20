"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { API_URL, ApiError, DEMO_MODE, enterDemo } from "@/lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState(DEMO_MODE ? "" : "dmenke2222@gmail.com");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const showHint = process.env.NEXT_PUBLIC_DEMO_HINT !== "0";

  async function demo() {
    setPending(true);
    setError("");
    try {
      await enterDemo(new URLSearchParams(window.location.search).get("as"));
      router.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The demo is not available right now.");
      setPending(false);
    }
  }

  useEffect(() => {
    if (DEMO_MODE) void demo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await response.json()) as { token?: string; mustChangePassword?: boolean; user?: { mustChangePassword?: boolean }; error?: { message?: string } };
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "Sign-in failed.", response.status);
      localStorage.setItem("spl.token", data.token);
      router.replace(data.mustChangePassword || data.user?.mustChangePassword ? "/account/password" : "/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <section className="relative hidden overflow-hidden bg-ink text-paper lg:block">
        <div className="absolute inset-0 opacity-80" style={{ background: "repeating-linear-gradient(115deg, #1c1915 0 18px, #2a241e 18px 20px, #c45c26 20px 22px, #1c1915 22px 46px)" }} />
        <div className="relative flex h-full flex-col justify-between p-12">
          <p className="display text-5xl text-white">ServiceProLink</p>
          <div>
            <p className="display text-6xl leading-none text-white">Floor work, from sold to done.</p>
            <p className="mt-4 max-w-md text-lg text-paper/80">The dispatch board for Fortress Floor Coatings. Crews run the job on their phones. GoHighLevel keeps the customer and the sale.</p>
          </div>
        </div>
      </section>
      <section className="flex items-center justify-center px-6 py-16">
        <form onSubmit={submit} className="w-full max-w-sm">
          <p className="display text-4xl lg:hidden">ServiceProLink</p>
          <h1 className="display mt-2 text-4xl">Sign in</h1>
          <p className="mt-2 text-sm text-muted">Office and crew use the same sign-in. The crew app is the phone; this is the board.</p>
          {DEMO_MODE ? (
            <div className="mt-6 rounded-lg border border-accent bg-panel p-4 text-sm">
              <p className="font-semibold text-ink">Demo – sample data</p>
              <p className="mt-1 text-muted">No password needed. Every customer, job, and person here is made up, and nothing sends texts or emails.</p>
              <Button className="mt-3 w-full" type="button" disabled={pending} onClick={() => void demo()}>
                {pending ? "Opening the demo…" : "Enter demo"}
              </Button>
            </div>
          ) : null}
          <div className="mt-8 space-y-4">
            <div>
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </div>
            <div>
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
            </div>
            {error ? <p className="text-sm text-attention">{error}</p> : null}
            <Button className="w-full" type="submit" disabled={pending}>
              {pending ? "Signing in…" : "Sign in"}
            </Button>
          </div>
          {showHint ? (
            <div className="mt-8 rounded-lg border border-line bg-panel p-4 text-sm text-muted">
              <p className="font-semibold text-ink">Pilot sign-in</p>
              <p className="mt-1">Dawn Menke, dispatcher: dmenke2222@gmail.com</p>
              <p>Adam Keenum, Gulf Breeze lead: lukekeenum@gmail.com</p>
              <p className="mt-2">Local seed password: pilot-demo. The first sign-in asks for a new one. Hosted installs use PILOT_SEED_PASSWORD instead.</p>
            </div>
          ) : null}
        </form>
      </section>
    </div>
  );
}
