"use client";

import { useEffect, useState } from "react";
import { DEFAULT_MEASURE_CALC_SETTINGS, type MeasureCalcSettings } from "@serviceprolink/shared";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";

const FIELDS: { key: keyof MeasureCalcSettings; label: string; step?: string }[] = [
  { key: "wasteFactorPct", label: "Waste factor (%)" },
  { key: "baseCoatSqFtPerGal", label: "Base coat coverage (sq ft / gal)" },
  { key: "topcoatSqFtPerGal", label: "Topcoat coverage (sq ft / gal)" },
  { key: "primerSqFtPerGal", label: "Moisture barrier primer (sq ft / gal)" },
  { key: "flakeSqFtPerLb", label: "Flake coverage (sq ft / lb)" },
  { key: "flakeLbPerBox", label: "Flake box weight (lb)" },
  { key: "crewSqFtPerHour", label: "Crew pace (sq ft / hour)" },
  { key: "crewSize", label: "Crew size" },
  { key: "hoursPerCrewDay", label: "Hours per crew day" },
];

/** Settings > Company: waste, coating coverage, flake pack, and crew pace for Apply to Estimate. */
export function MeasureSettingsCard({ canEdit }: { canEdit: boolean }) {
  const [settings, setSettings] = useState<MeasureCalcSettings>(DEFAULT_MEASURE_CALC_SETTINGS);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<{ settings: MeasureCalcSettings }>("/settings/measure").then((data) => setSettings(data.settings)).catch(() => undefined);
  }, []);
  return (
    <section className="rounded-xl border border-line bg-white p-4" data-testid="measure-settings">
      <h2 className="text-lg">Measuring, materials, and crew</h2>
      <p className="mt-1 text-[13px] text-muted">Used when SPL Field turns a satellite, AR, or typed measurement into gallons, flake, and crew time. Defaults match common polyurea / epoxy concrete coating rates.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {FIELDS.map((field) => (
          <div key={field.key}>
            <Label htmlFor={`measure-${field.key}`}>{field.label}</Label>
            <Input
              id={`measure-${field.key}`}
              inputMode="decimal"
              disabled={!canEdit}
              value={String(settings[field.key] ?? "")}
              onChange={(event) => setSettings({ ...settings, [field.key]: event.target.value as unknown as number })}
            />
          </div>
        ))}
      </div>
      <label className="mt-3 flex items-center gap-2 text-[13px]">
        <input type="checkbox" disabled={!canEdit} checked={settings.includePrimerDefault} onChange={(event) => setSettings({ ...settings, includePrimerDefault: event.target.checked })} />
        Include moisture barrier primer by default
      </label>
      {canEdit ? (
        <Button
          type="button"
          className="mt-3"
          disabled={saving}
          data-testid="save-measure-settings"
          onClick={() => {
            setSaving(true);
            void api<{ settings: MeasureCalcSettings }>("/settings/measure", { method: "PATCH", body: JSON.stringify(settings) })
              .then((data) => { setSettings(data.settings); setMessage("Measurement settings saved."); })
              .catch((err: Error) => setMessage(err.message))
              .finally(() => setSaving(false));
          }}
        >
          Save measurement settings
        </Button>
      ) : null}
      {message ? <p className="mt-2 text-[12px] text-muted">{message}</p> : null}
    </section>
  );
}
