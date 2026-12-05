"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { DEMO_MODE, api } from "@/lib/api";

export function SettingsNav() {
  const [inbox, setInbox] = useState(false);
  const [payDue, setPayDue] = useState(false);
  useEffect(() => {
    api<{ features?: { feedbackInbox?: boolean }; payments?: { show?: boolean } | null }>("/auth/me").then((me) => { setInbox(Boolean(me.features?.feedbackInbox)); setPayDue(Boolean(me.payments?.show)); }).catch(() => setInbox(false));
  }, []);
  return (
    <nav className="rounded-lg border border-line bg-white p-2 text-[12px]">
      <p className="px-2 py-1 text-[10px] font-semibold uppercase text-muted">Settings</p>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings">Company</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/price-book">Price book and cost book</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/billing">ServiceProLink plan</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/payments">Payments{payDue ? <span className="ml-1 rounded-full bg-[#e0b000] px-1.5 text-[9px] font-semibold text-white" data-testid="payments-nav-dot">set up</span> : null}</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/accounting">Accounting</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/ai-rep">AI rep</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/reminders">Appointment reminders</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/notifications">Notifications</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/roles">Team and permissions</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/crews">Crews</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/automations">Pipeline automations</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/integrations">Integrations</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/lead-sources">Lead sources</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/outbox">Outbox preview</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/gohighlevel">GoHighLevel connection</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/sync">GoHighLevel sync log</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/import">Import your data</Link>
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/trash">Recently deleted</Link>
      {inbox ? <Link className="block rounded px-2 py-1 hover:bg-tint" href="/settings/feedback">Feedback inbox</Link> : null}
      {inbox && DEMO_MODE ? <Link className="block rounded px-2 py-1 hover:bg-tint" href="/feedback">Demo feedback (testers)</Link> : null}
      <Link className="block rounded px-2 py-1 hover:bg-tint" href="/onboarding">Setup checklist</Link>
    </nav>
  );
}
