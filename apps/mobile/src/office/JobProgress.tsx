import { Ionicons } from "@expo/vector-icons";
import type { JobStep } from "@serviceprolink/shared";
import { StyleSheet, View } from "react-native";
import { Text } from "../i18n";
import { colors, fonts } from "../theme";

const ICON: Record<JobStep["key"], keyof typeof Ionicons.glyphMap> = {
  schedule: "calendar",
  omw: "car",
  start: "play",
  finish: "stop",
  invoice: "paper-plane",
  pay: "card",
};

/** HCP-style progress stepper: SCHEDULE, OMW, START, FINISH, INVOICE, PAY. Display only; the buttons below do the work. */
export function JobProgress({ steps }: { steps: JobStep[] }) {
  const next = steps.findIndex((step) => !step.done);
  return (
    <View style={styles.wrap} testID="job-progress" accessibilityRole="progressbar" accessibilityLabel={steps.map((s) => `${s.label} ${s.done ? "done" : "to do"}`).join(", ")}>
      {steps.map((step, index) => (
        <View key={step.key} style={styles.step} testID={`job-step-${step.key}`}>
          <View style={styles.lineRow}>
            <View style={[styles.line, index === 0 && styles.hidden, steps[index - 1]?.done && step.done && styles.lineDone]} />
            <View style={[styles.dot, step.done && styles.dotDone, !step.done && index === next && styles.dotNext]}>
              <Ionicons name={step.done ? "checkmark" : ICON[step.key]} size={15} color={step.done ? colors.white : index === next ? colors.accentText : colors.muted} />
            </View>
            <View style={[styles.line, index === steps.length - 1 && styles.hidden, step.done && steps[index + 1]?.done && styles.lineDone]} />
          </View>
          <Text style={[styles.label, step.done && styles.labelDone]} numberOfLines={1} adjustsFontSizeToFit>{step.label.toUpperCase()}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: "row", backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 6, marginTop: 12 },
  step: { flex: 1, alignItems: "center" },
  lineRow: { flexDirection: "row", alignItems: "center", alignSelf: "stretch" },
  line: { flex: 1, height: 2, backgroundColor: colors.line },
  lineDone: { backgroundColor: colors.complete },
  hidden: { opacity: 0 },
  dot: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: "#eef2f7", borderWidth: 1.5, borderColor: colors.line },
  dotDone: { backgroundColor: colors.complete, borderColor: colors.complete },
  dotNext: { backgroundColor: colors.tint, borderColor: colors.accent },
  label: { marginTop: 6, fontSize: 9.5, fontFamily: fonts.bold, color: colors.muted, letterSpacing: 0.4 },
  labelDone: { color: colors.ink },
});
