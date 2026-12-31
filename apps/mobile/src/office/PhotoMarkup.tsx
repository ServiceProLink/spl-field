import { useEffect, useRef, useState } from "react";
import { Image, Modal, PanResponder, Platform, Pressable, View } from "react-native";
import Svg, { Polyline } from "react-native-svg";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { api } from "../api";
import { loadMedia } from "../media";
import { Text } from "../i18n";
import { colors, fonts } from "../theme";
import { ui } from "./ui";

/**
 * Photo markup (HCP gaps round 2, Dec 9 2026): draw arrows, circles and notes on a job or estimate photo with a finger.
 * The original photo is never changed; the drawing is saved as lines (0–1 coordinates) and drawn on top wherever the photo is viewed.
 */
export type Stroke = { color: string; width: number; points: [number, number][] };
const COLORS = ["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ffffff", "#000000"];

function useAuthSource(path: string) {
  const [source, setSource] = useState<{ uri: string; headers?: Record<string, string> } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    void loadMedia(path).then(async (media) => {
      if (!media || !live) return;
      if (Platform.OS === "web") {
        const res = await fetch(media.uri, media.headers ? { headers: media.headers } : undefined).catch(() => null);
        const blob = res && res.ok ? await res.blob() : null;
        if (!blob || !live) return;
        made = URL.createObjectURL(blob);
        setSource({ uri: made });
        Image.getSize(made, (w, h) => live && setSize({ w, h }), () => live && setSize({ w: 4, h: 3 }));
      } else {
        setSource(media);
        const success = (w: number, h: number) => { if (live) setSize({ w, h }); };
        const failure = () => { if (live) setSize({ w: 4, h: 3 }); };
        if (media.headers) Image.getSizeWithHeaders(media.uri, media.headers, success, failure);
        else Image.getSize(media.uri, success, failure);
      }
    }).catch(() => undefined);
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);
  return { source, size };
}

function fit(size: { w: number; h: number } | null, maxW: number, maxH: number) {
  if (!size) return { width: maxW, height: Math.min(maxH, maxW * 0.75) };
  const scale = Math.min(maxW / size.w, maxH / size.h);
  return { width: Math.round(size.w * scale), height: Math.round(size.h * scale) };
}

function StrokeLayer({ strokes, width, height }: { strokes: Stroke[]; width: number; height: number }) {
  return (
    <Svg width={width} height={height} style={{ position: "absolute", left: 0, top: 0 }} pointerEvents="none">
      {strokes.map((s, i) => (
        <Polyline key={i} points={s.points.map(([x, y]) => `${x * width},${y * height}`).join(" ")} fill="none" stroke={s.color} strokeWidth={s.width} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </Svg>
  );
}

/** The photo at its true shape with the saved drawing on top (used in the photo viewer). */
export function MarkedPhoto({ path, strokes, maxWidth, maxHeight }: { path: string; strokes: Stroke[]; maxWidth: number; maxHeight: number }) {
  const { source, size } = useAuthSource(path);
  const box = fit(size, maxWidth, maxHeight);
  return (
    <View style={[box, { alignSelf: "center", backgroundColor: colors.line }]}>
      {source ? <Image source={source} style={box} resizeMode="stretch" accessibilityLabel="Job photo" /> : null}
      <StrokeLayer strokes={strokes} width={box.width} height={box.height} />
    </View>
  );
}

export function MarkupEditor({ visible, kind, photoId, path, initial, maxWidth, maxHeight, onClose, onSaved }: { visible: boolean; kind: "job" | "estimate"; photoId: string; path: string; initial: Stroke[]; maxWidth: number; maxHeight: number; onClose: () => void; onSaved: (strokes: Stroke[]) => void }) {
  const { source, size } = useAuthSource(path);
  const box = fit(size, maxWidth, maxHeight);
  const [strokes, setStrokes] = useState<Stroke[]>(initial);
  const [color, setColor] = useState(COLORS[0]!);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef<Stroke | null>(null);
  const boxRef = useRef(box);
  boxRef.current = box;
  const colorRef = useRef(color);
  colorRef.current = color;
  useEffect(() => {
    if (visible) setStrokes(initial);
  }, [visible]);

  const point = (x: number, y: number): [number, number] => [Math.min(1, Math.max(0, x / boxRef.current.width)), Math.min(1, Math.max(0, y / boxRef.current.height))];
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        live.current = { color: colorRef.current, width: 5, points: [point(e.nativeEvent.locationX, e.nativeEvent.locationY)] };
        setStrokes((all) => [...all, live.current!]);
      },
      onPanResponderMove: (e) => {
        if (!live.current) return;
        live.current.points.push(point(e.nativeEvent.locationX, e.nativeEvent.locationY));
        const current = live.current;
        setStrokes((all) => [...all.slice(0, -1), { ...current, points: [...current.points] }]);
      },
      onPanResponderRelease: () => {
        live.current = null;
      },
    }),
  ).current;

  async function save() {
    setBusy(true);
    setError("");
    try {
      const d = await api<{ strokes: Stroke[] }>(`/photo-markup/${kind}/${photoId}`, { method: "PUT", body: JSON.stringify({ strokes }) });
      onSaved(d.strokes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1, backgroundColor: colors.navy, padding: 16, justifyContent: "center" }}>
        <Text style={{ color: colors.white, fontFamily: fonts.bold, fontSize: 18, marginBottom: 8 }}>Mark up photo</Text>
        <View style={[box, { alignSelf: "center", backgroundColor: colors.line }]} {...responder.panHandlers} testID="markup-canvas">
          {source ? <Image source={source} style={box} resizeMode="stretch" /> : null}
          <StrokeLayer strokes={strokes} width={box.width} height={box.height} />
        </View>
        <View style={{ flexDirection: "row", gap: 10, marginTop: 12, justifyContent: "center" }}>
          {COLORS.map((c) => (
            <Pressable key={c} onPress={() => setColor(c)} accessibilityLabel={`Color ${c}`} style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: c, borderWidth: color === c ? 3 : 1, borderColor: color === c ? colors.accent : colors.navyMuted }} />
          ))}
        </View>
        <View style={[ui.row, { marginTop: 12 }]}>
          <Pressable style={[ui.secondary, { flex: 1 }]} onPress={() => setStrokes((all) => all.slice(0, -1))} testID="markup-undo"><Text style={ui.secondaryText}>Undo</Text></Pressable>
          <Pressable style={[ui.secondary, { flex: 1 }]} onPress={() => setStrokes([])}><Text style={ui.secondaryText}>Clear</Text></Pressable>
        </View>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void save()} testID="markup-save"><Text style={ui.primaryText}>{busy ? "Saving…" : "Save markup"}</Text></Pressable>
        <Pressable onPress={onClose}><Text style={{ color: colors.white, textAlign: "center", marginTop: 14, fontFamily: fonts.semibold }}>Cancel</Text></Pressable>
      </SystemSafeArea>
    </Modal>
  );
}
