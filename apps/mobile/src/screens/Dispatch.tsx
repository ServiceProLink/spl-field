import AsyncStorage from "@react-native-async-storage/async-storage";
import { addDaysKey, dateKeyInZone, DISPATCH_TIMES, DISPATCH_VIEWS, dispatchDay, formatDayKey, formatTimeInZone, isDispatchView, isTimelineColorBy, monthGrid, monthLabel, movedTimes, routeUrl, shiftMonth, stopAddress, timelineDateKeys, visitClock, visitCounts, weekKeys, type DispatchItem, type DispatchView, type TimelineBlock, type TimelineColorBy, type TimelineHours, displayPhone } from "@serviceprolink/shared";
import { useEffect, useMemo, useState } from "react";
import { Linking, Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError, companyTimeZone } from "../api";
import { DispatchTimeline } from "../office/DispatchTimeline";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import type { SlotPrefill } from "../office/QuickAdd";
import { NotifyCustomerPrompt } from "../office/NotifyCustomerPrompt";
import { colors, listLayout } from "../theme";
import { LightningBadge } from "../components/LightningBadge";
import { statusForJob, useLightningBoard } from "../lightning";

/**
 * Dispatch (owner / office staff): hourly timeline (one row per person, drag to move or reassign),
 * plus week and month boards. Same endpoints as the web: GET /calendar, POST /calendar/move,
 * PATCH /jobs/:id { crewId }, and the On my way preview + confirm for estimate visits.
 */
type Calendar = {
  people: { id: string; name: string; role: string; color?: string | null }[];
  jobs: (Omit<DispatchItem, "kind"> & { title?: string; visitLabel?: string | null })[];
  estimates: Omit<DispatchItem, "kind">[];
  events?: { id: string; name: string; assigneeUserId: string | null; startsAt: string; endsAt: string }[];
  businessHours?: TimelineHours;
  settings?: { colorBy?: string };
};
type Crew = { id: string; name: string };
const VIEW_KEY = "spl.dispatch.view";
type OnMyWay = { to: string | null; customerName: string; body: string; draft?: string; footer?: string; maxLength?: number; blocked: string | null };

export function DispatchScreen({ onOpenJob, onOpenEstimate, onAdd, focusDay = null, flash = "", canText = true, canEditJobs = true }: { onOpenJob: (id: string) => void; onOpenEstimate: (id: string) => void; /** Opens the Job / Estimate / Event chooser, prefilled with whatever was tapped. */ onAdd: (prefill: SlotPrefill) => void; /** Day to open on (after adding something on it). */ focusDay?: string | null; flash?: string; canText?: boolean; /** "Add and edit jobs" switch (Dec 10 2026): off hides Reassign / move and timeline drag. */ canEditJobs?: boolean }) {
  const [zone, setZone] = useState("America/Chicago");
  const [dateKey, setDateKey] = useState<string | null>(focusDay);
  const [data, setData] = useState<Calendar | null>(null);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const lightning = useLightningBoard();
  const [notice, setNotice] = useState(flash);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ personIds: string[]; crewId: string | null; day: string; hour: number; minute: number } | null>(null);
  const [omw, setOmw] = useState<{ key: string; preview: OnMyWay } | null>(null);
  const [notifyJob, setNotifyJob] = useState<{ id: string; label: string } | null>(null);
  const [omwText, setOmwText] = useState("");
  const [busy, setBusy] = useState(false);
  const [colorBy, setColorBy] = useState<TimelineColorBy>("employee");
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
      if (isTimelineColorBy(cal.settings?.colorBy)) setColorBy(cal.settings.colorBy);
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

  const items: DispatchItem[] = useMemo(() => (data ? [...data.jobs.map((job) => ({ ...job, number: job.visitLabel ? `${job.number} · ${job.visitLabel}` : job.number, kind: "job" as const })), ...data.estimates.map((estimate) => ({ ...estimate, kind: "estimate" as const }))] : []), [data]);
  const day = useMemo(() => (data && dateKey ? dispatchDay(items, data.people, dateKey, zone) : { groups: [], unscheduled: [] }), [items, data, dateKey, zone]);
  const today = dateKeyInZone(new Date(), zone);
  // Day / Week / Month; the last choice is remembered on this phone.
  const [view, setView] = useState<DispatchView>("day");
  useEffect(() => {
    void AsyncStorage.getItem(VIEW_KEY).then((saved) => {
      if (isDispatchView(saved)) setView(saved);
    });
  }, []);
  function chooseView(next: DispatchView) {
    setView(next);
    setEditing(null);
    setOmw(null);
    void AsyncStorage.setItem(VIEW_KEY, next);
  }
  const keyOf = (item: DispatchItem) => `${item.kind}:${item.id}`;
  const personName = (id: string | null) => data?.people.find((person) => person.id === id)?.name ?? "Unassigned";

  function startEdit(item: DispatchItem) {
    const clock = visitClock(item.scheduledStart, zone);
    setEditing(keyOf(item));
    setOmw(null);
    setNotice("");
    setDraft({ personIds: item.assigneeUserIds?.length ? item.assigneeUserIds : item.assigneeUserId ? [item.assigneeUserId] : [], crewId: item.crewId ?? null, day: item.scheduledStart ? dateKeyInZone(new Date(item.scheduledStart), zone) : dateKey ?? today, ...clock });
  }

  async function saveEdit(item: DispatchItem) {
    if (!draft) return;
    const times = movedTimes(item, draft.day, draft.hour, draft.minute, zone);
    const when = `${formatDayKey(draft.day)} at ${formatTimeInZone(new Date(times.startsAt), zone)}`;
    if (!(await confirmAction("Save the change?", `${item.customerName} (${item.number}): ${draft.personIds.length ? draft.personIds.map(personName).join(", ") : "Unassigned"}, ${when}.`, "Save"))) return;
    setBusy(true);
    setError("");
    try {
      // A whole job can have several people; visits and estimates keep one.
      const wholeJob = item.kind === "job" && !item.id.includes("~");
      const moved = await api<{ conflicts?: { name: string }[] }>("/calendar/move", { method: "POST", body: JSON.stringify({ kind: item.kind, id: item.id, ...(wholeJob ? {} : { assigneeUserId: draft.personIds[0] ?? null }), ...times }) });
      if (wholeJob) await api(`/jobs/${item.id}`, { method: "PATCH", body: JSON.stringify({ assigneeUserIds: draft.personIds }) });
      if (item.kind === "job" && draft.crewId !== (item.crewId ?? null)) await api(item.id.includes("~") ? `/jobs/${item.id.split("~")[0]}/visits/${item.id.split("~")[1]}` : `/jobs/${item.id}`, { method: "PATCH", body: JSON.stringify({ crewId: draft.crewId }) });
      const clash = moved.conflicts?.length ? ` Heads up: ${draft.personIds.map(personName).join(", ") || "They"} also has ${moved.conflicts.map((c) => c.name).join(", ")} then.` : "";
      setNotice(`Moved ${item.customerName} to ${when}.${clash}`);
      if (item.kind === "job") setNotifyJob({ id: item.id, label: `${item.customerName} (${item.number})` });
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

  async function moveFromTimeline(block: TimelineBlock, personId: string | null, startsAt: string, endsAt: string, fromPersonId?: string | null) {
    setBusy(true);
    setError("");
    try {
      const moved = await api<{ conflicts?: { name: string }[] }>("/calendar/move", { method: "POST", body: JSON.stringify({ kind: block.kind, id: block.id, assigneeUserId: personId, ...(fromPersonId ? { fromAssigneeUserId: fromPersonId } : {}), startsAt, endsAt }) });
      const when = formatTimeInZone(new Date(startsAt), zone);
      const clash = moved.conflicts?.length ? ` Heads up: ${personName(personId)} also has ${moved.conflicts.map((c) => c.name).join(", ")} then.` : "";
      setNotice(`Moved ${block.name} to ${personName(personId)}, ${when}.${clash}`);
      if (block.kind === "job") setNotifyJob({ id: block.id, label: block.name });
      setDateKey(dateKeyInZone(new Date(startsAt), zone));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That change didn't save.");
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function saveColorBy(value: TimelineColorBy) {
    setColorBy(value);
    try {
      await api("/calendar/settings", { method: "PATCH", body: JSON.stringify({ colorBy: value }) });
    } catch {
      // Keep the local choice even if the save didn't go through.
    }
  }

  function openTimelineBlock(block: TimelineBlock) {
    if (block.kind === "job") onOpenJob(block.id.split("~")[0]);
    else if (block.kind === "estimate") onOpenEstimate(block.id);
    else setNotice(`${block.name} is a calendar event.`);
  }

  async function openOmw(item: DispatchItem) {
    setEditing(null);
    try {
      const path = item.kind === "job" ? `/jobs/${item.id.split("~")[0]}/on-my-way` : `/estimates/${item.id}/on-my-way`;
      const result = await api<{ onMyWay: OnMyWay }>(path);
      setOmw({ key: keyOf(item), preview: result.onMyWay });
      setOmwText(result.onMyWay.draft ?? result.onMyWay.body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the On my way text.");
    }
  }

  async function sendOmw(item: DispatchItem) {
    if (!omw) return;
    const p = omw.preview;
    const text = omwText.trim();
    if (!text) {
      setError("Write the On my way text before sending.");
      return;
    }
    const outgoing = p.footer ? `${text}\n\n${p.footer}` : text;
    if (!(await confirmAction("Text the customer?", `To ${p.customerName}${p.to ? ` (${displayPhone(p.to)})` : ""}:\n\n${outgoing}`, "Send text"))) return;
    setBusy(true);
    try {
      await api(item.kind === "job" ? `/jobs/${item.id.split("~")[0]}/on-my-way` : `/estimates/${item.id}/on-my-way`, { method: "POST", body: JSON.stringify({ confirm: true, body: text }) });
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
        <Pressable onPress={() => (item.kind === "job" ? onOpenJob(item.id.split("~")[0]) : onOpenEstimate(item.id))}>
          <View style={ui.between}>
            <Text style={{ color: colors.accentText, fontWeight: "700" }}>{item.scheduledStart ? formatTimeInZone(new Date(item.scheduledStart), zone) : "Unscheduled"}</Text>
            <View style={[ui.pill, { marginTop: 0 }]}><Text style={ui.pillText}>{item.kind === "job" ? "Job" : "Estimate"}</Text></View>
          </View>
          <Text style={[ui.cardTitle, { marginTop: 4 }]}>{item.customerName}</Text>
          <Text style={ui.meta}>{[item.number, address || null].filter(Boolean).join(" · ")}</Text>
          {item.kind === "job" ? <LightningBadge status={statusForJob(lightning, item.id)} /> : null}
          {item.kind === "job" && item.crewId ? <Text style={ui.hint}>Crew: {crews.find((crew) => crew.id === item.crewId)?.name ?? "—"}</Text> : null}
        </Pressable>
        <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]}>
          {canEditJobs ? <Pressable onPress={() => (open ? (setEditing(null), setDraft(null)) : startEdit(item))} testID={`change-${item.id}`}><Text style={ui.link}>{open ? "Close" : "Reassign / move"}</Text></Pressable> : null}
          {item.scheduledStart && item.status !== "complete" && item.status !== "in_progress" ? (
            <Pressable onPress={() => (showOmw ? setOmw(null) : void openOmw(item))} testID={`omw-${item.id}`}><Text style={[ui.link, { marginLeft: 16 }]}>{showOmw ? "Close" : "On my way"}</Text></Pressable>
          ) : null}
        </View>
        {open && draft ? (
          <View style={{ marginTop: 8 }}>
            <Text style={ui.section}>Person</Text>
            <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
              {chip("Unassigned", draft.personIds.length === 0, () => setDraft({ ...draft, personIds: [] }), "person-none")}
              {(data?.people ?? []).map((person) => chip(person.name, draft.personIds.includes(person.id), () => setDraft({ ...draft, personIds: draft.personIds.includes(person.id) ? draft.personIds.filter((id) => id !== person.id) : [...draft.personIds, person.id] }), `person-${person.id}`))}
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
            {canText ? (
              <>
                <TextInput testID={`omw-text-${item.id}`} style={[ui.input, { minHeight: 110, textAlignVertical: "top" }]} multiline value={omwText} maxLength={omw.preview.maxLength ?? 480} onChangeText={setOmwText} />
                <Text style={ui.hint}>{omw.preview.footer ? `"${omw.preview.footer}" is added at the end. ` : ""}{omwText.trim().length}/{omw.preview.maxLength ?? 480}</Text>
              </>
            ) : (
              <Text style={[ui.body, { marginTop: 6 }]}>{omw.preview.body}</Text>
            )}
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

  const nav = view === "day"
    ? { prev: () => dateKey && setDateKey(addDaysKey(dateKey, -1)), next: () => dateKey && setDateKey(addDaysKey(dateKey, 1)), current: today, currentLabel: "Today", isCurrent: dateKey === today }
    : view === "threeday"
      ? { prev: () => dateKey && setDateKey(addDaysKey(dateKey, -3)), next: () => dateKey && setDateKey(addDaysKey(dateKey, 3)), current: today, currentLabel: "These 3 days", isCurrent: Boolean(dateKey && timelineDateKeys("threeday", dateKey).includes(today)) }
      : view === "week"
        ? { prev: () => dateKey && setDateKey(addDaysKey(dateKey, -7)), next: () => dateKey && setDateKey(addDaysKey(dateKey, 7)), current: today, currentLabel: "This week", isCurrent: Boolean(dateKey && weekKeys(dateKey).includes(today)) }
        : { prev: () => dateKey && setDateKey(shiftMonth(dateKey, -1)), next: () => dateKey && setDateKey(shiftMonth(dateKey, 1)), current: today, currentLabel: "This month", isCurrent: Boolean(dateKey && dateKey.slice(0, 7) === today.slice(0, 7)) };
  const week = dateKey ? weekKeys(dateKey) : [];
  const grid = dateKey ? monthGrid(dateKey) : [];
  const counts = useMemo(() => visitCounts(items, view === "month" ? grid.map((cell) => cell.key) : week, zone), [items, view, dateKey, zone]);
  const title = !dateKey
    ? "Schedule"
    : view === "day"
      ? dateKey === today ? "Today" : formatDayKey(dateKey)
      : view === "threeday"
        ? `${formatDayKey(dateKey)} – ${formatDayKey(addDaysKey(dateKey, 2))}`
        : view === "week"
          ? `${formatDayKey(week[0]!)} – ${formatDayKey(week[6]!)}`
          : monthLabel(dateKey);
  const openDay = (key: string) => {
    setDateKey(key);
    chooseView("day");
  };
  const needsScheduling = day.unscheduled.length ? (
    <Pressable style={[ui.card, { marginTop: 18 }]} onPress={() => openDay(today)} testID="needs-scheduling-link">
      <Text style={ui.cardTitle}>Needs scheduling · {day.unscheduled.length}</Text>
      <Text style={ui.meta}>Open today's board to schedule them</Text>
    </Pressable>
  ) : null;

  // Gap 14: every stop on the shown day, in start order, as one Google Maps route (same link the web route planner uses).
  const dayStops = data && dateKey
    ? [...data.jobs.map((item) => ({ ...item, kind: "job" as const })), ...data.estimates.map((item) => ({ ...item, kind: "estimate" as const }))]
        .filter((item) => item.scheduledStart && dateKeyInZone(new Date(item.scheduledStart), zone) === dateKey)
        .sort((a, b) => String(a.scheduledStart).localeCompare(String(b.scheduledStart)))
    : [];
  const dayRoute = view === "day" && dayStops.length ? routeUrl(dayStops) : null;

  const hero = (
      <View style={ui.hero}>
        <View style={{ width: "100%", maxWidth, alignSelf: "center" }}>
          <Text style={ui.brand}>SPL Field · Dispatch</Text>
          <Text style={ui.heroTitle} numberOfLines={1}>{title}</Text>
          <View style={[ui.row, { marginTop: 10, backgroundColor: colors.navySoft, borderRadius: 999, padding: 3, alignSelf: "flex-start", flexWrap: "wrap" }]} accessibilityRole="tablist">
            {DISPATCH_VIEWS.map((option) => (
              <Pressable key={option.key} testID={`view-${option.key}`} accessibilityRole="tab" accessibilityState={{ selected: view === option.key }} onPress={() => chooseView(option.key)} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: view === option.key ? colors.accent : "transparent" }}>
                <Text style={view === option.key ? ui.chipOnText : ui.chipDarkText}>{option.label}</Text>
              </Pressable>
            ))}
          </View>
          <View style={[ui.row, { marginTop: 10 }]}>
            <Pressable testID={`${view}-prev`} style={ui.chipDark} onPress={nav.prev}><Text style={ui.chipDarkText}>‹ Prev</Text></Pressable>
            <Pressable testID={`${view}-today`} style={[ui.chipDark, nav.isCurrent && ui.chipOn]} onPress={() => setDateKey(nav.current)}><Text style={nav.isCurrent ? ui.chipOnText : ui.chipDarkText}>{nav.currentLabel}</Text></Pressable>
            <Pressable testID={`${view}-next`} style={ui.chipDark} onPress={nav.next}><Text style={ui.chipDarkText}>Next ›</Text></Pressable>
          </View>
          <View style={[ui.row, { marginTop: 8, gap: 6, flexWrap: "wrap" }]}>
            <Pressable testID="dispatch-add" style={ui.chipDark} onPress={() => onAdd({ day: dateKey ?? today })}><Text style={ui.chipDarkText}>+ Add</Text></Pressable>
            {dayRoute ? (
              <Pressable testID="dispatch-day-route" style={ui.chipDark} onPress={() => void Linking.openURL(dayRoute)}><Text style={ui.chipDarkText}>Day route in Maps</Text></Pressable>
            ) : null}
          </View>
        </View>
      </View>
  );

  return (
    <View style={{ flex: 1 }}>
      {view === "day" || view === "threeday" ? (
        <View style={{ flex: 1 }}>
          {hero}
          {error || notice || notifyJob ? (
            // Capped and scrollable so a long message or the notify preview never pushes the board off the screen.
            <ScrollView style={{ maxHeight: 260, flexGrow: 0 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              <View style={{ width: "100%", maxWidth, alignSelf: "center", paddingHorizontal: 16 }}>
                {error ? <Text style={ui.error}>{error}</Text> : null}
                {notice ? <Text style={ui.notice}>{notice}</Text> : null}
                {notifyJob ? <NotifyCustomerPrompt jobId={notifyJob.id.split("~")[0]} label={notifyJob.label} onClose={() => setNotifyJob(null)} /> : null}
              </View>
            </ScrollView>
          ) : null}
          {data && dateKey ? (
            <DispatchTimeline
              people={data.people.map((person) => ({ id: person.id, name: person.name, color: person.color ?? null }))}
              jobs={data.jobs}
              estimates={data.estimates}
              events={data.events}
              days={timelineDateKeys(view, dateKey)}
              zone={zone}
              hours={data.businessHours ?? null}
              colorBy={colorBy}
              busy={busy}
              onColorBy={(value) => void saveColorBy(value)}
              onOpen={openTimelineBlock}
              onMove={moveFromTimeline}
              canEdit={canEditJobs}
              onSlot={canEditJobs ? (slot) => onAdd(slot) : undefined}
            />
          ) : null}
        </View>
      ) : (
      // Week and month: the header scrolls away with the list, so the whole screen height is for the days.
      <KeyboardScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 110 }} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />} testID="dispatch-scroll">
        {hero}
        <View style={[ui.pad, { width: "100%", maxWidth, alignSelf: "center", paddingBottom: 0 }]}>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        {notice ? <Text style={ui.notice}>{notice}</Text> : null}
        {view === "week" && data ? (
          <>
            {week.map((key) => {
              const groups = dispatchDay(items, data.people, key, zone).groups;
              const count = counts[key] ?? { total: 0, jobs: 0, estimates: 0 };
              return (
                <View key={key} style={[ui.card, key === today && { borderColor: colors.accent, borderWidth: 2 }]} testID={`week-day-${key}`}>
                  <View style={ui.between}>
                    <Pressable onPress={() => openDay(key)} style={[ui.between, { flex: 1 }]} testID={`open-day-${key}`}>
                      <Text style={ui.cardTitle}>{key === today ? "Today · " : ""}{formatDayKey(key)}</Text>
                      <Text style={ui.link}>{count.total ? `${count.total} visit${count.total === 1 ? "" : "s"} ›` : "Open ›"}</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={`Add to ${formatDayKey(key)}`} onPress={() => onAdd({ day: key })} testID={`week-add-${key}`} hitSlop={6} style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: colors.tint, alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ color: colors.accentText, fontSize: 22, lineHeight: 26, fontWeight: "700" }}>+</Text>
                    </Pressable>
                  </View>
                  {count.total === 0 ? <Pressable onPress={() => onAdd({ day: key })} testID={`week-empty-${key}`}><Text style={ui.hint}>Nothing scheduled. Tap to add something.</Text></Pressable> : null}
                  {groups.map((group) => (
                    <View key={group.personId ?? "none"} style={{ marginTop: 6 }}>
                      <Text style={[ui.hint, { fontWeight: "700", color: colors.ink }]}>{group.name} · {group.items.length}</Text>
                      {group.items.map((visit) => (
                        <Pressable key={`${visit.kind}:${visit.id}`} onPress={() => (visit.kind === "job" ? onOpenJob(visit.id.split("~")[0]) : onOpenEstimate(visit.id))} style={{ flexDirection: "row", gap: 8, paddingVertical: 3 }}>
                          <Text style={[ui.hint, { marginTop: 0, width: 64, color: colors.accentText }]}>{visit.scheduledStart ? formatTimeInZone(new Date(visit.scheduledStart), zone) : ""}</Text>
                          <Text style={[ui.hint, { marginTop: 0, flex: 1, color: colors.ink }]} numberOfLines={1}>{visit.customerName}</Text>
                          <Text style={[ui.hint, { marginTop: 0 }]}>{visit.kind === "job" ? "Job" : "Est."}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ))}
                </View>
              );
            })}
            {needsScheduling}
          </>
        ) : null}
        {view === "month" && dateKey ? (
          <>
            <View style={{ flexDirection: "row", marginTop: 4 }}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((name) => (
                <Text key={name} style={[ui.hint, { flex: 1, textAlign: "center" }]}>{name}</Text>
              ))}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", marginTop: 4 }}>
              {grid.map((cell) => {
                const count = counts[cell.key] ?? { total: 0, jobs: 0, estimates: 0 };
                const isToday = cell.key === today;
                return (
                  <Pressable key={cell.key} testID={`month-day-${cell.key}`} onPress={() => openDay(cell.key)} style={{ width: `${100 / 7}%`, aspectRatio: 0.8, padding: 2 }}>
                    <View style={{ flex: 1, borderRadius: 8, borderWidth: isToday ? 2 : 1, borderColor: isToday ? colors.accent : colors.line, backgroundColor: cell.inMonth ? colors.panel : colors.paper, alignItems: "center", paddingTop: 4 }}>
                      <Text style={[ui.body, { fontSize: 14, color: cell.inMonth ? colors.ink : colors.muted, fontWeight: isToday ? "700" : "400" }]}>{Number(cell.key.slice(8))}</Text>
                      {count.total ? (
                        <View style={{ marginTop: 4, backgroundColor: colors.accent, borderRadius: 999, minWidth: 22, paddingHorizontal: 5, paddingVertical: 1, alignItems: "center" }}>
                          <Text style={{ color: colors.onAccent, fontWeight: "700", fontSize: 12 }}>{count.total}</Text>
                        </View>
                      ) : null}
                      {count.total ? (
                        <View style={{ flexDirection: "row", gap: 3, marginTop: 3 }}>
                          {count.jobs ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.ink }} /> : null}
                          {count.estimates ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.complete }} /> : null}
                        </View>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
            <View style={[ui.row, { marginTop: 8 }]}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.ink }} /><Text style={[ui.hint, { marginTop: 0 }]}>Jobs</Text>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.complete, marginLeft: 10 }} /><Text style={[ui.hint, { marginTop: 0 }]}>Estimates</Text>
              <Text style={[ui.hint, { marginTop: 0, marginLeft: 10 }]}>Tap a day to open it</Text>
            </View>
            {needsScheduling}
          </>
        ) : null}
        </View>
      </KeyboardScrollView>
      )}
    </View>
  );
}
