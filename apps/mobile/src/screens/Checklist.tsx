import AsyncStorage from "@react-native-async-storage/async-storage";
import { ChecklistPdfButton } from "../office/Round2Cards";
import { photoCategoryForStep } from "@serviceprolink/shared";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, localCacheWriter, ApiError } from "../api";
import { queue, runOrQueue } from "../offline";
import { colors, fonts } from "../theme";
import { KeyboardScrollView } from "../office/KeyboardScroll";

type Step = {
  id: string;
  position: number;
  key: string;
  label: string;
  instructions: string;
  requirePhoto: boolean;
  requireReading: boolean;
  readingLabel: string | null;
  readingUnit: string | null;
  completed: boolean;
  reading: string | null;
  note: string | null;
  photoCount: number;
  // HCP-style item types (Dec 9 2026). Older servers don't send these; treat as a plain checkbox.
  type?: "check" | "text" | "pass_fail" | "single" | "multi" | "photo";
  required?: boolean;
  options?: string[];
  section?: string | null;
  value?: string | string[] | null;
  done?: boolean;
};
const PASS_FAIL = [["pass", "Pass"], ["flag", "Flag"], ["fail", "Fail"]] as const;

type JobPayload = {
  job: {
    id: string;
    number: string;
    status: string;
    checklistRequired?: boolean;
    checklistItems: Step[];
  };
};

export function ChecklistScreen({ jobId, onBack, onQueued }: { jobId: string; onBack: () => void; onQueued: () => void }) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [reading, setReading] = useState("");
  const [note, setNote] = useState("");
  const [answer, setAnswer] = useState<string | string[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [required, setRequired] = useState(true);

  async function load() {
    const saveCache = await localCacheWriter();
    try {
      const data = await api<JobPayload>(`/jobs/${jobId}`);
      setSteps(data.job.checklistItems);
      setStatus(data.job.status);
      setRequired(data.job.checklistRequired !== false);
      await saveCache(`spl.cache.job.${jobId}`, JSON.stringify(data.job));
      setError("");
    } catch (err) {
      const cached = await AsyncStorage.getItem(`spl.cache.job.${jobId}`);
      if (cached) {
        const job = JSON.parse(cached) as JobPayload["job"];
        if (job.checklistItems) setSteps(job.checklistItems);
      }
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Checklist changes will wait on this phone." : err instanceof Error ? err.message : "Checklist didn't load.");
    }
  }

  useEffect(() => {
    void load();
  }, [jobId]);

  function select(step: Step) {
    setOpenId(step.id);
    setReading(step.reading ?? "");
    setNote(step.note ?? "");
    setAnswer(step.value ?? null);
    setNotice("");
    setError("");
  }

  async function capture(step: Step, source: "camera" | "library") {
    setBusy(true);
    setError("");
    try {
      // Android uses the system photo picker for the library (no storage/media permission, per Google Play's photo policy).
      const permission =
        source === "camera"
          ? await ImagePicker.requestCameraPermissionsAsync()
          : Platform.OS === "android"
            ? { granted: true }
            : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError(source === "camera" ? "Camera permission is off. Choose a photo from the library instead." : "Photo library permission is off.");
        return;
      }
      const result =
        source === "camera"
          ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.4, allowsEditing: false })
          : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.4, mediaTypes: ["images"] });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      if (!asset.base64) {
        setError("That photo didn't include image data. Try again.");
        return;
      }
      const contentType = asset.mimeType || "image/jpeg";
      const outcome = await runOrQueue(
        {
          kind: "photo",
          jobId,
          checklistItemId: step.id,
          category: photoCategoryForStep(step.key),
          contentType,
          dataBase64: asset.base64,
        },
        () =>
          api(`/jobs/${jobId}/photos`, {
            method: "POST",
            body: JSON.stringify({
              contentType,
              dataBase64: asset.base64,
              checklistItemId: step.id,
              category: photoCategoryForStep(step.key),
            }),
          }).then(() => undefined),
      );
      if (outcome === "queued") {
        setSteps((current) => current.map((item) => (item.id === step.id ? { ...item, photoCount: item.photoCount + 1 } : item)));
        setNotice("Photo saved on this phone. It uploads when the connection is back.");
        onQueued();
      } else {
        setNotice("Photo attached.");
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Photo didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function complete(step: Step) {
    if (status === "complete") {
      setError("This job is already complete.");
      return;
    }
    if (step.requireReading && !reading.trim()) {
      setError("Enter the reading before completing this step.");
      return;
    }
    const type = step.type ?? "check";
    if ((step.requirePhoto || type === "photo") && step.photoCount < 1) {
      setError("Add a photo before completing this step.");
      return;
    }
    const hasAnswer = Array.isArray(answer) ? answer.length > 0 : typeof answer === "string" && answer.trim().length > 0;
    if ((type === "text" || type === "pass_fail" || type === "single" || type === "multi") && !hasAnswer) {
      setError(type === "text" ? "Type an answer first." : "Pick an answer first.");
      return;
    }
    const value = type === "check" || type === "photo" ? undefined : typeof answer === "string" ? answer.trim() : answer;
    setBusy(true);
    setError("");
    const action = {
      kind: "checklist" as const,
      jobId,
      itemId: step.id,
      completed: true,
      reading: reading.trim() || null,
      note: note.trim() || null,
      ...(value !== undefined ? { value } : {}),
    };
    try {
      const waiting = await queue.count();
      if (waiting > 0 && step.requirePhoto) {
        await queue.enqueue(action);
        setNotice("Step saved behind the photo already waiting on this phone.");
        onQueued();
        setSteps((current) => current.map((item) => (item.id === step.id ? { ...item, completed: true, reading: reading.trim() || null } : item)));
        return;
      }
      const outcome = await runOrQueue(action, () =>
        api(`/jobs/${jobId}/checklist/${step.id}`, {
          method: "POST",
          body: JSON.stringify({ completed: true, reading: reading.trim() || null, note: note.trim() || null, ...(value !== undefined ? { value } : {}) }),
        }).then(() => undefined),
      );
      if (outcome === "queued") {
        setSteps((current) => current.map((item) => (item.id === step.id ? { ...item, completed: true, reading: reading.trim() || null } : item)));
        setNotice("Step saved on this phone.");
        onQueued();
      } else {
        setNotice(`${step.label} is done.`);
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That step didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const done = steps.filter((step) => step.done ?? step.completed).length;
  const requiredLeft = steps.filter((step) => step.required !== false && !(step.done ?? step.completed)).length;

  return (
    <KeyboardScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.pad}>
      <Pressable onPress={onBack}>
        <Text style={styles.back}>‹ Job</Text>
      </Pressable>
      <Text style={styles.title}>Checklist{!required ? " (optional)" : ""}</Text>
      <Text style={styles.meta}>
        {done} of {steps.length || 10} steps{steps.some((step) => step.required === false) ? ` · ${requiredLeft} required left` : ""}
      </Text>
      {!required ? <Text style={styles.meta} testID="checklist-optional-note">The checklist is optional. Use it as a guide. You can complete the job without finishing every step.</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {steps.map((step, index) => {
        const open = openId === step.id;
        return (
          <View key={step.id} style={styles.card}>
            <Pressable onPress={() => select(step)}>
              <Text style={styles.stepLabel}>
                {index + 1}. {step.label}
              </Text>
              {step.section && (index === 0 || steps[index - 1]?.section !== step.section) ? <Text style={styles.section}>{step.section}</Text> : null}
              <Text style={styles.meta}>
                {(step.done ?? step.completed) ? "Done" : "Open"}
                {step.required === false ? " · optional" : ""}
                {step.value ? ` · ${Array.isArray(step.value) ? step.value.join(", ") : step.value === "pass" ? "Pass" : step.value === "fail" ? "Fail" : step.value === "flag" ? "Flag" : step.value}` : ""}
                {step.requirePhoto ? ` · ${step.photoCount} photo${step.photoCount === 1 ? "" : "s"}` : ""}
                {step.reading ? ` · ${step.reading}${step.readingUnit ? ` ${step.readingUnit}` : ""}` : ""}
              </Text>
            </Pressable>
            {open ? (
              <View>
                <Text style={styles.instructions}>{step.instructions}</Text>
                {step.requireReading ? (
                  <TextInput
                    style={styles.input}
                    keyboardType="decimal-pad"
                    placeholder={`${step.readingLabel || "Reading"}${step.readingUnit ? ` (${step.readingUnit})` : ""}`}
                    value={reading}
                    onChangeText={setReading}
                  />
                ) : null}
                {step.type === "text" ? (
                  <TextInput testID={`check-text-${step.id}`} style={[styles.input, { minHeight: 70, textAlignVertical: "top" }]} multiline placeholder="Answer" value={typeof answer === "string" ? answer : ""} onChangeText={setAnswer} />
                ) : null}
                {step.type === "pass_fail" || step.type === "single" || step.type === "multi" ? (
                  <View style={[styles.row, { flexWrap: "wrap", marginTop: 8 }]}>
                    {(step.type === "pass_fail" ? PASS_FAIL.map(([key, label]) => ({ key, label })) : (step.options ?? []).map((option) => ({ key: option, label: option }))).map((choice) => {
                      const on = Array.isArray(answer) ? answer.includes(choice.key) : answer === choice.key;
                      return (
                        <Pressable
                          key={choice.key}
                          testID={`check-choice-${choice.key}`}
                          onPress={() => setAnswer(step.type === "multi" ? (Array.isArray(answer) ? (on ? answer.filter((item) => item !== choice.key) : [...answer, choice.key]) : [choice.key]) : choice.key)}
                          style={[styles.choice, on && styles.choiceOn]}
                        >
                          <Text style={on ? styles.choiceOnText : styles.secondaryText}>{choice.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                <TextInput style={styles.input} placeholder="Note for this step (optional)" value={note} onChangeText={setNote} />
                {step.requirePhoto || step.type === "photo" ? (
                  <View style={styles.row}>
                    <Pressable style={styles.secondary} disabled={busy} onPress={() => void capture(step, "camera")}>
                      <Text style={styles.secondaryText}>Take photo</Text>
                    </Pressable>
                    <Pressable style={styles.secondary} disabled={busy} onPress={() => void capture(step, "library")}>
                      <Text style={styles.secondaryText}>Choose photo</Text>
                    </Pressable>
                  </View>
                ) : null}
                <Pressable style={styles.primary} disabled={busy || (step.completed && (step.type ?? "check") === "check")} onPress={() => void complete(step)}>
                  <Text style={styles.primaryText}>{step.completed && (step.type ?? "check") === "check" ? "Completed" : busy ? "Saving…" : step.completed ? "Save answer" : "Mark complete"}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        );
      })}
      <ChecklistPdfButton kind="job" ownerId={jobId} />
    </KeyboardScrollView>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16, paddingBottom: 48 },
  back: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16, marginBottom: 8, paddingVertical: 4 },
  title: { fontSize: 32, fontFamily: fonts.display, color: colors.ink },
  meta: { color: colors.muted, marginTop: 4, fontFamily: fonts.body },
  card: { marginTop: 12, backgroundColor: colors.panel, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.line },
  stepLabel: { fontSize: 18, fontFamily: fonts.bold, color: colors.ink },
  instructions: { marginTop: 8, color: colors.ink, fontFamily: fonts.body },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper, borderRadius: 10, padding: 12, marginTop: 8, fontFamily: fonts.body },
  row: { flexDirection: "row", gap: 8 },
  primary: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 10 },
  primaryText: { color: colors.onAccent, fontFamily: fonts.bold },
  secondary: { borderWidth: 1.5, borderColor: colors.line, borderRadius: 10, padding: 12, alignItems: "center", marginTop: 10, flex: 1, backgroundColor: colors.paper },
  secondaryText: { fontFamily: fonts.bold, color: colors.ink },
  error: { color: colors.attention, marginTop: 8, fontFamily: fonts.body },
  notice: { color: colors.complete, marginTop: 8, fontFamily: fonts.body },
  section: { fontSize: 12, fontFamily: fonts.bold, color: colors.muted, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 4 },
  choice: { borderWidth: 1.5, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: colors.paper },
  choiceOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  choiceOnText: { fontFamily: fonts.bold, color: colors.onAccent },
});
