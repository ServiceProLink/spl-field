"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Calendar, Eye, Home, Kanban, MessageSquare, MoreHorizontal, PanelLeft, Plus, Users } from "lucide-react";
import { api, clearToken, getToken, setToken } from "@/lib/api";
import { initials } from "@/lib/format";
import { QuickAdd } from "@/components/QuickAdd";

type Viewer = { label: string; key?: string; email?: string; name?: string; oversight?: boolean; demo?: boolean };
type Persona = { key: string; name: string; title: string; email: string };

const PUBLIC = (path: string) => path === "/login" || path === "/health" || path.startsWith("/sign") || path.startsWith("/tour") || path.startsWith("/api/");

const ICONS = {
  home: Home,
  deals: Kanban,
  calendar: Calendar,
  people: Users,
  messages: MessageSquare,
  oversight: Eye,
  more: MoreHorizontal,
} as const;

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
    { href: "/", label: "Home", icon: "home" as const },
    { href: "/pipeline", label: "Deals", icon: "deals" as const },
    { href: "/calendar", label: "Calendar", icon: "calendar" as const },
    { href: "/people", label: "People", icon: "people" as const },
    { href: "/messages", label: "Messages", icon: "messages" as const },
    ...(oversight ? [{ href: "/oversight", label: "Oversight", icon: "oversight" as const }] : []),
    { href: "/more", label: "More", icon: "more" as const },
  ];
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));

  return (
    <div className="min-h-screen bg-paper text-ink md:grid" style={{ gridTemplateColumns: collapsed ? "68px 1fr" : "220px 1fr" }}>
      <aside className="sticky top-0 hidden h-screen flex-col bg-teal-deep text-white md:flex" data-testid="side-nav">
        <div className="flex items-center justify-between px-3 pt-4">
          <Link href={oversight ? "/oversight" : "/"} className={`text-[15px] font-semibold tracking-[-0.02em] ${collapsed ? "sr-only" : ""}`}>DealSteward</Link>
          <button className="rounded-md p-1 text-white/55 transition-colors hover:bg-white/10 hover:text-white" type="button" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            <PanelLeft size={16} />
          </button>
        </div>
        {!collapsed ? <p className="truncate px-3 pb-3 pt-1 text-[12px] text-white/50">{office || "Your brokerage"}</p> : <div className="h-3" />}
        <div className="px-2">
          <button className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-teal text-[13px] font-semibold text-white transition-colors hover:bg-[#0c5c52]" type="button" data-testid="quick-add-open" onClick={() => setQuick(true)}>
            <Plus size={16} strokeWidth={2.4} />
            {collapsed ? <span className="sr-only">New</span> : "New"}
          </button>
        </div>
        <nav className="mt-3 flex-1 space-y-0.5 overflow-y-auto px-2" aria-label="Main">
          {tabs.map((item) => {
            const Icon = ICONS[item.icon];
            const on = active(item.href);
            return (
              <Link key={item.href} href={item.href} className={`flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors ${on ? "bg-white/15 font-semibold text-white" : "font-medium text-white/70 hover:bg-white/10 hover:text-white"}`} aria-current={on ? "page" : undefined}>
                <Icon size={16} strokeWidth={1.8} />
                {collapsed ? <span className="sr-only">{item.label}</span> : <span className="flex-1">{item.label}</span>}
                {!collapsed && item.href === "/messages" && unread > 0 ? <span className="rounded-full bg-teal px-1.5 text-[10px] font-semibold text-white">{unread}</span> : null}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-white/10 p-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-[11px] font-semibold">{initials(viewer?.name || "?")}</span>
            {!collapsed ? (
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-semibold">{viewer?.name || ""}</span>
                <span className="block truncate text-[11px] text-white/50">{viewer?.label || ""}</span>
              </span>
            ) : null}
          </div>
          <button className="mt-2 text-[12px] font-medium text-white/70 transition-colors hover:text-white" type="button" onClick={() => { clearToken(); router.push("/login"); }}>Sign out</button>
        </div>
      </aside>
      <div className="min-w-0">
        {viewer?.demo ? (
          <div className="border-b border-line bg-white px-3 py-2 md:px-5" data-testid="demo-banner">
            <p className="text-[11px] font-medium text-muted">Sample brokerage. Nothing here is texted or emailed.</p>
            <div className="mt-1.5 flex gap-1.5 overflow-x-auto">
              {personas.map((persona) => {
                const current = persona.email.toLowerCase() === (viewer.email || "").toLowerCase();
                const short = persona.title === "Transaction Coordinator" ? "TC" : persona.title === "Managing Broker" ? "Broker" : "Agent";
                return (
                  <button key={persona.key} type="button" disabled={current || switching !== ""} data-testid={`demo-${persona.key}`} className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors ${current ? "bg-ink text-white" : "bg-paper text-ink hover:bg-[#e8eaee]"}`} onClick={() => switchPersona(persona.key)}>
                    {switching === persona.key ? "Opening…" : `${persona.name.split(" ")[0]} · ${short}`}
                  </button>
                );
              })}
              {switchError ? <span className="text-xs text-coral">{switchError}</span> : null}
            </div>
          </div>
        ) : null}
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-line bg-white/90 px-4 py-2.5 backdrop-blur md:hidden" style={{ paddingTop: "max(0.625rem, env(safe-area-inset-top))" }}>
          <Link href={oversight ? "/oversight" : "/"} className="text-[15px] font-semibold tracking-[-0.02em]">DealSteward</Link>
          <p className="truncate text-[12px] text-muted">{viewer?.name ? `${viewer.name}` : office}</p>
        </header>
        <main className="px-4 py-5 pb-28 md:px-8 md:py-6 md:pb-10">{children}</main>
      </div>
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-white/95 backdrop-blur md:hidden" aria-label="Main" data-testid="tab-bar">
        {tabs.map((item) => {
          const Icon = ICONS[item.icon];
          const on = active(item.href);
          return (
            <Link key={item.href} href={item.href} className={`relative flex min-w-0 flex-1 flex-col items-center gap-0.5 px-0.5 pb-1.5 pt-2 text-[10px] font-medium ${on ? "text-teal" : "text-faint"}`} aria-current={on ? "page" : undefined}>
              <Icon size={20} strokeWidth={on ? 2.2 : 1.7} />
              <span className="truncate">{item.label}</span>
              {item.href === "/messages" && unread > 0 ? <span className="absolute right-[18%] top-1.5 h-1.5 w-1.5 rounded-full bg-coral" aria-label={`${unread} unread`} /> : null}
            </Link>
          );
        })}
      </nav>
      <button type="button" className="safe-bottom fixed right-4 z-30 flex h-[52px] w-[52px] items-center justify-center rounded-full bg-teal text-white shadow-[0_8px_24px_rgba(15,110,98,0.35)] transition-transform active:scale-95 md:hidden" style={{ bottom: "calc(4.6rem + env(safe-area-inset-bottom))" }} aria-label="Quick add" data-testid="quick-add-fab" onClick={() => setQuick(true)}>
        <Plus size={26} strokeWidth={2.2} />
      </button>
      <QuickAdd open={quick} canAssign={canAssign} onClose={() => setQuick(false)} />
    </div>
  );
}

export function DealNav({ id }: { id: string }) {
  const path = usePathname();
  const links = [
    { href: `/deals/${id}`, label: "Overview" },
    { href: `/deals/${id}/contract`, label: "Contract" },
    { href: `/deals/${id}/listing`, label: "Listing" },
    { href: `/deals/${id}/comms`, label: "Messages" },
    { href: `/deals/${id}/documents`, label: "Vault" },
    { href: `/deals/${id}/net`, label: "Net sheet" },
    { href: `/deals/${id}/tour`, label: "Tour" },
    { href: `/deals/${id}/feedback`, label: "Feedback" },
  ];
  return (
    <nav className="my-4 flex gap-1 overflow-x-auto border-b border-line" aria-label="Deal">
      {links.map((link) => (
        <Link key={link.href} href={link.href} className={`shrink-0 border-b-2 px-3 py-2 text-[13px] font-medium ${path === link.href ? "border-teal text-ink" : "border-transparent text-muted hover:text-ink"}`}>
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
