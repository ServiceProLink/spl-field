import AsyncStorage from "@react-native-async-storage/async-storage";
import { dateKeyInZone, formatTimeInZone, JOB_STATUS_LABEL, type JobStatus } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { api, ApiError, companyTimeZone } from "../api";
import { colors } from "../theme";

const CACHE = "spl.cache.jobs";

export type CrewJob = {
  id: string;
  number: string;
  status: JobStatus;
  title: string;
  scheduledStart: string | null;
  address1: string | null;
  city: string | null;
  areaType: string | null;
  customer: { firstName: string; lastName: string };
  checklist: { total: number; complete: number };
};

export function JobListScreen({ onOpen }: { onOpen: (jobId: string) => void }) {
  const [jobs, setJobs] = useState<CrewJob[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<"today" | "open">("today");
  const [zone, setZone] = useState("America/Chicago");

  async function load() {
    setLoading(true);
    const tz = await companyTimeZone();
    setZone(tz);
    const today = dateKeyInZone(new Date(), tz);
    const path = scope === "today" ? `/jobs?mine=1&date=${today}` : "/jobs?mine=1";
    try {
      const data = await api<{ jobs: CrewJob[] }>(path);
      const visible = scope === "open" ? data.jobs.filter((job) => job.status !== "complete") : data.jobs;
      setJobs(visible);
      await AsyncStorage.setItem(CACHE, JSON.stringify(visible));
      setError("");
    } catch (err) {
      const cached = await AsyncStorage.getItem(CACHE);
      if (cached) setJobs(JSON.parse(cached) as CrewJob[]);
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Showing the last jobs saved on this phone." : err instanceof Error ? err.message : "Jobs didn't load.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  return (
    <View style={styles.wrap}>
      <Text style={styles.brand}>ServiceProLink</Text>
      <Text style={styles.title}>{scope === "today" ? "Today" : "Open jobs"}</Text>
      <View style={styles.row}>
        <Pressable onPress={() => setScope("today")} style={[styles.chip, scope === "today" && styles.chipOn]}>
          <Text style={scope === "today" ? styles.chipOnText : styles.chipText}>Today</Text>
        </Pressable>
        <Pressable onPress={() => setScope("open")} style={[styles.chip, scope === "open" && styles.chipOn]}>
          <Text style={scope === "open" ? styles.chipOnText : styles.chipText}>All open</Text>
        </Pressable>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <FlatList
        data={jobs}
        keyExtractor={(job) => job.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
        ListEmptyComponent={loading ? undefined : <Text style={styles.empty}>Nothing assigned to your crew for this view. Jobs show up here once the office assigns them.</Text>}
        renderItem={({ item }) => (
          <Pressable style={styles.card} onPress={() => onOpen(item.id)}>
            <Text style={styles.time}>{item.scheduledStart ? formatTimeInZone(new Date(item.scheduledStart), zone) : "Unscheduled"}</Text>
            <Text style={styles.name}>
              {item.customer.firstName} {item.customer.lastName}
            </Text>
            <Text style={styles.meta}>
              {item.city || "No city"} · {item.areaType?.replaceAll("_", " ") || "Floor"} · {JOB_STATUS_LABEL[item.status]}
            </Text>
            <Text style={styles.meta}>
              Checklist {item.checklist.complete}/{item.checklist.total}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, padding: 16 },
  brand: { fontSize: 14, fontWeight: "700", color: colors.accent, textTransform: "uppercase" },
  title: { fontSize: 36, fontWeight: "700", color: colors.ink },
  row: { flexDirection: "row", gap: 8, marginVertical: 12 },
  chip: { borderRadius: 99, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, paddingVertical: 6 },
  chipOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipText: { color: colors.ink, fontWeight: "700" },
  chipOnText: { color: "white", fontWeight: "700" },
  card: { backgroundColor: colors.panel, borderRadius: 12, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: colors.line },
  time: { color: colors.accent, fontWeight: "700" },
  name: { fontSize: 20, fontWeight: "700", color: colors.ink, marginTop: 2 },
  meta: { color: colors.muted, marginTop: 2 },
  empty: { color: colors.muted, marginTop: 12 },
  error: { color: colors.attention, marginBottom: 8 },
});
