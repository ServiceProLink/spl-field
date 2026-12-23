"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CalendarPlus, ChevronRight, FileSignature, HardHat, Home, ListTodo, StickyNote, UserPlus, UserRound } from "lucide-react";
import { DEAL_QUICK_ADD_LABEL, VENDOR_CATEGORIES, VENDOR_CATEGORY_LABEL, type DealQuickAddKind } from "@serviceprolink/shared";
import { api } from "@/lib/api";
import { AddressField } from "@/components/AddressField";
import { pushToast } from "@/components/brand";

const KINDS: { kind: DealQuickAddKind; hint: string; icon: typeof UserPlus }[] = [
  { kind: "lead", hint: "Someone who just inquired", icon: UserPlus },
  { kind: "buyer", hint: "A buyer you're ready to show homes", icon: UserRound },
  { kind: "seller", hint: "A new listing", icon: Home },
  { kind: "showing", hint: "A showing or an open house", icon: CalendarPlus },
  { kind: "deal", hint: "An offer. The file checklist fills in", icon: FileSignature },
  { kind: "task", hint: "Something you need to do", icon: ListTodo },
  { kind: "note", hint: "A note on a person. Nothing is sent", icon: StickyNote },
  { kind: "vendor", hint: "A title company, inspector, or other pro", icon: HardHat },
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
  const [company, setCompany] = useState("");
  const [category, setCategory] = useState("home_inspector");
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
          company,
          category,
          agentId: agentId || undefined,
        }),
      });
      const dest = created.kind === "showing" || created.kind === "task"
        ? "/calendar"
        : created.kind === "vendor"
          ? "/people?tab=vendors"
        : created.kind === "note" && created.party
          ? `/people/${created.party.id}`
          : created.kind === "seller"
            ? "/listings"
          : created.deal
            ? `/deals/${created.deal.id}`
            : "/";
      setBusy(false);
      onClose();
      reset(null);
      pushToast("Saved");
      if (window.location.pathname === dest) window.location.reload();
      else router.push(dest);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
      setBusy(false);
    }
  }

  const needsAddress = kind === "showing" || kind === "deal" || kind === "lead" || kind === "buyer" || kind === "seller";
  const needsName = kind === "lead" || kind === "buyer" || kind === "seller" || kind === "note" || kind === "vendor";

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-[#101418]/40 md:items-center" data-testid="quick-add-sheet">
      <button className="absolute inset-0 cursor-default" type="button" aria-label="Close quick add" onClick={onClose} />
      <div className="sheet-rise relative max-h-[88vh] w-full overflow-y-auto rounded-t-3xl bg-white p-4 shadow-[var(--shadow-pop)] md:max-w-[420px] md:rounded-2xl" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-[#e1e4ea] md:hidden" aria-hidden />
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[17px] font-semibold tracking-[-0.02em]">{kind ? DEAL_QUICK_ADD_LABEL[kind] : "Add new"}</h2>
          <button type="button" className="text-[13px] font-medium text-muted" onClick={() => (kind ? reset(null) : onClose())}>{kind ? "Back" : "Close"}</button>
        </div>
        {!kind ? (
          <ul>
            {KINDS.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.kind}>
                  <button type="button" className="flex w-full items-center gap-3 rounded-xl px-1 py-2.5 text-left transition-colors hover:bg-paper" data-testid={`quick-add-${item.kind}`} onClick={() => reset(item.kind)}>
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-sand text-teal"><Icon size={18} strokeWidth={1.8} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-medium">{DEAL_QUICK_ADD_LABEL[item.kind]}</span>
                      <span className="text-[12px] text-muted">{item.hint}</span>
                    </span>
                    <ChevronRight size={16} className="text-faint" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <form className="space-y-3" onSubmit={save}>
            {needsName || kind === "deal" ? (
              <label className="block text-sm">{kind === "vendor" ? "Contact name" : "Name"}{kind === "deal" ? " (optional)" : ""}
                <input className={field} data-testid="quick-add-name" value={name} onChange={(event) => setName(event.target.value)} required={kind !== "deal"} />
              </label>
            ) : null}
            {kind === "vendor" ? (
              <>
                <label className="block text-sm">Company
                  <input className={field} data-testid="quick-add-company" value={company} onChange={(event) => setCompany(event.target.value)} required />
                </label>
                <label className="block text-sm">Category
                  <select className={field} data-testid="quick-add-category" value={category} onChange={(event) => setCategory(event.target.value)}>
                    {VENDOR_CATEGORIES.map((item) => <option key={item} value={item}>{VENDOR_CATEGORY_LABEL[item]}</option>)}
                  </select>
                </label>
              </>
            ) : null}
            {kind === "task" ? (
              <label className="block text-sm">What needs doing
                <input className={field} data-testid="quick-add-title" value={title} onChange={(event) => setTitle(event.target.value)} required />
              </label>
            ) : null}
            {kind === "lead" || kind === "buyer" || kind === "seller" || kind === "deal" || kind === "vendor" ? (
              <label className="block text-sm">Phone
                <input className={field} data-testid="quick-add-phone" value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" />
              </label>
            ) : null}
            {kind === "lead" || kind === "buyer" || kind === "seller" || kind === "deal" || kind === "vendor" ? (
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
              <AddressField label={kind === "lead" || kind === "buyer" || kind === "seller" ? "Property, if you have it" : "Property address"} value={address} onChange={setAddress} required={kind === "showing" || kind === "deal"} testId="quick-add-address" />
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
            <button className="h-10 w-full rounded-lg bg-teal text-sm font-semibold text-white disabled:opacity-60" type="submit" disabled={busy} data-testid="quick-add-save">
              {busy ? "Saving…" : "Save"}
            </button>
            <p className="text-xs text-muted">You can fill in the rest later. Nothing is texted or emailed from here.</p>
          </form>
        )}
      </div>
    </div>
  );
}
