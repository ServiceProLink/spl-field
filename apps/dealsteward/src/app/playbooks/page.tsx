"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, getToken } from "@/lib/api";

type Doc = { key: string; label: string; category: string; signatureRequired: boolean };
type Task = { key: string; label: string; kind: string; anchor: string; offsetDays: number; deadlineType: string | null };
type Playbook = { stage: string; enabled: boolean; documents: Doc[]; tasks: Task[] };
type Stage = { id: string; label: string };
type Draft = { id: string; address: string; audience: string; recipientName: string; subject: string; body: string };

const CATEGORIES = [
  ["disclosure", "Disclosure"],
  ["contract", "Contract"],
  ["earnest_money_receipt", "Earnest money receipt"],
  ["inspection_report", "Inspection report"],
  ["appraisal", "Appraisal"],
  ["closing_disclosure", "Closing disclosure"],
  ["title_commitment", "Title commitment"],
  ["addendum", "Addendum"],
  ["other", "Other"],
];

const KINDS = ["task", "inspection", "milestone", "deadline"];

function freshKey(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function PlaybooksPage() {
  const router = useRouter();
  const [stages, setStages] = useState<Stage[]>([]);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [ready, setReady] = useState(false);

  function applyPayload(data: { stages: Stage[]; playbooks: Playbook[]; starter: Playbook[] }) {
    setStages(data.stages);
    const have = new Set(data.playbooks.map((item) => item.stage));
    setSaved(have);
    setPlaybooks(data.stages.map((stage) => data.playbooks.find((item) => item.stage === stage.id) ?? data.starter.find((item) => item.stage === stage.id) ?? { stage: stage.id, enabled: true, documents: [], tasks: [] }));
    setReady(true);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<{ stages: Stage[]; playbooks: Playbook[]; starter: Playbook[] }>("/dealsteward/playbooks")
      .then(applyPayload)
      .catch((err: Error) => {
        setError(err.message);
        setReady(true);
      });
  }, [router]);

  function edit(stage: string, next: Playbook) {
    setPlaybooks((current) => current.map((item) => (item.stage === stage ? next : item)));
  }

  async function save(playbook: Playbook) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const data = await api<{ playbooks: Playbook[] }>(`/dealsteward/playbooks/${playbook.stage}`, {
        method: "PUT",
        body: JSON.stringify(playbook),
      });
      setSaved(new Set(data.playbooks.map((item) => item.stage)));
      setStatus(`Saved ${stages.find((item) => item.id === playbook.stage)?.label ?? "that stage"}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that stage.");
    } finally {
      setBusy(false);
    }
  }

  async function scan() {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await api<{ created: number; alreadyQueued: number; drafts: Draft[] }>("/dealsteward/automation/scan-reminders", { method: "POST" });
      setDrafts(result.drafts);
      setStatus(`Queued ${result.created} reminder draft${result.created === 1 ? "" : "s"}. ${result.alreadyQueued} were already waiting for review.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not queue reminders.");
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return <p className="text-muted">Loading stage playbooks…</p>;
  if (error && playbooks.length === 0) {
    return (
      <div>
        <h1 className="text-3xl">Stage playbooks</h1>
        <p className="mt-3 text-sm text-coral">{error}</p>
      </div>
    );
  }

  return (
    <div>
      <p className="text-xs uppercase tracking-[0.18em] text-brass">Brokerage settings</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl">Stage playbooks</h1>
        <button type="button" className="rounded-full bg-ink px-4 py-2 text-sm text-panel" disabled={busy} onClick={scan}>Check &amp; queue reminders</button>
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted">Required documents, signatures, and dates for each stage. Saving fills any missing items on open deals. Reminders stay drafts until someone sends them.</p>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {status ? <p className="mt-3 text-sm text-teal">{status}</p> : null}
      {drafts.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {drafts.slice(0, 6).map((draft) => (
            <li key={draft.id} className="rounded-xl border border-line bg-panel px-3 py-2 text-sm">
              <p className="font-medium">{draft.recipientName} · {draft.audience} · {draft.address}</p>
              <p className="text-xs uppercase tracking-wide text-brass">Draft, not sent</p>
              <p className="text-muted">{draft.body}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-6 space-y-4">
        {playbooks.map((playbook) => {
          const label = stages.find((item) => item.id === playbook.stage)?.label ?? playbook.stage;
          return (
            <section key={playbook.stage} className="rounded-2xl border border-line bg-panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl">{label}</h2>
                  <p className="text-xs text-muted">{saved.has(playbook.stage) ? "Saved for this brokerage" : "Starter copy, not saved yet"}</p>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={playbook.enabled} onChange={(event) => edit(playbook.stage, { ...playbook, enabled: event.target.checked })} />
                  On
                </label>
              </div>
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <div>
                  <h3 className="text-sm font-medium">Documents &amp; signatures</h3>
                  <ul className="mt-2 space-y-2">
                    {playbook.documents.map((doc, index) => (
                      <li key={doc.key} className="grid gap-2 rounded-xl bg-sand/50 p-2 sm:grid-cols-[1fr_auto]">
                        <input className="rounded-lg border border-line bg-panel px-2 py-1 text-sm" value={doc.label} aria-label="Document name" onChange={(event) => {
                          const documents = playbook.documents.slice();
                          documents[index] = { ...doc, label: event.target.value };
                          edit(playbook.stage, { ...playbook, documents });
                        }} />
                        <div className="flex flex-wrap items-center gap-2">
                          <select className="rounded-lg border border-line bg-panel px-2 py-1 text-sm" value={doc.category} aria-label="Document category" onChange={(event) => {
                            const documents = playbook.documents.slice();
                            documents[index] = { ...doc, category: event.target.value };
                            edit(playbook.stage, { ...playbook, documents });
                          }}>
                            {CATEGORIES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                          </select>
                          <label className="flex items-center gap-1 text-xs">
                            <input type="checkbox" checked={doc.signatureRequired} onChange={(event) => {
                              const documents = playbook.documents.slice();
                              documents[index] = { ...doc, signatureRequired: event.target.checked };
                              edit(playbook.stage, { ...playbook, documents });
                            }} />
                            Signature
                          </label>
                          <button type="button" className="text-xs text-coral" onClick={() => edit(playbook.stage, { ...playbook, documents: playbook.documents.filter((item) => item.key !== doc.key) })}>Remove</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="mt-2 text-sm text-teal" onClick={() => edit(playbook.stage, { ...playbook, documents: [...playbook.documents, { key: freshKey("doc"), label: "New document", category: "other", signatureRequired: false }] })}>Add document</button>
                </div>
                <div>
                  <h3 className="text-sm font-medium">Tasks, inspections, and dates</h3>
                  <ul className="mt-2 space-y-2">
                    {playbook.tasks.map((task, index) => (
                      <li key={task.key} className="grid gap-2 rounded-xl bg-sand/50 p-2">
                        <input className="rounded-lg border border-line bg-panel px-2 py-1 text-sm" value={task.label} aria-label="Task name" onChange={(event) => {
                          const tasks = playbook.tasks.slice();
                          tasks[index] = { ...task, label: event.target.value };
                          edit(playbook.stage, { ...playbook, tasks });
                        }} />
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <select className="rounded-lg border border-line bg-panel px-2 py-1" value={task.kind} aria-label="Task kind" onChange={(event) => {
                            const tasks = playbook.tasks.slice();
                            tasks[index] = { ...task, kind: event.target.value };
                            edit(playbook.stage, { ...playbook, tasks });
                          }}>
                            {KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                          </select>
                          <select className="rounded-lg border border-line bg-panel px-2 py-1" value={task.anchor} aria-label="Date anchor" onChange={(event) => {
                            const tasks = playbook.tasks.slice();
                            tasks[index] = { ...task, anchor: event.target.value };
                            edit(playbook.stage, { ...playbook, tasks });
                          }}>
                            <option value="effective">Contract date</option>
                            <option value="closing">Closing date</option>
                          </select>
                          <label className="flex items-center gap-1 text-xs">
                            Days
                            <input className="w-16 rounded-lg border border-line bg-panel px-2 py-1" type="number" value={task.offsetDays} aria-label="Day offset" onChange={(event) => {
                              const tasks = playbook.tasks.slice();
                              tasks[index] = { ...task, offsetDays: Number(event.target.value) };
                              edit(playbook.stage, { ...playbook, tasks });
                            }} />
                          </label>
                          <button type="button" className="text-xs text-coral" onClick={() => edit(playbook.stage, { ...playbook, tasks: playbook.tasks.filter((item) => item.key !== task.key) })}>Remove</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="mt-2 text-sm text-teal" onClick={() => edit(playbook.stage, { ...playbook, tasks: [...playbook.tasks, { key: freshKey("task"), label: "New task", kind: "task", anchor: "effective", offsetDays: 0, deadlineType: null }] })}>Add task</button>
                </div>
              </div>
              <button type="button" className="mt-4 rounded-full bg-teal px-4 py-2 text-sm text-panel" disabled={busy} onClick={() => save(playbook)}>Save {label}</button>
            </section>
          );
        })}
      </div>
    </div>
  );
}
