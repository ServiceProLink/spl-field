import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useState } from "react";
import { Linking, Platform, Pressable, ScrollView, Switch, View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";
import { registerForPush } from "../push";
import { askPushPermission, getPushPermission, PUSH_NATIVE_READY, type PushPermission } from "../pushNative";

/** HCP-style notification settings (Dec 9 2026) plus the recent alerts history. */
type Alert = { id: string; kind: string; refId: string | null; title: string; body: string; createdAt: string; read: boolean; status?: string };
type Payload = { alerts: Alert[]; unread: number; devices: number; delivery: "expo" | "log" };
type Settings = {
  types: { key: string; label: string; sub: string; enabled: boolean }[];
  quiet: { enabled: boolean; start: string; end: string };
  timezone: string;
  devices: { platform: string | null; enabled: boolean }[];
  delivery: "expo" | "log";
  demo: boolean;
};

const KIND_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  customer_message: "chatbubble-ellipses-outline",
  new_lead: "funnel-outline",
  job_assigned: "construct-outline",
  job_rescheduled: "calendar-outline",
  job_canceled: "close-circle-outline",
  job_soon: "alarm-outline",
  estimate_approved: "checkmark-circle-outline",
  estimate_declined: "close-circle-outline",
  payment_received: "cash-outline",
  crew_clock: "time-outline",
  daily_summary: "today-outline",
  lightning_stop_work: "thunderstorm-outline",
  lightning_all_clear: "checkmark-circle-outline",
  test: "flask-outline",
};

const QUIET_TIMES = Array.from({ length: 48 }, (_, index) => {
  const hour = Math.floor(index / 2);
  const minute = index % 2 ? 30 : 0;
  return { value: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`, label: `${hour % 12 || 12}:${minute ? "30" : "00"} ${hour < 12 ? "AM" : "PM"}` };
});

function TimePicker({ value, onChange, testID }: { value: string; onChange: (value: string) => void; testID: string }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6 }} testID={testID}>
      {QUIET_TIMES.map((time) => {
        const on = time.value === value;
        return (
          <Pressable key={time.value} onPress={() => onChange(time.value)} accessibilityRole="button" accessibilityState={{ selected: on }} style={[ui.chip, on && ui.chipOn]} testID={`${testID}-${time.value}`}>
            <Text style={on ? ui.chipOnText : ui.chipText}>{time.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function ToggleRow({ label, sub, value, onChange, disabled, testID, last }: { label: string; sub?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean; testID: string; last?: boolean }) {
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 }, !last && { borderBottomWidth: 1, borderBottomColor: colors.line }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: fonts.semibold, fontSize: 15, color: colors.ink }}>{label}</Text>
        {sub ? <Text style={ui.hint}>{sub}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} testID={testID} trackColor={{ true: colors.accent, false: colors.line }} thumbColor={colors.white} />
    </View>
  );
}

export function AlertsScreen({ onBack, backLabel, onOpenJob, onOpenEstimate }: { onBack: () => void; backLabel: string; onOpenJob: (id: string) => void; onOpenEstimate?: (id: string) => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [permission, setPermission] = useState<PushPermission>("undetermined");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [alerts, prefs] = await Promise.all([api<Payload>("/alerts"), api<Settings>("/push/settings")]);
      setData(alerts);
      setSettings(prefs);
      setError("");
      if (alerts.unread) void api("/alerts/read", { method: "POST", body: "{}" }).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Alerts didn't load.");
    }
    setPermission(await getPushPermission());
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(patch: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      setSettings(await api<Settings>("/push/settings", { method: "PATCH", body: JSON.stringify(patch) }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "That setting didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const deviceOn = Boolean(settings?.devices.some((device) => device.enabled));

  async function toggleDevice(on: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (on) {
        const status = permission === "granted" ? "granted" : await askPushPermission();
        setPermission(status);
        if (status !== "granted" && PUSH_NATIVE_READY && Platform.OS !== "web") {
          setError("Notifications are turned off for SPL Field in your phone's settings. Tap \"Open phone settings\" to allow them.");
          return;
        }
        await registerForPush();
      }
      setSettings(await api<Settings>("/push/device", { method: "POST", body: JSON.stringify({ enabled: on }) }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "That setting didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ message: string }>("/push/test", { method: "POST", body: "{}" });
      setNotice(result.message);
      const alerts = await api<Payload>("/alerts");
      setData(alerts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The test alert didn't send.");
    } finally {
      setBusy(false);
    }
  }

  const open = (alert: Alert) => {
    if (!alert.refId) return;
    if (alert.kind.startsWith("job_") && alert.kind !== "job_canceled") onOpenJob(alert.refId);
    else if (alert.kind === "estimate_approved" || alert.kind === "estimate_declined") onOpenEstimate?.(alert.refId);
  };

  const permissionText =
    !PUSH_NATIVE_READY ? "This build can't show phone notifications."
      : permission === "granted" ? "Allowed on this phone"
      : permission === "denied" ? "Turned off in your phone's settings"
      : permission === "unavailable" ? "Not available here"
      : "Not asked yet";
  const permissionOk = permission === "granted";

  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="alerts-screen">
      <Pressable onPress={onBack} testID="alerts-back">
        <Text style={ui.back}>‹ {backLabel}</Text>
      </Pressable>
      <Text style={ui.title}>Alerts</Text>
      <Text style={ui.meta}>Choose which alerts reach this phone. Everything still shows in the list below.</Text>
      {error ? <Text style={[ui.error, { marginTop: 8 }]} testID="alerts-error">{error}</Text> : null}
      {notice ? <Text style={[ui.notice, { marginTop: 8 }]} testID="alerts-notice">{notice}</Text> : null}

      {settings ? (
        <>
          <View style={[ui.card, { marginTop: 12 }]} testID="alerts-device">
            <ToggleRow
              label="Push on this phone"
              sub={permissionText}
              value={deviceOn && (permissionOk || !PUSH_NATIVE_READY)}
              onChange={(on) => void toggleDevice(on)}
              disabled={busy}
              testID="alerts-device-toggle"
              last
            />
            <View style={[ui.row, { flexWrap: "wrap", gap: 8 }]}>
              {PUSH_NATIVE_READY && !permissionOk && Platform.OS !== "web" ? (
                <Pressable style={[ui.secondary, { marginTop: 4 }]} onPress={() => void Linking.openSettings()} testID="alerts-open-settings"><Text style={ui.secondaryText}>Open phone settings</Text></Pressable>
              ) : null}
              <Pressable style={[ui.secondary, { marginTop: 4 }, busy && ui.disabled]} disabled={busy} onPress={() => void sendTest()} testID="alerts-test"><Text style={ui.secondaryText}>Send test alert</Text></Pressable>
            </View>
          </View>

          <Text style={ui.section}>Alert me about</Text>
          <View style={[ui.card, { paddingVertical: 2 }]} testID="alerts-types">
            {settings.types.map((type, index) => (
              <ToggleRow
                key={type.key}
                label={type.label}
                sub={type.sub}
                value={type.enabled}
                onChange={(on) => void save({ types: { [type.key]: on } })}
                disabled={busy}
                testID={`alerts-type-${type.key}`}
                last={index === settings.types.length - 1}
              />
            ))}
          </View>

          <Text style={ui.section}>Quiet hours</Text>
          <View style={[ui.card, { paddingVertical: 2 }]} testID="alerts-quiet">
            <ToggleRow
              label="Silence phone alerts overnight"
              sub="Alerts still show in the list below. Test alerts always come through."
              value={settings.quiet.enabled}
              onChange={(on) => void save({ quiet: { enabled: on } })}
              disabled={busy}
              testID="alerts-quiet-toggle"
              last={!settings.quiet.enabled}
            />
            {settings.quiet.enabled ? (
              <View style={{ paddingBottom: 10 }}>
                <Text style={ui.label}>From</Text>
                <TimePicker value={settings.quiet.start} onChange={(start) => void save({ quiet: { start } })} testID="alerts-quiet-start" />
                <Text style={ui.label}>Until</Text>
                <TimePicker value={settings.quiet.end} onChange={(end) => void save({ quiet: { end } })} testID="alerts-quiet-end" />
              </View>
            ) : null}
          </View>
        </>
      ) : null}

      <Text style={ui.section}>Recent alerts</Text>
      {data && !data.alerts.length ? (
        <View style={[ui.card, { alignItems: "center", paddingVertical: 24 }]} testID="alerts-empty">
          <Ionicons name="notifications-outline" size={32} color={colors.muted} />
          <Text style={[ui.cardTitle, { marginTop: 8 }]}>No alerts yet</Text>
          <Text style={[ui.hint, { textAlign: "center" }]}>When something happens, like a job assigned to you or a customer text, it shows up here.</Text>
        </View>
      ) : null}
      {data?.alerts.map((alert) => (
        <Pressable key={alert.id} onPress={() => open(alert)} testID={`alert-${alert.id}`}>
          <View style={[ui.card, { marginTop: 8, borderLeftWidth: 4, borderLeftColor: alert.read ? colors.line : colors.accent, flexDirection: "row", gap: 10 }]}>
            <Ionicons name={KIND_ICON[alert.kind] ?? "notifications-outline"} size={22} color={colors.ink} style={{ marginTop: 2 }} />
            <View style={{ flex: 1 }}>
              <Text style={ui.cardTitle}>{alert.title}</Text>
              <Text style={ui.body}>{alert.body}</Text>
              <Text style={ui.hint}>{new Date(alert.createdAt).toLocaleString()}{alert.status === "muted" ? " · phone alert silenced" : ""}</Text>
            </View>
          </View>
        </Pressable>
      ))}
    </ScrollView>
  );
}
