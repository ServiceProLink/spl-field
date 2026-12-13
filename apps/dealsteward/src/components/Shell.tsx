"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, clearToken, getToken, setToken } from "@/lib/api";
import { QuickAdd } from "@/components/QuickAdd";

type Viewer = { label: string; key?: string; email?: string; name?: string; oversight?: boolean; demo?: boolean };
type Persona = { key: string; name: string; title: string; email: string };

const PUBLIC = (path: string) => path === "/login" || path === "/health" || path.startsWith("/sign") || path.startsWith("/tour") || path.startsWith("/api/");

function Icon({ name }: { name: string }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, "aria-hidden": true } as const;
  if (name === "home") return <svg {...common}><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" /></svg>;
  if (name === "deals") return <svg {...common}><path d="M4 7h16M4 12h16M4 17h10" /></svg>;
  if (name === "calendar") return <svg {...common}><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M8 3v4M16 3v4M4 10h16" /></svg>;
  if (name === "people") return <svg {...common}><circle cx="9" cy="8" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><circle cx="17" cy="9" r="2.2" /><path d="M16 19a4.5 4.5 0 0 1 4.5-4" /></svg>;
  if (name === "messages") return <svg {...common}><path d="M5 6h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-4 3v-3H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z" /></svg>;
  if (name === "oversight") return <svg {...common}><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" /><circle cx="12" cy="12" r="2.5" /></svg>;
  return <svg {...common}><circle cx="6" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="18" cy="12" r="1.2" fill="currentColor" /></svg>;
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [office, setOffice] = useState("");
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [switching, setSwitching] = useState("");
  const [switchError, setSwitchError] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [quick, setQuick] = useState(false);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (PUBLIC(path)) return;
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    Promise.all([
      api<{ viewer: Viewer; demoPersonas?: Persona[] }>("/dealsteward/bootstrap"),
      api<{ settings: { displayName: string } }>("/dealsteward/settings"),
    ])
      .then(([boot, settings]) => {
        setViewer(boot.viewer);
        setPersonas(boot.demoPersonas ?? []);
        setOffice(settings.settings.displayName);
      })
      .catch(() => {
        clearToken();
        router.replace("/login");
      });
    api<{ unread: number }>("/dealsteward/inbox").then((data) => setUnread(data.unread)).catch(() => setUnread(0));
  }, [path, router]);

  if (PUBLIC(path)) return <>{children}</>;

  async function switchPersona(persona: string) {
    setSwitching(persona);
    setSwitchError("");
    try {
      const result = await api<{ token: string }>("/dealsteward/demo/session", { method: "POST", body: JSON.stringify({ persona }) });
      setToken(result.token);
      const boot = await api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap");
      const dest = boot.viewer.oversight ? "/oversight" : "/";
      if (window.location.pathname === dest) window.location.reload();
      else window.location.assign(dest);
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : "Could not switch roles.");
      setSwitching("");
    }
  }

  const oversight = viewer?.oversight === true;
  const canAssign = viewer?.key === "managing_broker" || viewer?.key === "transaction_coordinator";
  const tabs = [
    { href: "/", label: "Home", icon: "home" },
    { href: "/pipeline", label: "Deals", icon: "deals" },
    { href: "/calendar", label: "Calendar", icon: "calendar" },
    { href: "/people", label: "People", icon: "people" },
    { href: "/messages", label: "Messages", icon: "messages" },
    ...(oversight ? [{ href: "/oversight", label: "Oversight", icon: "oversight" }] : []),
    { href: "/more", label: "More", icon: "more" },
  ];
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));

  return (
    <div className="min-h-screen bg-paper text-ink md:grid" style={{ gridTemplateColumns: collapsed ? "72px 1fr" : "196px 1fr" }}>
      <aside className="sticky top-0 hidden h-screen flex-col border-r border-teal-deep bg-teal-deep text-white md:flex" data-testid="side-nav">
        <div className="flex items-center justify-between px-3 pt-3">
          <Link href={oversight ? "/oversight" : "/"} className={`font-display text-lg font-extrabold tracking-tight ${collapsed ? "sr-only" : ""}`}>DealSteward</Link>
          <button className="rounded px-1 text-white/70 hover:bg-white/10" type="button" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? ">" : "<"}
          </button>
        </div>
        {!collapsed ? <p className="truncate px-3 pb-3 pt-1 text-[12px] text-white/70">{office || "Your brokerage"}</p> : <div className="h-3" />}
        <div className="px-2">
          <button className="flex h-10 w-full items-center justify-center rounded-lg bg-white text-[13px] font-bold text-teal-deep" type="button" data-testid="quick-add-open" onClick={() => setQuick(true)}>
            {collapsed ? "+" : "+ New"}
          </button>
        </div>
        <nav className="mt-3 flex-1 space-y-0.5 overflow-y-auto px-2" aria-label="Main">
          {tabs.map((item) => (
            <Link key={item.href} href={item.href} className={`block rounded-lg px-3 py-1.5 text-[13px] ${active(item.href) ? "bg-white font-bold text-teal-deep" : "font-medium text-white/85 hover:bg-white/10"}`} aria-current={active(item.href) ? "page" : undefined}>
              {collapsed ? item.label.slice(0, 1) : item.label}
              {!collapsed && item.href === "/messages" && unread > 0 ? <span className="ml-2 rounded-full bg-brass px-1.5 text-[10px] text-white">{unread}</span> : null}
            </Link>
          ))}
        </nav>
        <div className="border-t border-white/15 p-3">
          <p className="text-[12px] font-semibold">{collapsed ? (viewer?.name || "?").slice(0, 1) : viewer?.name || ""}</p>
          {!collapsed ? <p className="text-[11px] text-white/60">{viewer?.label || ""}</p> : null}
          <button className="mt-2 text-[12px] font-semibold text-[#f0d7a2]" type="button" onClick={() => { clearToken(); router.push("/login"); }}>Sign out</button>
        </div>
      </aside>
      <div className="min-w-0">
        {viewer?.demo ? (
          <div className="border-b border-line bg-sand px-3 py-2" data-testid="demo-banner">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-brass">Sample brokerage · nothing here is texted or emailed</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {personas.map((persona) => {
                const current = persona.email.toLowerCase() === (viewer.email || "").toLowerCase();
                const short = persona.title === "Transaction Coordinator" ? "TC" : persona.title === "Managing Broker" ? "Broker" : "Agent";
                return (
                  <button key={persona.key} type="button" disabled={current || switching !== ""} data-testid={`demo-${persona.key}`} className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${current ? "bg-teal text-white" : "border border-line bg-white"}`} onClick={() => switchPersona(persona.key)}>
                    {switching === persona.key ? "Opening…" : `${persona.name.split(" ")[0]} · ${short}`}
                  </button>
                );
              })}
              {switchError ? <span className="text-xs text-coral">{switchError}</span> : null}
            </div>
          </div>
        ) : null}
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-line bg-white px-4 py-2 md:hidden">
          <Link href={oversight ? "/oversight" : "/"} className="font-display text-lg font-extrabold text-teal-deep">DealSteward</Link>
          <p className="truncate text-[12px] text-muted">{viewer?.name ? `${viewer.name} · ${viewer.label}` : office}</p>
        </header>
        <main className="px-3 py-4 pb-24 md:px-5 md:pb-6">{children}</main>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-white md:hidden" aria-label="Main" data-testid="tab-bar">
        {tabs.map((item) => (
          <Link key={item.href} href={item.href} className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-1.5 text-[10px] font-semibold ${active(item.href) ? "text-teal" : "text-muted"}`} aria-current={active(item.href) ? "page" : undefined}>
            <Icon name={item.icon} />
            <span className="truncate">{item.label}</span>
            {item.href === "/messages" && unread > 0 ? <span className="sr-only">{unread} unread</span> : null}
          </Link>
        ))}
      </nav>
      <button type="button" className="fixed bottom-20 right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-teal text-3xl font-light text-white shadow-lg md:hidden" aria-label="Quick add" data-testid="quick-add-fab" onClick={() => setQuick(true)}>+</button>
      <QuickAdd open={quick} canAssign={canAssign} onClose={() => setQuick(false)} />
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
    <nav className="my-3 flex gap-2 overflow-x-auto text-sm" aria-label="Deal">
      {links.map((link) => (
        <Link key={link.href} href={link.href} className={`shrink-0 rounded-full px-3 py-1 ${path === link.href ? "bg-teal font-semibold text-white" : "border border-line bg-white"}`}>
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
