import { Ionicons } from "@expo/vector-icons";
import { badgeText, type MobileTab } from "@serviceprolink/shared";
import { StyleSheet, Text, View } from "react-native";
import { colors, fonts } from "./theme";

/** Outline icon when idle, filled when selected (like Housecall Pro's bar). One for every tab, every role. */
const ICONS: Record<MobileTab, { idle: keyof typeof Ionicons.glyphMap; on: keyof typeof Ionicons.glyphMap }> = {
  home: { idle: "home-outline", on: "home" },
  jobs: { idle: "speedometer-outline", on: "speedometer" },
  schedule: { idle: "calendar-outline", on: "calendar" },
  inbox: { idle: "chatbubbles-outline", on: "chatbubbles" },
  pipeline: { idle: "funnel-outline", on: "funnel" },
  estimates: { idle: "document-text-outline", on: "document-text" },
  customers: { idle: "person-outline", on: "person" },
  more: { idle: "ellipsis-horizontal-circle-outline", on: "ellipsis-horizontal-circle" },
  account: { idle: "person-circle-outline", on: "person-circle" },
};

export function TabIcon({ tab, active, badge }: { tab: MobileTab; active: boolean; badge?: number | null }) {
  const icon = ICONS[tab] ?? ICONS.more;
  const text = badgeText(badge);
  return (
    <View style={styles.wrap}>
      <Ionicons name={active ? icon.on : icon.idle} size={25} color={active ? colors.accent : colors.navyMuted} />
      {text ? (
        <View style={styles.badge} testID={`badge-${tab}`} accessibilityLabel={`${text} waiting`}>
          <Text style={styles.badgeText} numberOfLines={1}>{text}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: 34, height: 28, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: -4, right: -10, minWidth: 19, height: 19, paddingHorizontal: 4, borderRadius: 10, backgroundColor: colors.attention, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: colors.navy },
  badgeText: { color: colors.white, fontFamily: fonts.bold, fontSize: 10, lineHeight: 13 },
});
