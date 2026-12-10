/**
 * One customer's text thread (Dec 8 2026, modeled on Housecall Pro's customer chat).
 * Bubbles: the customer on the left, the business on the right (automatic texts such as estimate sent, on my way,
 * reminders, invoices and receipts are labeled). Quick replies, photos (MMS), and on the demo a "Simulate customer
 * reply" button that runs the real inbound path, including the push alert.
 */
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Keyboard, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { displayPhone } from "@serviceprolink/shared";
import { api, ApiError } from "../api";
import { confirmAction } from "../office/ui";
import { colors, fonts } from "../theme";
import { personName } from "./Inbox";

type Media = { url: string; contentType: string | null };
type ThreadMessage = {
  id: string;
  direction: "inbound" | "outbound";
  body: string;
  media: Media[];
  createdAt: string;
  status: string;
  statusLabel: string;
  automated: boolean;
  label: string | null;
  senderName: string | null;
  jobId: string | null;
  jobNumber: string | null;
  error: string | null;
  simulated: boolean;
};
type Thread = {
  customer: { id: string; firstName: string; lastName: string; phone: string | null; smsOptedOut: boolean; phoneType: string };
  messages: ThreadMessage[];
  jobs: { id: string; number: string; title: string; status: string }[];
  templates: { key: string; label: string; body: string }[];
  canSend: boolean;
  blocked: string | null;
  demo: boolean;
  canSimulateReply: boolean;
  /** Present when the server has the AI suggest feature. */
  aiSuggest?: boolean;
  note: string;
};
type Suggestion = { id: string; label: string; text: string };
type Photo = { uri: string; base64: string; contentType: string };

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (d.getTime() >= start) return "Today";
  if (d.getTime() >= start - 86_400_000) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function ConversationScreen({
  customerId,
  jobId,
  estimateId,
  backLabel,
  onBack,
  onOpenJob,
  onChanged,
}: {
  customerId: string;
  jobId?: string;
  estimateId?: string;
  backLabel: string;
  onBack: () => void;
  onOpenJob?: (jobId: string) => void;
  /** Called after the thread is read or a text is sent, so the tab badge refreshes. */
  onChanged?: () => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [body, setBody] = useState("");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [keyboardPad, setKeyboardPad] = useState(0);
  // "AI suggest": three reply options. Tapping one only fills the box; nothing is ever sent from here.
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState("");
  const [showQuick, setShowQuick] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const scroller = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const container = useRef<any>(null);
  const lastCount = useRef(0);

  const load = useCallback(async (quiet = false) => {
    try {
      const data = await api<Thread>(`/customers/${customerId}/conversation`);
      setThread(data);
      setError("");
      if (data.messages.length !== lastCount.current) {
        lastCount.current = data.messages.length;
        setTimeout(() => scroller.current?.scrollToEnd({ animated: quiet }), 50);
        onChanged?.();
      }
    } catch (err) {
      if (!quiet) setError(err instanceof ApiError && err.status === 0 ? "You're offline. Texts load when you're back online." : err instanceof Error ? err.message : "Messages didn't load.");
    }
  }, [customerId, onChanged]);

  useEffect(() => {
    lastCount.current = 0;
    void load();
    const poll = setInterval(() => void load(true), 8_000);
    return () => clearInterval(poll);
  }, [load]);

  // Keep the composer above the keyboard (works whether or not Android resizes the window under edge-to-edge).
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", (event) => {
      container.current?.measureInWindow((_x: number, y: number, _w: number, h: number) => {
        setKeyboardPad(Math.max(0, Math.round(y + h - event.endCoordinates.screenY)));
        setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 50);
      });
    });
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardPad(0));
    return () => { show.remove(); hide.remove(); };
  }, []);

  async function addPhoto() {
    if (photos.length >= 3) { setError("Up to 3 photos per text."); return; }
    const pick = async (camera: boolean) => {
      const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) { setError(camera ? "Camera permission is off for SPL Field." : "Photo access is off for SPL Field."); return; }
      const result = camera
        ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.45, allowsEditing: false })
        : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.45, mediaTypes: ["images"] });
      const asset = result.canceled ? null : result.assets?.[0];
      if (asset?.base64) setPhotos((list) => [...list, { uri: asset.uri, base64: asset.base64!, contentType: asset.mimeType || "image/jpeg" }].slice(0, 3));
    };
    if (Platform.OS === "web") return pick(false);
    Alert.alert("Add a photo", undefined, [
      { text: "Take photo", onPress: () => void pick(true) },
      { text: "Choose from library", onPress: () => void pick(false) },
      { text: "Cancel", style: "cancel" },
    ]);
  }

  async function send(text: string, templateKey?: string) {
    const trimmed = text.trim();
    if (!trimmed && photos.length === 0) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/customers/${customerId}/conversation/messages`, {
        method: "POST",
        body: JSON.stringify({
          body: trimmed,
          templateKey,
          jobId: jobId ?? undefined,
          estimateId: estimateId ?? undefined,
          media: photos.map((photo) => ({ contentType: photo.contentType, dataBase64: photo.base64 })),
        }),
      });
      setBody("");
      setPhotos([]);
      if (thread?.demo) setNotice("Demo: saved to the thread. Nothing was sent to a real phone.");
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Text didn't send.");
    } finally {
      setBusy(false);
    }
  }

  /** Job "On my way" / "Finished" keep using the job text path (it also marks the job en route and logs the time). */
  async function sendJobTemplate(templateKey: "on_my_way" | "job_complete", label: string) {
    if (!jobId) return;
    const ok = await confirmAction(label, `Text ${thread ? personName(thread.customer) : "the customer"} the "${label}" message?`, "Send");
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      await api(`/jobs/${jobId}/messages`, { method: "POST", body: JSON.stringify({ templateKey, eta: "20 minutes" }) });
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Text didn't send.");
    } finally {
      setBusy(false);
    }
  }

  async function suggest() {
    if (suggesting) return;
    setSuggesting(true);
    setSuggestError("");
    setSuggestions([]);
    try {
      const result = await api<{ suggestions: Suggestion[] }>(`/customers/${customerId}/conversation/suggest`, {
        method: "POST",
        body: JSON.stringify({ jobId: jobId ?? undefined, estimateId: estimateId ?? undefined }),
      });
      setSuggestions(result.suggestions);
      setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 50);
    } catch (err) {
      setSuggestions(null);
      setSuggestError(
        err instanceof ApiError && err.status === 0
          ? "You're offline. Try again when you're back online."
          : err instanceof ApiError && (err.status === 429 || err.status === 409 || err.status === 403)
            ? err.message
            : "Couldn't come up with replies just now. Try again, or use a quick text.",
      );
    } finally {
      setSuggesting(false);
    }
  }

  function chooseSuggestion(item: Suggestion) {
    setBody(item.text);
    setSuggestions(null);
    setSuggestError("");
    setNotice("");
  }

  async function simulate() {
    setError("");
    try {
      const result = await api<{ scheduled: boolean; delaySeconds: number }>(`/customers/${customerId}/conversation/simulate-reply`, { method: "POST", body: JSON.stringify({ delaySeconds: 10 }) });
      setNotice(result.scheduled ? `Demo: the customer "replies" in ${result.delaySeconds} seconds. Lock your phone or switch apps to see the push notification.` : "Demo reply added.");
      if (!result.scheduled) await load(true);
      else setTimeout(() => void load(true), (result.delaySeconds + 2) * 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't simulate a reply.");
    }
  }

  if (!thread) {
    return (
      <View style={{ flex: 1, padding: 16 }}>
        <Pressable onPress={onBack}><Text style={styles.back}>‹ {backLabel}</Text></Pressable>
        {error ? <Text style={styles.error}>{error}</Text> : <ActivityIndicator style={{ marginTop: 24 }} color={colors.accent} />}
      </View>
    );
  }

  const name = personName(thread.customer);
  let lastDay = "";
  return (
    <View style={{ flex: 1 }} ref={container} collapsable={false} testID="conversation-screen">
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ {backLabel}</Text></Pressable>
        <View style={styles.headerRow}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.name} numberOfLines={1}>{name}</Text>
            <Text style={styles.meta} numberOfLines={1}>{thread.customer.phone ? displayPhone(thread.customer.phone) : "No phone on file"}{thread.customer.smsOptedOut ? " · opted out" : ""}</Text>
          </View>
          {thread.customer.phone ? (
            <Pressable accessibilityLabel={`Call ${name}`} onPress={() => void Linking.openURL(`tel:${thread.customer.phone}`)} style={styles.iconButton} hitSlop={6}>
              <Ionicons name="call-outline" size={22} color={colors.accentText} />
            </Pressable>
          ) : null}
        </View>
        {thread.jobs.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }} contentContainerStyle={{ gap: 6 }}>
            {thread.jobs.slice(0, 6).map((job) => (
              <Pressable key={job.id} onPress={onOpenJob ? () => onOpenJob(job.id) : undefined} style={[styles.jobPill, job.id === jobId && styles.jobPillOn]}>
                <Text style={styles.jobPillText} numberOfLines={1}>{job.number} · {job.title}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
      </View>

      <ScrollView ref={scroller} style={{ flex: 1 }} contentContainerStyle={styles.thread} keyboardShouldPersistTaps="handled" onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
        <Text style={styles.note}>{thread.note}</Text>
        {thread.messages.length === 0 ? <Text style={styles.empty}>No texts with {thread.customer.firstName || "this customer"} yet. Say hello below.</Text> : null}
        {thread.messages.map((message) => {
          const day = dayLabel(message.createdAt);
          const showDay = day !== lastDay;
          lastDay = day;
          const mine = message.direction === "outbound";
          const text = message.body.trim();
          return (
            <View key={message.id}>
              {showDay ? <Text style={styles.day}>{day}</Text> : null}
              <View style={[styles.bubbleRow, mine ? styles.rowMine : styles.rowTheirs]}>
                <View style={[styles.bubble, mine ? (message.automated ? styles.bubbleAuto : styles.bubbleMine) : styles.bubbleTheirs]} testID={`msg-${message.id}`}>
                  {message.label ? <Text style={[styles.label, mine && !message.automated && styles.labelOnMine]}>{message.label}</Text> : null}
                  {message.media.map((item) => (
                    <Pressable key={item.url} onPress={() => void Linking.openURL(item.url)}>
                      <Image source={{ uri: item.url }} style={styles.photo} resizeMode="cover" accessibilityLabel="Photo" />
                    </Pressable>
                  ))}
                  {text ? <Text style={[styles.body, mine && !message.automated && styles.bodyMine]} selectable>{text}</Text> : null}
                </View>
                <Text style={[styles.stamp, mine ? { textAlign: "right" } : null]}>
                  {[timeLabel(message.createdAt), mine ? message.senderName ?? null : null, mine ? message.statusLabel : null, message.jobNumber, message.simulated ? "demo" : null].filter(Boolean).join(" · ")}
                  {message.error && message.status !== "sent" && !thread.demo ? ` · ${message.error}` : ""}
                </Text>
              </View>
            </View>
          );
        })}
      </ScrollView>

      <View style={styles.composer}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
        {thread.blocked ? <Text style={styles.error}>{thread.blocked}</Text> : null}
        {thread.canSimulateReply ? (
          <Pressable onPress={() => void simulate()} style={styles.simulate} testID="conversation-simulate">
            <Ionicons name="flask-outline" size={16} color={colors.accentText} />
            <Text style={styles.simulateText}>Simulate customer reply (demo)</Text>
          </Pressable>
        ) : null}
        {thread.canSend ? (
          <>
            {thread.aiSuggest ? (
              <View style={styles.aiRow}>
                <Pressable onPress={() => void suggest()} disabled={suggesting} style={[styles.aiButton, suggesting && { opacity: 0.6 }]} accessibilityLabel="AI suggest" testID="conversation-ai-suggest">
                  {suggesting ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Ionicons name="sparkles" size={16} color={colors.onAccent} />}
                  <Text style={styles.aiButtonText}>{suggesting ? "Writing options…" : "AI suggest"}</Text>
                </Pressable>
                <Pressable onPress={() => setShowQuick((on) => !on)} style={styles.quickToggle} accessibilityLabel="Quick texts" testID="conversation-quick-toggle" hitSlop={6}>
                  <Ionicons name="flash-outline" size={14} color={colors.accentText} />
                  <Text style={styles.quickToggleText}>Quick texts</Text>
                  <Ionicons name={showQuick ? "chevron-up" : "chevron-down"} size={14} color={colors.accentText} />
                </Pressable>
              </View>
            ) : null}
            {suggestions ? (
              <View style={styles.aiPanel} testID="conversation-ai-panel">
                <View style={styles.aiPanelHead}>
                  <Text style={styles.aiPanelTitle}>{suggesting ? "Writing options…" : "Tap one to edit it. Nothing sends until you tap Send."}</Text>
                  <Pressable onPress={() => { setSuggestions(null); setSuggestError(""); }} accessibilityLabel="Close suggestions" hitSlop={8}><Ionicons name="close" size={18} color={colors.muted} /></Pressable>
                </View>
                {suggesting ? <ActivityIndicator color={colors.accent} style={{ marginVertical: 10 }} /> : null}
                <ScrollView style={{ maxHeight: 250 }} nestedScrollEnabled keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6 }}>
                {suggestions.map((item) => (
                  <Pressable key={item.id} onPress={() => chooseSuggestion(item)} style={styles.aiOption} testID={`ai-suggestion-${item.id}`} accessibilityLabel={`Use suggestion: ${item.label}`}>
                    <Text style={styles.aiOptionLabel}>{item.label}</Text>
                    <Text style={styles.aiOptionText}>{item.text}</Text>
                  </Pressable>
                ))}
                </ScrollView>
                {!suggesting && suggestions.length ? (
                  <Pressable onPress={() => void suggest()} style={styles.aiRetry} testID="ai-try-again"><Ionicons name="refresh" size={14} color={colors.accentText} /><Text style={styles.aiRetryText}>Try again</Text></Pressable>
                ) : null}
              </View>
            ) : null}
            {suggestError ? (
              <View style={styles.aiPanel}>
                <Text style={styles.error}>{suggestError}</Text>
                <Pressable onPress={() => void suggest()} style={styles.aiRetry} testID="ai-try-again"><Ionicons name="refresh" size={14} color={colors.accentText} /><Text style={styles.aiRetryText}>Try again</Text></Pressable>
              </View>
            ) : null}
            {showQuick || !thread.aiSuggest ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6, paddingVertical: 6 }}>
              {jobId ? (
                <>
                  <Pressable style={[styles.quick, styles.quickJob]} disabled={busy} onPress={() => void sendJobTemplate("on_my_way", "On my way")}><Text style={styles.quickText}>On my way</Text></Pressable>
                  <Pressable style={[styles.quick, styles.quickJob]} disabled={busy} onPress={() => void sendJobTemplate("job_complete", "Job finished")}><Text style={styles.quickText}>Job finished</Text></Pressable>
                </>
              ) : null}
              {thread.templates.map((item) => (
                <Pressable key={item.key} style={styles.quick} onPress={() => setBody(item.body)} testID={`quick-${item.key}`}>
                  <Text style={styles.quickText} numberOfLines={1}>{item.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
            ) : null}
            {photos.length ? (
              <View style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
                {photos.map((photo, index) => (
                  <Pressable key={photo.uri} onPress={() => setPhotos((list) => list.filter((_, i) => i !== index))} accessibilityLabel="Remove photo">
                    <Image source={{ uri: photo.uri }} style={styles.thumb} />
                    <View style={styles.thumbX}><Ionicons name="close" size={12} color={colors.white} /></View>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <View style={styles.inputRow}>
              <Pressable onPress={() => void addPhoto()} style={styles.iconButton} accessibilityLabel="Add photo" testID="conversation-photo" hitSlop={6}>
                <Ionicons name="camera-outline" size={24} color={colors.accentText} />
              </Pressable>
              <TextInput
                style={styles.input}
                value={body}
                onChangeText={setBody}
                placeholder={`Text ${thread.customer.firstName || "customer"}`}
                placeholderTextColor={colors.muted}
                multiline
                maxLength={1500}
                testID="conversation-input"
              />
              <Pressable
                onPress={() => void send(body)}
                disabled={busy || (!body.trim() && photos.length === 0)}
                style={[styles.sendButton, (busy || (!body.trim() && photos.length === 0)) && { opacity: 0.4 }]}
                accessibilityLabel="Send"
                testID="conversation-send"
              >
                {busy ? <ActivityIndicator color={colors.onAccent} /> : <Ionicons name="send" size={20} color={colors.onAccent} />}
              </Pressable>
            </View>
          </>
        ) : null}
      </View>
      {keyboardPad ? <View style={{ height: keyboardPad }} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.line, backgroundColor: colors.panel },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  back: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16, paddingVertical: 2 },
  name: { fontSize: 22, fontFamily: fonts.display, color: colors.ink },
  meta: { color: colors.muted, fontFamily: fonts.body, fontSize: 13 },
  iconButton: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: colors.tint },
  jobPill: { borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, maxWidth: 220 },
  jobPillOn: { borderColor: colors.accent, backgroundColor: colors.tint },
  jobPillText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.ink },
  thread: { padding: 12, paddingBottom: 16, gap: 2 },
  note: { color: colors.muted, fontFamily: fonts.body, fontSize: 12, textAlign: "center", marginBottom: 8 },
  empty: { color: colors.muted, fontFamily: fonts.body, textAlign: "center", marginTop: 24 },
  day: { alignSelf: "center", color: colors.muted, fontFamily: fonts.semibold, fontSize: 12, marginVertical: 10 },
  bubbleRow: { marginVertical: 3, maxWidth: "84%" },
  rowMine: { alignSelf: "flex-end" },
  rowTheirs: { alignSelf: "flex-start" },
  bubble: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 },
  bubbleMine: { backgroundColor: colors.navy, borderBottomRightRadius: 4 },
  bubbleAuto: { backgroundColor: colors.tint, borderWidth: 1, borderColor: "#f5c9a3", borderBottomRightRadius: 4 },
  bubbleTheirs: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderBottomLeftRadius: 4 },
  label: { fontFamily: fonts.bold, fontSize: 11, color: colors.accentText, marginBottom: 2, textTransform: "uppercase", letterSpacing: 0.4 },
  labelOnMine: { color: colors.accent },
  body: { color: colors.ink, fontFamily: fonts.body, fontSize: 16, lineHeight: 21 },
  bodyMine: { color: colors.white },
  photo: { width: 200, height: 200, borderRadius: 10, marginBottom: 6, backgroundColor: colors.line },
  stamp: { color: colors.muted, fontFamily: fonts.body, fontSize: 11, marginTop: 2, marginHorizontal: 4 },
  composer: { borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.panel, paddingHorizontal: 10, paddingTop: 4, paddingBottom: 8 },
  simulate: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", borderWidth: 1, borderStyle: "dashed", borderColor: colors.accent, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, marginTop: 6 },
  simulateText: { color: colors.accentText, fontFamily: fonts.semibold, fontSize: 13 },
  aiRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 6, gap: 8 },
  aiButton: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.accent, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  aiButtonText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 14 },
  quickToggle: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 6 },
  quickToggleText: { color: colors.accentText, fontFamily: fonts.semibold, fontSize: 13 },
  aiPanel: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper, borderRadius: 12, padding: 10, marginBottom: 6, gap: 6 },
  aiPanelHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  aiPanelTitle: { flex: 1, color: colors.muted, fontFamily: fonts.body, fontSize: 12 },
  aiOption: { borderWidth: 1, borderColor: colors.accent, backgroundColor: colors.white, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  aiOptionLabel: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 2 },
  aiOptionText: { color: colors.ink, fontFamily: fonts.body, fontSize: 15, lineHeight: 20 },
  aiRetry: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", paddingVertical: 4 },
  aiRetryText: { color: colors.accentText, fontFamily: fonts.semibold, fontSize: 13 },
  quick: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  quickJob: { borderColor: colors.accent, backgroundColor: colors.tint },
  quickText: { color: colors.ink, fontFamily: fonts.semibold, fontSize: 13 },
  inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, minHeight: 42, maxHeight: 120, borderWidth: 1, borderColor: colors.line, borderRadius: 20, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10, fontFamily: fonts.body, fontSize: 16, color: colors.ink, backgroundColor: colors.white },
  sendButton: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  thumb: { width: 56, height: 56, borderRadius: 8 },
  thumbX: { position: "absolute", top: -4, right: -4, width: 18, height: 18, borderRadius: 9, backgroundColor: colors.ink, alignItems: "center", justifyContent: "center" },
  error: { color: colors.attention, fontFamily: fonts.body, marginTop: 4 },
  notice: { color: colors.complete, fontFamily: fonts.body, marginTop: 4 },
});
