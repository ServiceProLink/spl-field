"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { CommissionPanel, FileReviewPanel, SharePanel, SignatureTools } from "@/components/OfficePanels";
import { api, fetchPdfBlob, fileToBase64, getToken } from "@/lib/api";

type Doc = { id: string; name: string; fileUrl: string; category: string; version: number; reviewStatus: string; reviewNotes: string | null; signatureStatus?: string | null; signedAt?: string | null };

export default function DocumentsPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [review, setReview] = useState("");
  const [category, setCategory] = useState("disclosure");
  const [error, setError] = useState("");
  const [viewer, setViewer] = useState<{ title: string; url: string } | null>(null);

  async function load() {
    const data = await api<{ documents: Doc[]; dealReview: { status: string } }>(`/dealsteward/deals/${params.id}/documents`);
    setDocs(data.documents);
    setReview(data.dealReview.status);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  return (
    <div>
      <h1 className="text-3xl">Document vault</h1>
      <p className="text-sm text-muted">Deal review: {review.replaceAll("_", " ")}</p>
      <DealNav id={params.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <label className="text-sm">Category
        <select className="ml-2 rounded-lg border border-line px-2 py-1" value={category} onChange={(event) => setCategory(event.target.value)}>
          {["contract", "addendum", "disclosure", "earnest_money_receipt", "inspection_report", "appraisal", "title_commitment", "closing_disclosure", "other"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
        </select>
      </label>
      <input className="mt-3 block text-sm" type="file" onChange={async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        try {
          await api(`/dealsteward/deals/${params.id}/documents`, { method: "POST", body: JSON.stringify({ name: file.name, category, contentType: file.type || "application/octet-stream", fileBase64: await fileToBase64(file) }) });
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : "Upload failed.");
        }
      }} />
      {docs.length === 0 ? <p className="mt-4 text-sm text-muted">No documents in the vault yet. Upload the brokerage&apos;s own disclosure or contract file.</p> : null}
      <ul className="mt-4 space-y-2 text-sm">
        {docs.map((doc) => (
          <li key={doc.id} className="rounded-xl border border-line bg-panel px-3 py-2">
            {doc.name} · v{doc.version} · {doc.category.replaceAll("_", " ")} · {doc.signatureStatus === "signed" ? `Signed ${doc.signedAt?.slice(0, 10) ?? ""}` : doc.reviewStatus.replaceAll("_", " ")}
            {doc.reviewNotes ? ` — ${doc.reviewNotes}` : ""}
            {" "}
            <button type="button" className="font-semibold text-teal" onClick={() => fetchPdfBlob(doc.fileUrl).then((url) => setViewer((current) => { if (current) URL.revokeObjectURL(current.url); return { title: doc.name, url }; })).catch((err: Error) => setError(err.message))}>View</button>
          </li>
        ))}
      </ul>
      {viewer ? (
        <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="vault-viewer">
          <h2 className="text-lg font-semibold">{viewer.title}</h2>
          <iframe title={viewer.title} src={viewer.url} className="mt-3 h-[70vh] w-full rounded-lg border border-line bg-white" />
        </section>
      ) : null}
      <SignatureTools dealId={params.id} />
      <FileReviewPanel dealId={params.id} />
      <CommissionPanel dealId={params.id} />
      <SharePanel dealId={params.id} />
    </div>
  );
}
