"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

export type MapAddress = { address1?: string | null; city?: string | null; state?: string | null; postalCode?: string | null };

type Located =
  | { found: true; lat: number; lng: number; precision: "address" | "street" | "zip" | "town"; source: string }
  | { found: false; reason: string };

/** One line for links and lookups; empty when there is nothing to look up. */
export function addressLine(address: MapAddress): string {
  const street = (address.address1 ?? "").trim();
  const city = (address.city ?? "").trim();
  const tail = [(address.state ?? "").trim(), (address.postalCode ?? "").trim()].filter(Boolean).join(" ");
  if (!street && !city && !(address.postalCode ?? "").trim()) return "";
  return [street, city, tail].filter(Boolean).join(", ");
}

/** Keyless Google Maps links (no API key involved): turn-by-turn and a plain search pin. */
export function directionsUrl(line: string): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(line)}`;
}
export function openInMapsUrl(line: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(line)}`;
}
/** Android phones hand geo: links to whatever maps app the tech uses. */
export function geoUrl(line: string, point?: { lat: number; lng: number }): string {
  return point ? `geo:${point.lat.toFixed(6)},${point.lng.toFixed(6)}?q=${encodeURIComponent(line)}` : `geo:0,0?q=${encodeURIComponent(line)}`;
}

export function AddressMap({ address, editHref, label = "Location", pin }: { address: MapAddress; editHref?: string; label?: string; pin?: { lat: number; lng: number } | null }) {
  const line = addressLine(address);
  const host = useRef<HTMLDivElement | null>(null);
  const [spot, setSpot] = useState<Located | null>(null);
  const [note, setNote] = useState("");
  const [android, setAndroid] = useState(false);

  useEffect(() => { setAndroid(/android/i.test(navigator.userAgent)); }, []);

  useEffect(() => {
    let cancelled = false;
    setSpot(null);
    // A pin confirmed or dragged on the satellite view wins over the address lookup.
    if (pin) { setSpot({ found: true, lat: pin.lat, lng: pin.lng, precision: "address" } as Located); return; }
    if (!line) return;
    api<Located>(`/geocode/locate?q=${encodeURIComponent(line)}`)
      .then((result) => { if (!cancelled) setSpot(result); })
      .catch(() => { if (!cancelled) setSpot({ found: false, reason: "lookup_failed" }); });
    return () => { cancelled = true; };
  }, [line, pin?.lat, pin?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!spot?.found || !host.current) return;
    let cancelled = false;
    let map: LeafletMap | null = null;
    const el = host.current;
    loadLeaflet().then((L) => {
      if (cancelled) return;
      const exact = spot.precision === "address";
      map = L.map(el).setView([spot.lat, spot.lng], exact ? 16 : spot.precision === "street" ? 15 : 12);
      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap", maxZoom: 19 });
      tiles.on("tileerror", () => setNote("Map tiles did not load. The buttons below still work."));
      tiles.on("tileload", () => setNote(""));
      tiles.addTo(map);
      L.marker([spot.lat, spot.lng], {
        icon: L.divIcon({
          className: "",
          html: `<span data-testid="address-map-pin" style="display:block;width:18px;height:18px;border-radius:999px 999px 999px 0;transform:rotate(-45deg);background:#0057FF;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4)"></span>`,
          iconSize: [18, 18],
          iconAnchor: [9, 18],
        }),
      }).addTo(map);
    }).catch(() => setNote("Map did not load. The buttons below still work."));
    return () => { cancelled = true; map?.remove(); };
  }, [spot]);

  if (!line) {
    return (
      <section className="rounded-lg border border-line bg-white p-3 text-[12px]" data-testid="address-map-empty">
        <div className="grid h-28 place-items-center rounded bg-paper px-3 text-center text-muted">
          <span>Add an address to see the map{editHref ? <> · <a className="font-semibold text-accent" href={editHref}>Add address</a></> : null}</span>
        </div>
        <p className="mt-1 text-[10px] uppercase text-muted">{label}</p>
      </section>
    );
  }

  const approximate = spot?.found && spot.precision !== "address";
  return (
    <section className="rounded-lg border border-line bg-white p-3 text-[12px]" data-testid="address-map">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
      {/* Keep Leaflet panes in this stacking context so dialogs can cover the map. */}
      {spot?.found ? (
        <div className="relative isolate z-0 h-40 overflow-hidden rounded bg-[#e7efe4]">
          <div ref={host} className="h-full w-full" data-testid="address-map-canvas" />
          {note ? <p className="absolute bottom-1 left-1 z-[500] rounded bg-white px-2 py-0.5 text-[10px] shadow">{note}</p> : null}
        </div>
      ) : (
        <div className="grid h-28 place-items-center rounded bg-paper px-3 text-center text-muted" data-testid="address-map-status">
          {spot === null ? "Finding the address…" : "Couldn't place this address on the map. Check the street and town, or use the buttons below."}
        </div>
      )}
      <p className="mt-1 text-[10px] uppercase text-muted">{label}{approximate ? " · approximate" : ""}</p>
      <p className="mt-0.5 truncate" title={line}>{line}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <a className="rounded-full bg-accent px-3 py-1 font-semibold text-white" data-testid="map-directions" href={directionsUrl(line)} target="_blank" rel="noopener noreferrer">Directions</a>
        <a className="rounded-full border border-line px-3 py-1 font-semibold" data-testid="map-open" href={android ? geoUrl(line, spot?.found ? spot : undefined) : openInMapsUrl(line)} target={android ? undefined : "_blank"} rel="noopener noreferrer">Open in Maps</a>
      </div>
    </section>
  );
}

let leafletLoading: Promise<LeafletApi> | null = null;
function loadLeaflet(): Promise<LeafletApi> {
  const existing = (window as unknown as { L?: LeafletApi }).L;
  if (existing) return Promise.resolve(existing);
  if (leafletLoading) return leafletLoading;
  leafletLoading = new Promise<LeafletApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.onload = () => resolve((window as unknown as { L: LeafletApi }).L);
    script.onerror = () => { leafletLoading = null; reject(new Error("leaflet")); };
    document.body.appendChild(script);
  });
  return leafletLoading;
}

type LeafletApi = {
  map: (el: HTMLElement) => LeafletMap;
  tileLayer: (url: string, options: { attribution: string; maxZoom: number }) => { addTo: (map: LeafletMap) => void; on: (event: string, fn: () => void) => void };
  marker: (latlng: [number, number], options: { icon: unknown }) => { addTo: (map: LeafletMap) => void };
  divIcon: (options: { className: string; html: string; iconSize: number[]; iconAnchor: number[] }) => unknown;
};
type LeafletMap = { remove: () => void; setView: (center: [number, number], zoom: number) => LeafletMap };
