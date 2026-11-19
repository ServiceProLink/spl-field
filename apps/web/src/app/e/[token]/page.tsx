"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

export default function PublicEstimatePage() {
  const params = useParams<{ token: string }>();
  const [html, setHtml] = useState("");
  const [optionId, setOptionId] = useState("");
  const [name, setName] = useState("");
  const [done, setDone] = useState("");
  useEffect(() => {
    fetch(`${API_URL}/public/estimates/${params.token}`).then((response) => response.json()).then((data: { estimate: { options: { id: string }[] } }) => {
      setOptionId(data.estimate.options[0]?.id ?? "");
    }).catch(() => undefined);
    fetch(`${API_URL}/public/estimates/${params.token}/page`).then((response) => response.text()).then(setHtml).catch(() => setHtml(""));
  }, [params.token]);
  return (
    <div className="mx-auto max-w-3xl p-4">
      <div dangerouslySetInnerHTML={{ __html: html.replace(/^[\s\S]*<main>/, "<div>").replace("</main>", "</div>") }} />
      <form
        className="mt-4 rounded-lg border border-line bg-white p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void fetch(`${API_URL}/public/estimates/${params.token}/approve`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ optionId, signerName: name }),
          }).then(async (response) => {
            if (!response.ok) { setDone("Choose an option and type your name."); return; }
            setDone("Approved. Nothing was emailed or texted.");
          });
        }}
      >
        <h2 className="text-sm font-medium">Approve online</h2>
        <label className="mt-2 block text-[12px]">Option id <input className="mt-1 h-8 w-full rounded-full border border-line px-3" value={optionId} onChange={(event) => setOptionId(event.target.value)} /></label>
        <label className="mt-2 block text-[12px]">Type your name <input className="mt-1 h-8 w-full rounded-full border border-line px-3" value={name} onChange={(event) => setName(event.target.value)} required /></label>
        <button className="mt-3 rounded-full bg-accent px-4 py-2 text-[12px] font-semibold text-white" type="submit">Approve</button>
        {done ? <p className="mt-2 text-xs">{done}</p> : null}
      </form>
    </div>
  );
}
