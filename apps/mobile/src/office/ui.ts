import { Alert, Platform, StyleSheet } from "react-native";
import { colors, fonts } from "../theme";

/** Asks before anything that reaches a customer or changes a deal (send, mark won). Resolves true only on an explicit "yes". */
export function confirmAction(title: string, message: string, yes: string): Promise<boolean> {
  if (Platform.OS === "web") {
    const g = globalThis as { confirm?: (text: string) => boolean };
    return Promise.resolve(Boolean(g.confirm?.(`${title}\n\n${message}`)));
  }
  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: yes, onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

export const ui = StyleSheet.create({
  pad: { padding: 16, paddingBottom: 48 },
  hero: { backgroundColor: colors.navy, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16 },
  brand: { color: colors.accent, fontFamily: fonts.bold, fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase" },
  heroTitle: { color: colors.white, fontFamily: fonts.display, fontSize: 30, marginTop: 2 },
  back: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16, marginBottom: 8, paddingVertical: 4 },
  title: { fontSize: 28, fontFamily: fonts.display, color: colors.ink },
  meta: { color: colors.muted, marginTop: 4, fontFamily: fonts.body },
  body: { color: colors.ink, fontFamily: fonts.body, fontSize: 15 },
  section: { marginTop: 18, fontSize: 12, fontFamily: fonts.bold, color: colors.muted, textTransform: "uppercase", letterSpacing: 0.6 },
  card: { marginTop: 10, backgroundColor: colors.panel, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.line },
  cardTitle: { fontFamily: fonts.bold, fontSize: 16, color: colors.ink },
  row: { flexDirection: "row", gap: 8, alignItems: "center" },
  between: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  // Chips on the light cards and forms: white pill, dark label. (Dec 9, 2026: these used to be white text on a see-through
  // pill, built for the navy header, so on a white card every unselected chip looked empty. Only the selected chip, which has
  // its own orange fill and dark text, showed a label.)
  chip: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  // QA R20: chipOn carries the full pill shape too, because 10 places use `on ? ui.chipOn : ui.chip` (not [chip, chipOn]).
  // Before, a selected chip there lost its padding and round corners (estimate "Send by Email / Text", invoice terms...).
  chipOn: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.ink, fontFamily: fonts.semibold },
  // Chips that sit on the navy header (Schedule, Estimates, Pipeline): see-through pill, white label.
  chipDark: { borderWidth: 1, borderColor: colors.navyMuted, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipDarkText: { color: colors.white, fontFamily: fonts.semibold },
  chipOnText: { color: colors.onAccent, fontFamily: fonts.bold },
  search: { backgroundColor: colors.white, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginTop: 12, fontFamily: fonts.body, fontSize: 16 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, marginTop: 6, fontFamily: fonts.body, fontSize: 16, color: colors.ink },
  label: { marginTop: 12, fontFamily: fonts.semibold, color: colors.ink },
  primary: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 12 },
  primaryText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 16 },
  secondary: { borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, alignItems: "center", marginTop: 10, flex: 1 },
  secondaryFit: { borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, alignItems: "center", marginTop: 10 },
  secondaryText: { fontFamily: fonts.bold, color: colors.ink },
  disabled: { opacity: 0.5 },
  error: { color: colors.attention, marginTop: 8, fontFamily: fonts.body },
  notice: { color: colors.complete, marginTop: 8, fontFamily: fonts.body },
  hint: { color: colors.muted, fontSize: 12, marginTop: 6, fontFamily: fonts.body },
  pill: { alignSelf: "flex-start", backgroundColor: colors.tint, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, marginTop: 6 },
  pillText: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 12 },
  money: { fontFamily: fonts.bold, color: colors.ink, fontSize: 16 },
  link: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 15 },
  empty: { color: colors.muted, fontFamily: fonts.body, textAlign: "center", marginTop: 32 },
});
