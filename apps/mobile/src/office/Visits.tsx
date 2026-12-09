import { addDaysKey, dateKeyInZone, DISPATCH_TIMES, formatDateInZone, formatDayKey, formatTimeInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text } from "../i18n";
import { api, companyTimeZone } from "../api";
import { colors } from "../theme";
import { confirmAction, ui } from "./ui";

/** HCP gap 3: a job with more than one visit (prep day, coating day, return trip...). Visit 1 is the job's own time. */
type Visit = { id: string | null; calendarId: string; primary: boolean; label: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null; assigneeName: string | null; crewId: string | null; crewName: string | null; note: string | null };
type Person = { id: string; name: string; role: string };
type Crew = { id: string; name: string };

const LENGTHS = [2, 4, 6, 8];

export function VisitsCard({ jobId, onChanged }: { jobId: string; onChanged?: () => void }) {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [zone, setZone] = useState("America/Chicago");
  const [adding, setAdding] = useState(false);
  const [day, setDay] = useState("");
  const [time, setTime] = useState({ hour: 8, minute: 0 });
  const [hours, setHours] = useState(4);
  const [people, setPeople] = useState<Person[]>([]);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [assignee, setAssignee] = useState<string | null | undefined>(undefined);
  const [crew, setCrew] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    try {
      const data = await api<{ visits: Visit[]; canEdit: boolean }>(`/jobs/${jobId}/visits`);
      setVisits(data.visits);
      setCanEdit(data.canEdit);
    } catch {
      setVisits([]);
    }
  }
  useEffect(() => {
    void load();
    void companyTimeZone().then(setZone);
  }, [jobId]);

  async function openAdd() {
    setAdding(true);
    setError("");
    const last = visits[visits.length - 1];
    const lastDay = last?.scheduledStart ? dateKeyInZone(new Date(last.scheduledStart), zone) : dateKeyInZone(new Date(), zone);
    setDay(addDaysKey(lastDay, 1));
    setAssignee(undefined);
    setCrew(undefined);
    try {
      const [cal, list] = await Promise.all([api<{ people: Person[] }>("/calendar"), api<{ crews: Crew[] }>("/crews").catch(() => ({ crews: [] as Crew[] }))]);
      setPeople(cal.people);
      setCrews(list.crews);
    } catch {
      // Same person/crew as the job when the lists don't load.
    }
  }

  async function save() {
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    const start = zonedTimeToUtc({ year, month, day: date, hour: time.hour, minute: time.minute, second: 0 }, zone);
    const end = new Date(start.getTime() + hours * 3_600_000);
    setBusy(true);
    setError("");
    try {
      const body: Record<string, unknown> = { scheduledStart: start.toISOString(), scheduledEnd: end.toISOString() };
      if (assignee !== undefined) body.assigneeUserId = assignee;
      if (crew !== undefined) body.crewId = crew;
      const data = await api<{ visits: Visit[] }>(`/jobs/${jobId}/visits`, { method: "POST", body: JSON.stringify(body) });
      setVisits(data.visits);
      setAdding(false);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The visit didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(visit: Visit) {
    if (!visit.id) return;
    if (!(await confirmAction("Remove this visit?", `${visit.label}${visit.scheduledStart ? `, ${formatDateInZone(new Date(visit.scheduledStart), zone)}` : ""}. Nothing is sent to the customer.`, "Remove"))) return;
    try {
      const data = await api<{ visits: Visit[] }>(`/jobs/${jobId}/visits/${visit.id}`, { method: "DELETE" });
      setVisits(data.visits);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    }
  }

  if (!visits.length) return null;
  const multi = visits.length > 1;
  const days = Array.from({ length: 21 }, (_, index) => addDaysKey(dateKeyInZone(new Date(), zone), index));
  if (!multi && !canEdit) return null;

  return (
    <View style={[ui.card, { marginTop: 10 }]} testID="visits-card">
      <Text style={ui.cardTitle}>Visits{multi ? ` (${visits.length})` : ""}</Text>
      {multi
        ? visits.map((visit) => (
            <View key={visit.calendarId} style={[ui.between, { marginTop: 8 }]} testID={`visit-${visit.id ?? "primary"}`}>
              <View style={{ flex: 1 }}>
                <Text style={ui.body}>{visit.label}</Text>
                <Text style={ui.meta}>
                  {visit.scheduledStart ? `${formatDateInZone(new Date(visit.scheduledStart), zone)} ${formatTimeInZone(new Date(visit.scheduledStart), zone)}${visit.scheduledEnd ? `–${formatTimeInZone(new Date(visit.scheduledEnd), zone)}` : ""}` : "Not scheduled"}
                  {visit.assigneeName ? ` · ${visit.assigneeName}` : ""}
                  {visit.crewName ? ` · ${visit.crewName}` : ""}
                </Text>
              </View>
              {canEdit && !visit.primary ? (
                <Pressable onPress={() => void remove(visit)} testID={`visit-remove-${visit.id}`}><Text style={[ui.link, { color: colors.attention }]}>Remove</Text></Pressable>
              ) : null}
            </View>
          ))
        : <Text style={ui.hint}>One visit. Add another for a second day or a return trip.</Text>}
      {canEdit && !adding ? (
        <Pressable onPress={() => void openAdd()} style={[ui.secondary, { marginTop: 10 }]} disabled={!visits[0]?.scheduledStart} testID="visit-add">
          <Text style={ui.secondaryText}>{visits[0]?.scheduledStart ? "Add a visit" : "Schedule the job first to add visits"}</Text>
        </Pressable>
      ) : null}
      {adding ? (
        <View style={{ marginTop: 10 }} testID="visit-form">
          <Text style={ui.label}>Day</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
            {days.map((key) => (
              <Pressable key={key} onPress={() => setDay(key)} style={[day === key ? ui.chipOn : ui.chip, { marginRight: 6 }]} testID={`visit-day-${key}`}>
                <Text style={day === key ? ui.chipOnText : ui.chipText}>{formatDayKey(key)}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <Text style={[ui.label, { marginTop: 8 }]}>Start</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
            {DISPATCH_TIMES.map((slot) => {
              const on = slot.hour === time.hour && slot.minute === time.minute;
              return (
                <Pressable key={slot.label} onPress={() => setTime({ hour: slot.hour, minute: slot.minute })} style={[on ? ui.chipOn : ui.chip, { marginRight: 6 }]}>
                  <Text style={on ? ui.chipOnText : ui.chipText}>{slot.label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <Text style={[ui.label, { marginTop: 8 }]}>Length</Text>
          <View style={[ui.row, { gap: 6, marginTop: 6, flexWrap: "wrap" }]}>
            {LENGTHS.map((value) => (
              <Pressable key={value} onPress={() => setHours(value)} style={hours === value ? ui.chipOn : ui.chip}>
                <Text style={hours === value ? ui.chipOnText : ui.chipText}>{value} hrs</Text>
              </Pressable>
            ))}
          </View>
          {people.length ? (
            <>
              <Text style={[ui.label, { marginTop: 8 }]}>Who</Text>
              <View style={[ui.row, { gap: 6, marginTop: 6, flexWrap: "wrap" }]}>
                <Pressable onPress={() => setAssignee(undefined)} style={assignee === undefined ? ui.chipOn : ui.chip}><Text style={assignee === undefined ? ui.chipOnText : ui.chipText}>Same as job</Text></Pressable>
                {people.map((person) => (
                  <Pressable key={person.id} onPress={() => setAssignee(person.id)} style={assignee === person.id ? ui.chipOn : ui.chip}>
                    <Text style={assignee === person.id ? ui.chipOnText : ui.chipText}>{person.name}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
          {crews.length ? (
            <>
              <Text style={[ui.label, { marginTop: 8 }]}>Crew</Text>
              <View style={[ui.row, { gap: 6, marginTop: 6, flexWrap: "wrap" }]}>
                <Pressable onPress={() => setCrew(undefined)} style={crew === undefined ? ui.chipOn : ui.chip}><Text style={crew === undefined ? ui.chipOnText : ui.chipText}>Same as job</Text></Pressable>
                {crews.map((item) => (
                  <Pressable key={item.id} onPress={() => setCrew(item.id)} style={crew === item.id ? ui.chipOn : ui.chip}>
                    <Text style={crew === item.id ? ui.chipOnText : ui.chipText}>{item.name}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
          <View style={[ui.row, { gap: 8, marginTop: 10 }]}>
            <Pressable disabled={busy || !day} onPress={() => void save()} style={[ui.primary, { flex: 1 }, busy ? ui.disabled : null]} testID="visit-save">
              <Text style={ui.primaryText}>{busy ? "Saving…" : "Save visit"}</Text>
            </Pressable>
            <Pressable onPress={() => setAdding(false)} style={[ui.secondary, { flex: 1 }]} testID="visit-cancel">
              <Text style={ui.secondaryText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
