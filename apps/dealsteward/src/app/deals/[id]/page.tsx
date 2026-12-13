"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { api, getToken, type CheckItem, type Deadline, type Deal, type Party, type Warning } from "@/lib/api";

type Detail = { deal: Deal; parties: Party[]; deadlines: Deadline[]; deadlineWarnings: Warning[]; checklist: CheckItem[] };

export default function DealPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [stage, setStage] = useState("lead");

  async function load() {
    const data = await api<Detail>(`/dealsteward/deals/${params.id}`);
    setDetail(data);
    setStage(data.deal.stage);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  if (!detail) return <p className="text-muted">{error || "Loading the deal…"}</p>;
  const { deal } = detail;

  return (
    <div>
      <p className="text-xs uppercase tracking-[0.18em] text-brass">{deal.side} deal</p>
      <h1 className="text-3xl">{deal.propertyAddress}</h1>
      <DealNav id={deal.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <section className="rounded-2xl border border-line bg-panel p-4">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm">
              Stage
              <select className="ml-2 rounded-lg border border-line px-2 py-1" value={stage} onChange={(event) => setStage(event.target.value)}>
                {["lead", "showing", "offer", "under_contract", "inspection_financing", "clear_to_close", "closed"].map((item) => (
                  <option key={item} value={item}>{item.replaceAll("_", " ")}</option>
                ))}
              </select>
            </label>
            <button
              className="rounded-full bg-teal px-3 py-1 text-sm text-panel"
              onClick={() => api(`/dealsteward/deals/${deal.id}`, { method: "PATCH", body: JSON.stringify({ stage }) }).then(load).catch((err: Error) => setError(err.message))}
            >
              Save stage
            </button>
          </div>
          <h2 className="mt-5 text-xl">Florida contingency dates</h2>
          <ul className="mt-2 divide-y divide-line text-sm">
            {detail.deadlines.map((item) => (
              <li key={item.id} className="flex items-center justify-between py-2">
                <span className="capitalize">{item.type}</span>
                <span>{item.dueDate} · {item.status}</span>
              </li>
            ))}
            {detail.deadlines.length === 0 ? <li className="py-2 text-muted">Add an effective date on the contract intake to count escrow, inspection, financing, appraisal, title, and closing.</li> : null}
          </ul>
          {detail.deadlineWarnings.map((warning) => (
            <p key={warning.message} className="mt-2 text-sm text-coral">{warning.message}</p>
          ))}
        </section>
        <section className="rounded-2xl border border-line bg-panel p-4">
          <h2 className="text-xl">Checklist</h2>
          <ul className="mt-2 space-y-2 text-sm">
            {detail.checklist.map((item) => (
              <li key={item.id}>
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={(event) => api(`/dealsteward/deals/${deal.id}/checklist/${item.id}`, { method: "POST", body: JSON.stringify({ done: event.target.checked }) }).then(load).catch((err: Error) => setError(err.message))}
                  />
                  <span>{item.label}</span>
                </label>
              </li>
            ))}
          </ul>
          <h2 className="mt-5 text-xl">Parties</h2>
          <ul className="mt-2 space-y-2 text-sm">
            {detail.parties.map((party) => (
              <li key={party.id} className="rounded-lg bg-sand/60 px-3 py-2">
                <p>{party.name} · {party.role.replaceAll("_", " ")}</p>
                <p className="text-xs text-muted">{[party.phone, party.email].filter(Boolean).join(" · ") || "No phone or email yet"}</p>
                {party.followUp?.label ? <p className="text-xs text-coral">{party.followUp.label}. Add it before you follow up.</p> : null}
                <p className="text-xs text-muted">Texting consent: {party.smsConsentStatus.replaceAll("_", " ")}</p>
              </li>
            ))}
            {detail.parties.length === 0 ? <li className="text-muted">Add parties from Comms.</li> : null}
          </ul>
        </section>
      </div>
    </div>
  );
}
