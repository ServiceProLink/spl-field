import { Ionicons } from "@expo/vector-icons";
import { dateKeyInZone, formatMoney, formatTimeInZone, JOB_STATUS_LABEL, type JobStatus } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Modal, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { Text } from "../i18n";
import { api, ApiError, companyTimeZone } from "../api";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { LightningBadge } from "../components/LightningBadge";
import { statusForJob, useLightningBoard } from "../lightning";

export type CreateKind = "job" | "estimate" | "lead" | "customer";

type Card = { count: number; amount?: number; label: string };
type Kpi = { key: string; label: string; value: number | null; money: boolean; percent?: boolean; delta: number | null; note?: string };
type Activity = { kind: "job" | "estimate"; id: string; number: string; label: string; actor: string | null; at: string };
type HomeData = { today: string; cards: { estimates: Card; jobs: Card; invoices: Card | null }; monthToDate: Kpi[] | null; activity: Activity[] };
type TodayJob = { id: string; number: string; status: JobStatus; scheduledStart: string | null; customer: { firstName: string; lastName: string }; address1: string | null; city: string | null };

/** Which "+ Create" items this person may use. The API enforces the same rules. */
export type CreateAccess = { job: boolean; estimate: boolean; lead: boolean; customer: boolean };

/** "+ Create" menu (HCP's Create: Job, Estimate, Lead, Customer). Items the person can't use are left out. */
export function CreateMenu({ visible, access, onClose, onPick }: { visible: boolean; access: CreateAccess; onClose: () => void; onPick: (kind: CreateKind) => void }) {
  const items: { kind: CreateKind; icon: keyof typeof Ionicons.glyphMap; label: string; sub: string }[] = [
    { kind: "job" as const, icon: "construct-outline" as const, label: "Job", sub: "Book work for a customer" },
    { kind: "estimate" as const, icon: "document-text-outline" as const, label: "Estimate", sub: "Price it out, send when ready" },
    { kind: "lead" as const, icon: "funnel-outline" as const, label: "Lead", sub: "Someone who asked about work" },
    { kind: "customer" as const, icon: "person-add-outline" as const, label: "Customer", sub: "Add a customer record" },
  ].filter((item) => access[item.kind]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1 }}>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(14,28,51,0.45)", justifyContent: "flex-end" }} onPress={onClose} testID="create-menu-backdrop">
        <Pressable style={{ backgroundColor: colors.panel, borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16, paddingBottom: 32 }} onPress={() => undefined} testID="create-menu">
          <Text style={[ui.cardTitle, { fontSize: 18, marginBottom: 8 }]}>Create</Text>
          {items.map((item, index) => (
            <Pressable key={item.kind} accessibilityRole="button" testID={`create-${item.kind}`} onPress={() => onPick(item.kind)} style={[{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
              <Ionicons name={item.icon} size={24} color={colors.ink} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: fonts.semibold, fontSize: 16, color: colors.ink }}>{item.label}</Text>
                <Text style={ui.hint}>{item.sub}</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={colors.muted} />
            </Pressable>
          ))}
          {items.length === 0 ? <Text style={ui.meta}>Creating is turned off for your account.</Text> : null}
          <Pressable accessibilityRole="button" onPress={onClose} style={ui.secondaryFit} testID="create-cancel"><Text style={ui.secondaryText}>Cancel</Text></Pressable>
        </Pressable>
      </Pressable>
      </SystemSafeArea>
    </Modal>
  );
}

/** Office Home (structure like HCP Home): search + Create, Estimates / Jobs / Invoices cards, Month to date, Today's schedule, Recent activity. Real data only. */
export function HomeScreen({
  firstName,
  createAccess,
  onSearch,
  onCreate,
  onOpenJob,
  onOpenEstimate,
  onAllJobs,
  onEstimates,
  onInvoices,
}: {
  firstName: string;
  createAccess: CreateAccess;
  onSearch: () => void;
  onCreate: (kind: CreateKind) => void;
  onOpenJob: (jobId: string) => void;
  onOpenEstimate: (estimateId: string) => void;
  onAllJobs: () => void;
  onEstimates: () => void;
  onInvoices?: () => void;
}) {
  const [data, setData] = useState<HomeData | null>(null);
  const [today, setToday] = useState<TodayJob[]>([]);
  const [zone, setZone] = useState("America/Chicago");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(false);
  const lightning = useLightningBoard();

  async function load() {
    setLoading(true);
    try {
      const tz = await companyTimeZone();
      setZone(tz);
      const [home, jobs] = await Promise.all([api<HomeData>("/home"), api<{ jobs: TodayJob[] }>(`/jobs?date=${dateKeyInZone(new Date(), tz)}`)]);
      setData(home);
      setToday(jobs.jobs);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Home needs a connection." : err instanceof Error ? err.message : "Home didn't load.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const card = (key: string, icon: keyof typeof Ionicons.glyphMap, title: string, value: Card | null | undefined, onPress?: () => void, link?: string) =>
    value ? (
      <Pressable key={key} accessibilityRole="button" disabled={!onPress} onPress={onPress} testID={`home-card-${key}`} style={[ui.card, { marginTop: 10 }]}>
        <View style={ui.between}>
          <View style={ui.row}>
            <Ionicons name={icon} size={20} color={colors.ink} />
            <Text style={ui.cardTitle}>{title}</Text>
          </View>
          {onPress ? <Ionicons name="chevron-forward" size={18} color={colors.muted} /> : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10, marginTop: 8 }}>
          <Text style={{ fontFamily: fonts.display, fontSize: 34, color: colors.ink }}>{value.count}</Text>
          <View style={{ flexShrink: 1 }}>
            <Text style={{ fontFamily: fonts.semibold, color: colors.ink }}>{value.label}</Text>
            {value.amount !== undefined ? <Text style={ui.hint}>{formatMoney(value.amount)}</Text> : null}
          </View>
        </View>
        {link ? <Text style={[ui.link, { marginTop: 6, fontSize: 13 }]}>{link}</Text> : null}
      </Pressable>
    ) : null;

  const kpiValue = (kpi: Kpi) => (kpi.value === null ? "—" : kpi.money ? formatMoney(kpi.value) : kpi.percent ? `${kpi.value}%` : String(kpi.value));
  const when = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(iso));

  return (
    <View style={{ flex: 1 }}>
      <View style={ui.hero}>
        <Text style={ui.brand}>SPL Field · Office</Text>
        <Text style={ui.heroTitle}>{firstName ? `Hi, ${firstName}` : "Home"}</Text>
        <View style={[ui.row, { marginTop: 10 }]}>
          <Pressable accessibilityRole="search" onPress={onSearch} testID="home-search" style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.white, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 }}>
            <Ionicons name="search" size={18} color={colors.muted} />
            <Text style={{ color: colors.muted, fontFamily: fonts.body, fontSize: 15 }}>Search customers, jobs, estimates</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => setMenu(true)} testID="home-create" style={[ui.primary, { marginTop: 0, paddingVertical: 10, paddingHorizontal: 14 }]}>
            <Text style={ui.primaryText}>+ Create</Text>
          </Pressable>
        </View>
      </View>
      <ScrollView contentContainerStyle={[ui.pad, { paddingBottom: 110 }]} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />} testID="home-screen">
        {error ? <Text style={ui.error}>{error}</Text> : null}
        {data ? (
          <>
            {card("estimates", "document-text-outline", "Estimates", data.cards.estimates, onEstimates, "View all estimates")}
            {card("jobs", "construct-outline", "Jobs", data.cards.jobs, onAllJobs, "View all jobs")}
            {card("invoices", "cash-outline", "Invoices", data.cards.invoices, onInvoices, onInvoices ? "View all invoices" : undefined)}
            {data.monthToDate && data.monthToDate.length ? (
              <>
                <Text style={ui.section}>Month to date</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }} testID="home-mtd">
                  {data.monthToDate.map((kpi) => (
                    <View key={kpi.key} style={{ flexGrow: 1, flexBasis: "45%", backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12 }}>
                      <Text style={[ui.hint, { marginTop: 0, textTransform: "uppercase" }]}>{kpi.label}</Text>
                      <Text style={{ fontFamily: fonts.bold, fontSize: 20, color: colors.ink, marginTop: 4 }}>{kpiValue(kpi)}</Text>
                      {kpi.delta !== null && kpi.delta !== undefined ? (
                        <Text style={{ fontFamily: fonts.semibold, fontSize: 12, color: kpi.delta >= 0 ? colors.complete : colors.attention }}>{kpi.delta >= 0 ? "▲" : "▼"} {Math.abs(kpi.delta)}% vs last month</Text>
                      ) : null}
                    </View>
                  ))}
                </View>
              </>
            ) : null}
          </>
        ) : null}
        <View style={[ui.between, { marginTop: 18 }]}>
          <Text style={[ui.section, { marginTop: 0 }]}>Today's schedule</Text>
          <Pressable onPress={onAllJobs} accessibilityRole="link" testID="home-all-jobs"><Text style={[ui.link, { fontSize: 13 }]}>All jobs</Text></Pressable>
        </View>
        {today.length === 0 && !loading ? <Text style={[ui.meta, { marginTop: 8 }]}>Nothing on the schedule today.</Text> : null}
        {today.map((job) => (
          <Pressable key={job.id} accessibilityRole="button" onPress={() => onOpenJob(job.id)} style={ui.card} testID="home-today-job">
            <View style={ui.between}>
              <Text style={{ fontFamily: fonts.bold, color: colors.accentText }}>{job.scheduledStart ? formatTimeInZone(new Date(job.scheduledStart), zone) : "Unscheduled"}</Text>
              <Text style={ui.hint}>{JOB_STATUS_LABEL[job.status] ?? job.status}</Text>
            </View>
            <Text style={ui.cardTitle}>{`${job.customer.firstName} ${job.customer.lastName}`.trim()}</Text>
            <Text style={ui.meta}>{[job.number, [job.address1, job.city].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</Text>
            <LightningBadge status={statusForJob(lightning, job.id)} />
          </Pressable>
        ))}
        {data && data.activity.length ? (
          <>
            <Text style={ui.section}>Recent activity</Text>
            <View style={[ui.card, { paddingVertical: 4 }]} testID="home-activity">
              {data.activity.map((item, index) => (
                <Pressable key={`${item.kind}-${item.id}-${item.at}-${index}`} accessibilityRole="button" onPress={() => (item.kind === "job" ? onOpenJob(item.id) : onOpenEstimate(item.id))} style={[{ paddingVertical: 10 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
                  <Text style={[ui.body, { fontFamily: fonts.semibold }]}>{item.label} · {item.number}</Text>
                  <Text style={ui.hint}>{[item.actor, when(item.at)].filter(Boolean).join(" · ")}</Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}
      </ScrollView>
      <CreateMenu visible={menu} access={createAccess} onClose={() => setMenu(false)} onPick={(kind) => { setMenu(false); onCreate(kind); }} />
    </View>
  );
}
