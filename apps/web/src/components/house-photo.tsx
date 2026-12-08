"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type PhotoResponse = { found: true; source: "streetview" | "satellite"; contentType: string; imageBase64: string; attribution: string } | { found: false };

/** Photo of the house at an address: Street View when Google has that API on, otherwise a satellite image. */
export function HousePhoto({ address, className = "" }: { address: string; className?: string }) {
  const [photo, setPhoto] = useState<PhotoResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const query = address.trim();
    if (query.length < 8) {
      setPhoto(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void api<PhotoResponse>(`/geocode/house-photo?q=${encodeURIComponent(query)}`)
        .then((data) => { if (!cancelled) setPhoto(data); })
        .catch(() => { if (!cancelled) setPhoto({ found: false }); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 700);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [address]);

  if (!photo && !loading) return null;
  if (loading && !photo) return <p className={`text-xs text-muted ${className}`}>Loading photo of the house…</p>;
  if (!photo || !photo.found) return null;
  return (
    <figure className={className} data-testid="house-photo">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`data:${photo.contentType};base64,${photo.imageBase64}`} alt={`Photo of ${address}`} className="h-44 w-full rounded-lg border border-line object-cover" />
      <figcaption className="mt-1 text-[11px] text-muted">{photo.source === "streetview" ? "Street View" : "Satellite view"} · {photo.attribution}</figcaption>
    </figure>
  );
}
