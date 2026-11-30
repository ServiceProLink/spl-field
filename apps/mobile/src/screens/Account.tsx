import { useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { api, ApiError, WEB_URL } from "../api";
import { colors } from "../theme";

/** Account: privacy policy, terms, and in-app account deletion (App Store guideline 5.1.1(v), Play account deletion). */
export function AccountScreen({ onBack, onDeleted }: { onBack: () => void; onDeleted: () => void }) {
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
      <Pressable onPress={onBack}><Text style={styles.back}>‹ Jobs</Text></Pressable>
      <Text style={styles.title}>Account</Text>
      <View style={styles.links}>
        <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/privacy`)}><Text style={styles.link}>Privacy policy</Text></Pressable>
        <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/terms`)}><Text style={styles.link}>Terms</Text></Pressable>
      </View>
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
  wrap: { padding: 20, gap: 8 },
  back: { color: colors.accent, fontWeight: "700", fontSize: 16 },
  title: { fontSize: 30, fontWeight: "800", color: colors.ink, marginTop: 6 },
  links: { flexDirection: "row", gap: 20, marginVertical: 8 },
  link: { color: colors.accent, fontWeight: "700", fontSize: 16 },
  section: { fontSize: 18, fontWeight: "800", color: colors.ink, marginTop: 16 },
  body: { color: colors.muted, fontSize: 15, lineHeight: 21 },
  label: { color: colors.muted, fontWeight: "700", marginTop: 8 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, fontSize: 16, color: colors.ink },
  error: { color: colors.attention, fontWeight: "600" },
  danger: { backgroundColor: colors.attention, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 12 },
  disabled: { opacity: 0.5 },
  dangerText: { color: colors.white, fontWeight: "800", fontSize: 16 },
});
