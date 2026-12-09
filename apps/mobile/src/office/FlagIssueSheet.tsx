import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import { Image, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { api } from "../api";
import { KeyboardScrollView } from "./KeyboardScroll";
import { AuthImage } from "./Photos";
import { ui } from "./ui";
import { colors, fonts } from "../theme";

/**
 * "Flag a photo issue" form (Dec 9 2026): pick a job (or it's fixed when opened from a job's photos), take or choose up to 3
 * photos, category, urgency, optional person, note. Saved as a photo issue record for the office. Nothing goes to the customer.
 */
type Option = { key: string; label: string };
type JobOption = { id: string; number: string; title: string; status?: string; customer: { firstName: string; lastName: string }; address1: string | null; city: string | null };
type Pick = { key: string; uri: string; base64: string; contentType: string };

const FALLBACK_CATEGORIES: Option[] = [
  { key: "damage_before", label: "Damage before work" },
  { key: "prep_problem", label: "Prep problem" },
  { key: "coating_defect", label: "Coating defect" },
  { key: "safety", label: "Safety" },
  { key: "other", label: "Other" },
];
const FALLBACK_URGENCIES: Option[] = [
  { key: "low", label: "Low" },
  { key: "normal", label: "Normal" },
  { key: "high", label: "Urgent" },
];


export function FlagIssueSheet({
  visible,
  job,
  existingPhoto,
  onClose,
  onFlagged,
}: {
  visible: boolean;
  /** Fixed job (from a job's photos). When missing, the form asks which job. */
  job?: { id: string; label: string } | null;
  /** A photo already on the job to attach. */
  existingPhoto?: { id: string; path: string } | null;
  onClose: () => void;
  onFlagged: (issueId: string) => void;
}) {
  const [jobs, setJobs] = useState<JobOption[] | null>(null);
  const [jobQuery, setJobQuery] = useState("");
  const [jobId, setJobId] = useState<string | null>(job?.id ?? null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [includeExisting, setIncludeExisting] = useState(Boolean(existingPhoto));
  const [category, setCategory] = useState("damage_before");
  const [urgency, setUrgency] = useState("normal");
  const [assignee, setAssignee] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [options, setOptions] = useState<{ categories: Option[]; urgencies: Option[]; people: { id: string; name: string }[] }>({ categories: FALLBACK_CATEGORIES, urgencies: FALLBACK_URGENCIES, people: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!visible) return;
    setJobId(job?.id ?? null);
    setIncludeExisting(Boolean(existingPhoto));
    setPicks([]);
    setNote("");
    setError("");
    setJobQuery("");
    api<{ categories: Option[]; urgencies: Option[]; people: { id: string; name: string }[] }>("/photo-issue-records")
      .then((data) => setOptions({ categories: data.categories, urgencies: data.urgencies, people: data.people }))
      .catch(() => undefined);
    if (!job) {
      api<{ jobs: JobOption[] }>("/jobs?limit=200")
        .then((data) => setJobs(data.jobs.filter((item) => !["canceled"].includes((item as { status?: string }).status ?? ""))))
        .catch(() => setJobs([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const photoCount = picks.length + (existingPhoto && includeExisting ? 1 : 0);

  async function pick(source: "camera" | "library") {
    try {
      const permission = source === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) return setError(source === "camera" ? "Allow camera access to take a photo." : "Allow photo access to choose a photo.");
      const result =
        source === "camera"
          ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.5 })
          : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.5, mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 3 - photoCount });
      if (result.canceled) return;
      const next: Pick[] = [];
      for (const asset of result.assets) {
        const dataUrl = asset.base64?.startsWith("data:") ? asset.base64 : "";
        const base64 = dataUrl ? dataUrl.split(",")[1] ?? "" : asset.base64 ?? "";
        if (!base64) continue;
        const contentType = asset.mimeType || (dataUrl ? dataUrl.slice(5, dataUrl.indexOf(";")) : "") || "image/jpeg";
        next.push({ key: `${Date.now()}-${next.length}`, uri: asset.uri, base64, contentType });
      }
      setPicks((current) => [...current, ...next].slice(0, 3 - (existingPhoto && includeExisting ? 1 : 0)));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The photo couldn't be added.");
    }
  }

  async function submit() {
    if (!jobId) return setError("Pick the job this issue is on.");
    if (note.trim().length < 3) return setError("Add a short note about the issue.");
    setBusy(true);
    setError("");
    try {
      const photos = [
        ...(existingPhoto && includeExisting ? [{ sourcePhotoId: existingPhoto.id, source: "job" }] : []),
        ...picks.map((item) => ({ contentType: item.contentType, dataBase64: item.base64 })),
      ].slice(0, 3);
      const data = await api<{ issue: { id: string } }>("/photo-issue-records", {
        method: "POST",
        body: JSON.stringify({ jobId, category, urgency, note: note.trim(), assignedUserId: assignee, photos }),
      });
      onFlagged(data.issue.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The issue didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const query = jobQuery.trim().toLowerCase();
  const shownJobs = (jobs ?? [])
    .filter((item) => !query || `${item.number} ${item.title} ${item.customer.firstName} ${item.customer.lastName} ${item.address1 ?? ""}`.toLowerCase().includes(query))
    .slice(0, 40);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1, backgroundColor: colors.paper }}>
        <KeyboardScrollView style={{ flex: 1 }} contentContainerStyle={[ui.pad, { paddingBottom: 24 }]} keyboardShouldPersistTaps="handled" testID="flag-issue-form">
          <Pressable onPress={onClose} testID="flag-issue-back"><Text style={ui.back}>‹ Cancel</Text></Pressable>
          <Text style={ui.title}>Flag a photo issue</Text>
          <Text style={ui.meta}>Show the office a problem on a job, with photos. The customer isn't told.</Text>
          {error ? <Text style={ui.error} testID="flag-issue-error">{error}</Text> : null}

          <Text style={ui.section}>Job</Text>
          {job ? (
            <View style={[ui.card, ui.row]}><Ionicons name="construct-outline" size={20} color={colors.ink} /><Text style={ui.cardTitle}>{job.label}</Text></View>
          ) : (
            <>
              <TextInput value={jobQuery} onChangeText={setJobQuery} placeholder="Search by customer, job number or address" style={ui.input} testID="flag-issue-job-search" />
              {jobs === null ? <Text style={ui.hint}>Loading jobs…</Text> : null}
              {jobs && shownJobs.length === 0 ? <Text style={ui.hint}>No jobs match.</Text> : null}
              <ScrollView style={{ maxHeight: 300, marginTop: 4 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {shownJobs.map((item) => {
                const on = jobId === item.id;
                return (
                  <Pressable key={item.id} onPress={() => setJobId(item.id)} accessibilityRole="button" accessibilityState={{ selected: on }} testID={`flag-issue-job-${item.number}`}
                    style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 10, borderWidth: on ? 2 : 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.tint : colors.panel, marginTop: 6 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: fonts.bold, color: colors.ink }}>{`${item.customer.firstName} ${item.customer.lastName}`.trim() || item.title}</Text>
                      <Text style={ui.hint}>{[item.number, item.title, [item.address1, item.city].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</Text>
                    </View>
                    <Ionicons name={on ? "checkmark-circle" : "ellipse-outline"} size={22} color={on ? colors.accent : colors.line} />
                  </Pressable>
                );
              })}
              </ScrollView>
            </>
          )}

          <Text style={ui.section}>Photos ({photoCount} of 3)</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 8 }}>
            {existingPhoto && includeExisting ? (
              <View>
                <AuthImage path={existingPhoto.path} size={96} />
                <Pressable onPress={() => setIncludeExisting(false)}><Text style={[ui.link, { fontSize: 12 }]}>Remove</Text></Pressable>
              </View>
            ) : null}
            {picks.map((item) => (
              <View key={item.key}>
                <View style={{ width: 96, height: 96, backgroundColor: colors.line }}>
                  <Image source={{ uri: item.uri }} style={{ width: 96, height: 96 }} resizeMode="cover" />
                </View>
                <Pressable onPress={() => setPicks((current) => current.filter((p) => p.key !== item.key))}><Text style={[ui.link, { fontSize: 12 }]}>Remove</Text></Pressable>
              </View>
            ))}
          </View>
          {photoCount < 3 ? (
            <View style={[ui.row, { gap: 8 }]}>
              <Pressable onPress={() => void pick("camera")} style={[ui.secondary, { marginTop: 8 }]} testID="flag-issue-camera"><Text style={ui.secondaryText}>Take photo</Text></Pressable>
              <Pressable onPress={() => void pick("library")} style={[ui.secondary, { marginTop: 8 }]} testID="flag-issue-library"><Text style={ui.secondaryText}>Choose photos</Text></Pressable>
            </View>
          ) : null}

          <Text style={ui.section}>Category</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {options.categories.map((item) => (
              <Pressable key={item.key} onPress={() => setCategory(item.key)} style={category === item.key ? [ui.chip, ui.chipOn] : ui.chip} testID={`flag-issue-category-${item.key}`}>
                <Text style={category === item.key ? ui.chipOnText : ui.chipText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={ui.section}>Urgency</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {options.urgencies.map((item) => (
              <Pressable key={item.key} onPress={() => setUrgency(item.key)} style={urgency === item.key ? [ui.chip, ui.chipOn] : ui.chip} testID={`flag-issue-urgency-${item.key}`}>
                <Text style={urgency === item.key ? ui.chipOnText : ui.chipText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={ui.section}>Assign to (optional)</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            <Pressable onPress={() => setAssignee(null)} style={assignee === null ? [ui.chip, ui.chipOn] : ui.chip}><Text style={assignee === null ? ui.chipOnText : ui.chipText}>Nobody yet</Text></Pressable>
            {options.people.map((person) => (
              <Pressable key={person.id} onPress={() => setAssignee(person.id)} style={assignee === person.id ? [ui.chip, ui.chipOn] : ui.chip} testID={`flag-issue-person-${person.id}`}>
                <Text style={assignee === person.id ? ui.chipOnText : ui.chipText}>{person.name}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={ui.section}>Note</Text>
          <TextInput value={note} onChangeText={setNote} placeholder="What's wrong? e.g. Cracks near the garage door need filling first" style={[ui.input, { minHeight: 80, textAlignVertical: "top" }]} multiline maxLength={1000} testID="flag-issue-note" />
        </KeyboardScrollView>
        <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.panel }}>
          <Pressable disabled={busy} onPress={() => void submit()} style={[ui.primary, { marginTop: 0 }, busy && ui.disabled]} testID="flag-issue-submit">
            <Text style={ui.primaryText}>{busy ? "Saving…" : "Flag issue"}</Text>
          </Pressable>
        </View>
      </SystemSafeArea>
    </Modal>
  );
}

