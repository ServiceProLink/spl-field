import { addDaysKey, dateKeyInZone, formatDayKey, zonedTimeToUtc } from "@serviceprolink/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { api, companyTimeZone } from "../api";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { colors, fonts } from "../theme";
import { KeyboardScrollView } from "./KeyboardScroll";
import { prefillTimeLabel, type SlotPrefill } from "./QuickAdd";
import { ui } from "./ui";

/** Event types shown as chips. The name box below them takes anything else. */
export const EVENT_TYPES = ["Time off", "Meeting", "Supply run"];
/** 6:00 AM to 8:00 PM in 30-minute steps (the schedule board's hours). */
const TIMES = Array.from({ length: 29 }, (_, index) => {
  const hour = 6 + Math.floor(index / 2);
  const minute = index % 2 ? 30 : 0;
  return { hour, minute, label: prefillTimeLabel(hour, minute) };
});

type Person = { id: string; name: string };

/** One selectable pill: dark label on white, white-on-orange when picked. */
function Chip({ label, on, onPress, testID, onSelectedLayout }: { label: string; on: boolean; onPress: () => void; testID?: string; onSelectedLayout?: (x: number) => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      testID={testID}
      onPress={onPress}
      onLayout={on && onSelectedLayout ? (event) => onSelectedLayout(event.nativeEvent.layout.x) : undefined}
      style={[ui.chip, on && ui.chipOn]}
    >
      <Text style={on ? ui.chipOnText : ui.chipText}>{label}</Text>
    </Pressable>
  );
}

/** A sideways row of chips that scrolls the picked one into view when it first shows. */
function ChipRow({ children }: { children: (reveal: (x: number) => void) => ReactNode }) {
  const ref = useRef<{ scrollTo: (options: { x: number; animated?: boolean }) => void } | null>(null);
  const reveal = (x: number) => ref.current?.scrollTo({ x: Math.max(0, x - 40), animated: false });
  return (
    <ScrollView ref={ref as never} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ marginTop: 6 }} contentContainerStyle={{ gap: 6, paddingRight: 16 }}>
      {children(reveal)}
    </ScrollView>
  );
}

/**
 * Block time (time off, meeting, supply run) like the web's New event. Nothing is sent to customers.
 *
 * Full-screen sheet (Dec 9, 2026). It used to be a card inserted above the schedule, outside any scroll view, so on a phone
 * the bottom of the form (From, How long, the buttons) ran under the tab bar and could not be reached. Now the fields scroll
 * inside the sheet and the Add / Cancel buttons stay pinned at the bottom, clear of the system navigation bar.
 */
export function EventSheet({ visible, people: given, prefill, onDone, onClose }: { visible: boolean; people?: Person[]; prefill?: SlotPrefill | null; onDone: (message: string, day: string) => void; onClose: () => void }) {
  const [zone, setZone] = useState("America/Chicago");
  const [people, setPeople] = useState<Person[]>(given ?? []);
  const [name, setName] = useState("Time off");
  const [person, setPerson] = useState<string | null>(prefill?.personId ?? null);
  const [day, setDay] = useState(prefill?.day ?? "");
  const [from, setFrom] = useState({ hour: prefill?.hour ?? 8, minute: prefill?.minute ?? 0 });
  const [hours, setHours] = useState(prefill?.hour !== undefined ? 1 : 8);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pickedWho = useRef(Boolean(prefill?.personId));

  useEffect(() => {
    void companyTimeZone().then((tz) => {
      setZone(tz);
      setDay((current) => current || dateKeyInZone(new Date(), tz));
    });
    if (!given) {
      api<{ people: Person[] }>("/calendar").then((data) => setPeople(data.people ?? [])).catch(() => setPeople([]));
    }
  }, []);
  useEffect(() => {
    if (given) setPeople(given);
  }, [given]);
  // Until someone is picked, start on the first person (the owner), like before; a slot in a person's lane starts on that person.
  useEffect(() => {
    if (!pickedWho.current && people[0]) setPerson(people[0].id);
  }, [people]);

  const today = dateKeyInZone(new Date(), zone);
  const days = Array.from({ length: 30 }, (_, index) => addDaysKey(today, index));
  if (day && !days.includes(day)) days.unshift(day);
  const times = TIMES.some((slot) => slot.hour === from.hour && slot.minute === from.minute) ? TIMES : [...TIMES, { ...from, label: prefillTimeLabel(from.hour, from.minute) }].sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
  const label = name.trim() || "Event";

  async function save() {
    if (!day) return;
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    const start = zonedTimeToUtc({ year, month, day: date, hour: from.hour, minute: from.minute, second: 0 }, zone);
    const end = new Date(start.getTime() + hours * 3_600_000);
    setBusy(true);
    setError("");
    try {
      await api("/events", { method: "POST", body: JSON.stringify({ name: label, assigneeUserId: person, startsAt: start.toISOString(), endsAt: end.toISOString(), note: note.trim() || null }) });
      onDone(`${label} added for ${formatDayKey(day)} at ${prefillTimeLabel(from.hour, from.minute)}.`, day);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The event didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1, backgroundColor: colors.paper }}>
        <View testID="event-sheet" style={{ flex: 1 }}>
          <View style={[ui.between, { paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colors.navy }]}>
            <Pressable onPress={onClose} hitSlop={10} testID="event-close"><Text style={[ui.back, { marginBottom: 0, color: colors.accent }]}>‹ Back</Text></Pressable>
            <Text style={{ color: colors.white, fontSize: 18, fontFamily: fonts.bold }}>New event</Text>
            <View style={{ width: 52 }} />
          </View>
          <KeyboardScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
            <Text style={ui.label}>Event</Text>
            <TextInput style={ui.input} value={name} onChangeText={setName} placeholder="Time off, meeting, supply run" placeholderTextColor={colors.muted} maxLength={120} testID="event-name" />
            <View style={[ui.row, { gap: 6, flexWrap: "wrap", marginTop: 8 }]}>
              {EVENT_TYPES.map((preset) => (
                <Chip key={preset} label={preset} on={name === preset} onPress={() => setName(preset)} testID={`event-type-${preset}`} />
              ))}
            </View>
            <Text style={[ui.label, { marginTop: 16 }]}>Who</Text>
            <View style={[ui.row, { gap: 6, flexWrap: "wrap", marginTop: 8 }]}>
              <Chip label="Everyone" on={person === null} onPress={() => { pickedWho.current = true; setPerson(null); }} testID="event-person-everyone" />
              {people.map((item) => (
                <Chip key={item.id} label={item.name || "Team member"} on={person === item.id} onPress={() => { pickedWho.current = true; setPerson(item.id); }} testID={`event-person-${item.id}`} />
              ))}
            </View>
            <Text style={[ui.label, { marginTop: 16 }]}>Day</Text>
            <ChipRow>
              {(reveal) => days.map((key) => <Chip key={key} label={key === today ? "Today" : formatDayKey(key)} on={day === key} onPress={() => setDay(key)} onSelectedLayout={reveal} testID={`event-day-${key}`} />)}
            </ChipRow>
            <Text style={[ui.label, { marginTop: 16 }]}>From</Text>
            <ChipRow>
              {(reveal) => times.map((slot) => <Chip key={slot.label} label={slot.label} on={slot.hour === from.hour && slot.minute === from.minute} onPress={() => setFrom({ hour: slot.hour, minute: slot.minute })} onSelectedLayout={reveal} testID={`event-from-${slot.hour}-${slot.minute}`} />)}
            </ChipRow>
            <Text style={[ui.label, { marginTop: 16 }]}>How long</Text>
            <View style={[ui.row, { gap: 6, flexWrap: "wrap", marginTop: 8 }]}>
              {[1, 2, 4, 8, 10].map((value) => (
                <Chip key={value} label={value === 8 ? "All day (8 hrs)" : `${value} hr${value > 1 ? "s" : ""}`} on={hours === value} onPress={() => setHours(value)} testID={`event-hours-${value}`} />
              ))}
            </View>
            <Text style={[ui.label, { marginTop: 16 }]}>Note</Text>
            <TextInput style={ui.input} value={note} onChangeText={setNote} placeholder="Optional" placeholderTextColor={colors.muted} maxLength={500} testID="event-note" />
            {error ? <Text style={ui.error}>{error}</Text> : null}
          </KeyboardScrollView>
          <View style={{ flexDirection: "row", gap: 8, padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.panel }}>
            <Pressable style={[ui.primary, { flex: 1, marginTop: 0 }, busy || !day ? ui.disabled : null]} disabled={busy || !day} onPress={() => void save()} testID="event-save"><Text style={ui.primaryText}>{busy ? "Saving…" : "Add event"}</Text></Pressable>
            <Pressable style={[ui.secondary, { flex: 1, marginTop: 0 }]} onPress={onClose} testID="event-cancel"><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </View>
        </View>
      </SystemSafeArea>
    </Modal>
  );
}
