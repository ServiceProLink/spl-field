"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type PhotoResponse = { found: true; source: "streetview" | "satellite"; contentType: string; imageBase64: string; attribution: string; exact?: boolean; marker?: { x: number; y: number } | null } | { found: false };

/** Photo of the house at an address: Street View when Google has that API on, otherwise a satellite image. */
export function HousePhoto({ address, className = "", estimateId }: { address: string; className?: string; estimateId?: string }) {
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
      void api<PhotoResponse>(`/geocode/house-photo?q=${encodeURIComponent(query)}${estimateId ? `&estimateId=${encodeURIComponent(estimateId)}` : ""}`)
        .then((data) => { if (!cancelled) setPhoto(data); })
        .catch(() => { if (!cancelled) setPhoto({ found: false }); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 700);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [address, estimateId]);

  if (!photo && !loading) return null;
  if (loading && !photo) return <p className={`text-xs text-muted ${className}`}>Loading photo of the house…</p>;
  if (!photo || !photo.found) return null;
  return (
    <figure className={className} data-testid="house-photo">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <div className="relative">
        <img src={`data:${photo.contentType};base64,${photo.imageBase64}`} alt={`Photo of ${address}`} className="h-44 w-full rounded-lg border border-line object-cover" />
        {photo.marker ? (
          <span aria-hidden className="pointer-events-none absolute" style={{ left: `${photo.marker.x * 100}%`, top: `${photo.marker.y * 100}%`, transform: "translate(-50%, -100%)" }} data-testid="house-photo-marker">
            <svg width="26" height="34" viewBox="0 0 26 34"><path d="M13 33C13 33 25 20 25 12.5A12 12 0 0 0 1 12.5C1 20 13 33 13 33Z" fill="#ff7a1a" stroke="#fff" strokeWidth="2" /><circle cx="13" cy="12.5" r="4.5" fill="#fff" /></svg>
          </span>
        ) : null}
      </div>
      <figcaption className="mt-1 text-[11px] text-muted">{photo.source === "streetview" ? "Street View" : "Satellite view, pin on the house"} · {photo.attribution}{photo.exact === false ? " · Approximate spot. Check the house number." : ""}</figcaption>
    </figure>
  );
}
