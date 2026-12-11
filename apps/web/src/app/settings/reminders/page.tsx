"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingsNav } from "@/components/settings-nav";
import { ApiError, api } from "@/lib/api";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";

type Setting = { key: string; label: string; kind: string; daysBefore: number; sendLocalTime: string; text: { enabled: boolean; body: string }; email: { enabled: boolean; subject: string; body: string } };
type Upcoming = { kind: string; refId: string; number: string; customer: string; appointmentStart: string; reminderKey: string; label: string; sendAt: string; channels: string[]; status: string };
type Recent = { id: string; kind: string; refId: string; number: string; label: string; channel: string; status: string; body: string | null; to: string | null; error: string | null; createdAt: string; senderName: string | null };
type Overview = { timeZone: string; quietHours: { start: number; end: number }; settings: Setting[]; upcoming: Upcoming[]; recent: Recent[]; ghlMode: string; demo: boolean };

const when = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: companyTz(), weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const STATUS: Record<string, string> = { sent: "Texted", queued: "Queued", recorded: "Recorded in Outbox", blocked: "Not sent", skipped: "Skipped", failed: "Failed", draft: "Draft", sending: "Sending" };

export default function RemindersPage() {
  const tz = useCompanyTimeZone(); // the company's own zone (Central during the first paint, then the real one)
  const [data, setData] = useState<Overview | null>(null);
  const [times, setTimes] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function apply(next: Overview) {
    setData(next);
    setTimes(Object.fromEntries(next.settings.map((item) => [item.key, item.sendLocalTime])));
  }
  function load() {
    api<Overview>("/settings/reminders").then(apply).catch((err) => setError(err instanceof ApiError ? err.message : "Reminders didn't load."));
  }
  useEffect(load, []);

  async function toggle(key: string, channel: "text" | "email", enabled: boolean) {
    setError("");
    try {
      await api(`/settings/notifications/${key}/${channel}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
      setMessage(`${channel === "text" ? "Text" : "Email"} reminder turned ${enabled ? "on" : "off"}.`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    }
  }

  async function saveTime(key: string) {
    setError("");
    try {
      for (const channel of ["text", "email"]) {
        await api(`/settings/notifications/${key}/${channel}`, { method: "PATCH", body: JSON.stringify({ config: { sendLocalTime: times[key] } }) });
      }
      setMessage(`Send time saved: ${clock(times[key])} ${zoneLabel(tz)}.`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That time didn't save.");
    }
  }

  async function runNow() {
    setBusy(true);
    setError("");
    try {
      const result = await api<Overview & { result: { sent: number; skipped: number; checked: number } }>("/settings/reminders/run", { method: "POST" });
      apply(result);
      setMessage(`Checked ${result.result.checked} appointment${result.result.checked === 1 ? "" : "s"}: ${result.result.sent} reminder${result.result.sent === 1 ? "" : "s"} sent, ${result.result.skipped} skipped. Only reminders that are due right now go out.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The reminder check didn't run.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="text-2xl font-medium">Appointment reminders</h1>
        <p className="text-xs text-muted">
          Automatic texts to the customer. Nobody has to press anything. Each reminder goes once per appointment. Texts only go out between {data ? clock(`${data.quietHours.start}:00`) : "7:00 AM"} and {data ? clock(`${data.quietHours.end}:00`) : "8:00 PM"} {zoneLabel(tz)}, never with prices. The &quot;On my way&quot; text is a button on the estimate and the job.
        </p>
        {data?.demo ? <p className="mt-2 rounded border border-line bg-tint px-3 py-2 text-[12px]" data-testid="reminders-demo-note">Demo: reminders run every minute against a GoHighLevel test double, so no real text leaves the app. To try one now, set a send time a minute or two ago and press Check now.</p> : null}
        {error ? <p className="mt-2 text-[12px] text-attention" role="alert">{error}</p> : null}
        {message ? <p className="mt-2 text-[12px]" data-testid="reminders-message">{message}</p> : null}

        <section className="mt-4 rounded-lg border border-line bg-white" data-testid="reminder-settings">
          <h2 className="border-b border-line px-3 py-2 text-sm font-medium">When they go out</h2>
          {(data?.settings ?? []).map((item) => (
            <div key={item.key} className="grid gap-2 border-b border-line px-3 py-3 text-[12px] last:border-0 md:grid-cols-[200px_1fr]">
              <div>
                <p className="font-medium">{item.label}</p>
                <p className="text-[11px] text-muted">{item.daysBefore ? "The evening before" : "The morning of"} · {clock(item.sendLocalTime)} {zoneLabel(tz)}</p>
                <div className="mt-2 flex items-center gap-2">
                  <input aria-label={`${item.label} send time`} type="time" className="h-8 rounded border border-line px-2" value={times[item.key] ?? item.sendLocalTime} onChange={(event) => setTimes({ ...times, [item.key]: event.target.value })} />
                  <Button type="button" size="sm" variant="outline" disabled={!times[item.key] || times[item.key] === item.sendLocalTime} onClick={() => void saveTime(item.key)}>Save time</Button>
                </div>
              </div>
              <div className="min-w-0 space-y-2">
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={item.text.enabled} onChange={(event) => void toggle(item.key, "text", event.target.checked)} aria-label={`${item.label} text`} />
                  <span><span className="font-medium">Text</span> <span className="text-muted">— {item.text.body}</span></span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={item.email.enabled} onChange={(event) => void toggle(item.key, "email", event.target.checked)} aria-label={`${item.label} email`} />
                  <span><span className="font-medium">Email</span> <span className="text-muted">— sent through your GoHighLevel account to the customer&apos;s email on file (needs GoHighLevel connected and sending turned on). Subject: {item.email.subject}</span></span>
                </label>
              </div>
            </div>
          ))}
          <p className="px-3 py-2 text-[11px] text-muted">Edit the wording in <Link className="text-accent" href="/settings/notifications">Notifications</Link>. Variables: {"{Customer First Name}"} {"{Company Name}"} {"{Appointment Date}"} {"{Arrival Window}"} {"{Service Address}"} {"{Company Phone}"} {"{Technician First Name}"}.</p>
        </section>

        <section className="mt-4 rounded-lg border border-line bg-white" data-testid="reminder-upcoming">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <h2 className="text-sm font-medium">Coming up (next few days)</h2>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void runNow()} data-testid="reminders-run">{busy ? "Checking…" : "Check now"}</Button>
          </div>
          {data && !data.upcoming.length ? <p className="px-3 py-3 text-[12px] text-muted">No reminders planned. Schedule an estimate visit or a job for tomorrow and it shows up here.</p> : null}
          <ul>
            {(data?.upcoming ?? []).map((item) => (
              <li key={`${item.reminderKey}-${item.refId}`} className="grid gap-1 border-b border-line px-3 py-2 text-[12px] last:border-0 sm:grid-cols-[170px_1fr_120px]">
                <span className="font-medium">{when(item.sendAt)}</span>
                <span><Link className="text-accent" href={`/${item.kind === "estimate" ? "estimates" : "jobs"}/${item.refId}`}>{item.number}</Link> · {item.customer} · {item.label} · appointment {when(item.appointmentStart)}</span>
                <span className="text-muted">{item.status === "off" ? "Off" : item.status === "due now" ? "Due now" : `Planned (${item.channels.join(" + ")})`}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-4 rounded-lg border border-line bg-white" data-testid="reminder-recent">
          <h2 className="border-b border-line px-3 py-2 text-sm font-medium">Recently sent (reminders and On my way)</h2>
          {data && !data.recent.length ? <p className="px-3 py-3 text-[12px] text-muted">Nothing yet.</p> : null}
          <ul>
            {(data?.recent ?? []).map((item) => (
              <li key={item.id} className="border-b border-line px-3 py-2 text-[12px] last:border-0">
                <p>
                  <span className="font-medium">{when(item.createdAt)}</span> · <Link className="text-accent" href={`/${item.kind === "estimate" ? "estimates" : "jobs"}/${item.refId}`}>{item.number}</Link> · {item.label} · {item.channel}
                  {item.senderName ? ` · by ${item.senderName}` : ""} · <span className={item.status === "sent" || item.status === "queued" || item.status === "recorded" ? "text-accent" : "text-attention"}>{STATUS[item.status] ?? item.status}</span>
                  {item.error ? <span className="text-muted"> ({item.error})</span> : null}
                </p>
                {item.body ? <p className="mt-1 whitespace-pre-wrap text-[11px] text-muted">{item.body}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
