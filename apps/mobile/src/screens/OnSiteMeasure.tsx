import { areaBreakdown, floorPlanFromArea, floorPlanFromGeometry, geometrySqFt, MEASURE_KINDS, rectangleFromFeet, type MeasureCutout, type MeasureKind, type MeasuredArea } from "@serviceprolink/shared";
import * as ImagePicker from "expo-image-picker";
import { useState } from "react";
import { Image, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { saveArAreaToEstimate } from "../ar/arMeasure";
import { useArMeasure } from "../ar/useArMeasure";
import { ui } from "../office/ui";

/**
 * On-site floor measure. Uses AR / LiDAR when the phone and native module can, otherwise length × width
 * (and stem-wall length × height) so every estimator can still capture a garage, room, apron, or stem wall.
 */
export function OnSiteMeasureScreen({ estimateId, onBack, onSaved }: { estimateId: string; onBack: () => void; onSaved: (message: string) => void }) {
  const ar = useArMeasure();
  const [kind, setKind] = useState<MeasureKind>("garage");
  const [label, setLabel] = useState("Garage");
  const [lengthFt, setLengthFt] = useState("");
  const [widthFt, setWidthFt] = useState("");
  const [heightFt, setHeightFt] = useState("");
  const [linearFt, setLinearFt] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [planArea, setPlanArea] = useState<MeasuredArea | null>(null);
  const [cutoutLabel, setCutoutLabel] = useState("Pool");

  const length = Number(lengthFt) || 0;
  const width = Number(widthFt) || 0;
  const height = Number(heightFt) || 0;
  const run = Number(linearFt) || 0;
  const previewSqFt = kind === "stem_wall" ? (run > 0 && height > 0 ? Math.round(run * height * 10) / 10 : 0) : length > 0 && width > 0 ? geometrySqFt({ type: "local", units: "m", points: rectangleFromFeet(length, width) }) : 0;

  async function capturePhoto() {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      setError("Camera permission is needed to photograph the space. You can still type the dimensions.");
      return;
    }
    const shot = await ImagePicker.launchCameraAsync({ quality: 0.6 });
    if (!shot.canceled && shot.assets[0]?.uri) setPhoto(shot.assets[0].uri);
  }

  async function saveManual() {
    setBusy(true);
    setError("");
    try {
      let area: MeasuredArea;
      if (kind === "stem_wall") {
        if (!(run > 0)) throw new Error("Type the stem wall length in feet.");
        area = { id: `area_man_${Date.now().toString(36)}`, label: label.trim() || "Stem wall", kind, source: "manual", geometry: { type: "none" }, sqFt: previewSqFt, linearFt: run, heightFt: height || null, accuracy: { method: "manual", estErrorPct: 5 }, capturedWith: photo ? "On-site photo + typed length" : "Typed length" };
      } else {
        if (!(length > 0 && width > 0)) throw new Error("Type length and width in feet.");
        const geometry = { type: "local" as const, units: "m" as const, points: rectangleFromFeet(length, width) };
        area = { id: `area_man_${Date.now().toString(36)}`, label: label.trim() || "Area", kind, source: "manual", geometry, sqFt: geometrySqFt(geometry), accuracy: { method: "manual", estErrorPct: 5 }, capturedWith: photo ? "On-site photo + typed dimensions" : "Typed dimensions" };
      }
      const saved = await saveArAreaToEstimate(estimateId, area);
      onSaved(`Saved ${area.label}: ${area.sqFt} sq ft. Total ${saved.totalSqFt} sq ft.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function startAr(mode: "tap" | "walk" = "tap") {
    setError("");
    const area = await ar.start({ label: label.trim() || "Area", kind, preferLidar: true, mode });
    if (!area) {
      setNotice(ar.lidar ? "AR capture was cancelled. You can type length and width instead." : "This phone has no LiDAR floor lock. Type length and width, or walk the space with a tape.");
      return;
    }
    setPlanArea(area);
  }

  async function savePlan() {
    if (!planArea) return;
    setBusy(true);
    try {
      const saved = await saveArAreaToEstimate(estimateId, planArea);
      onSaved(`Saved ${planArea.label}: ${planArea.sqFt} sq ft · ${planArea.linearFt ?? 0} linear ft. Total ${saved.totalSqFt} sq ft.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ Estimate</Text></Pressable>
      <Text style={ui.title}>Measure on site</Text>
      <Text style={ui.meta}>Capture a room, garage, apron, or stem wall. AR and LiDAR run when this phone supports them; otherwise type the dimensions.</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 8 }}>
        {MEASURE_KINDS.map((item) => (
          <Pressable key={item.value} onPress={() => { setKind(item.value); setLabel(item.label.replace(/ \(.*\)$/, "")); }} style={[ui.chip, kind === item.value && ui.chipOn]}>
            <Text style={kind === item.value ? ui.chipOnText : ui.secondaryText}>{item.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <TextInput style={ui.input} value={label} onChangeText={setLabel} placeholder="Area name" />
      {kind === "stem_wall" ? (
        <View style={{ gap: 8, marginTop: 8 }}>
          <TextInput style={ui.input} value={linearFt} onChangeText={setLinearFt} keyboardType="decimal-pad" placeholder="Stem wall length (ft)" />
          <TextInput style={ui.input} value={heightFt} onChangeText={setHeightFt} keyboardType="decimal-pad" placeholder="Stem wall height (ft)" />
        </View>
      ) : (
        <View style={{ gap: 8, marginTop: 8 }}>
          <TextInput style={ui.input} value={lengthFt} onChangeText={setLengthFt} keyboardType="decimal-pad" placeholder="Length (ft)" />
          <TextInput style={ui.input} value={widthFt} onChangeText={setWidthFt} keyboardType="decimal-pad" placeholder="Width (ft)" />
        </View>
      )}
      {previewSqFt > 0 ? <Text style={ui.body}>{previewSqFt} sq ft{kind === "stem_wall" ? ` · ${run} linear ft` : ` · ${Math.round((length + width) * 2 * 10) / 10} linear ft`}</Text> : null}
      <Pressable style={ui.secondary} onPress={() => void capturePhoto()}><Text style={ui.secondaryText}>Photograph the space</Text></Pressable>
      {photo ? <Image source={{ uri: photo }} style={{ width: "100%", height: 160, borderRadius: 10, marginTop: 8 }} /> : null}
      {ar.checking ? (
        <Text style={ui.hint}>{ar.fallbackHint}</Text>
      ) : ar.available ? (
        <>
          <Pressable style={ui.primary} onPress={() => void startAr("tap")} disabled={busy} testID="start-ar-measure">
            <Text style={ui.primaryText}>{ar.lidar ? "Measure with LiDAR" : "Measure with AR"}</Text>
          </Pressable>
          <Pressable style={ui.secondary} onPress={() => void startAr("walk")} disabled={busy} testID="start-walk-around">
            <Text style={ui.secondaryText}>Walk-around perimeter</Text>
          </Pressable>
        </>
      ) : (
        <Text style={ui.hint}>{ar.fallbackHint} Length × width works on every phone.</Text>
      )}
      {planArea ? (
        <View style={{ marginTop: 8, gap: 4 }} testID="ar-floor-plan">
          <Text style={ui.body}>{(() => { const b = areaBreakdown(planArea); return planArea.cutouts?.length ? `Gross ${b.grossSqFt} − Cutouts ${b.cutoutSqFt} = Net ${b.netSqFt} sq ft · ${b.outerLinearFt} outer lf · ${b.innerLinearFt} coping lf` : `${planArea.sqFt} sq ft · ${planArea.linearFt ?? floorPlanFromGeometry(planArea.geometry)?.perimeterFt ?? 0} linear ft`; })()}</Text>
          {(floorPlanFromArea(planArea)?.sides ?? floorPlanFromGeometry(planArea.geometry)?.sides ?? []).map((side) => (
            <Text key={side.index} style={ui.meta}>{side.label}: {side.lengthFt} ft</Text>
          ))}
          <TextInput style={ui.input} value={cutoutLabel} onChangeText={setCutoutLabel} placeholder="Cutout label (Pool / Island)" />
          <Pressable style={ui.secondary} disabled={busy} testID="add-ar-cutout" onPress={() => void (async () => {
            const hole = await ar.start({ label: cutoutLabel.trim() || "Pool", kind: "other", mode: "tap" });
            if (!hole) { setNotice("Cutout capture was cancelled."); return; }
            const cutouts: MeasureCutout[] = [...(planArea.cutouts ?? []), { id: hole.id, label: cutoutLabel.trim() || "Pool", geometry: hole.geometry }];
            const next = { ...planArea, cutouts };
            const b = areaBreakdown(next);
            setPlanArea({ ...next, sqFt: b.netSqFt, grossSqFt: b.grossSqFt, cutoutSqFt: b.cutoutSqFt, innerLinearFt: b.innerLinearFt });
          })()}>
            <Text style={ui.secondaryText}>Add Cutout (Pool / Island)</Text>
          </Pressable>
          {(planArea.cutouts ?? []).map((cutout) => (
            <Pressable key={cutout.id} onPress={() => {
              const cutouts = (planArea.cutouts ?? []).filter((item) => item.id !== cutout.id);
              const next = { ...planArea, cutouts };
              const b = areaBreakdown(next);
              setPlanArea({ ...next, sqFt: b.netSqFt, grossSqFt: b.grossSqFt, cutoutSqFt: b.cutoutSqFt, innerLinearFt: b.innerLinearFt });
            }}><Text style={ui.meta}>Remove {cutout.label} cutout</Text></Pressable>
          ))}
          <Pressable style={ui.primary} onPress={() => void savePlan()} disabled={busy} testID="save-ar-plan">
            <Text style={ui.primaryText}>{busy ? "Saving…" : "Save floor plan"}</Text>
          </Pressable>
        </View>
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void saveManual()} testID="save-manual-measure">
        <Text style={ui.primaryText}>{busy ? "Saving…" : "Save typed measurement"}</Text>
      </Pressable>
    </ScrollView>
  );
}

export async function loadEstimateAreas(estimateId: string) {
  return api<{ areas: MeasuredArea[]; totalSqFt: number }>(`/estimates/${estimateId}/measurements`);
}
