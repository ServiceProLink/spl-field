"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

type Option = { id: string; name: string; description: string | null; recommended?: boolean; highlights?: string[] };

export function EstimatePackagesPanel({
  estimateId,
  packageMode,
  offerFlakePicker,
  options,
  canEdit,
  onSaved,
  showPackages = true,
  showFlakePicker = true,
}: {
  estimateId: string;
  packageMode?: string;
  offerFlakePicker?: boolean;
  options: Option[];
  canEdit: boolean;
  onSaved: () => void;
  showPackages?: boolean;
  showFlakePicker?: boolean;
}) {
  const current = options.find((option) => option.recommended) ?? options[0];
  const [highlights, setHighlights] = useState((current?.highlights ?? []).join("\n"));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function patch(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setNote("");
    try {
      await api(`/estimates/${estimateId}`, { method: "PATCH", body: JSON.stringify(body) });
      setNote(done);
      onSaved();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-3 rounded-lg border border-line bg-paper p-3 text-[12px]" data-testid="estimate-packages">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Customer choices</h3>
        <p className="text-[11px] text-muted">Single-option estimates stay as they are. Packages, add-ons, and flake colors show on the public estimate.</p>
      </div>
      {canEdit ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {showPackages ? (
            <Button type="button" size="sm" disabled={busy} data-testid="enable-tiers" onClick={() => void patch({ enableTiers: true }, "Good / Better / Best packages are on. Edit each package's lines and prices.")}>
              {packageMode === "tiers" ? "Reset Good / Better / Best" : "Offer Good / Better / Best"}
            </Button>
          ) : null}
          {showFlakePicker ? (
            <label className="flex items-center gap-2 text-[12px]">
              <input
                type="checkbox"
                data-testid="offer-flake-picker"
                checked={Boolean(offerFlakePicker)}
                disabled={busy}
                onChange={(event) => void patch({ offerFlakePicker: event.target.checked }, event.target.checked ? "The customer will pick a flake color before approving." : "Flake color picker is off.")}
              />
              Let the homeowner pick a flake color
            </label>
          ) : null}
        </div>
      ) : null}
      {showPackages && options.length > 1 ? (
        <div className="mt-3 grid gap-2">
          <p className="text-[11px] font-medium">Recommended package</p>
          <div className="flex flex-wrap gap-2">
            {options.map((option) => (
              <button
                key={option.id}
                type="button"
                disabled={!canEdit || busy}
                className={`rounded-full px-3 py-1 text-[11px] ${option.recommended ? "bg-accent text-white" : "bg-white border border-line"}`}
                onClick={() => void patch({ recommendedOptionId: option.id }, `${option.name} is marked recommended.`)}
              >
                {option.name}{option.recommended ? " · Recommended" : ""}
              </button>
            ))}
          </div>
          {current ? (
            <label className="block text-[11px] font-medium">
              Feature bullets for the selected recommended package ({current.name})
              <textarea
                className="mt-1 min-h-20 w-full rounded border border-line bg-white p-2 text-[12px]"
                value={highlights}
                disabled={!canEdit}
                onChange={(event) => setHighlights(event.target.value)}
                placeholder="One feature per line"
              />
            </label>
          ) : null}
          {canEdit && current ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void patch({ optionHighlights: { id: current.id, highlights: highlights.split("\n") } }, "Package features saved.")}>
              Save feature bullets
            </Button>
          ) : null}
        </div>
      ) : null}
      {note ? <p className="mt-2 text-[11px]" role="status">{note}</p> : null}
    </section>
  );
}
