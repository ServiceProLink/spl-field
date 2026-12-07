import { useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { api, ApiError } from "../api";
import { colors, fonts } from "../theme";

/** Account: privacy policy, terms, and in-app account deletion (App Store guideline 5.1.1(v), Play account deletion). */
/** Public pages on serviceprolink.io (the store listings link to the same pages). */
export const PRIVACY_URL = "https://serviceprolink.io/app-privacy";
export const TERMS_URL = "https://serviceprolink.io/app-terms";

export function AccountScreen({ onBack, onDeleted, onSignOut, onAsk, onMyEstimates, unsynced = 0, backLabel = "Jobs" }: { onBack: () => void; onAsk?: () => void; onMyEstimates?: () => void; onDeleted: () => void; onSignOut: () => void; unsynced?: number; backLabel?: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function remove() {
    setPending(true);
    setError("");
    try {
      await api("/account/delete", { method: "POST", body: JSON.stringify({ password, confirm }) });
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The account wasn't deleted. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.wrap}>
      <Pressable onPress={onBack}><Text style={styles.back}>‹ {backLabel}</Text></Pressable>
      <Text style={styles.title}>Account</Text>
      {onMyEstimates ? (
        <Pressable accessibilityRole="button" style={styles.askRow} onPress={onMyEstimates} testID="account-estimates">
          <Text style={styles.askTitle}>My estimates</Text>
          <Text style={styles.askMeta}>Estimates assigned to you. Add site photos and measurements</Text>
        </Pressable>
      ) : null}
      {onAsk ? (
        <Pressable accessibilityRole="button" style={styles.askRow} onPress={onAsk} testID="account-ask">
          <Text style={styles.askTitle}>Ask SPL</Text>
          <Text style={styles.askMeta}>Ask about your jobs and schedule, or how the app works</Text>
        </Pressable>
      ) : null}
      <View style={styles.links}>
        <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(PRIVACY_URL)}><Text style={styles.link}>Privacy policy</Text></Pressable>
        <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(TERMS_URL)}><Text style={styles.link}>Terms</Text></Pressable>
      </View>
      <Text style={styles.section}>Sign out</Text>
      <Text style={styles.body}>Signing out removes your jobs and saved info from this phone, so the next person who uses it starts clean.</Text>
      {unsynced > 0 ? <Text style={styles.warn}>{unsynced} change{unsynced === 1 ? " is" : "s are"} still saved only on this phone. Sync first (tap the banner at the top) or they will be lost.</Text> : null}
      <Pressable accessibilityRole="button" style={styles.signOut} onPress={onSignOut} testID="sign-out">
        <Text style={styles.signOutText}>Sign out</Text>
      </Pressable>
      <Text style={styles.section}>Delete my account</Text>
      <Text style={styles.body}>
        This deletes your sign-in, name, email and phone and signs you out. Jobs, photos and notes you added stay with the company you work for.
      </Text>
      <Text style={styles.label}>Password</Text>
      <TextInput style={styles.input} secureTextEntry value={password} onChangeText={setPassword} autoCapitalize="none" />
      <Text style={styles.label}>Type DELETE to confirm</Text>
      <TextInput style={styles.input} value={confirm} onChangeText={setConfirm} autoCapitalize="characters" />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable style={[styles.danger, (pending || confirm.trim().toUpperCase() !== "DELETE") && styles.disabled]} onPress={() => void remove()} disabled={pending || confirm.trim().toUpperCase() !== "DELETE"}>
        <Text style={styles.dangerText}>{pending ? "Deleting…" : "Delete my account"}</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  askRow: { marginTop: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: 12, padding: 14 },
  askTitle: { fontFamily: fonts.bold, fontSize: 16, color: colors.ink },
  askMeta: { fontFamily: fonts.body, color: colors.muted, marginTop: 4 },
  wrap: { padding: 20, gap: 8, width: "100%", maxWidth: 640, alignSelf: "center" },
  back: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16 },
  title: { fontSize: 30, fontFamily: fonts.display, color: colors.ink, marginTop: 6 },
  links: { flexDirection: "row", gap: 20, marginVertical: 8 },
  link: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16 },
  section: { fontSize: 18, fontFamily: fonts.display, color: colors.ink, marginTop: 16 },
  body: { color: colors.muted, fontSize: 15, lineHeight: 21, fontFamily: fonts.body },
  label: { color: colors.muted, fontFamily: fonts.bold, marginTop: 8 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, fontSize: 16, color: colors.ink, fontFamily: fonts.body },
  error: { color: colors.attention, fontFamily: fonts.semibold },
  danger: { backgroundColor: colors.attention, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 12 },
  disabled: { opacity: 0.5 },
  warn: { color: colors.accentText, fontFamily: fonts.semibold, fontSize: 14 },
  signOut: { borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 4 },
  signOutText: { color: colors.ink, fontFamily: fonts.bold, fontSize: 16 },
  dangerText: { color: colors.white, fontFamily: fonts.bold, fontSize: 16 },
});
