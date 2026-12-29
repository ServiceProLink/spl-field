import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { featureOn } from "../features";
import { LightningBadge, LightningDisclaimer } from "../components/LightningBadge";
import type { LightningJobStatus } from "../lightning";
import { ui } from "./ui";

type JobLightning = {
  enabled: boolean;
  disclaimer: string;
  status: LightningJobStatus & { radiusMiles: number; allClearMinutes: number };
  flashes: { lat: number; lng: number; miles: number; observedAt: string }[];
};

export function LightningCard({ jobId }: { jobId: string }) {
  const [data, setData] = useState<JobLightning | null>(null);
  useEffect(() => {
    if (!featureOn("lightningStormSafety")) return;
    let live = true;
    const load = () => api<JobLightning>(`/jobs/${jobId}/lightning`).then((next) => { if (live) setData(next); }).catch(() => undefined);
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [jobId]);
  if (!featureOn("lightningStormSafety") || !data) return null;
  return (
    <View style={ui.card} testID="lightning-job-card">
      <View style={ui.between}>
        <Text style={ui.cardTitle}>Lightning & Storm Safety</Text>
        <LightningBadge status={data.status} />
      </View>
      {data.status.status === "stop_work" ? <Text style={[ui.body, { marginTop: 8 }]}>Stop Work. Stay off the roof and away from open areas until the countdown ends.</Text> : null}
      {data.status.watchReasons[0] ? <Text style={ui.meta}>{data.status.watchReasons[0]}</Text> : null}
      <Text style={ui.hint}>{data.flashes.length} recent strike{data.flashes.length === 1 ? "" : "s"} near this job · radius {data.status.radiusMiles} mi · all-clear {data.status.allClearMinutes} min</Text>
      {data.flashes.slice(0, 6).map((flash, index) => (
        <Text key={`${flash.observedAt}-${index}`} style={ui.hint}>{flash.miles} mi · {new Date(flash.observedAt).toLocaleTimeString()}</Text>
      ))}
      <LightningDisclaimer text={data.disclaimer} />
    </View>
  );
}
