import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatTimeInZone, JOB_STATUS_LABEL, type JobStatus, type SignatureStroke } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { api, ApiError, companyTimeZone } from "../api";
import { SignaturePad } from "../components/SignaturePad";
import { runOrQueue } from "../offline";
import { colors, fonts } from "../theme";


type DetailJob = {
  id: string;
  number: string;
  status: JobStatus;
  scheduledStart: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  areaType: string | null;
  squareFootage: number | null;
  color: string | null;
  gateCode: string | null;
  salesNotes: string | null;
  customer: { firstName: string; lastName: string; phone: string | null; smsOptedOut: boolean };
  checklist: { total: number; complete: number };
  signature: { signerName: string } | null;
  timeEntries: { id: string; clockOut: string | null; userId: string }[];
  lastSync: { warning?: string; status: string; detail?: { warning?: string } | null } | null;
};

export function JobDetailScreen({
  jobId,
  onBack,
  backLabel = "Jobs",
  onChecklist,
  onMessages,
  canSign = true,
  canSeeContact = true,
  onQueued,
}: {
  jobId: string;
  onBack: () => void;
  backLabel?: string;
  onChecklist: () => void;
  /** Omitted when "Chat with customers" is off for this person. */
  onMessages?: () => void;
  /** False when "Take payments and see prices" is off (signatures go with it, like HCP). */
  canSign?: boolean;
  canSeeContact?: boolean;
  onQueued: () => void;
}) {
  const [job, setJob] = useState<DetailJob | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [signer, setSigner] = useState("");
  const [strokes, setStrokes] = useState<SignatureStroke[]>([]);
  const [notice, setNotice] = useState("");
  const [zone, setZone] = useState("America/Chicago");

  async function load() {
    void companyTimeZone().then(setZone);
    try {
      const data = await api<{ job: DetailJob }>(`/jobs/${jobId}`);
      setJob(data.job);
      await AsyncStorage.setItem(`spl.cache.job.${jobId}`, JSON.stringify(data.job));
      setError("");
    } catch (err) {
      const cached = await AsyncStorage.getItem(`spl.cache.job.${jobId}`);
      if (cached) setJob(JSON.parse(cached) as DetailJob);
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Showing the last copy of this job." : err instanceof Error ? err.message : "Job didn't load.");
    }
  }

  useEffect(() => {
    void load();
  }, [jobId]);

  async function act(label: string, action: Parameters<typeof runOrQueue>[0], attempt: () => Promise<void>) {
    try {
      const result = await runOrQueue(action, attempt);
      setNotice(result === "queued" ? `${label} saved on this phone.` : `${label} saved.`);
      if (result === "queued") onQueued();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    }
  }

  if (!job) return <Text style={styles.pad}>{error || "Loading job…"}</Text>;
  const address = [job.address1, job.city, job.state, job.postalCode].filter(Boolean).join(", ");
  const openClock = job.timeEntries.some((entry) => !entry.clockOut);

  function navigate() {
    const query = encodeURIComponent(address);
    const url = Platform.OS === "ios" ? `maps:0,0?q=${query}` : `https://maps.google.com/?q=${query}`;
    void Linking.openURL(url);
  }

  return (
    <ScrollView contentContainerStyle={styles.pad}>
      <Pressable onPress={onBack}>
        <Text style={styles.back}>‹ {backLabel}</Text>
      </Pressable>
      <Text style={styles.kicker}>{job.scheduledStart ? formatTimeInZone(new Date(job.scheduledStart), zone) : "Unscheduled"} · {JOB_STATUS_LABEL[job.status]}</Text>
      <Text style={styles.title}>
        {job.customer.firstName} {job.customer.lastName}
      </Text>
      <Text style={styles.meta}>{job.number}</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      <Text style={styles.address}>{address || "No address yet"}</Text>
      <Pressable style={styles.primary} onPress={navigate} disabled={!address}>
        <Text style={styles.primaryText}>Navigate</Text>
      </Pressable>
      <View style={styles.row}>
        {canSeeContact ? (<Pressable
          style={styles.secondary}
          onPress={() =>
            Alert.alert(
              "Call through the business line",
              "Place the call in the LeadConnector app so the customer sees your company's business number, not your cell. This build does not dial from the phone.",
            )
          }
        >
          <Text style={styles.secondaryText}>Call</Text>
        </Pressable>) : null}
        {onMessages ? (
          <Pressable style={styles.secondary} onPress={onMessages}>
            <Text style={styles.secondaryText}>{job.customer.smsOptedOut ? "Opted out" : "Text"}</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.card}>
        <Text style={styles.cardLabel}>Gate code</Text>
        {job.gateCode ? <Text style={styles.gate}>{job.gateCode}</Text> : <Text style={styles.noGate}>No gate code on file</Text>}
        <Text style={styles.meta}>
          {job.areaType?.replaceAll("_", " ") || "Floor"}
          {job.squareFootage ? ` · ${job.squareFootage} sq ft` : ""}
          {job.color ? ` · ${job.color}` : ""}
        </Text>
        {job.salesNotes ? <Text style={styles.notes}>{job.salesNotes}</Text> : null}
      </View>
      <Pressable style={styles.primary} onPress={onChecklist}>
        <Text style={styles.primaryText}>
          Checklist {job.checklist.complete}/{job.checklist.total}
        </Text>
      </Pressable>
      {job.status !== "in_progress" && job.status !== "complete" ? (
        <Pressable style={styles.primary} onPress={() => void act("Start", { kind: "start_job", jobId }, () => api(`/jobs/${jobId}/start`, { method: "POST" }).then(() => undefined))}>
          <Text style={styles.primaryText}>Start job</Text>
        </Pressable>
      ) : null}
      {job.status === "in_progress" ? (
        <Pressable style={styles.primary} onPress={() => void act("Complete", { kind: "complete_job", jobId }, () => api(`/jobs/${jobId}/complete`, { method: "POST", body: "{}" }).then(() => undefined))}>
          <Text style={styles.primaryText}>Complete job</Text>
        </Pressable>
      ) : null}
      {job.lastSync?.detail?.warning ? <Text style={styles.notice}>{job.lastSync.detail.warning}</Text> : null}
      <Pressable
        style={styles.secondary}
        onPress={() =>
          void act(openClock ? "Clock out" : "Clock in", { kind: "clock", jobId, direction: openClock ? "out" : "in" }, () =>
            api(`/jobs/${jobId}/time`, { method: "POST", body: JSON.stringify({ direction: openClock ? "out" : "in" }) }).then(() => undefined),
          )
        }
      >
        <Text style={styles.secondaryText}>{openClock ? "Clock out" : "Clock in"}</Text>
      </Pressable>
      {canSign ? (<>
      <Text style={styles.cardLabel}>Customer signature</Text>
      <TextInput style={styles.input} placeholder="Customer name" value={signer} onChangeText={setSigner} />
      <SignaturePad onChange={setStrokes} />
      <Pressable
        style={styles.secondary}
        onPress={() => {
          if (signer.trim().length < 2 || strokes.length === 0) {
            setError("Have the customer sign and enter their name.");
            return;
          }
          void act("Signature", { kind: "signature", jobId, signerName: signer, strokes }, () =>
            api(`/jobs/${jobId}/signature`, {
              method: "POST",
              body: JSON.stringify({ signerName: signer, strokes }),
            }).then(() => undefined),
          );
        }}
      >
        <Text style={styles.secondaryText}>{job.signature ? `Signed by ${job.signature.signerName}` : "Save signature"}</Text>
      </Pressable>
      </>) : null}
      <TextInput style={styles.input} placeholder="Note for the office" value={note} onChangeText={setNote} />
      <Pressable style={styles.secondary} onPress={() => void act("Note", { kind: "note", jobId, body: note }, () => api(`/jobs/${jobId}/notes`, { method: "POST", body: JSON.stringify({ body: note }) }).then(() => setNote("")))}>
        <Text style={styles.secondaryText}>Save note</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16, paddingBottom: 40 },
  back: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16, marginBottom: 8, paddingVertical: 4 },
  kicker: { color: colors.muted, fontFamily: fonts.bold },
  title: { fontSize: 32, fontFamily: fonts.display, color: colors.ink },
  meta: { color: colors.muted, marginTop: 4, fontFamily: fonts.body },
  address: { marginTop: 12, fontSize: 16, color: colors.ink, fontFamily: fonts.body },
  primary: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 10 },
  primaryText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 16 },
  secondary: { borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, alignItems: "center", marginTop: 10, flex: 1 },
  secondaryText: { fontFamily: fonts.bold, color: colors.ink },
  row: { flexDirection: "row", gap: 8 },
  card: { marginTop: 14, backgroundColor: colors.panel, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.line },
  cardLabel: { marginTop: 16, fontSize: 12, fontFamily: fonts.bold, color: colors.muted, textTransform: "uppercase" },
  gate: { fontSize: 36, fontFamily: fonts.display, color: colors.ink },
  noGate: { fontSize: 16, color: colors.muted, marginTop: 4, fontFamily: fonts.body },
  notes: { marginTop: 8, color: colors.ink, fontFamily: fonts.body },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, marginTop: 8, fontFamily: fonts.body },
  error: { color: colors.attention, marginTop: 8, fontFamily: fonts.body },
  notice: { color: colors.complete, marginTop: 8, fontFamily: fonts.body },
  hint: { color: colors.muted, fontSize: 12, marginTop: 6, fontFamily: fonts.body },
});
