"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";
import { LightningBadge, LightningDisclaimer } from "@/components/lightning-badge";
import type { LightningJobStatus } from "@/lib/lightning";

type JobLightning = {
  enabled: boolean;
  disclaimer: string;
  status: LightningJobStatus;
  flashes: { lat: number; lng: number; observedAt: string; miles: number }[];
};

type LeafletMap = {
  setView: (latlng: [number, number], zoom: number) => LeafletMap;
  remove: () => void;
};

type LeafletLayer = {
  addTo: (map: LeafletMap) => LeafletLayer;
  bindPopup?: (text: string) => LeafletLayer;
};

type LeafletNamespace = {
  map: (el: HTMLElement, opts: { scrollWheelZoom: boolean }) => LeafletMap;
  tileLayer: (url: string, opts: { attribution: string; maxZoom: number }) => LeafletLayer;
  circle: (latlng: [number, number], opts: { radius: number; color: string; weight: number; fillOpacity: number }) => LeafletLayer;
  circleMarker: (latlng: [number, number], opts: { radius: number; color: string; fillColor: string; fillOpacity: number }) => LeafletLayer;
};

declare global {
  interface Window {
    L?: LeafletNamespace;
  }
}

let leafletLoading: Promise<LeafletNamespace> | null = null;
function loadLeaflet(): Promise<LeafletNamespace> {
  if (window.L) return Promise.resolve(window.L);
  if (leafletLoading) return leafletLoading;
  leafletLoading = new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
    document.head.appendChild(css);
    const script = document.createElement("script");
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.onload = () => {
      if (window.L) resolve(window.L);
      else reject(new Error("leaflet"));
    };
    script.onerror = () => reject(new Error("leaflet"));
    document.body.appendChild(script);
  });
  return leafletLoading;
}

export function LightningJobPanel({ jobId }: { jobId: string }) {
  const features = useCompanyFeatures();
  const on = companyFeatureOn(features, "lightningStormSafety");
  const [data, setData] = useState<JobLightning | null>(null);
  const mapEl = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = () => api<JobLightning>(`/jobs/${jobId}/lightning`).then((next) => { if (live) setData(next); }).catch(() => undefined);
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [jobId, on]);

  useEffect(() => {
    if (!data?.status.lat || !data.status.lng || !mapEl.current) return;
    let map: LeafletMap | undefined;
    let cancelled = false;
    void loadLeaflet().then((L) => {
      if (cancelled || !mapEl.current || data.status.lat == null || data.status.lng == null) return;
      map = L.map(mapEl.current, { scrollWheelZoom: false }).setView([data.status.lat, data.status.lng], 10);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap", maxZoom: 18 }).addTo(map);
      L.circle([data.status.lat, data.status.lng], { radius: data.status.radiusMiles * 1609.34, color: "#b91c1c", weight: 1, fillOpacity: 0.06 }).addTo(map);
      L.circle([data.status.lat, data.status.lng], { radius: data.status.watchRadiusMiles * 1609.34, color: "#b45309", weight: 1, fillOpacity: 0.03 }).addTo(map);
      L.circleMarker([data.status.lat, data.status.lng], { radius: 7, color: "#0d2b4e", fillColor: "#0057ff", fillOpacity: 1 }).addTo(map).bindPopup?.("Job site");
      for (const flash of data.flashes) {
        L.circleMarker([flash.lat, flash.lng], { radius: 4, color: "#f59e0b", fillColor: "#fbbf24", fillOpacity: 0.9 }).addTo(map).bindPopup?.(`${flash.miles} mi · ${new Date(flash.observedAt).toLocaleTimeString()}`);
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      map?.remove();
    };
  }, [data]);

  if (!on || !data) return null;
  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="lightning-job-panel">
      <div className="flex flex-col gap-1">
        <p className="font-semibold">Lightning & Storm Safety</p>
        <LightningBadge status={data.status} />
      </div>
      {data.status.status === "stop_work" ? <p className="mt-2 font-semibold text-red-800">Stop Work. Stay off the roof and away from open areas until the countdown ends.</p> : null}
      {data.status.watchReasons.length ? <p className="mt-1 text-amber-900">{data.status.watchReasons[0]}</p> : null}
      <div ref={mapEl} className="mt-2 h-44 overflow-hidden rounded-md border border-line" data-testid="lightning-map" />
      <div className="mt-2">
        <LightningDisclaimer text={data.disclaimer} />
      </div>
    </section>
  );
}
