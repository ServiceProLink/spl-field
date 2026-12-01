"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api } from "@/lib/api";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";

type Kind = "customers" | "jobs" | "estimates" | "invoices";
type Field = { key: string; label: string; header: string; hint?: string; required?: boolean };
type Inspect = { headers: string[]; rows: number; sample: string[][]; detected: Kind | null; suggestions: Record<Kind, Record<string, string | null>>; fields: Record<Kind, Field[]> };
type FileItem = { name: string; text: string; kind: Kind | ""; mapping: Record<string, string | null>; inspect?: Inspect };
type Counter = { create: number; update: number; skipped: number };
type Report = {
  batchId: string | null;
  dryRun: boolean;
  source: "csv" | "api";
  label: string;
  files: { name: string; kind: Kind; rows: number }[];
  counts: {
    customers: Counter & { matchedExisting: number; duplicatesInFile: number; createdFromRecords: number };
    jobs: Counter & { canceled: number; deleted: number };
    estimates: Counter;
    invoices: Counter;
    payments: number;
    notes: number;
    leadSources: number;
  };
  duplicates: { name: string; matched: string; by: string; existing: boolean }[];
  techs: { matched: { hcp: string; user: string; by: string }[]; unmatched: { hcp: string; records: number }[] };
  statuses: { kind: string; hcp: string; app: string; count: number }[];
  unmapped: Partial<Record<Kind, string[]>>;
  warnings: string[];
  errors: { entity: string; ref: string; message: string }[];
  attachments: { count: number; note: string };
  totals: { invoiced: number; paid: number; open: number };
};
type Batch = { id: string; source: string; status: string; createdBy: string | null; createdAt: string; rolledBackAt: string | null; summary: { label?: string; counts?: Report["counts"]; totals?: Report["totals"] } | null; rollback: { deleted: Record<string, number>; kept: number } | null };
type Overview = {
  target: { companyId: string; companyName: string };
  companies: { id: string; name: string }[];
  apiKey: { saved: boolean; hint?: string; savedAt?: string; lastTestAt?: string | null; lastTestResult?: string | null };
  users: { id: string; name: string; role: string }[];
  batches: Batch[];
};
type Source = "hcp_csv" | "hcp_api" | "generic";

const KIND_LABEL: Record<Kind, string> = { customers: "Customers", jobs: "Jobs", estimates: "Estimates / quotes", invoices: "Invoices" };
const money = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: companyTz(), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + ` ${zoneLabel(companyTz())}`;

export function DataImport({ compact = false, onImported }: { compact?: boolean; onImported?: () => void }) {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [overview, setOverview] = useState<Overview | null>(null);
  const [companyId, setCompanyId] = useState<string>("");
  const [source, setSource] = useState<Source>("hcp_csv");
  const [files, setFiles] = useState<FileItem[]>([]);
  const [sourceName, setSourceName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [techMap, setTechMap] = useState<Record<string, string>>({});
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [denied, setDenied] = useState("");

  function load(id = companyId) {
    api<Overview>(`/import${id ? `?companyId=${encodeURIComponent(id)}` : ""}`)
      .then((data) => {
        setOverview(data);
        setCompanyId(data.target.companyId);
      })
      .catch((err) => setDenied(err instanceof Error ? err.message : "Import isn't available."));
  }
  useEffect(() => load(""), []);

  async function addFiles(list: FileList | null) {
    if (!list) return;
    const added: FileItem[] = [];
    for (const file of Array.from(list)) {
      const text = await file.text();
      const item: FileItem = { name: file.name, text, kind: "", mapping: {} };
      if (source === "generic") {
        try {
          const inspect = await api<Inspect>("/import/csv/inspect", { method: "POST", body: JSON.stringify({ text, companyId }) });
          item.inspect = inspect;
          item.kind = inspect.detected ?? "customers";
          item.mapping = inspect.suggestions[item.kind as Kind];
        } catch (err) {
          setMessage(err instanceof Error ? err.message : "Couldn't read that file.");
        }
      }
      added.push(item);
    }
    setFiles((current) => [...current, ...added]);
    setReport(null);
  }

  function body() {
    const base = { companyId, techMap };
    if (source === "hcp_api") return { ...base, source: "api" };
    if (source === "generic") return { ...base, source: "generic", sourceName, files: files.map((file) => ({ name: file.name, text: file.text, kind: file.kind, mapping: file.mapping })) };
    return { ...base, source: "csv", files: files.map((file) => ({ name: file.name, text: file.text })) };
  }

  async function go(path: "/import/preview" | "/import/run") {
    setMessage("");
    if (path === "/import/run" && !window.confirm(`Import into ${overview?.target.companyName}? You can roll the whole import back afterwards.`)) return;
    setBusy(true);
    try {
      const result = await api<{ report: Report; batches: Batch[] }>(path, { method: "POST", body: JSON.stringify(body()) });
      setReport(result.report);
      setOverview((current) => (current ? { ...current, batches: result.batches } : current));
      if (path === "/import/run") {
        setMessage(`Imported. Batch ${result.report.batchId} can be rolled back below.`);
        onImported?.();
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  async function rollback(batch: Batch) {
    if (!window.confirm("Delete everything this import created? Customers that already existed are kept.")) return;
    try {
      const result = await api<{ deleted: Record<string, number>; kept: unknown[]; batches: Batch[] }>(`/import/batches/${batch.id}/rollback`, { method: "POST", body: JSON.stringify({ companyId }) });
      setOverview((current) => (current ? { ...current, batches: result.batches } : current));
      setMessage(`Rolled back: ${Object.entries(result.deleted).map(([table, n]) => `${n} ${table}`).join(", ") || "nothing left to delete"}${result.kept.length ? `; ${result.kept.length} kept because other records use them` : ""}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Rollback failed.");
    }
  }

  async function saveKey() {
    try {
      setOverview(await api<Overview>("/import/hcp/key", { method: "POST", body: JSON.stringify({ apiKey, companyId }) }));
      setApiKey("");
      setMessage("Key saved (encrypted). Only the last 4 characters are ever shown.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't save the key.");
    }
  }

  async function testKey() {
    try {
      const result = await api<{ ok: boolean; message: string; overview: Overview }>("/import/hcp/key/test", { method: "POST", body: JSON.stringify({ companyId }) });
      setOverview(result.overview);
      setMessage(result.message);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Test failed.");
    }
  }

  const ready = source === "hcp_api" ? Boolean(overview?.apiKey.saved) : files.length > 0 && (source !== "generic" || files.every((file) => file.kind));

  if (denied) return <p className="rounded-md bg-paper p-3 text-[12px] text-muted" data-testid="import-denied">{denied}</p>;
  if (!overview) return <p className="text-xs text-muted">Loading…</p>;
  return (
    <div className="space-y-4" data-testid="data-import">
      {overview.companies.length > 1 ? (
        <div className="max-w-sm">
          <Label htmlFor="import-company">Import into (SPL admin)</Label>
          <select id="import-company" className="h-9 w-full rounded-md border border-line bg-panel px-2 text-sm" value={companyId} onChange={(event) => { setReport(null); load(event.target.value); }}>
            {overview.companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
          </select>
        </div>
      ) : (
        <p className="text-[12px] text-muted">Everything imports into <b className="text-ink">{overview.target.companyName}</b> only.</p>
      )}

      <div>
        <p className="text-[11px] font-semibold uppercase text-muted">Where is your data coming from?</p>
        <div className="mt-1 flex flex-wrap gap-2" data-testid="import-source">
          {([["hcp_csv", "Housecall Pro: CSV exports"], ["hcp_api", "Housecall Pro: API key (MAX plan)"], ["generic", "Jobber, spreadsheet or another tool (CSV)"]] as [Source, string][]).map(([key, label]) => (
            <button key={key} type="button" className={`rounded-full border px-3 py-1 text-[12px] ${source === key ? "border-accent bg-tint font-semibold text-accent" : "border-line bg-white"}`} onClick={() => { setSource(key); setFiles([]); setReport(null); setMessage(""); }}>{label}</button>
          ))}
        </div>
      </div>

      {source === "hcp_csv" ? (
        <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
          <p className="font-semibold">Export these from Housecall Pro (each one is emailed to you as a CSV):</p>
          <ol className="ml-4 mt-1 list-decimal space-y-0.5 text-muted">
            <li><b className="text-ink">Customers</b>: Customers → Actions → Export → Send file.</li>
            <li><b className="text-ink">Jobs</b>: Jobs → Edit columns (tick customer, schedule, employees, amounts) → Actions → Export.</li>
            <li><b className="text-ink">Estimates</b>: Estimates → Edit columns → Actions → Export.</li>
            <li><b className="text-ink">Invoices and payments</b>: Reporting → a jobs/invoices report → Export (has line items and payment history).</li>
          </ol>
          <p className="mt-1 text-muted">Clear all filters first: an export only has what's on screen. Admin login needed.</p>
          <Input className="mt-2" type="file" accept=".csv,text/csv" multiple onChange={(event) => void addFiles(event.target.files)} data-testid="import-files" />
        </section>
      ) : null}

      {source === "hcp_api" ? (
        <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
          <p>In Housecall Pro: <b>My Apps → Go to App Store → API Key Management</b> → generate a <b>Read-only</b> key (admin, MAX plan). Nothing is ever changed in Housecall Pro.</p>
          {overview.apiKey.saved ? (
            <p className="mt-2" data-testid="hcp-key-saved">Saved key {overview.apiKey.hint}{overview.apiKey.lastTestResult ? ` · last test: ${overview.apiKey.lastTestResult}` : ""}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div className="min-w-[260px] flex-1"><Label htmlFor="hcp-key">API key</Label><Input id="hcp-key" type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Stored encrypted. Never shown again." /></div>
            <Button type="button" onClick={() => void saveKey()} disabled={!apiKey}>Save key</Button>
            {overview.apiKey.saved ? <Button type="button" variant="outline" onClick={() => void testKey()}>Test (read-only)</Button> : null}
          </div>
        </section>
      ) : null}

      {source === "generic" ? (
        <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
          <p>Export customers, jobs, quotes/estimates and invoices from your old tool as CSV (Jobber: each list has an Export button), or use your own spreadsheet. Then match your columns to ours.</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-[220px_1fr] sm:items-end">
            <div><Label htmlFor="source-name">Old system name</Label><Input id="source-name" value={sourceName} onChange={(event) => setSourceName(event.target.value)} placeholder="e.g. Jobber" /></div>
            <Input type="file" accept=".csv,text/csv" multiple onChange={(event) => void addFiles(event.target.files)} data-testid="import-files" />
          </div>
        </section>
      ) : null}

      {files.length ? (
        <section className="space-y-3">
          {files.map((file, index) => (
            <div key={`${file.name}-${index}`} className="rounded-lg border border-line bg-white p-3 text-[12px]" data-testid={`import-file-${index}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><b>{file.name}</b>{file.inspect ? ` · ${file.inspect.rows} rows` : ""}</span>
                <div className="flex items-center gap-2">
                  {source === "generic" ? (
                    <select aria-label="File holds" className="h-8 rounded-md border border-line bg-panel px-2" value={file.kind} onChange={(event) => {
                      const kind = event.target.value as Kind;
                      setFiles((list) => list.map((item, i) => (i === index ? { ...item, kind, mapping: item.inspect?.suggestions[kind] ?? {} } : item)));
                    }}>
                      {(Object.keys(KIND_LABEL) as Kind[]).map((kind) => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}
                    </select>
                  ) : null}
                  <button type="button" className="text-muted underline" onClick={() => setFiles((list) => list.filter((_, i) => i !== index))}>Remove</button>
                </div>
              </div>
              {source === "generic" && file.inspect && file.kind ? (
                <MappingTable file={file} onChange={(mapping) => setFiles((list) => list.map((item, i) => (i === index ? { ...item, mapping } : item)))} />
              ) : null}
            </div>
          ))}
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!ready || busy} onClick={() => void go("/import/preview")} data-testid="import-preview">{busy ? "Working…" : "Preview (dry run)"}</Button>
        <Button type="button" disabled={!ready || busy || !report?.dryRun} onClick={() => void go("/import/run")} data-testid="import-run">Import</Button>
      </div>
      {message ? <p className="text-[12px]" data-testid="import-message">{message}</p> : null}

      {report ? <ReportView report={report} users={overview.users} techMap={techMap} setTechMap={setTechMap} /> : null}

      {!compact || overview.batches.length ? (
        <section className="rounded-lg border border-line bg-white p-4" data-testid="import-history">
          <h3 className="text-sm font-medium">Import history</h3>
          {overview.batches.length ? (
            <table className="mt-2 w-full text-[12px]">
              <thead className="text-left text-muted"><tr><th>When</th><th>From</th><th>By</th><th>Created</th><th>Status</th><th /></tr></thead>
              <tbody>
                {overview.batches.map((batch) => (
                  <tr key={batch.id} className="border-t border-line">
                    <td className="py-1">{when(batch.createdAt)}</td>
                    <td>{batch.summary?.label ?? batch.source}</td>
                    <td>{batch.createdBy ?? "CLI"}</td>
                    <td>{batch.summary?.counts ? `${batch.summary.counts.customers.create + batch.summary.counts.customers.createdFromRecords} customers, ${batch.summary.counts.jobs.create} jobs, ${batch.summary.counts.estimates.create} estimates, ${batch.summary.counts.invoices.create} invoices` : ""}</td>
                    <td>{batch.status === "rolled_back" ? `Rolled back ${batch.rolledBackAt ? when(batch.rolledBackAt) : ""}` : "Imported"}</td>
                    <td className="text-right">{batch.status === "imported" ? <Button type="button" size="sm" variant="danger" onClick={() => void rollback(batch)} data-testid={`rollback-${batch.id}`}>Roll back</Button> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="mt-1 text-[12px] text-muted">No imports yet.</p>}
        </section>
      ) : null}
    </div>
  );
}

function MappingTable({ file, onChange }: { file: FileItem; onChange: (mapping: Record<string, string | null>) => void }) {
  const inspect = file.inspect as Inspect;
  const fields = inspect.fields[file.kind as Kind];
  const used = useMemo(() => new Set(Object.values(file.mapping).filter(Boolean)), [file.mapping]);
  const unused = inspect.headers.filter((header) => !used.has(header));
  return (
    <div className="mt-2" data-testid="mapping-table">
      <table className="w-full text-[12px]">
        <thead className="text-left text-muted"><tr><th className="w-[38%]">ServiceProLink field</th><th className="w-[30%]">Your column</th><th>Sample</th></tr></thead>
        <tbody>
          {fields.map((field) => {
            const column = file.mapping[field.key] ?? "";
            const index = inspect.headers.indexOf(column);
            return (
              <tr key={field.key} className="border-t border-line">
                <td className="py-1">{field.label}{field.required ? <span className="text-attention"> *</span> : null}{field.hint ? <span className="block text-[10px] text-muted">{field.hint}</span> : null}</td>
                <td>
                  <select aria-label={field.label} className="h-7 w-full rounded border border-line bg-panel px-1" value={column} onChange={(event) => onChange({ ...file.mapping, [field.key]: event.target.value || null })}>
                    <option value="">(skip)</option>
                    {inspect.headers.map((header) => <option key={header} value={header}>{header}</option>)}
                  </select>
                </td>
                <td className="truncate text-muted">{index >= 0 ? inspect.sample.map((row) => row[index]).filter(Boolean).slice(0, 2).join(" · ") : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {unused.length ? <p className="mt-1 text-[11px] text-muted">Not imported: {unused.join(", ")}</p> : null}
    </div>
  );
}

function ReportView({ report, users, techMap, setTechMap }: { report: Report; users: Overview["users"]; techMap: Record<string, string>; setTechMap: (map: Record<string, string>) => void }) {
  const c = report.counts;
  const tiles: [string, string, string][] = [
    ["Customers", `${c.customers.create + c.customers.createdFromRecords} new`, `${c.customers.update} updated · ${c.customers.matchedExisting} matched existing · ${c.customers.duplicatesInFile} duplicates merged`],
    ["Jobs", `${c.jobs.create} new`, `${c.jobs.update} updated · ${c.jobs.canceled} canceled skipped${c.jobs.deleted ? ` · ${c.jobs.deleted} deleted skipped` : ""}`],
    ["Estimates", `${c.estimates.create} new`, `${c.estimates.update} updated`],
    ["Invoices", `${c.invoices.create} new`, `${c.invoices.update} updated · ${c.payments} payments`],
  ];
  return (
    <section className="space-y-3 rounded-lg border border-accent bg-white p-4 text-[12px]" data-testid="import-report">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{report.dryRun ? "Preview: nothing has been saved yet" : `Imported (batch ${report.batchId})`}</h3>
        <span className="text-muted">From {report.label}{report.files.length ? `: ${report.files.map((file) => `${file.name} → ${file.kind} (${file.rows})`).join(", ")}` : ""}</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        {tiles.map(([title, big, small]) => (
          <div key={title} className="rounded-md bg-paper p-2" data-testid={`report-${title.toLowerCase()}`}>
            <p className="text-[10px] uppercase text-muted">{title}</p>
            <p className="text-lg font-semibold">{big}</p>
            <p className="text-[11px] text-muted">{small}</p>
          </div>
        ))}
      </div>
      <p>Money: invoiced <b>{money(report.totals.invoiced)}</b>, paid <b>{money(report.totals.paid)}</b>, open <b>{money(report.totals.open)}</b> · {c.notes} notes · {c.leadSources} new lead sources</p>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <p className="font-semibold">Techs</p>
          {report.techs.matched.map((tech) => <p key={tech.hcp}>✓ {tech.hcp} → {tech.user} <span className="text-muted">({tech.by})</span></p>)}
          {report.techs.unmatched.length ? (
            <div className="mt-1 rounded-md bg-[#fff6e5] p-2" data-testid="unmatched-techs">
              <p className="font-semibold">Not matched: pick a user, then Preview again</p>
              {report.techs.unmatched.map((tech) => (
                <label key={tech.hcp} className="mt-1 flex items-center gap-2">
                  <span className="w-40">{tech.hcp} <span className="text-muted">({tech.records})</span></span>
                  <select className="h-7 flex-1 rounded border border-line bg-panel px-1" value={techMap[tech.hcp] ?? ""} onChange={(event) => setTechMap({ ...techMap, [tech.hcp]: event.target.value })}>
                    <option value="">Leave unassigned</option>
                    {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                  </select>
                </label>
              ))}
            </div>
          ) : null}
        </div>
        <div>
          <p className="font-semibold">Status mapping</p>
          {report.statuses.map((row) => <p key={`${row.kind}${row.hcp}${row.app}`}>{row.kind}: “{row.hcp}” → {row.app.replace(/_/g, " ")} <span className="text-muted">×{row.count}</span></p>)}
        </div>
      </div>

      {report.duplicates.length ? (
        <div data-testid="report-duplicates">
          <p className="font-semibold">Duplicates (merged by phone/email, not created twice)</p>
          {report.duplicates.map((dup, index) => <p key={index}>{dup.name} → {dup.existing ? "existing customer" : "earlier row"} {dup.matched} <span className="text-muted">(same {dup.by})</span></p>)}
        </div>
      ) : null}
      {Object.entries(report.unmapped).some(([, cols]) => cols?.length) ? (
        <div>
          <p className="font-semibold">Columns not imported</p>
          {Object.entries(report.unmapped).filter(([, cols]) => cols?.length).map(([kind, cols]) => <p key={kind}>{kind}: {cols?.join(", ")}</p>)}
        </div>
      ) : null}
      <p className="text-muted">Photos/attachments: {report.attachments.note}</p>
      {report.warnings.length ? <details><summary className="cursor-pointer font-semibold">{report.warnings.length} warning(s)</summary>{report.warnings.map((warning, index) => <p key={index}>• {warning}</p>)}</details> : null}
      {report.errors.length ? <div className="text-attention" data-testid="report-errors"><p className="font-semibold">{report.errors.length} error(s), those records are skipped</p>{report.errors.map((error, index) => <p key={index}>{error.entity} {error.ref}: {error.message}</p>)}</div> : <p className="text-[#2f6f4e]">No errors.</p>}
    </section>
  );
}
