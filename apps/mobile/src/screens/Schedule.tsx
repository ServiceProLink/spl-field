import AsyncStorage from "@react-native-async-storage/async-storage";
import { addDaysKey, coversDate, dateKeyInZone, formatDayKey, formatTimeInZone, JOB_STATUS_LABEL, routeUrl } from "@serviceprolink/shared";
import { useEffect, useMemo, useState } from "react";
import { Linking, Pressable, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Text } from "../i18n";
import { api, localCacheWriter, ApiError, companyTimeZone } from "../api";
import { colors, fonts, listLayout } from "../theme";
import type { CrewJob } from "./Jobs";
import { LightningBadge } from "../components/LightningBadge";
import { statusForJob, useLightningBoard } from "../lightning";

/** Uses the same GET /jobs?mine=1 the Jobs tab uses (already on the live API); the week is worked out on the phone. */
const CACHE = "spl.cache.schedule";
const WEEKS_AHEAD = 3;

/** `everyone` (office roles only): every crew's jobs. Crew always get their own (`mine=1`). */
export function ScheduleScreen({ onOpen, everyone = false }: { onOpen: (jobId: string) => void; everyone?: boolean }) {
  const cacheKey = everyone ? `${CACHE}.office` : CACHE;
  const [jobs, setJobs] = useState<CrewJob[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [zone, setZone] = useState("America/Chicago");
  const [week, setWeek] = useState(0);
  const [day, setDay] = useState<string | null>(null);
  const { width } = useWindowDimensions();
  const { maxWidth } = listLayout(width);
  const wide = width >= 1000;
  const lightning = useLightningBoard();

  async function load() {
    const saveCache = await localCacheWriter();
    setLoading(true);
    const tz = await companyTimeZone();
    setZone(tz);
    try {
      const data = await api<{ jobs: CrewJob[] }>(everyone ? "/jobs" : "/jobs?mine=1");
      setJobs(data.jobs);
      await saveCache(cacheKey, JSON.stringify(data.jobs));
      setError("");
    } catch (err) {
      const cached = await AsyncStorage.getItem(cacheKey);
      if (cached) setJobs(JSON.parse(cached) as CrewJob[]);
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Showing the schedule saved on this phone." : err instanceof Error ? err.message : "The schedule didn't load.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const today = dateKeyInZone(new Date(), zone);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysKey(today, week * 7 + i)), [today, week]);
  const byDay = useMemo(() => {
    const map: Record<string, CrewJob[]> = {};
    for (const key of days) {
      map[key] = jobs
        .filter((job) => coversDate(job.scheduledStart, job.scheduledEnd ?? null, key, zone) || (job.visits ?? []).some((visit) => coversDate(visit.scheduledStart, visit.scheduledEnd, key, zone)))
        .sort((a, b) => String(a.scheduledStart).localeCompare(String(b.scheduledStart)));
    }
    return map;
  }, [jobs, days, zone]);
  const weekTotal = days.reduce((sum, key) => sum + byDay[key].length, 0);
  const shown = day && days.includes(day) ? [day] : days;
  const title = week === 0 ? "This week" : week === 1 ? "Next week" : `Week of ${formatDayKey(days[0]).replace(/^\w+, /, "")}`;

  function dayLabel(key: string) {
    if (key === today) return `Today · ${formatDayKey(key)}`;
    if (key === addDaysKey(today, 1)) return `Tomorrow · ${formatDayKey(key)}`;
    return formatDayKey(key);
  }

  function changeWeek(delta: number) {
    setWeek((w) => Math.min(WEEKS_AHEAD, Math.max(0, w + delta)));
    setDay(null);
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.hero}>
        <View style={[styles.inner, { maxWidth }]}>
          <Text style={styles.brand}>{everyone ? "SPL Field · All crews" : "SPL Field"}</Text>
          <View style={styles.titleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.range}>
                {formatDayKey(days[0])} – {formatDayKey(days[6])} · {weekTotal} job{weekTotal === 1 ? "" : "s"}
              </Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Earlier week" disabled={week === 0} onPress={() => changeWeek(-1)} style={[styles.arrow, week === 0 && styles.arrowOff]} testID="week-prev">
              <Text style={styles.arrowText}>‹</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Next week" disabled={week === WEEKS_AHEAD} onPress={() => changeWeek(1)} style={[styles.arrow, week === WEEKS_AHEAD && styles.arrowOff]} testID="week-next">
              <Text style={styles.arrowText}>›</Text>
            </Pressable>
          </View>
          <View style={styles.strip}>
            {days.map((key) => {
              const on = day === key;
              const count = byDay[key].length;
              const [weekday, , dayNum] = formatDayKey(key).replace(",", "").split(" ");
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${dayLabel(key)}, ${count} job${count === 1 ? "" : "s"}`}
                  onPress={() => setDay(on ? null : key)}
                  style={[styles.dayBox, key === today && styles.dayToday, on && styles.dayOn]}
                  testID={`day-${key}`}
                >
                  <Text style={[styles.dayName, on && styles.dayOnText]}>{weekday}</Text>
                  <Text style={[styles.dayNum, on && styles.dayOnText]}>{dayNum}</Text>
                  <Text style={[styles.dayCount, on && styles.dayOnText]}>{count ? `${count} job${count === 1 ? "" : "s"}` : "—"}</Text>
                </Pressable>
              );
            })}
          </View>
          {day ? (
            <Pressable onPress={() => setDay(null)} accessibilityRole="button" testID="show-week">
              <Text style={styles.showAll}>Show the whole week</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      <ScrollView refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />} contentContainerStyle={[styles.inner, styles.list, { maxWidth }]}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={wide ? styles.grid : undefined}>
          {shown.map((key) => (
            <View key={key} style={[styles.section, wide && styles.sectionWide]}>
              <Text style={[styles.sectionTitle, key === today && styles.sectionToday]}>{dayLabel(key)}</Text>
              {byDay[key].length > 1 && routeUrl(byDay[key]) ? (
                // Gap 14: the whole day's stops, in order, as one route.
                <Pressable onPress={() => void Linking.openURL(routeUrl(byDay[key])!)} accessibilityRole="link" testID={`day-route-${key}`}>
                  <Text style={styles.showAll}>Open the day's route in Maps</Text>
                </Pressable>
              ) : null}
              {byDay[key].length === 0 ? (
                <Text style={styles.none}>{loading ? "Loading…" : "Nothing scheduled"}</Text>
              ) : (
                byDay[key].map((job) => {
                  const startsToday = job.scheduledStart ? dateKeyInZone(new Date(job.scheduledStart), zone) === key : false;
                  const active = job.status === "in_progress" || job.status === "en_route";
                  return (
                    <Pressable key={`${key}-${job.id}`} style={[styles.card, active && styles.cardActive]} onPress={() => onOpen(job.id)} accessibilityRole="button">
                      <View style={styles.cardTop}>
                        <Text style={styles.time}>{startsToday && job.scheduledStart ? formatTimeInZone(new Date(job.scheduledStart), zone) : "Continues"}</Text>
                        <Text style={[styles.pill, active ? styles.pillActive : job.status === "complete" ? styles.pillDone : null]}>{JOB_STATUS_LABEL[job.status]}</Text>
                      </View>
                      <Text style={styles.name}>
                        {job.customer.firstName} {job.customer.lastName}
                      </Text>
                      <Text style={styles.meta}>
                        {job.city || "No city"} · {job.areaType?.replaceAll("_", " ") || "Floor"} · {job.number}
                      </Text>
                      <LightningBadge status={statusForJob(lightning, job.id)} />
                    </Pressable>
                  );
                })
              )}
            </View>
          ))}
        </View>
        {!loading && weekTotal === 0 ? <Text style={styles.empty}>No jobs for your crew this week. The office schedules jobs and they show up here. Pull down to refresh.</Text> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  inner: { width: "100%", alignSelf: "center", paddingHorizontal: 16 },
  hero: { backgroundColor: colors.navy, paddingTop: 6, paddingBottom: 14 },
  brand: { fontSize: 13, fontFamily: fonts.bold, color: colors.accent, textTransform: "uppercase", letterSpacing: 1.5 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 },
  title: { fontSize: 36, fontFamily: fonts.display, color: colors.white },
  range: { fontSize: 14, fontFamily: fonts.semibold, color: colors.navyMuted },
  arrow: { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.3)", alignItems: "center", justifyContent: "center" },
  arrowOff: { opacity: 0.3 },
  arrowText: { color: colors.white, fontSize: 26, fontFamily: fonts.bold, marginTop: -3 },
  strip: { flexDirection: "row", gap: 6, marginTop: 12 },
  dayBox: { flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: 12, backgroundColor: colors.navySoft },
  dayToday: { borderWidth: 1.5, borderColor: colors.accent },
  dayOn: { backgroundColor: colors.accent },
  dayName: { color: colors.navyMuted, fontFamily: fonts.semibold, fontSize: 12 },
  dayNum: { color: colors.white, fontFamily: fonts.display, fontSize: 22 },
  dayCount: { color: colors.navyMuted, fontFamily: fonts.medium, fontSize: 10 },
  dayOnText: { color: colors.onAccent },
  showAll: { color: colors.accent, fontFamily: fonts.bold, fontSize: 15, marginTop: 10 },
  list: { paddingTop: 12, paddingBottom: 24 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  section: { marginBottom: 14 },
  sectionWide: { width: "32%" },
  sectionTitle: { fontSize: 17, fontFamily: fonts.displayBold, color: colors.ink, marginBottom: 6 },
  sectionToday: { color: colors.accentText },
  none: { color: colors.muted, fontFamily: fonts.body, fontSize: 14, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.line, borderStyle: "dashed" },
  card: { backgroundColor: colors.panel, borderRadius: 14, padding: 14, marginBottom: 8, borderWidth: 1, borderColor: colors.line },
  cardActive: { borderLeftWidth: 5, borderLeftColor: colors.accent },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  time: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 15 },
  pill: { overflow: "hidden", borderRadius: 99, paddingHorizontal: 9, paddingVertical: 3, fontSize: 11, fontFamily: fonts.bold, textTransform: "uppercase", letterSpacing: 0.5, color: colors.ink, backgroundColor: "#e8eef6" },
  pillActive: { backgroundColor: colors.tint, color: colors.accentText },
  pillDone: { backgroundColor: "#e3f4ec", color: colors.complete },
  name: { fontSize: 20, fontFamily: fonts.displayBold, color: colors.ink, marginTop: 4 },
  meta: { color: colors.muted, marginTop: 3, fontSize: 14, fontFamily: fonts.medium },
  empty: { color: colors.muted, marginTop: 4, fontSize: 15, fontFamily: fonts.body },
  error: { color: colors.attention, marginBottom: 10, fontFamily: fonts.semibold },
});
