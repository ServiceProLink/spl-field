"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CommsPanel } from "@/components/CommsPanel";
import { Avatar } from "@/components/ui";
import { api } from "@/lib/api";
import { displayAddress, titleCase } from "@/lib/format";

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
    <div data-testid="person-screen" className="mx-auto max-w-3xl">
      <div className="flex items-center gap-3">
        <Avatar name={person.name} />
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">{titleCase(person.role)}</p>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em]">{person.name}</h1>
        </div>
      </div>
      <p className="mt-3 text-[13px] text-muted">{[person.phone, person.email].filter(Boolean).join(" · ") || "No phone or email yet"}</p>
      <p className="text-[13px]"><Link className="font-medium text-teal" href={`/deals/${person.dealId}`}>{displayAddress(person.propertyAddress)}</Link>{person.agentName ? ` · ${person.agentName}` : ""}</p>
      <p className="text-[12px] text-faint">Texting consent: {person.smsConsentStatus.replaceAll("_", " ")}</p>
      <div className="mt-4">
        <CommsPanel partyId={personId} />
      </div>
    </div>
  );
}
