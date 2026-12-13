"use client";

import Link from "next/link";
import { PersonaFace } from "@/components/brand";
import { Avatar } from "@/components/ui";

type Deal = { id: string; agentId?: string; stage: string; purchasePrice: number | null; closingDate: string | null; propertyAddress: string; status: string };
type Person = { id: string; name: string };

const UNDER = new Set(["under_contract", "inspection_financing", "clear_to_close"]);

function money(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}

function monthKey(iso: string): string | null {
  const match = iso.match(/^(\d{4})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}` : null;
}

export function CommandCenter({ deals, team, atRisk }: { deals: Deal[]; team: Person[]; atRisk: number }) {
  const priced = deals.filter((deal) => typeof deal.purchasePrice === "number");
  const under = priced.filter((deal) => UNDER.has(deal.stage));
  const volume = under.reduce((sum, deal) => sum + (deal.purchasePrice || 0), 0);
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const closings = deals.filter((deal) => deal.closingDate && monthKey(deal.closingDate) === thisMonth);
  const months: { key: string; label: string; count: number; volume: number }[] = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const rows = deals.filter((deal) => deal.closingDate && monthKey(deal.closingDate) === key);
    months.push({
      key,
      label: date.toLocaleString(undefined, { month: "short" }),
      count: rows.length,
      volume: rows.reduce((sum, deal) => sum + (deal.purchasePrice || 0), 0),
    });
  }
  const peak = Math.max(1, ...months.map((month) => month.count));
  const names = new Map(team.map((person) => [person.id, person.name]));
  const board = new Map<string, { name: string; count: number; volume: number }>();
  for (const deal of deals.filter((item) => item.status !== "closed" && item.stage !== "closed")) {
    const id = deal.agentId || "unknown";
    const row = board.get(id) || { name: names.get(id) || "Unassigned", count: 0, volume: 0 };
    row.count += 1;
    row.volume += deal.purchasePrice || 0;
    board.set(id, row);
  }
  const leaders = [...board.values()].sort((a, b) => b.volume - a.volume || b.count - a.count);

  return (
    <section className="mb-8" data-testid="command-center">
      <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">Brokerage</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-[12px] text-muted">Volume under contract</p>
          <p className="mt-1 text-[26px] font-semibold tracking-[-0.03em]">{money(volume)}</p>
          <p className="text-[12px] text-faint">{under.length} files with a price</p>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-[12px] text-muted">Closings this month</p>
          <p className="mt-1 text-[26px] font-semibold tracking-[-0.03em]">{closings.length}</p>
          <p className="text-[12px] text-faint">{closings.length === 1 ? "1 file with a closing date this month" : `${closings.length} files with a closing date this month`}</p>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-[12px] text-muted">Deals at risk</p>
          <p className="mt-1 text-[26px] font-semibold tracking-[-0.03em] text-coral">{atRisk}</p>
          <p className="text-[12px] text-faint">Files with something overdue</p>
        </div>
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-[1.2fr_1fr]">
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-[12px] font-medium">Closings by month</p>
          <div className="mt-4 flex h-28 items-end gap-2" aria-hidden>
            {months.map((month) => (
              <div key={month.key} className="flex flex-1 flex-col items-center gap-1">
                <div className="w-full rounded-t bg-teal" style={{ height: `${Math.max(4, (month.count / peak) * 96)}px` }} />
                <span className="text-[10px] text-faint">{month.label}</span>
              </div>
            ))}
          </div>
          <ul className="sr-only">
            {months.map((month) => <li key={month.key}>{month.label}: {month.count} closings, {money(month.volume)}</li>)}
          </ul>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-[12px] font-medium">Agents</p>
          <ul className="mt-3 space-y-2">
            {leaders.map((row) => {
              const Face = <PersonaFace name={row.name} size={28} />;
              return (
                <li key={row.name} className="flex items-center gap-2">
                  {Face ?? <Avatar name={row.name} size="sm" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{row.name}</span>
                    <span className="text-[11px] text-muted">{row.count} open {row.count === 1 ? "file" : "files"}</span>
                  </span>
                  <span className="text-[12px] font-medium">{money(row.volume)}</span>
                </li>
              );
            })}
            {leaders.length === 0 ? <li className="text-[13px] text-muted">No open files.</li> : null}
          </ul>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-faint">Figures are the prices and closing dates already on these files. A file with no price is counted in the list, not in the dollars.</p>
      <Link href="/oversight" className="mt-2 inline-block text-[13px] font-medium text-teal">Open broker oversight</Link>
    </section>
  );
}
