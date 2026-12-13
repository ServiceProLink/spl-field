"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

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
  const [people, setPeople] = useState<Person[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ people: Person[] }>("/dealsteward/people").then((data) => setPeople(data.people)).catch((err: Error) => setError(err.message));
  }, []);

  const rows = people.filter((person) => {
    if (filter === "all") return true;
    if (filter === "lead") return person.stage === "lead";
    if (filter === "buyer") return person.role === "buyer";
    if (filter === "seller") return person.role === "seller";
    return person.role === "buyer" || person.role === "seller" ? person.stage !== "lead" : true;
  });

  return (
    <div data-testid="people-screen">
      <h1 className="text-2xl">People</h1>
      <p className="mt-1 text-sm text-muted">Leads, buyers, sellers, and everyone else on a file.</p>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      <div className="mt-3 flex gap-2 overflow-x-auto">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" className={`shrink-0 rounded-full px-3 py-1 text-sm ${filter === id ? "bg-teal font-semibold text-white" : "bg-white"}`} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-white">
        {rows.map((person) => (
          <li key={person.id}>
            <Link href={`/people/${person.id}`} className="block px-3 py-2">
              <span className="font-semibold">{person.name}</span>
              <span className="text-muted"> · {person.role.replaceAll("_", " ")}</span>
              <span className="block text-xs text-muted">{person.propertyAddress}{person.agentName ? ` · ${person.agentName}` : ""}</span>
            </Link>
          </li>
        ))}
        {rows.length === 0 ? <li className="px-3 py-3 text-sm text-muted">No one in this list yet. Use + to add a lead, buyer, or seller.</li> : null}
      </ul>
    </div>
  );
}
