import { addDaysKey, dateKeyInZone, DISPATCH_TIMES, formatDayKey, formatTimeInZone, visitClock, zonedTimeToUtc } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { Text } from "../i18n";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { api, companyTimeZone } from "../api";
import { colors } from "../theme";
import { ui } from "./ui";

type Person = { id: string; name: string; role: string };
type Crew = { id: string; name: string };

const DURATIONS: { label: string; hours: number }[] = [
  { label: "1 hr", hours: 1 },
  { label: "2 hrs", hours: 2 },
  { label: "4 hrs", hours: 4 },
  { label: "6 hrs", hours: 6 },
  { label: "8 hrs", hours: 8 },
];

function at(day: string, hour: number, minute: number, zone: string): Date {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return zonedTimeToUtc({ year, month, day: date, hour, minute, second: 0 }, zone);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function timeLabel(hour: number, minute: number): string {
  return `${hour % 12 || 12}:${minute ? "30" : "00"} ${hour < 12 ? "AM" : "PM"}`;
}

/**
 * HCP-style "schedule it now": pick the day, start time, how long (or an end day for multi-day jobs), the person and the crew.
 * Saves with PATCH /jobs/:id (scheduledStart, scheduledEnd, assigneeUserIds, crewId), the same endpoint Dispatch and the web job page use,
 * so the job shows on Schedule / Dispatch. Nothing is texted to the customer.
 */
export function ScheduleJobSheet({
  jobId,
  jobLabel,
  scheduledStart,
  scheduledEnd,
  assigneeUserId,
  assigneeUserIds,
  crewId,
  onClose,
  onSaved,
}: {
  jobId: string;
  jobLabel?: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  assigneeUserId?: string | null;
  /** Everyone already on the job (wins over assigneeUserId when given). */
  assigneeUserIds?: string[];
  crewId?: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [zone, setZone] = useState("America/Chicago");
  const [people, setPeople] = useState<Person[]>([]);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [ready, setReady] = useState(false);
  const today = dateKeyInZone(new Date(), zone);

  const [day, setDay] = useState("");
  const [start, setStart] = useState({ hour: 8, minute: 0 });
  const [mode, setMode] = useState<"duration" | "end">("duration");
  const [hours, setHours] = useState(4);
  const [endDayOffset, setEndDayOffset] = useState(0);
  const [end, setEnd] = useState({ hour: 12, minute: 0 });
  const [personIds, setPersonIds] = useState<string[]>(assigneeUserIds?.length ? assigneeUserIds : assigneeUserId ? [assigneeUserId] : []);
  const togglePerson = (id: string) => setPersonIds((current) => (current.includes(id) ? current.filter((other) => other !== id) : [...current, id]));
  const [crew, setCrew] = useState<string | null>(crewId ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // After saving: HCP-style "Notify customer / Don't notify".
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ body: string; to: string | null; blocked: string | null; note: string | null } | null>(null);
  const [notifyResult, setNotifyResult] = useState("");

  useEffect(() => {
    void (async () => {
      const tz = await companyTimeZone();
      setZone(tz);
      const startKey = scheduledStart ? dateKeyInZone(new Date(scheduledStart), tz) : dateKeyInZone(new Date(), tz);
      setDay(startKey);
      setStart(visitClock(scheduledStart, tz));
      if (scheduledStart && scheduledEnd) {
        const endKey = dateKeyInZone(new Date(scheduledEnd), tz);
        const offset = Math.max(0, daysBetween(startKey, endKey));
        const lengthHours = (Date.parse(scheduledEnd) - Date.parse(scheduledStart)) / 3_600_000;
        if (offset > 0) {
          setMode("end");
          setEndDayOffset(offset);
          setEnd(visitClock(scheduledEnd, tz));
        } else if (DURATIONS.some((d) => d.hours === lengthHours)) {
          setHours(lengthHours);
        } else {
          setMode("end");
          setEnd(visitClock(scheduledEnd, tz));
        }
      }
      try {
        const [cal, crewList] = await Promise.all([
          api<{ people: Person[] }>("/calendar"),
          api<{ crews: Crew[] }>("/crews").catch(() => ({ crews: [] as Crew[] })),
        ]);
        setPeople(cal.people ?? []);
        setCrews(crewList.crews);
      } catch {
        // The date and time can still be saved without the lists.
      }
      setReady(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startAt = day ? at(day, start.hour, start.minute, zone) : null;
  const endAt = !startAt
    ? null
    : mode === "duration"
      ? new Date(startAt.getTime() + hours * 3_600_000)
      : at(addDaysKey(day, endDayOffset), end.hour, end.minute, zone);
  const badRange = Boolean(startAt && endAt && endAt.getTime() <= startAt.getTime());

  async function save() {
    if (!startAt || !endAt || badRange) return;
    setBusy(true);
    setError("");
    try {
      await api(`/jobs/${jobId}`, {
        method: "PATCH",
        body: JSON.stringify({ scheduledStart: startAt.toISOString(), scheduledEnd: endAt.toISOString(), assigneeUserIds: personIds, crewId: crew }),
      });
      const sameDay = dateKeyInZone(startAt, zone) === dateKeyInZone(endAt, zone);
      const when = sameDay
        ? `${formatDayKey(dateKeyInZone(startAt, zone))}, ${formatTimeInZone(startAt, zone)} – ${formatTimeInZone(endAt, zone)}`
        : `${formatDayKey(dateKeyInZone(startAt, zone))} ${formatTimeInZone(startAt, zone)} – ${formatDayKey(dateKeyInZone(endAt, zone))} ${formatTimeInZone(endAt, zone)}`;
      setSavedMessage(`Scheduled for ${when}.`);
      try {
        setPreview(await api<{ body: string; to: string | null; blocked: string | null; note: string | null }>(`/jobs/${jobId}/scheduled-message`));
      } catch {
        setPreview(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The schedule didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const chip = (label: string, on: boolean, onPress: () => void, testID?: string) => (
    <Pressable key={testID ?? label} testID={testID} onPress={onPress} style={{ borderWidth: 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 }}>
      <Text style={on ? ui.chipOnText : ui.secondaryText}>{label}</Text>
    </Pressable>
  );
  const row = (children: React.ReactNode) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6 }} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
  const days = Array.from({ length: 21 }, (_, index) => addDaysKey(today, index));
  if (day && !days.includes(day)) days.unshift(day);

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "flex-end" }}>
        <View style={{ backgroundColor: colors.paper, borderTopLeftRadius: 18, borderTopRightRadius: 18, maxHeight: "92%", padding: 16 }} testID="schedule-sheet">
          <View style={ui.between}>
            <Text style={ui.cardTitle}>{scheduledStart ? "Reschedule job" : "Schedule job"}</Text>
            <Pressable onPress={onClose} testID="schedule-close"><Text style={ui.link}>Close</Text></Pressable>
          </View>
          {jobLabel ? <Text style={ui.meta}>{jobLabel}</Text> : null}
          {savedMessage ? (
            <View testID="schedule-notify">
              <Text style={[ui.notice, { marginTop: 8 }]}>{savedMessage}</Text>
              <Text style={ui.section}>Notify the customer?</Text>
              {preview ? (
                <View style={ui.card}>
                  <Text style={ui.hint}>{preview.to ? `Text to ${preview.to}` : "Text"}</Text>
                  <Text style={ui.body} testID="schedule-notify-preview">{preview.body}</Text>
                  {preview.note ? <Text style={ui.hint}>{preview.note}</Text> : null}
                  {preview.blocked ? <Text style={ui.error}>{preview.blocked}</Text> : null}
                </View>
              ) : null}
              {notifyResult ? <Text style={ui.notice}>{notifyResult}</Text> : null}
              <Pressable
                style={[ui.primary, (busy || Boolean(preview?.blocked) || Boolean(notifyResult)) && ui.disabled]}
                disabled={busy || Boolean(preview?.blocked) || Boolean(notifyResult)}
                testID="schedule-notify-yes"
                onPress={() => void (async () => {
                  setBusy(true);
                  try {
                    const sent = await api<{ result: { status: string; error?: string }; demo: boolean }>(`/jobs/${jobId}/scheduled-message`, { method: "POST", body: JSON.stringify({}) });
                    setNotifyResult(sent.demo ? "Logged on the demo. No text was delivered." : sent.result.status === "sent" ? "Scheduled text sent." : `Not sent: ${sent.result.error ?? sent.result.status}.`);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "The text didn't send.");
                  } finally {
                    setBusy(false);
                  }
                })()}
              >
                <Text style={ui.primaryText}>Notify customer</Text>
              </Pressable>
              <Pressable style={ui.secondary} testID="schedule-notify-no" onPress={() => onSaved(`${savedMessage} The customer wasn't texted.`)}>
                <Text style={ui.secondaryText}>{notifyResult ? "Done" : "Don't notify"}</Text>
              </Pressable>
              {error ? <Text style={ui.error}>{error}</Text> : null}
            </View>
          ) : null}
          {savedMessage ? null : !ready ? <Text style={ui.meta}>Loading…</Text> : (
            <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
              <Text style={ui.section}>Day</Text>
              {row(days.map((key) => chip(key === today ? "Today" : formatDayKey(key), day === key, () => setDay(key), `schedule-day-${key}`)))}

              <Text style={ui.section}>Start time</Text>
              {row(DISPATCH_TIMES.map((time) => chip(time.label, start.hour === time.hour && start.minute === time.minute, () => setStart({ hour: time.hour, minute: time.minute }), `schedule-start-${time.hour}-${time.minute}`)))}

              <Text style={ui.section}>How long</Text>
              <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
                {DURATIONS.map((d) => chip(d.label, mode === "duration" && hours === d.hours, () => { setMode("duration"); setHours(d.hours); }, `schedule-duration-${d.hours}`))}
                {chip("Multi-day / set end", mode === "end", () => { setMode("end"); if (endDayOffset === 0 && (end.hour < start.hour || (end.hour === start.hour && end.minute <= start.minute))) setEnd({ hour: Math.min(start.hour + 4, 18), minute: start.minute }); }, "schedule-mode-end")}
              </View>
              {mode === "end" ? (
                <>
                  <Text style={ui.section}>Ends on</Text>
                  {row([0, 1, 2, 3, 4, 5, 6].map((offset) => chip(offset === 0 ? "Same day" : offset === 1 ? "Next day" : `${offset} days later`, endDayOffset === offset, () => setEndDayOffset(offset), `schedule-endday-${offset}`)))}
                  <Text style={ui.section}>End time</Text>
                  {row(DISPATCH_TIMES.map((time) => chip(time.label, end.hour === time.hour && end.minute === time.minute, () => setEnd({ hour: time.hour, minute: time.minute }), `schedule-end-${time.hour}-${time.minute}`)))}
                </>
              ) : null}

              {people.length ? (
                <>
                  <Text style={ui.section}>Assigned to</Text>
                  <Text style={ui.hint}>Tap each person who is on this job. Tap again to remove.</Text>
                  <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
                    {chip("Unassigned", personIds.length === 0, () => setPersonIds([]), "schedule-person-none")}
                    {people.map((person) => chip(person.name, personIds.includes(person.id), () => togglePerson(person.id), `schedule-person-${person.id}`))}
                  </View>
                </>
              ) : null}
              {crews.length ? (
                <>
                  <Text style={ui.section}>Crew</Text>
                  <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
                    {chip("No crew", crew === null, () => setCrew(null), "schedule-crew-none")}
                    {crews.map((c) => chip(c.name, crew === c.id, () => setCrew(c.id), `schedule-crew-${c.id}`))}
                  </View>
                </>
              ) : null}

              <View style={[ui.card, { marginTop: 12 }]} testID="schedule-summary">
                <Text style={ui.body}>
                  {startAt && endAt && !badRange
                    ? `${formatDayKey(dateKeyInZone(startAt, zone))} ${formatTimeInZone(startAt, zone)} → ${dateKeyInZone(startAt, zone) === dateKeyInZone(endAt, zone) ? "" : `${formatDayKey(dateKeyInZone(endAt, zone))} `}${formatTimeInZone(endAt, zone)}`
                    : "Pick an end after the start."}
                </Text>
                <Text style={ui.hint}>
                  {[personIds.length ? personIds.map((id) => people.find((p) => p.id === id)?.name ?? "").filter(Boolean).join(", ") : "Unassigned", crew ? `Crew: ${crews.find((c) => c.id === crew)?.name ?? ""}` : null].filter(Boolean).join(" · ")}
                </Text>
              </View>
              {badRange ? <Text style={ui.error}>The end time is before the start time.</Text> : null}
              {error ? <Text style={ui.error}>{error}</Text> : null}
              <Pressable style={[ui.primary, (busy || badRange) && ui.disabled]} disabled={busy || badRange} onPress={() => void save()} testID="schedule-save">
                <Text style={ui.primaryText}>{busy ? "Saving…" : scheduledStart ? "Save new time" : "Schedule job"}</Text>
              </Pressable>
              <Text style={[ui.hint, { marginBottom: 20 }]}>It shows on Schedule and Dispatch. Next you'll choose whether to text the customer.</Text>
            </ScrollView>
          )}
        </View>
      </SystemSafeArea>
    </Modal>
  );
}

