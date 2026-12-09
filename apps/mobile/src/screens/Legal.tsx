import * as WebBrowser from "expo-web-browser";
import { useMemo, useState } from "react";
import { Linking, Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { APP_NAME, appVersion, buildNumber, COMPANY_LEGAL_NAME, DEMO_BUILD, osLabel, PRIVACY_URL, SUPPORT_EMAIL, SUPPORT_PHONE, supportTel, TERMS_URL } from "../appInfo";
import { CA_PRIVACY_APPROVED, CA_PRIVACY_DRAFT_BANNER, CA_PRIVACY_SECTIONS, CA_PRIVACY_TITLE, CA_PRIVACY_UPDATED } from "../legal/caPrivacy";
import licenses from "../legal/licenses.json";
import { RowGroup, type RowSpec } from "../office/ListRows";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";

/** Opens a web page inside the app (Safari View Controller / Chrome Custom Tab). Falls back to the system browser. */
export async function openInApp(url: string) {
  try {
    await WebBrowser.openBrowserAsync(url);
  } catch {
    await Linking.openURL(url);
  }
}

export type LegalDoc = "ca" | "licenses";

/** Michael approved the California notice Dec 7, 2026, so it shows in every build. */
export const showCaPrivacy = CA_PRIVACY_APPROVED || DEMO_BUILD;

export function LegalScreen({ onBack, onOpenDoc }: { onBack: () => void; onOpenDoc: (doc: LegalDoc) => void }) {
  const rows: RowSpec[] = [
    { key: "terms", icon: "reader-outline", label: "Terms of service", onPress: () => void openInApp(TERMS_URL), testID: "legal-terms", external: true },
    { key: "privacy", icon: "shield-checkmark-outline", label: "Privacy policy", onPress: () => void openInApp(PRIVACY_URL), testID: "legal-privacy", external: true },
    ...(showCaPrivacy ? [{ key: "ca", icon: "map-outline" as const, label: "California privacy notice", sub: CA_PRIVACY_APPROVED ? undefined : "Draft, for review", onPress: () => onOpenDoc("ca"), testID: "legal-ca" }] : []),
    { key: "licenses", icon: "layers-outline", label: "Third-party licensing", sub: `${licenses.length} open-source packages`, onPress: () => onOpenDoc("licenses"), testID: "legal-licenses" },
  ];
  return (
    <ScrollView contentContainerStyle={ui.pad} testID="legal-screen">
      <Pressable onPress={onBack} testID="legal-back"><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Legal</Text>
      <View style={{ marginTop: 12 }}><RowGroup rows={rows} /></View>
      <Text style={[ui.hint, { marginTop: 14 }]}>Questions about these? Email {SUPPORT_EMAIL}{SUPPORT_PHONE ? " or call " : ""}{SUPPORT_PHONE ? <Text style={{ color: colors.accentText, fontFamily: fonts.semibold }} onPress={() => void Linking.openURL(supportTel())} testID="legal-call">{SUPPORT_PHONE}</Text> : null}</Text>
    </ScrollView>
  );
}

export function AboutScreen({ onBack }: { onBack: () => void }) {
  const build = buildNumber();
  const lines: [string, string][] = [
    ["App", APP_NAME],
    ["Version", appVersion()],
    ...(build ? ([["Build", build]] as [string, string][]) : []),
    ["Device", osLabel()],
    ["Support email", SUPPORT_EMAIL],
    ...(SUPPORT_PHONE ? ([["Support phone", SUPPORT_PHONE]] as [string, string][]) : []),
  ];
  return (
    <ScrollView contentContainerStyle={ui.pad} testID="about-screen">
      <Pressable onPress={onBack} testID="about-back"><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>About</Text>
      <View style={[ui.card, { paddingVertical: 4 }]}>
        {lines.map(([label, value], index) => (
          <View key={label} style={[ui.between, { paddingVertical: 12 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
            <Text style={ui.meta}>{label}</Text>
            <Text style={[ui.body, { fontFamily: fonts.semibold, flexShrink: 1, textAlign: "right" }]}>{value}</Text>
          </View>
        ))}
      </View>
      <Text style={[ui.hint, { marginTop: 16, textAlign: "center" }]}>© {new Date().getFullYear()} {COMPANY_LEGAL_NAME}. All rights reserved.</Text>
    </ScrollView>
  );
}

export function CaPrivacyScreen({ onBack }: { onBack: () => void }) {
  return (
    <ScrollView contentContainerStyle={ui.pad} testID="ca-privacy-screen">
      <Pressable onPress={onBack} testID="legal-doc-back"><Text style={ui.back}>‹ Legal</Text></Pressable>
      <Text style={ui.title}>{CA_PRIVACY_TITLE}</Text>
      <Text style={ui.meta}>{CA_PRIVACY_UPDATED}</Text>
      {!CA_PRIVACY_APPROVED ? (
        <View style={[ui.card, { borderColor: colors.attention }]}>
          <Text style={{ color: colors.attention, fontFamily: fonts.bold }}>{CA_PRIVACY_DRAFT_BANNER}</Text>
        </View>
      ) : null}
      {CA_PRIVACY_SECTIONS.map((section) => (
        <View key={section.heading}>
          <Text style={[ui.cardTitle, { marginTop: 18 }]}>{section.heading}</Text>
          {section.body.map((paragraph, index) => <Text key={index} style={[ui.body, { marginTop: 8 }]}>{paragraph}</Text>)}
        </View>
      ))}
    </ScrollView>
  );
}

type License = { name: string; version: string; license: string; url: string | null };

export function LicensesScreen({ onBack }: { onBack: () => void }) {
  const [q, setQ] = useState("");
  const list = licenses as License[];
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? list.filter((item) => item.name.toLowerCase().includes(needle) || item.license.toLowerCase().includes(needle)) : list;
  }, [q, list]);
  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="licenses-screen">
      <Pressable onPress={onBack} testID="legal-doc-back"><Text style={ui.back}>‹ Legal</Text></Pressable>
      <Text style={ui.title}>Third-party licensing</Text>
      <Text style={ui.meta}>{APP_NAME} is built with these open-source packages. Each stays under its own license.</Text>
      <TextInput style={ui.input} value={q} onChangeText={setQ} placeholder="Search packages or licenses" autoCapitalize="none" autoCorrect={false} testID="licenses-search" />
      <View style={[ui.card, { paddingVertical: 2 }]}>
        {shown.slice(0, 600).map((item, index) => (
          <Pressable key={`${item.name}@${item.version}`} disabled={!item.url} onPress={() => item.url && void openInApp(item.url)} accessibilityRole={item.url ? "link" : undefined} style={[{ paddingVertical: 10 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
            <Text style={[ui.body, { fontFamily: fonts.semibold }]}>{item.name} <Text style={{ fontFamily: fonts.body, color: colors.muted }}>{item.version}</Text></Text>
            <Text style={ui.hint}>{item.license}</Text>
          </Pressable>
        ))}
        {shown.length === 0 ? <Text style={[ui.empty, { marginVertical: 16 }]}>No match.</Text> : null}
      </View>
    </ScrollView>
  );
}
