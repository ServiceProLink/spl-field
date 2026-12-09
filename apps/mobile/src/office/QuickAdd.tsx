import { Ionicons } from "@expo/vector-icons";
import { formatDayKey, QUICK_ADD_LABEL, type QuickAddKind } from "@serviceprolink/shared";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { Text } from "../i18n";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { colors, fonts } from "../theme";
import { ui } from "./ui";

/**
 * Where a quick add starts from: a day, a time and a person, any of them optional. A tap on an empty schedule slot fills all
 * three (person only when the slot is in that person's lane); the global + and the Schedule "+ Add" fill nothing or just the day.
 */
export type SlotPrefill = { day?: string; hour?: number; minute?: number; personId?: string | null; personName?: string | null };

export function prefillTimeLabel(hour: number, minute: number): string {
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** "Wed, Dec 9 · 10:00 AM · Dana Dispatch" for the chooser's subtitle. Empty when nothing is prefilled. */
export function prefillSummary(prefill?: SlotPrefill | null): string {
  if (!prefill?.day) return "";
  const time = prefill.hour !== undefined ? prefillTimeLabel(prefill.hour, prefill.minute ?? 0) : "";
  return [formatDayKey(prefill.day), time, prefill.personId ? prefill.personName || "" : ""].filter(Boolean).join(" · ");
}

const META: Record<QuickAddKind, { icon: keyof typeof Ionicons.glyphMap; sub: string }> = {
  job: { icon: "construct-outline", sub: "Book work for a customer" },
  estimate: { icon: "document-text-outline", sub: "Price it out, send when ready" },
  event: { icon: "calendar-outline", sub: "Block time: time off, meeting, supply run" },
  customer: { icon: "person-add-outline", sub: "Add a customer record" },
};

/** Round + button that floats above the content. It lives inside the screen body, which already ends above the tab bar and the phone's navigation bar. */
export function QuickAddButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Quick add"
      onPress={onPress}
      testID="quick-add-fab"
      hitSlop={8}
      style={{ position: "absolute", right: 16, bottom: 16, width: 56, height: 56, borderRadius: 28, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", elevation: 6, shadowColor: "#000", shadowOpacity: 0.28, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, zIndex: 30 }}
    >
      <Ionicons name="add" size={34} color={colors.onAccent} />
    </Pressable>
  );
}

/** The Job / Estimate / Event / Customer chooser (HCP's +). Only the kinds the person may use are listed. */
export function QuickAddSheet({ visible, kinds, prefill, onClose, onPick, onFeedback }: { visible: boolean; kinds: QuickAddKind[]; prefill?: SlotPrefill | null; onClose: () => void; onPick: (kind: QuickAddKind) => void; onFeedback?: () => void }) {
  const summary = prefillSummary(prefill);
  const shown = prefill?.day ? kinds.filter((kind) => kind !== "customer") : kinds;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1 }}>
        <Pressable style={{ flex: 1, backgroundColor: "rgba(14,28,51,0.45)", justifyContent: "flex-end" }} onPress={onClose} testID="quick-add-backdrop">
          <Pressable style={{ backgroundColor: colors.panel, borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16, paddingBottom: 24, maxHeight: "90%" }} onPress={() => undefined} testID="quick-add-sheet">
            <Text style={[ui.cardTitle, { fontSize: 18 }]}>{summary ? "Add to the schedule" : "Add new"}</Text>
            {summary ? <Text style={[ui.meta, { marginTop: 2, marginBottom: 6 }]} testID="quick-add-when">{summary}</Text> : <View style={{ height: 8 }} />}
            <ScrollView keyboardShouldPersistTaps="handled">
              {shown.map((kind, index) => (
                <Pressable key={kind} accessibilityRole="button" testID={`quick-add-${kind}`} onPress={() => onPick(kind)} style={[{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
                  <Ionicons name={META[kind].icon} size={24} color={colors.ink} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: fonts.semibold, fontSize: 16, color: colors.ink }}>{QUICK_ADD_LABEL[kind]}</Text>
                    <Text style={ui.hint}>{META[kind].sub}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color={colors.muted} />
                </Pressable>
              ))}
              {shown.length === 0 ? <Text style={ui.meta}>Adding is turned off for your account.</Text> : null}
              {onFeedback ? (
                <Pressable accessibilityRole="button" testID="quick-add-feedback" onPress={onFeedback} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14, borderTopWidth: 1, borderTopColor: colors.line }}>
                  <Ionicons name="chatbox-ellipses-outline" size={24} color={colors.ink} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: fonts.semibold, fontSize: 16, color: colors.ink }}>Send feedback</Text>
                    <Text style={ui.hint}>Report a bug, share an idea or ask a question</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color={colors.muted} />
                </Pressable>
              ) : null}
            </ScrollView>
            <Pressable accessibilityRole="button" onPress={onClose} style={ui.secondaryFit} testID="quick-add-cancel"><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </Pressable>
        </Pressable>
      </SystemSafeArea>
    </Modal>
  );
}
