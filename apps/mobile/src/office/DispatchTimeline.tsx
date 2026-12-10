import {
  blockColor,
  calendarToBlocks,
  dropTimes,
  formatDayKey,
  formatTimeInZone,
  hourIsClosed,
  hourLabel,
  initials,
  layoutTimeline,
  nowX,
  rowIdAtY,
  timeAtX,
  TIMELINE_HOURS,
  TIMELINE_LANE_HEIGHT,
  TIMELINE_NAME_WIDTH,
  TIMELINE_UNASSIGNED_ID,
  type TimelineBlock,
  type TimelineColorBy,
  type TimelineHours,
  type TimelinePerson,
} from "@serviceprolink/shared";
import { useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, ScrollView, View, type GestureResponderEvent, type PanResponderGestureState } from "react-native";
import { Text } from "../i18n";

type MeasureTarget = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void };
import { colors } from "../theme";
import { ui } from "./ui";

const HEADER = 36;
const DAY_HEADER = 20;
const COLOR_OPTIONS: { key: TimelineColorBy; label: string }[] = [
  { key: "employee", label: "By person" },
  { key: "type", label: "By type" },
  { key: "status", label: "By status" },
];

type Props = {
  people: TimelinePerson[];
  jobs: { id: string; number?: string; customerName?: string; title?: string; status?: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null; assigneeUserIds?: string[] }[];
  estimates: { id: string; number?: string; customerName?: string; status?: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null }[];
  events?: { id: string; name: string; assigneeUserId: string | null; startsAt: string; endsAt: string }[];
  days: string[];
  zone: string;
  hours?: TimelineHours | null;
  colorBy: TimelineColorBy;
  hourWidth?: number;
  now?: Date;
  busy?: boolean;
  onColorBy: (value: TimelineColorBy) => void;
  onOpen: (block: TimelineBlock) => void;
  onMove: (block: TimelineBlock, personId: string | null, startsAt: string, endsAt: string, fromPersonId?: string | null) => Promise<void>;
  /** Tap on an empty time: the day, the half hour and the person whose lane it is (null for the Unassigned lane). */
  onSlot?: (slot: { personId: string | null; personName: string; day: string; hour: number; minute: number }) => void;
  /** False when the person's "Add and edit jobs" switch is off: blocks can't be dragged (Dec 10 2026). */
  canEdit?: boolean;
};

export function DispatchTimeline({
  people,
  jobs,
  estimates,
  events,
  days,
  zone,
  hours,
  colorBy,
  hourWidth = 56,
  now = new Date(),
  busy,
  onColorBy,
  onOpen,
  onMove,
  onSlot,
  canEdit = true,
}: Props) {
  const blocks = useMemo(() => calendarToBlocks({ jobs, estimates, events }), [jobs, estimates, events]);
  const scheduled = useMemo(() => blocks.filter((block) => block.start), [blocks]);
  const unscheduled = useMemo(() => blocks.filter((block) => !block.start && block.status !== "complete"), [blocks]);
  const layout = useMemo(() => layoutTimeline(scheduled, people, days, zone, hourWidth), [scheduled, people, days, zone, hourWidth]);
  const lineX = nowX(now, days, hourWidth, zone);
  const headerH = days.length > 1 ? HEADER + DAY_HEADER : HEADER;
  const gridH = layout.rows.reduce((sum, row) => sum + row.height, 0);
  const trackRef = useRef<MeasureTarget | null>(null);
  const [dragging, setDragging] = useState<TimelineBlock | null>(null);
  const [ghost, setGhost] = useState<{ block: TimelineBlock; x: number; y: number } | null>(null);
  const [error, setError] = useState("");
  const [showUnscheduled, setShowUnscheduled] = useState(false);

  function measureTrack(): Promise<{ x: number; y: number }> {
    return new Promise((resolve) => {
      trackRef.current?.measureInWindow((x, y) => resolve({ x, y }));
    });
  }

  async function finishDrag(block: TimelineBlock, event: GestureResponderEvent, fromRowId?: string) {
    const pageX = event.nativeEvent.pageX;
    const pageY = event.nativeEvent.pageY;
    setDragging(null);
    setGhost(null);
    const track = await measureTrack();
    const x = pageX - track.x;
    const y = pageY - track.y;
    if (x < 0 || y < 0 || x > layout.trackWidth || y > gridH) return;
    const rowId = rowIdAtY(y, layout.rows);
    if (!rowId) return;
    const startMs = timeAtX(x, days, hourWidth, zone);
    const times = dropTimes(block, startMs);
    const personId = rowId === TIMELINE_UNASSIGNED_ID ? null : rowId;
    if (block.start && Date.parse(block.start) === startMs && (fromRowId ? fromRowId === rowId : (block.assigneeUserId ?? null) === personId)) return;
    setError("");
    try {
      await onMove(block, personId, times.startsAt, times.endsAt, fromRowId && fromRowId !== TIMELINE_UNASSIGNED_ID ? fromRowId : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That move didn't save.");
    }
  }

  function panFor(block: TimelineBlock, fromRowId?: string) {
    return PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, gesture) => canEdit && Math.abs(gesture.dx) + Math.abs(gesture.dy) > 8,
      onPanResponderGrant: (event) => {
        setDragging(block);
        setGhost({ block, x: event.nativeEvent.pageX, y: event.nativeEvent.pageY });
        setError("");
      },
      onPanResponderMove: (event: GestureResponderEvent, _gesture: PanResponderGestureState) => {
        setGhost({ block, x: event.nativeEvent.pageX, y: event.nativeEvent.pageY });
      },
      onPanResponderRelease: (event) => {
        void finishDrag(block, event, fromRowId);
      },
      onPanResponderTerminate: () => {
        setDragging(null);
        setGhost(null);
      },
    });
  }

  function chip(label: string, on: boolean, onPress: () => void, testID: string) {
    return (
      <Pressable key={testID} testID={testID} onPress={onPress} style={{ borderWidth: 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 }}>
        <Text style={on ? ui.chipOnText : ui.secondaryText}>{label}</Text>
      </Pressable>
    );
  }

  function blockView(segment: { block: TimelineBlock; x: number; width: number; lane: number }, person: TimelinePerson) {
    const { block } = segment;
    const fill = blockColor(block, person, colorBy);
    const when = block.start ? formatTimeInZone(new Date(block.start), zone) : "";
    return (
      <View
        key={`${block.kind}:${block.id}:${segment.lane}:${segment.x}`}
        testID={`timeline-block-${block.kind}-${block.id}`}
        {...panFor(block, person.id).panHandlers}
        style={{ position: "absolute", left: segment.x, top: segment.lane * TIMELINE_LANE_HEIGHT + 4, width: Math.max(36, segment.width - 4), height: TIMELINE_LANE_HEIGHT - 8, borderRadius: 8, backgroundColor: fill, paddingHorizontal: 6, paddingVertical: 4, opacity: dragging?.id === block.id && dragging.kind === block.kind ? 0.35 : 1, zIndex: 2 }}
      >
        <Pressable onPress={() => onOpen(block)} style={{ flex: 1 }} testID={`timeline-open-${block.kind}-${block.id}`}>
          <Text style={{ color: "#fff", fontWeight: "700", fontSize: 11 }} numberOfLines={1}>{when ? `${when} · ${block.name}` : block.name}</Text>
          <Text style={{ color: "rgba(255,255,255,0.9)", fontSize: 10 }} numberOfLines={1}>{block.kind === "event" ? "Event" : block.kind === "estimate" ? "Estimate" : block.number || "Job"}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }} testID="dispatch-timeline">
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 96 }} scrollEnabled={!dragging} nestedScrollEnabled>
      <View style={[ui.row, { flexWrap: "wrap", paddingHorizontal: 16, paddingTop: 10 }]}>
        {COLOR_OPTIONS.map((option) => chip(option.label, colorBy === option.key, () => onColorBy(option.key), `color-by-${option.key}`))}
      </View>
      <Text style={[ui.hint, { marginTop: 6, paddingHorizontal: 16 }]}>{canEdit ? "Tap an empty time to add a job, estimate or event. Drag a visit to move it. Tap one to open it." : "Tap one to open it."}</Text>
      {error ? <Text style={[ui.error, { paddingHorizontal: 16 }]}>{error}</Text> : null}
        <View style={{ flexDirection: "row", minHeight: headerH + gridH }}>
          <View style={{ width: TIMELINE_NAME_WIDTH, paddingTop: headerH }}>
            {layout.rows.map((row) => (
              <View key={row.person.id} testID={`timeline-row-${row.person.id}`} style={{ height: row.height, borderBottomWidth: 1, borderBottomColor: colors.line, paddingHorizontal: 6, justifyContent: "center" }}>
                <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: blockColor({ id: "", kind: "job", name: row.person.name, assigneeUserId: row.person.id === TIMELINE_UNASSIGNED_ID ? null : row.person.id, start: null, end: null }, row.person, "employee"), alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ color: "#fff", fontSize: 10, fontWeight: "700" }}>{row.person.id === TIMELINE_UNASSIGNED_ID ? "?" : initials(row.person.name)}</Text>
                </View>
                <Text style={{ fontSize: 11, fontWeight: "700", color: colors.ink, marginTop: 2 }} numberOfLines={2}>{row.person.name}</Text>
              </View>
            ))}
          </View>
          <ScrollView horizontal scrollEnabled={!dragging} nestedScrollEnabled style={{ flex: 1 }}>
            <View>
              <View style={{ height: headerH, width: layout.trackWidth, flexDirection: "row" }} testID="timeline-hours">
                {days.map((day, dayIndex) => (
                  <View key={day} style={{ width: TIMELINE_HOURS.length * hourWidth }}>
                    {days.length > 1 ? <Text style={{ fontSize: 11, fontWeight: "700", color: colors.ink, paddingLeft: 4, height: DAY_HEADER }}>{formatDayKey(day)}</Text> : null}
                    <View style={{ flexDirection: "row", height: HEADER }}>
                      {TIMELINE_HOURS.map((hour) => (
                        <View key={`${day}-${hour}`} style={{ width: hourWidth, borderLeftWidth: 1, borderLeftColor: colors.line, paddingLeft: 4, justifyContent: "flex-end", paddingBottom: 4, backgroundColor: hourIsClosed(day, hour, hours) ? "#eef1f6" : "transparent" }}>
                          <Text style={{ fontSize: 10, color: colors.muted }}>{hourLabel(hour)}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                ))}
              </View>
              <View ref={(node) => { trackRef.current = node as MeasureTarget | null; }} collapsable={false} testID="timeline-track" style={{ width: layout.trackWidth, height: gridH }}>
                {layout.rows.map((row, rowIndex) => {
                  const top = layout.rows.slice(0, rowIndex).reduce((sum, item) => sum + item.height, 0);
                  return (
                    <View key={row.person.id} style={{ position: "absolute", left: 0, top, width: layout.trackWidth, height: row.height, borderBottomWidth: 1, borderBottomColor: colors.line }}>
                      {days.map((day, dayIndex) =>
                        TIMELINE_HOURS.map((hour) => (
                          <Pressable
                            key={`${row.person.id}-${day}-${hour}`}
                            testID={`timeline-slot-${row.person.id}-${day}-${hour}`}
                            accessibilityRole="button"
                            accessibilityLabel={`Add at ${hourLabel(hour)} on ${formatDayKey(day)}, ${row.person.name}`}
                            disabled={!onSlot}
                            onPress={(event) => {
                              // The hour box is 56 wide: the left half is :00, the right half is :30.
                              const minute = event.nativeEvent.locationX >= hourWidth / 2 ? 30 : 0;
                              onSlot?.({ personId: row.person.id === TIMELINE_UNASSIGNED_ID ? null : row.person.id, personName: row.person.name, day, hour, minute });
                            }}
                            style={{
                              position: "absolute",
                              left: dayIndex * TIMELINE_HOURS.length * hourWidth + (hour - TIMELINE_HOURS[0]!) * hourWidth,
                              top: 0,
                              width: hourWidth,
                              height: row.height,
                              borderLeftWidth: 1,
                              borderLeftColor: colors.line,
                              backgroundColor: hourIsClosed(day, hour, hours) ? "#eef1f6" : colors.panel,
                            }}
                          />
                        )),
                      )}
                      {row.segments.map((segment) => blockView(segment, row.person))}
                    </View>
                  );
                })}
                {lineX != null ? <View testID="timeline-now" pointerEvents="none" style={{ position: "absolute", left: lineX, top: 0, width: 2, height: gridH, backgroundColor: colors.attention ?? "#dc2626", zIndex: 3 }} /> : null}
              </View>
            </View>
          </ScrollView>
        </View>
      </ScrollView>
      {unscheduled.length ? (
        // Collapsed by default and capped when open: with dozens of unscheduled jobs this list used to take the whole screen
        // (it sat outside any scroll view), pushing the board off the bottom and leaving nothing to scroll.
        <View style={{ borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.paper }} testID="timeline-unscheduled">
          <Pressable onPress={() => setShowUnscheduled((value) => !value)} accessibilityRole="button" accessibilityState={{ expanded: showUnscheduled }} testID="timeline-unscheduled-toggle" style={[ui.between, { paddingHorizontal: 16, paddingVertical: 12 }]}>
            <Text style={[ui.section, { marginTop: 0 }]}>Needs scheduling · {unscheduled.length}</Text>
            <Text style={ui.link}>{showUnscheduled ? "Hide ▾" : "Show ▸"}</Text>
          </Pressable>
          {showUnscheduled ? (
            <ScrollView style={{ maxHeight: 240 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 12 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {unscheduled.map((block) => (
                <View key={`${block.kind}:${block.id}`} {...panFor(block).panHandlers} style={{ marginTop: 8 }}>
                  <Pressable testID={`timeline-unscheduled-${block.kind}-${block.id}`} onPress={() => onOpen(block)} style={[ui.card, { marginTop: 0 }]}>
                    <Text style={ui.cardTitle}>{block.name}</Text>
                    <Text style={ui.meta}>{block.kind === "estimate" ? "Estimate" : "Job"}{block.number ? ` · ${block.number}` : ""} · tap to open, or drag onto the board</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}
      {ghost ? (
        <View pointerEvents="none" style={{ position: "absolute", left: ghost.x - 40, top: ghost.y - 20, minWidth: 80, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: blockColor(ghost.block, people.find((person) => person.id === ghost.block.assigneeUserId) ?? { id: TIMELINE_UNASSIGNED_ID, name: "Unassigned", color: null }, colorBy), zIndex: 20 }}>
          <Text style={{ color: "#fff", fontWeight: "700", fontSize: 11 }}>{ghost.block.name}</Text>
        </View>
      ) : null}
      {busy ? <Text style={[ui.hint, { paddingHorizontal: 16 }]}>Saving…</Text> : null}
    </View>
  );
}
