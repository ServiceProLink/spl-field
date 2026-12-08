import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { formatDayKey, formatTimeInZone } from "@serviceprolink/shared";
import { api } from "../api";
import { confirmAction, ui } from "../office/ui";
import { colors } from "../theme";

/**
 * HCP gap 8: clock in/out, breaks and "my timesheet" on the phone, on the same /time endpoints the web uses.
 * Office managers also see everyone's week and can approve it.
 */
type Shift = {
  id: string;
  userId: string;
  userName: string | null;
  job: { id: string; number: string | null; title: string | null } | null;
  clockIn: string;
  clockOut: string | null;
  status: "open" | "closed" | "approved";
  hours: number;
  breakMinutes: number;
  onBreak: boolean;
  day?: string;
};
type Clock = {
  timezone: string;
  current: Shift | null;
  todayHours: number;
  weekHours: number;
  week: { start: string; label: string };
  jobs: { id: string; number: string; label: string; today: boolean; status: string }[];
  canManage: boolean;
};
type Sheet = {
  week: { start: string; label: string; prev: string; next: string; timezone: string; days: { key: string }[] };
  canManage: boolean;
  summary: { userId: string; name: string; total: number; approvedHours: number; pendingCount: number; overtime: number }[];
  entries: Shift[];
  totals: { hours: number; approvedHours: number; pending: number };
  pendingRequests: number;
};

const STATUS: Record<Shift["status"], string> = { open: "Clocked in", closed: "Waiting for approval", approved: "Approved" };
const hrs = (value: number) => `${value.toFixed(2)} h`;

export function TimeClockScreen({ onBack, backLabel, meId }: { onBack: () => void; backLabel: string; meId: string | null }) {
  const [clock, setClock] = useState<Clock | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const [everyone, setEveryone] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [requestFor, setRequestFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const status = await api<Clock>("/time/clock");
      setClock(status);
      const params = [week ? `week=${week}` : "", status.canManage && !everyone && meId ? `userId=${meId}` : ""].filter(Boolean).join("&");
      const data = await api<Sheet>(`/time/timesheet${params ? `?${params}` : ""}`);
      setSheet(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The time clock didn't load.");
    }
  }, [week, everyone, meId]);

  useEffect(() => {
    void load();
  }, [load]);
  // Running total while clocked in.
  useEffect(() => {
    if (!clock?.current) return;
    const timer = setInterval(() => setTick((value) => value + 1), 30_000);
    return () => clearInterval(timer);
  }, [clock?.current?.id]);

  async function act(path: string, body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError("");
    try {
      const next = await api<Clock>(path, { method: "POST", body: JSON.stringify(body) });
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
  void tick;
  const runningHours = current ? Math.max(0, (Date.now() - new Date(current.clockIn).getTime()) / 3_600_000 - current.breakMinutes / 60) : 0;
  const todaysJobs = (clock?.jobs ?? []).filter((job) => job.today);
  const otherJobs = (clock?.jobs ?? []).filter((job) => !job.today);

  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="timeclock-screen">
      <Pressable onPress={onBack} testID="timeclock-back">
        <Text style={ui.back}>‹ {backLabel}</Text>
      </Pressable>
      <Text style={ui.title}>Time clock</Text>
      {error ? <Text style={[ui.error, { marginTop: 8 }]} testID="timeclock-error">{error}</Text> : null}
      {notice ? <Text style={[ui.notice, { marginTop: 8 }]} testID="timeclock-notice">{notice}</Text> : null}

      {clock ? (
        <View style={[ui.card, { marginTop: 12, borderColor: current ? colors.complete : colors.line }]} testID="timeclock-status">
          <Text style={[ui.hint, { color: current ? colors.complete : colors.muted }]}>{current ? (current.onBreak ? "ON BREAK" : "CLOCKED IN") : "CLOCKED OUT"}</Text>
          {current ? (
            <>
              <Text style={ui.cardTitle}>Since {formatTimeInZone(new Date(current.clockIn), zone)}{current.job ? ` · ${current.job.number ?? ""} ${current.job.title ?? ""}` : " · No job"}</Text>
              <Text style={ui.money} testID="timeclock-running">{hrs(runningHours)}</Text>
              {current.breakMinutes ? <Text style={ui.hint}>Breaks: {current.breakMinutes} min (unpaid)</Text> : null}
            </>
          ) : null}
          <View style={[ui.between, { marginTop: 8 }]}>
            <Text style={ui.meta}>Today {hrs(clock.todayHours)}</Text>
            <Text style={ui.meta}>This week {hrs(clock.weekHours)}</Text>
          </View>

          {!current || picking ? (
            <View style={{ marginTop: 10 }} testID="timeclock-jobs">
              <Text style={ui.label}>{current ? "Switch to" : "Clock in to"}</Text>
              <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
                {[...todaysJobs, ...otherJobs.slice(0, 8)].map((job) => (
                  <Pressable key={job.id} onPress={() => setJobId(job.id)} style={jobId === job.id ? ui.chipOn : ui.chip} testID={`timeclock-job-${job.number}`}>
                    <Text style={jobId === job.id ? ui.chipOnText : ui.chipText}>{job.today ? "Today · " : ""}{job.label}</Text>
                  </Pressable>
                ))}
                <Pressable onPress={() => setJobId(null)} style={jobId === null ? ui.chipOn : ui.chip} testID="timeclock-job-none">
                  <Text style={jobId === null ? ui.chipOnText : ui.chipText}>No job (shop, travel)</Text>
                </Pressable>
              </View>
              <Pressable disabled={busy} onPress={() => void act("/time/clock-in", { jobId }, current ? "Switched job." : "Clocked in.")} style={[ui.primary, { marginTop: 10 }, busy ? ui.disabled : null]} testID="timeclock-in">
                <Text style={ui.primaryText}>{current ? "Switch job" : "Clock in"}</Text>
              </Pressable>
              {picking ? (
                <Pressable onPress={() => setPicking(false)} testID="timeclock-pick-cancel"><Text style={[ui.link, { marginTop: 8 }]}>Cancel</Text></Pressable>
              ) : null}
            </View>
          ) : (
            <View style={[ui.row, { gap: 8, marginTop: 10, flexWrap: "wrap" }]}>
              {current.onBreak ? (
                <Pressable disabled={busy} onPress={() => void act("/time/break/end", {}, "Break over.")} style={[ui.primary, { flex: 1 }]} testID="timeclock-break-end">
                  <Text style={ui.primaryText}>End break</Text>
                </Pressable>
              ) : (
                <Pressable disabled={busy} onPress={() => void act("/time/break/start", {}, "On break.")} style={[ui.secondary, { flex: 1 }]} testID="timeclock-break-start">
                  <Text style={ui.secondaryText}>Start break</Text>
                </Pressable>
              )}
              <Pressable disabled={busy || current.onBreak} onPress={() => { setJobId(current.job?.id ?? null); setPicking(true); }} style={[ui.secondary, { flex: 1 }]} testID="timeclock-switch">
                <Text style={ui.secondaryText}>Switch job</Text>
              </Pressable>
              <Pressable disabled={busy} onPress={() => void clockOut()} style={[ui.primary, { flex: 1, backgroundColor: colors.attention }]} testID="timeclock-out">
                <Text style={[ui.primaryText, { color: colors.white }]}>Clock out</Text>
              </Pressable>
            </View>
          )}
        </View>
      ) : null}

      {sheet ? (
        <>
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
          <Text style={ui.meta}>Total {hrs(sheet.totals.hours)} · approved {hrs(sheet.totals.approvedHours)}{sheet.totals.pending ? ` · ${sheet.totals.pending} waiting` : ""}</Text>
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
          ) : null}
          {!sheet.entries.length ? <Text style={ui.empty}>No time this week.</Text> : null}
          {(everyone ? [] : sheet.entries).map((entry) => (
            <View key={entry.id} style={[ui.card, { marginTop: 8 }]} testID={`timesheet-entry-${entry.id}`}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{entry.day ? formatDayKey(entry.day) : ""}</Text>
                <Text style={ui.body}>{hrs(entry.hours)}</Text>
              </View>
              <Text style={ui.meta}>
                {formatTimeInZone(new Date(entry.clockIn), zone)} – {entry.clockOut ? formatTimeInZone(new Date(entry.clockOut), zone) : "now"}
                {entry.breakMinutes ? ` · ${entry.breakMinutes} min break` : ""}
                {entry.job ? ` · ${entry.job.number ?? ""}` : ""}
              </Text>
              <Text style={[ui.hint, { color: entry.status === "approved" ? colors.complete : colors.muted }]}>{STATUS[entry.status]}</Text>
              {entry.status !== "open" ? (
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
                    <Text style={[ui.link, { marginTop: 4 }]}>Ask for a change</Text>
                  </Pressable>
                )
              ) : null}
            </View>
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}
