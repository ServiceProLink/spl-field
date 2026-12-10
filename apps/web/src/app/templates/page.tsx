"use client";

import { useEffect, useState } from "react";
import { JOB_COMPLETE_TEXT } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";

type Template = { key: string; name: string; body: string; automated: number; send_local_time: string | null };

const NOTES: Record<string, string> = {
  day_before: "No longer sent automatically. Day-before and morning-of reminders (estimates and jobs) are in Settings > Appointment reminders.",
  job_scheduled: "Automated when Job Scheduled creates the job. Held until 7 AM (company time) if it lands at night.",
  on_my_way: "Crew app On my way text (with an ETA). The web On my way button uses the wording in Settings > Notifications.",
  job_complete: "Automated when the crew completes the job. Review requests stay on the existing GoHighLevel workflow.",
};

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  // Only the office can edit message templates (the API refuses crew), so crew see them read-only (QA R20).
  const [canEdit, setCanEdit] = useState(true);
  useEffect(() => {
    api<{ features?: { office?: boolean } }>("/auth/me").then((me) => setCanEdit(me.features?.office !== false)).catch(() => undefined);
  }, []);

  useEffect(() => {
    api<{ templates: Template[] }>("/message-templates")
      .then((data) => setTemplates(data.templates))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Templates didn't load."));
  }, []);

  async function save(template: Template) {
    setSaved("");
    try {
      await api(`/message-templates/${template.key}`, { method: "PUT", body: JSON.stringify({ body: template.body }) });
      setSaved(`Saved ${template.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    }
  }

  return (
    <div className="max-w-3xl">
      <h1 className="display text-4xl">Message templates</h1>
      <p className="mt-1 text-sm text-muted">Texts leave from the from-number set on the GoHighLevel connection page. Placeholders: {"{first_name}"}, {"{crew_lead}"}, {"{job_date}"}, {"{job_time}"}, {"{eta}"}, {"{company_name}"}, {"{company_phone}"}.</p>
      {error ? <p className="mt-3 text-sm text-attention">{error}</p> : null}
      {saved ? <p className="mt-3 text-sm text-complete">{saved}</p> : null}
      <div className="mt-4 space-y-4">
        {templates.map((template) => (
          <section key={template.key} className="rounded-xl border border-line bg-panel p-4">
            <h2 className="display text-2xl">{template.name}</h2>
            <p className="text-sm text-muted">{NOTES[template.key]}</p>
            <Textarea className="mt-3" readOnly={!canEdit} value={template.body} onChange={(event) => setTemplates(templates.map((item) => (item.key === template.key ? { ...item, body: event.target.value } : item)))} />
            {canEdit ? <div className="mt-2 flex gap-2">
              <Button size="sm" type="button" onClick={() => void save(template)}>
                Save
              </Button>
              {template.key === "job_complete" ? (
                <Button size="sm" variant="outline" type="button" onClick={() => setTemplates(templates.map((item) => (item.key === "job_complete" ? { ...item, body: JOB_COMPLETE_TEXT } : item)))}>
                  Restore approved wording
                </Button>
              ) : null}
            </div> : <p className="mt-2 text-[12px] text-muted">View only. Ask the office to change message templates.</p>}
          </section>
        ))}
      </div>
    </div>
  );
}
