import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { useEffect, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { useFeatures } from "../features";
import { colors } from "../theme";
import { confirmAction, ui } from "./ui";

/**
 * HCP-style file attachments (PDFs, Word/Excel, photos, short videos) on a job, estimate or customer.
 * Opening a file asks the API for a 15-minute signed link and hands it to the phone's browser/viewer.
 */
type Attachment = { id: string; filename: string; contentType: string; size: number; uploadedByName: string | null; createdAt: string };
const TYPES = ["application/pdf", "image/*", "text/plain", "text/csv", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "video/mp4", "video/quicktime"];

function sizeLabel(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function AttachmentsCard({ kind, ownerId }: { kind: "job" | "estimate" | "customer"; ownerId: string }) {
  const features = useFeatures();
  const [items, setItems] = useState<Attachment[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setItems((await api<{ attachments: Attachment[] }>(`/attachments/${kind}/${ownerId}`)).attachments);
    } catch {
      // Offline or feature off: keep quiet, the card just shows nothing new.
    }
  }
  useEffect(() => {
    if (features.attachments) void load();
  }, [kind, ownerId, features.attachments]);
  if (!features.attachments) return null;

  async function add() {
    setError("");
    const picked = await DocumentPicker.getDocumentAsync({ type: TYPES, copyToCacheDirectory: true, multiple: false });
    if (picked.canceled || !picked.assets[0]) return;
    const asset = picked.assets[0];
    if ((asset.size ?? 0) > 20_000_000) return setError("Files need to be under 20 MB.");
    setBusy(true);
    try {
      const dataBase64 = await new File(asset.uri).base64();
      await api(`/attachments/${kind}/${ownerId}`, { method: "POST", body: JSON.stringify({ filename: asset.name, contentType: asset.mimeType || "application/octet-stream", dataBase64 }) });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The file didn't upload.");
    } finally {
      setBusy(false);
    }
  }

  async function open(item: Attachment) {
    try {
      const link = await api<{ url: string }>(`/attachment-links/${item.id}`, { method: "POST" });
      await Linking.openURL(link.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The file didn't open.");
    }
  }

  async function remove(item: Attachment) {
    if (!(await confirmAction("Remove file?", item.filename, "Remove"))) return;
    try {
      await api(`/attachment-files/${item.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The file wasn't removed.");
    }
  }

  return (
    <View style={ui.card} testID={`attachments-${kind}`}>
      <View style={ui.between}>
        <Text style={ui.cardTitle}>Files</Text>
        <Pressable onPress={() => void add()} disabled={busy} testID={`attachments-add-${kind}`}><Text style={ui.link}>{busy ? "Uploading…" : "+ Add file"}</Text></Pressable>
      </View>
      {items.length === 0 ? <Text style={ui.hint}>PDFs, documents, photos or short videos. Up to 20 MB.</Text> : null}
      {items.map((item) => (
        <View key={item.id} style={[ui.between, { paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.line }]}>
          <Pressable style={{ flex: 1 }} onPress={() => void open(item)}>
            <Text style={ui.link} numberOfLines={1}>{item.filename}</Text>
            <Text style={ui.hint}>{[sizeLabel(item.size), item.uploadedByName, item.createdAt.slice(0, 10)].filter(Boolean).join(" · ")}</Text>
          </Pressable>
          <Pressable onPress={() => void remove(item)}><Text style={[ui.hint, { color: colors.attention }]}>Remove</Text></Pressable>
        </View>
      ))}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
