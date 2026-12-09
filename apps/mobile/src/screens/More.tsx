import { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import { Text } from "../i18n";
import { lastSyncedAt } from "../offline";
import { footerLine, SUPPORT_EMAIL, SUPPORT_PHONE, supportTel } from "../appInfo";
import { RowGroup, SectionHeader, type RowSpec } from "../office/ListRows";
import { confirmAction, ui } from "../office/ui";
import { colors, fonts } from "../theme";

/**
 * More (office roles) and Account (field techs): one Housecall Pro-style grouped list.
 * BUSINESS rows are passed in by App.tsx and only exist for roles that may use them (the API enforces the same rules).
 * GENERAL is the same for everyone: help center, support, About, Legal, Account. Then Log out and the version footer.
 */
export function MoreScreen({
  roleLabel,
  business,
  onHelp,
  onAbout,
  onLegal,
  onAccount,
  onLogout,
  unsynced = 0,
  onSync,
  syncNote = "",
}: {
  roleLabel: string;
  business: RowSpec[];
  onHelp?: () => void;
  onAbout: () => void;
  onLegal: () => void;
  onAccount: () => void;
  onLogout: () => void;
  unsynced?: number;
  /** Gap 31: visible sync status and a Sync now button. */
  onSync?: () => Promise<void>;
  syncNote?: string;
}) {
  const [lastSync, setLastSync] = useState<string | null>(null);
  useEffect(() => { void lastSyncedAt().then(setLastSync); }, [unsynced, syncNote]);
  const syncSub = `${unsynced > 0 ? `${unsynced} change${unsynced === 1 ? "" : "s"} waiting on this phone` : "Nothing waiting on this phone"} · ${lastSync ? `last synced ${new Date(lastSync).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "not synced yet"}${syncNote ? ` · ${syncNote}` : ""}`;
  const support: RowSpec[] = [
    ...(SUPPORT_PHONE ? [{ key: "call", icon: "call-outline" as const, label: "Call support", sub: SUPPORT_PHONE, onPress: () => void Linking.openURL(supportTel()), testID: "more-call-support" }] : []),
    { key: "email", icon: "mail-outline", label: "Email support", sub: SUPPORT_EMAIL, onPress: () => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`), testID: "more-email-support" },
  ];
  const general: RowSpec[] = [
    ...(onHelp ? [{ key: "help", icon: "chatbubbles-outline" as const, label: "Chat & help center", sub: "Ask SPL: how-to answers and your jobs", onPress: onHelp, testID: "more-ask" }] : []),
    ...(onSync ? [{ key: "sync", icon: "sync-outline" as const, label: "Sync now", sub: syncSub, onPress: () => void onSync(), testID: "more-sync" }] : []),
    ...support,
    { key: "about", icon: "information-circle-outline", label: "About", onPress: onAbout, testID: "more-about" },
    { key: "legal", icon: "document-text-outline", label: "Legal", onPress: onLegal, testID: "more-legal" },
    { key: "account", icon: "person-circle-outline", label: "My account", sub: "Password, privacy and delete account", onPress: onAccount, testID: "more-account" },
  ];

  async function logout() {
    const warning = unsynced > 0 ? `${unsynced} change${unsynced === 1 ? " is" : "s are"} still saved only on this phone and will be lost. Sync first (tap the banner at the top).` : "Signing out removes your jobs and saved info from this phone.";
    if (await confirmAction("Log out?", warning, "Log out")) onLogout();
  }

  return (
    <ScrollView contentContainerStyle={ui.pad} testID="more-screen">
      <Text style={ui.title}>More</Text>
      <Text style={ui.meta}>Signed in as {roleLabel}</Text>
      {business.length ? (
        <>
          <SectionHeader>Business</SectionHeader>
          <RowGroup rows={business} />
        </>
      ) : null}
      <SectionHeader>General</SectionHeader>
      <RowGroup rows={general} />
      <Pressable accessibilityRole="button" onPress={() => void logout()} testID="sign-out" style={{ alignItems: "center", paddingVertical: 22 }}>
        <Text style={{ color: colors.attention, fontFamily: fonts.bold, fontSize: 17 }}>Log out</Text>
      </Pressable>
      <View style={{ alignItems: "center" }}>
        <Text style={{ color: colors.muted, fontFamily: fonts.body, fontSize: 12 }} testID="more-footer">{footerLine()}</Text>
      </View>
    </ScrollView>
  );
}
