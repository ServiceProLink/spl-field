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
  required?: boolean;
  type?: string;
  options?: string[];
  section?: string | null;
};

type Template = { id: string; name: string; jobType?: string | null; isDefault: boolean; items: Item[] };
type Payload = { templates: Template[]; checklistRequired: boolean; canEdit: boolean; canEditRequirement: boolean };

export default function ChecklistsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Template>>({});
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [applyOpen, setApplyOpen] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Payload>("/checklist-templates")
      .then((next) => {
        setData(next);
        const first = next.templates.find((item) => item.isDefault) ?? next.templates[0];
        setTemplateId(first?.id ?? null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Checklist didn't load."));
  }, []);

  const stored = data?.templates.find((item) => item.id === templateId) ?? null;
  const template = templateId ? (drafts[templateId] ?? stored) : null;
  const canEdit = data?.canEdit ?? false;
  const canSwitch = data?.canEditRequirement ?? false;

  function setTemplate(next: Template) {
    setDrafts((current) => ({ ...current, [next.id]: next }));
    setSaved("");
  }

  function update(index: number, patch: Partial<Item>) {
    if (!template) return;
    setTemplate({ ...template, items: template.items.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)) });
  }

  function move(index: number, by: -1 | 1) {
    if (!template) return;
    const items = [...template.items];
    const target = index + by;
    if (target < 0 || target >= items.length) return;
    [items[index], items[target]] = [items[target]!, items[index]!];
    setTemplate({ ...template, items });
  }

  function addStep() {
    if (!template) return;
    const key = `step_${crypto.randomUUID().slice(0, 6)}`;
    setTemplate({ ...template, items: [...template.items, { key, label: "New step", instructions: "", requirePhoto: false, requireReading: false, required: true }] });
  }

  async function toggleRequired() {
    if (!data) return;
    setBusy(true);
    setError("");
    try {
      const next = !data.checklistRequired;
      await api("/settings/features", { method: "PATCH", body: JSON.stringify({ features: { required_checklists: next } }) });
      setData({ ...data, checklistRequired: next });
      setSaved(next ? "Techs must finish the required steps before a job can be completed." : "The checklist is now optional for techs. They can complete a job without finishing it.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change that.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!template) return;
    setSaved("");
    setError("");
    setBusy(true);
    try {
      const result = await api<{ note?: string }>(`/checklist-templates/${template.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: template.name,
          applyToOpenJobs: applyOpen,
          items: template.items.map((item) => ({ ...item, requirePhoto: Boolean(item.requirePhoto), requireReading: Boolean(item.requireReading), required: item.required !== false })),
        }),
      });
      const fresh = await api<Payload>("/checklist-templates");
      setData(fresh);
      setDrafts((current) => {
        const copy = { ...current };
        delete copy[template.id];
        return copy;
      });
      setSaved(result.note ?? "Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) return <p className="text-sm text-attention">{error}</p>;
  if (!data || !template) return <p className="text-sm text-muted">Loading the checklist…</p>;

  const dirty = Boolean(templateId && drafts[templateId]);

  return (
    <div className="max-w-3xl">
      <h1 className="display text-4xl">Job checklist</h1>
      <p className="mt-1 text-sm text-muted">The steps techs follow on every job. Add, rename, reorder or remove steps, and choose whether techs have to finish them.</p>

      <section className="mt-4 flex items-start justify-between gap-4 rounded-xl border border-line bg-white p-4" data-testid="checklist-switch-card">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Techs must finish the checklist</p>
          <p className="mt-1 text-xs text-muted">
            {data.checklistRequired
              ? "On: a tech can't complete a job until every required step is done."
              : "Off: the checklist is optional. Techs still see it and can use it, but they can complete a job with steps left."}
          </p>
          {!canSwitch ? <p className="mt-1 text-xs text-muted">Only the owner can change this.</p> : null}
        </div>
        {canSwitch ? (
          <button
            type="button"
            role="switch"
            aria-checked={data.checklistRequired}
            aria-label="Techs must finish the checklist"
            data-testid="checklist-required-switch"
            disabled={busy}
            onClick={() => void toggleRequired()}
            className={`relative h-6 w-11 shrink-0 rounded-full transition ${data.checklistRequired ? "bg-accent" : "bg-line"} disabled:opacity-60`}
          >
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${data.checklistRequired ? "left-[22px]" : "left-0.5"}`} />
          </button>
        ) : (
          <span className="shrink-0 rounded-full bg-tint px-3 py-1 text-xs font-semibold">{data.checklistRequired ? "Required" : "Optional"}</span>
        )}
      </section>

      {!canEdit ? <p className="mt-3 rounded border border-line bg-white px-3 py-2 text-[12px]" role="note">View only. Ask the owner to change the checklist.</p> : null}

      {data.templates.length > 1 ? (
        <label className="mt-4 block text-sm font-semibold">
          Checklist
          <select className="mt-1 block w-full rounded-lg border border-line bg-white px-3 py-2 text-sm font-normal" value={templateId ?? ""} onChange={(event) => { setTemplateId(event.target.value); setSaved(""); }}>
            {data.templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}{item.isDefault ? " (default)" : item.jobType ? ` (${item.jobType.replaceAll("_", " ")} jobs)` : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <fieldset disabled={!canEdit} className="contents">
        <div className="mt-4">
          <Input aria-label="Checklist name" value={template.name} onChange={(event) => setTemplate({ ...template, name: event.target.value })} />
        </div>
        <ol className="mt-4 space-y-3">
          {template.items.map((item, index) => (
            <li key={`${item.key}-${index}`} className="rounded-xl border border-line bg-panel p-4" data-testid="checklist-step">
              <div className="flex gap-3">
                <div className="flex flex-col items-center gap-1">
                  <span className="display text-2xl text-accent">{index + 1}</span>
                  {canEdit ? (
                    <>
                      <button type="button" className="rounded border border-line px-1.5 text-xs disabled:opacity-30" aria-label={`Move step ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>▲</button>
                      <button type="button" className="rounded border border-line px-1.5 text-xs disabled:opacity-30" aria-label={`Move step ${index + 1} down`} disabled={index === template.items.length - 1} onClick={() => move(index, 1)}>▼</button>
                    </>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <Input aria-label={`Step ${index + 1} name`} value={item.label} onChange={(event) => update(index, { label: event.target.value })} />
                  <Textarea aria-label={`Step ${index + 1} instructions`} value={item.instructions} onChange={(event) => update(index, { instructions: event.target.value })} />
                  <div className="flex flex-wrap gap-4 text-sm">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={item.required !== false} disabled={!canSwitch} data-testid={`checklist-step-required-${index}`} onChange={(event) => update(index, { required: event.target.checked })} />
                      Required{canEdit && !canSwitch ? <span className="text-xs text-muted">(owner only)</span> : null}
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={Boolean(item.requirePhoto)} onChange={(event) => update(index, { requirePhoto: event.target.checked })} />
                      Photo required
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={Boolean(item.requireReading)} onChange={(event) => update(index, { requireReading: event.target.checked })} />
                      Reading required
                    </label>
                    {canEdit ? (
                      <button className="text-attention" type="button" onClick={() => setTemplate({ ...template, items: template.items.filter((_, itemIndex) => itemIndex !== index) })}>
                        Remove
                      </button>
                    ) : null}
                  </div>
                  {item.required === false ? <p className="text-xs text-muted">Optional step: techs can skip it even when the checklist is required.</p> : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </fieldset>

      {canEdit ? (
        <div className="mt-4 space-y-3">
          <label className="flex items-start gap-2 text-sm">
            <input className="mt-1" type="checkbox" checked={applyOpen} onChange={(event) => setApplyOpen(event.target.checked)} data-testid="apply-open-jobs" />
            <span>
              Also update jobs that are open right now
              <span className="block text-xs text-muted">Anything a tech already checked off, read or photographed stays. Finished jobs are never changed. Leave this off and only new jobs get the changes.</span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" type="button" onClick={addStep}>
              Add step
            </Button>
            <Button type="button" disabled={busy || !dirty} onClick={() => void save()}>
              Save checklist
            </Button>
          </div>
        </div>
      ) : null}
      {saved ? <p className="mt-3 text-sm text-complete" role="status">{saved}</p> : null}
      {error ? <p className="mt-3 text-sm text-attention" role="alert">{error}</p> : null}
    </div>
  );
}
