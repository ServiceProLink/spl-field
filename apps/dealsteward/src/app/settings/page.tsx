"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, fileToBase64, getToken, type Template } from "@/lib/api";

type Settings = {
  displayName: string;
  tagline: string;
  demo: boolean;
  checklist: string[];
  complianceTemplates: { name: string; note: string }[];
  aiTone: string;
  aiRules: string;
  a2p: { status: string; brand: string | null; campaign: string | null; ready: boolean; checklist: { item: string; done: boolean }[] };
  complianceDocs: { id: string; name: string; note: string }[];
};
type Person = { id: string; name: string; email: string; realtorRoleLabel: string };

export default function SettingsPage() {
  const router = useRouter();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [team, setTeam] = useState<Person[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [attestation, setAttestation] = useState("");
  const [checked, setChecked] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [tagline, setTagline] = useState("");
  const [checklistText, setChecklistText] = useState("");
  const [tone, setTone] = useState("");
  const [rules, setRules] = useState("");
  const [a2pStatus, setA2pStatus] = useState("not_started");
  const [brand, setBrand] = useState("");
  const [campaign, setCampaign] = useState("");
  const [board, setBoard] = useState("");
  const [boards, setBoards] = useState<{ id: string; boardName: string; status: string; notes: string }[]>([]);
  const [docName, setDocName] = useState("");
  const [docNote, setDocNote] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const [boot, current, people, library, mls] = await Promise.all([
      api<{ licenseAttestation: string }>("/dealsteward/bootstrap"),
      api<{ settings: Settings }>("/dealsteward/settings"),
      api<{ team: Person[] }>("/dealsteward/team"),
      api<{ templates: Template[] }>("/dealsteward/templates"),
      api<{ connections: { id: string; boardName: string; status: string; notes: string }[]; note: string }>("/dealsteward/mls-connections"),
    ]);
    setAttestation(boot.licenseAttestation);
    setSettings(current.settings);
    setDisplayName(current.settings.displayName);
    setTagline(current.settings.tagline);
    setChecklistText(current.settings.checklist.join("\n"));
    setTone(current.settings.aiTone);
    setRules(current.settings.aiRules);
    setA2pStatus(current.settings.a2p.status);
    setBrand(current.settings.a2p.brand || "");
    setCampaign(current.settings.a2p.campaign || "");
    setTeam(people.team);
    setTemplates(library.templates);
    setBoards(mls.connections);
    setNotice(mls.note);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [router]);

  async function upload(file: File | undefined) {
    if (!file) return;
    setError("");
    try {
      await api("/dealsteward/templates", {
        method: "POST",
        body: JSON.stringify({
          name: file.name.replace(/\.pdf$/i, ""),
          fileBase64: await fileToBase64(file),
          licenseAttestation: checked ? attestation : "",
        }),
      });
      setChecked(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    }
  }

  if (!settings) return <p className="text-muted">{error || "Loading brokerage settings…"}</p>;

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs uppercase tracking-[0.18em] text-brass">Brokerage</p>
        <h1 className="text-3xl">Settings</h1>
      </div>
      {error ? <p className="text-sm text-coral">{error}</p> : null}
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">Brokerage profile</h2>
        <p className="mt-1 text-sm text-muted">This name shows in the header and in signature notes. It starts blank for a new office. The sample brokerage is the only place with Harbor &amp; Pine already filled in.</p>
        <input className="mt-2 w-full rounded-lg border border-line px-3 py-2" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Brokerage name" />
        <input className="mt-2 w-full rounded-lg border border-line px-3 py-2" value={tagline} onChange={(event) => setTagline(event.target.value)} placeholder="Short line under the name" />
        <label className="mt-3 block text-sm">Starter checklist for new deals
          <textarea className="mt-1 min-h-28 w-full rounded-lg border border-line px-3 py-2" value={checklistText} onChange={(event) => setChecklistText(event.target.value)} />
        </label>
        <button className="mt-2 rounded-full bg-teal px-4 py-2 text-panel" onClick={() => api("/dealsteward/settings", { method: "PATCH", body: JSON.stringify({ displayName, tagline, checklist: checklistText.split("\n").map((line) => line.trim()).filter(Boolean) }) }).then(load).catch((err: Error) => setError(err.message))}>Save brokerage profile</button>
        {settings.demo ? <button className="ml-2 mt-2 rounded-full border border-line px-4 py-2" onClick={() => api("/dealsteward/demo/reset", { method: "POST" }).then(() => load()).catch((err: Error) => setError(err.message))}>Reset sample data</button> : null}
        <ul className="mt-3 text-sm text-muted">{settings.complianceTemplates.map((item) => <li key={item.name}>{item.name}. {item.note}</li>)}</ul>
      </section>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">Team</h2>
        <ul className="mt-2 divide-y divide-line text-sm">
          {team.map((person) => (
            <li key={person.id} className="flex justify-between py-2"><span>{person.name}</span><span className="text-muted">{person.realtorRoleLabel}</span></li>
          ))}
        </ul>
      </section>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">Your form library</h2>
        <p className="mt-1 text-sm text-muted">Upload a PDF your brokerage is licensed to use. DealSteward will not activate it until you attest to that license. Copyrighted Florida association forms are not included.</p>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
          <span>{attestation}</span>
        </label>
        <input className="mt-3 block text-sm" type="file" accept="application/pdf" onChange={(event) => upload(event.target.files?.[0])} />
        <ul className="mt-3 space-y-1 text-sm">
          {templates.map((item) => <li key={item.id}>{item.name} · {item.active ? "active" : "waiting on attestation"} · {item.fieldSchema.length} fields</li>)}
        </ul>
      </section>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">AI tone and rules</h2>
        <input className="mt-2 w-full rounded-lg border border-line px-3 py-2" value={tone} onChange={(event) => setTone(event.target.value)} placeholder="Tone, for example calm and specific" />
        <textarea className="mt-2 min-h-24 w-full rounded-lg border border-line px-3 py-2" value={rules} onChange={(event) => setRules(event.target.value)} placeholder="What the assistant must not say" />
        <button className="mt-2 rounded-full bg-teal px-4 py-2 text-panel" onClick={() => api("/dealsteward/settings", { method: "PATCH", body: JSON.stringify({ aiTone: tone, aiRules: rules, a2pStatus, a2pBrand: brand, a2pCampaign: campaign }) }).then(load).catch((err: Error) => setError(err.message))}>Save</button>
      </section>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">A2P 10DLC readiness</h2>
        <p className="mt-1 text-sm text-muted">Outbound texts stay blocked until this status is approved. This is the brokerage&apos;s recorded carrier registration, not a live lookup. Automated texts also wait for 8:00 AM–8:00 PM in the GoHighLevel timezone on this brokerage, which DealSteward treats as the recipient&apos;s local time. <a className="underline" href="/sms-terms">SMS terms</a>.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <select className="rounded-lg border border-line px-3 py-2" value={a2pStatus} onChange={(event) => setA2pStatus(event.target.value)}>
            {["not_started", "pending", "approved", "rejected"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
          </select>
          <input className="rounded-lg border border-line px-3 py-2" placeholder="Brand" value={brand} onChange={(event) => setBrand(event.target.value)} />
          <input className="rounded-lg border border-line px-3 py-2" placeholder="Campaign" value={campaign} onChange={(event) => setCampaign(event.target.value)} />
        </div>
        <ul className="mt-2 text-sm">{settings.a2p.checklist.map((item) => <li key={item.item}>{item.done ? "Ready" : "Open"} · {item.item}</li>)}</ul>
        <button className="mt-3 rounded-full bg-teal px-4 py-2 text-panel" onClick={() => api("/dealsteward/settings", { method: "PATCH", body: JSON.stringify({ aiTone: tone, aiRules: rules, a2pStatus, a2pBrand: brand, a2pCampaign: campaign }) }).then(load).catch((err: Error) => setError(err.message))}>Save registration</button>
      </section>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">Compliance documents</h2>
        <form className="mt-2 flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); api("/dealsteward/settings/compliance-docs", { method: "POST", body: JSON.stringify({ name: docName, note: docNote }) }).then(load).catch((err: Error) => setError(err.message)); }}>
          <input className="rounded-lg border border-line px-3 py-2" placeholder="Document name" value={docName} onChange={(event) => setDocName(event.target.value)} required />
          <input className="flex-1 rounded-lg border border-line px-3 py-2" placeholder="Note" value={docNote} onChange={(event) => setDocNote(event.target.value)} />
          <button className="rounded-full border border-teal px-4 py-2">Add</button>
        </form>
        <ul className="mt-2 text-sm">{settings.complianceDocs.map((doc) => <li key={doc.id}>{doc.name} — {doc.note}</li>)}</ul>
      </section>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">MLS boards</h2>
        <p className="mt-1 text-sm text-muted">{notice || "Live board sync is not in this release."}</p>
        <form className="mt-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); api("/dealsteward/mls-connections", { method: "POST", body: JSON.stringify({ boardName: board }) }).then(() => { setBoard(""); return load(); }).catch((err: Error) => setError(err.message)); }}>
          <input className="flex-1 rounded-lg border border-line px-3 py-2" placeholder="Board name" value={board} onChange={(event) => setBoard(event.target.value)} required />
          <button className="rounded-full border border-line px-4 py-2">Save board name</button>
        </form>
        <ul className="mt-2 text-sm">{boards.map((item) => <li key={item.id}>{item.boardName} · {item.status}. {item.notes}</li>)}</ul>
      </section>
    </div>
  );
}
