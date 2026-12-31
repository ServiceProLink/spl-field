import AsyncStorage from "@react-native-async-storage/async-storage";
import { dateKeyInZone, formatTimeInZone, JOB_LIST_TABS, JOB_STATUS_LABEL, jobMatchesTab, type JobListTab, type JobStatus } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, useWindowDimensions, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, localCacheWriter, ApiError, companyTimeZone } from "../api";
import { colors, fonts, listLayout, MAX_CONTENT_WIDTH } from "../theme";
import { LightningBadge } from "../components/LightningBadge";
import { statusForJob, useLightningBoard } from "../lightning";
import { OptionPicker } from "../office/OptionPicker";

const CACHE = "spl.cache.jobs";

export type CrewJob = {
  /** Extra visits on a multi-visit job (visit 1 is scheduledStart/End). */
  visits?: { id: string; scheduledStart: string; scheduledEnd: string }[];
  id: string;
  number: string;
  status: JobStatus;
  title: string;
  scheduledStart: string | null;
  scheduledEnd?: string | null;
  address1: string | null;
  city: string | null;
  areaType: string | null;
  customer: { firstName: string; lastName: string };
  checklist: { total: number; complete: number };
};

/** `everyone` (office roles only): the whole company's jobs, like HCP office staff. Crew always get their own (`mine=1`). */
export function JobListScreen({ onOpen, everyone = false, issueBanner }: { onOpen: (jobId: string) => void; everyone?: boolean; issueBanner?: { count: number; onOpen: () => void } }) {
  const mine = everyone ? "" : "mine=1";
  const cacheKey = everyone ? `${CACHE}.office` : CACHE;
  const [jobs, setJobs] = useState<CrewJob[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<JobListTab>("today");
  const [q, setQ] = useState("");
  const [zone, setZone] = useState("America/Chicago");
  const lightning = useLightningBoard();

  async function load() {
    const saveCache = await localCacheWriter();
    setLoading(true);
    const tz = await companyTimeZone();
    setZone(tz);
    const today = dateKeyInZone(new Date(), tz);
    const path = scope === "today" ? `/jobs?${[mine, `date=${today}`].filter(Boolean).join("&")}` : `/jobs${mine ? `?${mine}` : ""}`;
    try {
      const data = await api<{ jobs: CrewJob[] }>(path);
      const visible = data.jobs.filter((job) => jobMatchesTab(job, scope));
      setJobs(visible);
      await saveCache(cacheKey, JSON.stringify(visible));
      setError("");
    } catch (err) {
      const cached = await AsyncStorage.getItem(cacheKey);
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

  const { width } = useWindowDimensions();
  const { maxWidth, columns } = listLayout(width);
  const needle = q.trim().toLowerCase();
  const shownJobs = needle ? jobs.filter((job) => [job.number, job.title, job.customer.firstName, job.customer.lastName, job.address1, job.city].filter(Boolean).join(" ").toLowerCase().includes(needle)) : jobs;
  const dateLine = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: zone }).format(new Date());

  return (
    <View style={styles.wrap}>
      <View style={styles.hero}>
        <View style={[styles.inner, { maxWidth }]}>
          <Text style={styles.brand}>{everyone ? "SPL Field · All crews" : "SPL Field"}</Text>
          <Text style={styles.title}>{scope === "today" ? "Today" : scope === "open" ? "Open jobs" : "Jobs"}</Text>
          <Text style={styles.date}>{dateLine}</Text>
          <TextInput testID="jobs-search" style={styles.search} placeholder="Search jobs" placeholderTextColor="rgba(255,255,255,0.55)" value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" />
          <View style={{ marginTop: 8 }}>
            <OptionPicker tone="dark" options={JOB_LIST_TABS.map((tab) => ({ id: tab.key, label: tab.label }))} value={scope} onChange={(id) => { if (id) setScope(id as JobListTab); }} allowEmpty={false} emptyLabel="Today" searchable={false} testID="jobs-status" closedLabel={JOB_LIST_TABS.find((tab) => tab.key === scope)?.label ?? "Today"} />
          </View>
        </View>
      </View>
      <View style={[styles.inner, styles.listArea, { maxWidth }]}>
        {issueBanner && issueBanner.count > 0 ? (
          <Pressable accessibilityRole="button" onPress={issueBanner.onOpen} testID="issues-banner" style={{ backgroundColor: "#fde8e8", borderColor: colors.attention, borderWidth: 1, borderRadius: 10, padding: 12, marginTop: 12 }}>
            <Text style={{ color: colors.attention, fontFamily: fonts.bold }}>{issueBanner.count} photo issue{issueBanner.count === 1 ? "" : "s"} flagged. Tap to review.</Text>
          </Pressable>
        ) : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <FlatList
          key={`cols-${columns}`}
          data={shownJobs}
          numColumns={columns}
          columnWrapperStyle={columns > 1 ? styles.columns : undefined}
          keyExtractor={(job) => job.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
          ListEmptyComponent={loading ? undefined : <Text style={styles.empty}>{needle ? "No jobs match that search." : "Nothing here for this view. Jobs show up once the office assigns them. Pull down to refresh."}</Text>}
          renderItem={({ item }) => {
            const active = item.status === "in_progress" || item.status === "en_route";
            return (
              <Pressable style={[styles.card, columns > 1 && styles.cardHalf, columns > 1 && { maxWidth: `${100 / columns}%` }, active && styles.cardActive]} onPress={() => onOpen(item.id)} accessibilityRole="button">
                <View style={styles.cardTop}>
                  <Text style={styles.time}>{item.scheduledStart ? formatTimeInZone(new Date(item.scheduledStart), zone) : "Unscheduled"}</Text>
                  <Text style={[styles.pill, active ? styles.pillActive : item.status === "complete" ? styles.pillDone : null]}>{JOB_STATUS_LABEL[item.status]}</Text>
                </View>
                <Text style={styles.name}>
                  {item.customer.firstName} {item.customer.lastName}
                </Text>
                <Text style={styles.meta}>
                  {item.number} · {item.areaType?.replaceAll("_", " ") || "Floor"}
                </Text>
                <Text style={styles.meta}>{[item.address1, item.city].filter(Boolean).join(", ") || "No address yet"}</Text>
                <LightningBadge status={statusForJob(lightning, item.id)} />
                <Text style={styles.meta}>
                  Checklist {item.checklist.complete}/{item.checklist.total}
                </Text>
              </Pressable>
            );
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  inner: { width: "100%", maxWidth: MAX_CONTENT_WIDTH, alignSelf: "center", paddingHorizontal: 16 },
  hero: { backgroundColor: colors.navy, paddingTop: 6, paddingBottom: 16 },
  brand: { fontSize: 13, fontFamily: fonts.bold, color: colors.accent, textTransform: "uppercase", letterSpacing: 1.5 },
  title: { fontSize: 40, fontFamily: fonts.display, color: colors.white, marginTop: 2 },
  date: { fontSize: 14, fontFamily: fonts.semibold, color: colors.navyMuted },
  row: { flexDirection: "row", gap: 8, marginTop: 12 },
  search: { marginTop: 10, borderRadius: 10, borderWidth: 1, borderColor: "rgba(255,255,255,0.25)", color: colors.white, paddingHorizontal: 12, paddingVertical: 9, fontFamily: fonts.body, fontSize: 15 },
  chip: { borderRadius: 99, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.3)", paddingHorizontal: 16, paddingVertical: 8 },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.white, fontFamily: fonts.bold, fontSize: 15 },
  chipOnText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 15 },
  listArea: { flex: 1 },
  list: { paddingTop: 12, paddingBottom: 24 },
  columns: { gap: 10 },
  card: { backgroundColor: colors.panel, borderRadius: 14, padding: 16, marginBottom: 10, borderWidth: 1, borderColor: colors.line },
  cardHalf: { flex: 1 },
  cardActive: { borderLeftWidth: 5, borderLeftColor: colors.accent },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  time: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 15 },
  pill: { overflow: "hidden", borderRadius: 99, paddingHorizontal: 9, paddingVertical: 3, fontSize: 11, fontFamily: fonts.bold, textTransform: "uppercase", letterSpacing: 0.5, color: colors.ink, backgroundColor: "#e8eef6" },
  pillActive: { backgroundColor: colors.tint, color: colors.accentText },
  pillDone: { backgroundColor: "#e3f4ec", color: colors.complete },
  name: { fontSize: 22, fontFamily: fonts.displayBold, color: colors.ink, marginTop: 4 },
  meta: { color: colors.muted, marginTop: 3, fontSize: 15, fontFamily: fonts.medium },
  empty: { color: colors.muted, marginTop: 12, fontSize: 15, fontFamily: fonts.body },
  error: { color: colors.attention, marginTop: 10, fontFamily: fonts.semibold },
});
