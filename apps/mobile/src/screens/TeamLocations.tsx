import { formatTimeInZone } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useFeatures } from "../features";
import { MAX_CONTENT_WIDTH } from "../theme";
import { TeamMap } from "./Round2Screens";
import { Text } from "../i18n";
import { api, ApiError, companyTimeZone } from "../api";
import { ui } from "../office/ui";

/** Office: where each person last clocked in/out or tapped On my way / Start / Finish (GPS stamps; no live tracking). */
type Person = { userId: string; name: string; role: string; last: { label: string; at: string; jobNumber: string | null; jobTitle: string | null; mapsUrl: string; accuracy: number | null; lat?: number; lng?: number } | null };

export function TeamLocationsScreen({ onBack }: { onBack: () => void }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [zone, setZone] = useState("America/Chicago");
  const [error, setError] = useState("");
  const features = useFeatures();
  const { width } = useWindowDimensions();
  const pins = people.filter((p) => p.last && typeof p.last.lat === "number" && typeof p.last.lng === "number").map((p) => ({ userId: p.userId, name: p.name, lat: p.last!.lat!, lng: p.last!.lng!, label: p.last!.label, at: p.last!.at }));
  useEffect(() => {
    void companyTimeZone().then(setZone);
    api<{ people: Person[] }>("/location/team")
      .then((d) => setPeople(d.people))
      .catch((err) => setError(err instanceof ApiError && err.status === 0 ? "Offline." : err instanceof Error ? err.message : "Didn't load."));
  }, []);
  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Team locations</Text>
      <Text style={ui.meta}>The last place each person clocked in or out, or tapped On my way, Start or Finish. SPL doesn't track anyone in the background.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {features.team_map ? <TeamMap pins={pins} width={Math.min(width, MAX_CONTENT_WIDTH) - 32} /> : null}
      {people.map((p) => (
        <View key={p.userId} style={ui.card}>
          <Text style={ui.cardTitle}>{p.name}</Text>
          {p.last ? (
            <>
              <Text style={ui.hint}>{p.last.label} · {new Date(p.last.at).toLocaleDateString()} {formatTimeInZone(new Date(p.last.at), zone)}{p.last.jobNumber ? ` · job ${p.last.jobNumber}` : ""}</Text>
              <Pressable onPress={() => void Linking.openURL(p.last!.mapsUrl)}><Text style={[ui.link, { marginTop: 6 }]}>Open in Maps</Text></Pressable>
            </>
          ) : (
            <Text style={ui.hint}>No location yet.</Text>
          )}
        </View>
      ))}
    </ScrollView>
  );
}
