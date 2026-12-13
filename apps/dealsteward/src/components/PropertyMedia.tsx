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
        photos.set(key, data);
        if (!cancel) setPhoto(data);
      })
      .catch(() => {
        const miss = { found: false as const };
        photos.set(key, miss);
        if (!cancel) setPhoto(miss);
      });
    return () => { cancel = true; };
  }, [address, key]);
  return photo;
}

export function directionsUrl(address: string): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
}

function mapImage(lat: number, lng: number): string {
  const dLat = 0.008;
  const dLng = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const box = [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map((n) => n.toFixed(5)).join(",");
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/export?bbox=${box}&bboxSR=4326&imageSR=3857&size=480,240&format=png&f=image`;
}

function Placeholder({ address }: { address: string }) {
  return (
    <div className="flex h-full w-full items-end bg-[linear-gradient(160deg,#d7ebe6,#f4f5f7_55%,#e7eef8)] p-4 dark:bg-[linear-gradient(160deg,#16332f,#171b20)]" data-testid="house-placeholder">
      <p className="text-[13px] font-medium text-ink/80">{address}</p>
    </div>
  );
}

export function HouseThumb({ address, className = "" }: { address: string; className?: string }) {
  const photo = useHousePhoto(address);
  if (!address.trim() || address === "Address not set yet") return null;
  if (!photo || !photo.found) {
    return <span className={`block bg-[#d7ebe6] ${className}`} aria-hidden />;
  }
  return <img src={`data:${photo.contentType};base64,${photo.imageBase64}`} alt="" className={`object-cover ${className}`} />;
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
          <Placeholder address={address} />
        )}
        <span className="absolute left-3 top-3 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white">{photo ? label : "Looking up the house"}</span>
      </div>
      <div className="flex flex-wrap items-center gap-3 p-3">
        {point?.found ? (
          <img src={mapImage(point.lat, point.lng)} alt={`Map of ${address}`} className="h-16 w-28 rounded-lg border border-line object-cover" />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{address}</p>
          <p className="text-[11px] text-muted">{photo?.found ? photo.attribution : "A photo appears when a map point is found."}</p>
        </div>
        <a className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-2 text-[13px] font-semibold text-white" href={directionsUrl(address)} target="_blank" rel="noopener noreferrer">
          <Navigation size={14} /> Directions
        </a>
      </div>
    </div>
  );
}
