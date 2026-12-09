"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";

type Item = {
  key: string;
  label: string;
  instructions: string;
  requirePhoto: boolean | number;
  requireReading: boolean | number;
  readingLabel?: string | null;
  readingUnit?: string | null;
};

type Template = { id: string; name: string; isDefault: boolean; items: Item[] };

export default function ChecklistsPage() {
  const [template, setTemplate] = useState<Template | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  // Only the office can edit (the API refuses crew); crew see the list read-only (QA R20).
  const [canEdit, setCanEdit] = useState(true);

  useEffect(() => {
    api<{ features?: { office?: boolean } }>("/auth/me").then((me) => setCanEdit(me.features?.office !== false)).catch(() => undefined);
  }, []);

  useEffect(() => {
    api<{ templates: Template[] }>("/checklist-templates")
      .then((data) => setTemplate(data.templates.find((item) => item.isDefault) ?? data.templates[0] ?? null))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Checklist didn't load."));
  }, []);

  function update(index: number, patch: Partial<Item>) {
    if (!template) return;
    const items = template.items.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item));
    setTemplate({ ...template, items });
  }

  async function save() {
    if (!template) return;
    setSaved("");
    try {
      await api(`/checklist-templates/${template.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: template.name,
          items: template.items.map((item) => ({
            ...item,
            requirePhoto: Boolean(item.requirePhoto),
            requireReading: Boolean(item.requireReading),
          })),
        }),
      });
      setSaved("Saved. Jobs already on the board keep the checklist they started with.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    }
  }

  if (error && !template) return <p className="text-sm text-attention">{error}</p>;
  if (!template) return <p className="text-sm text-muted">Loading the coating checklist…</p>;

  return (
    <div className="max-w-3xl">
      <h1 className="display text-4xl">Checklist</h1>
      <p className="mt-1 text-sm text-muted">The default 10-step floor coating list. The office can edit the wording, photos, and readings. New jobs pick up the change.</p>
      {!canEdit ? <p className="mt-3 rounded border border-line bg-white px-3 py-2 text-[12px]" role="note">View only. Ask the office to change the checklist.</p> : null}
      <fieldset disabled={!canEdit} className="contents">
      <div className="mt-4">
        <Input value={template.name} onChange={(event) => setTemplate({ ...template, name: event.target.value })} />
      </div>
      <ol className="mt-4 space-y-3">
        {template.items.map((item, index) => (
          <li key={`${item.key}-${index}`} className="rounded-xl border border-line bg-panel p-4">
            <div className="flex gap-3">
              <span className="display text-2xl text-accent">{index + 1}</span>
              <div className="min-w-0 flex-1 space-y-2">
                <Input value={item.label} onChange={(event) => update(index, { label: event.target.value })} />
                <Textarea value={item.instructions} onChange={(event) => update(index, { instructions: event.target.value })} />
                <div className="flex flex-wrap gap-4 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={Boolean(item.requirePhoto)} onChange={(event) => update(index, { requirePhoto: event.target.checked })} />
                    Photo required
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={Boolean(item.requireReading)} onChange={(event) => update(index, { requireReading: event.target.checked })} />
                    Reading required
                  </label>
                  {canEdit ? <button className="text-attention" type="button" onClick={() => setTemplate({ ...template, items: template.items.filter((_, itemIndex) => itemIndex !== index) })}>
                    Remove
                  </button> : null}
                </div>
              </div>
            </div>
          </li>
        ))}
      </ol>
      </fieldset>
      {canEdit ? <div className="mt-4 flex flex-wrap gap-2">
        <Button
          variant="outline"
          type="button"
          onClick={() =>
            setTemplate({
              ...template,
              items: [...template.items, { key: `step_${template.items.length + 1}`, label: "New step", instructions: "", requirePhoto: false, requireReading: false }],
            })
          }
        >
          Add step
        </Button>
        <Button type="button" onClick={() => void save()}>
          Save checklist
        </Button>
      </div> : null}
      {saved ? <p className="mt-3 text-sm text-complete">{saved}</p> : null}
      {error ? <p className="mt-3 text-sm text-attention">{error}</p> : null}
    </div>
  );
}
