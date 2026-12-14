"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { api, fileToBase64 } from "@/lib/api";

type Task = { title: string; dueDate: string; quote: string; humanDue?: string };
type Preview = { transcript: string; notes: string; tasks: Task[]; followUp: { partyId: string; channel: string; body: string } | null; needsTranscript: boolean; saved: boolean; sourceLabel: string };
type VoiceStatus = { status: "available" | "demo" | "capped" | "unconfigured"; label: string; audioModel: string | null };

export default function VoicePage() {
  const params = useParams<{ id: string }>();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [paste, setPaste] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<VoiceStatus>(`/dealsteward/deals/${params.id}/voice-notes/status`).then(setStatus).catch((err: Error) => setError(err.message));
  }, [params.id]);

  async function record() {
    setError("");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise<Blob>((resolve) => { recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || "audio/webm" })); });
    recorder.start();
    setNotice("Recording… stop in a few seconds.");
    await new Promise((resolve) => window.setTimeout(resolve, 4000));
    recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
    const blob = await stopped;
    const file = new File([blob], "note.webm", { type: blob.type || "audio/webm" });
    const data = await api<Preview>(`/dealsteward/deals/${params.id}/voice-notes/preview`, { method: "POST", body: JSON.stringify({ audioBase64: await fileToBase64(file), contentType: file.type }) });
    setPreview(data);
    setNotice(data.needsTranscript ? data.sourceLabel : "Review the note before saving.");
  }

  return (
    <div className="mx-auto max-w-3xl" data-testid="voice-screen">
      <h1 className="text-3xl">Voice note</h1>
      <p className="text-sm text-muted">Record or paste. Tasks and the follow-up stay here until you confirm. The follow-up is a draft.</p>
      <DealNav id={params.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <p className="text-sm text-brass" data-testid="voice-status">{status?.label || "Checking audio…"}</p>
      {status?.status === "available" ? (
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="rounded-full bg-teal px-4 py-2 text-sm text-white" type="button" data-testid="voice-record" onClick={() => record().catch((err: Error) => setError(err.message))}>Record</button>
        <label className="rounded-full border border-line px-4 py-2 text-sm">Upload
          <input className="sr-only" type="file" accept="audio/*" data-testid="voice-upload" onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            fileToBase64(file).then((audioBase64) => api<Preview>(`/dealsteward/deals/${params.id}/voice-notes/preview`, { method: "POST", body: JSON.stringify({ audioBase64, contentType: file.type }) })).then((data) => { setPreview(data); setNotice(data.sourceLabel); }).catch((err: Error) => setError(err.message));
          }} />
        </label>
      </div>
      ) : null}
      <textarea className="mt-3 min-h-24 w-full rounded-lg border border-line px-3 py-2 text-sm" data-testid="voice-paste" placeholder={status?.status === "available" ? "Or paste a transcript" : "Paste the note"} value={paste} onChange={(event) => setPaste(event.target.value)} />
      <button className="mt-2 rounded-full border border-line px-3 py-1 text-sm" type="button" onClick={() => api<Preview>(`/dealsteward/deals/${params.id}/voice-notes/preview`, { method: "POST", body: JSON.stringify({ transcript: paste }) }).then((data) => { setPreview(data); setNotice("Review before saving."); }).catch((err: Error) => setError(err.message))}>Use pasted text</button>
      {notice ? <p className="mt-2 text-sm">{notice}</p> : null}
      {preview ? (
        <section className="mt-4 rounded-xl border border-line bg-panel p-4" data-testid="voice-preview">
          <p className="text-xs uppercase tracking-wide text-brass">{preview.sourceLabel}</p>
          <label className="mt-2 block text-sm">Notes
            <textarea className="mt-1 min-h-20 w-full rounded-lg border border-line px-3 py-2" value={preview.notes} onChange={(event) => setPreview({ ...preview, notes: event.target.value })} />
          </label>
          <ul className="mt-3 space-y-2 text-sm">
            {preview.tasks.map((task, index) => (
              <li key={`${task.quote}-${index}`}>{task.title} · {task.dueDate}{task.humanDue ? ` (${task.humanDue})` : ""} · “{task.quote}”</li>
            ))}
          </ul>
          {preview.followUp ? <p className="mt-3 text-sm">Follow-up draft: {preview.followUp.body}</p> : null}
          <button className="mt-3 rounded-full bg-ink px-4 py-2 text-sm text-white" type="button" data-testid="voice-confirm" onClick={() => api<{ saved: boolean; sent: boolean }>(`/dealsteward/deals/${params.id}/voice-notes/confirm`, { method: "POST", body: JSON.stringify(preview) }).then((saved) => setNotice(saved.sent ? "Sent." : "Saved the note and tasks. The follow-up is a draft.")).catch((err: Error) => setError(err.message))}>Confirm and save</button>
        </section>
      ) : null}
    </div>
  );
}
