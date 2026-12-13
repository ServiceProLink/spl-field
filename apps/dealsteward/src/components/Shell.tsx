"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, clearToken, getToken, setToken } from "@/lib/api";

const LINKS = [
  { href: "/pipeline", label: "Pipeline" },
  { href: "/calendar", label: "Calendar" },
  { href: "/compliance", label: "Compliance" },
  { href: "/settings", label: "Brokerage" },
  { href: "/settings/integrations", label: "Integrations" },
];

const PUBLIC = (path: string) => path === "/login" || path === "/health" || path.startsWith("/sign") || path.startsWith("/tour") || path.startsWith("/api/");

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [office, setOffice] = useState("");
  const [role, setRole] = useState("");
  const [oversight, setOversight] = useState(false);
  const [demo, setDemo] = useState(false);
  const [email, setEmail] = useState("");
  const [personas, setPersonas] = useState<{ key: string; name: string; title: string; email: string }[]>([]);
  const [switching, setSwitching] = useState("");
  const [switchError, setSwitchError] = useState("");
  useEffect(() => {
    if (PUBLIC(path)) return;
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    Promise.all([
      api<{ viewer: { label: string; email?: string; oversight?: boolean; demo?: boolean }; demoPersonas?: { key: string; name: string; title: string; email: string }[] }>("/dealsteward/bootstrap"),
      api<{ settings: { displayName: string } }>("/dealsteward/settings"),
    ])
      .then(([boot, settings]) => {
        setRole(boot.viewer.label);
        setOversight(boot.viewer.oversight === true);
        setDemo(boot.viewer.demo === true);
        setEmail(boot.viewer.email ?? "");
        setPersonas(boot.demoPersonas ?? []);
        setOffice(settings.settings.displayName);
      })
      .catch(() => {
        clearToken();
        router.replace("/login");
      });
  }, [path, router]);
  if (PUBLIC(path)) return <>{children}</>;

  async function switchPersona(persona: string) {
    setSwitching(persona);
    setSwitchError("");
    try {
      const result = await api<{ token: string }>("/dealsteward/demo/session", { method: "POST", body: JSON.stringify({ persona }) });
      setToken(result.token);
      const boot = await api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap");
      const dest = boot.viewer.oversight ? "/oversight" : "/pipeline";
      if (window.location.pathname === dest) window.location.reload();
      else window.location.assign(dest);
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : "Could not switch roles.");
      setSwitching("");
    }
  }

  const links = oversight ? [{ href: "/oversight", label: "Broker oversight" }, { href: "/playbooks", label: "Stage playbooks" }, ...LINKS] : LINKS;
  return (
    <div className="min-h-screen">
      {demo ? (
        <div className="border-b border-line bg-sand">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-2">
            <p className="text-xs uppercase tracking-[0.16em] text-brass">Demo role</p>
            {personas.map((persona) => {
              const current = persona.email.toLowerCase() === email.toLowerCase();
              return (
                <button
                  key={persona.key}
                  type="button"
                  disabled={current || switching !== ""}
                  className={`rounded-full px-3 py-1 text-sm ${current ? "bg-teal text-panel" : "border border-line bg-panel"}`}
                  onClick={() => switchPersona(persona.key)}
                >
                  {switching === persona.key ? "Opening…" : persona.name.split(" ")[0]}
                  <span className={current ? "text-sand" : "text-muted"}> · {persona.title === "Transaction Coordinator" ? "TC" : persona.title === "Managing Broker" ? "Broker" : "Agent"}</span>
                </button>
              );
            })}
            {switchError ? <p className="text-xs text-coral">{switchError}</p> : null}
          </div>
        </div>
      ) : null}
      <header className="border-b border-line bg-teal-deep text-panel">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href={oversight ? "/oversight" : "/pipeline"} className="flex min-w-0 items-baseline gap-2">
            <span className="font-display text-xl">DealSteward</span>
            <span className="truncate text-xs tracking-wide text-sand">{office || "Your brokerage"}{role ? ` · ${role}` : ""}</span>
          </Link>
          <nav className="flex w-full flex-wrap items-center gap-1 text-sm sm:w-auto">
            {links.map((link) => {
              const active = link.href === "/settings" ? path === "/settings" : path.startsWith(link.href);
              return (
                <Link key={link.href} href={link.href} className={`rounded-full px-3 py-1 ${active ? "bg-panel text-teal-deep" : "text-sand"}`}>
                  {link.label}
                </Link>
              );
            })}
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
