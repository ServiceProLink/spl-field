"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Agent = { name: string; email: string; phone: string; license: string };

const SOURCES = [
  { id: "zillow", label: "Zillow" },
  { id: "realtor_com", label: "Realtor.com" },
  { id: "google_ppc", label: "Google PPC" },
  { id: "meta", label: "Meta" },
  { id: "zapier_ghl", label: "Zapier / GHL" },
  { id: "sphere", label: "Sphere" },
  { id: "other", label: "Other" },
] as const;

const field = "mt-1 h-10 w-full rounded-lg border border-line bg-white px-3 text-sm";

export default function OnboardingFormPage() {
  const params = useParams<{ token: string }>();
  const [boot, setBoot] = useState<{ label: string; demo: boolean; submitted: boolean; brokerageName: string } | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState("brokerage");
  const [brokerageName, setBrokerageName] = useState("");
  const [state, setState] = useState("FL");
  const [brokerageLicense, setBrokerageLicense] = useState("");
  const [mlsBoard, setMlsBoard] = useState("");
  const [mlsBoardId, setMlsBoardId] = useState("");
  const [managingBrokerName, setManagingBrokerName] = useState("");
  const [managingBrokerEmail, setManagingBrokerEmail] = useState("");
  const [managingBrokerPhone, setManagingBrokerPhone] = useState("");
  const [tcName, setTcName] = useState("");
  const [tcEmail, setTcEmail] = useState("");
  const [tcPhone, setTcPhone] = useState("");
  const [agents, setAgents] = useState<Agent[]>([{ name: "", email: "", phone: "", license: "" }]);
  const [logoNote, setLogoNote] = useState("");
  const [primaryColor, setPrimaryColor] = useState("#0f6e62");
  const [accentColor, setAccentColor] = useState("#101418");
  const [leadSources, setLeadSources] = useState<string[]>([]);
  const [leadSourceNotes, setLeadSourceNotes] = useState("");
  const [esignPreference, setEsignPreference] = useState("built_in");
  const [documentSetup, setDocumentSetup] = useState("");
  const [smsNotes, setSmsNotes] = useState("");
  const [emailNotes, setEmailNotes] = useState("");

  useEffect(() => {
    api<{ label: string; demo: boolean; submitted: boolean; brokerageName: string }>(`/dealsteward/onboarding/${params.token}`)
      .then((data) => {
        setBoot(data);
        if (data.brokerageName) setBrokerageName(data.brokerageName.replace(" (Demo)", ""));
      })
      .catch((err: Error) => setError(err.message));
  }, [params.token]);

  function toggleSource(id: string) {
    setLeadSources((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/dealsteward/onboarding/${params.token}`, {
        method: "POST",
        body: JSON.stringify({
          kind, brokerageName, state, brokerageLicense, mlsBoard, mlsBoardId,
          managingBrokerName, managingBrokerEmail, managingBrokerPhone,
          tcName, tcEmail, tcPhone, agents, logoNote, primaryColor, accentColor,
          leadSources, leadSourceNotes, esignPreference, documentSetup, smsNotes, emailNotes,
        }),
      });
      setDone(boot?.demo ? "Saved on the sample brokerage. Nothing was emailed." : "Thanks. The managing broker can review this submission in DealSteward.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit that form.");
    } finally {
      setBusy(false);
    }
  }

  if (!boot && !error) return <main className="mx-auto max-w-2xl px-4 py-10 text-muted">Opening the onboarding form…</main>;

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-10" data-testid="onboarding-form">
      <p className="text-xs uppercase tracking-[0.16em] text-brass">DealSteward onboarding</p>
      <h1 className="mt-2 text-3xl">{boot?.label || "Brokerage intake"}</h1>
      <p className="mt-2 text-sm text-muted">For a brokerage or a solo realtor. This form does not text or email anyone.</p>
      {boot?.demo ? <p className="mt-2 text-sm text-teal">Harbor & Pine demo preview. You can submit more than once.</p> : null}
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {boot?.submitted && !boot.demo ? <p className="mt-4 text-sm">This link was already submitted.</p> : null}
      {done ? <p className="mt-4 text-sm" data-testid="onboarding-thanks">{done}</p> : boot && !(boot.submitted && !boot.demo) ? (
        <form className="mt-6 space-y-5" onSubmit={submit}>
          <fieldset className="space-y-3 rounded-2xl border border-line bg-panel p-4">
            <legend className="px-1 text-sm font-semibold">Brokerage</legend>
            <label className="block text-sm">I am onboarding
              <select className={field} value={kind} onChange={(event) => setKind(event.target.value)}>
                <option value="brokerage">A brokerage or team</option>
                <option value="solo">As a solo realtor</option>
              </select>
            </label>
            <label className="block text-sm">Brokerage or team name
              <input className={field} value={brokerageName} onChange={(event) => setBrokerageName(event.target.value)} required data-testid="onboarding-name" />
            </label>
            <label className="block text-sm">State
              <input className={field} value={state} onChange={(event) => setState(event.target.value)} />
            </label>
            <label className="block text-sm">Brokerage license
              <input className={field} value={brokerageLicense} onChange={(event) => setBrokerageLicense(event.target.value)} />
            </label>
            <label className="block text-sm">MLS board
              <input className={field} value={mlsBoard} onChange={(event) => setMlsBoard(event.target.value)} placeholder="Northeast Florida MLS" />
            </label>
            <label className="block text-sm">MLS board id
              <input className={field} value={mlsBoardId} onChange={(event) => setMlsBoardId(event.target.value)} />
            </label>
          </fieldset>
          <fieldset className="space-y-3 rounded-2xl border border-line bg-panel p-4">
            <legend className="px-1 text-sm font-semibold">Managing broker and coordinator</legend>
            <label className="block text-sm">Managing broker name<input className={field} value={managingBrokerName} onChange={(event) => setManagingBrokerName(event.target.value)} /></label>
            <label className="block text-sm">Managing broker email<input className={field} type="email" value={managingBrokerEmail} onChange={(event) => setManagingBrokerEmail(event.target.value)} /></label>
            <label className="block text-sm">Managing broker phone<input className={field} value={managingBrokerPhone} onChange={(event) => setManagingBrokerPhone(event.target.value)} /></label>
            <label className="block text-sm">Transaction coordinator name<input className={field} value={tcName} onChange={(event) => setTcName(event.target.value)} /></label>
            <label className="block text-sm">Transaction coordinator email<input className={field} type="email" value={tcEmail} onChange={(event) => setTcEmail(event.target.value)} /></label>
            <label className="block text-sm">Transaction coordinator phone<input className={field} value={tcPhone} onChange={(event) => setTcPhone(event.target.value)} /></label>
          </fieldset>
          <fieldset className="space-y-3 rounded-2xl border border-line bg-panel p-4">
            <legend className="px-1 text-sm font-semibold">Agent roster</legend>
            {agents.map((agent, index) => (
              <div key={index} className="grid gap-2 md:grid-cols-2">
                <input className={field} placeholder="Name" value={agent.name} onChange={(event) => setAgents(agents.map((row, rowIndex) => rowIndex === index ? { ...row, name: event.target.value } : row))} />
                <input className={field} placeholder="Email" value={agent.email} onChange={(event) => setAgents(agents.map((row, rowIndex) => rowIndex === index ? { ...row, email: event.target.value } : row))} />
                <input className={field} placeholder="Phone" value={agent.phone} onChange={(event) => setAgents(agents.map((row, rowIndex) => rowIndex === index ? { ...row, phone: event.target.value } : row))} />
                <input className={field} placeholder="License" value={agent.license} onChange={(event) => setAgents(agents.map((row, rowIndex) => rowIndex === index ? { ...row, license: event.target.value } : row))} />
              </div>
            ))}
            <button type="button" className="text-sm font-medium text-teal" onClick={() => setAgents([...agents, { name: "", email: "", phone: "", license: "" }])}>Add another agent</button>
          </fieldset>
          <fieldset className="space-y-3 rounded-2xl border border-line bg-panel p-4">
            <legend className="px-1 text-sm font-semibold">Branding</legend>
            <label className="block text-sm">Logo notes
              <input className={field} value={logoNote} onChange={(event) => setLogoNote(event.target.value)} placeholder="File name or where the logo lives" />
            </label>
            <label className="block text-sm">Primary color<input className={field} value={primaryColor} onChange={(event) => setPrimaryColor(event.target.value)} /></label>
            <label className="block text-sm">Accent color<input className={field} value={accentColor} onChange={(event) => setAccentColor(event.target.value)} /></label>
          </fieldset>
          <fieldset className="space-y-3 rounded-2xl border border-line bg-panel p-4">
            <legend className="px-1 text-sm font-semibold">Lead sources</legend>
            <div className="flex flex-wrap gap-2">
              {SOURCES.map((source) => (
                <label key={source.id} className="flex items-center gap-2 rounded-full border border-line px-3 py-1 text-sm">
                  <input type="checkbox" checked={leadSources.includes(source.id)} onChange={() => toggleSource(source.id)} />
                  {source.label}
                </label>
              ))}
            </div>
            <label className="block text-sm">Lead source notes
              <textarea className="mt-1 min-h-16 w-full rounded-lg border border-line px-3 py-2" value={leadSourceNotes} onChange={(event) => setLeadSourceNotes(event.target.value)} />
            </label>
          </fieldset>
          <fieldset className="space-y-3 rounded-2xl border border-line bg-panel p-4">
            <legend className="px-1 text-sm font-semibold">Documents, e-sign, and outbound notes</legend>
            <label className="block text-sm">E-sign preference
              <select className={field} value={esignPreference} onChange={(event) => setEsignPreference(event.target.value)}>
                <option value="built_in">Built-in e-sign</option>
                <option value="docusign">DocuSign</option>
                <option value="dotloop">Dotloop</option>
              </select>
            </label>
            <label className="block text-sm">Document setup
              <textarea className="mt-1 min-h-16 w-full rounded-lg border border-line px-3 py-2" value={documentSetup} onChange={(event) => setDocumentSetup(event.target.value)} placeholder="Which forms you already use, and who uploads them" />
            </label>
            <label className="block text-sm">Outbound SMS notes
              <textarea className="mt-1 min-h-16 w-full rounded-lg border border-line px-3 py-2" value={smsNotes} onChange={(event) => setSmsNotes(event.target.value)} />
            </label>
            <label className="block text-sm">Outbound email notes
              <textarea className="mt-1 min-h-16 w-full rounded-lg border border-line px-3 py-2" value={emailNotes} onChange={(event) => setEmailNotes(event.target.value)} />
            </label>
          </fieldset>
          <button className="h-11 w-full rounded-lg bg-teal text-sm font-semibold text-white" type="submit" disabled={busy} data-testid="onboarding-submit">{busy ? "Saving…" : "Submit onboarding"}</button>
        </form>
      ) : null}
    </main>
  );
}
