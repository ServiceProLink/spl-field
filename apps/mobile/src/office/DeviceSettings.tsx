import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../api";
import { biometricAvailable, biometricEnabled, setBiometricEnabled, unlockWithBiometric } from "../biometric";
import { useFeatures } from "../features";
import { setLanguage, Text, useLanguage } from "../i18n";
import { ui } from "./ui";

/** Account › This phone: language (English / Español) and fingerprint or face unlock. Each shows only when its feature is on. */
export function DeviceSettingsCard() {
  const features = useFeatures();
  const lang = useLanguage();
  const [bio, setBio] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void biometricEnabled().then(setBio);
  }, []);
  if (!features.spanish && !features.biometric_unlock) return null;

  async function pickLanguage(next: "en" | "es") {
    setError("");
    setLanguage(next);
    await api("/me/language", { method: "PUT", body: JSON.stringify({ language: next }) }).catch(() => setError(next === "es" ? "Guardado en este teléfono. El servidor no respondió." : "Saved on this phone. The server didn't answer."));
  }
  async function toggleBio() {
    setError("");
    if (bio) {
      await setBiometricEnabled(false);
      setBio(false);
      return;
    }
    const can = await biometricAvailable();
    if (!can.ok) return setError(can.reason ?? "Not available.");
    // Ask once now (this is when the phone asks for the permission), so it's known to work before it's needed.
    if (!(await unlockWithBiometric("Confirm to turn on unlock"))) return setError("Not turned on. The fingerprint or face check didn't pass.");
    await setBiometricEnabled(true);
    setBio(true);
  }
  return (
    <View style={ui.card} testID="device-settings">
      {features.spanish ? (
        <>
          <Text style={ui.cardTitle}>Language</Text>
          <View style={[ui.row, { marginTop: 8 }]}>
            <Pressable onPress={() => void pickLanguage("en")} style={[ui.chip, lang === "en" && ui.chipOn]} testID="lang-en"><Text style={ui.chipText}>English</Text></Pressable>
            <Pressable onPress={() => void pickLanguage("es")} style={[ui.chip, lang === "es" && ui.chipOn]} testID="lang-es"><Text style={ui.chipText}>Español</Text></Pressable>
          </View>
        </>
      ) : null}
      {features.biometric_unlock ? (
        <Pressable onPress={() => void toggleBio()} style={{ marginTop: features.spanish ? 14 : 0 }} testID="biometric-toggle">
          <Text style={ui.cardTitle}>{bio ? "☑" : "☐"} Unlock with fingerprint or face</Text>
          <Text style={ui.hint}>Asks for your fingerprint or face when you open the app. Only on this phone.</Text>
        </Pressable>
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
