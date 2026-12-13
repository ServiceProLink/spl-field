"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api, clearToken } from "@/lib/api";

const LINKS = [
  { href: "/compliance", label: "Compliance", detail: "Files waiting on a sign-off" },
  { href: "/settings", label: "Brokerage settings", detail: "Name, checklist, texting, and team" },
  { href: "/settings/integrations", label: "Integrations", detail: "API keys and webhooks" },
];

export default function MorePage() {
  const [oversight, setOversight] = useState(false);

  useEffect(() => {
    api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap").then((boot) => setOversight(boot.viewer.oversight === true)).catch(() => setOversight(false));
  }, []);

  const links = [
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
        </ul>
      </Panel>
      <button type="button" className="mt-4 text-[13px] font-medium text-coral" onClick={() => { clearToken(); window.location.assign("/login"); }}>Sign out</button>
    </div>
  );
}
