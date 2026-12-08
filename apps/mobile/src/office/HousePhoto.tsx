import { useEffect, useState } from "react";
import { Image, Text, View } from "react-native";
import { api } from "../api";
import { colors } from "../theme";
import { ui } from "./ui";

type PhotoResponse =
  | { found: true; source: "streetview" | "satellite"; contentType: string; imageBase64: string; attribution: string }
  | { found: false; reason?: string };

/** Photo of the property. Street View when Google has it enabled; otherwise a satellite image. */
export function HousePhoto({ address }: { address: string }) {
  const [uri, setUri] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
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
    void api<PhotoResponse>(`/geocode/house-photo?q=${encodeURIComponent(query)}`)
      .then((data) => {
        if (cancelled) return;
        if (!data.found || !data.imageBase64) {
          setUri(null);
          setState("missing");
          return;
        }
        setUri(`data:${data.contentType};base64,${data.imageBase64}`);
        setCaption(data.source === "streetview" ? "Street View" : "Satellite view");
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) {
          setUri(null);
          setState("missing");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [address]);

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
      <Image source={{ uri }} style={{ width: "100%", height: 180, borderRadius: 10, backgroundColor: colors.line }} resizeMode="cover" accessibilityLabel={`Photo of ${address}`} />
      <Text style={ui.hint}>{caption}</Text>
    </View>
  );
}
