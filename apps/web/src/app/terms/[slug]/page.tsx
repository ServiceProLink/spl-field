"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

export default function TermsPage() {
  const params = useParams<{ slug: string }>();
  const [html, setHtml] = useState("");
  useEffect(() => {
    fetch(`${API_URL}/public/companies/${params.slug}/terms`).then((response) => response.text()).then(setHtml).catch(() => setHtml(""));
  }, [params.slug]);
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
