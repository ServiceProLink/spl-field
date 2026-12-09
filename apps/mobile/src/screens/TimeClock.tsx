import { stampLocation } from "../gps";
import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { dateKeyInZone, formatDayKey, formatTimeInZone, zonedParts, zonedTimeToUtc } from "@serviceprolink/shared";
import { api } from "../api";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors, fonts } from "../theme";

/**
 * Time clock, Housecall Pro style (Dec 9 2026): big status card with a live timer, one large Clock in / Clock out button that
 * stays pinned above the tab bar, today's jobs as cards, breaks, switching jobs, today's entries, week totals, change requests
 * (crew) and editing plus "who's clocked in now" (office / owner).
 */
type JobRef = { id: string; number: string | null; title: string | null };
type Shift = {
  id: string;
  userId: string;
  userName: string | null;
  job: JobRef | null;
  clockIn: string;
  clockOut: string | null;
  status: "open" | "closed" | "approved";
  hours: number;
  breakMinutes: number;
  onBreak: boolean;
  day?: string;
};
type JobChoice = { id: string; number: string; label: string; today: boolean; status: string; customerName?: string; address?: string | null; scheduledStart?: string | null; scheduledEnd?: string | null };
type ClockedIn = { shiftId: string; userId: string; name: string; clockIn: string; job: JobRef | null; onBreak: boolean; minutes: number };
type Clock = {
  timezone: string;
  current: Shift | null;
  todayHours: number;
  weekHours: number;
  week: { start: string; label: string };
  jobs: JobChoice[];
  canManage: boolean;
  clockedInNow?: ClockedIn[];
};
type Sheet = {
  week: { start: string; label: string; prev: string; next: string; timezone: string; days: { key: string }[] };
  canManage: boolean;
  summary: { userId: string; name: string; total: number; approvedHours: number; pendingCount: number; overtime: number }[];
  entries: Shift[];
  totals: { hours: number; approvedHours: number; pending: number };
  pendingRequests: number;
};
type EditRequest = {
  id: string;
  kind: string;
  status: string;
  userId: string;
  userName: string;
  shiftId: string | null;
  current: { clockIn: string | null; clockOut: string | null; jobNumber: string | null } | null;
  proposed: { clockIn: string | null; clockOut: string | null; jobNumber: string | null; breakMinutes: number | null };
  reason: string;
  createdAt: string;
};

const STATUS: Record<Shift["status"], string> = { open: "Clocked in", closed: "Waiting for approval", approved: "Approved" };
const hrs = (value: number) => `${value.toFixed(2)} h`;
const pad = (n: number) => String(n).padStart(2, "0");

/** 1:02:03 style running timer. */
function hms(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

function timeInputValue(iso: string | null, zone: string): string {
  if (!iso) return "";
  const parts = zonedParts(new Date(iso), zone);
  return `${pad(parts.hour)}:${pad(parts.minute)}`;
}

/** "HH:MM" on a YYYY-MM-DD day in the company zone -> ISO. */
function isoFromDayTime(day: string, time: string, zone: string): string | null {
  const match = time.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return zonedTimeToUtc({ year, month, day: date, hour, minute, second: 0 }, zone).toISOString();
}

export function TimeClockScreen({ onBack, backLabel, meId }: { onBack: () => void; backLabel: string; meId: string | null }) {
  const [clock, setClock] = useState<Clock | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const [everyone, setEveryone] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [requestFor, setRequestFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [editFor, setEditFor] = useState<string | null>(null);
  const [edit, setEdit] = useState({ in: "", out: "", breakMin: "", reason: "" });
  const [requests, setRequests] = useState<EditRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const status = await api<Clock>("/time/clock");
      setClock(status);
      const params = [week ? `week=${week}` : "", status.canManage && !everyone && meId ? `userId=${meId}` : ""].filter(Boolean).join("&");
      const data = await api<Sheet>(`/time/timesheet${params ? `?${params}` : ""}`);
      setSheet(data);
      if (status.canManage) {
        const list = await api<{ requests: EditRequest[] }>("/time/requests?status=pending").catch(() => ({ requests: [] as EditRequest[] }));
        setRequests(list.requests);
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The time clock didn't load.");
    }
  }, [week, everyone, meId]);

  useEffect(() => {
    void load();
  }, [load]);
  // Live timer while clocked in.
  useEffect(() => {
    if (!clock?.current) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [clock?.current?.id]);

  async function act(path: string, body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError("");
    try {
      const next = await api<Clock>(path, { method: "POST", body: JSON.stringify(body) });
      // GPS stamp (only when the company turned it on) after the shift exists, so it lands on this shift.
      if (path === "/time/clock-in") void stampLocation("clock_in");
      if (path === "/time/clock-out") void stampLocation("clock_out");
      setClock(next);
      setNotice(done);
      setPicking(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  async function clockOut() {
    if (!(await confirmAction("Clock out?", "This ends your shift. Your manager approves the hours.", "Clock out"))) return;
    await act("/time/clock-out", {}, "Clocked out.");
  }

  async function sendRequest(shiftId: string) {
    if (!reason.trim()) return setError("Tell your manager what to change.");
    setBusy(true);
    try {
      await api("/time/requests", { method: "POST", body: JSON.stringify({ kind: "change", shiftId, reason: reason.trim() }) });
      setNotice("Sent to your manager.");
      setRequestFor(null);
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  function startEdit(entry: Shift) {
    setEditFor(entry.id);
    setEdit({ in: timeInputValue(entry.clockIn, zone), out: timeInputValue(entry.clockOut, zone), breakMin: String(entry.breakMinutes || ""), reason: "" });
  }

  async function saveEdit(entry: Shift) {
    const day = dateKeyInZone(new Date(entry.clockIn), zone);
    const clockIn = isoFromDayTime(day, edit.in, zone);
    if (!clockIn) return setError("Enter the clock-in time as HH:MM, like 08:00.");
    let clockOut: string | null = null;
    if (edit.out.trim()) {
      clockOut = isoFromDayTime(entry.clockOut ? dateKeyInZone(new Date(entry.clockOut), zone) : day, edit.out, zone);
      if (!clockOut) return setError("Enter the clock-out time as HH:MM, like 16:30.");
    }
    if (!edit.reason.trim()) return setError("Add a reason for the change.");
    setBusy(true);
    setError("");
    try {
      await api(`/time/shifts/${entry.id}`, {
        method: "PATCH",
        body: JSON.stringify({ clockIn, ...(entry.clockOut || clockOut ? { clockOut } : {}), breakMinutes: edit.breakMin.trim() ? Number(edit.breakMin) : undefined, reason: edit.reason.trim() }),
      });
      setNotice("Time entry updated.");
      setEditFor(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function review(id: string, decision: "approve" | "reject") {
    setBusy(true);
    try {
      await api(`/time/requests/${id}/review`, { method: "POST", body: JSON.stringify({ decision }) });
      setNotice(decision === "approve" ? "Change approved." : "Change rejected.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  async function approveWeek() {
    if (!sheet) return;
    if (!(await confirmAction("Approve this week?", `${sheet.totals.pending} entr${sheet.totals.pending === 1 ? "y" : "ies"} waiting for approval in ${sheet.week.label}.`, "Approve"))) return;
    setBusy(true);
    try {
      const result = await api<{ approved?: number }>("/time/approve", { method: "POST", body: JSON.stringify({ week: sheet.week.start }) });
      setNotice(`${result.approved ?? 0} approved.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  const zone = clock?.timezone ?? "America/Chicago";
  const current = clock?.current ?? null;
  const runningMs = current ? now - new Date(current.clockIn).getTime() - current.breakMinutes * 60_000 : 0;
  const today = dateKeyInZone(new Date(), zone);
  const todaysJobs = (clock?.jobs ?? []).filter((job) => job.today);
  const otherJobs = (clock?.jobs ?? []).filter((job) => !job.today).slice(0, 10);
  const showPicker = !current || picking;
  const todayEntries = (sheet?.entries ?? []).filter((entry) => entry.day === today);
  const weekEntries = (sheet?.entries ?? []).filter((entry) => entry.day !== today);

  const jobCard = (job: JobChoice | null) => {
    const on = jobId === (job?.id ?? null);
    const time = job?.scheduledStart ? `${formatTimeInZone(new Date(job.scheduledStart), zone)}${job.scheduledEnd ? ` – ${formatTimeInZone(new Date(job.scheduledEnd), zone)}` : ""}` : "";
    return (
      <Pressable
        key={job?.id ?? "none"}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        onPress={() => setJobId(job?.id ?? null)}
        testID={job ? `timeclock-job-${job.number}` : "timeclock-job-none"}
        style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 12, borderWidth: on ? 2 : 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.tint : colors.panel, marginTop: 8 }}
      >
        <Ionicons name={job ? "construct-outline" : "business-outline"} size={22} color={colors.ink} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: fonts.bold, fontSize: 15, color: colors.ink }}>{job ? job.customerName || job.label : "No job (shop / travel)"}</Text>
          <Text style={ui.hint}>{job ? [job.number, job.address, time].filter(Boolean).join(" · ") : "Shop time, driving, errands"}</Text>
        </View>
        <Ionicons name={on ? "checkmark-circle" : "ellipse-outline"} size={24} color={on ? colors.accent : colors.line} />
      </Pressable>
    );
  };

  const entryCard = (entry: Shift) => (
    <View key={entry.id} style={[ui.card, { marginTop: 8 }]} testID={`timesheet-entry-${entry.id}`}>
      <View style={ui.between}>
        <Text style={[ui.cardTitle, { flex: 1 }]} numberOfLines={1}>
          {everyone && entry.userName ? `${entry.userName} · ` : ""}
          {entry.job ? `${entry.job.number ?? ""} ${entry.job.title ?? ""}`.trim() : "No job (shop / travel)"}
        </Text>
        <Text style={ui.body}>{hrs(entry.hours)}</Text>
      </View>
      <Text style={ui.meta}>
        {entry.day ? `${formatDayKey(entry.day)} · ` : ""}
        {formatTimeInZone(new Date(entry.clockIn), zone)} – {entry.clockOut ? formatTimeInZone(new Date(entry.clockOut), zone) : "now"}
        {entry.breakMinutes ? ` · ${entry.breakMinutes} min break` : ""}
      </Text>
      <Text style={[ui.hint, { color: entry.status === "approved" ? colors.complete : colors.muted }]}>{STATUS[entry.status]}</Text>
      {editFor === entry.id ? (
        <View style={{ marginTop: 8 }} testID={`timesheet-edit-${entry.id}`}>
          <View style={[ui.row, { gap: 8 }]}>
            <View style={{ flex: 1 }}>
              <Text style={ui.hint}>Clock in (HH:MM)</Text>
              <TextInput value={edit.in} onChangeText={(value) => setEdit({ ...edit, in: value })} style={ui.input} keyboardType="numbers-and-punctuation" placeholder="08:00" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={ui.hint}>Clock out (HH:MM)</Text>
              <TextInput value={edit.out} onChangeText={(value) => setEdit({ ...edit, out: value })} style={ui.input} keyboardType="numbers-and-punctuation" placeholder="16:30" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={ui.hint}>Break (min)</Text>
              <TextInput value={edit.breakMin} onChangeText={(value) => setEdit({ ...edit, breakMin: value.replace(/\D/g, "") })} style={ui.input} keyboardType="number-pad" placeholder="0" />
            </View>
          </View>
          <TextInput value={edit.reason} onChangeText={(value) => setEdit({ ...edit, reason: value })} placeholder="Reason for the change" style={ui.input} />
          <View style={[ui.row, { gap: 8, marginTop: 6 }]}>
            <Pressable disabled={busy} onPress={() => void saveEdit(entry)} style={[ui.primary, { flex: 1 }]}><Text style={ui.primaryText}>Save</Text></Pressable>
            <Pressable onPress={() => setEditFor(null)} style={[ui.secondary, { flex: 1 }]}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </View>
        </View>
      ) : clock?.canManage ? (
        <Pressable onPress={() => startEdit(entry)} testID={`timesheet-edit-open-${entry.id}`}><Text style={[ui.link, { marginTop: 4 }]}>Edit entry</Text></Pressable>
      ) : entry.status !== "open" ? (
        requestFor === entry.id ? (
          <View style={{ marginTop: 6 }}>
            <TextInput value={reason} onChangeText={setReason} placeholder="What should change? (e.g. forgot to clock out at 4:30)" style={ui.input} testID={`timesheet-reason-${entry.id}`} />
            <View style={[ui.row, { gap: 8, marginTop: 6 }]}>
              <Pressable disabled={busy} onPress={() => void sendRequest(entry.id)} style={[ui.primary, { flex: 1 }]}><Text style={ui.primaryText}>Send</Text></Pressable>
              <Pressable onPress={() => setRequestFor(null)} style={[ui.secondary, { flex: 1 }]}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
            </View>
          </View>
        ) : (
          <Pressable onPress={() => { setRequestFor(entry.id); setReason(""); }} testID={`timesheet-request-${entry.id}`}>
            <Text style={[ui.link, { marginTop: 4 }]}>Request an edit</Text>
          </Pressable>
        )
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <KeyboardScrollView style={{ flex: 1 }} contentContainerStyle={[ui.pad, { paddingBottom: 24 }]} keyboardShouldPersistTaps="handled" testID="timeclock-screen">
        <Pressable onPress={onBack} testID="timeclock-back">
          <Text style={ui.back}>‹ {backLabel}</Text>
        </Pressable>
        <Text style={ui.title}>Time clock</Text>
        {error ? <Text style={[ui.error, { marginTop: 8 }]} testID="timeclock-error">{error}</Text> : null}
        {notice ? <Text style={[ui.notice, { marginTop: 8 }]} testID="timeclock-notice">{notice}</Text> : null}

        {clock ? (
          <View style={{ marginTop: 12, borderRadius: 16, padding: 18, backgroundColor: current ? (current.onBreak ? "#8a5a00" : colors.complete) : colors.navy }} testID="timeclock-status">
            <Text style={{ color: "rgba(255,255,255,0.85)", fontFamily: fonts.bold, fontSize: 13, letterSpacing: 1 }}>{current ? (current.onBreak ? "ON BREAK" : "CLOCKED IN") : "CLOCKED OUT"}</Text>
            <Text style={{ color: colors.white, fontFamily: fonts.display, fontSize: 52, marginTop: 2 }} testID="timeclock-running">
              {current ? hms(runningMs) : "0:00:00"}
            </Text>
            {current ? (
              <Text style={{ color: colors.white, fontFamily: fonts.semibold, marginTop: 2 }}>
                Since {formatTimeInZone(new Date(current.clockIn), zone)} · {current.job ? `${current.job.number ?? ""} ${current.job.title ?? ""}`.trim() : "No job (shop / travel)"}
                {current.breakMinutes ? ` · ${current.breakMinutes} min break` : ""}
              </Text>
            ) : (
              <Text style={{ color: "rgba(255,255,255,0.85)", fontFamily: fonts.semibold, marginTop: 2 }}>Pick a job below, then tap Clock in.</Text>
            )}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
              <View style={{ flex: 1, backgroundColor: "rgba(255,255,255,0.12)", borderRadius: 10, padding: 10 }}>
                <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 12, fontFamily: fonts.semibold }}>TODAY</Text>
                <Text style={{ color: colors.white, fontFamily: fonts.bold, fontSize: 20 }}>{hrs(clock.todayHours)}</Text>
              </View>
              <View style={{ flex: 1, backgroundColor: "rgba(255,255,255,0.12)", borderRadius: 10, padding: 10 }}>
                <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 12, fontFamily: fonts.semibold }}>THIS WEEK</Text>
                <Text style={{ color: colors.white, fontFamily: fonts.bold, fontSize: 20 }}>{hrs(clock.weekHours)}</Text>
              </View>
            </View>
          </View>
        ) : null}

        {clock && current && !picking ? (
          <View style={[ui.row, { gap: 8, marginTop: 10 }]}>
            {current.onBreak ? (
              <Pressable disabled={busy} onPress={() => void act("/time/break/end", {}, "Break over.")} style={[ui.primary, { flex: 1, marginTop: 0 }]} testID="timeclock-break-end">
                <Text style={ui.primaryText}>End break</Text>
              </Pressable>
            ) : (
              <Pressable disabled={busy} onPress={() => void act("/time/break/start", {}, "On break.")} style={[ui.secondary, { flex: 1, marginTop: 0 }]} testID="timeclock-break-start">
                <Text style={ui.secondaryText}>Start break</Text>
              </Pressable>
            )}
            <Pressable disabled={busy || current.onBreak} onPress={() => { setJobId(current.job?.id ?? null); setPicking(true); }} style={[ui.secondary, { flex: 1, marginTop: 0 }, current.onBreak && ui.disabled]} testID="timeclock-switch">
              <Text style={ui.secondaryText}>Switch job</Text>
            </Pressable>
          </View>
        ) : null}

        {clock && showPicker ? (
          <View testID="timeclock-jobs">
            <Text style={ui.section}>{current ? "Switch to" : "Clock in to"}</Text>
            {todaysJobs.length ? <Text style={[ui.hint, { marginTop: 8 }]}>Today's jobs</Text> : null}
            {todaysJobs.map((job) => jobCard(job))}
            {otherJobs.length ? <Text style={[ui.hint, { marginTop: 12 }]}>Other open jobs</Text> : null}
            {otherJobs.map((job) => jobCard(job))}
            <Text style={[ui.hint, { marginTop: 12 }]}>Not on a job</Text>
            {jobCard(null)}
            {picking ? (
              <Pressable onPress={() => setPicking(false)} testID="timeclock-pick-cancel"><Text style={[ui.link, { marginTop: 10 }]}>Cancel switch</Text></Pressable>
            ) : null}
          </View>
        ) : null}

        {clock?.canManage && clock.clockedInNow ? (
          <>
            <Text style={ui.section}>Clocked in now · {clock.clockedInNow.length}</Text>
            {clock.clockedInNow.length === 0 ? <Text style={[ui.meta, { marginTop: 6 }]}>Nobody is clocked in right now.</Text> : null}
            {clock.clockedInNow.map((person) => (
              <View key={person.shiftId} style={[ui.card, ui.between, { marginTop: 8 }]} testID={`clocked-in-${person.userId}`}>
                <View style={{ flex: 1 }}>
                  <Text style={ui.cardTitle}>{person.name}</Text>
                  <Text style={ui.hint}>Since {formatTimeInZone(new Date(person.clockIn), zone)} · {person.job ? person.job.number ?? "Job" : "No job"}{person.onBreak ? " · on break" : ""}</Text>
                </View>
                <Text style={ui.body}>{hms(now - new Date(person.clockIn).getTime())}</Text>
              </View>
            ))}
          </>
        ) : null}

        {clock?.canManage && requests.length ? (
          <>
            <Text style={ui.section}>Edit requests · {requests.length}</Text>
            {requests.map((request) => (
              <View key={request.id} style={[ui.card, { marginTop: 8 }]} testID={`time-request-${request.id}`}>
                <Text style={ui.cardTitle}>{request.userName}</Text>
                <Text style={ui.body}>{request.reason}</Text>
                {request.current?.clockIn ? (
                  <Text style={ui.hint}>Now: {formatTimeInZone(new Date(request.current.clockIn), zone)} – {request.current.clockOut ? formatTimeInZone(new Date(request.current.clockOut), zone) : "open"}</Text>
                ) : null}
                <View style={[ui.row, { gap: 8, marginTop: 6 }]}>
                  <Pressable disabled={busy} onPress={() => void review(request.id, "approve")} style={[ui.primary, { flex: 1, marginTop: 0 }]}><Text style={ui.primaryText}>Approve</Text></Pressable>
                  <Pressable disabled={busy} onPress={() => void review(request.id, "reject")} style={[ui.secondary, { flex: 1, marginTop: 0 }]}><Text style={ui.secondaryText}>Reject</Text></Pressable>
                </View>
              </View>
            ))}
          </>
        ) : null}

        {sheet ? (
          <>
            <Text style={ui.section}>Today's timesheet</Text>
            {todayEntries.length === 0 ? <Text style={[ui.meta, { marginTop: 6 }]}>No time recorded today yet.</Text> : null}
            {todayEntries.map((entry) => entryCard(entry))}

            <View style={[ui.between, { marginTop: 18 }]}>
              <Pressable onPress={() => setWeek(sheet.week.prev)} testID="timesheet-prev"><Text style={ui.link}>‹ Prev</Text></Pressable>
              <Text style={ui.section}>{sheet.week.label}</Text>
              <Pressable onPress={() => setWeek(sheet.week.next)} testID="timesheet-next"><Text style={ui.link}>Next ›</Text></Pressable>
            </View>
            {clock?.canManage ? (
              <View style={[ui.row, { gap: 6, marginTop: 6 }]}>
                <Pressable onPress={() => setEveryone(false)} style={!everyone ? ui.chipOn : ui.chip} testID="timesheet-mine"><Text style={!everyone ? ui.chipOnText : ui.chipText}>My time</Text></Pressable>
                <Pressable onPress={() => setEveryone(true)} style={everyone ? ui.chipOn : ui.chip} testID="timesheet-everyone"><Text style={everyone ? ui.chipOnText : ui.chipText}>Everyone</Text></Pressable>
              </View>
            ) : null}
            <Text style={ui.meta}>Week total {hrs(sheet.totals.hours)} · approved {hrs(sheet.totals.approvedHours)}{sheet.totals.pending ? ` · ${sheet.totals.pending} waiting` : ""}</Text>
            {everyone && sheet.canManage ? (
              <>
                {sheet.summary.map((person) => (
                  <View key={person.userId} style={[ui.card, ui.between, { marginTop: 8 }]} testID={`timesheet-person-${person.userId}`}>
                    <Text style={ui.cardTitle}>{person.name}</Text>
                    <Text style={ui.body}>{hrs(person.total)}{person.overtime ? ` (${hrs(person.overtime)} OT)` : ""}{person.pendingCount ? ` · ${person.pendingCount} waiting` : ""}</Text>
                  </View>
                ))}
                {sheet.totals.pending ? (
                  <Pressable disabled={busy} onPress={() => void approveWeek()} style={[ui.primary, { marginTop: 10 }]} testID="timesheet-approve-week">
                    <Text style={ui.primaryText}>Approve week</Text>
                  </Pressable>
                ) : null}
              </>
            ) : (
              weekEntries.map((entry) => entryCard(entry))
            )}
          </>
        ) : null}
      </KeyboardScrollView>

      {clock ? (
        <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.panel }} testID="timeclock-actions">
          {current && !picking ? (
            <Pressable disabled={busy} onPress={() => void clockOut()} style={[ui.primary, { marginTop: 0, paddingVertical: 18, backgroundColor: colors.attention }, busy && ui.disabled]} testID="timeclock-out">
              <Text style={[ui.primaryText, { color: colors.white, fontSize: 18 }]}>Clock out</Text>
            </Pressable>
          ) : (
            <Pressable disabled={busy} onPress={() => void act("/time/clock-in", { jobId }, current ? "Switched job." : "Clocked in.")} style={[ui.primary, { marginTop: 0, paddingVertical: 18 }, busy && ui.disabled]} testID="timeclock-in">
              <Text style={[ui.primaryText, { fontSize: 18 }]}>{current ? "Switch to this job" : "Clock in"}</Text>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
}
