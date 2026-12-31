"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api, clearToken } from "@/lib/api";
import { releasePushOnSignOut } from "@/lib/pwa";

const LINKS = [
  { href: "/seller-tools/cash-offer", label: "Cash Offer Decoder", detail: "Compare cash/iBuyer offers against traditional listing net" },
  { href: "/seller-tools/homeowner-portal", label: "Post-Closing Homeowner Portal", detail: "Past-client equity updates and sell-signal alerts" },
  { href: "/seller-tools/inherited-home", label: "Inherited Home Navigator", detail: "Shared family workspaces and Florida probate checklists" },
  { href: "/seller-tools/prep-planner", label: "Pre-Listing Prep Planner", detail: "Condition surveys, prioritized prep lists, and contractor quotes" },
  { href: "/seller-tools/farm", label: "Farm & Expired Dashboard", detail: "Public parcel CSV import, Fair Housing-safe scoring, and QR mail export" },
  { href: "/people", label: "People", detail: "Clients and vendors" },
  { href: "/messages", label: "Messages", detail: "Drafts wait here until you approve them" },
  { href: "/team-chat", label: "Team chat", detail: "Message agents, brokers, and coordinators inside DealSteward" },
  { href: "/seller-readiness", label: "Seller Readiness Report", detail: "Your branded Florida seller report link, QR code, and homeowner reports" },
  { href: "/forms", label: "Forms library", detail: "Sample Florida disclosures and licensed-form placeholders" },
  { href: "/feedback", label: "App feedback", detail: "Notes sent about DealSteward. Not showing feedback." },
  { href: "/compliance", label: "Compliance", detail: "Files waiting on a sign-off" },
  { href: "/settings", label: "Brokerage settings", detail: "Name, checklist, texting, and team" },
  { href: "/military-move", label: "Military Move Planner", detail: "Share a sell-or-rent move plan link and see who asked for a review" },
  { href: "/settings/onboarding", label: "Brokerage onboarding", detail: "Create intake links and read submitted brokerage forms" },
  { href: "/settings/integrations", label: "Integrations", detail: "API keys and webhooks" },
  { href: "/terms", label: "Terms", detail: "Software terms, Fair Housing, and the not-a-brokerage notice" },
  { href: "/privacy", label: "Privacy", detail: "What DealSteward stores, and how to ask for deletion" },
  { href: "/sms-terms", label: "SMS terms", detail: "Consent, STOP, and quiet hours" },
  { href: "/data-deletion", label: "Delete an account", detail: "Request deletion if you cannot sign in" },
];

function setTheme(mode: "system" | "light" | "dark") {
  localStorage.setItem("dealsteward-theme", mode);
  const dark = mode === "dark" || (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export default function MorePage() {
  const [oversight, setOversight] = useState(false);
  const [sellerModulesEnabled, setSellerModulesEnabled] = useState(false);
  const [pwaEnabled, setPwaEnabled] = useState(false);

  useEffect(() => {
    api<{ enabled: boolean }>("/dealsteward/seller-modules/status").then((d) => setSellerModulesEnabled(Boolean(d.enabled))).catch(() => setSellerModulesEnabled(false));
    api<{ enabled: boolean }>("/dealsteward/pwa/status").then((d) => setPwaEnabled(Boolean(d.enabled))).catch(() => setPwaEnabled(false));
    api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap").then((boot) => setOversight(boot.viewer.oversight === true)).catch(() => setOversight(false));
  }, []);

  const links = [
    ...(pwaEnabled ? [
      { href: "/m/leads", label: "Phone lead inbox", detail: "Call or text new leads fast and see speed-to-lead" },
      { href: "/m/notifications", label: "Lead alerts and install app", detail: "Phone notifications for new seller leads, quiet hours, and installing DealSteward" },
    ] : []),
    ...(oversight ? [
      { href: "/oversight", label: "Broker oversight", detail: "Every active file, by agent" },
      { href: "/playbooks", label: "Stage playbooks", detail: "Documents, signatures, and deadlines for each stage" },
    ] : []),
    ...LINKS,
  ];

  return (
    <div data-testid="more-screen" className="mx-auto max-w-3xl">
      <PageHeader title="More" detail="Settings, compliance, and sign out." />
      <Panel>
        <ul>
          {links.map((link) => (
            <li key={link.href} className="border-b border-line last:border-b-0">
              <Link href={link.href} className="block px-4 py-3 transition-colors hover:bg-paper">
                <span className="text-[14px] font-medium">{link.label}</span>
                <span className="block text-[12px] text-muted">{link.detail}</span>
              </Link>
            </li>
          ))}
          <li className="px-4 py-3">
            <p className="text-[14px] font-medium">Appearance</p>
            <div className="mt-2 flex gap-1" role="group" aria-label="Color theme">
              {(["system", "light", "dark"] as const).map((mode) => (
                <button key={mode} type="button" data-testid={`theme-${mode}`} className="rounded-lg bg-paper px-3 py-1 text-[13px] font-medium capitalize" onClick={() => setTheme(mode)}>{mode}</button>
              ))}
            </div>
            <p className="mt-1 text-[12px] text-muted">System follows this device.</p>
          </li>
        </ul>
      </Panel>
      <button type="button" className="mt-4 text-[13px] font-medium text-coral" onClick={() => { void releasePushOnSignOut().finally(() => { clearToken(); window.location.assign("/login"); }); }}>Sign out</button>
    </div>
  );
}
