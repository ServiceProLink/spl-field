"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { ApiError, api } from "@/lib/api";

type Field = { id: string; label: string; type: string; options: string[]; required: boolean };
const TYPES: [string, string][] = [["text", "Text"], ["number", "Number"], ["date", "Date"], ["select", "List"], ["checkbox", "Yes / no"]];

/** Custom job fields (HCP gaps round 2, Dec 9 2026): the company's own questions on every job. */
export default function JobFieldsPage() {
  const [fields, setFields] = useState<Field[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [form, setForm] = useState({ id: "", label: "", type: "text", options: "", required: false });
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    try {
      const d = await api<{ fields: Field[]; canEdit: boolean }>("/job-fields");
      setFields(d.fields);
      setCanEdit(d.canEdit);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Job fields didn't load.");
    }
  }
  useEffect(() => {
    api<{ fields: Field[]; canEdit: boolean }>("/job-fields")
      .then((d) => { setFields(d.fields); setCanEdit(d.canEdit); })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Job fields didn't load."));
  }, []);

  async function save() {
    setError("");
    try {
      const body = JSON.stringify({ label: form.label, type: form.type, required: form.required, options: form.options.split(",").map((s) => s.trim()).filter(Boolean) });
      await api(form.id ? `/job-fields/${form.id}` : "/job-fields", { method: form.id ? "PUT" : "POST", body });
      setMessage(`${form.label} saved.`);
      setForm({ id: "", label: "", type: "text", options: "", required: false });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    }
  }
  async function remove(field: Field) {
    if (!window.confirm(`Remove ${field.label}? Answers already saved stay in the job history.`)) return;
    await api(`/job-fields/${field.id}`, { method: "DELETE" }).catch((err) => setError(err instanceof ApiError ? err.message : "That didn't delete."));
    await load();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold">Job fields</h1>
        <p className="mb-3 text-sm text-muted">Your own questions on every job, like gate type, square feet or HOA approval. Crews fill them in on the job page in the phone app. Required fields must be filled before Finish.</p>
        {message ? <p className="mb-2 rounded-lg bg-tint px-3 py-2 text-sm" role="status">{message}</p> : null}
        {error ? <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p> : null}
        <section className="mb-4 rounded-xl border border-line bg-white">
          {fields.length === 0 ? <p className="px-4 py-3 text-sm text-muted">No job fields yet.</p> : null}
          {fields.map((field) => (
            <div key={field.id} className="flex items-center justify-between gap-4 border-b border-line px-4 py-3 last:border-b-0">
              <div className="min-w-0">
                <p className="text-sm font-semibold">{field.label}{field.required ? " *" : ""}</p>
                <p className="text-xs text-muted">{TYPES.find(([k]) => k === field.type)?.[1]}{field.options.length ? ` · ${field.options.join(", ")}` : ""}</p>
              </div>
              {canEdit ? (
                <div className="flex gap-3 text-sm">
                  <button type="button" className="font-semibold text-accent-text" onClick={() => setForm({ id: field.id, label: field.label, type: field.type, options: field.options.join(", "), required: field.required })}>Edit</button>
                  <button type="button" className="text-red-700" onClick={() => void remove(field)}>Remove</button>
                </div>
              ) : null}
            </div>
          ))}
        </section>
        {canEdit ? (
          <section className="rounded-xl border border-line bg-white p-4">
            <h2 className="mb-2 font-display text-base font-bold">{form.id ? "Edit field" : "Add a field"}</h2>
            <label className="block text-sm font-semibold">Name<input className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="e.g. Gate type" data-testid="job-field-label" /></label>
            <label className="mt-3 block text-sm font-semibold">Type
              <select className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {TYPES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            {form.type === "select" ? <label className="mt-3 block text-sm font-semibold">Choices (comma between each)<input className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={form.options} onChange={(e) => setForm({ ...form, options: e.target.value })} placeholder="Swing, Slide, None" /></label> : null}
            <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.required} onChange={(e) => setForm({ ...form, required: e.target.checked })} /> Required before Finish</label>
            <div className="mt-3 flex gap-2">
              <button type="button" className="rounded-lg bg-accent px-4 py-2 text-sm font-bold" onClick={() => void save()} data-testid="job-field-save">Save field</button>
              {form.id ? <button type="button" className="rounded-lg border border-line px-4 py-2 text-sm" onClick={() => setForm({ id: "", label: "", type: "text", options: "", required: false })}>Cancel</button> : null}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
