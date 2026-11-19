import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { API_URL, ApiError } from "../api";
import { colors } from "../theme";

const showLocalHint = process.env.EXPO_PUBLIC_DEMO_HINT !== "0";

export function LoginScreen({ onSignedIn }: { onSignedIn: (token: string, mustChangePassword: boolean) => void }) {
  const [email, setEmail] = useState("lukekeenum@gmail.com");
  const [password, setPassword] = useState(showLocalHint ? "pilot-demo" : "");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await response.json()) as { token?: string; mustChangePassword?: boolean; user?: { mustChangePassword?: boolean }; error?: { message?: string } };
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "Sign-in failed.", response.status);
      onSignedIn(data.token, Boolean(data.mustChangePassword || data.user?.mustChangePassword));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.brand}>ServiceProLink</Text>
      <Text style={styles.lead}>Today's coating jobs, on the crew phone.</Text>
      <Text style={styles.label}>Email</Text>
      <TextInput style={styles.input} autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
      <Text style={styles.label}>Password</Text>
      <TextInput style={styles.input} secureTextEntry value={password} onChangeText={setPassword} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable style={styles.button} onPress={() => void submit()} disabled={pending}>
        <Text style={styles.buttonText}>{pending ? "Signing in…" : "Sign in"}</Text>
      </Pressable>
      {showLocalHint ? <Text style={styles.hint}>Local seed only. Adam Keenum is filled in with pilot-demo, and the first sign-in asks for a new password. Dawn uses the office board.</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, padding: 24, justifyContent: "center" },
  brand: { fontSize: 40, fontWeight: "700", color: colors.ink },
  lead: { marginTop: 8, fontSize: 16, color: colors.muted, marginBottom: 24 },
  label: { fontSize: 12, fontWeight: "700", color: colors.muted, marginBottom: 4, textTransform: "uppercase" },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 8, padding: 12, marginBottom: 12, fontSize: 16 },
  button: { backgroundColor: colors.accent, borderRadius: 8, padding: 14, alignItems: "center", marginTop: 8 },
  buttonText: { color: "white", fontWeight: "700", fontSize: 16 },
  error: { color: colors.attention, marginBottom: 8 },
  hint: { marginTop: 20, color: colors.muted, fontSize: 13 },
});
