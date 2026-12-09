import { useEffect, useState } from "react";
import { Image, View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { colors } from "../theme";
import { ui } from "./ui";

type PhotoResponse =
  | { found: true; source: "streetview" | "satellite"; contentType: string; imageBase64: string; attribution: string; exact?: boolean; marker?: { x: number; y: number } | null }
  | { found: false; reason?: string };

/** Photo of the property. Street View when Google has it enabled; otherwise a satellite image. */
export function HousePhoto({ address, estimateId }: { address: string; estimateId?: string }) {
  const [uri, setUri] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [marker, setMarker] = useState<{ x: number; y: number } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "missing">("idle");

  useEffect(() => {
    const query = address.trim();
    if (query.length < 5) {
      setUri(null);
      setState("idle");
      return;
    }
    let cancelled = false;
    setState("loading");
    // Short wait so picking a suggestion (which saves Google's point for that exact house) lands first.
    const timer = setTimeout(() => void api<PhotoResponse>(`/geocode/house-photo?q=${encodeURIComponent(query)}${estimateId ? `&estimateId=${encodeURIComponent(estimateId)}` : ""}`)
      .then((data) => {
        if (cancelled) return;
        if (!data.found || !data.imageBase64) {
          setUri(null);
          setState("missing");
          return;
        }
        setUri(`data:${data.contentType};base64,${data.imageBase64}`);
        setMarker(data.marker ?? null);
        setCaption(`${data.source === "streetview" ? "Street View" : "Satellite view, pin on the house"}${data.exact === false ? " · Approximate spot. Check the house number." : ""}`);
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) {
          setUri(null);
          setState("missing");
        }
      }), 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [address, estimateId]);

  if (state === "idle") return null;
  if (state === "loading") {
    return (
      <View style={{ marginTop: 8 }} testID="house-photo-loading">
        <Text style={ui.hint}>Loading photo of the house…</Text>
      </View>
    );
  }
  if (state === "missing" || !uri) {
    return (
      <View style={{ marginTop: 8 }} testID="house-photo-missing">
        <Text style={ui.hint}>No photo of this address yet.</Text>
      </View>
    );
  }
  return (
    <View style={{ marginTop: 8 }} testID="house-photo">
      <View>
        <Image source={{ uri }} style={{ width: "100%", height: 180, borderRadius: 10, backgroundColor: colors.line }} resizeMode="cover" accessibilityLabel={`Photo of ${address}`} />
        {marker ? (
          <View pointerEvents="none" testID="house-photo-marker" style={{ position: "absolute", left: `${marker.x * 100}%`, top: `${marker.y * 100}%`, transform: [{ translateX: -11 }, { translateY: -26 }], alignItems: "center" }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: colors.accent, borderWidth: 3, borderColor: colors.white }} />
            <View style={{ width: 3, height: 6, backgroundColor: colors.white }} />
          </View>
        ) : null}
      </View>
      <Text style={ui.hint}>{caption}</Text>
    </View>
  );
}
