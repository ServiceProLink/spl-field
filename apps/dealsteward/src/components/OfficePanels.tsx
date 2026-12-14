"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

const field = "mt-1 h-10 w-full rounded-lg border border-line bg-white px-3 text-sm";

type Planned = { type: string; dueDate: string; basis: string };
type Change = { type: string; from: string | null; to: string };
type Fields = { buyer: string; seller: string; property: string; price: string; deposit: string; financing: string; effectiveDate: string; closingDate: string; inspectionDays: string };
type Extraction = { key: string; label: string; value: string; quote: string; page: number; math: string | null };
type Read = { readId: string; fields: Fields; extractions?: Extraction[]; sourceLabel?: string; applied?: boolean };

export function AutopilotPanel({ dealId }: { dealId: string }) {
  const [effective, setEffective] = useState("2026-12-14");
  const [closing, setClosing] = useState("2027-01-15");
  const [basis, setBasis] = useState("calendar");
  const [roll, setRoll] = useState("weekend_and_holiday");
  const [inspectionDays, setInspectionDays] = useState(15);
  const [planned, setPlanned] = useState<Planned[]>([]);
  const [changes, setChanges] = useState<Change[]>([]);
  const [disclaimer, setDisclaimer] = useState("");
  const [notice, setNotice] = useState("");

  async function preview(event?: React.FormEvent) {
    event?.preventDefault();
    const data = await api<{ disclaimer: string; planned: Planned[]; changes: Change[] }>(`/dealsteward/deals/${dealId}/dates/preview`, {
      method: "POST",
      body: JSON.stringify({ effectiveDate: effective, closingDate: closing, dayBasis: basis, roll, inspectionDays }),
    });
    setDisclaimer(data.disclaimer);
    setPlanned(data.planned);
    setChanges(data.changes);
  }

  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="autopilot">
      <h2 className="text-xl">Contract dates</h2>
      <p className="mt-1 text-sm text-muted" data-testid="autopilot-disclaimer">{disclaimer || "Verify against your contract. These are configurable defaults in the style of a Florida FR/BAR timeline, not a reading of your form."}</p>
      <form className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={(event) => preview(event).catch((err: Error) => setNotice(err.message))}>
        <label className="text-sm">Effective date<input className={field} data-testid="autopilot-effective" value={effective} onChange={(event) => setEffective(event.target.value)} /></label>
        <label className="text-sm">Closing date<input className={field} data-testid="autopilot-closing" value={closing} onChange={(event) => setClosing(event.target.value)} /></label>
        <label className="text-sm">Inspection days<input className={field} type="number" value={inspectionDays} onChange={(event) => setInspectionDays(Number(event.target.value))} /></label>
        <label className="text-sm">Day count
          <select className={field} value={basis} onChange={(event) => setBasis(event.target.value)} data-testid="autopilot-basis">
            <option value="calendar">Calendar days</option>
            <option value="business">Business days</option>
          </select>
        </label>
        <label className="text-sm sm:col-span-2">Weekend and holiday
          <select className={field} value={roll} onChange={(event) => setRoll(event.target.value)}>
            <option value="weekend_and_holiday">Roll forward off weekends and US federal holidays</option>
            <option value="weekend">Roll forward off weekends</option>
            <option value="none">Leave the date where it falls</option>
          </select>
        </label>
        <button className="rounded-full bg-teal px-4 py-2 text-sm text-white" type="submit" data-testid="autopilot-preview">Preview dates</button>
      </form>
      {changes.length > 0 ? (
        <ul className="mt-3 text-sm" data-testid="autopilot-changes">
          {changes.map((change) => <li key={change.type}>{change.type.replaceAll("_", " ")}: {change.from || "new"} → {change.to}</li>)}
        </ul>
      ) : null}
      {planned.length > 0 ? (
        <button className="mt-3 rounded-full bg-ink px-4 py-2 text-sm text-white" type="button" data-testid="autopilot-apply" onClick={() => api(`/dealsteward/deals/${dealId}/dates/apply`, { method: "POST", body: JSON.stringify({ effectiveDate: effective, closingDate: closing, dayBasis: basis, roll, inspectionDays }) }).then(() => setNotice("Dates are on the timeline, checklist, and calendar.")).catch((err: Error) => setNotice(err.message))}>Save these dates</button>
      ) : null}
      {notice ? <p className="mt-2 text-sm">{notice} <button type="button" className="underline" data-testid="autopilot-undo" onClick={() => api(`/dealsteward/deals/${dealId}/dates/undo`, { method: "POST" }).then(() => setNotice("Restored the previous dates.")).catch((err: Error) => setNotice(err.message))}>Undo</button></p> : null}
    </section>
  );
}

export function ContractReader({ dealId }: { dealId: string }) {
  const [fields, setFields] = useState<Fields | null>(null);
  const [extractions, setExtractions] = useState<Extraction[]>([]);
  const [label, setLabel] = useState("");
  const [readId, setReadId] = useState("");
  const [pasted, setPasted] = useState("");
  const [notice, setNotice] = useState("");

  function show(data: Read) {
    setReadId(data.readId);
    setFields(data.fields);
    setExtractions(data.extractions ?? []);
    setLabel(data.sourceLabel || "");
    setNotice(data.applied ? "Those fields are already on the deal." : "Review every value, quote, and day-count. Nothing is saved until you confirm.");
  }

  useEffect(() => {
    api<{ read: Read | null }>(`/dealsteward/deals/${dealId}/contract-read`).then((data) => { if (data.read) show(data.read); }).catch(() => undefined);
  }, [dealId]);

  async function onFile(file: File) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    const data = await api<Read>(`/dealsteward/deals/${dealId}/contract-read`, { method: "POST", body: JSON.stringify({ fileBase64: btoa(binary), contentType: file.type || "application/pdf" }) });
    show(data);
  }

  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="contract-reader">
      <h2 className="text-xl">Read a signed contract</h2>
      <p className="mt-1 text-sm text-muted">Upload a PDF or paste the contract text. Dates stay off the file until you confirm the quote and the math.</p>
      <input className="mt-3 block text-sm" data-testid="contract-file" type="file" accept="application/pdf,image/jpeg,image/png,text/plain" onChange={(event) => { const file = event.target.files?.[0]; if (file) onFile(file).catch((err: Error) => setNotice(err.message)); }} />
      <textarea className="mt-2 min-h-20 w-full rounded-lg border border-line px-3 py-2 text-sm" data-testid="contract-paste" placeholder="Or paste contract text" value={pasted} onChange={(event) => setPasted(event.target.value)} />
      <button className="mt-2 rounded-full border border-line px-3 py-1 text-sm" type="button" onClick={() => api<Read>(`/dealsteward/deals/${dealId}/contract-read`, { method: "POST", body: JSON.stringify({ text: pasted }) }).then(show).catch((err: Error) => setNotice(err.message))}>Read pasted text</button>
      {label ? <p className="mt-2 text-xs uppercase tracking-wide text-brass" data-testid="reader-source">{label}</p> : null}
      {notice ? <p className="mt-2 text-sm" data-testid="reader-note">{notice}</p> : null}
      {extractions.length > 0 ? (
        <ul className="mt-3 space-y-2 text-sm" data-testid="reader-extractions">
          {extractions.map((item) => (
            <li key={`${item.key}-${item.quote}`} className="rounded-lg border border-line bg-white px-3 py-2">
              <span className="font-medium">{item.label}: {item.value}</span>
              <span className="mt-1 block text-muted">Page {item.page} · “{item.quote}”</span>
              {item.math ? <span className="mt-1 block">{item.math}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {fields ? (
        <form className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="reader-fields" onSubmit={(event) => { event.preventDefault(); api(`/dealsteward/deals/${dealId}/contract-read/${readId}/apply`, { method: "POST", body: JSON.stringify(fields) }).then(() => setNotice("Saved the fields you confirmed. Deadlines, people, and tasks are on the file.")).catch((err: Error) => setNotice(err.message)); }}>
          {(Object.keys(fields) as (keyof Fields)[]).map((key) => (
            <label key={key} className="text-sm capitalize">{key.replace(/([A-Z])/g, " $1")}
              <input className={field} value={fields[key]} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} />
            </label>
          ))}
          <button className="rounded-full bg-ink px-4 py-2 text-sm text-white sm:col-span-2" type="submit" data-testid="reader-apply">Confirm and save</button>
        </form>
      ) : null}
    </section>
  );
}

export function FileReviewPanel({ dealId }: { dealId: string }) {
  const [review, setReview] = useState<{ status: string; missing: string[]; unsigned: string[]; comment: string | null } | null>(null);
  const [comment, setComment] = useState("");
  const [override, setOverride] = useState("");
  const [notice, setNotice] = useState("");

  function load() {
    return api<NonNullable<typeof review>>(`/dealsteward/deals/${dealId}/file-review`).then(setReview);
  }
  useEffect(() => { load().catch((err: Error) => setNotice(err.message)); }, [dealId]);

  if (!review) return null;
  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="file-review">
      <h2 className="text-xl">File review</h2>
      <p className="mt-1 text-sm">Status: {review.status.replaceAll("_", " ")}</p>
      {review.missing.length > 0 ? <p className="mt-1 text-sm text-coral" data-testid="file-missing">Missing: {review.missing.join(", ")}</p> : <p className="mt-1 text-sm text-muted">Required documents are on the file.</p>}
      {review.unsigned.length > 0 ? <p className="text-sm text-coral">Not signed: {review.unsigned.join(", ")}</p> : null}
      {review.comment ? <p className="text-sm">Broker: {review.comment}</p> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="rounded-full border border-line px-3 py-1 text-sm" type="button" data-testid="file-submit" onClick={() => api(`/dealsteward/deals/${dealId}/file-review/submit`, { method: "POST" }).then(load).catch((err: Error) => setNotice(err.message))}>Submit for review</button>
        <button className="rounded-full bg-teal px-3 py-1 text-sm text-white" type="button" onClick={() => api(`/dealsteward/deals/${dealId}/file-review/decide`, { method: "POST", body: JSON.stringify({ status: "approved" }) }).then(load).catch((err: Error) => setNotice(err.message))}>Approve</button>
        <button className="rounded-full border border-line px-3 py-1 text-sm" type="button" onClick={() => api(`/dealsteward/deals/${dealId}/file-review/decide`, { method: "POST", body: JSON.stringify({ status: "returned", comment }) }).then(load).catch((err: Error) => setNotice(err.message))}>Return</button>
      </div>
      <input className={`${field} mt-2`} placeholder="Comment if you return the file" value={comment} onChange={(event) => setComment(event.target.value)} />
      <p className="mt-3 text-sm text-muted">Closed stays blocked until the broker approves. A broker can override with a reason.</p>
      <div className="mt-1 flex gap-2">
        <input className={field} data-testid="close-override" placeholder="Override reason" value={override} onChange={(event) => setOverride(event.target.value)} />
        <button className="rounded-full bg-ink px-3 text-sm text-white" type="button" data-testid="close-deal" onClick={() => api(`/dealsteward/deals/${dealId}`, { method: "PATCH", body: JSON.stringify({ stage: "closed", closeOverride: override }) }).then(() => setNotice("Marked Closed.")).catch((err: Error) => setNotice(err.message))}>Mark Closed</button>
      </div>
      {notice ? <p className="mt-2 text-sm text-coral">{notice}</p> : null}
    </section>
  );
}

export function SignatureTools({ dealId }: { dealId: string }) {
  const [providers, setProviders] = useState<{ provider: string; label: string; configured: boolean; connected: boolean; env: string[] }[]>([]);
  const [items, setItems] = useState<{ id: string; title: string }[]>([]);
  const [provider, setProvider] = useState<"docusign" | "dotloop">("docusign");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    api<{ providers: { provider: string; label: string; configured: boolean; connected: boolean; env: string[] }[] }>("/dealsteward/integrations/providers").then((data) => setProviders(data.providers.filter((item) => item.provider === "docusign" || item.provider === "dotloop"))).catch(() => setProviders([]));
  }, []);

  const active = providers.find((item) => item.provider === provider);
  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="signature-tools">
      <h2 className="text-xl">Signatures</h2>
      <p className="mt-1 text-sm text-muted">Built-in signing is always available. DocuSign and Dotloop connect buttons show only when this server has that brokerage&apos;s app credentials.</p>
        <button className="mt-2 rounded-full bg-teal px-3 py-1 text-sm text-white" type="button" data-testid="builtin-sign" onClick={() => api<{ documents: { id: string }[] }>(`/dealsteward/deals/${dealId}/documents`).then((docs) => {
          const documentId = docs.documents[0]?.id;
          if (!documentId) { setNotice("Upload a document to the vault first. Built-in signing uses that file."); return null; }
          return api(`/dealsteward/deals/${dealId}/signatures`, { method: "POST", body: JSON.stringify({ title: "Deal document", documentId, signers: [{ role: "buyer", name: "Ada Morales", email: "ada.morales@example.com" }] }) });
        }).then((result) => { if (result) setNotice("Built-in signing link created. Nothing was sent."); }).catch((err: Error) => setNotice(err.message))}>Send with built-in signing</button>
      {providers.map((item) => (
        <p key={item.provider} className="mt-2 text-sm" data-testid={`provider-${item.provider}`}>
          {item.label}: {item.configured ? (item.connected ? "connected to this brokerage" : "configured, not connected") : "Not set up yet. Contact admin@serviceprolink.io or call (844) 484-3800."}
        </p>
      ))}
      {active?.configured && active.connected ? (
        <div className="mt-2">
          <button className="rounded-full border border-line px-3 py-1 text-sm" type="button" data-testid="import-list" onClick={() => api<{ items: { id: string; title: string }[] }>(`/dealsteward/integrations/${provider}/completed`).then((data) => setItems(data.items)).catch((err: Error) => setNotice(err.message))}>Import from {provider === "docusign" ? "DocuSign" : "Dotloop"}</button>
          <ul className="mt-2 text-sm">
            {items.map((item) => (
              <li key={item.id}>
                <button type="button" className="underline" onClick={() => api(`/dealsteward/deals/${dealId}/import/${provider}`, { method: "POST", body: JSON.stringify({ externalId: item.id }) }).then(() => setNotice("Signed copy attached. The original stays in the brokerage account.")).catch((err: Error) => setNotice(err.message))}>{item.title}</button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <button className="mt-2 block text-sm underline" type="button" onClick={() => api(`/dealsteward/deals/${dealId}/signatures/sync`, { method: "POST" }).then(() => setNotice("Checked the brokerage account for completed envelopes.")).catch((err: Error) => setNotice(err.message))}>Check for signed copies</button>
      {notice ? <p className="mt-2 text-sm" data-testid="signature-notice">{notice}</p> : null}
    </section>
  );
}

export function CommissionPanel({ dealId }: { dealId: string }) {
  const [notice, setNotice] = useState("");
  const [numbers, setNumbers] = useState<{ gross?: number; agentNet?: number; brokerageNet?: number } | null>(null);
  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="commission">
      <h2 className="text-xl">Commission</h2>
      <p className="mt-1 text-sm text-muted">Agents see only their own deals. The broker approves before a disbursement PDF is created.</p>
      <button className="mt-2 rounded-full bg-teal px-3 py-1 text-sm text-white" type="button" data-testid="commission-save" onClick={() => api<{ breakdown: { gross: number; agentNet: number; brokerageNet: number } }>(`/dealsteward/deals/${dealId}/commission`, { method: "PUT", body: JSON.stringify({ mode: "percent", grossPercent: 3, agentSplitPercent: 70, referralPercent: 0, franchiseFee: 0, transactionFee: 395, capAmount: 15000 }) }).then((data) => { setNumbers(data.breakdown); setNotice("Saved. Waiting on the broker."); }).catch((err: Error) => setNotice(err.message))}>Save 3% split</button>
      <button className="ml-2 rounded-full border border-line px-3 py-1 text-sm" type="button" data-testid="commission-approve" onClick={() => api(`/dealsteward/deals/${dealId}/commission/approve`, { method: "POST" }).then(() => setNotice("Broker approved.")).catch((err: Error) => setNotice(err.message))}>Broker approve</button>
      {numbers ? <p className="mt-2 text-sm" data-testid="commission-numbers">Gross {numbers.gross} · Agent {numbers.agentNet} · Brokerage {numbers.brokerageNet}</p> : null}
      {notice ? <p className="mt-2 text-sm">{notice}</p> : null}
    </section>
  );
}

export function SharePanel({ dealId }: { dealId: string }) {
  const [link, setLink] = useState("");
  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="client-share">
      <h2 className="text-xl">Client status link</h2>
      <p className="mt-1 text-sm text-muted">Buyers and sellers see the stage, next steps, dates, their agent, and documents you share. Not notes, and not other people&apos;s private details.</p>
      <button className="mt-2 rounded-full bg-ink px-3 py-1 text-sm text-white" type="button" data-testid="share-create" onClick={() => api<{ path: string }>(`/dealsteward/deals/${dealId}/share`, { method: "POST", body: JSON.stringify({}) }).then((data) => setLink(data.path)).catch(() => setLink(""))}>Create link</button>
      {link ? <p className="mt-2 text-sm" data-testid="share-path">{link}</p> : null}
    </section>
  );
}

export function ProviderSettings() {
  const [providers, setProviders] = useState<{ provider: string; label: string; configured: boolean; connected: boolean; env: string[]; webhookSecret: string | null; accountLabel: string | null }[]>([]);
  const [feed, setFeed] = useState("");
  const [calendar, setCalendar] = useState("");

  useEffect(() => {
    api<{ providers: typeof providers }>("/dealsteward/integrations/providers").then((data) => setProviders(data.providers)).catch(() => setProviders([]));
  }, []);

  return (
    <section className="rounded-2xl border border-line bg-panel p-4" data-testid="provider-settings">
      <h2 className="text-xl">Brokerage accounts</h2>
      <p className="mt-1 text-sm text-muted">Each brokerage connects its own DocuSign, Dotloop, Google, or Outlook account. There is no shared platform account. Connect stays hidden until the app credentials are set.</p>
      <ul className="mt-3 space-y-2 text-sm">
        {providers.map((item) => (
          <li key={item.provider} data-testid={`connect-${item.provider}`}>
            <p className="font-medium">{item.label} · {item.configured ? (item.connected ? item.accountLabel || "Connected" : "Not connected") : "Not set up yet"}</p>
            {item.configured ? null : <p className="text-xs text-muted">Contact admin@serviceprolink.io or call (844) 484-3800.</p>}
            {item.configured && !item.connected ? <button className="mt-1 rounded-full bg-teal px-3 py-1 text-xs text-white" type="button" onClick={() => api<{ url: string }>(`/dealsteward/integrations/providers/${item.provider}/start`).then((data) => { window.location.href = data.url; })}>Connect your account</button> : null}
            {item.connected ? <button className="mt-1 text-xs text-coral" type="button" onClick={() => api(`/dealsteward/integrations/providers/${item.provider}`, { method: "DELETE" }).then(() => setProviders((rows) => rows.map((row) => row.provider === item.provider ? { ...row, connected: false } : row)))}>Disconnect</button> : null}
          </li>
        ))}
      </ul>
      <button className="mt-3 rounded-full border border-line px-3 py-1 text-sm" type="button" data-testid="calendar-feed" onClick={() => api<{ path: string }>("/dealsteward/calendar/feed", { method: "POST" }).then((data) => setFeed(data.path))}>Private calendar link</button>
      {feed ? <p className="mt-2 text-xs" data-testid="calendar-feed-url">{feed}</p> : null}
      <button className="mt-2 block text-sm underline" type="button" onClick={() => api("/dealsteward/integrations/calendars/sync", { method: "POST" }).then(() => setCalendar("Google and Outlook stay idle until those apps are configured and this brokerage connects them.")).catch((err: Error) => setCalendar(err.message))}>Sync Google and Outlook</button>
      {calendar ? <p className="mt-1 text-sm">{calendar}</p> : null}
    </section>
  );
}

export function LeadEmailCard() {
  const [info, setInfo] = useState<{ configured: boolean; address: string | null; instructions: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api<{ configured: boolean; address: string | null; instructions: string }>("/dealsteward/integrations/lead-email").then(setInfo).catch(() => setInfo(null));
  }, []);
  if (!info) return null;
  return (
    <section className="rounded-2xl border border-line bg-panel p-4" data-testid="lead-email-card">
      <h2 className="text-xl">Lead email</h2>
      <p className="mt-1 text-sm text-muted">{info.instructions}</p>
      {info.configured && info.address ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <code className="rounded-lg bg-paper px-3 py-2 text-sm" data-testid="lead-email-address">{info.address}</code>
          <button type="button" className="rounded-full bg-teal px-3 py-1 text-sm text-white" data-testid="lead-email-copy" onClick={() => { void navigator.clipboard.writeText(info.address || ""); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
        </div>
      ) : null}
    </section>
  );
}

export function FileReviewQueue() {
  const [rows, setRows] = useState<{ dealId: string; status: string; address: string }[]>([]);
  useEffect(() => {
    api<{ reviews: { dealId: string; status: string; address: string }[] }>("/dealsteward/file-reviews").then((data) => setRows(data.reviews)).catch(() => setRows([]));
  }, []);
  if (rows.length === 0) return null;
  return (
    <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="review-queue">
      <h2 className="text-lg">Files in review</h2>
      <ul className="mt-2 text-sm">{rows.map((row) => <li key={row.dealId}>{row.address} · {row.status}</li>)}</ul>
    </section>
  );
}
