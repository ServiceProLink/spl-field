import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import { Image, Modal, Pressable, ScrollView, View } from "react-native";
import { Text } from "../i18n";
import { api, ApiError } from "../api";
import { loadMedia, type MediaSource } from "../media";
import { ui } from "./ui";
import { OptionPicker } from "./OptionPicker";

type Swatch = { id: string; name: string; colors: string[] };
type Surface = { id: string; label: string };
type Visualization = { id: string; swatchName: string; surfaceLabel: string; attached: boolean; mode: string };

export function FloorVisualizerCard({ estimateId, jobId }: { estimateId?: string; jobId?: string }) {
  const [open, setOpen] = useState(false);
  const [swatches, setSwatches] = useState<Swatch[]>([]);
  const [surfaces, setSurfaces] = useState<Surface[]>([]);
  const [surfaceType, setSurfaceType] = useState("garage");
  const [swatchId, setSwatchId] = useState("stock_fortress");
  const [photo, setPhoto] = useState<{ contentType: string; dataBase64: string } | null>(null);
  const [preview, setPreview] = useState<Visualization | null>(null);
  const [images, setImages] = useState<{ id: string; before: MediaSource; after: MediaSource } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!open) return;
    api<{ swatches: Swatch[]; surfaces: Surface[] }>("/visualizer/swatches")
      .then((data) => {
        setSwatches(data.swatches);
        setSurfaces(data.surfaces);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Swatches didn't load."));
  }, [open]);

  async function snap(source: "camera" | "library") {
    setError("");
    const permission = source === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setError(source === "camera" ? "Camera permission is off." : "Photo library permission is off.");
      return;
    }
    const result = source === "camera" ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.5 }) : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.5, mediaTypes: ["images"] });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (!asset?.base64) {
      setError("That photo didn't include image data.");
      return;
    }
    setPhoto({ contentType: asset.mimeType || "image/jpeg", dataBase64: asset.base64 });
  }

  async function generate() {
    if (!photo) {
      setError("Snap or upload a photo of the bare concrete first.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await api<{ visualization: Visualization }>("/visualizer/generate", {
        method: "POST",
        body: JSON.stringify({ estimateId, jobId, surfaceType, swatchId, contentType: photo.contentType, dataBase64: photo.dataBase64 }),
      });
      setPreview(data.visualization);
      setNotice(data.visualization.mode === "mock" ? "Preview ready (local mock coating)." : "Preview ready.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The preview didn't generate.");
    } finally {
      setBusy(false);
    }
  }

  async function attach() {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      await api(`/visualizer/${preview.id}/attach`, { method: "POST", body: JSON.stringify(estimateId ? { estimateId } : {}) });
      setPreview({ ...preview, attached: true });
      setNotice("Attached to the estimate. The customer link shows an Illustrative preview.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The preview wasn't attached.");
    } finally {
      setBusy(false);
    }
  }

  const previewId = preview?.id ?? null;
  useEffect(() => {
    if (!previewId) return;
    let live = true;
    const load = () => {
      void Promise.all([
        loadMedia("/visualizer/" + previewId + "/before/content"),
        loadMedia("/visualizer/" + previewId + "/after/content"),
      ]).then(([before, after]) => {
        if (live && before && after) setImages({ id: previewId, before, after });
      }).catch(() => {
        if (live) setError("The preview images didn't load.");
      });
    };
    load();
    const timer = setInterval(load, 8 * 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [previewId]);


  return (
    <View style={ui.card}>
      <Pressable testID="visualize-floor" onPress={() => setOpen(true)} style={ui.secondary}>
        <Text style={ui.secondaryText}>Visualize Floor</Text>
      </Pressable>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <ScrollView contentContainerStyle={ui.pad}>
          <Pressable onPress={() => setOpen(false)}>
            <Text style={ui.back}>‹ Close</Text>
          </Pressable>
          <Text style={ui.title}>Visualize Floor</Text>
          <Text style={ui.meta}>Snap bare concrete, pick a flake blend, then compare before and after.</Text>
          <OptionPicker label="Surface" options={(surfaces.length ? surfaces : [{ id: "garage", label: "Garage" }]).map((item) => ({ id: item.id, label: item.label }))} value={surfaceType} onChange={(id) => { if (id) setSurfaceType(id); }} allowEmpty={false} emptyLabel="Surface" testID="visualizer-surface" />
          <View style={[ui.row, { marginTop: 8 }]}>
            <Pressable style={ui.secondary} onPress={() => void snap("camera")}>
              <Text style={ui.secondaryText}>Take photo</Text>
            </Pressable>
            <Pressable style={ui.secondary} onPress={() => void snap("library")}>
              <Text style={ui.secondaryText}>Choose photo</Text>
            </Pressable>
          </View>
          {photo ? <Text style={ui.hint}>Photo ready.</Text> : <Text style={ui.hint}>JPEG, PNG, or WebP under 8 MB.</Text>}
          <OptionPicker
            label="Flake blend"
            options={swatches.map((swatch) => ({ id: swatch.id, label: swatch.name, swatch: swatch.colors[0] }))}
            value={swatchId}
            onChange={(id) => { if (id) setSwatchId(id); }}
            allowEmpty={false}
            emptyLabel="Flake blend"
            testID="visualizer-swatch"
          />
          {swatches.find((swatch) => swatch.id === swatchId) ? (
            <View style={{ flexDirection: "row", height: 28, borderRadius: 6, overflow: "hidden", marginTop: 8 }}>
              {swatches.find((swatch) => swatch.id === swatchId)!.colors.map((color) => (
                <View key={color} style={{ flex: 1, backgroundColor: color }} />
              ))}
            </View>
          ) : null}
          <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void generate()}>
            <Text style={ui.primaryText}>{busy ? "Generating…" : "Generate preview"}</Text>
          </Pressable>
          {preview ? (
            <Pressable style={[ui.secondary, { marginTop: 8 }]} disabled={busy || preview.attached} onPress={() => void attach()}>
              <Text style={ui.secondaryText}>{preview.attached ? "Attached" : "Attach to Estimate"}</Text>
            </Pressable>
          ) : null}
          {error ? <Text style={ui.error}>{error}</Text> : null}
          {notice ? <Text style={ui.notice}>{notice}</Text> : null}
          {preview && images?.id === preview.id ? (
            <View style={{ marginTop: 12 }}>
              <Text style={ui.meta}>Before</Text>
              <Image source={images.before} style={{ width: "100%", height: 180, borderRadius: 8 }} />
              <Text style={[ui.meta, { marginTop: 8 }]}>After · {preview.swatchName}</Text>
              <Image source={images.after} style={{ width: "100%", height: 180, borderRadius: 8 }} />
              <Text style={ui.hint}>Illustrative preview. Existing expansion and control joints stay visible.</Text>
            </View>
          ) : null}
        </ScrollView>
      </Modal>
    </View>
  );
}
