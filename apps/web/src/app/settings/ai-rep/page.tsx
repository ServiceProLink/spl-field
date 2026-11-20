"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

type Settings = {
  enabled: boolean;
  tone: "friendly" | "professional" | "brief";
  agentName: string;
  hoursMode: "always" | "business_hours";
  serviceArea: string[];
  services: string[];
  booking: { weekdays: number[]; startHour: number; endHour: number; slotMinutes: number; minNoticeHours: number; maxDays: number; slotsToOffer: number };
  channels: Record<string, boolean>;
  minSqft: number;
  estimatorUserId: string | null;
  reviewAfterComplete: boolean;
};
type Overview = { available: boolean; settings: Settings; team: { id: string; name: string; role: string }[]; nextSlots: { label: string }[]; provider: { note: string } };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CHANNELS: [string, string][] = [["text", "Text (SMS)"], ["email", "Email"], ["chat", "Website chat"], ["dm", "Facebook / Instagram DM"], ["call", "Phone (answers missed calls)"]];
const hour = (value: number) => `${value % 12 || 12}:00 ${value < 12 ? "AM" : "PM"}`;

export default function AiRepSettingsPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [area, setArea] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<Overview>("/ai/rep")
      .then((value) => {
        setData(value);
        setDraft(value.settings);
        setArea(value.settings.serviceArea.join(", "));
      })
      .catch((err) => setMessage(err instanceof Error ? err.message : "Didn't load."));
  }, []);

  async function save(patch?: Partial<Settings>) {
    if (!draft) return;
    const body = { ...draft, ...patch, serviceArea: area.split(/[,\n]/).map((item) => item.trim()).filter(Boolean) };
    try {
      const value = await api<Overview>("/ai/rep/settings", { method: "PATCH", body: JSON.stringify(body) });
      setData(value);
      setDraft(value.settings);
      setArea(value.settings.serviceArea.join(", "));
      setMessage("Saved for this company only.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't save.");
    }
  }

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => draft && setDraft({ ...draft, [key]: value });

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="space-y-3">
        <div>
          <h1 className="text-2xl font-medium">AI rep</h1>
          <p className="text-xs text-muted">Per-company rules for the AI rep that answers and books new leads.</p>
        </div>
        {!data || !draft ? <p className="text-xs text-muted">{message || "Loading…"}</p> : !data.available ? <p className="text-xs text-muted">The AI rep is not turned on for this install (Phase 2).</p> : (
          <>
            <section className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-white p-4 text-[12px]">
              <div>
                <p className="text-sm font-medium">{draft.enabled ? "On: answering new leads" : "Off"}</p>
                <p className="text-[11px] text-muted">New leads get a reply within seconds. The office can take over any conversation. {data.provider.note}</p>
              </div>
              <Button type="button" variant={draft.enabled ? "outline" : "default"} onClick={() => void save({ enabled: !draft.enabled })}>{draft.enabled ? "Turn off" : "Turn on"}</Button>
            </section>

            <section className="grid gap-3 rounded-lg border border-line bg-white p-4 text-[12px] sm:grid-cols-2">
              <label className="grid gap-1">Name the AI uses
                <input className="h-8 rounded border border-line px-2" value={draft.agentName} onChange={(event) => set("agentName", event.target.value)} />
              </label>
              <label className="grid gap-1">Tone
                <select className="h-8 rounded border border-line px-2" value={draft.tone} onChange={(event) => set("tone", event.target.value as Settings["tone"])}>
                  <option value="friendly">Friendly</option>
                  <option value="professional">Professional</option>
                  <option value="brief">Brief</option>
                </select>
              </label>
              <label className="grid gap-1">Hours
                <select className="h-8 rounded border border-line px-2" value={draft.hoursMode} onChange={(event) => set("hoursMode", event.target.value as Settings["hoursMode"])}>
                  <option value="always">Answer and book 24/7</option>
                  <option value="business_hours">After hours: acknowledge only, office follows up</option>
                </select>
              </label>
              <label className="grid gap-1">Estimates booked with
                <select className="h-8 rounded border border-line px-2" value={draft.estimatorUserId ?? ""} onChange={(event) => set("estimatorUserId", event.target.value || null)}>
                  {data.team.map((person) => <option key={person.id} value={person.id}>{person.name} ({person.role})</option>)}
                </select>
              </label>
              <label className="grid gap-1 sm:col-span-2">Service area (cities and ZIP codes, comma separated). Leads outside it go to the office.
                <textarea className="min-h-16 rounded border border-line p-2" value={area} onChange={(event) => setArea(event.target.value)} />
              </label>
              <label className="grid gap-1">Smallest job (sq ft, 0 = no minimum)
                <input className="h-8 rounded border border-line px-2" type="number" min={0} value={draft.minSqft} onChange={(event) => set("minSqft", Number(event.target.value))} />
              </label>
              <label className="flex items-center gap-2 pt-5">
                <input type="checkbox" checked={draft.reviewAfterComplete} onChange={(event) => set("reviewAfterComplete", event.target.checked)} />
                Queue a review request when the job is complete
              </label>
            </section>

            <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
              <h2 className="text-sm font-medium">Booking window</h2>
              <div className="mt-2 flex flex-wrap gap-1">
                {DAYS.map((label, index) => (
                  <button key={label} type="button" className={`rounded-full border px-3 py-1 text-[11px] ${draft.booking.weekdays.includes(index) ? "border-accent bg-tint font-semibold" : "border-line"}`}
                    onClick={() => set("booking", { ...draft.booking, weekdays: draft.booking.weekdays.includes(index) ? draft.booking.weekdays.filter((day) => day !== index) : [...draft.booking.weekdays, index].sort() })}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-4">
                <label className="grid gap-1">First visit
                  <select className="h-8 rounded border border-line px-2" value={draft.booking.startHour} onChange={(event) => set("booking", { ...draft.booking, startHour: Number(event.target.value) })}>
                    {Array.from({ length: 12 }, (_, index) => index + 6).map((value) => <option key={value} value={value}>{hour(value)}</option>)}
                  </select>
                </label>
                <label className="grid gap-1">Done by
                  <select className="h-8 rounded border border-line px-2" value={draft.booking.endHour} onChange={(event) => set("booking", { ...draft.booking, endHour: Number(event.target.value) })}>
                    {Array.from({ length: 12 }, (_, index) => index + 9).map((value) => <option key={value} value={value}>{hour(value)}</option>)}
                  </select>
                </label>
                <label className="grid gap-1">Visit length (min)
                  <input className="h-8 rounded border border-line px-2" type="number" min={30} step={15} value={draft.booking.slotMinutes} onChange={(event) => set("booking", { ...draft.booking, slotMinutes: Number(event.target.value) })} />
                </label>
                <label className="grid gap-1">Notice (hours)
                  <input className="h-8 rounded border border-line px-2" type="number" min={0} value={draft.booking.minNoticeHours} onChange={(event) => set("booking", { ...draft.booking, minNoticeHours: Number(event.target.value) })} />
                </label>
              </div>
              <p className="mt-2 text-[11px] text-muted">Next times the AI would offer: {data.nextSlots.map((slot) => slot.label).join(" · ") || "none open"}. It skips anything already on the estimator&apos;s calendar.</p>
            </section>

            <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
              <h2 className="text-sm font-medium">Channels</h2>
              <div className="mt-2 grid gap-1 sm:grid-cols-2">
                {CHANNELS.map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2">
                    <input type="checkbox" checked={draft.channels[key] !== false} onChange={(event) => set("channels", { ...draft.channels, [key]: event.target.checked })} />
                    {label}
                  </label>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-muted">Texts carry the STOP footer. A STOP reply ends the conversation and opts the customer out. Live sending is not wired yet: every message is held in the outbox.</p>
            </section>

            <div className="flex items-center gap-3">
              <Button type="button" onClick={() => void save()}>Save rules</Button>
              {message ? <span className="text-xs text-muted">{message}</span> : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
