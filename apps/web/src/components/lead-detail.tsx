"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { displayPhone, type LeadCompleteness, type LeadMissingField } from "@serviceprolink/shared";
import { AddressFieldsState } from "@/components/address-fields";
import { DeleteButton } from "@/components/confirm-delete";
import { CompletenessPill, MissingInfoDraftDialog } from "@/components/lead-completeness";
import { MeasureHistory } from "@/components/measure-history";
import { SelfMeasureShare } from "@/components/self-measure-share";
import { SatelliteMeasure } from "@/components/satellite-measure";
import { Button } from "@/components/ui/button";
import { FloorVisualizer } from "@/components/floor-visualizer";
import { API_URL, api, getToken } from "@/lib/api";
import { formatLeadAddress } from "@/lib/lead-address";
import { money, prettyDate } from "@/lib/palette";
import { WalkAndTalkButton } from "@/components/walk-and-talk";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

export type LeadDetailRecord = {
  id: string;
  number: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email?: string | null;
  address1?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  notes?: string | null;
  status: string;
  source: string | null;
  value: number;
  createdAt: string;
  lastActivityAt?: string | null;
  assigneeName?: string | null;
  serviceType?: string | null;
  tags?: string[];
  completeness?: LeadCompleteness;
  missingFields?: LeadMissingField[];
  ai?: { conversationId: string; status: string; label: string } | null;
};

type Attachment = { id: string; caption: string | null; contentType: string; takenByName?: string | null; createdAt: string };
type InboundEmail = { id: string; fromEmail: string | null; fromName: string | null; subject: string | null; excerpt: string; createdAt: string };

export function LeadDetailDrawer({
  leadId,
  seed,
  canConvert,
  startInEdit = false,
  onClose,
  onChanged,
  onDeleted,
}: {
  leadId: string;
  seed?: LeadDetailRecord | null;
  canConvert: boolean;
  startInEdit?: boolean;
  onClose: () => void;
  onChanged?: (message?: string) => void;
  onDeleted?: () => void;
}) {
  const [lead, setLead] = useState<LeadDetailRecord | null>(seed ?? null);
  const [editing, setEditing] = useState(startInEdit);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [emails, setEmails] = useState<InboundEmail[]>([]);
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [satellite, setSatellite] = useState(process.env.NEXT_PUBLIC_DEMO_MODE === "1");
  const [design, setDesign] = useState<{ roomLabel: string | null; blendName: string; floorSystem: string; previewUrl: string | null } | null>(null);
  const companyFeatures = useCompanyFeatures();
  useEffect(() => {
    api<{ features?: { satellite?: boolean } }>("/auth/me").then((me) => { if (me.features?.satellite) setSatellite(true); }).catch(() => undefined);
  }, []);

  useEffect(() => {
    let live = true;
    setError("");
    api<{ lead: LeadDetailRecord }>(`/leads/${leadId}`)
      .then((data) => {
        if (!live) return;
        setLead({ ...data.lead, ai: data.lead.ai ?? seed?.ai ?? null });
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : "The lead didn't load.");
      });
    api<{ attachments: Attachment[] }>(`/leads/${leadId}/attachments`)
      .then((data) => { if (live) setAttachments(data.attachments); })
      .catch(() => { if (live) setAttachments([]); });
    api<{ emails: InboundEmail[] }>(`/leads/${leadId}/inbound-emails`)
      .then((data) => { if (live) setEmails(data.emails); })
      .catch(() => { if (live) setEmails([]); });
    api<{ design: { roomLabel: string | null; blendName: string; floorSystem: string; previewUrl: string | null } | null }>(`/leads/${leadId}/visualizer-design`)
      .then((data) => { if (live) setDesign(data.design); })
      .catch(() => { if (live) setDesign(null); });
    return () => { live = false; };
  }, [leadId, seed?.ai]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !drafting) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drafting, onClose]);

  async function convert(target: "estimate" | "job") {
    if (!lead) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ estimateId?: string; jobId?: string }>(`/leads/${lead.id}/convert`, { method: "POST", body: JSON.stringify({ target }) });
      if (target === "estimate" && result.estimateId) window.location.href = `/estimates/${result.estimateId}`;
      else if (target === "job" && result.jobId) window.location.href = `/jobs/${result.jobId}`;
    } catch (err) {
      setError(err instanceof Error ? err.message : "The lead didn't convert.");
      setBusy(false);
    }
  }

  async function saveLead(form: FormData) {
    if (!lead) return;
    const field = (key: string) => String(form.get(key) ?? "");
    setBusy(true);
    setError("");
    try {
      const data = await api<{ lead: LeadDetailRecord }>(`/leads/${lead.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          firstName: field("firstName"),
          lastName: field("lastName"),
          phone: field("phone"),
          email: field("email"),
          address1: field("address1"),
          city: field("city"),
          state: field("state"),
          postalCode: field("postalCode"),
          notes: field("notes"),
          value: Number(field("value") || 0),
          smsConsent: form.get("smsConsent") === "true",
          callConsent: form.get("callConsent") === "true",
          emailConsent: form.get("emailConsent") === "true",
        }),
      });
      setLead({ ...data.lead, ai: data.lead.ai ?? lead.ai ?? seed?.ai ?? null });
      setEditing(false);
      setNote(`${lead.number} saved.`);
      onChanged?.(`${lead.number} saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const name = lead ? `${lead.firstName} ${lead.lastName}`.trim() : "Lead";
  const address = lead ? formatLeadAddress(lead) : "";
  const token = getToken() ?? "";

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-ink/40" role="dialog" aria-modal="true" aria-labelledby="lead-detail-title" data-testid="lead-detail" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="flex h-full w-full max-w-lg flex-col bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase text-muted">{lead?.number ?? "Lead"}</p>
            <h2 id="lead-detail-title" className="truncate text-lg font-medium">{name || "Unnamed lead"}</h2>
            {lead ? <p className="text-[12px] text-muted">{lead.status}{lead.source ? ` · ${lead.source}` : ""}</p> : null}
          </div>
          <button type="button" className="rounded px-2 py-1 text-muted hover:bg-search" aria-label="Close lead details" onClick={onClose}>✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[12px]">
          {error ? <p className="mb-2 rounded bg-[#fdecec] px-3 py-2 text-attention" role="alert">{error}</p> : null}
          {note ? <p className="mb-2 rounded bg-tint px-3 py-2">{note}</p> : null}
          {!lead && !error ? <p className="text-muted">Loading lead…</p> : null}
          {lead && editing ? (
            <form key={lead.id} className="grid gap-2 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void saveLead(new FormData(event.currentTarget)); }}>
              <h3 className="text-sm font-medium sm:col-span-2">Edit lead {lead.number}</h3>
              <label className="grid gap-1">First name<input name="firstName" required maxLength={80} className="h-8 rounded-full border border-line px-3" defaultValue={lead.firstName} /></label>
              <label className="grid gap-1">Last name<input name="lastName" maxLength={80} className="h-8 rounded-full border border-line px-3" defaultValue={lead.lastName} /></label>
              <label className="grid gap-1">Phone<input name="phone" className="h-8 rounded-full border border-line px-3" defaultValue={lead.phone ?? ""} /></label>
              <label className="grid gap-1">Email<input name="email" type="email" className="h-8 rounded-full border border-line px-3" defaultValue={lead.email ?? ""} /></label>
              <div className="sm:col-span-2"><AddressFieldsState streetLabel="Street" initial={{ address1: lead.address1 ?? "", city: lead.city ?? "", state: lead.state ?? "", postalCode: lead.postalCode ?? "" }} /></div>
              <label className="grid gap-1">Value ($)<input name="value" type="number" min={0} step="0.01" className="h-8 rounded-full border border-line px-3" defaultValue={lead.value} /></label>
              <label className="grid gap-1 sm:col-span-2">Notes<textarea name="notes" maxLength={4000} className="min-h-14 rounded-lg border border-line p-2" defaultValue={lead.notes ?? ""} /></label>
              <label className="flex items-start gap-2 sm:col-span-2"><input type="checkbox" name="smsConsent" value="true" /> SMS consent</label>
              <label className="flex items-start gap-2 sm:col-span-2"><input type="checkbox" name="callConsent" value="true" /> Call consent (Florida telephonic sales call disclosure: named caller, calling technology, authorized number, no purchase required)</label>
              <label className="flex items-start gap-2 sm:col-span-2"><input type="checkbox" name="emailConsent" value="true" /> Email consent</label>
              <div className="flex gap-2 sm:col-span-2">
                <Button type="submit" disabled={busy}>Save lead</Button>
                <Button type="button" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
              </div>
            </form>
          ) : null}
          {lead && !editing ? (
            <div className="grid gap-3">
              <dl className="grid gap-2 sm:grid-cols-2">
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Phone</dt>
                  <dd>{lead.phone ? <a className="font-semibold text-accent" href={`tel:${lead.phone}`}>{displayPhone(lead.phone)}</a> : <span className="text-muted">No phone</span>}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Email</dt>
                  <dd>{lead.email ? <a className="break-all font-semibold text-accent" href={`mailto:${lead.email}`}>{lead.email}</a> : <span className="text-muted">No email</span>}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-[10px] font-semibold uppercase text-muted">Address</dt>
                  <dd data-testid="lead-detail-address">{address || <span className="text-muted">No address</span>}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Lead number</dt>
                  <dd>{lead.number}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Status</dt>
                  <dd>{lead.status}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Source</dt>
                  <dd>{lead.source || "No source"}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Assignee</dt>
                  <dd>{lead.assigneeName || "Unassigned"}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Estimated value</dt>
                  <dd>{money(lead.value)}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Created</dt>
                  <dd>{prettyDate(lead.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-semibold uppercase text-muted">Last activity</dt>
                  <dd>{prettyDate(lead.lastActivityAt || lead.createdAt)}</dd>
                </div>
                {lead.serviceType ? (
                  <div>
                    <dt className="text-[10px] font-semibold uppercase text-muted">Service</dt>
                    <dd>{lead.serviceType}</dd>
                  </div>
                ) : null}
              </dl>
              <div>
                <p className="text-[10px] font-semibold uppercase text-muted">Info</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <CompletenessPill completeness={lead.completeness} missingFields={lead.missingFields} />
                  {canConvert && (lead.completeness === "red" || lead.completeness === "yellow") && (lead.email || lead.phone) ? (
                    <button type="button" className="text-[11px] font-semibold text-accent" data-testid="lead-detail-draft-missing" onClick={() => setDrafting(true)}>Draft missing-info reply</button>
                  ) : null}
                </div>
              </div>
              {lead.ai ? (
                <p>
                  <Link className="font-semibold text-accent" href={`/ai-rep?c=${lead.ai.conversationId}`}>Open AI Rep conversation · {lead.ai.label}</Link>
                </p>
              ) : null}
              <div>
                <p className="text-[10px] font-semibold uppercase text-muted">Notes / project description</p>
                <p className="mt-1 whitespace-pre-wrap" data-testid="lead-detail-notes">{lead.notes || <span className="text-muted">No notes yet.</span>}</p>
              </div>
              {design ? (
                <div data-testid="lead-visualizer-design">
                  <p className="text-[10px] font-semibold uppercase text-muted">Public Floor Visualizer design</p>
                  <p className="mt-1 text-[12px]">{design.roomLabel || "Room"} · {design.blendName}</p>
                  <p className="mt-1 text-[11px] text-muted">The preview is saved with the lead photos. Use To estimate to turn this design into an estimate.</p>
                </div>
              ) : null}
              <div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-semibold uppercase text-muted">Measurements</p>
                  {satellite && companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? <button type="button" className="text-[11px] font-semibold text-accent" data-testid="lead-satellite-measure" onClick={() => setMeasuring(true)}>Measure from satellite</button> : null}
                </div>
                {companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? (
                <div className="mt-1">
                  <MeasureHistory path={`/leads/${lead.id}/measurements`} title="Lead measurements" emptyText="No measurements on this lead yet." />
                  <div className="mt-2"><SelfMeasureShare leadId={lead.id} /></div>
                </div>
                ) : null}
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase text-muted">Photos</p>
                {attachments.length === 0 ? <p className="mt-1 text-muted">No photos on this lead.</p> : (
                  <ul className="mt-2 grid grid-cols-2 gap-2">
                    {attachments.map((item) => (
                      <li key={item.id}>
                        <a href={`${API_URL}/lead-attachments/${item.id}/content?access_token=${encodeURIComponent(token)}`} target="_blank" rel="noreferrer">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img alt={item.caption || "Lead photo"} className="h-28 w-full rounded border border-line object-cover" src={`${API_URL}/lead-attachments/${item.id}/content?access_token=${encodeURIComponent(token)}`} />
                        </a>
                        <p className="mt-1 text-[11px] text-muted">{item.caption || "Photo"}{item.takenByName ? ` · ${item.takenByName}` : ""}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase text-muted">Inbound emails</p>
                {emails.length === 0 ? <p className="mt-1 text-muted">No inbound emails on this lead.</p> : (
                  <ul className="mt-1 divide-y divide-line">
                    {emails.map((email) => (
                      <li key={email.id} className="py-2">
                        <p className="font-semibold">{email.subject || "(no subject)"}</p>
                        <p className="text-[11px] text-muted">{email.fromName || email.fromEmail || "Unknown sender"} · {prettyDate(email.createdAt)}</p>
                        {email.excerpt ? <p className="mt-1 whitespace-pre-wrap text-muted">{email.excerpt}</p> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
        </div>
        {lead && !editing ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
            {canConvert ? <Button type="button" size="sm" variant="outline" data-testid="lead-detail-edit" onClick={() => setEditing(true)}>Edit</Button> : null}
            {canConvert && companyFeatureOn(companyFeatures, "aiFloorVisualizer") ? <FloorVisualizer leadId={lead.id} /> : null}
            {canConvert ? <Button type="button" size="sm" data-testid="lead-detail-estimate" disabled={busy} onClick={() => void convert("estimate")}>To estimate</Button> : null}
            {canConvert && companyFeatureOn(companyFeatures, "voiceToEstimate") ? <WalkAndTalkButton leadId={lead.id} onApplied={(estimateId) => { window.location.href = `/estimates/${estimateId}`; }} /> : null}
            {canConvert ? <Button type="button" size="sm" variant="outline" data-testid="lead-detail-job" disabled={busy} onClick={() => void convert("job")}>To job</Button> : null}
            {canConvert ? <DeleteButton kind="lead" id={lead.id} noun="lead" variant="ghost" className="h-8 px-2 text-[12px] text-attention" onDeleted={() => { onDeleted?.(); onClose(); }} /> : null}
          </div>
        ) : null}
      </aside>
      {measuring && lead && companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? (
        <SatelliteMeasure
          leadId={lead.id}
          optionId=""
          address={{ address1: lead.address1, city: lead.city, state: lead.state, postalCode: lead.postalCode }}
          lines={[]}
          items={[]}
          canApply={false}
          beforeApply={async () => true}
          onApplied={() => setMeasuring(false)}
          onClose={() => setMeasuring(false)}
        />
      ) : null}
      {drafting && lead ? (
        <MissingInfoDraftDialog
          lead={{ id: lead.id, number: lead.number, name, email: lead.email, phone: lead.phone }}
          onClose={() => setDrafting(false)}
          onSent={(message) => { setNote(message); onChanged?.(message); }}
        />
      ) : null}
    </div>
  );
}
