import * as ImagePicker from "expo-image-picker";
import { useState } from "react";
import { Image, Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { ui } from "./ui";

/** Gap 18: log a material/fuel receipt against this job from the phone (same /expenses the web uses; it feeds job profit). */
const CATEGORIES = ["Materials", "Fuel", "Equipment", "Subcontractor", "Other"];

export function ReceiptCard({ jobId, onSaved }: { jobId: string; onSaved?: () => void }) {
  const [open, setOpen] = useState(false);
  const [vendor, setVendor] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("Materials");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<{ uri: string; base64: string; contentType: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function snap() {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return setError("Camera permission is off. Turn it on in Settings to snap receipts.");
    const shot = await ImagePicker.launchCameraAsync({ base64: true, quality: 0.5, allowsEditing: false });
    const asset = shot.canceled ? null : shot.assets[0];
    if (asset?.base64) setPhoto({ uri: asset.uri, base64: asset.base64, contentType: asset.mimeType || "image/jpeg" });
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      await api("/expenses", {
        method: "POST",
        body: JSON.stringify({ jobId, vendor: vendor.trim(), amount: Number(amount.replace(/[^0-9.]/g, "")), category, description: note.trim() || null, ...(photo ? { receipt: { contentType: photo.contentType, dataBase64: photo.base64 } } : {}) }),
      });
      setDone(`Saved $${Number(amount.replace(/[^0-9.]/g, "")).toFixed(2)} at ${vendor.trim()}.`);
      setOpen(false);
      setVendor("");
      setAmount("");
      setNote("");
      setPhoto(null);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The receipt didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[ui.card, { marginTop: 10 }]} testID="receipt-card">
      <View style={ui.between}>
        <Text style={ui.cardTitle}>Receipts and costs</Text>
        {!open ? <Pressable onPress={() => { setOpen(true); setDone(""); }} testID="receipt-add"><Text style={ui.link}>Add receipt</Text></Pressable> : null}
      </View>
      {done ? <Text style={ui.notice}>{done}</Text> : null}
      {open ? (
        <View style={{ marginTop: 8 }}>
          <TextInput style={ui.input} placeholder="Store or vendor" value={vendor} onChangeText={setVendor} maxLength={120} testID="receipt-vendor" />
          <TextInput style={ui.input} placeholder="Amount ($)" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} testID="receipt-amount" />
          <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
            {CATEGORIES.map((item) => (
              <Pressable key={item} onPress={() => setCategory(item)} style={category === item ? ui.chipOn : ui.chip}><Text style={category === item ? ui.chipOnText : ui.chipText}>{item}</Text></Pressable>
            ))}
          </View>
          <TextInput style={[ui.input, { marginTop: 6 }]} placeholder="What was it? (optional)" value={note} onChangeText={setNote} maxLength={500} />
          <Pressable style={[ui.secondary, { marginTop: 6 }]} onPress={() => void snap()} testID="receipt-photo"><Text style={ui.secondaryText}>{photo ? "Retake receipt photo" : "Snap the receipt"}</Text></Pressable>
          {photo ? <Image source={{ uri: photo.uri }} style={{ width: 120, height: 120, marginTop: 6, borderRadius: 6 }} /> : null}
          <View style={[ui.row, { gap: 8, marginTop: 8 }]}>
            <Pressable style={[ui.primary, { flex: 1 }, (busy || !vendor.trim() || !amount) ? ui.disabled : null]} disabled={busy || !vendor.trim() || !amount} onPress={() => void save()} testID="receipt-save"><Text style={ui.primaryText}>{busy ? "Saving…" : "Save receipt"}</Text></Pressable>
            <Pressable style={[ui.secondary, { flex: 1 }]} onPress={() => setOpen(false)}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </View>
        </View>
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
