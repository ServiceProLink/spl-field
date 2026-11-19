"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";

type Lead = { id: string; number: string; firstName: string; lastName: string; phone: string | null; status: string; source: string | null; value: number; createdAt: string };

export default function LeadsPage() {
  const [leads, setLeads] = useState<Lead[]>([]);
  useEffect(() => { api<{ leads: Lead[] }>("/leads").then((data) => setLeads(data.leads)).catch(() => setLeads([])); }, []);
  return (
    <div>
      <h1 className="text-2xl font-medium">Leads <span className="text-sm text-muted">{leads.length} records</span></h1>
      <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Lead #</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Source</th><th className="px-3 py-2">Created</th><th className="px-3 py-2">Value</th></tr></thead>
          <tbody>
            {leads.map((lead) => (
              <tr key={lead.id} className="border-t border-line">
                <td className="px-3 py-2">{lead.number}</td>
                <td className="px-3 py-2">{lead.firstName} {lead.lastName}</td>
                <td className="px-3 py-2">{lead.phone}</td>
                <td className="px-3 py-2">{lead.status}</td>
                <td className="px-3 py-2">{lead.source}</td>
                <td className="px-3 py-2">{prettyDate(lead.createdAt)}</td>
                <td className="px-3 py-2">{money(lead.value)}</td>
              </tr>
            ))}
            {leads.length === 0 ? <tr><td className="px-3 py-6 text-center text-muted" colSpan={7}>No leads yet. Connectors are off until the office turns one on.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
