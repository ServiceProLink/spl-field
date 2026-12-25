"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { DEMO_MODE, api } from "@/lib/api";
import { webPageAccess } from "@serviceprolink/shared";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";
import { createContext, useContext, useRef } from "react";

type AccessInput = Parameters<typeof webPageAccess>[1];
const SettingsAccessContext = createContext<AccessInput | null>(null);

export function SettingsNav() {
  const path = usePathname();
  const [inbox, setInbox] = useState(false);
  const [payDue, setPayDue] = useState(false);
  // Hide Settings menu entries for pages this role can't use (same rules as the page guard in the shell) (QA R20).
  const [access, setAccess] = useState<AccessInput | null>(null);
  const companyFeatures = useCompanyFeatures();
  useEffect(() => {
    api<{ user?: { role?: string }; features?: { feedbackInbox?: boolean; office?: boolean; finance?: boolean; platformAdmin?: boolean }; payments?: { show?: boolean } | null; permissions?: AccessInput["permissions"] }>("/auth/me").then((me) => { setInbox(Boolean(me.features?.feedbackInbox)); setPayDue(Boolean(me.payments?.show)); setAccess({ role: me.user?.role, features: me.features, permissions: me.permissions }); }).catch(() => setInbox(false));
  }, []);
  // Hide a group heading ("Money", "Connections" ...) when every entry under it is hidden for this role (QA R20).
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    for (const group of el.querySelectorAll<HTMLElement>("[data-settings-group]")) {
      let next = group.nextElementSibling;
      let any = false;
      while (next && !next.hasAttribute("data-settings-group")) {
        if (next.tagName === "A") { any = true; break; }
        next = next.nextElementSibling;
      }
      group.style.display = any ? "" : "none";
    }
  });
  return (
    <div ref={root} className="contents">
    <SettingsAccessContext.Provider value={access}>
    <>
      <details className="rounded-xl border border-line bg-white text-[14px] lg:hidden" data-testid="settings-nav-mobile">
        <summary className="cursor-pointer px-3 py-2.5 font-display text-base font-bold">Settings menu ▾</summary>
        <nav className="px-2 pb-2" aria-label="Settings">
      <Group title="Your business" />
      <Item href="/settings" path={path}>Company info, logo, terms</Item>
      <Item href="/price-book" path={path}>Price book</Item>
      {companyFeatureOn(companyFeatures, "aiFloorVisualizer") ? <Item href="/settings/floor-swatches" path={path}>Floor swatches</Item> : null}
      {companyFeatureOn(companyFeatures, "publicFloorVisualizer") ? <Item href="/settings/features" path={path}>Public visualizer</Item> : null}
      <Item href="/settings/lead-sources" path={path}>Lead sources</Item>
      <Item href="/settings/features" path={path}>Features</Item>
      <Item href="/settings/job-fields" path={path}>Job fields</Item>
      <Item href="/checklists" path={path}>Job checklist</Item>
      <Item href="/settings/late-fees" path={path}>Late fees</Item>
      <Group title="Money" />
      <Item href="/settings/payments" path={path}>Payments{payDue ? <span className="ml-1 rounded-full bg-accent px-1.5 text-[10px] font-bold" data-testid="payments-nav-dot-mobile">set up</span> : null}</Item>
      <Item href="/settings/billing" path={path}>ServiceProLink plan</Item>
      {companyFeatureOn(companyFeatures, "quickbooksSync") ? <Item href="/settings/accounting" path={path}>Accounting</Item> : null}
      <Group title="People" />
      <Item href="/team" path={path}>Team members</Item>
      <Item href="/settings/roles" path={path}>Team and permissions</Item>
      <Item href="/settings/crews" path={path}>Crews</Item>
      <Group title="Customer messages" />
      <Item href="/settings/reminders" path={path}>Appointment reminders</Item>
      <Item href="/settings/notifications" path={path}>Notifications</Item>
      <Item href="/settings/ai-rep" path={path}>AI rep</Item>
      <Item href="/settings/ai-knowledge" path={path}>AI knowledge</Item>
      <Item href="/settings/outbox" path={path}>Outbox preview</Item>
      <Item href="/settings/portal-requests" path={path}>Portal requests</Item>
      <Group title="Connections" />
      <Item href="/settings/gohighlevel" path={path}>GoHighLevel connection</Item>
      <Item href="/sync" path={path}>GoHighLevel sync log</Item>
      <Item href="/settings/integrations" path={path}>Integrations</Item>
      <Item href="/settings/automations" path={path}>Pipeline automations</Item>
      <Group title="Tools" />
      <Item href="/settings/import" path={path}>Import your data</Item>
      <Item href="/settings/trash" path={path}>Recently deleted</Item>
      <Item href="/onboarding" path={path}>Setup checklist</Item>
      {inbox ? <Item href="/settings/feedback" path={path}>Feedback inbox</Item> : null}
      {inbox && DEMO_MODE ? <Item href="/feedback" path={path}>Demo feedback (testers)</Item> : null}
        </nav>
      </details>
      <nav className="hidden self-start rounded-xl border border-line bg-white p-2 text-[13px] lg:block" aria-label="Settings">
        <p className="px-2 py-1 font-display text-base font-bold">Settings</p>
      <Group title="Your business" />
      <Item href="/settings" path={path}>Company info, logo, terms</Item>
      <Item href="/price-book" path={path}>Price book</Item>
      {companyFeatureOn(companyFeatures, "aiFloorVisualizer") ? <Item href="/settings/floor-swatches" path={path}>Floor swatches</Item> : null}
      {companyFeatureOn(companyFeatures, "publicFloorVisualizer") ? <Item href="/settings/features" path={path}>Public visualizer</Item> : null}
      <Item href="/settings/lead-sources" path={path}>Lead sources</Item>
      <Item href="/settings/features" path={path}>Features</Item>
      <Item href="/settings/job-fields" path={path}>Job fields</Item>
      <Item href="/checklists" path={path}>Job checklist</Item>
      <Item href="/settings/late-fees" path={path}>Late fees</Item>
      <Group title="Money" />
      <Item href="/settings/payments" path={path}>Payments{payDue ? <span className="ml-1 rounded-full bg-accent px-1.5 text-[10px] font-bold" data-testid="payments-nav-dot">set up</span> : null}</Item>
      <Item href="/settings/billing" path={path}>ServiceProLink plan</Item>
      {companyFeatureOn(companyFeatures, "quickbooksSync") ? <Item href="/settings/accounting" path={path}>Accounting</Item> : null}
      <Group title="People" />
      <Item href="/team" path={path}>Team members</Item>
      <Item href="/settings/roles" path={path}>Team and permissions</Item>
      <Item href="/settings/crews" path={path}>Crews</Item>
      <Group title="Customer messages" />
      <Item href="/settings/reminders" path={path}>Appointment reminders</Item>
      <Item href="/settings/notifications" path={path}>Notifications</Item>
      <Item href="/settings/ai-rep" path={path}>AI rep</Item>
      <Item href="/settings/ai-knowledge" path={path}>AI knowledge</Item>
      <Item href="/settings/outbox" path={path}>Outbox preview</Item>
      <Item href="/settings/portal-requests" path={path}>Portal requests</Item>
      <Group title="Connections" />
      <Item href="/settings/gohighlevel" path={path}>GoHighLevel connection</Item>
      <Item href="/sync" path={path}>GoHighLevel sync log</Item>
      <Item href="/settings/integrations" path={path}>Integrations</Item>
      <Item href="/settings/automations" path={path}>Pipeline automations</Item>
      <Group title="Tools" />
      <Item href="/settings/import" path={path}>Import your data</Item>
      <Item href="/settings/trash" path={path}>Recently deleted</Item>
      <Item href="/onboarding" path={path}>Setup checklist</Item>
      {inbox ? <Item href="/settings/feedback" path={path}>Feedback inbox</Item> : null}
      {inbox && DEMO_MODE ? <Item href="/feedback" path={path}>Demo feedback (testers)</Item> : null}
      </nav>
    </>
    </SettingsAccessContext.Provider>
    </div>
  );
}

/** Group headings are hidden by CSS when every entry under them is hidden for this role (QA R20). */
function Group({ title }: { title: string }) {
  return <p data-settings-group="" className="px-2 pb-0.5 pt-3 text-[10px] font-bold uppercase tracking-wide text-muted">{title}</p>;
}

function Item({ href, path, children }: { href: string; path: string; children: React.ReactNode }) {
  const access = useContext(SettingsAccessContext);
  // Until /auth/me answers, keep entries hidden only if they'd be refused; unknown session shows them (office default is fine for a moment).
  if (access && !webPageAccess(href, access).allowed) return null;
  const active = href === "/settings" ? path === "/settings" : path.startsWith(href);
  return (
    <Link className={`block rounded-lg px-2 py-1.5 ${active ? "bg-tint font-bold text-ink" : "hover:bg-search"}`} href={href} aria-current={active ? "page" : undefined}>
      {children}
    </Link>
  );
}
