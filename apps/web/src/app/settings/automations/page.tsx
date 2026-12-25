"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";
import { ConsentBasisCard } from "@/components/consent-basis-card";

type Auto = { id: string; board: string; name: string; type: string; triggerStage: string; triggerDays: number; actionStatus: string | null; enabled: boolean };

export default function AutomationsPage() {
  const [rows, setRows] = useState<Auto[]>([]);
  const [tab, setTab] = useState("leads");
  // PATCH /automations/:id is office-only in the API, so crew get read-only toggles (QA R20 web crawl, Dec 9 2026).
  const [canEdit, setCanEdit] = useState(false);
  useEffect(() => { api<{ features?: { office?: boolean } }>("/auth/me").then((me) => setCanEdit(me.features?.office !== false)).catch(() => undefined); }, []);
  function load() { api<{ automations: Auto[] }>("/automations").then((data) => setRows(data.automations)).catch(() => setRows([])); }
  useEffect(() => { load(); }, []);
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-medium">Automations</h1>
          {canEdit ? <button className="rounded-full border border-line bg-white px-3 py-1 text-[11px]" type="button">+ Create automation</button> : null}
        </div>
        <p className="text-xs text-muted">Send message actions only queue to the outbox. Outbound stays blocked.</p>
        <div className="mt-3"><ConsentBasisCard /></div>
        {!canEdit ? <p className="mt-2 rounded border border-line bg-paper px-3 py-2 text-[12px]" role="note">View only. Only the office can turn automations on or off.</p> : null}
        <div className="mt-3 flex gap-2 text-[12px]">{["leads", "estimates", "jobs"].map((item) => <button key={item} className={tab === item ? "font-semibold text-accent" : ""} type="button" onClick={() => setTab(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</div>
        <div className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="min-w-full text-left text-[12px]">
            <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Type</th><th className="px-3 py-2">Trigger</th><th className="px-3 py-2">Actions</th><th className="px-3 py-2">Conditions</th><th className="px-3 py-2">On</th></tr></thead>
            <tbody>
              {rows.filter((row) => row.board === tab).map((row) => (
                <tr key={row.id} className="border-t border-line">
                  <td className="px-3 py-2">{row.type.replaceAll("_", " ")}</td>
                  <td className="px-3 py-2">{row.triggerStage}{row.triggerDays ? ` · ${row.triggerDays} days` : ""}</td>
                  <td className="px-3 py-2">{row.name}{row.actionStatus ? ` → ${row.actionStatus}` : ""}</td>
                  <td className="px-3 py-2">Stage is {row.triggerStage}</td>
                  <td className="px-3 py-2"><button className={`h-5 w-9 rounded-full ${row.enabled ? "bg-accent" : "bg-line"}`} type="button" aria-label={`${row.name} toggle`} disabled={!canEdit} aria-pressed={row.enabled} title={canEdit ? undefined : "Only the office can turn automations on or off"} onClick={() => { if (!canEdit) return; void api(`/automations/${row.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !row.enabled }) }).then(load).catch(() => undefined); }} /></td>
                </tr>
              ))}
              {rows.filter((row) => row.board === tab).length === 0 ? <tr><td className="px-3 py-6 text-muted" colSpan={5}>No automations on this board. Lead defaults stay off until you turn one on.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
