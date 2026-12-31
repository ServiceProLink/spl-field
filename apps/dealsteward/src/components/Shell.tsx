"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Building2, Calendar, Eye, Home, Kanban, MessageSquare, MessagesSquare, MoreHorizontal, PanelLeft, Plus, Search, Users } from "lucide-react";
import { api, ApiError, clearToken, getToken, setToken } from "@/lib/api";
import { initials, rememberBrokerageToday } from "@/lib/format";
import { LogoMark, PersonaFace } from "@/components/brand";
import { QuickAdd } from "@/components/QuickAdd";
import { QuickSearch } from "@/components/QuickSearch";
import { AskPanel, FeedbackSheet } from "@/components/AskAndFeedback";
import { releasePushOnSignOut } from "@/lib/pwa";

type Viewer = { label: string; key?: string; email?: string; name?: string; oversight?: boolean; demo?: boolean };
type Persona = { key: string; name: string; title: string; email: string };

const PUBLIC_EXACT = new Set(["/login", "/health", "/terms", "/privacy", "/sms-terms", "/data-deletion"]);
const PUBLIC = (path: string) => PUBLIC_EXACT.has(path) || path.startsWith("/sign") || path.startsWith("/tour") || path.startsWith("/client") || path.startsWith("/showing-feedback") || path.startsWith("/onboarding/") || path.startsWith("/seller-readiness/") || path.startsWith("/military-move/") || path.startsWith("/cash-offer") || path.startsWith("/homeowner-portal") || path.startsWith("/inherited-home") || path.startsWith("/prep-planner") || path.startsWith("/farm-qr") || path.startsWith("/api/");

const ICONS = {
  home: Home,
  deals: Kanban,
  listings: Building2,
  calendar: Calendar,
  people: Users,
  messages: MessageSquare,
  team: MessagesSquare,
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
  const [demoOpen, setDemoOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [quick, setQuick] = useState(false);
  const [search, setSearch] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [unread, setUnread] = useState(0);
  const [teamUnread, setTeamUnread] = useState(0);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearch(true);
      }
    }
    function onToast(event: Event) {
      const message = (event as CustomEvent<string>).detail;
      setToast(message);
      window.setTimeout(() => setToast(""), 2400);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("ds-toast", onToast);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("ds-toast", onToast);
    };
  }, []);

  useEffect(() => {
    if (PUBLIC(path)) return;
    const root = document.documentElement;
    root.classList.add("ds-app-frame");
    return () => root.classList.remove("ds-app-frame");
  }, [path]);

  useEffect(() => {
    if (PUBLIC(path)) return;
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    Promise.all([
      api<{ viewer: Viewer; demoPersonas?: Persona[]; today?: string }>("/dealsteward/bootstrap"),
      api<{ settings: { displayName: string } }>("/dealsteward/settings"),
    ])
      .then(([boot, settings]) => {
        setViewer(boot.viewer);
        setPersonas(boot.demoPersonas ?? []);
        rememberBrokerageToday(boot.today);
        setOffice(settings.settings.displayName);
      })
      .catch(async (err: unknown) => {
        // A rejected session (expired or revoked) signs this phone out, so release its lead alerts
        // first. A network error leaves the subscription alone so alerts keep arriving.
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) await releasePushOnSignOut();
        clearToken();
        router.replace("/login");
      });
    api<{ unread: number }>("/dealsteward/inbox").then((data) => setUnread(data.unread)).catch(() => setUnread(0));
    api<{ unread: number }>("/dealsteward/team-chat/unread").then((data) => setTeamUnread(data.unread)).catch(() => setTeamUnread(0));
  }, [path, router]);

  useEffect(() => {
    if (PUBLIC(path)) return;
    const refresh = () => {
      if (!getToken()) return;
      api<{ unread: number }>("/dealsteward/team-chat/unread").then((data) => setTeamUnread(data.unread)).catch(() => undefined);
    };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("ds-team-chat-read", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("ds-team-chat-read", refresh);
    };
  }, [path]);

  if (PUBLIC(path)) return <>{children}</>;

  async function switchPersona(persona: string) {
    setSwitching(persona);
    setSwitchError("");
    try {
      await releasePushOnSignOut();
      const result = await api<{ token: string }>("/dealsteward/demo/session", { method: "POST", body: JSON.stringify({ persona }) });
      setToken(result.token);
      const boot = await api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap");
      const dest = "/";
      if (window.location.pathname === dest) window.location.reload();
      else window.location.assign(dest);
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : "Could not switch roles.");
      setSwitching("");
    }
  }

  const oversight = viewer?.oversight === true;
  const canAssign = viewer?.key === "managing_broker";
  const tabs = [
    { href: "/", label: "Home", icon: "home" as const },
    { href: "/pipeline", label: "Deals", icon: "deals" as const },
    { href: "/listings", label: "Listings", icon: "listings" as const },
    { href: "/calendar", label: "Calendar", icon: "calendar" as const },
    { href: "/people", label: "People", icon: "people" as const, desktopOnly: true },
    { href: "/messages", label: "Messages", icon: "messages" as const, desktopOnly: true },
    { href: "/team-chat", label: "Team chat", icon: "team" as const, desktopOnly: true },
    ...(oversight ? [{ href: "/oversight", label: "Oversight", icon: "oversight" as const, desktopOnly: true }] : []),
    { href: "/more", label: "More", icon: "more" as const },
  ];
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-paper text-ink md:grid" style={{ gridTemplateColumns: collapsed ? "68px 1fr" : "220px 1fr" }}>
      <aside className="hidden h-dvh flex-col bg-teal-deep text-white md:flex" data-testid="side-nav">
        <div className="flex items-center justify-between px-3 pt-4">
          <Link href="/" className={`flex items-center gap-2 text-[15px] font-semibold tracking-[-0.02em] ${collapsed ? "sr-only" : ""}`}>
            <LogoMark size={22} />
            DealSteward
          </Link>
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
          <button className="mt-1 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-[12px] text-white/70 hover:bg-white/10" type="button" onClick={() => setSearch(true)}>
            <Search size={14} />
            {collapsed ? <span className="sr-only">Search</span> : "Search"}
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
                {!collapsed && item.href === "/team-chat" && teamUnread > 0 ? <span className="rounded-full bg-teal px-1.5 text-[10px] font-semibold text-white">{teamUnread}</span> : null}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-white/10 p-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center overflow-hidden rounded-full bg-white/10 text-[11px] font-semibold">
              <PersonaFace name={viewer?.name || "?"} size={28} />
              <span className="sr-only">{initials(viewer?.name || "?")}</span>
            </span>
            {!collapsed ? (
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-semibold">{viewer?.name || ""}</span>
                <span className="block truncate text-[11px] text-white/50">{viewer?.label || ""}</span>
              </span>
            ) : null}
          </div>
          <button className="mt-2 text-[12px] font-medium text-white/70 transition-colors hover:text-white" type="button" onClick={() => { void releasePushOnSignOut().finally(() => { clearToken(); router.push("/login"); }); }}>Sign out</button>
          <button className="mt-1 block text-[12px] font-medium text-white/80" type="button" data-testid="ask-open" onClick={() => setAskOpen(true)}>Ask</button>
          <button className="mt-1 block text-[12px] font-medium text-white/80" type="button" data-testid="feedback-open" onClick={() => setFeedbackOpen(true)}>Feedback</button>
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {viewer?.demo ? (
          <div className="shrink-0 border-b border-line bg-white px-3 py-2 md:px-5" data-testid="demo-banner">
            <div className="relative inline-block">
              <button type="button" className="rounded-full border border-line bg-paper px-3 py-1 text-[12px] font-medium text-ink" data-testid="demo-menu" aria-expanded={demoOpen} onClick={() => setDemoOpen((open) => !open)}>
                {(() => {
                  const current = personas.find((persona) => persona.email.toLowerCase() === (viewer.email || "").toLowerCase());
                  const short = current?.title === "Transaction Coordinator" ? "TC" : current?.title === "Managing Broker" ? "Broker" : "Agent";
                  const name = current?.name.split(" ")[0] || "sample";
                  return `Demo: viewing as ${name} (${short}) ▾`;
                })()}
              </button>
              {demoOpen ? (
                <div className="absolute left-0 z-30 mt-1 w-64 rounded-xl border border-line bg-panel p-1 shadow-[var(--shadow-pop)]" role="menu">
                  <p className="px-2 py-1.5 text-[11px] text-muted">Sample brokerage. Nothing here is texted or emailed. This menu only switches the sample sign-in.</p>
                  {personas.map((persona) => {
                    const current = persona.email.toLowerCase() === (viewer.email || "").toLowerCase();
                    const short = persona.title === "Transaction Coordinator" ? "TC" : persona.title === "Managing Broker" ? "Broker" : "Agent";
                    return (
                      <button key={persona.key} type="button" role="menuitem" disabled={current || switching !== ""} data-testid={`demo-${persona.key}`} className={`block w-full rounded-lg px-2 py-1.5 text-left text-[13px] ${current ? "bg-ink font-medium text-white" : "hover:bg-paper"}`} onClick={() => { setDemoOpen(false); switchPersona(persona.key); }}>
                        {switching === persona.key ? "Opening…" : `${persona.name} · ${short}`}
                      </button>
                    );
                  })}
                  {switchError ? <span className="px-2 text-xs text-coral">{switchError}</span> : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        <header className="sticky top-0 z-20 hidden shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-5 py-2.5 md:flex" data-testid="desktop-header">
          <p className="truncate text-[13px] font-medium text-muted">{office || "Your brokerage"}</p>
          <div className="flex items-center gap-1">
            <button type="button" className="rounded-lg px-2 py-1 text-[12px] font-semibold text-teal" data-testid="ask-open-desktop" onClick={() => setAskOpen(true)}>Ask</button>
            <button type="button" className="rounded-lg px-2 py-1 text-[12px] font-semibold text-muted" data-testid="feedback-open-desktop" onClick={() => setFeedbackOpen(true)}>Feedback</button>
            <button type="button" className="rounded-lg p-1.5 text-muted" aria-label="Search" onClick={() => setSearch(true)}><Search size={18} /></button>
          </div>
        </header>
        <header className="sticky top-0 z-20 flex shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2.5 md:hidden" style={{ paddingTop: "max(0.625rem, env(safe-area-inset-top))" }}>
          <Link href={oversight ? "/oversight" : "/"} className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.02em]">
            <LogoMark size={22} />
            DealSteward
          </Link>
          <div className="flex items-center gap-1">
            <button type="button" className="rounded-lg px-2 py-1 text-[12px] font-semibold text-teal" data-testid="ask-open-mobile" onClick={() => setAskOpen(true)}>Ask</button>
            <button type="button" className="rounded-lg px-2 py-1 text-[12px] font-semibold text-muted" data-testid="feedback-open-mobile" onClick={() => setFeedbackOpen(true)}>Feedback</button>
            <button type="button" className="rounded-lg p-1.5 text-muted" aria-label="Search" onClick={() => setSearch(true)}><Search size={18} /></button>
          </div>
        </header>
        <main className="page-in flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-28 pt-0 md:px-8 md:pb-10" key={path}>{children}</main>
      </div>
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-panel/95 backdrop-blur md:hidden" aria-label="Main" data-testid="tab-bar">
        {tabs.filter((item) => !("desktopOnly" in item && item.desktopOnly)).map((item) => {
          const Icon = ICONS[item.icon];
          const on = active(item.href);
          return (
            <Link key={item.href} href={item.href} className={`relative flex min-w-0 flex-1 flex-col items-center gap-0.5 px-0.5 pb-1.5 pt-2 text-[10px] font-medium ${on ? "text-teal" : "text-faint"}`} aria-current={on ? "page" : undefined}>
              <Icon size={20} strokeWidth={on ? 2.2 : 1.7} />
              <span className="truncate">{item.label}</span>
              {item.href === "/messages" && unread > 0 ? <span className="absolute right-[18%] top-1.5 h-1.5 w-1.5 rounded-full bg-coral" aria-label={`${unread} unread`} /> : null}
              {item.href === "/more" && (unread > 0 || teamUnread > 0) ? <span className="absolute right-[18%] top-1.5 h-1.5 w-1.5 rounded-full bg-coral" aria-label={`${unread + teamUnread} unread`} /> : null}
            </Link>
          );
        })}
      </nav>
      {path.startsWith("/team-chat") ? null : (
        <button type="button" className="safe-bottom fixed right-4 z-30 flex h-[52px] w-[52px] items-center justify-center rounded-full bg-teal text-white shadow-[0_8px_24px_rgba(15,110,98,0.35)] transition-transform active:scale-95 md:hidden" style={{ bottom: "calc(4.6rem + env(safe-area-inset-bottom))" }} aria-label="Quick add" data-testid="quick-add-fab" onClick={() => setQuick(true)}>
          <Plus size={26} strokeWidth={2.2} />
        </button>
      )}
      <QuickAdd open={quick} canAssign={canAssign} onClose={() => setQuick(false)} />
      <QuickSearch open={search} onClose={() => setSearch(false)} />
      <AskPanel open={askOpen} onClose={() => setAskOpen(false)} />
      <FeedbackSheet open={feedbackOpen} page={path} onClose={() => setFeedbackOpen(false)} />
      {toast ? <div className="toast-in fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-white shadow-lg md:bottom-6" role="status">{toast}</div> : null}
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
    { href: `/deals/${id}/inspection`, label: "Inspection" },
    { href: `/deals/${id}/voice`, label: "Voice" },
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
