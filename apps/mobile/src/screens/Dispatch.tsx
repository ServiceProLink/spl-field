import { addDaysKey, dateKeyInZone, DISPATCH_TIMES, dispatchDay, formatDayKey, formatTimeInZone, movedTimes, routeUrl, stopAddress, visitClock, type DispatchItem } from "@serviceprolink/shared";
import { useEffect, useMemo, useState } from "react";
import { Linking, Pressable, RefreshControl, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { api, ApiError, companyTimeZone } from "../api";
import { confirmAction, ui } from "../office/ui";
import { colors, listLayout } from "../theme";

/**
 * Dispatch (owner / office staff): the day by person, a route per person, and reassign / reschedule.
 * Same endpoints as the web: GET /calendar, POST /calendar/move (person + time, like the web schedule drag),
 * PATCH /jobs/:id { crewId } (like the web board), and the On my way preview + confirm for estimate visits.
 */
type Calendar = {
  people: { id: string; name: string; role: string }[];
  jobs: (Omit<DispatchItem, "kind"> & { title?: string })[];
  estimates: Omit<DispatchItem, "kind">[];
};
type Crew = { id: string; name: string };
type OnMyWay = { to: string | null; customerName: string; body: string; blocked: string | null };

export function DispatchScreen({ onOpenJob, onOpenEstimate, canText = true }: { onOpenJob: (id: string) => void; onOpenEstimate: (id: string) => void; canText?: boolean }) {
  const [zone, setZone] = useState("America/Chicago");
  const [dateKey, setDateKey] = useState<string | null>(null);
  const [data, setData] = useState<Calendar | null>(null);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ personId: string | null; crewId: string | null; day: string; hour: number; minute: number } | null>(null);
  const [omw, setOmw] = useState<{ key: string; preview: OnMyWay } | null>(null);
  const [busy, setBusy] = useState(false);
  const { width } = useWindowDimensions();
  const { maxWidth } = listLayout(width);

  async function load() {
    setLoading(true);
    const tz = await companyTimeZone();
    setZone(tz);
    setDateKey((current) => current ?? dateKeyInZone(new Date(), tz));
    try {
      const [cal, crewList] = await Promise.all([api<Calendar>("/calendar"), api<{ crews: Crew[] }>("/crews").catch(() => ({ crews: [] as Crew[] }))]);
      setData(cal);
      setCrews(crewList.crews);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Dispatch needs a connection." : err instanceof Error ? err.message : "The schedule didn't load.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  const items: DispatchItem[] = useMemo(() => (data ? [...data.jobs.map((job) => ({ ...job, kind: "job" as const })), ...data.estimates.map((estimate) => ({ ...estimate, kind: "estimate" as const }))] : []), [data]);
  const day = useMemo(() => (data && dateKey ? dispatchDay(items, data.people, dateKey, zone) : { groups: [], unscheduled: [] }), [items, data, dateKey, zone]);
  const today = dateKeyInZone(new Date(), zone);
  const keyOf = (item: DispatchItem) => `${item.kind}:${item.id}`;
  const personName = (id: string | null) => data?.people.find((person) => person.id === id)?.name ?? "Unassigned";

  function startEdit(item: DispatchItem) {
    const clock = visitClock(item.scheduledStart, zone);
    setEditing(keyOf(item));
    setOmw(null);
    setNotice("");
    setDraft({ personId: item.assigneeUserId, crewId: item.crewId ?? null, day: item.scheduledStart ? dateKeyInZone(new Date(item.scheduledStart), zone) : dateKey ?? today, ...clock });
  }

  async function saveEdit(item: DispatchItem) {
    if (!draft) return;
    const times = movedTimes(item, draft.day, draft.hour, draft.minute, zone);
    const when = `${formatDayKey(draft.day)} at ${formatTimeInZone(new Date(times.startsAt), zone)}`;
    if (!(await confirmAction("Save the change?", `${item.customerName} (${item.number}): ${personName(draft.personId)}, ${when}.`, "Save"))) return;
    setBusy(true);
    setError("");
    try {
      const moved = await api<{ conflicts?: { name: string }[] }>("/calendar/move", { method: "POST", body: JSON.stringify({ kind: item.kind, id: item.id, assigneeUserId: draft.personId, ...times }) });
      if (item.kind === "job" && draft.crewId !== (item.crewId ?? null)) await api(`/jobs/${item.id}`, { method: "PATCH", body: JSON.stringify({ crewId: draft.crewId }) });
      const clash = moved.conflicts?.length ? ` Heads up: ${personName(draft.personId)} also has ${moved.conflicts.map((c) => c.name).join(", ")} then.` : "";
      setNotice(`Moved ${item.customerName} to ${when}.${clash}`);
      setEditing(null);
      setDraft(null);
      setDateKey(draft.day);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That change didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function openOmw(item: DispatchItem) {
    setEditing(null);
    try {
      const path = item.kind === "job" ? `/jobs/${item.id}/on-my-way` : `/estimates/${item.id}/on-my-way`;
      const result = await api<{ onMyWay: OnMyWay }>(path);
      setOmw({ key: keyOf(item), preview: result.onMyWay });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the On my way text.");
    }
  }

  async function sendOmw(item: DispatchItem) {
    if (!omw) return;
    const p = omw.preview;
    if (!(await confirmAction("Text the customer?", `To ${p.customerName}${p.to ? ` (${p.to})` : ""}:\n\n${p.body}`, "Send text"))) return;
    setBusy(true);
    try {
      await api(item.kind === "job" ? `/jobs/${item.id}/on-my-way` : `/estimates/${item.id}/on-my-way`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      setNotice(`On my way sent to ${p.customerName}.`);
      setOmw(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The text didn't go out.");
    } finally {
      setBusy(false);
    }
  }

  function chip(label: string, on: boolean, onPress: () => void, testID?: string) {
    return (
      <Pressable key={testID ?? label} testID={testID} onPress={onPress} style={{ borderWidth: 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 }}>
        <Text style={on ? ui.chipOnText : ui.secondaryText}>{label}</Text>
      </Pressable>
    );
  }

  function card(item: DispatchItem) {
    const key = keyOf(item);
    const open = editing === key && draft;
    const showOmw = omw?.key === key;
    const address = stopAddress(item);
    return (
      <View key={key} style={ui.card} testID={`visit-${item.id}`}>
        <Pressable onPress={() => (item.kind === "job" ? onOpenJob(item.id) : onOpenEstimate(item.id))}>
          <View style={ui.between}>
            <Text style={{ color: colors.accentText, fontWeight: "700" }}>{item.scheduledStart ? formatTimeInZone(new Date(item.scheduledStart), zone) : "Unscheduled"}</Text>
            <View style={[ui.pill, { marginTop: 0 }]}><Text style={ui.pillText}>{item.kind === "job" ? "Job" : "Estimate"}</Text></View>
          </View>
          <Text style={[ui.cardTitle, { marginTop: 4 }]}>{item.customerName}</Text>
          <Text style={ui.meta}>{[item.number, address || null].filter(Boolean).join(" · ")}</Text>
          {item.kind === "job" && item.crewId ? <Text style={ui.hint}>Crew: {crews.find((crew) => crew.id === item.crewId)?.name ?? "—"}</Text> : null}
        </Pressable>
        <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]}>
          <Pressable onPress={() => (open ? (setEditing(null), setDraft(null)) : startEdit(item))} testID={`change-${item.id}`}><Text style={ui.link}>{open ? "Close" : "Reassign / move"}</Text></Pressable>
          {item.scheduledStart && item.status !== "complete" && item.status !== "in_progress" ? (
            <Pressable onPress={() => (showOmw ? setOmw(null) : void openOmw(item))} testID={`omw-${item.id}`}><Text style={[ui.link, { marginLeft: 16 }]}>{showOmw ? "Close" : "On my way"}</Text></Pressable>
          ) : null}
        </View>
        {open && draft ? (
          <View style={{ marginTop: 8 }}>
            <Text style={ui.section}>Person</Text>
            <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
              {chip("Unassigned", draft.personId === null, () => setDraft({ ...draft, personId: null }), "person-none")}
              {(data?.people ?? []).map((person) => chip(person.name, draft.personId === person.id, () => setDraft({ ...draft, personId: person.id }), `person-${person.id}`))}
            </View>
            {item.kind === "job" && crews.length ? (
              <>
                <Text style={ui.section}>Crew</Text>
                <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
                  {chip("No crew", draft.crewId === null, () => setDraft({ ...draft, crewId: null }), "crew-none")}
                  {crews.map((crew) => chip(crew.name, draft.crewId === crew.id, () => setDraft({ ...draft, crewId: crew.id }), `crew-${crew.id}`))}
                </View>
              </>
            ) : null}
            <Text style={ui.section}>Day</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6 }}>
              {Array.from({ length: 14 }, (_, index) => addDaysKey(today, index - 1)).map((key) => chip(key === today ? "Today" : formatDayKey(key), draft.day === key, () => setDraft({ ...draft, day: key }), `day-${key}`))}
            </ScrollView>
            <Text style={ui.section}>Start time</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6 }}>
              {DISPATCH_TIMES.map((time) => chip(time.label, draft.hour === time.hour && draft.minute === time.minute, () => setDraft({ ...draft, hour: time.hour, minute: time.minute }), `time-${time.hour}-${time.minute}`))}
            </ScrollView>
            <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void saveEdit(item)} testID={`save-${item.id}`}>
              <Text style={ui.primaryText}>{busy ? "Saving…" : "Save change"}</Text>
            </Pressable>
            <Text style={ui.hint}>Visit length stays the same. The customer isn't texted about the change.</Text>
          </View>
        ) : null}
        {showOmw && omw ? (
          <View style={{ marginTop: 8 }} testID={`omw-preview-${item.id}`}>
            <Text style={ui.section}>On my way text</Text>
            <Text style={[ui.body, { marginTop: 6 }]}>{omw.preview.body}</Text>
            <Text style={ui.hint}>{omw.preview.to ? `To ${omw.preview.customerName} · ${omw.preview.to}` : `To ${omw.preview.customerName}`}</Text>
            {omw.preview.blocked ? <Text style={ui.error}>{omw.preview.blocked}</Text> : null}
            {canText && !omw.preview.blocked ? (
              <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void sendOmw(item)} testID={`omw-send-${item.id}`}>
                <Text style={ui.primaryText}>Send text</Text>
              </Pressable>
            ) : null}
            {!canText ? <Text style={ui.hint}>Texting customers is turned off for your account.</Text> : null}
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={ui.hero}>
        <View style={{ width: "100%", maxWidth, alignSelf: "center" }}>
          <Text style={ui.brand}>SPL Field · Dispatch</Text>
          <Text style={ui.heroTitle}>{dateKey ? (dateKey === today ? "Today" : formatDayKey(dateKey)) : "Schedule"}</Text>
          <View style={[ui.row, { marginTop: 10 }]}>
            <Pressable testID="day-prev" style={ui.chip} onPress={() => dateKey && setDateKey(addDaysKey(dateKey, -1))}><Text style={ui.chipText}>‹ Prev</Text></Pressable>
            <Pressable testID="day-today" style={[ui.chip, dateKey === today && ui.chipOn]} onPress={() => setDateKey(today)}><Text style={dateKey === today ? ui.chipOnText : ui.chipText}>Today</Text></Pressable>
            <Pressable testID="day-next" style={ui.chip} onPress={() => dateKey && setDateKey(addDaysKey(dateKey, 1))}><Text style={ui.chipText}>Next ›</Text></Pressable>
          </View>
        </View>
      </View>
      <ScrollView contentContainerStyle={[ui.pad, { width: "100%", maxWidth, alignSelf: "center" }]} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        {notice ? <Text style={ui.notice}>{notice}</Text> : null}
        {!loading && day.groups.length === 0 ? <Text style={ui.empty}>Nothing scheduled this day.</Text> : null}
        {day.groups.map((group) => {
          const url = routeUrl(group.items);
          return (
            <View key={group.personId ?? "none"} style={{ marginTop: 14 }} testID={`group-${group.personId ?? "none"}`}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{group.name} · {group.items.length}</Text>
                {url && group.personId ? (
                  <Pressable onPress={() => void Linking.openURL(url)} testID={`route-${group.personId}`}><Text style={ui.link}>Route ({group.items.length} stop{group.items.length === 1 ? "" : "s"})</Text></Pressable>
                ) : null}
              </View>
              {group.items.map(card)}
            </View>
          );
        })}
        {dateKey === today && day.unscheduled.length ? (
          <View style={{ marginTop: 18 }}>
            <Text style={ui.cardTitle}>Needs scheduling · {day.unscheduled.length}</Text>
            {day.unscheduled.slice(0, 20).map(card)}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
