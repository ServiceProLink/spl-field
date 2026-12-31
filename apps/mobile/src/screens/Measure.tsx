import { cutoutSqFt, geoAreaSqM, geoPerimeterFt, MEASURE_KINDS, netCoatableSqFt, roundSqFt, SQFT_PER_SQM, type GeoPoint, type MeasureKind } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { Text } from "../i18n";
import Svg, { Circle, Polygon, Polyline } from "react-native-svg";
import { api, apiUrl } from "../api";
import { mediaUrls } from "../media";
import type { EstimateLine } from "../office/types";
import { confirmAction, ui } from "../office/ui";
import { OptionPicker } from "../office/OptionPicker";

/**
 * Measure from satellite on the phone (step 5). Reuses the web's keyless Esri World Imagery tiles (no API key, no account)
 * and the same endpoints: GET/PUT /estimates/:id/measurements, POST .../measurements/apply, GET /geocode/locate.
 * Tap corners on the image, finish the area, save, then put the total sq ft on a line. The server recomputes every sq ft.
 */
const TILE = 256;
const TILE_URL = (z: number, x: number, y: number, signed: string) => apiUrl() + "/maps/esri/tile/" + z + "/" + y + "/" + x + signed.slice(signed.indexOf("?"));
const MIN_ZOOM = 16;
const MAX_ZOOM = 20;
const COLORS = ["#ff7a1a", "#22c55e", "#3b82f6", "#e11d48", "#a855f7", "#eab308"];

type Cutout = { id: string; label: string; points: GeoPoint[] };
type Area = { id: string; label: string; kind: MeasureKind; points: GeoPoint[]; source?: string; sqFt?: number; geometry?: { type: string; points?: GeoPoint[] }; cutouts?: Cutout[] };
type Located = { found: true; lat: number; lng: number; precision: string } | { found: false; reason: string };

function worldPx(p: GeoPoint, z: number) {
  const scale = TILE * 2 ** z;
  const sin = Math.min(Math.max(Math.sin((p.lat * Math.PI) / 180), -0.9999), 0.9999);
  return { x: ((p.lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale };
}
function fromWorldPx(x: number, y: number, z: number): GeoPoint {
  const scale = TILE * 2 ** z;
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7 };
}
const sqFtOf = (points: GeoPoint[]) => (points.length >= 3 ? roundSqFt(geoAreaSqM(points) * SQFT_PER_SQM) : 0);
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

export function MeasureScreen({ estimateId, address, optionId, lines, onBack, onApplied }: { estimateId: string; address: string; optionId: string | null; lines: EstimateLine[]; onBack: () => void; onApplied: (message: string) => void }) {
  const { width } = useWindowDimensions();
  const size = Math.min(Math.max(width - 32, 240), 440);
  const [center, setCenter] = useState<GeoPoint | null>(null);
  const [zoom, setZoom] = useState(19);
  const [areas, setAreas] = useState<Area[]>([]);
  const [other, setOther] = useState<Area[]>([]);
  const [drawing, setDrawing] = useState<GeoPoint[] | null>(null);
  const [cutoutFor, setCutoutFor] = useState<string | null>(null);
  const [kind, setKind] = useState<MeasureKind>("driveway");
  const [saved, setSaved] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [locateNote, setLocateNote] = useState("");
  const [tileToken, setTileToken] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => {
      void mediaUrls.get("/maps/esri").then((url) => { if (live) setTileToken(url); }).catch(() => {
        if (live) setError("Satellite imagery didn't load. Check your connection and try again.");
      });
    };
    load();
    const timer = setInterval(load, 8 * 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    void (async () => {
      const [list, spot] = await Promise.all([
        api<{ areas: Area[] }>(`/estimates/${estimateId}/measurements`).catch(() => ({ areas: [] as Area[] })),
        address ? api<Located>(`/geocode/locate?q=${encodeURIComponent(address)}`).catch(() => ({ found: false, reason: "lookup_failed" }) as Located) : Promise.resolve({ found: false, reason: "no_address" } as Located),
      ]);
      const sat = list.areas.filter((a) => a.source === "satellite" && a.geometry?.type === "geo").map((a) => ({ ...a, points: a.geometry?.points ?? [], cutouts: (((a as { cutouts?: { id: string; label: string; geometry?: { points?: GeoPoint[] }; points?: GeoPoint[] }[] }).cutouts) ?? []).map((cutout) => ({ id: cutout.id, label: cutout.label, points: cutout.points ?? cutout.geometry?.points ?? [] })) }));
      setAreas(sat);
      setOther(list.areas.filter((a) => !(a.source === "satellite" && a.geometry?.type === "geo")));
      const first = sat[0]?.points[0];
      if (spot.found) {
        setCenter({ lat: spot.lat, lng: spot.lng });
        setZoom(spot.precision === "address" ? 20 : 18);
      } else if (first) setCenter(first);
      else {
        // Pensacola area fallback, so the screen still works without an address match.
        setCenter({ lat: 30.4213, lng: -87.2169 });
        setZoom(16);
        setLocateNote(address ? "Couldn't find that address on the map. Pan to the property." : "No address on this customer. Pan to the property.");
      }
    })();
  }, [estimateId, address]);

  if (!center) {
    return (
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ Estimate</Text></Pressable>
        <Text style={ui.title}>Measure from satellite</Text>
        <Text style={ui.meta}>Finding the property…</Text>
      </ScrollView>
    );
  }

  const c = worldPx(center, zoom);
  const left = c.x - size / 2;
  const top = c.y - size / 2;
  const tiles: { key: string; x: number; y: number; z: number; dx: number; dy: number }[] = [];
  const max = 2 ** zoom;
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + size) / TILE); tx += 1) {
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + size) / TILE); ty += 1) {
      if (ty < 0 || ty >= max) continue;
      tiles.push({ key: `${zoom}/${tx}/${ty}`, x: ((tx % max) + max) % max, y: ty, z: zoom, dx: tx * TILE - left, dy: ty * TILE - top });
    }
  }
  const toScreen = (p: GeoPoint) => {
    const w = worldPx(p, zoom);
    return { x: w.x - left, y: w.y - top };
  };
  const pts = (list: GeoPoint[]) => list.map((p) => { const s = toScreen(p); return `${s.x.toFixed(1)},${s.y.toFixed(1)}`; }).join(" ");

  function tap(event: { nativeEvent: unknown }) {
    if (!drawing) return;
    const e = event.nativeEvent as { locationX?: number; locationY?: number; offsetX?: number; offsetY?: number };
    const x = Number.isFinite(e.locationX) ? (e.locationX as number) : e.offsetX;
    const y = Number.isFinite(e.locationY) ? (e.locationY as number) : e.offsetY;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const point = fromWorldPx(left + (x as number), top + (y as number), zoom);
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return;
    setDrawing([...drawing, point]);
  }
  function pan(dx: number, dy: number) {
    setCenter(fromWorldPx(c.x + dx * (size / 3), c.y + dy * (size / 3), zoom));
  }
  function finish() {
    if (!drawing || drawing.length < 3) return setError("Tap at least 3 corners.");
    const label = MEASURE_KINDS.find((k) => k.value === kind)?.label.replace(/ \(.*\)$/, "") ?? "Area";
    const n = areas.filter((a) => a.kind === kind).length;
    if (cutoutFor) {
      setAreas(areas.map((area) => area.id === cutoutFor ? { ...area, cutouts: [...(area.cutouts ?? []), { id: `cut_${Date.now()}`, label: "Pool", points: drawing }] } : area));
      setCutoutFor(null);
    } else {
      setAreas([...areas, { id: `area_new_${Date.now()}`, label: n ? `${label} ${n + 1}` : label, kind, points: drawing, cutouts: [] }]);
    }
    setDrawing(null);
    setSaved(false);
    setError("");
  }
  async function save(): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      const body = {
        areas: [
          ...areas.map((a) => ({ id: a.id.startsWith("area_new_") ? undefined : a.id, label: a.label, kind: a.kind, source: "satellite", geometry: { type: "geo", points: a.points }, cutouts: (a.cutouts ?? []).map((cutout) => ({ id: cutout.id, label: cutout.label, geometry: { type: "geo", points: cutout.points } })), accuracy: { method: "imagery", estErrorPct: 8 }, capturedWith: "Esri World Imagery" })),
          ...other,
        ],
      };
      const result = await api<{ areas: Area[] }>(`/estimates/${estimateId}/measurements`, { method: "PUT", body: JSON.stringify(body) });
      const sat = result.areas.filter((a) => a.source === "satellite" && a.geometry?.type === "geo").map((a) => ({ ...a, points: a.geometry?.points ?? [], cutouts: (((a as { cutouts?: { id: string; label: string; geometry?: { points?: GeoPoint[] }; points?: GeoPoint[] }[] }).cutouts) ?? []).map((cutout) => ({ id: cutout.id, label: cutout.label, points: cutout.points ?? cutout.geometry?.points ?? [] })) }));
      setAreas(sat);
      setSaved(true);
      setNotice("Areas saved.");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function apply(lineIndex: number) {
    if (!saved && !(await save())) return;
    const total = areas.reduce((sum, a) => sum + netCoatableSqFt(sqFtOf(a.points), cutoutSqFt((a.cutouts ?? []).map((cutout) => ({ id: cutout.id, label: cutout.label, geometry: { type: "geo", points: cutout.points } })))), 0);
    const line = lines[lineIndex];
    if (!line) return;
    if (!(await confirmAction("Use this measurement?", `Set "${line.name}" to ${fmt(total)} sq ft.`, "Apply"))) return;
    setBusy(true);
    try {
      await api(`/estimates/${estimateId}/measurements/apply`, { method: "POST", body: JSON.stringify({ optionId, lineIndex }) });
      onApplied(`${line.name} set to ${fmt(total)} sq ft from the satellite measurement.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't apply.");
    } finally {
      setBusy(false);
    }
  }

  const total = areas.reduce((sum, a) => sum + netCoatableSqFt(sqFtOf(a.points), cutoutSqFt((a.cutouts ?? []).map((cutout) => ({ id: cutout.id, label: cutout.label, geometry: { type: "geo", points: cutout.points } })))), 0);
  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ Estimate</Text></Pressable>
      <Text style={ui.title}>Measure from satellite</Text>
      <Text style={ui.meta} numberOfLines={2}>{address || "No address"}</Text>
      {locateNote ? <Text style={ui.hint}>{locateNote}</Text> : null}
      <Pressable
        testID="measure-map"
        onPress={tap}
        style={{ width: size, height: size, overflow: "hidden", borderRadius: 10, backgroundColor: "#1c2733", marginTop: 10, alignSelf: "center" }}
      >
        <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: size, height: size }}>
          {tileToken ? tiles.map((t) => (
            <Image key={t.key} source={{ uri: TILE_URL(t.z, t.x, t.y, tileToken) }} style={{ position: "absolute", left: t.dx, top: t.dy, width: TILE, height: TILE }} />
          )) : null}
          <Svg width={size} height={size} style={{ position: "absolute", left: 0, top: 0 }}>
            {areas.map((a, i) => (a.points.length >= 3 ? <Polygon key={a.id} points={pts(a.points)} fill={COLORS[i % COLORS.length]} fillOpacity={0.25} stroke={COLORS[i % COLORS.length]} strokeWidth={3} /> : null))}
            {areas.flatMap((a) => (a.cutouts ?? []).map((cutout) => cutout.points.length >= 3 ? <Polygon key={cutout.id} points={pts(cutout.points)} fill="#fdecee" fillOpacity={0.7} stroke="#c41e3a" strokeWidth={2} strokeDasharray="6 4" /> : null))}
            {drawing && drawing.length >= 2 ? <Polyline points={pts(drawing.length >= 3 ? [...drawing, drawing[0]!] : drawing)} fill="none" stroke="#ffffff" strokeWidth={2} strokeDasharray="6 4" /> : null}
            {(drawing ?? []).map((p, i) => { const s = toScreen(p); return <Circle key={i} cx={s.x} cy={s.y} r={i === 0 ? 7 : 5} fill={i === 0 ? "#ffcc00" : "#ffffff"} stroke="#111" strokeWidth={2} />; })}
          </Svg>
        </View>
      </Pressable>
      <Text style={[ui.hint, { alignSelf: "center" }]}>Imagery © Esri, Maxar, Earthstar Geographics</Text>
      <View style={[ui.row, { justifyContent: "center", marginTop: 6, flexWrap: "wrap" }]}>
        <Pressable style={ui.chip} onPress={() => pan(-1, 0)} testID="pan-left"><Text style={ui.secondaryText}>◀</Text></Pressable>
        <Pressable style={ui.chip} onPress={() => pan(0, -1)} testID="pan-up"><Text style={ui.secondaryText}>▲</Text></Pressable>
        <Pressable style={ui.chip} onPress={() => pan(0, 1)} testID="pan-down"><Text style={ui.secondaryText}>▼</Text></Pressable>
        <Pressable style={ui.chip} onPress={() => pan(1, 0)} testID="pan-right"><Text style={ui.secondaryText}>▶</Text></Pressable>
        <Pressable style={ui.chip} onPress={() => setZoom(Math.max(MIN_ZOOM, zoom - 1))} testID="zoom-out"><Text style={ui.secondaryText}>－</Text></Pressable>
        <Pressable style={ui.chip} onPress={() => setZoom(Math.min(MAX_ZOOM, zoom + 1))} testID="zoom-in"><Text style={ui.secondaryText}>＋</Text></Pressable>
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice && saved ? <Text style={ui.notice}>{notice}</Text> : null}

      {drawing ? (
        <View style={ui.card}>
          <Text style={ui.cardTitle}>Tracing: tap each corner ({drawing.length} so far{drawing.length >= 3 ? ` · ${fmt(sqFtOf(drawing))} sq ft · ${fmt(geoPerimeterFt(drawing))} linear ft` : ""})</Text>
          <View style={[ui.row, { marginTop: 8 }]}>
            <Pressable style={[ui.secondary, { flex: 1 }]} onPress={() => setDrawing(drawing.slice(0, -1))} disabled={!drawing.length}><Text style={ui.secondaryText}>Undo point</Text></Pressable>
            <Pressable style={[ui.secondary, { flex: 1 }]} onPress={() => { setDrawing(null); setCutoutFor(null); }}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </View>
          <Pressable style={[ui.primary, drawing.length < 3 && ui.disabled]} disabled={drawing.length < 3} onPress={finish} testID="measure-finish"><Text style={ui.primaryText}>Finish area</Text></Pressable>
        </View>
      ) : (
        <>
          <OptionPicker label="Area type" options={MEASURE_KINDS.map((item) => ({ id: item.value, label: item.label }))} value={kind} onChange={(id) => { if (id) setKind(id as MeasureKind); }} allowEmpty={false} emptyLabel="Area type" testID="satellite-measure-kind" />
          <Pressable style={ui.primary} onPress={() => { setDrawing([]); setNotice(""); }} testID="measure-trace"><Text style={ui.primaryText}>+ Trace area</Text></Pressable>
        </>
      )}

      <Text style={ui.section}>Areas · {fmt(total)} sq ft · {fmt(areas.reduce((sum, a) => sum + geoPerimeterFt(a.points), 0))} linear ft</Text>
      {areas.length === 0 ? <Text style={ui.meta}>No areas yet.</Text> : null}
      {areas.map((a, i) => (
        <View key={a.id} style={[ui.between, { paddingVertical: 8 }]}>
          <Text style={[ui.body, { color: COLORS[i % COLORS.length], flex: 1 }]}>■ <Text style={ui.body}>{a.label}</Text></Text>
          <Text style={ui.body}>{fmt(netCoatableSqFt(sqFtOf(a.points), cutoutSqFt((a.cutouts ?? []).map((cutout) => ({ id: cutout.id, label: cutout.label, geometry: { type: "geo", points: cutout.points } })))))} sq ft  </Text>
          <Pressable onPress={() => { setCutoutFor(a.id); setDrawing([]); }}><Text style={ui.link}>Add Cutout</Text></Pressable>
          <Pressable onPress={() => { setAreas(areas.filter((x) => x.id !== a.id)); setSaved(false); }}><Text style={ui.link}>Delete</Text></Pressable>
        </View>
      ))}
      <Text style={ui.hint}>Satellite traces show the outside footprint. Confirm interior garage size on site before final pricing.</Text>
      <Pressable style={[ui.primary, (saved || busy) && ui.disabled]} disabled={saved || busy} onPress={() => void save()} testID="measure-save"><Text style={ui.primaryText}>{busy ? "Saving…" : saved ? "Saved" : "Save areas"}</Text></Pressable>
      {total > 0 && lines.length ? (
        <>
          <Text style={ui.section}>Put {fmt(total)} sq ft on a line</Text>
          {lines.map((line, index) => (
            <Pressable key={`${line.name}-${index}`} style={ui.card} onPress={() => void apply(index)} disabled={busy} testID={`measure-apply-${index}`}>
              <Text style={ui.cardTitle}>{line.name}</Text>
              <Text style={ui.meta}>Now {line.qty}{line.unit ? ` ${line.unit}` : ""}</Text>
            </Pressable>
          ))}
        </>
      ) : null}
      {total > 0 && !lines.length ? <Text style={ui.hint}>Add a line from the price book first, then come back to put the square feet on it.</Text> : null}
    </ScrollView>
  );
}
