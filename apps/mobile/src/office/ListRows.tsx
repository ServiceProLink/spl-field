import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "../i18n";
import { badgeText } from "@serviceprolink/shared";
import { colors, fonts } from "../theme";

/** Housecall Pro-style grouped list: uppercase section header, icon, label, chevron, thin dividers. */
export type RowSpec = { key: string; icon: keyof typeof Ionicons.glyphMap; label: string; sub?: string; badge?: number; onPress: () => void; testID?: string; external?: boolean };

export function SectionHeader({ children }: { children: string }) {
  return <Text style={styles.header} accessibilityRole="header">{children.toUpperCase()}</Text>;
}

export function RowGroup({ rows }: { rows: RowSpec[] }) {
  if (!rows.length) return null;
  return (
    <View style={styles.group}>
      {rows.map((row, index) => {
        const badge = badgeText(row.badge);
        return (
          <Pressable key={row.key} onPress={row.onPress} accessibilityRole="button" accessibilityLabel={row.label} testID={row.testID} style={({ pressed }) => [styles.row, index > 0 && styles.divider, pressed && { backgroundColor: colors.paper }]}>
            <Ionicons name={row.icon} size={24} color={colors.ink} style={styles.icon} />
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>{row.label}</Text>
              {row.sub ? <Text style={styles.sub} numberOfLines={2}>{row.sub}</Text> : null}
            </View>
            {badge ? <View style={styles.badge}><Text style={styles.badgeText}>{badge}</Text></View> : null}
            <Ionicons name={row.external ? "open-outline" : "chevron-forward"} size={row.external ? 18 : 20} color={colors.muted} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { marginTop: 22, marginBottom: 8, paddingHorizontal: 4, fontSize: 12, fontFamily: fonts.bold, color: colors.muted, letterSpacing: 0.8 },
  group: { backgroundColor: colors.panel, borderRadius: 12, borderWidth: 1, borderColor: colors.line, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", paddingVertical: 14, paddingHorizontal: 14, minHeight: 54, gap: 12 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  icon: { width: 28, textAlign: "center" },
  label: { fontFamily: fonts.semibold, fontSize: 16, color: colors.ink },
  sub: { fontFamily: fonts.body, fontSize: 13, color: colors.muted, marginTop: 2 },
  badge: { minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 11, backgroundColor: colors.attention, alignItems: "center", justifyContent: "center" },
  badgeText: { color: colors.white, fontFamily: fonts.bold, fontSize: 12 },
});
