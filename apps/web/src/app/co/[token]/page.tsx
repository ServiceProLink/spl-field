"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";

export default function PublicChangeOrderPage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState<{ company: { name: string; phone: string | null }; job: { number: string }; changeOrder: { number: string; title: string; total: number; status: string; lines: { name: string; total: number }[]; previousJobTotal: number | null; newJobTotal: number | null } } | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const drawing = useRef(false);

  useEffect(() => {
    fetch(`${API_URL}/public/change-orders/${token}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || "This change order isn't available.");
        setData(body);
      })
      .catch((err: Error) => setError(err.message));
  }, [token]);

  function pos(event: React.PointerEvent<HTMLCanvasElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  async function sign() {
    const canvas = canvasRef.current;
    const signatureData = canvas ? canvas.toDataURL("image/png") : "";
    const response = await fetch(`${API_URL}/public/change-orders/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: name, signatureData }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(body.error?.message || "Couldn't save the signature.");
      return;
    }
    setDone("Signed. Thank you.");
  }

  if (error && !data) return <main className="grid min-h-screen place-items-center p-6">{error}</main>;
  if (!data) return <main className="grid min-h-screen place-items-center text-sm text-muted">Loading…</main>;
  const order = data.changeOrder;

  return (
    <main className="mx-auto min-h-screen max-w-lg bg-[#f4f5f7] p-4" data-testid="public-change-order">
      <h1 className="font-display text-2xl font-bold">{data.company.name}</h1>
      <p className="text-sm text-muted">Change order {order.number} for job {data.job.number}</p>
      <section className="mt-3 rounded-xl border border-line bg-white p-4">
        <p className="font-semibold">{order.title}</p>
        <ul className="mt-2 space-y-1 text-sm">{order.lines.map((line) => <li key={line.name}>{line.name} · ${line.total.toFixed(2)}</li>)}</ul>
        <p className="mt-2 font-bold">Change total ${order.total.toFixed(2)}</p>
        {order.newJobTotal != null ? <p className="text-sm">New job total ${order.newJobTotal.toFixed(2)}</p> : null}
        <a className="mt-2 inline-block text-sm font-semibold text-accent" href={`${API_URL}/public/change-orders/${token}/document.pdf`} target="_blank" rel="noreferrer">Download PDF</a>
      </section>
      {order.status === "approved" || done ? <p className="mt-3 rounded-lg bg-white p-3 text-sm">{done || "This change order is already signed."}</p> : (
        <section className="mt-3 rounded-xl border border-line bg-white p-4">
          <label className="grid gap-1 text-sm font-semibold">Your name<input className="h-10 rounded-lg border border-line px-2" value={name} onChange={(event) => setName(event.target.value)} /></label>
          <p className="mt-3 text-sm font-semibold">Sign here</p>
          <canvas
            ref={canvasRef}
            width={360}
            height={140}
            className="mt-1 w-full rounded-lg border border-line bg-white"
            data-testid="co-signature"
            onPointerDown={(event) => { drawing.current = true; const ctx = event.currentTarget.getContext("2d"); const p = pos(event); ctx?.beginPath(); ctx?.moveTo(p.x, p.y); }}
            onPointerMove={(event) => { if (!drawing.current) return; const ctx = event.currentTarget.getContext("2d"); const p = pos(event); if (!ctx) return; ctx.lineTo(p.x, p.y); ctx.stroke(); }}
            onPointerUp={() => { drawing.current = false; }}
          />
          {error ? <p className="mt-2 text-sm text-attention">{error}</p> : null}
          <button type="button" className="mt-3 h-11 w-full rounded-lg bg-accent text-sm font-bold text-white" data-testid="sign-public-change-order" onClick={() => void sign()}>Approve and sign</button>
        </section>
      )}
    </main>
  );
}
