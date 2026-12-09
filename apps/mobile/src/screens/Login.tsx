import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { API_URL, ApiError } from "../api";
import { colors, fonts } from "../theme";

const showLocalHint = process.env.EXPO_PUBLIC_DEMO_HINT !== "0";
/** Demo builds only (EXPO_PUBLIC_DEMO_MODE=1, pointed at the demo server): sign in as a sample person, no password. The API only has /auth/demo when DEMO_MODE=1. */
const demoBuild = process.env.EXPO_PUBLIC_DEMO_MODE === "1";
const DEMO_ROLES: { as: "owner" | "dispatcher" | "crew"; label: string; who: string }[] = [
  { as: "owner", label: "Admin / Owner", who: "Demo Owner" },
  { as: "dispatcher", label: "Office staff", who: "Dana Dispatch" },
  { as: "crew", label: "Field tech", who: "Jamie Tech" },
];

export function LoginScreen({ onSignedIn }: { onSignedIn: (token: string, mustChangePassword: boolean) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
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

  async function demo(as: string) {
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/auth/demo?as=${as}`, { method: "POST" });
      const data = (await response.json()) as { token?: string; error?: { message?: string } };
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "Demo sign-in failed.", response.status);
      onSignedIn(data.token, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Demo sign-in failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.brand}>SPL Field</Text>
      <Text style={styles.lead}>Today's coating jobs, on the crew phone.</Text>
      <Text style={styles.label}>Email</Text>
      <TextInput style={styles.input} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="email" placeholder="you@company.com" placeholderTextColor={colors.muted} value={email} onChangeText={setEmail} />
      <Text style={styles.label}>Password</Text>
      <TextInput style={styles.input} secureTextEntry textContentType="password" autoComplete="password" value={password} onChangeText={setPassword} onSubmitEditing={() => void submit()} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable style={styles.button} onPress={() => void submit()} disabled={pending}>
        <Text style={styles.buttonText}>{pending ? "Signing in…" : "Sign in"}</Text>
      </Pressable>
      {demoBuild ? (
        <View style={{ marginTop: 22 }} testID="demo-roles">
          <Text style={styles.label}>Demo: try a role (sample data, nothing is sent)</Text>
          {DEMO_ROLES.map((role) => (
            <Pressable key={role.as} testID={`demo-${role.as}`} style={[styles.button, { marginTop: 8 }]} onPress={() => void demo(role.as)} disabled={pending}>
              <Text style={styles.buttonText}>{role.label} · {role.who}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {showLocalHint && !demoBuild ? <Text style={styles.hint}>Local test build: sign in with a seeded crew login. The first sign-in asks for a new password.</Text> : null}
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
  hint: { marginTop: 20, color: colors.muted, fontSize: 13, fontFamily: fonts.body },
});
