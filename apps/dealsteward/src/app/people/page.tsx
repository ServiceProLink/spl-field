"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { titleCase } from "@/lib/format";
import { Avatar, EmptyState, PageHeader, Panel, SkeletonRows } from "@/components/ui";

type Person = {
  id: string;
  name: string;
  role: string;
  phone: string | null;
  email: string | null;
  propertyAddress: string;
  stage: string;
  side: string;
  group: string;
  agentName: string | null;
};

const FILTERS = [
  ["all", "All"],
  ["lead", "Leads"],
  ["buyer", "Buyers"],
  ["seller", "Sellers"],
  ["client", "Clients"],
] as const;

export default function PeoplePage() {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ people: Person[] }>("/dealsteward/people").then((data) => setPeople(data.people)).catch((err: Error) => setError(err.message));
  }, []);

  const rows = (people ?? []).filter((person) => {
    if (filter === "all") return true;
    if (filter === "lead") return person.stage === "lead";
    if (filter === "buyer") return person.role === "buyer";
    if (filter === "seller") return person.role === "seller";
    return person.role === "buyer" || person.role === "seller" ? person.stage !== "lead" : true;
  });

  return (
    <div data-testid="people-screen" className="mx-auto max-w-3xl">
      <PageHeader title="People" detail="Leads, buyers, sellers, and everyone else on a file." />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="mb-3 flex gap-1.5 overflow-x-auto">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" className={`shrink-0 rounded-full px-3 py-1 text-[13px] font-medium transition-colors ${filter === id ? "bg-ink text-white" : "bg-panel text-muted hover:text-ink"}`} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      {people === null && !error ? <Panel className="p-4"><SkeletonRows /></Panel> : (
        <Panel>
          {rows.length === 0 ? <EmptyState title="No one in this list" detail="Use + to add a lead, buyer, or seller." /> : rows.map((person) => (
            <Link key={person.id} href={`/people/${person.id}`} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 transition-colors hover:bg-paper">
              <Avatar name={person.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium">{person.name}</span>
                <span className="block truncate text-[12px] text-muted">{person.propertyAddress}{person.agentName ? ` · ${person.agentName}` : ""}</span>
              </span>
              <span className="shrink-0 text-[12px] text-faint">{titleCase(person.role)}</span>
            </Link>
          ))}
        </Panel>
      )}
    </div>
  );
}
