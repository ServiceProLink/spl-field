import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { api } from "../api";
import { ui } from "../office/ui";
import { colors } from "../theme";
import { PUSH_NATIVE_READY } from "../pushNative";

/** HCP gap 7: the team's alerts (new job, job moved, starts in an hour, estimate approved, payment in). */
type Alert = { id: string; kind: string; refId: string | null; title: string; body: string; createdAt: string; read: boolean };
type Payload = { alerts: Alert[]; unread: number; devices: number; delivery: "expo" | "log" };

export function AlertsScreen({ onBack, backLabel, onOpenJob, onOpenEstimate }: { onBack: () => void; backLabel: string; onOpenJob: (id: string) => void; onOpenEstimate?: (id: string) => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await api<Payload>("/alerts");
      setData(next);
      setError("");
      if (next.unread) void api("/alerts/read", { method: "POST", body: "{}" }).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Alerts didn't load.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const open = (alert: Alert) => {
    if (!alert.refId) return;
    if (alert.kind.startsWith("job_")) onOpenJob(alert.refId);
    else if (alert.kind === "estimate_approved") onOpenEstimate?.(alert.refId);
  };

  return (
    <ScrollView contentContainerStyle={ui.pad} testID="alerts-screen">
      <Pressable onPress={onBack} testID="alerts-back">
        <Text style={ui.back}>‹ {backLabel}</Text>
      </Pressable>
      <Text style={ui.title}>Alerts</Text>
      <Text style={ui.meta}>
        {PUSH_NATIVE_READY && data?.devices
          ? "This phone gets a notification for each of these."
          : "New jobs, schedule changes, jobs starting within the hour, approved estimates and payments. Phone notifications aren't switched on in this test build yet, so they show here."}
      </Text>
      {error ? <Text style={[ui.error, { marginTop: 8 }]}>{error}</Text> : null}
      {data && !data.alerts.length ? <Text style={ui.empty} testID="alerts-empty">No alerts yet.</Text> : null}
      {data?.alerts.map((alert) => (
        <Pressable key={alert.id} onPress={() => open(alert)} testID={`alert-${alert.id}`}>
          <View style={[ui.card, { marginTop: 8, borderLeftWidth: 4, borderLeftColor: alert.read ? colors.line : colors.accent }]}>
            <Text style={ui.cardTitle}>{alert.title}</Text>
            <Text style={ui.body}>{alert.body}</Text>
            <Text style={ui.hint}>{new Date(alert.createdAt).toLocaleString()}</Text>
          </View>
        </Pressable>
      ))}
    </ScrollView>
  );
}
