"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";

/**
 * Route-based estimator scheduling (Phase 2 demo). Ranked times with the reason each was picked,
 * and a map of the estimator's day. Map: Leaflet + OpenStreetMap tiles (free, no key). Pins come
 * from the API's offline town/ZIP table in the demo, so no geocoding service is called.
 */

export type RouteNote = { reason: string; miles: number | null; nearby: { number: string; kind: string; place: string; time: string; miles: number }[]; place: string | null; estimatorName: string | null; by: string; at: string } | null;
type Ranked = { start: string; end: string; label: string; estimatorId: string; estimatorName: string; miles: number | null; reason: string; nearby: { number: string; place: string; time: string; miles: number }[]; score: number };
type Suggest = { target: { lat: number; lng: number; place: string; query: string } | null; routing: { enabled: boolean; maxDriveMiles: number }; estimators: { id: string; name: string; milesFromHome: number | null; maxDriveMiles: number; outOfRange: boolean; home: { place: string } | null }[]; slots: Ranked[] };
type Stop = { id: string; kind: string; number: string; name: string; start: string; time: string; place: string | null; lat: number | null; lng: number | null; held: boolean };
type Day = { estimator: { id: string; name: string; home: { lat: number; lng: number; place: string } | null }; date: string; stops: Stop[]; planned: { number: string; start: string | null; lat: number; lng: number; place: string; time: string | null; name: string; held: boolean } | null; note: string };

export function RouteWhy({ route }: { route: RouteNote }) {
  if (!route) return null;
  return (
    <p className="text-[11px] text-[#24476b]">
      <b>Why {route.estimatorName ?? "this estimator"}:</b> {route.reason}.
      {route.nearby?.length ? <> Nearby that day: {route.nearby.map((stop) => `${stop.number} ${stop.place} ${stop.time} (${stop.miles} mi)`).join(" · ")}.</> : null}
      <span className="text-muted"> Picked by {route.by}.</span>
    </p>
  );
}

export function RoutePlanner({ estimateId, held, route, onDone, hideOnError }: { estimateId: string; held: boolean; route?: RouteNote; onDone?: (message: string) => void; hideOnError?: boolean }) {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [data, setData] = useState<Suggest | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Ranked | null>(null);
  const [day, setDay] = useState<Day | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<Suggest>(`/ai/routing/suggest?estimateId=${estimateId}`)
      .then((result) => { setData(result); setPicked(null); })
      .catch((err: Error) => setError(err.message));
  }, [estimateId]);

  useEffect(() => {
    const query = picked ? `userId=${picked.estimatorId}&date=${dateKey(picked.start)}&estimateId=${estimateId}` : `estimateId=${estimateId}`;
    api<Day>(`/ai/routing/day?${query}`).then(setDay).catch(() => setDay(null));
  }, [picked, estimateId]);

  async function book(slot: Ranked) {
    setBusy(true);
    setMessage("");
    try {
      if (held) await api(`/ai/holds/${estimateId}/reschedule`, { method: "POST", body: JSON.stringify({ start: slot.start, estimatorUserId: slot.estimatorId }) });
      else await api(`/ai/routing/book/${estimateId}`, { method: "POST", body: JSON.stringify({ start: slot.start, estimatorUserId: slot.estimatorId }) });
      const text = held ? `Booked ${slot.label} with ${slot.estimatorName}. The hold is confirmed and the confirmation went to the outbox (not sent).` : `Booked ${slot.label} with ${slot.estimatorName}.`;
      setMessage(text);
      onDone?.(text);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  if (error) return hideOnError ? null : <p className="text-[11px] text-muted">{error}</p>;
  if (!data) return <p className="text-[11px] text-muted">Ranking times by route…</p>;
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div>
        {route ? <div className="mb-2 rounded border border-[#c9dcf0] bg-[#f2f8ff] px-2 py-1.5"><RouteWhy route={route} /></div> : null}
        <p className="text-[11px] text-muted">
          {data.target ? <>Lead location: <b>{data.target.place}</b> ({data.target.query || "town/ZIP"}). </> : "No location on this estimate yet, so times are not route-ranked. "}
          {data.estimators.map((person) => `${person.name}: ${person.milesFromHome ?? "?"} mi from home base${person.outOfRange ? ` (over ${person.maxDriveMiles} mi, skipped)` : ""}`).join(" · ")}
        </p>
        <ol className="mt-2 space-y-1.5">
          {data.slots.map((slot, index) => (
            <li key={`${slot.estimatorId}-${slot.start}`} className={`rounded border px-2 py-1.5 text-[12px] ${picked === slot ? "border-accent bg-tint" : "border-line bg-white"}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" className="text-left" onClick={() => setPicked(slot)}>
                  <b>{index + 1}. {slot.label}</b> with {slot.estimatorName}
                  {slot.miles !== null ? <span className="ml-1 rounded-full bg-[#e8f1fb] px-1.5 text-[10px] text-[#24476b]">≈ {slot.miles} mi</span> : null}
                </button>
                <span className="flex gap-1">
                  <Button type="button" size="sm" variant="outline" onClick={() => setPicked(slot)}>Map</Button>
                  <Button type="button" size="sm" disabled={busy} onClick={() => void book(slot)}>{held ? "Move hold here & confirm" : "Book this time"}</Button>
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-muted">{slot.reason}.</p>
            </li>
          ))}
          {!data.slots.length ? <li className="text-[11px] text-muted">No open time within the booking window and drive limits.</li> : null}
        </ol>
        {message ? <p className="mt-2 rounded bg-tint px-2 py-1.5 text-[12px]">{message}</p> : null}
      </div>
      <div>
        {day ? (
          <>
            <p className="text-[11px] font-semibold">{day.estimator.name}&apos;s day, {prettyDay(day.date)}</p>
            <RouteMap day={day} plannedStart={picked?.start ?? null} />
            <ol className="mt-1 space-y-0.5 text-[11px]">
              {routeOrder(day, picked?.start ?? null).map((item, index) => (
                <li key={item.key} className={item.planned ? "font-semibold text-[#8a4b00]" : ""}>{index + 1}. {item.time ?? ""} {item.label}</li>
              ))}
            </ol>
            <p className="mt-1 text-[10px] text-muted">{day.note}</p>
          </>
        ) : <p className="text-[11px] text-muted">Pick a time to see the route.</p>}
      </div>
    </div>
  );
}

function dateKey(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: companyTz() }).format(new Date(iso));
}

function prettyDay(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

type RouteItem = { key: string; lat: number; lng: number; label: string; time: string | null; planned: boolean; sort: string };

function routeOrder(day: Day, plannedStart: string | null): RouteItem[] {
  const items: RouteItem[] = day.stops
    .filter((stop) => stop.lat !== null && stop.lng !== null)
    .map((stop) => ({ key: stop.id, lat: stop.lat as number, lng: stop.lng as number, label: `${stop.number} · ${stop.place ?? ""}${stop.held ? " (hold)" : ""}`, time: stop.time, planned: false, sort: stop.start }));
  const at = plannedStart ?? day.planned?.start ?? null;
  if (day.planned) items.push({ key: "planned", lat: day.planned.lat, lng: day.planned.lng, label: `${day.planned.number} · ${day.planned.place} (this estimate)`, time: at ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: companyTz() }).format(new Date(at)) : null, planned: true, sort: at ?? "9999" });
  return items.sort((a, b) => a.sort.localeCompare(b.sort));
}

function RouteMap({ day, plannedStart }: { day: Day; plannedStart: string | null }) {
  const host = useRef<HTMLDivElement | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!host.current) return;
    let map: { remove: () => void } | null = null;
    let cancelled = false;
    const items = routeOrder(day, plannedStart);
    void loadLeaflet().then((L) => {
      if (cancelled || !host.current) return;
      const points: [number, number][] = [];
      const home = day.estimator.home;
      const center: [number, number] = items[0] ? [items[0].lat, items[0].lng] : home ? [home.lat, home.lng] : [30.42, -87.2];
      const view = L.map(host.current, { zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false }).setView(center, 10);
      map = view;
      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap", maxZoom: 18 });
      tiles.on("tileerror", () => setNote("Map tiles did not load; pins still show."));
      tiles.addTo(view);
      const pin = (lat: number, lng: number, html: string, popup: string) => {
        const marker = L.marker([lat, lng], { icon: L.divIcon({ className: "", html, iconSize: [24, 24], iconAnchor: [12, 12] }) });
        marker.bindPopup(popup);
        marker.addTo(view);
        points.push([lat, lng]);
      };
      if (home) pin(home.lat, home.lng, `<span style="display:grid;place-items:center;width:22px;height:22px;border-radius:6px;background:#1c2430;color:#fff;font:600 10px sans-serif;border:2px solid #fff">H</span>`, `<strong>Home base</strong><br>${home.place}`);
      items.forEach((item, index) => {
        const color = item.planned ? "#d98a00" : "#0057FF";
        pin(item.lat, item.lng, `<span style="display:grid;place-items:center;width:24px;height:24px;border-radius:999px;background:${color};color:#fff;font:700 11px sans-serif;border:2px ${item.planned ? "dashed" : "solid"} #fff;box-shadow:0 0 0 1px ${color}">${index + 1}</span>`, `<strong>${item.label}</strong><br>${item.time ?? ""}`);
      });
      const line = items.map((item) => [item.lat, item.lng] as [number, number]);
      if (line.length > 1) L.polyline(line, { color: "#0057FF", weight: 3 }).addTo(view);
      if (points.length > 1) view.fitBounds(points, { padding: [24, 24] });
    }).catch(() => setNote("Map library did not load."));
    return () => { cancelled = true; map?.remove(); };
  }, [day, plannedStart]);
  return (
    <div className="relative mt-1 h-72 overflow-hidden rounded border border-line bg-[#e7efe4]" data-testid="route-map">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
      <div ref={host} className="h-full w-full" />
      {note ? <p className="absolute bottom-1 left-1 rounded bg-white px-2 py-0.5 text-[10px] shadow">{note}</p> : null}
    </div>
  );
}

type LeafletApi = {
  map: (el: HTMLElement, options?: Record<string, boolean>) => LeafletMap;
  tileLayer: (url: string, options: { attribution: string; maxZoom: number }) => { addTo: (map: LeafletMap) => void; on: (event: string, fn: () => void) => void };
  marker: (latlng: [number, number], options: { icon: unknown }) => { addTo: (map: LeafletMap) => void; bindPopup: (html: string) => void };
  divIcon: (options: { className: string; html: string; iconSize: number[]; iconAnchor: number[] }) => unknown;
  polyline: (latlngs: [number, number][], options: { color: string; weight: number }) => { addTo: (map: LeafletMap) => void };
};
type LeafletMap = { remove: () => void; setView: (center: [number, number], zoom: number) => LeafletMap; fitBounds: (bounds: [number, number][], options: { padding: number[] }) => void };

function loadLeaflet(): Promise<LeafletApi> {
  const existing = (window as unknown as { L?: LeafletApi }).L;
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.onload = () => resolve((window as unknown as { L: LeafletApi }).L);
    script.onerror = () => reject(new Error("leaflet"));
    document.body.appendChild(script);
  });
}

export function RouteLink({ estimateId }: { estimateId: string }) {
  return <Link href={`/estimates/${estimateId}#route`} className="text-[11px]">Route planner</Link>;
}
