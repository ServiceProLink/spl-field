"use client";

import { useEffect, useState } from "react";
import { COATING_SERVICE_TYPES, JOB_TYPES, MISC_JOB_TYPE_KEY, type JobTypeOption } from "@serviceprolink/shared";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type TradePresetInfo = { key: string; label: string; jobTypes: JobTypeOption[]; serviceTypes: string[]; checklist: string[] };
export type TradeSettingsPayload = {
  trade: string;
  tradeLabel: string;
  jobTypes: JobTypeOption[];
  serviceTypes: string[];
  customJobTypes: boolean;
  customServiceTypes: boolean;
  presets: TradePresetInfo[];
};

const FALLBACK: TradeSettingsPayload = {
  trade: "concrete_coatings",
  tradeLabel: "Concrete coatings",
  jobTypes: JOB_TYPES.map((type) => ({ key: type.key, label: type.label })),
  serviceTypes: [...COATING_SERVICE_TYPES],
  customJobTypes: false,
  customServiceTypes: false,
  presets: [],
};

let tradeCache: Promise<TradeSettingsPayload> | null = null;

/** The company's trade, estimate job types and report service types (Settings > Company > Trade and job types). */
export function useTradeSettings(): TradeSettingsPayload {
  const [data, setData] = useState<TradeSettingsPayload>(FALLBACK);
  useEffect(() => {
    tradeCache ??= api<{ tradeSettings: TradeSettingsPayload }>("/settings/trade").then((body) => body.tradeSettings).catch(() => FALLBACK);
    void tradeCache.then(setData);
  }, []);
  return data;
}

export function refreshTradeSettings() {
  tradeCache = null;
}

/** "Area" picker for a job or estimate request: the company's job types (Misc / Other saves as "other"). */
export function AreaTypeSelect({ id = "areaType", name = "areaType", className, defaultValue }: { id?: string; name?: string; className: string; defaultValue?: string }) {
  const { jobTypes } = useTradeSettings();
  return (
    <select id={id} name={name} className={className} defaultValue={defaultValue}>
      {jobTypes.map((type) => (
        <option key={type.key} value={type.key === MISC_JOB_TYPE_KEY ? "other" : type.key}>{type.label}</option>
      ))}
    </select>
  );
}

type Row = { key?: string; label: string };

function ListEditor({ rows, onChange, fixedLast, testId, placeholder }: { rows: Row[]; onChange: (rows: Row[]) => void; fixedLast: string; testId: string; placeholder: string }) {
  const move = (index: number, delta: number) => {
    const next = [...rows];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  return (
    <div data-testid={testId}>
      <ul className="mt-2 space-y-1.5">
        {rows.map((row, index) => (
          <li key={(row.key ?? "new") + "-" + index} className="flex items-center gap-1.5" data-testid={testId + "-row"}>
            <Input aria-label="Name" value={row.label} maxLength={40} placeholder={placeholder} onChange={(event) => onChange(rows.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)))} />
            <Button type="button" size="sm" variant="outline" aria-label="Move up" disabled={index === 0} onClick={() => move(index, -1)}>↑</Button>
            <Button type="button" size="sm" variant="outline" aria-label="Move down" disabled={index === rows.length - 1} onClick={() => move(index, 1)}>↓</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onChange(rows.filter((_, i) => i !== index))}>Remove</Button>
          </li>
        ))}
        <li className="flex items-center gap-1.5 text-[12px] text-muted"><span className="rounded-full border border-line bg-paper px-3 py-1">{fixedLast}</span> always stays at the end of the list.</li>
      </ul>
      <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => onChange([...rows, { label: "" }])}>Add</Button>
    </div>
  );
}

/**
 * Settings > Company card: pick the trade preset and edit the company's estimate job types and report service types.
 * Saving never changes checklists or estimates already made. A trade's starter checklist can be added as a new checklist.
 */
export function TradeSettingsCard({ canEdit }: { canEdit: boolean }) {
  const [data, setData] = useState<TradeSettingsPayload | null>(null);
  const [trade, setTrade] = useState("");
  const [jobRows, setJobRows] = useState<Row[]>([]);
  const [miscLabel, setMiscLabel] = useState("Misc / Other");
  const [serviceRows, setServiceRows] = useState<Row[]>([]);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  function load(payload: TradeSettingsPayload) {
    setData(payload);
    setTrade(payload.trade);
    setJobRows(payload.jobTypes.filter((type) => type.key !== MISC_JOB_TYPE_KEY));
    setMiscLabel(payload.jobTypes.find((type) => type.key === MISC_JOB_TYPE_KEY)?.label ?? "Misc / Other");
    setServiceRows(payload.serviceTypes.filter((type) => type !== "Other").map((label) => ({ label })));
  }

  useEffect(() => {
    api<{ tradeSettings: TradeSettingsPayload }>("/settings/trade").then((body) => load(body.tradeSettings)).catch(() => setMessage("Couldn't load your trade settings."));
  }, []);

  if (!data) return <section className="rounded-xl border border-line bg-white p-4 text-xs text-muted" data-testid="trade-settings">{message || "Loading trade settings…"}</section>;

  const preset = data.presets.find((item) => item.key === trade);

  async function save(body: Record<string, unknown>, done: string) {
    setSaving(true);
    try {
      const result = await api<{ tradeSettings: TradeSettingsPayload }>("/settings/trade", { method: "PATCH", body: JSON.stringify(body) });
      load(result.tradeSettings);
      refreshTradeSettings();
      setMessage(done);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-xl border border-line bg-white p-4" data-testid="trade-settings">
      <h2 className="text-lg">Trade and job types</h2>
      <p className="mt-1 text-[12px] text-muted">Your trade sets the job types on estimates and the service types on reports. Edit either list to fit how you work. Changing these never changes estimates, jobs or checklists you already have.</p>
      <fieldset disabled={!canEdit || saving} className="contents">
        <label className="mt-3 block text-[12px] font-semibold">Trade
          <select data-testid="trade-select" className="mt-1 block h-10 w-full max-w-sm rounded-md border border-line bg-panel px-2 text-sm" value={trade} onChange={(event) => setTrade(event.target.value)}>
            {data.presets.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select>
        </label>
        {trade !== data.trade ? (
          <div className="mt-2 rounded-md border border-line bg-paper p-2 text-[12px]" data-testid="trade-change-preview">
            <p>Switching to <b>{preset?.label}</b> replaces your job types with: {preset?.jobTypes.map((type) => type.label).join(", ")}. Service types: {preset?.serviceTypes.join(", ")}.</p>
            <Button type="button" size="sm" className="mt-2" onClick={() => void save({ trade }, "Trade saved. New estimates and reports use its job and service types.")}>Switch trade</Button>
          </div>
        ) : null}
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <p className="text-[12px] font-medium">Estimate job types</p>
            <p className="text-[11px] text-muted">The buttons on New estimate. A type you remove still shows on estimates that already have it.</p>
            <ListEditor rows={jobRows} onChange={setJobRows} fixedLast={miscLabel} testId="job-types-editor" placeholder="Job type" />
            <label className="mt-2 block text-[11px]">Name of the catch-all type
              <Input data-testid="misc-label" value={miscLabel} maxLength={40} onChange={(event) => setMiscLabel(event.target.value)} />
            </label>
          </div>
          <div>
            <p className="text-[12px] font-medium">Report service types</p>
            <p className="text-[11px] text-muted">Used for &quot;Revenue by service type&quot; and the job&apos;s Service type. Jobs keep the type they were saved with.</p>
            <ListEditor rows={serviceRows} onChange={setServiceRows} fixedLast="Other" testId="service-types-editor" placeholder="Service type" />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            data-testid="save-trade-lists"
            onClick={() => void save(
              { jobTypes: [...jobRows.filter((row) => row.label.trim()), { key: MISC_JOB_TYPE_KEY, label: miscLabel.trim() || "Misc / Other" }], serviceTypes: serviceRows.map((row) => row.label).filter((label) => label.trim()) },
              "Job and service types saved.",
            )}
          >
            Save job and service types
          </Button>
          {data.customJobTypes || data.customServiceTypes ? (
            <Button type="button" variant="outline" onClick={() => void save({ resetToPreset: true }, "Lists reset to the " + data.tradeLabel + " defaults.")}>Reset to {data.tradeLabel} defaults</Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            data-testid="add-starter-checklist"
            onClick={() => {
              setSaving(true);
              api<{ checklist: { name: string } }>("/settings/trade/checklist", { method: "POST", body: JSON.stringify({ trade: data.trade }) })
                .then((body) => setMessage("Added \"" + body.checklist.name + "\" to Checklists. Your other checklists weren't changed."))
                .catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't add the checklist."))
                .finally(() => setSaving(false));
            }}
          >
            Add the {data.tradeLabel} starter checklist
          </Button>
        </div>
      </fieldset>
      {message ? <p className="mt-2 text-[12px]" role="status">{message}</p> : null}
    </section>
  );
}
