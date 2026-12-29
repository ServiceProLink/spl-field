"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { setCompanyTimeZone } from "@/lib/company-tz";
import { JOB_STATUS_LABEL, mobileAccess, webPageAccess, type JobStatus } from "@serviceprolink/shared";
import { API_URL, DEMO_MODE, PUBLIC_DEMO_SIGNUP_URL, api, browserPublicHost, enterDemoCompany, fetchSignupOpen, getToken, isPublicPath, type Job, type Membership, type Session } from "@/lib/api";
import { isCustomVisualizerHostname } from "@/lib/public-visualizer-host";
import { initials } from "@/lib/palette";
import { isDemoSignedOut, signOutToLogin } from "@/lib/demo-sign-out";
import { TeamAlertsBell } from "@/components/team-alerts";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/schedule", label: "Schedule" },
  { href: "/inbox", label: "Inbox" },
  { href: "/pipeline", label: "Pipeline" },
  { href: "/customers", label: "Customers" },
  { href: "/leads", label: "Leads" },
  { href: "/ai-rep", label: "AI rep", needs: "aiOffice" },
  { href: "/estimates", label: "Estimates" },
  { href: "/jobs", label: "Jobs" },
  { href: "/invoices", label: "Invoices" },
  { href: "/follow-ups", label: "Follow-ups", needs: "office" },
  { href: "/expenses", label: "Expenses", needs: "phase2" },
  { href: "/time", label: "Time clock", needs: "phase2" },
  { href: "/timesheets", label: "Timesheets", needs: "phase2Office" },
  { href: "/profit", label: "Profit", needs: "phase2Finance" },
  { href: "/reporting", label: "Reporting", needs: "phase2Office" },
  { href: "/ask", label: "Ask", needs: "ai" },
  { href: "/team", label: "Team" },
  { href: "/price-book", label: "Price book" },
  { href: "/settings", label: "Settings" },
  { href: "/platform", label: "SPL admin", needs: "platformAdmin" },
];

const CREATE = [
  { href: "/jobs/new", label: "Job" },
  { href: "/estimates/new", label: "Estimate" },
  { href: "/customers/new", label: "Customer" },
  { href: "/leads", label: "Lead" },
  { href: "/events/new", label: "Event" },
];

export function Shell({ children, host }: { children: React.ReactNode; host?: string | null }) {
  const path = usePathname();
  const router = useRouter();
  const publicHost = host || browserPublicHost();
  const publicPage = isPublicPath(path, publicHost) || isCustomVisualizerHostname(publicHost);
  const [session, setSession] = useState<Session | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const chromeRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMenuOpen(false), [path]);

  useEffect(() => {
    if (publicPage) return;
    const root = document.documentElement;
    root.classList.add("spl-app-frame");
    return () => root.classList.remove("spl-app-frame");
  }, [path, publicPage]);

  useEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) return;
    const apply = () => {
      document.documentElement.style.setProperty("--spl-sticky-top", `${Math.ceil(chrome.getBoundingClientRect().height)}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(chrome);
    return () => observer.disconnect();
  }, [path, menuOpen, session]);

  // Back/forward can restore a page from the browser's back-forward cache with the old signed-in screen.
  // If the token is gone by then, go to the sign-in page instead of showing the restored dashboard.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted && !isPublicPath(window.location.pathname, window.location.hostname) && !isCustomVisualizerHostname(window.location.hostname) && !getToken()) {
        window.location.replace(isDemoSignedOut() ? "/login?signedout=1" : "/login");
      }
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  useEffect(() => {
    if (publicPage) return;
    if (!getToken()) {
      router.replace(isDemoSignedOut() ? "/login?signedout=1" : "/login");
      return;
    }
    api<Session>("/auth/me")
      .then((me) => {
        setSession({ ...me, token: getToken() || "" });
        if (me.company?.timezone) setCompanyTimeZone(me.company.timezone);
        if (me.user.mustChangePassword && path !== "/account/password") router.replace("/account/password");
      })
      .catch(() => router.replace(isDemoSignedOut() ? "/login?signedout=1" : "/login"));
  }, [path, publicPage, router]);

  // Search suggestions reuse the company job list. Refresh it on a timer, not on every page change.
  useEffect(() => {
    if (publicPage || !getToken()) return;
    let live = true;
    const loadJobs = () => {
      api<{ jobs: Job[] }>("/jobs")
        .then((data) => { if (live) setJobs(data.jobs); })
        .catch(() => { if (live) setJobs([]); });
    };
    loadJobs();
    const timer = window.setInterval(loadJobs, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [publicPage]);

  // The top bar is search + Ask in one: a question (or Enter / the Ask button) goes to Ask and gets answered.
  const looksLikeQuestion = /\?\s*$/.test(query.trim()) || /^(how|what|where|when|who|why|which|can|could|do|does|is|are|should|show|list|tell|help|feedback|suggestion|report|i )\b/i.test(query.trim()) || query.trim().split(/\s+/).length >= 4;
  function askFromBar() {
    const q = query.trim();
    setSearchOpen(false);
    if (!q) {
      router.push(path && path !== "/ask" ? `/ask?from=${encodeURIComponent(path)}` : "/ask");
      return;
    }
    setQuery("");
    if (path === "/ask") {
      window.dispatchEvent(new CustomEvent("spl:ask", { detail: q }));
      return;
    }
    router.push(`/ask?q=${encodeURIComponent(q)}${path ? `&from=${encodeURIComponent(path)}` : ""}`);
  }

  const recent = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return jobs
      .filter((job) => {
        if (!needle) return true;
        return `${job.number} ${job.customer.firstName} ${job.customer.lastName} ${job.address1 ?? ""}`.toLowerCase().includes(needle);
      })
      .slice(0, 6);
  }, [jobs, query]);

  if (publicPage) return <>{children}</>;

  const features = session?.features;
  const accessInput = { role: session?.user.role, features: session?.features, permissions: session?.permissions };
  const nav = NAV.filter((item) => {
    const needs = (item as { needs?: string }).needs;
    if (!needs) return true;
    if (!features) return false;
    if (needs === "ai") return Boolean(features.ask ?? features.ai);
    if (needs === "aiOffice") return features.ai && features.office;
    if (needs === "finance") return features.finance;
    if (needs === "phase2Finance") return Boolean(features.phase2 ?? features.ai) && features.finance;
    if (needs === "phase2") return Boolean(features.phase2 ?? features.ai);
    if (needs === "phase2Office") return Boolean(features.phase2 ?? features.ai) && features.office;
    if (needs === "office") return features.office;
    if (needs === "platformAdmin") return Boolean(features.platformAdmin);
    return true;
  }).filter((item) => webPageAccess(item.href, accessInput).allowed);
  // "New lead" opens /leads, which every role can view, but POST /leads is office-only, so hide it for field crew.
  const officeUser = !session || mobileAccess(accessInput).view === "office";
  const create = CREATE.filter((item) => webPageAccess(item.href, accessInput).allowed && (item.label !== "Lead" || officeUser));
  // Direct URL to a page this role can't use: friendly no-access view instead of a broken page full of 403s (QA R20).
  const pageAccess = session ? webPageAccess(path, accessInput) : { allowed: true, need: null, reason: null };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-paper text-ink md:grid" style={{ gridTemplateColumns: collapsed ? "64px 1fr" : "168px 1fr" }}>
      <aside className="hidden h-dvh flex-col border-r border-navy bg-navy text-white md:flex">
        <div className="flex items-center justify-between px-3 pt-3">
          <span className={`font-display text-base font-extrabold tracking-tight text-white ${collapsed ? "sr-only" : ""}`}>ServicePro<span className="text-[#ff7a1a]">Link</span></span>
          <button className="rounded px-1 text-white/70 hover:bg-white/10 hover:text-white" type="button" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand menu" : "Collapse menu"}>
            {collapsed ? ">" : "<"}
          </button>
        </div>
        {!collapsed ? <CompanySwitcher session={session} /> : <div className="h-3" />}
        {create.length ? <div className="px-2">
          <button className="flex h-10 w-full items-center justify-center rounded-lg bg-accent text-[13px] font-bold text-white hover:bg-accent-deep" type="button" onClick={() => setCreateOpen((value) => !value)} aria-expanded={createOpen}>
            {collapsed ? "+" : "+ Create"}
          </button>
          {createOpen && !collapsed ? (
            <div className="mt-1 rounded-lg border border-line bg-white py-1 text-ink shadow-sm">
              {create.map((item) => (
                <Link key={item.label} href={item.href} className="block px-3 py-2 text-[13px] font-medium hover:bg-tint" onClick={() => setCreateOpen(false)}>
                  New {item.label.toLowerCase()}
                </Link>
              ))}
            </div>
          ) : null}
        </div> : null}
        <nav className="mt-3 flex-1 space-y-0.5 overflow-y-auto px-2">
          {nav.map((item) => {
            const active = item.href === "/" ? path === "/" : path.startsWith(item.href);
            return (
              <Link key={item.href} href={item.href} className={`block rounded-lg px-3 py-1.5 text-[13px] ${active ? "bg-accent font-bold" : "font-medium text-white/85 hover:bg-white/10 hover:text-white"}`} aria-current={active ? "page" : undefined}>
                {collapsed ? item.label.slice(0, 1) : item.label}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-white/15 p-3">
          <p className="text-[12px] font-semibold">{collapsed ? initials(session?.user.name || "?") : session?.user.name || ""}</p>
          {!collapsed ? <p className="text-[11px] text-white/60">{roleLabel(session?.user.role)}</p> : null}
          {!collapsed ? <Link href="/account" className="mt-1 block text-[12px] text-white/70 hover:text-white">My account</Link> : null}
          <button
            className="mt-2 text-[12px] font-semibold text-[#ffa463] hover:text-white"
            type="button"
            onClick={() => signOutToLogin()}
          >
            Sign out
          </button>
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {DEMO_MODE ? (
          <div className="shrink-0 bg-navy-soft px-4 py-1 text-center text-[11px] font-semibold text-white">Demo – sample data. Every record is made up; nothing here texts, emails, or touches GoHighLevel.</div>
        ) : null}
        {session?.publicDemo ? (
          <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-navy-soft px-4 py-1.5 text-[12px] text-white" data-testid="public-demo-bar">
            <span className="font-semibold">Public Demo – resets nightly · SMS &amp; email disabled</span>
            <a className="rounded bg-accent px-2.5 py-0.5 font-semibold text-white hover:opacity-90" href={session.publicDemo.signupUrl || PUBLIC_DEMO_SIGNUP_URL} target="_blank" rel="noopener noreferrer" data-testid="public-demo-get">
              Get this for your company
            </a>
            <button type="button" className="rounded border border-white/40 px-2.5 py-0.5 font-semibold hover:bg-white/10" onClick={() => { localStorage.removeItem("spl.token"); window.location.replace("/login"); }} data-testid="public-demo-exit">
              Exit demo
            </button>
          </div>
        ) : null}
        <div ref={chromeRef} className="spl-sticky-chrome shrink-0">
        <header className="flex items-center gap-3 border-b border-line bg-white px-4 py-2">
          <form
            className="relative flex min-w-0 flex-1 items-center gap-2"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              if ((features?.ask ?? features?.ai) && (looksLikeQuestion || recent.length === 0)) askFromBar();
              else if (recent[0]) {
                setSearchOpen(false);
                router.push(`/jobs/${recent[0].id}`);
              }
            }}
          >
            <input
              className="h-9 w-full min-w-0 rounded-full bg-search px-4 text-xs outline-none"
              placeholder={(features?.ask ?? features?.ai) ? "Search records or ask a question" : "Search records"}
              aria-label={(features?.ask ?? features?.ai) ? "Search records or ask a question" : "Search records"}
              value={query}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => window.setTimeout(() => setSearchOpen(false), 150)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setSearchOpen(false);
              }}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchOpen(true);
              }}
            />
            {searchOpen && !((features?.ask ?? features?.ai) && looksLikeQuestion) ? (
              <div className="absolute left-0 right-0 top-10 z-30 rounded-lg border border-line bg-white p-2 shadow-sm" data-testid="search-dropdown">
                <p className="px-2 py-1 text-[10px] font-semibold uppercase text-muted">{query.trim() ? "Matching records" : "Recently viewed"}</p>
                {recent.map((job) => (
                  <Link key={job.id} href={`/jobs/${job.id}`} className="flex items-center justify-between rounded-md px-2 py-1.5 text-xs hover:bg-search" onMouseDown={(event) => event.preventDefault()} onClick={() => setSearchOpen(false)}>
                    <span>
                      JOB {job.number} {job.customer.firstName} {job.customer.lastName}
                    </span>
                    <span className="rounded-full bg-tint px-2 py-0.5 text-[10px] text-scheduled">{JOB_STATUS_LABEL[job.status as JobStatus]}</span>
                  </Link>
                ))}
                {recent.length === 0 ? <p className="px-2 py-2 text-xs text-muted">No matching records.{(features?.ask ?? features?.ai) && query.trim() ? " Press Enter or Ask to ask it as a question." : ""}</p> : null}
                {(features?.ask ?? features?.ai) && query.trim() ? (
                  <button type="submit" className="mt-1 w-full rounded-md px-2 py-1.5 text-left text-xs text-accent hover:bg-search" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.preventDefault(); askFromBar(); }}>Ask: “{query.trim()}”</button>
                ) : null}
              </div>
            ) : null}
            {(features?.ask ?? features?.ai) ? (
              <button type="button" onClick={askFromBar} className="shrink-0 rounded-full bg-accent px-3 py-1.5 text-[11px] font-semibold text-white" aria-label="Ask a question">Ask</button>
            ) : null}
          </form>
          {session ? <TeamAlertsBell /> : null}
          {process.env.NEXT_PUBLIC_DEMO_HINT !== "0" ? (
            <span className="hidden rounded-full border border-accent px-3 py-1 text-[11px] font-semibold text-accent sm:inline">{session?.ghlMode === "live" ? "Live" : "Mock"} GoHighLevel</span>
          ) : null}
        </header>
        <nav className="border-b border-line bg-white md:hidden" aria-label="Main menu">
          <div className="flex items-center gap-2 overflow-x-auto px-3 py-2">
            <button type="button" className="shrink-0 rounded-lg bg-navy px-3 py-1.5 text-[13px] font-bold text-white" aria-expanded={menuOpen} onClick={() => setMenuOpen((value) => !value)} data-testid="mobile-menu-button">
              {menuOpen ? "Close" : "☰ Menu"}
            </button>
            {nav.slice(0, 5).map((item) => {
              const active = item.href === "/" ? path === "/" : path.startsWith(item.href);
              return (
                <Link key={item.href} href={item.href} className={`shrink-0 rounded-lg px-3 py-1.5 text-[13px] font-semibold ${active ? "bg-accent" : "bg-search text-ink"}`} aria-current={active ? "page" : undefined}>
                  {item.label}
                </Link>
              );
            })}
          </div>
          {menuOpen ? (
            <div className="border-t border-line px-3 pb-3 pt-2" data-testid="mobile-menu">
              {create.length ? <p className="px-1 pb-1 text-[11px] font-bold uppercase tracking-wide text-muted">Create</p> : null}
              {create.length ? <div className="grid grid-cols-3 gap-2">
                {create.map((item) => (
                  <Link key={item.label} href={item.href} className="rounded-lg bg-accent px-2 py-2 text-center text-[13px] font-bold" onClick={() => setMenuOpen(false)}>+ {item.label}</Link>
                ))}
              </div> : null}
              <p className="px-1 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wide text-muted">Go to</p>
              <div className="grid grid-cols-2 gap-2">
                {nav.map((item) => {
                  const active = item.href === "/" ? path === "/" : path.startsWith(item.href);
                  return (
                    <Link key={item.href} href={item.href} className={`rounded-lg border px-3 py-2 text-[14px] font-semibold ${active ? "border-accent bg-tint" : "border-line bg-white"}`} onClick={() => setMenuOpen(false)}>
                      {item.label}
                    </Link>
                  );
                })}
              </div>
              <div className="mt-3 flex items-center justify-between rounded-lg bg-paper px-3 py-2 text-[13px]">
                <span><b>{session?.user.name || ""}</b> <span className="text-muted">{roleLabel(session?.user.role)}</span></span>
                <span className="flex gap-3">
                  <Link href="/account" className="font-semibold text-accent" onClick={() => setMenuOpen(false)}>My account</Link>
                  <button type="button" className="font-semibold text-attention" onClick={() => signOutToLogin()}>Sign out</button>
                </span>
              </div>
            </div>
          ) : null}
        </nav>
        </div>
        {session?.trial?.active && session.access?.mode !== "read_only" ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-tint px-4 py-2 text-[12px]" data-testid="trial-banner">
            <span>
              {session.trial.started ? (
                <><b>Free trial: {session.trial.daysLeft} day{session.trial.daysLeft === 1 ? "" : "s"} left.</b>{" "}</>
              ) : (
                <><b>Free month not started yet.</b>{" "}</>
              )}
              {!session.trial.started
                ? "Your free month starts when texting is turned on for your account."
                : session.trial.cancelScheduled
                  ? "Cancelled: you keep full access until the trial ends and won't be charged."
                  : session.trial.cardOnFile
                    ? "Billing starts the day after the trial ends unless you cancel."
                    : session.trial.cardRequired
                      ? "Add a card before the trial ends so there's no gap."
                      : "We'll set up billing with you before the trial ends."}
            </span>
            {session.user.role === "owner" ? <Link href="/settings/billing" className="rounded-full bg-accent px-3 py-1 text-[11px] font-semibold text-white">Trial and billing</Link> : null}
          </div>
        ) : null}
        {session?.access && session.access.mode === "read_only" ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-attention bg-[#fdecee] px-4 py-2 text-[12px] text-attention" data-testid="read-only-banner">
            <span><b>Read-only.</b> {session.access.reason}</span>
            {session.user.role === "owner" ? <Link href="/settings/billing" className="rounded-full bg-attention px-3 py-1 text-[11px] font-semibold text-white">{session.access.code === "CARD_REQUIRED" ? "Add a card" : "Fix billing"}</Link> : null}
          </div>
        ) : null}
        {session?.onboarding && !session.onboarding.done && session.onboarding.selfServe && path !== "/onboarding" ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-tint px-4 py-2 text-[12px]">
            <span>Finish setting up {session.company.name}: {session.onboarding.steps.filter((step) => !step.optional && (step.done || step.skipped)).length} of {session.onboarding.steps.filter((step) => !step.optional).length} steps done.</span>
            <Link href="/onboarding" className="rounded-full bg-accent px-3 py-1 text-[11px] font-semibold text-white">Continue setup</Link>
          </div>
        ) : null}
        {session?.payments?.show && path !== "/onboarding" && path !== "/settings/payments" && (path === "/" || path.startsWith("/settings")) ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#e0b000] bg-[#fffbea] px-4 py-2 text-[12px] text-[#5c4300]" data-testid="payments-reminder">
            <span>
              <b>Set up payments.</b>{" "}
              {session.payments.pendingVerification ? "Stripe is still verifying your account. Card and bank payments turn on by themselves once it's ready." : "Let customers pay deposits and invoices online. Estimates work without it, just with no online pay button."}
            </span>
            <Link href="/settings/payments" className="rounded-full bg-accent px-3 py-1 text-[11px] font-semibold text-white">{session.payments.pendingVerification ? "Check status" : "Set up payments"}</Link>
          </div>
        ) : null}
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4 md:px-5">{!session ? null : pageAccess.allowed ? children : <NoPageAccess reason={pageAccess.reason} />}</main>
      </div>
    </div>
  );
}

/** Shown instead of a page the signed-in role isn't allowed to use (the API would refuse its data with 403). */
function NoPageAccess({ reason }: { reason: string | null }) {
  return (
    <div className="mx-auto mt-10 max-w-lg rounded-xl border border-line bg-white p-6 text-center" data-testid="no-page-access" role="status">
      <h1 className="display text-2xl">You don&apos;t have access to this page</h1>
      <p className="mt-2 text-sm text-muted">{reason ?? "Your role doesn't include this page."}</p>
      <Link href="/" className="mt-4 inline-block rounded-lg bg-accent px-4 py-2 text-[13px] font-bold text-white">Go to Home</Link>
    </div>
  );
}

/** Company name with a switcher. Demo: jump between the sample companies. Live: your other memberships (asks that company's password). */
function CompanySwitcher({ session }: { session: Session | null }) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<Membership[]>([]);
  const [pending, setPending] = useState<Membership | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [signupOpen, setSignupOpen] = useState(false);
  useEffect(() => {
    if (open) void fetchSignupOpen().then(setSignupOpen);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    if (DEMO_MODE) {
      fetch(`${API_URL}/auth/demo/companies`)
        .then((response) => response.json())
        .then((data: { companies: Membership[] }) => setOptions(data.companies))
        .catch(() => setOptions([]));
    } else {
      setOptions(session?.memberships ?? []);
    }
  }, [open, session]);
  async function go(target: Membership) {
    setError("");
    try {
      if (DEMO_MODE) {
        await enterDemoCompany(target.companyId);
      } else {
        const data = await api<{ token: string }>("/auth/switch", { method: "POST", body: JSON.stringify({ companyId: target.companyId, password }) });
        localStorage.setItem("spl.token", data.token);
      }
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Switch failed.");
    }
  }
  const multiple = DEMO_MODE || (session?.memberships?.length ?? 0) > 1;
  return (
    <div className="relative px-3 pb-3 pt-1">
      <button type="button" className="flex w-full items-center justify-between rounded-md border border-white/20 px-2 py-1.5 text-left text-[12px] text-white hover:bg-white/10" onClick={() => multiple && setOpen((value) => !value)} aria-label="Switch company" data-testid="company-switcher">
        <span className="truncate font-semibold">{session?.company.name || "…"}</span>
        {multiple ? <span className="text-white/60">▾</span> : null}
      </button>
      {open ? (
        <div className="absolute left-3 right-3 z-40 mt-1 rounded-lg border border-line bg-white p-1 text-ink shadow-md">
          <p className="px-2 py-1 text-[10px] font-semibold uppercase text-muted">{DEMO_MODE ? "Sample companies" : "Your companies"}</p>
          {options.map((item) => {
            const current = item.companyId === session?.company.id;
            return (
              <button key={item.companyId} type="button" disabled={current} className={`block w-full rounded px-2 py-1.5 text-left text-[12px] ${current ? "bg-tint font-semibold" : "hover:bg-search"}`} onClick={() => (DEMO_MODE ? void go(item) : setPending(item))}>
                {item.companyName}
                {item.role ? <span className="ml-1 text-[10px] text-muted">{item.role.replace("_", " ")}</span> : null}
                {current ? <span className="ml-1 text-[10px] text-muted">(current)</span> : null}
              </button>
            );
          })}
          {pending ? (
            <div className="border-t border-line p-2">
              <p className="text-[11px]">Password for {pending.companyName}</p>
              <input className="mt-1 h-8 w-full rounded border border-line px-2 text-[12px]" type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
              <button type="button" className="mt-1 rounded-full bg-accent px-3 py-1 text-[11px] font-semibold text-white" onClick={() => void go(pending)}>Switch</button>
            </div>
          ) : null}
          {error ? <p className="px-2 py-1 text-[11px] text-attention">{error}</p> : null}
          {signupOpen ? <Link href="/signup" className="block border-t border-line px-2 py-1.5 text-[11px] text-accent">+ Start another company</Link> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Plain-English role names (the database keeps the short codes). */
export function roleLabel(role: string | null | undefined): string {
  if (role === "owner") return "Owner";
  if (role === "dispatcher") return "Office";
  if (role === "crew_lead") return "Crew lead";
  if (role === "crew_member") return "Crew member";
  return role || "";
}
