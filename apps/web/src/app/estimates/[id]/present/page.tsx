"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SendDialog } from "@/components/estimate-send";
import { API_URL, api } from "@/lib/api";

type Estimate = {
  id: string;
  number: string;
  status: string;
  layout: string;
  publicToken: string;
  jobId: string | null;
  customer: { firstName: string; lastName: string; phone: string | null; phoneType?: string; smsOptedOut?: boolean; email: string | null } | null;
};

export default function PresentPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [layout, setLayout] = useState("simple");
  const [sendOpen, setSendOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [missing, setMissing] = useState(false);
  const [frameHeight, setFrameHeight] = useState(900);
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data = event.data as { type?: string; height?: number } | null;
      if (data?.type === "spl-estimate-height" && typeof data.height === "number" && data.height > 200) setFrameHeight((current) => (Math.abs(current - data.height!) > 1 ? Math.min(Math.ceil(data.height!), 20000) : current));
    }
    window.addEventListener("message", onMessage);
    // The iframe can finish loading before this page hydrates; ask it for its height again.
    for (const frame of Array.from(document.querySelectorAll("iframe"))) frame.contentWindow?.postMessage({ type: "spl-estimate-ping" }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);

  function load() {
    api<{ estimate: Estimate }>(`/estimates/${params.id}`).then((data) => {
      if (!data?.estimate) { setMissing(true); return; }
      setMissing(false);
      setEstimate(data.estimate);
      setLayout(data.estimate.layout || "simple");
    }).catch(() => { setEstimate(null); setMissing(true); });
  }
  useEffect(() => { load(); }, [params.id]);

  if (!estimate && missing) return <p className="text-xs text-muted">This estimate couldn&apos;t be loaded. It may have been removed, or you may not have access to it. <Link href="/estimates" className="text-accent">Back to estimates</Link></p>;
  if (!estimate) return <p className="text-xs text-muted">Loading the customer view…</p>;
  const token = estimate.publicToken;
  const sent = estimate.status === "awaiting_approval" || estimate.status === "customer_approved";
  const approved = estimate.status === "customer_approved";
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <Link href={`/estimates/${params.id}`} className="text-[12px] text-accent">Close</Link>
          <h1 className="text-xl font-medium">Review & send</h1>
          <p className="text-[12px] text-muted">This is the customer view (the same page the text and email link opens). Unit cost and profit are never shown here, in the PDF, or in the message.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {["simple", "side", "stacked"].map((item) => (
            <button key={item} className={layout === item ? "font-semibold text-accent" : ""} type="button" onClick={() => setLayout(item)}>{item}</button>
          ))}
          <a className="rounded-full border border-accent px-3 py-1 text-accent" href={`${API_URL}/public/estimates/${token}/document.pdf`}>Download PDF</a>
          <Button type="button" onClick={() => setSendOpen(true)}>Send</Button>
        </div>
      </div>
      <p className="mb-3 rounded bg-tint px-3 py-2 text-[12px] font-medium">
        {approved
          ? "The customer approved. Next: convert this estimate to a job."
          : sent
            ? "Waiting for customer approval. You can open their approval page or send again."
            : "Step 2 of 3: Review this preview, then send by text or email (mocked). After they approve, convert it to a job."}
      </p>
      {message ? (
        <p className="mb-3 rounded border border-line bg-white px-3 py-2 text-[12px]">
          {message}{" "}
          {sent || message.includes("outbox") ? (
            <>
              <a className="text-accent" href={`/e/${token}`} target="_blank" rel="noreferrer">Open customer approval page</a>
              {approved || estimate.jobId ? null : "."}
            </>
          ) : null}
        </p>
      ) : null}
      {approved && !estimate.jobId ? (
        <div className="mb-3">
          <Button type="button" onClick={() => void api<{ jobId: string }>(`/estimates/${estimate.id}/copy`, { method: "POST" }).then((result) => { if (result.jobId) router.push(`/jobs/${result.jobId}`); })}>Convert to job</Button>
        </div>
      ) : null}
      <iframe title="Customer estimate" className="w-full rounded-lg border border-line bg-white" style={{ height: frameHeight }} onLoad={(event) => event.currentTarget.contentWindow?.postMessage({ type: "spl-estimate-ping" }, "*")} src={`${API_URL}/public/estimates/${token}/page?layout=${layout}&embed=1`} />
      {sendOpen ? (
        <SendDialog
          estimate={estimate}
          onClose={() => setSendOpen(false)}
          onDone={(text) => { setMessage(text); setSendOpen(false); load(); }}
        />
      ) : null}
    </div>
  );
}
