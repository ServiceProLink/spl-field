import { addDaysKey, dateKeyInZone, DISPATCH_TIMES, formatDayKey, zonedTimeToUtc } from "@serviceprolink/shared";
import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { api } from "../api";
import { ui } from "./ui";

/** Gap 15: block time (time off, meeting, supply run) from the phone, like the web's New event. Nothing is sent to customers. */
export function EventSheet({ people, zone, startDay, onDone, onCancel }: { people: { id: string; name: string }[]; zone: string; startDay: string; onDone: (message: string) => void; onCancel: () => void }) {
  const [name, setName] = useState("Time off");
  const [person, setPerson] = useState<string | null>(people[0]?.id ?? null);
  const [day, setDay] = useState(startDay);
  const [from, setFrom] = useState({ hour: 8, minute: 0 });
  const [hours, setHours] = useState(8);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const days = Array.from({ length: 30 }, (_, index) => addDaysKey(dateKeyInZone(new Date(), zone), index));

  async function save() {
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    const start = zonedTimeToUtc({ year, month, day: date, hour: from.hour, minute: from.minute, second: 0 }, zone);
    const end = new Date(start.getTime() + hours * 3_600_000);
    setBusy(true);
    setError("");
    try {
      await api("/events", { method: "POST", body: JSON.stringify({ name: name.trim() || "Event", assigneeUserId: person, startsAt: start.toISOString(), endsAt: end.toISOString(), note: note.trim() || null }) });
      onDone(`${name.trim() || "Event"} added for ${formatDayKey(day)}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The event didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[ui.card, { marginTop: 10 }]} testID="event-sheet">
      <Text style={ui.cardTitle}>New event</Text>
      <TextInput style={ui.input} value={name} onChangeText={setName} placeholder="Time off, meeting, supply run" maxLength={120} testID="event-name" />
      <View style={[ui.row, { gap: 6, flexWrap: "wrap", marginTop: 6 }]}>
        {["Time off", "Meeting", "Supply run"].map((preset) => (
          <Pressable key={preset} style={name === preset ? ui.chipOn : ui.chip} onPress={() => setName(preset)}><Text style={name === preset ? ui.chipOnText : ui.chipText}>{preset}</Text></Pressable>
        ))}
      </View>
      <Text style={[ui.label, { marginTop: 8 }]}>Who</Text>
      <View style={[ui.row, { gap: 6, flexWrap: "wrap", marginTop: 6 }]}>
        <Pressable style={person === null ? ui.chipOn : ui.chip} onPress={() => setPerson(null)}><Text style={person === null ? ui.chipOnText : ui.chipText}>Everyone</Text></Pressable>
        {people.map((item) => (
          <Pressable key={item.id} style={person === item.id ? ui.chipOn : ui.chip} onPress={() => setPerson(item.id)} testID={`event-person-${item.id}`}><Text style={person === item.id ? ui.chipOnText : ui.chipText}>{item.name}</Text></Pressable>
        ))}
      </View>
      <Text style={[ui.label, { marginTop: 8 }]}>Day</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
        {days.map((key) => (
          <Pressable key={key} onPress={() => setDay(key)} style={[day === key ? ui.chipOn : ui.chip, { marginRight: 6 }]}><Text style={day === key ? ui.chipOnText : ui.chipText}>{formatDayKey(key)}</Text></Pressable>
        ))}
      </ScrollView>
      <Text style={[ui.label, { marginTop: 8 }]}>From</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
        {DISPATCH_TIMES.map((slot) => {
          const on = slot.hour === from.hour && slot.minute === from.minute;
          return <Pressable key={slot.label} onPress={() => setFrom({ hour: slot.hour, minute: slot.minute })} style={[on ? ui.chipOn : ui.chip, { marginRight: 6 }]}><Text style={on ? ui.chipOnText : ui.chipText}>{slot.label}</Text></Pressable>;
        })}
      </ScrollView>
      <Text style={[ui.label, { marginTop: 8 }]}>How long</Text>
      <View style={[ui.row, { gap: 6, flexWrap: "wrap", marginTop: 6 }]}>
        {[1, 2, 4, 8, 10].map((value) => (
          <Pressable key={value} onPress={() => setHours(value)} style={hours === value ? ui.chipOn : ui.chip}><Text style={hours === value ? ui.chipOnText : ui.chipText}>{value === 8 ? "All day (8 hrs)" : `${value} hr${value > 1 ? "s" : ""}`}</Text></Pressable>
        ))}
      </View>
      <TextInput style={[ui.input, { marginTop: 8 }]} value={note} onChangeText={setNote} placeholder="Note (optional)" maxLength={500} />
      <View style={[ui.row, { gap: 8, marginTop: 10 }]}>
        <Pressable style={[ui.primary, { flex: 1 }, busy ? ui.disabled : null]} disabled={busy} onPress={() => void save()} testID="event-save"><Text style={ui.primaryText}>{busy ? "Saving…" : "Add event"}</Text></Pressable>
        <Pressable style={[ui.secondary, { flex: 1 }]} onPress={onCancel}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
