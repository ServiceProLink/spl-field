import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { featureOn } from "../features";
import { LightningDisclaimer } from "../components/LightningBadge";
import { ui } from "./ui";

type Settings = { canEdit: boolean; radiusMiles: number; allClearMinutes: number; disclaimer: string };

export function LightningSettingsCard() {
  const [data, setData] = useState<Settings | null>(null);
  const [radius, setRadius] = useState("10");
  const [minutes, setMinutes] = useState("30");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!featureOn("lightningStormSafety")) return;
    api<Settings>("/lightning/settings").then((next) => {
      setData(next);
      setRadius(String(next.radiusMiles));
      setMinutes(String(next.allClearMinutes));
    }).catch(() => undefined);
  }, []);
  if (!featureOn("lightningStormSafety")) return null;
  async function save() {
    setError("");
    setMessage("");
    try {
      const next = await api<Settings>("/lightning/settings", { method: "PATCH", body: JSON.stringify({ radiusMiles: Number(radius), allClearMinutes: Number(minutes) }) });
      setData(next);
      setMessage("Lightning safety settings saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    }
  }
  return (
    <View style={[ui.card, { marginTop: 12 }]} testID="lightning-settings">
      <Text style={ui.cardTitle}>Lightning & Storm Safety</Text>
      <Text style={ui.hint}>Radius (miles)</Text>
      <TextInput testID="lightning-radius" value={radius} onChangeText={setRadius} keyboardType="decimal-pad" editable={Boolean(data?.canEdit)} style={ui.input} />
      <Text style={ui.hint}>All-clear minutes</Text>
      <TextInput testID="lightning-minutes" value={minutes} onChangeText={setMinutes} keyboardType="number-pad" editable={Boolean(data?.canEdit)} style={ui.input} />
      {data?.canEdit ? (
        <Pressable onPress={() => void save()} style={ui.secondary} testID="lightning-settings-save"><Text style={ui.secondaryText}>Save lightning settings</Text></Pressable>
      ) : (
        <Text style={ui.hint}>Only the owner can change the radius and countdown.</Text>
      )}
      {message ? <Text style={ui.notice}>{message}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <LightningDisclaimer text={data?.disclaimer} />
    </View>
  );
}
