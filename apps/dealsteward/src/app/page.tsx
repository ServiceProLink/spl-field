"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Home = {
  overdue: { id: string; type: string; dueDate: string; dealId: string; propertyAddress: string }[];
  dueSoon: { id: string; type: string; dueDate: string; dealId: string; propertyAddress: string }[];
  leads: { id: string; propertyAddress: string; side: string; clientName: string | null }[];
  unread: { id: string; partyId: string; name: string; body: string; dealId: string; propertyAddress: string }[];
  upcoming: { id: string; title: string; startAt: string; eventType: string; location: string | null }[];
};

function when(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function HomePage() {
  const [home, setHome] = useState<Home | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ viewer: { name?: string } }>("/dealsteward/bootstrap").then((boot) => setName(boot.viewer.name?.split(" ")[0] || "")).catch(() => setName(""));
    api<Home>("/dealsteward/home").then(setHome).catch((err: Error) => setError(err.message));
  }, []);

  return (
    <div data-testid="home-screen">
      <h1 className="text-2xl">{name ? `Hello, ${name}` : "Today"}</h1>
      <p className="mt-1 text-sm text-muted">What needs you today.</p>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {!home ? <p className="mt-4 text-sm text-muted">{error ? "" : "Loading…"}</p> : (
        <div className="mt-4 space-y-6">
          <section>
            <h2 className="text-base">Due and overdue</h2>
            <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-white">
              {home.overdue.map((item) => (
                <li key={item.id}><Link className="block px-3 py-2" href={`/deals/${item.dealId}`}><span className="font-semibold text-coral">Overdue</span> · {item.type.replaceAll("_", " ")} · {item.propertyAddress}<span className="block text-xs text-muted">{item.dueDate}</span></Link></li>
              ))}
              {home.dueSoon.map((item) => (
                <li key={item.id}><Link className="block px-3 py-2" href={`/deals/${item.dealId}`}>{item.type.replaceAll("_", " ")} · {item.propertyAddress}<span className="block text-xs text-muted">Due {item.dueDate}</span></Link></li>
              ))}
              {home.overdue.length + home.dueSoon.length === 0 ? <li className="px-3 py-3 text-sm text-muted">Nothing due in the next week.</li> : null}
            </ul>
          </section>
          <section>
            <h2 className="text-base">New leads</h2>
            <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-white">
              {home.leads.map((lead) => (
                <li key={lead.id}><Link className="block px-3 py-2" href={`/deals/${lead.id}`}>{lead.clientName || "New lead"} · {lead.propertyAddress}<span className="block text-xs capitalize text-muted">{lead.side}</span></Link></li>
              ))}
              {home.leads.length === 0 ? <li className="px-3 py-3 text-sm text-muted">No new leads.</li> : null}
            </ul>
          </section>
          <section>
            <h2 className="text-base">Unread client messages</h2>
            <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-white">
              {home.unread.map((item) => (
                <li key={item.id}><Link className="block px-3 py-2" href={`/messages/${item.partyId}`}><span className="font-semibold">{item.name}</span> · {item.propertyAddress}<span className="block text-xs text-muted">{item.body}</span></Link></li>
              ))}
              {home.unread.length === 0 ? <li className="px-3 py-3 text-sm text-muted">You're caught up.</li> : null}
            </ul>
          </section>
          <section>
            <h2 className="text-base">Coming up</h2>
            <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-white">
              {home.upcoming.map((item) => (
                <li key={item.id} className="px-3 py-2">{item.title}<span className="block text-xs text-muted">{when(item.startAt)}{item.location ? ` · ${item.location}` : ""}</span></li>
              ))}
              {home.upcoming.length === 0 ? <li className="px-3 py-3 text-sm text-muted">Nothing on the calendar this week.</li> : null}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
