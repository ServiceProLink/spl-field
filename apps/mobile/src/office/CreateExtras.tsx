import { addDaysKey, dateKeyInZone, DISPATCH_TIMES, formatDayKey, formatMoney, formatTimeInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, companyTimeZone } from "../api";
import { colors } from "../theme";
import type { PriceItem } from "./types";
import { ui } from "./ui";
import { OptionPicker } from "./OptionPicker";
import { TeamPicker } from "./TeamPicker";

export type DraftLine = { itemId: string | null; name: string; kind: string; unit: string | null; description: string | null; qty: number; unitPrice: number };
export type CreateExtrasValue = {
  schedule: boolean;
  day: string;
  hour: number;
  minute: number;
  /** Visit length in hours for a one-day visit; ignored when days > 1. */
  hours: number;
  /** How many days the job runs (1 = same day). */
  days: number;
  endHour: number;
  assigneeUserId: string | null;
  /** Jobs: everyone assigned (assigneeUserId stays the first one for older callers). */
  assigneeUserIds?: string[];
  crewId: string | null;
  lines: DraftLine[];
};

export function emptyExtras(): CreateExtrasValue {
  return { schedule: false, day: "", hour: 8, minute: 0, hours: 4, days: 1, endHour: 17, assigneeUserId: null, assigneeUserIds: [], crewId: null, lines: [] };
}

function at(day: string, hour: number, minute: number, zone: string): Date {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return zonedTimeToUtc({ year, month, day: date, hour, minute, second: 0 }, zone);
}

/** Start/end in UTC for the picked schedule, or null when "Schedule now" is off. */
export function extrasTimes(value: CreateExtrasValue, zone: string): { scheduledStart: string; scheduledEnd: string } | null {
  if (!value.schedule || !value.day) return null;
  const start = at(value.day, value.hour, value.minute, zone);
  const end = value.days > 1 ? at(addDaysKey(value.day, value.days - 1), value.endHour, 0, zone) : new Date(start.getTime() + value.hours * 3_600_000);
  return { scheduledStart: start.toISOString(), scheduledEnd: end.toISOString() };
}

export function linesPayload(lines: DraftLine[]) {
  return lines.map((line) => ({ itemId: line.itemId, name: line.name, kind: line.kind, unit: line.unit, description: line.description, qty: Number(line.qty) || 0, unitPrice: Number(line.unitPrice) || 0 }));
}

/** Starting values when a create form is opened from an empty schedule slot (or the Schedule "+ Add"): scheduled, that day, time and person. */
export function prefillExtras(kind: "job" | "estimate" | "lead", prefill?: { day?: string; hour?: number; minute?: number; personId?: string | null } | null): CreateExtrasValue {
  if (!prefill?.day || kind === "lead") return emptyExtras();
  const people = prefill.personId ? [prefill.personId] : [];
  return { ...emptyExtras(), schedule: true, day: prefill.day, hour: prefill.hour ?? 8, minute: prefill.minute ?? 0, hours: kind === "estimate" ? 1 : 4, assigneeUserId: people[0] ?? null, assigneeUserIds: people };
}

const HOURS = [1, 2, 4, 6, 8];

/**
 * HCP-style extras on the phone's create forms: schedule it now (day, start, length or number of days),
 * who's on it (person and, for jobs, crew) and line items from the price book. All optional.
 */
export function CreateExtras({ kind, value, onChange, testID = "create-extras" }: { kind: "job" | "estimate"; value: CreateExtrasValue; onChange: (next: CreateExtrasValue) => void; testID?: string }) {
  const [zone, setZone] = useState("America/Chicago");
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [crews, setCrews] = useState<{ id: string; name: string }[]>([]);
  const [book, setBook] = useState<PriceItem[] | null>(null);
  const [q, setQ] = useState("");
  const [picker, setPicker] = useState(false);

  useEffect(() => {
    void companyTimeZone().then((tz) => {
      setZone(tz);
      if (!value.day) onChange({ ...value, day: dateKeyInZone(new Date(), tz) });
    });
    api<{ people: { id: string; name: string }[] }>("/calendar").then((data) => setPeople(data.people ?? [])).catch(() => setPeople([]));
    if (kind === "job") api<{ crews: { id: string; name: string }[] }>("/crews").then((data) => setCrews(data.crews ?? [])).catch(() => setCrews([]));
    // Prices follow "Take payments and see prices"; without it the price book 403s and line items are added later.
    api<{ services: PriceItem[]; materials: PriceItem[] }>("/price-book").then((data) => setBook([...data.services, ...data.materials])).catch(() => setBook(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (patch: Partial<CreateExtrasValue>) => onChange({ ...value, ...patch });
  const picked = value.assigneeUserIds?.length ? value.assigneeUserIds : value.assigneeUserId ? [value.assigneeUserId] : [];
  const today = dateKeyInZone(new Date(), zone);
  const days = Array.from({ length: 21 }, (_, index) => addDaysKey(today, index));
  if (value.day && !days.includes(value.day)) days.unshift(value.day);
  const chip = (label: string, on: boolean, onPress: () => void, id: string) => (
    <Pressable key={id} testID={id} onPress={onPress} style={{ borderWidth: 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 }}>
      <Text style={on ? ui.chipOnText : ui.secondaryText}>{label}</Text>
    </Pressable>
  );
  const row = (children: React.ReactNode) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
  );
  const times = extrasTimes(value, zone);
  const total = value.lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitPrice) || 0), 0);
  const matches = (book ?? []).filter((item) => !q.trim() || item.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 25);
  const updateLine = (index: number, patch: Partial<DraftLine>) => set({ lines: value.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) });

  return (
    <View testID={testID}>
      <Text style={ui.section}>Schedule</Text>
      <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
        {chip("Not yet", !value.schedule, () => set({ schedule: false }), `${testID}-schedule-off`)}
        {chip("Schedule now", value.schedule, () => set({ schedule: true }), `${testID}-schedule-on`)}
      </View>
      {value.schedule ? (
        <>
          <OptionPicker label="Day" options={days.map((key) => ({ id: key, label: key === today ? "Today" : formatDayKey(key) }))} value={value.day || null} onChange={(id) => { if (id) set({ day: id }); }} allowEmpty={false} emptyLabel="Pick a day" testID={`${testID}-day`} />
          <OptionPicker label="Start" options={DISPATCH_TIMES.map((time) => ({ id: `${time.hour}:${time.minute}`, label: time.label }))} value={`${value.hour}:${value.minute}`} onChange={(id) => { if (!id) return; const [hour, minute] = id.split(":").map(Number); set({ hour: hour!, minute: minute! }); }} allowEmpty={false} emptyLabel="Pick a time" testID={`${testID}-start`} />
          <OptionPicker
            label="How long"
            options={[...HOURS.map((h) => ({ id: `h${h}`, label: `${h} hr${h > 1 ? "s" : ""}` })), ...[2, 3, 4, 5].map((d) => ({ id: `d${d}`, label: `${d} days` }))]}
            value={value.days > 1 ? `d${value.days}` : `h${value.hours}`}
            onChange={(id) => { if (!id) return; if (id.startsWith("d")) set({ days: Number(id.slice(1)) }); else set({ days: 1, hours: Number(id.slice(1)) }); }}
            allowEmpty={false}
            emptyLabel="How long"
            testID={`${testID}-length`}
          />
          {value.days > 1 ? (
            <OptionPicker label="Last day ends at" options={DISPATCH_TIMES.map((time) => ({ id: `${time.hour}:${time.minute}`, label: time.label }))} value={`${value.endHour}:0`} onChange={(id) => { if (!id) return; set({ endHour: Number(id.split(":")[0]) }); }} allowEmpty={false} emptyLabel="End time" testID={`${testID}-end`} />
          ) : null}
          {times ? (
            <Text style={ui.hint} testID={`${testID}-when`}>
              {formatDayKey(dateKeyInZone(new Date(times.scheduledStart), zone))} {formatTimeInZone(new Date(times.scheduledStart), zone)} → {value.days > 1 ? `${formatDayKey(dateKeyInZone(new Date(times.scheduledEnd), zone))} ` : ""}{formatTimeInZone(new Date(times.scheduledEnd), zone)}
            </Text>
          ) : null}
        </>
      ) : null}

      {people.length ? (
        kind === "job" ? (
          <TeamPicker label="Assigned to" people={people} multiple values={picked} onChangeMany={(ids) => set({ assigneeUserIds: ids, assigneeUserId: ids[0] ?? null })} onPersonAdded={(person) => setPeople((current) => current.some((item) => item.id === person.id) ? current : [...current, person])} testID={`${testID}-person`} />
        ) : (
          <TeamPicker label="Estimator" people={people} value={value.assigneeUserId} onChange={(id) => set({ assigneeUserId: id })} onPersonAdded={(person) => setPeople((current) => current.some((item) => item.id === person.id) ? current : [...current, person])} testID={`${testID}-person`} />
        )
      ) : null}
      {kind === "job" && crews.length ? (
        <OptionPicker label="Crew" options={crews.map((crew) => ({ id: crew.id, label: crew.name }))} value={value.crewId} onChange={(id) => set({ crewId: id })} emptyLabel="No crew" testID={`${testID}-crew`} />
      ) : null}

      {book ? (
        <>
          <Text style={ui.section}>Line items</Text>
          {value.lines.map((line, index) => (
            <View key={`${line.itemId ?? "custom"}-${index}`} style={ui.card} testID={`${testID}-line-${index}`}>
              <View style={ui.between}>
                <TextInput style={[ui.input, { flex: 1, marginTop: 0 }]} value={line.name} onChangeText={(text) => updateLine(index, { name: text })} placeholder="Line item" />
                <Pressable onPress={() => set({ lines: value.lines.filter((_, i) => i !== index) })} testID={`${testID}-line-${index}-remove`}><Text style={ui.link}>Remove</Text></Pressable>
              </View>
              <View style={[ui.row, { marginTop: 6 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={ui.hint}>Qty{line.unit ? ` (${line.unit})` : ""}</Text>
                  <TextInput style={ui.input} keyboardType="decimal-pad" value={String(line.qty)} onChangeText={(text) => updateLine(index, { qty: Number(text.replace(/[^0-9.]/g, "")) || 0 })} testID={`${testID}-line-${index}-qty`} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={ui.hint}>Price each</Text>
                  <TextInput style={ui.input} keyboardType="decimal-pad" value={String(line.unitPrice)} onChangeText={(text) => updateLine(index, { unitPrice: Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
                </View>
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  <Text style={ui.hint}>Total</Text>
                  <Text style={[ui.money, { marginTop: 16 }]}>{formatMoney((Number(line.qty) || 0) * (Number(line.unitPrice) || 0))}</Text>
                </View>
              </View>
            </View>
          ))}
          {value.lines.length ? <Text style={[ui.money, { marginTop: 8, textAlign: "right" }]} testID={`${testID}-total`}>Subtotal {formatMoney(total)}</Text> : null}
          {picker ? (
            <View style={ui.card}>
              <TextInput style={ui.input} placeholder="Search the price book" value={q} onChangeText={setQ} autoCorrect={false} testID={`${testID}-book-search`} />
              {matches.map((item) => (
                <Pressable key={item.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.line }} testID={`${testID}-book-${item.id}`} onPress={() => { set({ lines: [...value.lines, { itemId: item.id, name: item.name, kind: item.kind, unit: item.unit, description: item.description, qty: 1, unitPrice: item.unitPrice }] }); setPicker(false); setQ(""); }}>
                  <View style={ui.between}><Text style={[ui.body, { flex: 1 }]}>{item.name}</Text><Text style={ui.meta}>{formatMoney(item.unitPrice)}{item.unit ? ` / ${item.unit}` : ""}</Text></View>
                </Pressable>
              ))}
              <View style={ui.row}>
                <Pressable onPress={() => { set({ lines: [...value.lines, { itemId: null, name: q.trim() || "Custom item", kind: "service", unit: null, description: null, qty: 1, unitPrice: 0 }] }); setPicker(false); setQ(""); }} testID={`${testID}-custom`}><Text style={[ui.link, { marginTop: 8 }]}>Add a custom line</Text></Pressable>
                <Pressable onPress={() => setPicker(false)}><Text style={[ui.link, { marginTop: 8 }]}>   Cancel</Text></Pressable>
              </View>
            </View>
          ) : (
            <Pressable style={ui.secondaryFit} onPress={() => setPicker(true)} testID={`${testID}-add-line`}><Text style={ui.secondaryText}>+ Add line item</Text></Pressable>
          )}
        </>
      ) : null}
    </View>
  );
}
