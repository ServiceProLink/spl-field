import { ESTIMATE_STATUS_LABEL } from "@serviceprolink/shared";
import { EstimateChecklistCard } from "../office/Round2Cards";
import { useEffect, useState } from "react";
import { Pressable, ScrollView } from "react-native";
import { Text } from "../i18n";
import { api, ApiError } from "../api";
import { addressLine, customerName, type Estimate } from "../office/types";
import { PhotoSection } from "../office/Photos";
import { FloorVisualizerCard } from "../office/FloorVisualizer";
import { ui } from "../office/ui";
import { featureOn } from "../features";

/**
 * Field techs / estimators: the estimates assigned to them (the API only returns those), read-only, with photos.
 * No prices, sending or marking won here: those stay with the office.
 */
export function FieldEstimatesScreen({ onBack, onOpen }: { onBack: () => void; onOpen: (estimateId: string) => void }) {
  const [estimates, setEstimates] = useState<Estimate[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ estimates: Estimate[] }>("/estimates?limit=100")
      .then((data) => setEstimates(data.estimates))
      .catch((err) => setError(err instanceof ApiError && err.status === 0 ? "Offline. Estimates need a connection." : err instanceof Error ? err.message : "Estimates didn't load."));
  }, []);
  return (
    <ScrollView contentContainerStyle={ui.pad} testID="field-estimates">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ Account</Text></Pressable>
      <Text style={ui.title}>My estimates</Text>
      <Text style={ui.meta}>Estimates assigned to you. Add site photos and measurements.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {estimates && estimates.length === 0 ? <Text style={ui.empty}>No estimates assigned to you.</Text> : null}
      {(estimates ?? []).map((estimate) => (
        <Pressable key={estimate.id} style={ui.card} onPress={() => onOpen(estimate.id)} accessibilityRole="button" testID="field-estimate-card">
          <Text style={ui.cardTitle}>{customerName(estimate.customer)} · {estimate.number}</Text>
          {estimate.customer && addressLine(estimate.customer) ? <Text style={ui.meta}>{addressLine(estimate.customer)}</Text> : null}
          <Text style={ui.meta}>{ESTIMATE_STATUS_LABEL[estimate.status as keyof typeof ESTIMATE_STATUS_LABEL] ?? estimate.status}{estimate.summary ? ` · ${estimate.summary}` : ""}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

export function FieldEstimateScreen({ estimateId, onBack, onQueued }: { estimateId: string; onBack: () => void; onQueued: () => void }) {
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ estimate: Estimate }>(`/estimates/${estimateId}`)
      .then((data) => setEstimate(data.estimate))
      .catch((err) => setError(err instanceof ApiError && err.status === 0 ? "Offline. Estimates need a connection." : err instanceof Error ? err.message : "Estimate didn't load."));
  }, [estimateId]);
  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="field-estimate">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ My estimates</Text></Pressable>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {estimate ? (
        <>
          <Text style={ui.title}>{customerName(estimate.customer)}</Text>
          <Text style={ui.meta}>{estimate.number}{estimate.summary ? ` · ${estimate.summary}` : ""}</Text>
          {estimate.customer && addressLine(estimate.customer) ? <Text style={ui.body}>{addressLine(estimate.customer)}</Text> : null}
          {featureOn("aiFloorVisualizer") ? <FloorVisualizerCard estimateId={estimateId} /> : null}
          <PhotoSection target={{ kind: "estimate", id: estimateId }} onQueued={onQueued} />
          {featureOn("routeDispatchTracker") && (estimate.status === "scheduled" || estimate.status === "on_my_way") ? (
            <>
              <Pressable style={ui.card} onPress={() => void api(`/estimates/${estimateId}/tracking/start`, { method: "POST", body: JSON.stringify({ etaMinutes: 20 }) }).catch(() => undefined)}>
                <Text style={ui.cardTitle}>On my way tracking</Text>
                <Text style={ui.meta}>Creates a private customer link with your first name and ETA.</Text>
              </Pressable>
              <Pressable style={ui.card} onPress={() => void api(`/estimates/${estimateId}/tracking/status`, { method: "POST", body: JSON.stringify({ status: "arrived" }) }).catch(() => undefined)}>
                <Text style={ui.cardTitle}>Arrived</Text>
                <Text style={ui.meta}>Expires the tracking link so live location is no longer shared.</Text>
              </Pressable>
            </>
          ) : null}
          <EstimateChecklistCard estimateId={estimateId} />
        </>
      ) : null}
    </ScrollView>
  );
}
