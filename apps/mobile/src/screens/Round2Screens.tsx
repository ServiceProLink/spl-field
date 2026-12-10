import { formatMoney, formatTimeInZone } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Image, Linking, Pressable, ScrollView, View } from "react-native";
import { api, ApiError, companyTimeZone } from "../api";
import { Text, TextInput } from "../i18n";
import { colors, fonts } from "../theme";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";

/** HCP gaps round 2 (Dec 9 2026): settings and report screens reached from More / Account. */
const errText = (err: unknown, fallback: string) => (err instanceof ApiError && err.status === 0 ? "Offline." : err instanceof Error && err.message ? err.message : fallback);

/* ---------------- Settings › Job fields ---------------- */
type FieldDef = { id: string; label: string; type: string; options: string[]; required: boolean };
const TYPES: { key: string; label: string }[] = [
  { key: "text", label: "Text" },
  { key: "number", label: "Number" },
  { key: "date", label: "Date" },
  { key: "select", label: "List" },
  { key: "checkbox", label: "Yes / no" },
];

export function JobFieldsSettingsScreen({ onBack }: { onBack: () => void }) {
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [editing, setEditing] = useState<FieldDef | null>(null);
  const [options, setOptions] = useState("");
  const [error, setError] = useState("");
  const load = () => api<{ fields: FieldDef[] }>("/job-fields").then((d) => setFields(d.fields)).catch((err) => setError(errText(err, "Didn't load.")));
  useEffect(() => {
    void load();
  }, []);
  async function save() {
    if (!editing) return;
    setError("");
    try {
      const body = JSON.stringify({ label: editing.label, type: editing.type, required: editing.required, options: options.split(",").map((s) => s.trim()).filter(Boolean) });
      await api(editing.id ? `/job-fields/${editing.id}` : "/job-fields", { method: editing.id ? "PUT" : "POST", body });
      setEditing(null);
      await load();
    } catch (err) {
      setError(errText(err, "That didn't save."));
    }
  }
  async function remove(f: FieldDef) {
    if (!(await confirmAction("Remove this field?", `${f.label} disappears from jobs. Answers already saved stay in the job history.`, "Remove"))) return;
    await api(`/job-fields/${f.id}`, { method: "DELETE" }).catch((err) => setError(errText(err, "That didn't delete.")));
    await load();
  }
  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Job fields</Text>
      <Text style={ui.meta}>Your own questions on every job, like gate type, square feet or HOA approval. Required fields must be filled before Finish.</Text>
      {fields.map((f) => (
        <View key={f.id} style={[ui.card, ui.between]}>
          <View style={{ flex: 1 }}>
            <Text style={ui.cardTitle}>{f.label}{f.required ? " *" : ""}</Text>
            <Text style={ui.hint}>{TYPES.find((t) => t.key === f.type)?.label}{f.options.length ? ` · ${f.options.join(", ")}` : ""}</Text>
          </View>
          <Pressable onPress={() => { setEditing(f); setOptions(f.options.join(", ")); }}><Text style={ui.link}>Edit</Text></Pressable>
          <Pressable onPress={() => void remove(f)}><Text style={[ui.hint, { color: colors.attention }]}>Remove</Text></Pressable>
        </View>
      ))}
      {!editing ? (
        <Pressable style={ui.primary} onPress={() => { setEditing({ id: "", label: "", type: "text", options: [], required: false }); setOptions(""); }} testID="job-field-new"><Text style={ui.primaryText}>Add a field</Text></Pressable>
      ) : (
        <View style={ui.card}>
          <Text style={ui.label}>Name</Text>
          <TextInput style={ui.input} value={editing.label} onChangeText={(label) => setEditing({ ...editing, label })} placeholder="e.g. Gate type" testID="job-field-label" />
          <Text style={ui.label}>Type</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
            {TYPES.map((t) => (
              <Pressable key={t.key} onPress={() => setEditing({ ...editing, type: t.key })} style={[ui.chip, editing.type === t.key && ui.chipOn]}><Text style={ui.chipText}>{t.label}</Text></Pressable>
            ))}
          </View>
          {editing.type === "select" ? (
            <>
              <Text style={ui.label}>Choices (comma between each)</Text>
              <TextInput style={ui.input} value={options} onChangeText={setOptions} placeholder="Swing, Slide, None" />
            </>
          ) : null}
          <Pressable onPress={() => setEditing({ ...editing, required: !editing.required })} style={{ paddingVertical: 10 }}><Text style={ui.body}>{editing.required ? "☑" : "☐"} Required before Finish</Text></Pressable>
          <Pressable style={ui.primary} onPress={() => void save()} testID="job-field-save"><Text style={ui.primaryText}>Save field</Text></Pressable>
          <Pressable onPress={() => setEditing(null)}><Text style={[ui.link, { textAlign: "center", marginTop: 12 }]}>Cancel</Text></Pressable>
        </View>
      )}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </KeyboardScrollView>
  );
}

/* ---------------- Settings › Late fees ---------------- */
type LateFee = { kind: "flat" | "percent"; amount: number; graceDays: number; repeat: "once" | "monthly"; maxFees: number };

export function LateFeesScreen({ onBack }: { onBack: () => void }) {
  const [s, setS] = useState<LateFee | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [amount, setAmount] = useState("");
  const [grace, setGrace] = useState("");
  const [max, setMax] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ settings: LateFee; canEdit: boolean }>("/settings/late-fees").then((d) => { setS(d.settings); setCanEdit(d.canEdit); setAmount(String(d.settings.amount)); setGrace(String(d.settings.graceDays)); setMax(String(d.settings.maxFees)); }).catch((err) => setError(errText(err, "Didn't load.")));
  }, []);
  async function save() {
    if (!s) return;
    setError("");
    setNotice("");
    try {
      const d = await api<{ settings: LateFee }>("/settings/late-fees", { method: "PUT", body: JSON.stringify({ ...s, amount: Number(amount), graceDays: Number(grace), maxFees: Number(max) }) });
      setS(d.settings);
      setNotice("Saved.");
    } catch (err) {
      setError(errText(err, "That didn't save."));
    }
  }
  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Late fees</Text>
      <Text style={ui.meta}>Added to sent invoices that are still unpaid after the due date plus the grace days. The fee shows on the invoice; SPL doesn't text or email the customer about it. You can waive a fee on any invoice.</Text>
      {s ? (
        <View style={ui.card}>
          <Text style={ui.label}>Fee</Text>
          <View style={[ui.row, { marginTop: 6 }]}>
            {(["flat", "percent"] as const).map((k) => (
              <Pressable key={k} disabled={!canEdit} onPress={() => setS({ ...s, kind: k })} style={[ui.chip, s.kind === k && ui.chipOn]}><Text style={ui.chipText}>{k === "flat" ? "Dollar amount" : "Percent of balance"}</Text></Pressable>
            ))}
          </View>
          <TextInput style={ui.input} editable={canEdit} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder={s.kind === "flat" ? "25" : "5"} testID="late-fee-amount" />
          <Text style={ui.label}>Grace days after the due date</Text>
          <TextInput style={ui.input} editable={canEdit} value={grace} onChangeText={setGrace} keyboardType="number-pad" />
          <Text style={ui.label}>How often</Text>
          <View style={[ui.row, { marginTop: 6 }]}>
            {(["once", "monthly"] as const).map((k) => (
              <Pressable key={k} disabled={!canEdit} onPress={() => setS({ ...s, repeat: k })} style={[ui.chip, s.repeat === k && ui.chipOn]}><Text style={ui.chipText}>{k === "once" ? "Once" : "Every 30 days"}</Text></Pressable>
            ))}
          </View>
          {s.repeat === "monthly" ? (
            <>
              <Text style={ui.label}>Most fees per invoice</Text>
              <TextInput style={ui.input} editable={canEdit} value={max} onChangeText={setMax} keyboardType="number-pad" />
            </>
          ) : null}
          {canEdit ? <Pressable style={ui.primary} onPress={() => void save()} testID="late-fee-save"><Text style={ui.primaryText}>Save</Text></Pressable> : <Text style={ui.hint}>Only the owner can change these.</Text>}
          <Text style={ui.hint}>Turn late fees on or off in More › Features.</Text>
        </View>
      ) : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </KeyboardScrollView>
  );
}

/* ---------------- Reports (office) and Leaderboard (everyone when on) ---------------- */
const PERIODS = [
  { key: "this_week", label: "This week" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "this_year", label: "This year" },
];
type Kpi = { key: string; label: string; value: number | null; money: boolean; percent?: boolean; note?: string };
type Profit = { revenue: number; materials: number; labor: number; jobExpenses: number; overhead: number; totalCosts: number; profit: number; margin: number | null; collected: number; unpaidBalance: number; unpaidCount: number; jobs: { jobId: string; number: string; title: string; customerName: string; revenue: number; totalCost: number; profit: number; margin: number | null }[] };
type Board = { canSeeMoney: boolean; period: { label: string }; people: { rank: number; name: string; jobsCompleted: number; hoursWorked: number; me: boolean; revenue?: number }[]; estimators: { name: string; won: number; winRate: number | null; wonValue?: number }[] };

function PeriodChips({ period, onPick }: { period: string; onPick: (key: string) => void }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
      {PERIODS.map((p) => <Pressable key={p.key} onPress={() => onPick(p.key)} style={[ui.chip, period === p.key && ui.chipOn]}><Text style={ui.chipText}>{p.label}</Text></Pressable>)}
    </View>
  );
}

function BoardList({ board }: { board: Board }) {
  return (
    <>
      {board.people.map((p) => (
        <View key={`${p.rank}-${p.name}`} style={[ui.card, ui.between, p.me && { borderColor: colors.accent }]}>
          <Text style={{ fontFamily: fonts.display, fontSize: 24, color: p.rank === 1 ? colors.accentText : colors.ink, width: 36 }}>{p.rank}</Text>
          <View style={{ flex: 1 }}>
            <Text style={ui.cardTitle}>{p.name}{p.me ? " (you)" : ""}</Text>
            <Text style={ui.hint}>{p.jobsCompleted} {p.jobsCompleted === 1 ? "job" : "jobs"} · {p.hoursWorked} hrs{board.canSeeMoney && p.revenue !== undefined ? ` · ${formatMoney(p.revenue)}` : ""}</Text>
          </View>
        </View>
      ))}
      {board.people.length === 0 ? <Text style={ui.hint}>Nobody finished a job in this period yet.</Text> : null}
      {board.estimators.length ? <Text style={ui.section}>Estimates won</Text> : null}
      {board.estimators.map((e) => <Text key={e.name} style={[ui.body, { marginTop: 6 }]}>{e.name} · {e.won} won{e.winRate !== null ? ` · ${Math.round(e.winRate)}%` : ""}{e.wonValue !== undefined ? ` · ${formatMoney(e.wonValue)}` : ""}</Text>)}
    </>
  );
}

export function ReportsScreen({ onBack, canSeeCosts, leaderboardOn, onOpenJob }: { onBack: () => void; canSeeCosts: boolean; leaderboardOn: boolean; onOpenJob: (jobId: string) => void }) {
  const [tab, setTab] = useState<"summary" | "profit" | "board">("summary");
  const [period, setPeriod] = useState("this_month");
  const [kpis, setKpis] = useState<Kpi[]>([]);
  const [profit, setProfit] = useState<Profit | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setError("");
    if (tab === "summary") api<{ kpis: Kpi[] }>(`/reports?period=${period}`).then((d) => setKpis(d.kpis)).catch((err) => setError(errText(err, "Didn't load.")));
    if (tab === "profit") api<Profit>(`/profit?period=${period}`).then(setProfit).catch((err) => setError(errText(err, "Didn't load.")));
    if (tab === "board") api<Board>(`/reports/leaderboard?period=${period}`).then(setBoard).catch((err) => setError(errText(err, "Didn't load.")));
  }, [tab, period]);
  const tabs = [{ key: "summary" as const, label: "Summary" }, ...(canSeeCosts ? [{ key: "profit" as const, label: "Cost and profit" }] : []), ...(leaderboardOn ? [{ key: "board" as const, label: "Leaderboard" }] : [])];
  const fmt = (k: Kpi) => (k.value === null ? "—" : k.money ? formatMoney(k.value) : k.percent ? `${Math.round(k.value)}%` : String(k.value));
  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Reports</Text>
      <View style={{ flexDirection: "row", gap: 6, marginTop: 10 }}>
        {tabs.map((t) => <Pressable key={t.key} onPress={() => setTab(t.key)} style={[ui.chip, tab === t.key && ui.chipOn]} testID={`reports-tab-${t.key}`}><Text style={ui.chipText}>{t.label}</Text></Pressable>)}
      </View>
      <PeriodChips period={period} onPick={setPeriod} />
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {tab === "summary" ? kpis.map((k) => (
        <View key={k.key} style={[ui.card, ui.between]}>
          <View style={{ flex: 1 }}>
            <Text style={ui.hint}>{k.label}</Text>
            {k.note ? <Text style={ui.hint}>{k.note}</Text> : null}
          </View>
          <Text style={{ fontFamily: fonts.display, fontSize: 22, color: colors.ink }}>{fmt(k)}</Text>
        </View>
      )) : null}
      {tab === "profit" && profit ? (
        <>
          <View style={ui.card}>
            {([["Revenue", profit.revenue], ["Materials", -profit.materials], ["Labor", -profit.labor], ["Other job costs", -profit.jobExpenses], ["Overhead", -profit.overhead]] as const).map(([label, value]) => (
              <View key={label} style={[ui.between, { paddingVertical: 3 }]}><Text style={ui.body}>{label}</Text><Text style={ui.body}>{formatMoney(value)}</Text></View>
            ))}
            <View style={[ui.between, { borderTopWidth: 1, borderTopColor: colors.line, marginTop: 6, paddingTop: 6 }]}>
              <Text style={ui.cardTitle}>Profit</Text>
              <Text style={[ui.cardTitle, { color: profit.profit < 0 ? colors.attention : colors.ink }]}>{formatMoney(profit.profit)}{profit.margin !== null ? ` · ${profit.margin}%` : ""}</Text>
            </View>
            <Text style={ui.hint}>Collected {formatMoney(profit.collected)} · {profit.unpaidCount} unpaid invoice{profit.unpaidCount === 1 ? "" : "s"} ({formatMoney(profit.unpaidBalance)})</Text>
          </View>
          <Text style={ui.section}>By job</Text>
          {profit.jobs.slice(0, 40).map((j) => (
            <Pressable key={j.jobId} style={ui.card} onPress={() => onOpenJob(j.jobId)}>
              <View style={ui.between}>
                <Text style={[ui.body, { flex: 1 }]} numberOfLines={1}>#{j.number} {j.customerName}</Text>
                <Text style={[ui.body, { color: j.profit < 0 ? colors.attention : colors.ink }]}>{formatMoney(j.profit)}</Text>
              </View>
              <Text style={ui.hint}>{formatMoney(j.revenue)} revenue · {formatMoney(j.totalCost)} cost{j.margin !== null ? ` · ${j.margin}%` : ""}</Text>
            </Pressable>
          ))}
          {profit.jobs.length === 0 ? <Text style={ui.hint}>No completed jobs in this period.</Text> : null}
        </>
      ) : null}
      {tab === "board" && board ? <BoardList board={board} /> : null}
    </ScrollView>
  );
}

export function LeaderboardScreen({ onBack, backLabel }: { onBack: () => void; backLabel: string }) {
  const [period, setPeriod] = useState("this_month");
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Board>(`/reports/leaderboard?period=${period}`).then(setBoard).catch((err) => setError(errText(err, "Didn't load.")));
  }, [period]);
  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.title}>Leaderboard</Text>
      <Text style={ui.meta}>Jobs finished and hours worked by each person.</Text>
      <PeriodChips period={period} onPick={setPeriod} />
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {board ? <BoardList board={board} /> : null}
    </ScrollView>
  );
}

/* ---------------- Team schedule (read-only, for techs when the owner allows it) ---------------- */
type TeamJob = { id: string; number: string | null; title: string | null; status: string; start: string | null; end: string | null; city: string | null; people: string[]; mine: boolean };

export function TeamScheduleScreen({ onBack, backLabel, onOpenJob }: { onBack: () => void; backLabel: string; onOpenJob: (jobId: string) => void }) {
  const [jobs, setJobs] = useState<TeamJob[]>([]);
  const [zone, setZone] = useState("America/Chicago");
  const [error, setError] = useState("");
  useEffect(() => {
    void companyTimeZone().then(setZone);
    api<{ jobs: TeamJob[] }>("/schedule/team?days=7").then((d) => setJobs(d.jobs)).catch((err) => setError(errText(err, "Didn't load.")));
  }, []);
  const days = new Map<string, TeamJob[]>();
  for (const job of jobs) {
    const key = job.start ? new Date(job.start).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", timeZone: zone }) : "No date";
    days.set(key, [...(days.get(key) ?? []), job]);
  }
  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.title}>Team schedule</Text>
      <Text style={ui.meta}>Who's on what for the next 7 days. Your own jobs open; the rest are view only.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {[...days.entries()].map(([day, list]) => (
        <View key={day}>
          <Text style={ui.section}>{day}</Text>
          {list.map((job) => (
            <Pressable key={job.id} disabled={!job.mine} onPress={() => onOpenJob(job.id)} style={[ui.card, job.mine && { borderColor: colors.accent }]}>
              <Text style={ui.cardTitle}>{job.start ? formatTimeInZone(new Date(job.start), zone) : ""} {job.title || "Job"}{job.city ? ` · ${job.city}` : ""}</Text>
              <Text style={ui.hint}>{job.people.length ? job.people.join(", ") : "Unassigned"}{job.mine ? " · you" : ""}</Text>
            </Pressable>
          ))}
        </View>
      ))}
      {!error && jobs.length === 0 ? <Text style={ui.hint}>Nothing scheduled in the next 7 days.</Text> : null}
    </ScrollView>
  );
}

/* ---------------- Team map (last GPS stamp of each person; OpenStreetMap tiles, no tracking) ---------------- */
type Pin = { userId: string; name: string; lat: number; lng: number; label: string; at: string };
const TILE = 256;

function project(lat: number, lng: number, zoom: number) {
  const scale = TILE * 2 ** zoom;
  const x = ((lng + 180) / 360) * scale;
  const s = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
  return { x, y };
}

export function TeamMap({ pins, width, height = 280 }: { pins: Pin[]; width: number; height?: number }) {
  if (!pins.length || width <= 0) return null;
  const lats = pins.map((p) => p.lat);
  const lngs = pins.map((p) => p.lng);
  // Pick the closest zoom that fits every pin with some margin.
  let zoom = 15;
  for (; zoom > 3; zoom--) {
    const a = project(Math.max(...lats), Math.min(...lngs), zoom);
    const b = project(Math.min(...lats), Math.max(...lngs), zoom);
    if (b.x - a.x < width * 0.75 && b.y - a.y < height * 0.75) break;
  }
  const center = project((Math.max(...lats) + Math.min(...lats)) / 2, (Math.max(...lngs) + Math.min(...lngs)) / 2, zoom);
  const left = center.x - width / 2;
  const top = center.y - height / 2;
  const tiles: { key: string; x: number; y: number; url: string }[] = [];
  const max = 2 ** zoom;
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + width) / TILE); tx++) {
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + height) / TILE); ty++) {
      if (ty < 0 || ty >= max) continue;
      const wrapped = ((tx % max) + max) % max;
      tiles.push({ key: `${tx}-${ty}`, x: tx * TILE - left, y: ty * TILE - top, url: `https://tile.openstreetmap.org/${zoom}/${wrapped}/${ty}.png` });
    }
  }
  return (
    <View style={{ width, height, overflow: "hidden", borderRadius: 12, backgroundColor: colors.line, marginTop: 12 }} testID="team-map">
      {tiles.map((t) => <Image key={t.key} source={{ uri: t.url, headers: { "User-Agent": "SPLField/1.2 (admin@serviceprolink.io)" } }} style={{ position: "absolute", left: t.x, top: t.y, width: TILE, height: TILE }} />)}
      {pins.map((p) => {
        const at = project(p.lat, p.lng, zoom);
        return (
          <View key={p.userId} style={{ position: "absolute", left: at.x - left - 14, top: at.y - top - 30, alignItems: "center" }}>
            <View style={{ backgroundColor: colors.accent, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, borderWidth: 2, borderColor: colors.white }}>
              <Text style={{ fontFamily: fonts.bold, color: colors.onAccent, fontSize: 12 }}>{p.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 3)}</Text>
            </View>
            <View style={{ width: 2, height: 8, backgroundColor: colors.navy }} />
          </View>
        );
      })}
      <Pressable onPress={() => void Linking.openURL("https://www.openstreetmap.org/copyright")} style={{ position: "absolute", right: 0, bottom: 0, backgroundColor: "rgba(255,255,255,0.85)", paddingHorizontal: 4 }}>
        <Text style={{ fontSize: 10, color: colors.ink }}>© OpenStreetMap contributors</Text>
      </Pressable>
    </View>
  );
}
