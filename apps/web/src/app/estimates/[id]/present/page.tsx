"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL, api } from "@/lib/api";

export default function PresentPage() {
  const params = useParams<{ id: string }>();
  const [token, setToken] = useState("");
  const [layout, setLayout] = useState("simple");
  useEffect(() => {
    api<{ estimate: { publicToken: string; layout: string } }>(`/estimates/${params.id}`).then((data) => {
      setToken(data.estimate.publicToken);
      setLayout(data.estimate.layout);
    }).catch(() => setToken(""));
  }, [params.id]);
  if (!token) return <p className="text-xs text-muted">Loading the customer view…</p>;
  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <Link href={`/estimates/${params.id}`} className="text-[12px] text-accent">Close</Link>
        <div className="flex gap-2 text-[12px]">
          {["simple", "side", "stacked"].map((item) => <button key={item} className={layout === item ? "font-semibold text-accent" : ""} type="button" onClick={() => setLayout(item)}>{item}</button>)}
          <a className="rounded-full border border-accent px-3 py-1 text-accent" href={`${API_URL}/public/estimates/${token}/document.pdf`}>Download PDF</a>
        </div>
      </div>
      <iframe title="Customer estimate" className="min-h-[800px] w-full rounded-lg border border-line bg-white" src={`${API_URL}/public/estimates/${token}/page?layout=${layout}`} />
    </div>
  );
}
