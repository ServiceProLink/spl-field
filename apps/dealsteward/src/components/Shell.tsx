"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { clearToken, getToken } from "@/lib/api";

const LINKS = [
  { href: "/pipeline", label: "Pipeline" },
  { href: "/calendar", label: "Calendar" },
  { href: "/compliance", label: "Compliance" },
  { href: "/settings", label: "Brokerage" },
  { href: "/settings/integrations", label: "Integrations" },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  if (path === "/login" || path.startsWith("/sign") || path.startsWith("/tour")) return <>{children}</>;
  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-teal-deep text-panel">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/pipeline" className="flex items-baseline gap-2">
            <span className="font-display text-xl">DealSteward</span>
            <span className="text-xs tracking-wide text-sand">Florida brokerages</span>
          </Link>
          <nav className="flex items-center gap-1 text-sm">
            {LINKS.map((link) => (
              <Link key={link.href} href={link.href} className={`rounded-full px-3 py-1 ${path.startsWith(link.href) ? "bg-panel text-teal-deep" : "text-sand"}`}>
                {link.label}
              </Link>
            ))}
            <button
              className="rounded-full px-3 py-1 text-sand"
              onClick={() => {
                clearToken();
                router.push("/login");
              }}
            >
              Sign out
            </button>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      {typeof window !== "undefined" && !getToken() ? null : null}
    </div>
  );
}

export function DealNav({ id }: { id: string }) {
  const path = usePathname();
  const links = [
    { href: `/deals/${id}`, label: "Overview" },
    { href: `/deals/${id}/contract`, label: "Contract studio" },
    { href: `/deals/${id}/listing`, label: "Listing pack" },
    { href: `/deals/${id}/comms`, label: "Comms" },
    { href: `/deals/${id}/documents`, label: "Vault" },
    { href: `/deals/${id}/net`, label: "Net sheet" },
    { href: `/deals/${id}/tour`, label: "Tour" },
    { href: `/deals/${id}/feedback`, label: "Feedback" },
  ];
  return (
    <nav className="mb-4 flex gap-2 overflow-x-auto text-sm">
      {links.map((link) => {
        const active = path === link.href;
        return (
          <Link key={link.href} href={link.href} className={`shrink-0 rounded-full border px-3 py-1 ${active ? "border-teal bg-teal text-panel" : "border-line bg-panel"}`}>
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
