import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Linking, Pressable, Share, View } from "react-native";
import { Text } from "../i18n";
import { api, isDemoSession, isPublicDemoSession } from "../api";
import { ui } from "./ui";

/** Creates a homeowner /m/<token> link and always shows the result next to the button. */
export function SelfMeasureShare({ estimateId }: { estimateId: string }) {
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const demo = isDemoSession() || isPublicDemoSession();

  async function create() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await api<{ share: { url: string } }>("/measure-shares", { method: "POST", body: JSON.stringify({ estimateId }) });
      const next = data.share?.url?.trim();
      if (!next) throw new Error("The self-measure link didn't come back. Try again.");
      setUrl(next);
      setMessage(demo
        ? "Demo: link created. Nothing is sent. Preview the homeowner page below."
        : "Link ready. Nothing is texted from this button. Copy or share it with the homeowner.");
    } catch (err) {
      setUrl("");
      setError(err instanceof Error ? err.message : "Couldn't create the self-measure link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View testID="self-measure-share">
      <Pressable style={ui.secondary} onPress={() => void create()} disabled={busy} testID="create-self-measure">
        <Text style={ui.secondaryText}>{busy ? "Creating link…" : "Homeowner self-measure link"}</Text>
      </Pressable>
      {error ? <Text style={ui.error} testID="self-measure-error">{error}</Text> : null}
      {message ? <Text style={ui.notice} testID="self-measure-notice">{message}</Text> : null}
      {url ? (
        <View style={{ marginTop: 6, gap: 6 }} testID="self-measure-preview">
          <Text style={ui.body} selectable>{url}</Text>
          <View style={ui.row}>
            <Pressable style={ui.secondary} testID="self-measure-copy" onPress={() => void Clipboard.setStringAsync(url).then(() => setMessage(demo ? "Demo: link copied. Nothing is sent." : "Link copied."))}>
              <Text style={ui.secondaryText}>Copy link</Text>
            </Pressable>
            <Pressable style={ui.secondary} testID="self-measure-share-sheet" onPress={() => void Share.share({ message: url, url })}>
              <Text style={ui.secondaryText}>Share</Text>
            </Pressable>
            <Pressable style={ui.secondary} testID="self-measure-open" onPress={() => void Linking.openURL(url)}>
              <Text style={ui.secondaryText}>Open</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}
