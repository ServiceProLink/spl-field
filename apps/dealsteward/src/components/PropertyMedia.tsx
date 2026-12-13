"use client";

import { useEffect, useState } from "react";
import { Navigation } from "lucide-react";
import { api } from "@/lib/api";

type Photo = { found: true; source: "streetview" | "satellite"; contentType: string; imageBase64: string; attribution: string } | { found: false };
type Point = { found: true; lat: number; lng: number } | { found: false };

const photos = new Map<string, Photo>();

function useHousePhoto(address: string): Photo | null {
  const key = address.trim().toLowerCase();
  const [photo, setPhoto] = useState<Photo | null>(photos.get(key) ?? null);
  useEffect(() => {
    if (key.replace(/[,\s]/g, "").length < 8) return;
    const cached = photos.get(key);
    if (cached) {
      setPhoto(cached);
      return;
    }
    let cancel = false;
    api<Photo>(`/geocode/house-photo?q=${encodeURIComponent(address.trim())}`)
      .then((data) => {
        if (data.found) photos.set(key, data);
        if (!cancel) setPhoto(data);
      })
      .catch(() => {
        if (!cancel) setPhoto({ found: false });
      });
    return () => { cancel = true; };
  }, [address, key]);
  return photo;
}

export function directionsUrl(address: string): string {
  // A normal Google Maps link. This does not call the Directions API.
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
}

function mapImage(lat: number, lng: number): string {
  const dLat = 0.008;
  const dLng = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const box = [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map((n) => n.toFixed(5)).join(",");
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/export?bbox=${box}&bboxSR=4326&imageSR=3857&size=480,240&format=png&f=image`;
}

function streetLine(address: string): string {
  const line = address.split(",")[0]?.trim();
  if (!line || ["address not set yet", "address tbd", "buy", "sell", "both"].includes(line.toLowerCase())) return "Address TBD";
  return line;
}

function DesignedThumb({ label, className = "" }: { label: string; className?: string }) {
  return (
    <span className={`relative flex items-end overflow-hidden bg-[linear-gradient(145deg,#e7f3ef_0%,#f7f4ee_55%,#e7eef6_100%)] px-2 py-1.5 ${className}`} data-testid="house-placeholder">
      <svg viewBox="0 0 64 40" className="pointer-events-none absolute inset-0 h-full w-full text-[#0f6e62]/25" aria-hidden>
        <path d="M8 24 L32 8 L56 24" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M16 24 V36 H48 V24" fill="currentColor" opacity="0.35" />
        <path d="M28 36 V26 H36 V36" fill="#f7f4ee" />
      </svg>
      <span className="relative truncate text-[10px] font-medium text-[#143f34]">{label}</span>
    </span>
  );
}

export function HouseThumb({ address, className = "" }: { address: string; className?: string }) {
  const photo = useHousePhoto(address);
  if (photo?.found) {
    return <img src={`data:${photo.contentType};base64,${photo.imageBase64}`} alt="" className={`object-cover ${className}`} />;
  }
  return <DesignedThumb label={streetLine(address)} className={className} />;
}

export function PropertyHero({ address }: { address: string }) {
  const photo = useHousePhoto(address);
  const [point, setPoint] = useState<Point | null>(null);
  useEffect(() => {
    if (address.trim().length < 8) return;
    let cancel = false;
    api<Point>(`/geocode/locate?q=${encodeURIComponent(address.trim())}`)
      .then((data) => { if (!cancel) setPoint(data); })
      .catch(() => { if (!cancel) setPoint({ found: false }); });
    return () => { cancel = true; };
  }, [address]);
  const label = photo?.found ? (photo.source === "streetview" ? "Street View" : "Satellite") : "Map";
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-panel" data-testid="property-hero">
      <div className="relative h-56 sm:h-72">
        {photo?.found ? (
          <img src={`data:${photo.contentType};base64,${photo.imageBase64}`} alt={`Front of ${address}`} className="h-full w-full object-cover" />
        ) : (
          <DesignedThumb label={streetLine(address)} className="h-full w-full p-4 text-[13px]" />
        )}
        <span className="absolute left-3 top-3 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white">{photo ? label : "Looking up the house"}</span>
      </div>
      <div className="flex flex-wrap items-center gap-3 p-3">
        {point?.found ? (
          <img src={mapImage(point.lat, point.lng)} alt={`Map of ${address}`} className="h-16 w-28 rounded-lg border border-line object-cover" />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{streetLine(address)}</p>
          <p className="text-[11px] text-muted">{photo?.found ? photo.attribution : "A photo appears when a map point is found."}</p>
        </div>
        {address.trim().length >= 8 ? (
          <a className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-2 text-[13px] font-semibold text-white" href={directionsUrl(address)} target="_blank" rel="noopener noreferrer">
            <Navigation size={14} /> Directions
          </a>
        ) : null}
      </div>
    </div>
  );
}
