"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CommsPanel } from "@/components/CommsPanel";
import { api } from "@/lib/api";

type Person = { id: string; name: string; role: string; phone: string | null; email: string | null; propertyAddress: string; dealId: string; smsConsentStatus: string; agentName: string | null };

export function PersonView({ personId }: { personId: string }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!personId) return;
    api<{ person: Person }>(`/dealsteward/people/${personId}`).then((data) => setPerson(data.person)).catch((err: Error) => setError(err.message));
  }, [personId]);

  if (!person) return <p className="text-sm text-muted">{error || "Loading…"}</p>;
  return (
    <div data-testid="person-screen">
      <p className="text-xs font-semibold uppercase tracking-wide text-brass">{person.role.replaceAll("_", " ")}</p>
      <h1 className="text-2xl">{person.name}</h1>
      <p className="mt-1 text-sm text-muted">{[person.phone, person.email].filter(Boolean).join(" · ") || "No phone or email yet"}</p>
      <p className="text-sm"><Link className="font-semibold text-teal" href={`/deals/${person.dealId}`}>{person.propertyAddress}</Link>{person.agentName ? ` · ${person.agentName}` : ""}</p>
      <p className="text-xs text-muted">Texting consent: {person.smsConsentStatus.replaceAll("_", " ")}</p>
      <div className="mt-4">
        <CommsPanel partyId={personId} />
      </div>
    </div>
  );
}
