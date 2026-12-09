"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";

type Portal = {
  company: { name: string; phone: string | null };
  customer: { firstName: string; lastName: string };
  upcoming: { title: string; when: string; status: string }[];
  estimates: { number: string; status: string; url: string; createdAt: string }[];
  invoices: { number: string; status: string; total: number; balance: number; payUrl: string | null; createdAt: string }[];
  plans: { name: string; price: number; billing: string; nextBillDate: string | null; endDate: string | null }[];
  canRequest: boolean;
};

/** Public customer portal (HCP parity, Dec 2026): upcoming visits, estimates, invoices with pay links, plans, and a service request form. */
export default function CustomerPortalPage() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<Portal | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [preferred, setPreferred] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/public/portal/${params.token}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("This link isn't valid anymore. Ask us for a new one.");
        setData((await response.json()) as Portal);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Your page didn't load."));
  }, [params.token]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!note.trim()) return;
    setSending(true);
    setMessage("");
    try {
      const response = await fetch(`${API_URL}/public/portal/${params.token}/request`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: note, preferred }) });
      const body = (await response.json().catch(() => ({}))) as { message?: string; error?: { message?: string } };
      if (!response.ok) throw new Error(body.error?.message || "That didn't send. Please call us.");
      setMessage(body.message || "Thanks! We got your request.");
      setNote("");
      setPreferred("");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't send.");
    } finally {
      setSending(false);
    }
  }

  if (!data) return <p className="p-6 text-sm text-muted">{error || "Loading…"}</p>;
  return (
    <div className="min-h-screen bg-paper">
      <div className="mx-auto grid max-w-2xl gap-3 p-4">
        <header className="rounded-xl border border-line bg-white px-5 py-4">
          <p className="text-lg font-semibold">{data.company.name}</p>
          <p className="text-sm text-muted">Hi {data.customer.firstName}, here&apos;s everything in one place.{data.company.phone ? ` Questions? Call ${data.company.phone}.` : ""}</p>
        </header>
        <Section title="Upcoming visits">
          {data.upcoming.length === 0 ? <Empty>Nothing scheduled right now.</Empty> : data.upcoming.map((j, i) => <Row key={i} left={j.title} right={j.when} />)}
        </Section>
        <Section title="Estimates">
          {data.estimates.length === 0 ? <Empty>No estimates.</Empty> : data.estimates.map((e) => <Row key={e.number} left={<a className="font-semibold text-accent hover:underline" href={e.url}>Estimate {e.number}</a>} right={e.status} />)}
        </Section>
        <Section title="Invoices">
          {data.invoices.length === 0 ? <Empty>No invoices.</Empty> : data.invoices.map((inv) => (
            <Row key={inv.number} left={`Invoice ${inv.number} · ${prettyDate(inv.createdAt)}`} right={inv.payUrl ? <a className="font-semibold text-accent hover:underline" href={inv.payUrl}>Pay {money(inv.balance)}</a> : `${money(inv.total)} · paid`} />
          ))}
        </Section>
        {data.plans.length ? (
          <Section title="Your plans">
            {data.plans.map((p, i) => <Row key={i} left={p.name} right={`${money(p.price)} ${p.billing}${p.nextBillDate ? ` · next ${prettyDate(p.nextBillDate)}` : ""}`} />)}
          </Section>
        ) : null}
        {data.canRequest ? (
          <Section title="Request service">
            <form onSubmit={send} className="grid gap-2 p-4">
              <textarea className="min-h-24 rounded-lg border border-line p-2 text-sm" placeholder="What do you need?" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} required />
              <input className="rounded-lg border border-line p-2 text-sm" placeholder="Best days or times (optional)" value={preferred} onChange={(e) => setPreferred(e.target.value)} maxLength={200} />
              <button type="submit" disabled={sending} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold disabled:opacity-60">{sending ? "Sending…" : "Send request"}</button>
              {message ? <p className="text-sm" role="status">{message}</p> : null}
            </form>
          </Section>
        ) : null}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-white">
      <h2 className="border-b border-line px-4 py-2 font-display text-base font-bold">{title}</h2>
      {children}
    </section>
  );
}
function Row({ left, right }: { left: React.ReactNode; right: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-sm last:border-b-0"><span className="min-w-0">{left}</span><span className="shrink-0 text-muted">{right}</span></div>;
}
function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-3 text-sm text-muted">{children}</p>;
}
