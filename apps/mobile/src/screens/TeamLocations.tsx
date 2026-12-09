import { formatTimeInZone } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { api, ApiError, companyTimeZone } from "../api";
import { ui } from "../office/ui";

/** Office: where each person last clocked in/out or tapped On my way / Start / Finish (GPS stamps; no live tracking). */
type Person = { userId: string; name: string; role: string; last: { label: string; at: string; jobNumber: string | null; jobTitle: string | null; mapsUrl: string; accuracy: number | null } | null };

export function TeamLocationsScreen({ onBack }: { onBack: () => void }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [zone, setZone] = useState("America/Chicago");
  const [error, setError] = useState("");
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
