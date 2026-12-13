"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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
    <div data-testid="more-screen">
      <h1 className="text-2xl">More</h1>
      <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-white">
        {links.map((link) => (
          <li key={link.href}>
            <Link href={link.href} className="block px-3 py-2">
              <span className="font-semibold">{link.label}</span>
              <span className="block text-xs text-muted">{link.detail}</span>
            </Link>
          </li>
        ))}
      </ul>
      <button type="button" className="mt-4 text-sm font-semibold text-coral" onClick={() => { clearToken(); window.location.assign("/login"); }}>Sign out</button>
    </div>
  );
}
