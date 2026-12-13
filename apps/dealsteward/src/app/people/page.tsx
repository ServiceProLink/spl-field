"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Star } from "lucide-react";
import { api } from "@/lib/api";
import { displayAddress, titleCase } from "@/lib/format";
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

type Vendor = {
  id: string;
  company: string;
  contactName: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  categoryLabel: string;
  serviceArea: string | null;
  notes: string | null;
  preferred: boolean;
  licenseNumber: string | null;
  scope: "brokerage" | "personal";
  canEdit: boolean;
};

const FILTERS = [
  ["all", "All"],
  ["lead", "Leads"],
  ["buyer", "Buyers"],
  ["seller", "Sellers"],
  ["client", "Clients"],
] as const;

export default function PeoplePage() {
  const [tab, setTab] = useState<"clients" | "vendors">("clients");
  const [people, setPeople] = useState<Person[] | null>(null);
  const [vendors, setVendors] = useState<Vendor[] | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [error, setError] = useState("");

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tab") === "vendors") setTab("vendors");
    api<{ people: Person[] }>("/dealsteward/people").then((data) => setPeople(data.people)).catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (tab !== "vendors" || vendors) return;
    api<{ vendors: Vendor[] }>("/dealsteward/vendors").then((data) => setVendors(data.vendors)).catch((err: Error) => setError(err.message));
  }, [tab, vendors]);

  const rows = (people ?? []).filter((person) => {
    if (filter === "all") return true;
    if (filter === "lead") return person.stage === "lead";
    if (filter === "buyer") return person.role === "buyer";
    if (filter === "seller") return person.role === "seller";
    return person.role === "buyer" || person.role === "seller" ? person.stage !== "lead" : true;
  });

  async function toggleStar(vendor: Vendor) {
    if (!vendor.canEdit) return;
    const saved = await api<{ vendor: Vendor }>(`/dealsteward/vendors/${vendor.id}`, { method: "PATCH", body: JSON.stringify({ preferred: !vendor.preferred }) });
    setVendors((list) => (list ?? []).map((row) => row.id === vendor.id ? saved.vendor : row));
  }

  return (
    <div data-testid="people-screen" className="mx-auto max-w-3xl">
      <PageHeader title="People" detail={tab === "vendors" ? "Preferred professionals the team uses." : "Leads, buyers, sellers, and everyone else on a file."} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="mb-3 flex gap-2">
        <button type="button" data-testid="people-tab-clients" className={`rounded-full px-3 py-1 text-[13px] font-medium ${tab === "clients" ? "bg-ink text-white" : "bg-panel text-muted"}`} onClick={() => setTab("clients")}>Clients</button>
        <button type="button" data-testid="people-tab-vendors" className={`rounded-full px-3 py-1 text-[13px] font-medium ${tab === "vendors" ? "bg-ink text-white" : "bg-panel text-muted"}`} onClick={() => setTab("vendors")}>Vendors</button>
      </div>
      {tab === "clients" ? (
        <>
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
                    <span className="block truncate text-[12px] text-muted">{displayAddress(person.propertyAddress)}{person.agentName ? ` · ${person.agentName}` : ""}</span>
                  </span>
                  <span className="shrink-0 text-[12px] text-faint">{titleCase(person.role)}</span>
                </Link>
              ))}
            </Panel>
          )}
        </>
      ) : vendors === null && !error ? <Panel className="p-4"><SkeletonRows /></Panel> : (
        <Panel data-testid="vendor-list">
          {(vendors ?? []).length === 0 ? <EmptyState title="No vendors yet" detail="Use + and choose Vendor. The broker keeps the brokerage list. Your own favorites stay with you." /> : (vendors ?? []).map((vendor) => (
            <article key={vendor.id} data-testid={`vendor-${vendor.id}`} className="border-b border-line px-4 py-3 last:border-b-0">
              <div className="flex items-start gap-2">
                <button type="button" aria-label={vendor.preferred ? "Preferred" : "Mark preferred"} data-testid={`vendor-star-${vendor.id}`} className={`mt-0.5 ${vendor.preferred ? "text-[#c8922a]" : "text-faint"} ${vendor.canEdit ? "" : "cursor-default"}`} onClick={() => toggleStar(vendor).catch((err: Error) => setError(err.message))}>
                  <Star size={16} fill={vendor.preferred ? "currentColor" : "none"} />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">{vendor.company}</p>
                  <p className="text-[12px] text-muted">{vendor.contactName} · {vendor.categoryLabel}{vendor.scope === "personal" ? " · Your favorite" : ""}</p>
                  <p className="mt-1 text-[12px] text-muted">{[vendor.phone, vendor.email, vendor.serviceArea].filter(Boolean).join(" · ")}</p>
                  {vendor.website ? <a className="text-[12px] text-teal" href={vendor.website} target="_blank" rel="noreferrer">{vendor.website.replace(/^https?:\/\//, "")}</a> : null}
                  {vendor.licenseNumber ? <p className="text-[12px] text-faint">License {vendor.licenseNumber}</p> : null}
                  {vendor.notes ? <p className="mt-1 text-[12px] text-ink">{vendor.notes}</p> : null}
                </div>
              </div>
            </article>
          ))}
        </Panel>
      )}
    </div>
  );
}
