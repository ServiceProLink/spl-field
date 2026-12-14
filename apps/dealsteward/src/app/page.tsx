"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { displayAddress, duePhrase, formatWhen, titleCase } from "@/lib/format";
import { HouseThumb } from "@/components/PropertyMedia";
import { CommandCenter } from "@/components/CommandCenter";
import { AgentDashboard, TeamDashboard } from "@/components/Dashboard";
import { Avatar, EmptyState, PageHeader, Panel, SectionLabel, SkeletonRows, StageChip } from "@/components/ui";

type Home = {
  overdue: { id: string; type: string; dueDate: string; dealId: string; propertyAddress: string }[];
  dueSoon: { id: string; type: string; dueDate: string; dealId: string; propertyAddress: string }[];
  leads: { id: string; propertyAddress: string; side: string; clientName: string | null }[];
  unread: { id: string; partyId: string; name: string; body: string; dealId: string; propertyAddress: string }[];
  upcoming: { id: string; title: string; startAt: string; eventType: string; location: string | null }[];
};

export default function HomePage() {
  const [home, setHome] = useState<Home | null>(null);
  const [name, setName] = useState("");
  const [oversight, setOversight] = useState(false);
  const [error, setError] = useState("");
  const [board, setBoard] = useState<{ deals: { id: string; agentId?: string; stage: string; purchasePrice: number | null; closingDate: string | null; propertyAddress: string; status: string }[]; team: { id: string; name: string }[] } | null>(null);

  useEffect(() => {
    api<{ viewer: { name?: string; oversight?: boolean } }>("/dealsteward/bootstrap").then((boot) => {
      setName(boot.viewer.name?.split(" ")[0] || "");
      setOversight(boot.viewer.oversight === true);
      if (boot.viewer.oversight) {
        Promise.all([
          api<{ deals: { id: string; agentId?: string; stage: string; purchasePrice: number | null; closingDate: string | null; propertyAddress: string; status: string }[] }>("/dealsteward/deals"),
          api<{ team: { id: string; name: string }[] }>("/dealsteward/team"),
        ]).then(([deals, team]) => setBoard({ deals: deals.deals, team: team.team })).catch(() => setBoard(null));
      }
    }).catch(() => setName(""));
    api<Home>("/dealsteward/home").then(setHome).catch((err: Error) => setError(err.message));
  }, []);

  const dates = home ? [...home.overdue, ...home.dueSoon] : [];

  return (
    <div data-testid="home-screen">
      {oversight ? <TeamDashboard /> : <AgentDashboard />}
      <div className="mx-auto mt-10 max-w-3xl">
      <PageHeader title={name ? `Hello, ${name}` : "Today"} detail="What needs you today." />
      {error ? <p className="mb-4 text-sm text-coral" role="alert">{error}</p> : null}
      <BriefingCard />
      {!home ? <Panel className="p-4"><SkeletonRows /></Panel> : (
        <div className="space-y-8">
          {oversight && board ? <CommandCenter deals={board.deals} team={board.team} atRisk={new Set(home.overdue.map((item) => item.dealId)).size} /> : null}
          <section>
            <SectionLabel>Due and overdue</SectionLabel>
            <Panel>
              {dates.length === 0 ? <EmptyState title="Nothing due this week" detail="New dates show up here as soon as a file has them." /> : dates.map((item) => {
                const due = duePhrase(item.dueDate);
                return (
                  <Link key={item.id} href={`/deals/${item.dealId}`} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 transition-colors hover:bg-paper">
                    <HouseThumb address={item.propertyAddress} className="h-10 w-14 rounded-md" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{titleCase(item.type)}</span>
                      <span className="block truncate text-[12px] text-muted">{displayAddress(item.propertyAddress)}</span>
                    </span>
                    <span className={`shrink-0 text-[12px] font-medium ${due.overdue ? "text-coral" : "text-muted"}`}>{due.text}</span>
                  </Link>
                );
              })}
            </Panel>
          </section>
          <section>
            <div className="mb-2 flex items-center justify-between"><SectionLabel>New leads</SectionLabel><Link href="/leads" className="text-[12px] font-medium text-teal">Lead inbox</Link></div>
            <Panel>
              {home.leads.length === 0 ? <EmptyState title="No new leads" detail="Use + when someone calls about a house." /> : home.leads.map((lead) => (
                <Link key={lead.id} href={`/deals/${lead.id}`} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 transition-colors hover:bg-paper">
                  <HouseThumb address={lead.propertyAddress} className="h-10 w-14 rounded-md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{lead.clientName || "New lead"}</span>
                    <span className="block truncate text-[12px] text-muted">{displayAddress(lead.propertyAddress)}</span>
                  </span>
                  <StageChip stage="lead" label={titleCase(lead.side)} />
                </Link>
              ))}
            </Panel>
          </section>
          <section>
            <SectionLabel>Unread client messages</SectionLabel>
            <Panel>
              {home.unread.length === 0 ? <EmptyState title="You're caught up" detail="New texts from clients land here." /> : home.unread.map((item) => (
                <Link key={item.id} href={`/messages/${item.partyId}`} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 transition-colors hover:bg-paper">
                  <Avatar name={item.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{item.name}</span>
                    <span className="block truncate text-[12px] text-muted">{item.body}</span>
                  </span>
                </Link>
              ))}
            </Panel>
          </section>
          <section>
            <SectionLabel>Coming up</SectionLabel>
            <Panel>
              {home.upcoming.length === 0 ? <EmptyState title="The week is clear" detail="Showings and tasks you add appear here." /> : home.upcoming.map((item) => (
                <div key={item.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{item.title}</span>
                    <span className="block truncate text-[12px] text-muted">{item.location || titleCase(item.eventType)}</span>
                  </span>
                  <span className="shrink-0 text-[12px] text-muted">{formatWhen(item.startAt)}</span>
                </div>
              ))}
            </Panel>
          </section>
        </div>
      )}
      </div>
    </div>
  );
}

function BriefingCard() {
  const [brief, setBrief] = useState<{ digest: string; sourceLabel: string; atRisk: { id: string }[]; dueToday: { id: string }[] } | null>(null);
  useEffect(() => {
    api<{ digest: string; sourceLabel: string; atRisk: { id: string }[]; dueToday: { id: string }[] }>("/dealsteward/briefing").then(setBrief).catch(() => setBrief(null));
  }, []);
  if (!brief) return null;
  return (
    <Link href="/briefing" data-testid="briefing-card" className="mb-6 block rounded-xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(16,20,24,0.04)]">
      <p className="text-[12px] font-medium uppercase tracking-[0.12em] text-faint">Morning briefing</p>
      <p className="mt-1 text-[14px]">{brief.digest}</p>
      <p className="mt-2 text-[12px] text-muted">{brief.sourceLabel} · {brief.dueToday.length} due today · {brief.atRisk.length} at risk · Open the full note</p>
    </Link>
  );
}
