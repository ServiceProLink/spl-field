"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

export default function TermsVersionPage() {
  const params = useParams<{ slug: string; version: string }>();
  const [html, setHtml] = useState("");
  useEffect(() => {
    fetch(`${API_URL}/public/companies/${params.slug}/terms/v/${params.version}`).then((response) => response.text()).then(setHtml).catch(() => setHtml(""));
  }, [params.slug, params.version]);
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
