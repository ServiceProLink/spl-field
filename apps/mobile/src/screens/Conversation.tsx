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
import { displayPhone, zonedParts, zonedTimeToUtc } from "@serviceprolink/shared";
import { api, ApiError } from "../api";
import { confirmAction } from "../office/ui";
import { OptionPicker } from "../office/OptionPicker";
import { colors, fonts } from "../theme";
import { personName } from "./Inbox";

type Media = { url: string; contentType: string | null };
type ThreadMessage = {
  id: string;
  direction: "inbound" | "outbound" | "note";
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
  kind?: string;
  scheduleId?: string;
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
  archived?: boolean;
  timezone?: string;
  links?: { estimate: { number: string; url: string } | null; invoice: { number: string; url: string } | null; review: string | null };
  badges?: { optedOut: boolean; blocked: string | null; landline: boolean };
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

function tomorrowEightIso(timeZone: string): string {
  const parts = zonedParts(new Date(), timeZone);
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return zonedTimeToUtc({ year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 8, minute: 0, second: 0 }, timeZone).toISOString();
}

export function ConversationScreen({
  customerId,
  jobId,
  estimateId,
  backLabel,
  onBack,
  onOpenJob,
  onOpenCustomer,
  onChanged,
  onDeleted,
}: {
  customerId: string;
  jobId?: string;
  estimateId?: string;
  backLabel: string;
  onBack: () => void;
  onOpenJob?: (jobId: string) => void;
  onOpenCustomer?: (customerId: string) => void;
  /** Called after the thread is read or a text is sent, so the tab badge refreshes. */
  onChanged?: () => void;
  /** Called after the thread is deleted from SPL Field, so Inbox can refresh. */
  onDeleted?: () => void;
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
  const [composeMode, setComposeMode] = useState<"sms" | "note">("sms");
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
      if (composeMode === "note") {
        await api(`/customers/${customerId}/conversation/notes`, { method: "POST", body: JSON.stringify({ body: trimmed }) });
        setBody("");
        setNotice("Internal note saved. The customer was not texted.");
      } else {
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
      }
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : composeMode === "note" ? "Note didn't save." : "Text didn't send.");
    } finally {
      setBusy(false);
    }
  }

  async function scheduleTomorrow() {
    if (!body.trim() || !thread) return;
    setBusy(true);
    setError("");
    try {
      await api(`/customers/${customerId}/conversation/schedule`, { method: "POST", body: JSON.stringify({ body: body.trim(), scheduledFor: tomorrowEightIso(thread.timezone || "America/Chicago"), jobId: jobId ?? undefined, estimateId: estimateId ?? undefined }) });
      setBody("");
      setNotice("Text scheduled for tomorrow at 8:00 AM.");
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't schedule that text.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelScheduled(scheduleId: string) {
    try {
      await api(`/customers/${customerId}/conversation/scheduled/${scheduleId}/cancel`, { method: "POST", body: JSON.stringify({}) });
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't cancel that text.");
    }
  }

  async function markUnread() {
    try {
      await api(`/customers/${customerId}/conversation/unread`, { method: "POST", body: JSON.stringify({}) });
      onChanged?.();
      setNotice("Marked unread.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't mark that thread unread.");
    }
  }

  async function toggleArchive() {
    if (!thread) return;
    try {
      await api(`/customers/${customerId}/conversation/${thread.archived ? "unarchive" : "archive"}`, { method: "POST", body: JSON.stringify({}) });
      onChanged?.();
      onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't update archive.");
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

  async function deleteThread() {
    const name = thread ? personName(thread.customer) : "this customer";
    const ok = await confirmAction(
      "Delete this text thread?",
      `This removes the conversation with ${name} from the SPL Field Inbox only. The customer record, estimates, and jobs stay. Nothing is deleted in GoHighLevel.`,
      "Delete thread",
    );
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      await api(`/customers/${customerId}/conversation`, { method: "DELETE" });
      onChanged?.();
      if (onDeleted) onDeleted();
      else onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete that thread.");
    } finally {
      setBusy(false);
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
          <Pressable style={{ flex: 1, minWidth: 0 }} onPress={onOpenCustomer ? () => onOpenCustomer(thread.customer.id) : undefined} testID="conversation-customer-link">
            <Text style={styles.name} numberOfLines={1}>{name}</Text>
            <Text style={styles.meta} numberOfLines={1}>{thread.customer.phone && personName(thread.customer) !== displayPhone(thread.customer.phone) ? displayPhone(thread.customer.phone) : thread.customer.phone ? "" : "No phone on file"}</Text>
          </Pressable>
          {thread.customer.phone ? (
            <Pressable accessibilityLabel={`Call ${name}`} onPress={() => void Linking.openURL(`tel:${thread.customer.phone}`)} style={styles.iconButton} hitSlop={6}>
              <Ionicons name="call-outline" size={22} color={colors.accentText} />
            </Pressable>
          ) : null}
          <Pressable accessibilityLabel="Delete thread" onPress={() => void deleteThread()} disabled={busy} style={styles.iconButton} hitSlop={6} testID="conversation-delete-thread">
            <Ionicons name="trash-outline" size={20} color={colors.attention} />
          </Pressable>
        </View>
        <View style={{ marginTop: 6, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {thread.customer.smsOptedOut || thread.badges?.optedOut ? <Text style={styles.badgeStop} testID="conversation-badge-optout">Opted out · STOP</Text> : null}
          {thread.customer.phoneType !== "mobile" || thread.badges?.landline ? <Text style={styles.badgeWarn} testID="conversation-badge-landline">SMS blocked · landline</Text> : null}
          {thread.blocked && !thread.customer.smsOptedOut ? <Text style={styles.badgeWarn} testID="conversation-badge-blocked">{thread.blocked}</Text> : null}
          <Pressable onPress={() => void markUnread()} testID="conversation-mark-unread"><Text style={styles.headerAction}>Mark unread</Text></Pressable>
          <Pressable onPress={() => void toggleArchive()} testID="conversation-archive"><Text style={styles.headerAction}>{thread.archived ? "Unarchive" : "Archive"}</Text></Pressable>
        </View>
        {thread.jobs.length ? (
          <View style={{ marginTop: 6, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {thread.jobs.slice(0, 6).map((job) => (
              <Pressable key={job.id} onPress={onOpenJob ? () => onOpenJob(job.id) : undefined} style={[styles.jobPill, job.id === jobId && styles.jobPillOn]}>
                <Text style={styles.jobPillText} numberOfLines={1}>{job.number} · {job.title}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      <ScrollView ref={scroller} style={{ flex: 1 }} contentContainerStyle={styles.thread} keyboardShouldPersistTaps="handled" onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
        <Text style={styles.note}>{thread.note}</Text>
        {thread.messages.length === 0 ? <Text style={styles.empty}>No texts with {thread.customer.firstName || "this customer"} yet. Say hello below.</Text> : null}
        {thread.messages.map((message) => {
          const day = dayLabel(message.createdAt);
          const showDay = day !== lastDay;
          lastDay = day;
          const note = message.kind === "note" || message.direction === "note";
          const scheduled = message.kind === "scheduled";
          const mine = message.direction === "outbound";
          const text = message.body.trim();
          const failed = message.status === "failed" || message.status === "blocked";
          return (
            <View key={message.id}>
              {showDay ? <Text style={styles.day}>{day}</Text> : null}
              <View style={[styles.bubbleRow, note ? { alignSelf: "stretch", maxWidth: "100%" } : mine ? styles.rowMine : styles.rowTheirs]}>
                <View style={[styles.bubble, note ? styles.bubbleNote : scheduled ? styles.bubbleScheduled : mine ? (message.automated ? styles.bubbleAuto : styles.bubbleMine) : styles.bubbleTheirs]} testID={`msg-${message.id}`}>
                  {message.label ? <Text style={[styles.label, mine && !message.automated && !note && !scheduled && styles.labelOnMine]}>{message.label}</Text> : null}
                  {message.media.map((item) => (
                    <Pressable key={item.url} onPress={() => void Linking.openURL(item.url)}>
                      <Image source={{ uri: item.url }} style={styles.photo} resizeMode="cover" accessibilityLabel="Photo" />
                    </Pressable>
                  ))}
                  {text ? <Text style={[styles.body, mine && !message.automated && !note && !scheduled && styles.bodyMine]} selectable>{text}</Text> : null}
                  {scheduled && message.scheduleId && message.status === "queued" ? (
                    <Pressable onPress={() => void cancelScheduled(message.scheduleId!)} testID={`conversation-cancel-schedule-${message.scheduleId}`}>
                      <Text style={styles.cancelSchedule}>Cancel</Text>
                    </Pressable>
                  ) : null}
                </View>
                <Text style={[styles.stamp, mine && !note ? { textAlign: "right" } : null]}>
                  {[timeLabel(message.createdAt), mine || note ? message.senderName ?? null : null, mine || scheduled ? message.statusLabel : null, message.jobNumber, message.simulated ? "demo" : null].filter(Boolean).join(" · ")}
                </Text>
                {failed ? <Text style={styles.failedBadge} testID={`conversation-failed-${message.id}`}>Failed{message.error ? ` · ${message.error}` : message.statusLabel ? ` · ${message.statusLabel}` : ""}</Text> : null}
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
        <>
            <View style={styles.modeRow}>
              <Pressable onPress={() => setComposeMode("sms")} style={[styles.modeChip, composeMode === "sms" && styles.modeChipOn]} testID="conversation-mode-sms"><Text style={styles.modeChipText}>SMS</Text></Pressable>
              <Pressable onPress={() => setComposeMode("note")} style={[styles.modeChip, composeMode === "note" && styles.modeChipNote]} testID="conversation-mode-note"><Text style={styles.modeChipText}>Internal note</Text></Pressable>
              {composeMode === "sms" && thread.links?.estimate ? <Pressable onPress={() => setBody((current) => `${current.trim()} ${thread.links!.estimate!.url}`.trim())} testID="conversation-insert-estimate"><Text style={styles.headerAction}>Estimate link</Text></Pressable> : null}
              {composeMode === "sms" && thread.links?.invoice ? <Pressable onPress={() => setBody((current) => `${current.trim()} ${thread.links!.invoice!.url}`.trim())} testID="conversation-insert-invoice"><Text style={styles.headerAction}>Invoice link</Text></Pressable> : null}
              {composeMode === "sms" && thread.links?.review ? <Pressable onPress={() => setBody((current) => `${current.trim()} ${thread.links!.review!}`.trim())} testID="conversation-insert-review"><Text style={styles.headerAction}>Review link</Text></Pressable> : null}
            </View>
            {composeMode === "sms" && thread.aiSuggest ? (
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
              (thread.templates.length + (jobId ? 2 : 0)) > 4 ? (
                <OptionPicker
                  options={[
                    ...(jobId ? [{ id: "on_my_way", label: "On my way" }, { id: "job_complete", label: "Job finished" }] : []),
                    ...thread.templates.map((item) => ({ id: item.key, label: item.label })),
                  ]}
                  value={null}
                  onChange={(id) => {
                    if (!id) return;
                    if (id === "on_my_way") void sendJobTemplate("on_my_way", "On my way");
                    else if (id === "job_complete") void sendJobTemplate("job_complete", "Job finished");
                    else {
                      const picked = thread.templates.find((item) => item.key === id);
                      if (picked) setBody(picked.body);
                    }
                  }}
                  allowEmpty={false}
                  emptyLabel="Quick reply"
                  testID="conversation-quick"
                />
              ) : (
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
              )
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
              {composeMode === "sms" ? (
                <Pressable onPress={() => void addPhoto()} style={styles.iconButton} accessibilityLabel="Add photo" testID="conversation-photo" hitSlop={6}>
                  <Ionicons name="camera-outline" size={24} color={colors.accentText} />
                </Pressable>
              ) : null}
              <TextInput
                style={[styles.input, composeMode === "note" && { backgroundColor: "#fff6d8", borderColor: "#e6c56a" }]}
                value={body}
                onChangeText={setBody}
                placeholder={composeMode === "note" ? "Internal note. The customer will not see this." : `Text ${thread.customer.firstName || "customer"}`}
                placeholderTextColor={colors.muted}
                multiline
                maxLength={1500}
                testID="conversation-input"
              />
              {composeMode === "sms" ? (
                <Pressable onPress={() => void scheduleTomorrow()} disabled={busy || !body.trim()} style={styles.iconButton} accessibilityLabel="Schedule for tomorrow 8 AM" testID="conversation-schedule" hitSlop={6}>
                  <Ionicons name="time-outline" size={22} color={colors.accentText} />
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => void send(body)}
                disabled={busy || (!body.trim() && (composeMode === "note" || photos.length === 0))}
                style={[styles.sendButton, composeMode === "note" && { backgroundColor: "#e0b43a" }, (busy || (!body.trim() && (composeMode === "note" || photos.length === 0))) && { opacity: 0.4 }]}
                accessibilityLabel={composeMode === "note" ? "Save note" : "Send"}
                testID="conversation-send"
              >
                {busy ? <ActivityIndicator color={colors.onAccent} /> : <Ionicons name={composeMode === "note" ? "document-text" : "send"} size={20} color={colors.onAccent} />}
              </Pressable>
            </View>
        </>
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
  headerAction: { color: colors.accentText, fontFamily: fonts.semibold, fontSize: 12 },
  badgeStop: { backgroundColor: "#fde8e8", color: "#9b1c1c", fontFamily: fonts.bold, fontSize: 11, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, overflow: "hidden" },
  badgeWarn: { backgroundColor: "#fff4d6", color: "#8a5a00", fontFamily: fonts.bold, fontSize: 11, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, overflow: "hidden" },
  bubbleNote: { backgroundColor: "#fff6d8", borderWidth: 1, borderColor: "#e6c56a", borderBottomLeftRadius: 4 },
  bubbleScheduled: { backgroundColor: colors.panel, borderWidth: 1, borderStyle: "dashed", borderColor: colors.accent, borderBottomRightRadius: 4 },
  cancelSchedule: { marginTop: 6, color: colors.attention, fontFamily: fonts.bold, fontSize: 12 },
  failedBadge: { marginTop: 2, color: "#9b1c1c", fontFamily: fonts.bold, fontSize: 11 },
  modeRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingVertical: 6 },
  modeChip: { borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: colors.paper },
  modeChipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  modeChipNote: { backgroundColor: "#f3d56b", borderColor: "#e0b43a" },
  modeChipText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.ink },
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
