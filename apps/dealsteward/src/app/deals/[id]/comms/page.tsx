"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { api, getToken, type Deal, type Thread } from "@/lib/api";

export default function CommsPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [deal, setDeal] = useState<Deal | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [name, setName] = useState("");
  const [role, setRole] = useState("buyer");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [source, setSource] = useState("");
  const [body, setBody] = useState("");
  const [a2p, setA2p] = useState("");
  const [error, setError] = useState("");

  async function load() {
    const [detail, box, settings] = await Promise.all([
      api<{ deal: Deal }>(`/dealsteward/deals/${params.id}`),
      api<{ threads: Thread[] }>(`/dealsteward/deals/${params.id}/threads`),
      api<{ settings: { a2p: { status: string; ready: boolean } } }>("/dealsteward/settings"),
    ]);
    setDeal(detail.deal);
    setThreads(box.threads);
    setA2p(settings.settings.a2p.ready ? "approved" : settings.settings.a2p.status);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  if (!deal) return <p className="text-muted">{error || "Loading messages…"}</p>;

  return (
    <div>
      <h1 className="text-3xl">Deal comms</h1>
      <p className="text-sm text-muted">One thread per party. AI drafts stay unsent until you approve them. Automated texts wait for 8:00 AM–8:00 PM recipient local time. A2P 10DLC: {a2p}.</p>
      <DealNav id={deal.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <form
        className="mb-4 grid gap-2 rounded-2xl border border-line bg-panel p-4 sm:grid-cols-5"
        onSubmit={(event) => {
          event.preventDefault();
          api(`/dealsteward/deals/${deal.id}/parties`, { method: "POST", body: JSON.stringify({ name, role, phone, email }) })
            .then(load)
            .catch((err: Error) => setError(err.message));
        }}
      >
        <input className="rounded-lg border border-line px-3 py-2" placeholder="Name" value={name} onChange={(event) => setName(event.target.value)} required />
        <select className="rounded-lg border border-line px-3 py-2" value={role} onChange={(event) => setRole(event.target.value)}>
          {["buyer", "seller", "co_op_agent", "title", "lender", "inspector"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
        </select>
        <input className="rounded-lg border border-line px-3 py-2" placeholder="Mobile" value={phone} onChange={(event) => setPhone(event.target.value)} />
        <input className="rounded-lg border border-line px-3 py-2" placeholder="Email" value={email} onChange={(event) => setEmail(event.target.value)} />
        <button className="rounded-full bg-teal px-4 py-2 text-panel">Add party</button>
      </form>
      <div className="space-y-4">
        {threads.map((thread) => (
          <section key={thread.party.id} className="rounded-2xl border border-line bg-panel p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl">{thread.party.name}</h2>
              <span className={`rounded-full px-2 py-1 text-xs ${thread.party.smsConsentStatus === "granted" ? "bg-teal text-panel" : thread.party.smsConsentStatus === "opted_out" ? "bg-coral text-panel" : "bg-sand"}`}>
                SMS {thread.party.smsConsentStatus.replaceAll("_", " ")}
              </span>
            </div>
            {thread.party.smsConsentStatus !== "granted" && thread.party.smsConsentStatus !== "opted_out" ? (
              <form
                className="mt-2 flex flex-col gap-2 sm:flex-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  api(`/dealsteward/parties/${thread.party.id}/consent`, { method: "POST", body: JSON.stringify({ granted: true, source }) })
                    .then(load)
                    .catch((err: Error) => setError(err.message));
                }}
              >
                <input className="flex-1 rounded-lg border border-line px-3 py-2 text-sm" placeholder="How they agreed to texts" value={source} onChange={(event) => setSource(event.target.value)} required />
                <button className="rounded-full border border-teal px-3 py-2 text-sm">Log consent</button>
              </form>
            ) : null}
            <p className="mt-2 text-xs text-muted">Texts need this consent and follow the <a className="underline" href="/sms-terms">SMS terms</a>. Reply STOP to opt out.</p>
            <ul className="mt-3 space-y-2 text-sm">
              {thread.messages.map((message) => (
                <li key={message.id} className={`rounded-xl px-3 py-2 ${message.direction === "inbound" ? "bg-sand" : "bg-paper"}`}>
                  <p className="text-xs uppercase text-muted">{message.direction} · {message.channel} · {message.status}</p>
                  <p>{message.body}</p>
                  {message.status === "draft" ? (
                    <button
                      className="mt-1 text-sm text-teal"
                      onClick={() => api(`/dealsteward/messages/${message.id}/approve`, { method: "POST", body: JSON.stringify({ confirm: true }) }).then(load).catch((err: Error) => setError(err.message))}
                    >
                      Approve & send
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input className="flex-1 rounded-lg border border-line px-3 py-2" placeholder={`Message ${thread.party.name}`} value={body} onChange={(event) => setBody(event.target.value)} />
              <button className="rounded-full bg-teal px-3 py-2 text-panel" onClick={() => api(`/dealsteward/deals/${deal.id}/drafts`, { method: "POST", body: JSON.stringify({ partyId: thread.party.id, channel: "sms", instruction: body }) }).then(() => { setBody(""); return load(); }).catch((err: Error) => setError(err.message))}>Save draft</button>
              <button className="rounded-full border border-line px-3 py-2" onClick={() => { if (!window.confirm("Send this text now? It goes out only if consent and the texting window allow it.")) return; api(`/dealsteward/deals/${deal.id}/messages`, { method: "POST", body: JSON.stringify({ partyId: thread.party.id, channel: "sms", body }) }).then(() => { setBody(""); return load(); }).catch((err: Error) => setError(err.message)); }}>Send text now</button>
              <button className="rounded-full border border-line px-3 py-2" onClick={() => { if (!window.confirm("Send this email now?")) return; api(`/dealsteward/deals/${deal.id}/messages`, { method: "POST", body: JSON.stringify({ partyId: thread.party.id, channel: "email", body, subject: deal.propertyAddress }) }).then(() => { setBody(""); return load(); }).catch((err: Error) => setError(err.message)); }}>Send email now</button>
            </div>
          </section>
        ))}
        {threads.length === 0 ? <p className="text-sm text-muted">No parties yet.</p> : null}
      </div>
    </div>
  );
}
