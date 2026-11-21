"use client";

import { GHL_CUSTOM_FIELDS } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";

type Settings = {
  ghlMode: string;
  locationId: string;
  pipelineName: string;
  pipelineId: string;
  jobScheduledStageName: string;
  jobScheduledStageId: string;
  inProgressStageName: string;
  inProgressStageId: string;
  inProgressConfigured: boolean;
  jobCompletedStageName: string;
  jobCompletedStageId: string;
  smsFromNumber: string;
  timezone: string;
  quietStartHour: number;
  quietEndHour: number;
  customFieldIds: { contact: Record<string, string>; opportunity: Record<string, string> };
};

type Entry = { id: string; jobId: string | null; direction: string; action: string; status: string; createdAt: string; detail: unknown };

export default function SyncPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  async function load() {
    try {
      const [settingsRes, logRes] = await Promise.all([api<Settings>("/settings"), api<{ entries: Entry[] }>("/sync-log")]);
      setSettings(settingsRes);
      setEntries(logRes.entries);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sync settings didn't load.");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function save() {
    if (!settings) return;
    setSaved("");
    try {
      await api("/settings", {
        method: "PATCH",
        body: JSON.stringify({ inProgressStageId: settings.inProgressStageId, customFieldIds: settings.customFieldIds }),
      });
      setSaved("Saved. This does not create stages or fields in GoHighLevel.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    }
  }

  if (!settings && error) return <p className="text-sm text-attention">{error}</p>;
  if (!settings) return <p className="text-sm text-muted">Loading GoHighLevel settings…</p>;

  return (
    <div className="max-w-4xl">
      <h1 className="display text-4xl">GoHighLevel</h1>
      <p className="mt-1 text-sm text-muted">
        {settings.ghlMode === "live" ? "Live mode is on. Texts and stage moves hit this company's own GoHighLevel location." : "Mock mode is on. Nothing here texts a customer or edits GoHighLevel."}
      </p>
      <dl className="mt-4 grid gap-3 rounded-xl border border-line bg-panel p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold uppercase text-muted">Location</dt>
          <dd>{settings.locationId}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase text-muted">Pipeline</dt>
          <dd>
            {settings.pipelineName} · {settings.pipelineId}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase text-muted">{settings.jobScheduledStageName}</dt>
          <dd className="break-all">{settings.jobScheduledStageId}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase text-muted">{settings.jobCompletedStageName}</dt>
          <dd className="break-all">{settings.jobCompletedStageId}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase text-muted">Texts from</dt>
          <dd>{settings.smsFromNumber}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase text-muted">Automated window</dt>
          <dd>
            {settings.quietStartHour}:00–{settings.quietEndHour}:00 {settings.timezone}
          </dd>
        </div>
      </dl>

      <section className="mt-6 rounded-xl border border-line bg-panel p-4">
        <h2 className="display text-2xl">In Progress stage</h2>
        <p className="mt-1 text-sm text-muted">
          The stage is named In Progress on Field Management. If the id is blank, startup and the lookup button read it from the pipeline. This screen does not create the stage.
        </p>
        <div className="mt-3">
          <Label htmlFor="stage">Stage id</Label>
          <Input id="stage" value={settings.inProgressStageId} placeholder="Filled by lookup, or paste an id" onChange={(event) => setSettings({ ...settings, inProgressStageId: event.target.value })} />
        </div>
        {!settings.inProgressConfigured ? <p className="mt-2 text-sm text-attention">Not configured. Jobs can still start in the app. The deal stays on Job Scheduled until this id is saved.</p> : <p className="mt-2 text-sm text-complete">Configured. Starting a job will move the deal.</p>}
        <h3 className="mt-5 text-sm font-semibold">Field App ids</h3>
        <p className="text-xs text-muted">Contact and opportunity use the same snake_case key and different ids. Blank ids are filled from the custom-fields API on lookup. Mock mode has no real ids to find.</p>
        <div className="mt-3 space-y-3">
          {GHL_CUSTOM_FIELDS.map((field) => (
            <div key={field.key} className="grid gap-2 sm:grid-cols-[minmax(0,1.1fr)_1fr_1fr] sm:items-end">
              <div>
                <p className="text-sm font-semibold">{field.name}</p>
                <p className="text-xs text-muted">{field.key} · {field.dataType === "NUMERICAL" ? "Number" : "Single line text"}</p>
              </div>
              <div>
                <Label htmlFor={`${field.key}-contact`}>Contact id</Label>
                <Input
                  id={`${field.key}-contact`}
                  value={settings.customFieldIds.contact?.[field.key] ?? ""}
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      customFieldIds: { ...settings.customFieldIds, contact: { ...settings.customFieldIds.contact, [field.key]: event.target.value } },
                    })
                  }
                />
              </div>
              <div>
                <Label htmlFor={`${field.key}-opportunity`}>Opportunity id</Label>
                <Input
                  id={`${field.key}-opportunity`}
                  value={settings.customFieldIds.opportunity?.[field.key] ?? ""}
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      customFieldIds: { ...settings.customFieldIds, opportunity: { ...settings.customFieldIds.opportunity, [field.key]: event.target.value } },
                    })
                  }
                />
              </div>
            </div>
          ))}
        </div>
        <Button
          className="mt-4"
          type="button"
          variant="outline"
          onClick={() => {
            setSaved("");
            void api<{ lookup?: { notice?: string } }>("/settings/ghl-lookup", { method: "POST" })
              .then(async (result) => {
                setSaved(result.lookup?.notice || "Lookup finished. Nothing was created in GoHighLevel.");
                await load();
              })
              .catch((err) => setError(err instanceof Error ? err.message : "Lookup failed."));
          }}
        >
          Look up stage and field ids
        </Button>
        <Button className="mt-4" type="button" onClick={() => void save()}>
          Save GHL settings
        </Button>
        {saved ? <p className="mt-2 text-sm text-complete">{saved}</p> : null}
        {error ? <p className="mt-2 text-sm text-attention">{error}</p> : null}
      </section>

      <section className="mt-6">
        <h2 className="display text-2xl">Sync log</h2>
        {entries.length === 0 ? <p className="mt-2 text-sm text-muted">No sync activity yet.</p> : null}
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-panel">
          {entries.map((entry) => (
            <li key={entry.id} className="px-4 py-3 text-sm">
              <p>
                <span className="font-semibold">{entry.status}</span> · {entry.direction} · {entry.action}
              </p>
              <p className="text-xs text-muted">{new Date(entry.createdAt).toLocaleString()} {entry.jobId ? `· ${entry.jobId}` : ""}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
