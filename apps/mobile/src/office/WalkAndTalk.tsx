import * as DocumentPicker from "expo-document-picker";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { ui } from "./ui";

const SAMPLE = "440 square foot two-car garage, two stem walls, minor pitting near the apron, add moisture barrier, Cappuccino flake, give them a good better best quote.";

type WalkLine = { itemId: string | null; name: string; qty: number; unit: string; unitPrice: number; matched: boolean; confidence: string; why: string; color: string | null };
type Proposal = {
  transcript: string;
  jobDescription: string;
  notes: string;
  sqFt: number | null;
  flakeColor: string | null;
  flags: string[];
  needsTranscript: boolean;
  options: { name: string; lines: WalkLine[]; total: number }[];
  audio: { configured: boolean; label: string };
};

async function uriToBase64(uri: string): Promise<string> {
  const response = await fetch(uri);
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function WalkAndTalkCard({
  estimateId,
  leadId,
  jobId,
  customerId,
  onApplied,
}: {
  estimateId?: string;
  leadId?: string;
  jobId?: string;
  customerId?: string | null;
  onApplied: (estimateId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [paste, setPaste] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [allowed, setAllowed] = useState(false);
  const [recording, setRecording] = useState(false);
  const stopRef = useState<{ current: (() => void) | null }>({ current: null })[0];

  useEffect(() => {
    api<{ audio: { label: string } }>("/estimates/walk-and-talk")
      .then((data) => { setAllowed(true); setStatus(data.audio.label); })
      .catch(() => setAllowed(false));
  }, []);

  if (!allowed) return null;

  async function parse(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ proposal: Proposal }>("/estimates/walk-and-talk/parse", { method: "POST", body: JSON.stringify({ ...body, estimateId, leadId, jobId }) });
      setProposal(data.proposal);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Walk & Talk needs a connection." : err instanceof Error ? err.message : "The walkthrough didn't parse.");
    } finally {
      setBusy(false);
    }
  }

  async function recordWeb() {
    if (Platform.OS !== "web" || typeof navigator === "undefined" || !navigator.mediaDevices) {
      setError("Recording on this phone uses an audio file. Upload a clip, or paste the walkthrough.");
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise<Blob>((resolve) => { recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || "audio/webm" })); });
    recorder.start();
    setRecording(true);
    setStatus("Recording… tap Stop when you finish.");
    stopRef.current = () => recorder.stop();
    const blob = await stopped;
    stream.getTracks().forEach((track) => track.stop());
    stopRef.current = null;
    setRecording(false);
    await parse({ audioBase64: await uriToBase64(URL.createObjectURL(blob)), contentType: blob.type || "audio/webm" });
  }

  async function pickAudio() {
    const picked = await DocumentPicker.getDocumentAsync({ type: "audio/*", copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets[0]?.uri) return;
    const asset = picked.assets[0];
    await parse({ audioBase64: await uriToBase64(asset.uri), contentType: asset.mimeType || "audio/m4a" });
  }

  async function populate() {
    if (!proposal) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<{ estimate: { id: string } }>("/estimates/walk-and-talk/apply", {
        method: "POST",
        body: JSON.stringify({
          estimateId,
          leadId,
          jobId,
          customerId: customerId || undefined,
          jobDescription: proposal.jobDescription,
          notes: proposal.notes,
          options: proposal.options,
        }),
      });
      setOpen(false);
      onApplied(data.estimate.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The estimate didn't populate.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Pressable style={[ui.secondaryFit, { alignSelf: "stretch" }]} onPress={() => setOpen(true)} testID="walk-and-talk-open" accessibilityRole="button">
        <Text style={ui.secondaryText}>Walk & Talk Voice Estimate</Text>
        <Text style={ui.hint}>Record or paste the walkthrough, then populate this estimate</Text>
      </Pressable>
    );
  }

  const option = proposal?.options[0];
  return (
    <View style={ui.card} testID="walk-and-talk-card">
      <View style={ui.between}>
        <Text style={ui.cardTitle}>Walk & Talk</Text>
        <Pressable onPress={() => setOpen(false)}><Text style={ui.link}>Close</Text></Pressable>
      </View>
      <Text style={ui.hint}>{status || "Paste the walkthrough if audio isn't available."}</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <View style={[ui.row, { flexWrap: "wrap", marginTop: 8 }]}>
        {Platform.OS === "web" ? (
          <Pressable style={ui.secondaryFit} disabled={busy} onPress={() => {
            if (recording) { stopRef.current?.(); return; }
            void recordWeb().catch((err: Error) => setError(err.message));
          }} testID="walk-and-talk-record">
            <Text style={ui.secondaryText}>{recording ? "Stop recording" : "Record"}</Text>
          </Pressable>
        ) : null}
        <Pressable style={ui.secondaryFit} disabled={busy} onPress={() => void pickAudio().catch((err: Error) => setError(err.message))} testID="walk-and-talk-upload">
          <Text style={ui.secondaryText}>Upload audio</Text>
        </Pressable>
      </View>
      <TextInput style={[ui.input, { minHeight: 80 }]} multiline placeholder={SAMPLE} value={paste} onChangeText={setPaste} testID="walk-and-talk-paste" />
      <Pressable style={ui.primary} disabled={busy || !paste.trim()} onPress={() => void parse({ transcript: paste, pasted: true })} testID="walk-and-talk-parse">
        <Text style={ui.primaryText}>Match price book</Text>
      </Pressable>
      {proposal && !proposal.needsTranscript ? (
        <View style={{ marginTop: 8 }}>
          <Text style={ui.body}>{proposal.transcript}</Text>
          {proposal.flags.map((flag) => <Text key={flag} style={ui.hint}>{flag}</Text>)}
          {option?.lines.map((line, index) => (
            <View key={`${line.name}-${index}`} style={{ marginTop: 6 }}>
              <Text style={ui.cardTitle}>{line.name}</Text>
              <Text style={ui.hint}>{line.qty} {line.unit} · ${line.unitPrice.toFixed(2)} · {line.matched ? line.confidence : "custom"}</Text>
            </View>
          ))}
          <Pressable style={ui.primary} disabled={busy} onPress={() => void populate()} testID="walk-and-talk-populate">
            <Text style={ui.primaryText}>Populate Estimate</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
