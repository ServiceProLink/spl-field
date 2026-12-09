import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { api, ApiError } from "../api";
import { colors, fonts } from "../theme";

export function PasswordScreen({ onChanged }: { onChanged: () => void }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError("");
    try {
      await api("/auth/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The password didn't change.");
    } finally {
      setPending(false);
    }
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.brand}>SPL Field</Text>
      <Text style={styles.lead}>Set a password before opening today's jobs. Use at least 8 characters, and don't keep the local demo password.</Text>
      <Text style={styles.label}>Current password</Text>
      <TextInput style={styles.input} secureTextEntry value={currentPassword} onChangeText={setCurrentPassword} />
      <Text style={styles.label}>New password</Text>
      <TextInput style={styles.input} secureTextEntry value={newPassword} onChangeText={setNewPassword} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable style={styles.button} onPress={() => void submit()} disabled={pending}>
        <Text style={styles.buttonText}>{pending ? "Saving…" : "Save password"}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, padding: 24, justifyContent: "center", width: "100%", maxWidth: 480, alignSelf: "center" },
  brand: { fontSize: 40, fontFamily: fonts.display, color: colors.ink },
  lead: { marginTop: 8, fontSize: 16, color: colors.muted, marginBottom: 24, fontFamily: fonts.body },
  label: { fontSize: 12, fontFamily: fonts.bold, color: colors.muted, marginBottom: 4, textTransform: "uppercase" },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, marginBottom: 12, fontSize: 16, fontFamily: fonts.body, color: colors.ink },
  button: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 8 },
  buttonText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 16 },
  error: { color: colors.attention, marginBottom: 8, fontFamily: fonts.body },
});
