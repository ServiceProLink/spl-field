"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { DEAL_QUICK_ADD_LABEL, type DealQuickAddKind } from "@serviceprolink/shared";
import { api } from "@/lib/api";

const KINDS: { kind: DealQuickAddKind; hint: string }[] = [
  { kind: "lead", hint: "Someone who just inquired" },
  { kind: "buyer", hint: "A buyer you're ready to show homes" },
  { kind: "seller", hint: "A new listing" },
  { kind: "showing", hint: "A showing or an open house" },
  { kind: "deal", hint: "An offer. The file checklist fills in" },
  { kind: "task", hint: "Something you need to do" },
  { kind: "note", hint: "A note on a person. Nothing is sent" },
];

type Agent = { id: string; name: string; realtorRoleLabel: string };

const field = "mt-1 h-10 w-full rounded-lg border border-line bg-white px-3 text-sm";

export function QuickAdd({ open, canAssign, onClose }: { open: boolean; canAssign: boolean; onClose: () => void }) {
  const router = useRouter();
  const [kind, setKind] = useState<DealQuickAddKind | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [want, setWant] = useState("buy");
  const [address, setAddress] = useState("");
  const [when, setWhen] = useState("");
  const [openHouse, setOpenHouse] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [agentId, setAgentId] = useState("");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  function reset(next: DealQuickAddKind | null) {
    setKind(next);
    setError("");
    setBusy(false);
    if (!next) {
      setName("");
      setPhone("");
      setEmail("");
      setAddress("");
      setTitle("");
      setBody("");
      setWhen("");
      setOpenHouse(false);
    }
    if (next && canAssign && agents.length === 0) {
      api<{ team: Agent[] }>("/dealsteward/team").then((data) => setAgents(data.team)).catch(() => setAgents([]));
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!kind) return;
    setBusy(true);
    setError("");
    try {
      const created = await api<{ kind: string; deal?: { id: string }; party?: { id: string } }>("/dealsteward/quick-add", {
        method: "POST",
        body: JSON.stringify({
          kind,
          name,
          phone,
          email,
          want: kind === "deal" || kind === "lead" ? want : undefined,
          propertyAddress: address,
          startAt: when ? new Date(when).toISOString() : undefined,
          openHouse,
          title,
          body,
          agentId: agentId || undefined,
        }),
      });
      const dest = created.kind === "showing" || created.kind === "task"
        ? "/calendar"
        : created.kind === "note" && created.party
          ? `/people/${created.party.id}`
          : created.deal
            ? `/deals/${created.deal.id}`
            : "/";
      setBusy(false);
      onClose();
      reset(null);
      if (window.location.pathname === dest) window.location.reload();
      else router.push(dest);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
      setBusy(false);
    }
  }

  const needsAddress = kind === "showing" || kind === "deal" || kind === "lead" || kind === "buyer" || kind === "seller";
  const needsName = kind === "lead" || kind === "buyer" || kind === "seller" || kind === "note";

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-[#14261f]/45 md:items-center" data-testid="quick-add-sheet">
      <button className="absolute inset-0 cursor-default" type="button" aria-label="Close quick add" onClick={onClose} />
      <div className="relative max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-lg md:max-w-md md:rounded-2xl">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg">{kind ? DEAL_QUICK_ADD_LABEL[kind] : "Add new"}</h2>
          <button type="button" className="text-sm font-semibold text-teal" onClick={() => (kind ? reset(null) : onClose())}>{kind ? "Back" : "Close"}</button>
        </div>
        {!kind ? (
          <ul>
            {KINDS.map((item) => (
              <li key={item.kind} className="border-t border-line first:border-t-0">
                <button type="button" className="flex w-full items-center justify-between py-3 text-left" data-testid={`quick-add-${item.kind}`} onClick={() => reset(item.kind)}>
                  <span>
                    <span className="block text-base font-semibold">{DEAL_QUICK_ADD_LABEL[item.kind]}</span>
                    <span className="text-xs text-muted">{item.hint}</span>
                  </span>
                  <span aria-hidden className="text-muted">›</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <form className="space-y-3" onSubmit={save}>
            {needsName || kind === "deal" ? (
              <label className="block text-sm">Name{kind === "deal" ? " (optional)" : ""}
                <input className={field} data-testid="quick-add-name" value={name} onChange={(event) => setName(event.target.value)} required={kind !== "deal"} />
              </label>
            ) : null}
            {kind === "task" ? (
              <label className="block text-sm">What needs doing
                <input className={field} data-testid="quick-add-title" value={title} onChange={(event) => setTitle(event.target.value)} required />
              </label>
            ) : null}
            {kind === "lead" || kind === "buyer" || kind === "seller" || kind === "deal" ? (
              <label className="block text-sm">Phone
                <input className={field} data-testid="quick-add-phone" value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" />
              </label>
            ) : null}
            {kind === "lead" || kind === "buyer" || kind === "seller" || kind === "deal" ? (
              <label className="block text-sm">Email
                <input className={field} data-testid="quick-add-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
            ) : null}
            {kind === "lead" ? (
              <label className="block text-sm">What they want
                <select className={field} data-testid="quick-add-want" value={want} onChange={(event) => setWant(event.target.value)}>
                  <option value="buy">To buy</option>
                  <option value="sell">To sell</option>
                  <option value="both">Both</option>
                </select>
              </label>
            ) : null}
            {kind === "deal" ? (
              <label className="block text-sm">Side
                <select className={field} value={want} onChange={(event) => setWant(event.target.value)}>
                  <option value="buy">Buyer offer</option>
                  <option value="sell">Seller / listing</option>
                </select>
              </label>
            ) : null}
            {needsAddress ? (
              <label className="block text-sm">{kind === "lead" || kind === "buyer" || kind === "seller" ? "Property, if you have it" : "Property address"}
                <input className={field} data-testid="quick-add-address" value={address} onChange={(event) => setAddress(event.target.value)} required={kind === "showing" || kind === "deal"} placeholder="Street, city" />
              </label>
            ) : null}
            {kind === "showing" ? (
              <>
                <label className="block text-sm">Client name
                  <input className={field} value={name} onChange={(event) => setName(event.target.value)} />
                </label>
                <label className="block text-sm">Phone
                  <input className={field} value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" />
                </label>
              </>
            ) : null}
            {kind === "showing" ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={openHouse} onChange={(event) => setOpenHouse(event.target.checked)} />
                This is an open house
              </label>
            ) : null}
            {kind === "showing" || kind === "task" ? (
              <label className="block text-sm">When
                <input className={field} type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} />
              </label>
            ) : null}
            {kind === "note" ? (
              <label className="block text-sm">Note
                <textarea className={`${field} h-24 py-2`} data-testid="quick-add-note-body" value={body} onChange={(event) => setBody(event.target.value)} required />
              </label>
            ) : null}
            {canAssign ? (
              <label className="block text-sm">Assigned agent
                <select className={field} data-testid="quick-add-agent" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
                  <option value="">Me</option>
                  {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </label>
            ) : null}
            {error ? <p className="text-sm text-coral" role="alert">{error}</p> : null}
            <button className="w-full rounded-lg bg-teal px-3 py-2 text-sm font-bold text-white" type="submit" disabled={busy} data-testid="quick-add-save">
              {busy ? "Saving…" : "Save"}
            </button>
            <p className="text-xs text-muted">You can fill in the rest later. Nothing is texted or emailed from here.</p>
          </form>
        )}
      </div>
    </div>
  );
}
