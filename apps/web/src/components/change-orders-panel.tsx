"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";

type Line = { name: string; qty: number; unitPrice: number; action: "add" | "adjust" | "remove"; unit?: string };
type ChangeOrder = {
  id: string;
  number: string;
  status: string;
  title: string;
  total: number;
  publicUrl: string;
  signerName: string | null;
  lines: { name: string; qty: number; unitPrice: number; total: number; action: string }[];
};

export function ChangeOrdersPanel({ jobId, onChanged }: { jobId: string; onChanged?: () => void }) {
  const [orders, setOrders] = useState<ChangeOrder[]>([]);
  const [jobTotal, setJobTotal] = useState(0);
  const [title, setTitle] = useState("Additional work");
  const [lines, setLines] = useState<Line[]>([{ name: "", qty: 1, unitPrice: 0, action: "add", unit: "each" }]);
  const [signerName, setSignerName] = useState("");
  const [signature, setSignature] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    const data = await api<{ changeOrders: ChangeOrder[]; jobTotal: number }>(`/jobs/${jobId}/change-orders`);
    setOrders(data.changeOrders);
    setJobTotal(data.jobTotal);
  }

  useEffect(() => { void load().catch((err: Error) => setError(err.message)); }, [jobId]);

  async function create() {
    setError("");
    try {
      await api(`/jobs/${jobId}/change-orders`, { method: "POST", body: JSON.stringify({ title, lines: lines.filter((line) => line.name.trim()) }) });
      setLines([{ name: "", qty: 1, unitPrice: 0, action: "add", unit: "each" }]);
      await load();
      onChanged?.();
      setMessage("Change order saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    }
  }

  async function send(id: string) {
    await api(`/change-orders/${id}/send`, { method: "POST" });
    await load();
  }

  async function sign(id: string) {
    setError("");
    try {
      await api(`/change-orders/${id}/sign`, { method: "POST", body: JSON.stringify({ signerName, signatureData: signature || `signed:${signerName}` }) });
      await load();
      onChanged?.();
      setMessage("Customer signed. Job total updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signature didn't save.");
    }
  }

  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="change-orders-panel">
      <div className="flex items-center justify-between">
        <p className="font-semibold">Change orders</p>
        <span className="text-muted">Job total ${jobTotal.toFixed(2)}</span>
      </div>
      {message ? <p className="mt-1">{message}</p> : null}
      {error ? <p className="mt-1 text-attention">{error}</p> : null}
      <div className="mt-2 grid gap-2">
        <input className="h-8 rounded border border-line px-2" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title" />
        {lines.map((line, index) => (
          <div key={index} className="grid gap-1">
            <input className="h-8 rounded border border-line px-2" value={line.name} placeholder="Line item" onChange={(event) => setLines((current) => current.map((item, i) => i === index ? { ...item, name: event.target.value } : item))} />
            <input className="h-8 rounded border border-line px-2" value={line.qty} onChange={(event) => setLines((current) => current.map((item, i) => i === index ? { ...item, qty: Number(event.target.value) || 0 } : item))} />
            <input className="h-8 rounded border border-line px-2" value={line.unitPrice} onChange={(event) => setLines((current) => current.map((item, i) => i === index ? { ...item, unitPrice: Number(event.target.value) || 0 } : item))} />
            <select className="h-8 rounded border border-line px-1" value={line.action} onChange={(event) => setLines((current) => current.map((item, i) => i === index ? { ...item, action: event.target.value as Line["action"] } : item))}>
              <option value="add">Add</option>
              <option value="adjust">Adjust</option>
              <option value="remove">Remove</option>
            </select>
          </div>
        ))}
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setLines((current) => [...current, { name: "", qty: 1, unitPrice: 0, action: "add" }])}>Add line</Button>
          <Button type="button" size="sm" data-testid="create-change-order" onClick={() => void create()}>Create change order</Button>
        </div>
      </div>
      <ul className="mt-3 space-y-2">
        {orders.map((order) => (
          <li key={order.id} className="rounded border border-line p-2">
            <p className="font-semibold">{order.number} · {order.title} · {order.status}</p>
            <p>${order.total.toFixed(2)} {order.signerName ? `· signed by ${order.signerName}` : ""}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {order.status !== "approved" ? <button type="button" className="font-semibold text-accent" onClick={() => void send(order.id)}>Mark sent</button> : null}
              <a className="font-semibold text-accent" href={order.publicUrl} target="_blank" rel="noreferrer">Customer sign link</a>
              <a className="font-semibold text-accent" href={`/api-placeholder`} onClick={(event) => { event.preventDefault(); window.open(order.publicUrl, "_blank"); }}>Open</a>
            </div>
            {order.status !== "approved" ? (
              <div className="mt-2 grid gap-1">
                <input className="h-8 rounded border border-line px-2" placeholder="Customer name" value={signerName} onChange={(event) => setSignerName(event.target.value)} />
                <input className="h-8 rounded border border-line px-2" placeholder="Type signature or leave blank to use the name" value={signature} onChange={(event) => setSignature(event.target.value)} />
                <Button type="button" size="sm" data-testid="sign-change-order" onClick={() => void sign(order.id)}>Capture in-person signature</Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
