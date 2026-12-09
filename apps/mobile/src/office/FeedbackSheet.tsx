import { Ionicons } from "@expo/vector-icons";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as ImagePicker from "expo-image-picker";
import * as Updates from "expo-updates";
import { useEffect, useState } from "react";
import { Image, Modal, Platform, Pressable, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { api } from "../api";
import { KeyboardScrollView } from "./KeyboardScroll";
import { ui } from "./ui";
import { colors, fonts } from "../theme";

/**
 * In-app "Send feedback" (Dec 9 2026). Opened from More / Account and from the + sheet.
 * Saves the note, category and an optional screenshot/photo with the screen, the signed-in person and role, app version,
 * OTA update id, device model, OS and time. Nothing is texted or emailed.
 */
type Category = "bug" | "idea" | "question";
const CATEGORIES: { key: Category; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: "bug", label: "Bug", icon: "bug-outline" },
  { key: "idea", label: "Idea", icon: "bulb-outline" },
  { key: "question", label: "Question", icon: "help-circle-outline" },
];

const SCREEN_LABEL: Record<string, string> = {
  home: "Home", jobs: "Jobs", job: "Job", schedule: "Schedule", inbox: "Inbox", conversation: "Inbox conversation", pipeline: "Pipeline", estimates: "Estimates", estimate: "Estimate",
  more: "More", account: "Account", alerts: "Alerts", timeClock: "Time clock", issues: "Photo issues", customers: "Customers", customer: "Customer", invoices: "Invoices",
  invoice: "Invoice", create: "New job / estimate", team: "Team", priceBook: "Price book", companySettings: "Company settings", ask: "Ask SPL",
};

export function screenLabel(routeName: string): string {
  return SCREEN_LABEL[routeName] ?? routeName.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
}

function deviceInfo() {
  const appVersion = Constants.expoConfig?.version ?? "1.0.0";
  let updateId: string | null = null;
  try {
    updateId = Updates.updateId ?? (Updates.isEmbeddedLaunch ? "embedded" : null);
  } catch {
    updateId = null;
  }
  const model = [Device.manufacturer, Device.modelName].filter(Boolean).join(" ") || (Platform.OS === "web" ? "Web browser" : null);
  const os = [Device.osName ?? Platform.OS, Device.osVersion].filter(Boolean).join(" ");
  return { appVersion, updateId, deviceModel: model, os };
}

export function FeedbackSheet({ visible, screen, source, me, onClose }: { visible: boolean; screen: string; source: string; me: { name: string; role: string } | null; onClose: () => void }) {
  const [category, setCategory] = useState<Category>("bug");
  const [note, setNote] = useState("");
  const [shot, setShot] = useState<{ uri: string; base64: string; contentType: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    if (visible) {
      setCategory("bug");
      setNote("");
      setShot(null);
      setError("");
      setDone("");
    }
  }, [visible]);

  async function attach() {
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) return setError("Allow photo access to attach a screenshot.");
      const result = await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.6, mediaTypes: ["images"] });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      const dataUrl = asset.base64?.startsWith("data:") ? asset.base64 : "";
      const base64 = dataUrl ? dataUrl.split(",")[1] ?? "" : asset.base64 ?? "";
      if (!base64) return setError("That image couldn't be read.");
      const contentType = asset.mimeType || (dataUrl ? dataUrl.slice(5, dataUrl.indexOf(";")) : "") || "image/jpeg";
      setShot({ uri: asset.uri, base64, contentType });
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That image couldn't be added.");
    }
  }

  async function send() {
    if (note.trim().length < 3) return setError("Tell us what's going on first.");
    setBusy(true);
    setError("");
    try {
      const info = deviceInfo();
      const result = await api<{ confirmation: string }>("/feedback", {
        method: "POST",
        body: JSON.stringify({
          message: note.trim(),
          category,
          route: screen,
          page: screen,
          source,
          appVersion: info.appVersion,
          updateId: info.updateId,
          deviceModel: info.deviceModel,
          os: info.os,
          screenshot: shot ? { contentType: shot.contentType, dataBase64: shot.base64 } : undefined,
        }),
      });
      setDone(result.confirmation || "Thanks! Your feedback was sent.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't send. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const info = deviceInfo();

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1, backgroundColor: colors.paper }}>
        <KeyboardScrollView style={{ flex: 1 }} contentContainerStyle={[ui.pad, { paddingBottom: 24 }]} keyboardShouldPersistTaps="handled" testID="feedback-form">
          <Pressable onPress={onClose} testID="feedback-back"><Text style={ui.back}>‹ {done ? "Close" : "Cancel"}</Text></Pressable>
          <Text style={ui.title}>Send feedback</Text>
          {done ? (
            <View style={[ui.card, { marginTop: 16 }]} testID="feedback-done">
              <View style={ui.row}><Ionicons name="checkmark-circle" size={28} color={colors.complete} /><Text style={[ui.cardTitle, { flex: 1 }]}>Feedback sent</Text></View>
              <Text style={[ui.body, { marginTop: 8 }]}>{done}</Text>
              <Pressable onPress={onClose} style={ui.primary} testID="feedback-close"><Text style={ui.primaryText}>Done</Text></Pressable>
            </View>
          ) : (
            <>
              <Text style={ui.meta}>Tell us about a bug, an idea or a question. We attach the screen you're on and your app details so it can be fixed.</Text>
              <Text style={ui.section}>What kind?</Text>
              <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
                {CATEGORIES.map((item) => {
                  const on = category === item.key;
                  return (
                    <Pressable key={item.key} onPress={() => setCategory(item.key)} accessibilityRole="button" accessibilityState={{ selected: on }} testID={`feedback-category-${item.key}`}
                      style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 12, borderRadius: 10, borderWidth: on ? 2 : 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.tint : colors.panel }}>
                      <Ionicons name={item.icon} size={18} color={colors.ink} />
                      <Text style={{ fontFamily: fonts.bold, color: colors.ink }}>{item.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={ui.section}>Your note</Text>
              <TextInput value={note} onChangeText={setNote} multiline placeholder="What happened, or what would you like?" style={[ui.input, { minHeight: 110, textAlignVertical: "top" }]} maxLength={2000} testID="feedback-note" />

              <Text style={ui.section}>Screenshot (optional)</Text>
              {shot ? (
                <View style={{ marginTop: 8 }}>
                  <Image source={{ uri: shot.uri }} style={{ width: 140, height: 240, borderRadius: 8, backgroundColor: colors.line }} resizeMode="contain" />
                  <Pressable onPress={() => setShot(null)}><Text style={[ui.link, { marginTop: 6 }]}>Remove</Text></Pressable>
                </View>
              ) : (
                <Pressable onPress={() => void attach()} style={[ui.secondary, { alignSelf: "flex-start", paddingHorizontal: 16 }]} testID="feedback-attach">
                  <Text style={ui.secondaryText}>Attach a screenshot or photo</Text>
                </Pressable>
              )}

              <Text style={ui.section}>Included automatically</Text>
              <View style={[ui.card]}>
                <Text style={ui.hint}>Screen: {screen}</Text>
                {me ? <Text style={ui.hint}>From: {me.name} ({me.role})</Text> : null}
                <Text style={ui.hint}>App {info.appVersion}{info.updateId ? ` · update ${info.updateId.slice(0, 8)}` : ""}</Text>
                <Text style={ui.hint}>{[info.deviceModel, info.os].filter(Boolean).join(" · ")}</Text>
              </View>
              {error ? <Text style={ui.error} testID="feedback-error">{error}</Text> : null}
            </>
          )}
        </KeyboardScrollView>
        {!done ? (
          <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.panel }}>
            <Pressable disabled={busy} onPress={() => void send()} style={[ui.primary, { marginTop: 0 }, busy && ui.disabled]} testID="feedback-send">
              <Text style={ui.primaryText}>{busy ? "Sending…" : "Send feedback"}</Text>
            </Pressable>
          </View>
        ) : null}
      </SystemSafeArea>
    </Modal>
  );
}
