"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { api, fileToBase64, getToken, type Deal, type Pack } from "@/lib/api";
import { displayAddress } from "@/lib/format";

export default function ListingPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [deal, setDeal] = useState<Deal | null>(null);
  const [pack, setPack] = useState<Pack | null>(null);
  const [beds, setBeds] = useState("");
  const [baths, setBaths] = useState("");
  const [sqft, setSqft] = useState("");
  const [notes, setNotes] = useState("");
  const [copyText, setCopyText] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<{ deal: Deal; listingPacks: Pack[] }>(`/dealsteward/deals/${params.id}`)
      .then((data) => {
        setDeal(data.deal);
        setPack(data.listingPacks[0] ?? null);
      })
      .catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  async function ensurePack() {
    if (pack) return pack.id;
    const created = await api<{ pack: Pack }>(`/dealsteward/deals/${params.id}/listing-packs`, {
      method: "POST",
      body: JSON.stringify({ propertyFacts: { beds, baths, sqft, publicNotes: notes, address: deal?.propertyAddress } }),
    });
    setPack(created.pack);
    return created.pack.id;
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setError("");
    try {
      const packId = await ensurePack();
      const images = await Promise.all([...files].map(async (file) => ({ filename: file.name, contentType: file.type || "image/jpeg", dataBase64: await fileToBase64(file) })));
      const result = await api<{ pack: Pack }>(`/dealsteward/listing-packs/${packId}/photos`, { method: "POST", body: JSON.stringify({ images }) });
      setPack(result.pack);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    }
  }

  async function generate(packId = pack?.id) {
    if (!packId) return;
    setError("");
    try {
      const result = await api<{ pack: Pack }>(`/dealsteward/listing-packs/${packId}/generate`, { method: "POST" });
      setPack(result.pack);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not build the pack.");
    }
  }

  async function approveAndExport() {
    if (!pack) return;
    setError("");
    try {
      await api(`/dealsteward/listing-packs/${pack.id}/approve`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      const exported = await api<{ pack: Pack; copyText: string }>(`/dealsteward/listing-packs/${pack.id}/export`, { method: "POST" });
      setPack(exported.pack);
      setCopyText(exported.copyText);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export stays blocked until you approve.");
    }
  }

  if (!deal) return <p className="text-muted">{error || "Loading the listing pack…"}</p>;

  return (
    <div>
      <h1 className="text-3xl">Listing pack</h1>
      <p className="text-sm text-muted">{displayAddress(deal.propertyAddress)}. Remarks use the facts you enter. Nothing is exported until you approve it.</p>
      <DealNav id={deal.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-2xl border border-line bg-panel p-4">
          <h2 className="text-xl">Property facts and photos</h2>
          <div className="grid grid-cols-3 gap-2">
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Beds" value={beds} onChange={(event) => setBeds(event.target.value)} />
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Baths" value={baths} onChange={(event) => setBaths(event.target.value)} />
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Sq ft" value={sqft} onChange={(event) => setSqft(event.target.value)} />
          </div>
          <textarea className="min-h-20 w-full rounded-lg border border-line px-3 py-2" placeholder="Notes you can stand behind" value={notes} onChange={(event) => setNotes(event.target.value)} />
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(event) => upload(event.target.files)} />
          <div className="flex flex-wrap gap-2">
            <button className="rounded-full bg-teal px-4 py-2 text-panel" onClick={() => ensurePack().then((id) => generate(id)).catch((err: Error) => setError(err.message))}>Sort photos and write remarks</button>
          </div>
          <ol className="space-y-1 text-sm">
            {(pack?.photoOrder ?? []).map((photo, index) => <li key={`${photo.filename}-${index}`}>{index + 1}. {photo.room} — {photo.caption}</li>)}
          </ol>
        </section>
        <section className="rounded-2xl border border-line bg-panel p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl">Board field sheet</h2>
            <span className="text-xs uppercase text-brass">{pack?.approvalStatus || "draft"}</span>
          </div>
          <h3 className="mt-3 text-base">Public remarks</h3>
          <p className="text-sm">{pack?.publicRemarks || "Generate the pack to draft remarks from your facts."}</p>
          <h3 className="mt-3 text-base">Private broker remarks</h3>
          <p className="text-sm">{pack?.brokerRemarks || "—"}</p>
          <ul className="mt-3 list-disc pl-5 text-sm">{(pack?.featureHighlights ?? []).map((item) => <li key={item}>{item}</li>)}</ul>
          <button className="mt-4 rounded-full bg-ink px-4 py-2 text-panel" disabled={!pack?.publicRemarks} onClick={approveAndExport}>Approve & copy field sheet</button>
          {copyText ? <textarea className="mt-3 min-h-40 w-full rounded-lg border border-line px-3 py-2 text-sm" readOnly value={copyText} /> : null}
        </section>
      </div>
    </div>
  );
}
