"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { DataImport } from "@/components/data-import";
import { api } from "@/lib/api";

type Status = { steps: { key: string; done: boolean; skipped: boolean; optional?: boolean; pending?: boolean }[]; done: boolean; intake?: { submittedAt: string; einLast4: string | null; textingRegistration: string; textingNote: string | null } | null };
type PaySettings = { mode: "demo" | "stripe" | "off"; demo: boolean; connected: boolean; chargesEnabled: boolean; existingConnectAvailable: boolean; connectIntent: "existing" | "new" | "unsure" | "later" | null; stripeEmail: string | null };
type Company = { name: string; phone: string | null; address1: string | null; city: string | null; state: string | null; postalCode: string | null; email: string | null; website: string | null };

const LABELS: Record<string, { title: string; blurb: string }> = {
  company: { title: "Company info", blurb: "Name, phone and address print on estimates, invoices and texts." },
  team: { title: "Invite your team", blurb: "Office staff and crew get their own sign-in. Each invite is a link that sets their password." },
  ghl: { title: "Connect GoHighLevel", blurb: "Your own GoHighLevel location and private integration token. Your texts come from your number." },
  priceBook: { title: "Price book", blurb: "Start with a sample coating price book and edit it, or build your own." },
  payments: { title: "Set up payments", blurb: "Let customers pay deposits and invoices by card or bank. Money goes straight to your own Stripe account. You can skip this and finish later; estimates work either way." },
  import: { title: "Import your data (optional)", blurb: "Bring customers, jobs, estimates and invoices from Housecall Pro, Jobber or a spreadsheet. Preview first; you can roll an import back." },
};

export default function OnboardingPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [active, setActive] = useState("company");
  const [message, setMessage] = useState("");
  const [company, setCompany] = useState<Company | null>(null);
  const [invite, setInvite] = useState({ name: "", email: "", role: "crew_lead" });
  const [invites, setInvites] = useState<{ name: string; url: string }[]>([]);
  const [pay, setPay] = useState<PaySettings | null>(null);
  const [ghl, setGhl] = useState({ locationId: "", token: "", fromNumber: "" });

  // A first sign-in from the onboarding form arrives as /onboarding?step=payments: open that step first, then behave as usual.
  const forcedStep = useRef<string | null>(typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("step"));

  function load(advance = true) {
    api<Status>("/onboarding/status").then((data) => {
      setStatus(data);
      const forced = forcedStep.current;
      if (forced && data.steps.some((step) => step.key === forced)) {
        forcedStep.current = null;
        setActive(forced);
        return;
      }
      const next = data.steps.find((step) => !step.done && !step.skipped && !step.optional);
      if (advance && next) setActive(next.key);
    }).catch(() => undefined);
    api<{ settings: PaySettings }>("/settings/payments").then((data) => setPay(data.settings)).catch(() => undefined);
    api<{ company: Company }>("/settings/company").then((data) => setCompany(data.company)).catch(() => undefined);
  }
  useEffect(() => load(), []);

  /** Run a step action. Steps that finish the step move on; steps that can repeat (invites) stay put. */
  async function act(fn: () => Promise<unknown>, done: string, advance = true) {
    setMessage("");
    try {
      await fn();
      setMessage(done);
      load(advance);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }

  // Data import is owner-only in the API (GET /import), so office staff don't get the import step (QA R20 web crawl, Dec 9 2026).
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => { api<{ user?: { role?: string } }>("/auth/me").then((me) => setIsOwner(me.user?.role === "owner")).catch(() => undefined); }, []);
  const steps = (status?.steps ?? []).filter((step) => step.key !== "import" || isOwner);
  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="text-2xl font-medium">Set up {company?.name ?? "your company"}</h1>
      <p className="text-xs text-muted">Five steps plus an optional data import. You can skip any of them (including payments) and come back from Settings → Setup checklist.</p>
      {status?.intake ? (
        <div className="mt-3 rounded-lg border border-line bg-white p-3 text-[12px]" data-testid="intake-banner">
          <p className="font-semibold">We filled this in from your onboarding form.</p>
          <p className="mt-1 text-muted">Your business details, address, logins, estimate settings and price items came over from the form you sent{status.intake.einLast4 ? `, and your EIN is on file (ending ${status.intake.einLast4})` : ""}. Look them over and fix anything that's off.</p>
          <p className="mt-1" data-testid="intake-texting-status"><b>Texting registration:</b> {status.intake.textingRegistration === "collected" ? "we have your answers. We'll review them and submit them to the carriers. Approval usually takes several days and can take up to about two weeks. Customer texting stays off until the carriers approve it." : status.intake.textingNote || status.intake.textingRegistration}</p>
        </div>
      ) : null}
      <div className="mt-4 grid gap-4 md:grid-cols-[220px_1fr]">
        <ol className="space-y-1">
          {steps.map((step, index) => (
            <li key={step.key}>
              <button type="button" onClick={() => setActive(step.key)} className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[12px] ${active === step.key ? "bg-white font-semibold shadow-sm" : "hover:bg-white"}`}>
                <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${step.done ? "bg-[#2f6f4e] text-white" : step.skipped ? "bg-line text-muted" : "border border-line"}`}>{step.done ? "✓" : index + 1}</span>
                {LABELS[step.key]?.title}
                {step.skipped ? <span className="text-[10px] text-muted">skipped</span> : null}
              </button>
            </li>
          ))}
          {status?.done ? <li className="rounded-md bg-[#e8f3ec] px-2 py-2 text-[12px] text-[#2f6f4e]">All set. <Link href="/" className="underline">Open the board</Link></li> : null}
        </ol>
        <section className="rounded-lg border border-line bg-white p-5" data-testid={`onboarding-${active}`}>
          <h2 className="text-lg font-medium">{LABELS[active]?.title}</h2>
          <p className="text-xs text-muted">{LABELS[active]?.blurb}</p>
          {active === "company" && company ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {(["phone", "email", "address1", "city", "state", "postalCode", "website"] as const).map((key) => (
                <div key={key}>
                  <Label htmlFor={key}>{{ phone: "Phone", email: "Office email", address1: "Street address", city: "City", state: "State", postalCode: "ZIP", website: "Website" }[key]}</Label>
                  <Input id={key} value={company[key] ?? ""} onChange={(event) => setCompany({ ...company, [key]: event.target.value })} />
                </div>
              ))}
              <div className="sm:col-span-2">
                <Button type="button" onClick={() => void act(() => api("/settings/company", { method: "PATCH", body: JSON.stringify(company) }).then(() => api("/onboarding/company", { method: "POST" })), "Company info saved.")}>Save and continue</Button>
              </div>
            </div>
          ) : null}
          {active === "team" ? (
            <div className="mt-3">
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_140px_auto] sm:items-end">
                <div><Label htmlFor="invite-name">Name</Label><Input id="invite-name" value={invite.name} onChange={(event) => setInvite({ ...invite, name: event.target.value })} /></div>
                <div><Label htmlFor="invite-email">Email</Label><Input id="invite-email" value={invite.email} onChange={(event) => setInvite({ ...invite, email: event.target.value })} /></div>
                <div>
                  <Label htmlFor="invite-role">Role</Label>
                  <select id="invite-role" className="h-10 w-full rounded-md border border-line bg-panel px-2 text-sm" value={invite.role} onChange={(event) => setInvite({ ...invite, role: event.target.value })}>
                    <option value="dispatcher">Office</option><option value="crew_lead">Crew lead</option><option value="crew_member">Crew member</option>
                  </select>
                </div>
                <Button type="button" onClick={() => void act(async () => {
                  const data = await api<{ inviteUrl: string }>("/team/invite", { method: "POST", body: JSON.stringify(invite) });
                  setInvites((list) => [...list, { name: invite.name, url: data.inviteUrl }]);
                  setInvite({ name: "", email: "", role: "crew_lead" });
                }, "Invite created. Email is off in this build, so copy the link to them.", false)}>Invite</Button>
              </div>
              {invites.length ? (
                <ul className="mt-3 space-y-1 text-[12px]">
                  {invites.map((item) => <li key={item.url} className="rounded bg-paper px-2 py-1"><b>{item.name}</b>: <span className="break-all font-mono text-[11px]">{item.url}</span></li>)}
                </ul>
              ) : null}
              <div className="mt-3 flex gap-2"><Button type="button" variant="outline" onClick={() => void act(() => api("/onboarding/team", { method: "POST" }), "Team step done.")}>Done with team</Button></div>
            </div>
          ) : null}
          {active === "ghl" ? (
            <div className="mt-3 grid gap-3">
              <div><Label htmlFor="loc">Location id</Label><Input id="loc" value={ghl.locationId} onChange={(event) => setGhl({ ...ghl, locationId: event.target.value })} placeholder="From GoHighLevel → Settings → Business Profile" /></div>
              <div><Label htmlFor="pit">Private integration token</Label><Input id="pit" type="password" value={ghl.token} onChange={(event) => setGhl({ ...ghl, token: event.target.value })} placeholder="Stored encrypted. Never shown again." /></div>
              <div><Label htmlFor="from">Texts come from</Label><Input id="from" value={ghl.fromNumber} onChange={(event) => setGhl({ ...ghl, fromNumber: event.target.value })} placeholder="Your GoHighLevel number" /></div>
              <p className="text-[11px] text-muted">Outbound stays off until you turn it on in Settings → GoHighLevel connection, and the server-wide switch is also off in this build.</p>
              <div className="flex gap-2">
                <Button type="button" onClick={() => void act(async () => {
                  await api("/settings/ghl-connection", { method: "PUT", body: JSON.stringify(ghl) });
                  const test = await api<{ ok: boolean; message: string }>("/settings/ghl-connection/test", { method: "POST" });
                  if (!test.ok) throw new Error(test.message);
                  setMessage(test.message);
                }, "Connected and tested.")}>Save and test</Button>
                <Button type="button" variant="ghost" onClick={() => void act(() => api("/onboarding/ghl", { method: "POST" }), "Skipped for now.")}>Skip for now</Button>
              </div>
            </div>
          ) : null}
          {active === "priceBook" ? (
            <div className="mt-3 flex gap-2">
              <Button type="button" onClick={() => void act(() => api("/onboarding/price-book", { method: "POST" }), "Starter price book added. Edit it in Price book.")}>Add starter price book</Button>
              <Button type="button" variant="ghost" onClick={() => void act(() => api("/onboarding/priceBook", { method: "POST" }), "Skipped. Build your own in Price book.")}>I'll build my own</Button>
            </div>
          ) : null}
          {active === "payments" ? (
            <div className="mt-3 space-y-3" data-testid="onboarding-payments-step">
              {pay?.demo ? <p className="rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-3 py-2 text-[12px] text-[#5c4300]"><b>DEMO mode.</b> Pretend Stripe, no real account is touched and no money moves.</p> : null}
              {pay?.chargesEnabled ? (
                <p className="rounded bg-[#e8f3ec] px-3 py-2 text-[12px] text-[#2f6f4e]" data-testid="payments-ready">Stripe is connected and ready. Card and bank payments are on for your company.</p>
              ) : pay?.connected ? (
                <p className="rounded bg-[#fff6e0] px-3 py-2 text-[12px] text-[#7a5600]" data-testid="payments-pending">Your Stripe account is linked but Stripe is still verifying it. Card and bank payments turn on by themselves once Stripe says it is ready. Finish any open steps in Settings → Payments.</p>
              ) : null}
              {pay?.mode === "off" ? (
                <p className="text-[12px] text-attention">Online payments aren&apos;t turned on for this server yet. You can skip this step.</p>
              ) : !pay?.chargesEnabled ? (
                <>
                  {pay?.connectIntent ? (
                    <p className="rounded bg-[#eef5fb] px-3 py-2 text-[12px]" data-testid="payments-intent-note">
                      {pay.connectIntent === "existing" ? <>On your onboarding form you said you already have a Stripe account, so we put <b>connect your existing account</b> first.{pay.stripeEmail ? <> Sign in with {pay.stripeEmail}.</> : null}</> : null}
                      {pay.connectIntent === "new" ? <>On your onboarding form you said you need a Stripe account, so we put <b>create a new account</b> first.{pay.stripeEmail ? <> We&apos;ll start it with {pay.stripeEmail}.</> : null}</> : null}
                      {pay.connectIntent === "unsure" ? <>You weren&apos;t sure about Stripe on the form. If you&apos;ve ever taken payments through Stripe, connect that account. If not, create a new one.</> : null}
                      {pay.connectIntent === "later" ? <>You said you&apos;d set up payments later. Whenever you&apos;re ready, pick an option below. You can also skip.</> : null}
                    </p>
                  ) : null}
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(() => {
                      const pickNew = pay?.connectIntent === "new";
                      const pointedAt = (key: "existing" | "new") => pay?.connectIntent === key;
                      const existingCard = pay?.existingConnectAvailable ? (
                        <div key="existing" className={`rounded-lg border p-3 ${pointedAt("existing") ? "border-accent ring-1 ring-accent" : "border-line"}`} data-testid="card-existing" data-pointed={pointedAt("existing") ? "true" : "false"}>
                          <p className="text-[12px] font-semibold">Already have Stripe?{pointedAt("existing") ? <span className="ml-2 rounded-full bg-accent px-2 py-0.5 text-[10px] font-semibold text-white">Your pick</span> : null}</p>
                          <p className="mt-1 text-[11px] text-muted">Sign in to your Stripe account, approve, and come right back. Nothing to copy or paste.</p>
                          <Button type="button" className="mt-2" variant={pointedAt("new") ? "outline" : "default"} data-testid="onboarding-connect-existing" onClick={() => void act(async () => {
                            const data = await api<{ authorizeUrl: string }>("/settings/payments/connect-existing", { method: "POST" });
                            window.location.href = data.authorizeUrl;
                          }, "Opening Stripe…", false)}>Connect my existing Stripe account</Button>
                        </div>
                      ) : pointedAt("existing") ? (
                        <div key="existing-off" className="rounded-lg border border-line p-3" data-testid="card-existing-unavailable">
                          <p className="text-[12px] font-semibold">Already have Stripe?</p>
                          <p className="mt-1 text-[11px] text-muted">Linking an account you already have isn&apos;t switched on for this server yet. Tell us and we&apos;ll sort it out, or create a new account instead.</p>
                        </div>
                      ) : null;
                      const newCard = (
                        <div key="new" className={`rounded-lg border p-3 ${pointedAt("new") ? "border-accent ring-1 ring-accent" : "border-line"}`} data-testid="card-new" data-pointed={pointedAt("new") ? "true" : "false"}>
                          <p className="text-[12px] font-semibold">New to Stripe?{pointedAt("new") ? <span className="ml-2 rounded-full bg-accent px-2 py-0.5 text-[10px] font-semibold text-white">Your pick</span> : null}</p>
                          <p className="mt-1 text-[11px] text-muted">Create a Stripe account in a few clicks. Stripe asks for your business and bank details on its own secure pages. Payouts go to your bank.</p>
                          <Button type="button" className="mt-2" variant={pointedAt("new") || !pay?.existingConnectAvailable ? "default" : "outline"} data-testid="onboarding-create-new" onClick={() => void act(async () => {
                            const data = await api<{ onboardingUrl: string | null; note: string | null }>("/settings/payments/connect", { method: "POST" });
                            if (data.onboardingUrl) window.location.href = data.onboardingUrl;
                          }, "Stripe account started.")}>Create a new Stripe account</Button>
                        </div>
                      );
                      return pickNew ? [newCard, existingCard] : [existingCard, newCard];
                    })()}
                  </div>
                </>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {!pay?.chargesEnabled ? <Button type="button" variant="ghost" data-testid="onboarding-skip-payments" onClick={() => void act(() => api("/onboarding/payments", { method: "POST" }), "Skipped for now. You\u2019ll see a \"Set up payments\" reminder on the home screen and in Settings until it's done.")}>Skip for now</Button> : null}
                {pay?.chargesEnabled ? <Button type="button" variant="outline" onClick={() => void act(() => api("/onboarding/payments", { method: "POST" }), "Payments step done.")}>Continue</Button> : null}
              </div>
              <p className="text-[11px] text-muted">Skipping is fine: estimates still work, they just have no online pay button until Stripe is ready.</p>
            </div>
          ) : null}
          {active === "import" && isOwner ? (
            <div className="mt-3 space-y-3">
              <DataImport compact onImported={() => load(false)} />
              <Button type="button" variant="ghost" onClick={() => void act(() => api("/onboarding/import", { method: "POST" }), "Skipped. Import any time from Settings → Import your data.")}>Skip, I'm starting fresh</Button>
            </div>
          ) : null}
          {active === "import" && !isOwner ? (
            <p className="mt-3 rounded-md bg-paper p-3 text-[12px] text-muted">Only the company owner can import data.</p>
          ) : null}
          {message ? <p className="mt-3 text-xs" data-testid="onboarding-message">{message}</p> : null}
        </section>
      </div>
    </div>
  );
}
