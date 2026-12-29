import { View } from "react-native";
import { Text } from "../i18n";
import { countdownLabel, type LightningJobStatus } from "../lightning";
import { colors, fonts } from "../theme";

const TONE: Record<LightningJobStatus["status"], { bg: string; fg: string }> = {
  clear: { bg: "#e7f4ec", fg: "#166534" },
  watch: { bg: "#fff4e0", fg: "#92400e" },
  stop_work: { bg: "#fde8e8", fg: "#991b1b" },
};

export function LightningBadge({ status }: { status: LightningJobStatus | null | undefined }) {
  if (!status) return null;
  const tone = TONE[status.status];
  const countdown = status.status === "stop_work" ? countdownLabel(status.countdownSeconds) : null;
  return (
    <View testID={`lightning-badge-${status.jobId}`} style={{ alignSelf: "flex-start", backgroundColor: tone.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, marginTop: 4 }}>
      <Text style={{ color: tone.fg, fontFamily: fonts.bold, fontSize: 11 }}>
        {status.label}
        {countdown ? ` · ${countdown}` : ""}
      </Text>
    </View>
  );
}

export function LightningDisclaimer({ text }: { text?: string }) {
  return (
    <Text testID="lightning-disclaimer" style={{ color: colors.muted, fontSize: 11, marginTop: 6 }}>
      {text || 'Supplemental alerts only. NOAA GOES GLM lightning has about 8–14 km resolution and can miss strikes. Crews follow: "When thunder roars, go indoors." This feature does not guarantee detection.'}
    </Text>
  );
}
