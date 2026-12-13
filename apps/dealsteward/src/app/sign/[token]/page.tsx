"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";

export default function SignPage() {
  const params = useParams<{ token: string }>();
  const [info, setInfo] = useState<{ title: string; signerName: string; role: string; esignConsent: string; documentSha256: string; status: string } | null>(null);
  const [consent, setConsent] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    fetch(`${API_URL}/sign/${params.token}`).then(async (response) => {
      if (!response.ok) throw new Error("This signing link is not valid.");
      return response.json();
    }).then(setInfo).catch((err: Error) => setError(err.message));
  }, [params.token]);

  async function submit(signatureType: "typed" | "drawn", signatureData: string) {
    setError("");
    const response = await fetch(`${API_URL}/sign/${params.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ esignConsent: consent, consentText: info?.esignConsent, signatureType, signatureData }),
    });
    const body = await response.json();
    if (!response.ok) {
      setError(body?.error?.message || "Could not sign.");
      return;
    }
    setDone(body.requestStatus === "completed" ? "Everyone has signed. You can download the signature record." : "Your signature is recorded.");
  }

  if (!info) return <main className="mx-auto max-w-lg px-4 py-10"><p>{error || "Opening the document…"}</p></main>;
  return (
    <main className="mx-auto max-w-lg px-4 py-8">
      <p className="text-xs uppercase tracking-[0.18em] text-brass">DealSteward</p>
      <h1 className="text-3xl">{info.title}</h1>
      <p className="mt-2 text-sm text-muted">{info.signerName} · {info.role.replaceAll("_", " ")} · document fingerprint {info.documentSha256.slice(0, 12)}</p>
      <a className="mt-3 inline-block text-sm underline" href={`${API_URL}/sign/${params.token}/document`}>Download the document</a>
      <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />{info.esignConsent}</label>
      <p className="mt-2 text-xs text-muted"><a className="underline" href="/terms">Terms</a> · <a className="underline" href="/privacy">Privacy</a>. DealSteward is software, not a brokerage and not legal advice.</p>
      <input className="mt-3 w-full rounded-lg border border-line px-3 py-2" placeholder="Type your full name" value={typed} onChange={(event) => setTyped(event.target.value)} />
      <button className="mt-2 rounded-full bg-teal px-4 py-2 text-panel" onClick={() => submit("typed", typed)}>Sign with typed name</button>
      <canvas
        ref={canvas}
        width={480}
        height={140}
        className="mt-4 w-full rounded-xl border border-line bg-panel"
        onPointerDown={(event) => {
          const ctx = canvas.current?.getContext("2d");
          if (!ctx || !canvas.current) return;
          const rect = canvas.current.getBoundingClientRect();
          ctx.beginPath();
          ctx.moveTo(event.clientX - rect.left, event.clientY - rect.top);
        }}
        onPointerMove={(event) => {
          if (event.buttons !== 1) return;
          const ctx = canvas.current?.getContext("2d");
          if (!ctx || !canvas.current) return;
          const rect = canvas.current.getBoundingClientRect();
          ctx.lineTo(event.clientX - rect.left, event.clientY - rect.top);
          ctx.stroke();
        }}
      />
      <button className="mt-2 rounded-full border border-line px-4 py-2" onClick={() => submit("drawn", canvas.current?.toDataURL("image/png") || "")}>Sign with drawing</button>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {done ? <p className="mt-3 text-sm">{done}</p> : null}
    </main>
  );
}
