import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { ui } from "./ui";

type Preview = { body: string; to: string | null; blocked: string | null; note: string | null };

/** HCP-style "Notify customer / Don't notify" after a job is scheduled or moved on Dispatch. Shows the exact Scheduled text first. */
export function NotifyCustomerPrompt({ jobId, label, onClose }: { jobId: string; label: string; onClose: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Preview>(`/jobs/${jobId}/scheduled-message`).then(setPreview).catch(() => setPreview(null));
  }, [jobId]);

  async function notify() {
    setBusy(true);
    setError("");
    try {
      const sent = await api<{ result: { status: string; error?: string }; demo: boolean }>(`/jobs/${jobId}/scheduled-message`, { method: "POST", body: JSON.stringify({}) });
      setResult(sent.demo ? "Logged on the demo. No text was delivered." : sent.result.status === "sent" ? "Scheduled text sent." : `Not sent: ${sent.result.error ?? sent.result.status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The text didn't send.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={ui.card} testID="dispatch-notify">
      <Text style={ui.cardTitle}>Notify the customer?</Text>
      <Text style={ui.hint}>{label}</Text>
      {preview ? (
        <View style={{ marginTop: 6 }}>
          <Text style={ui.hint}>{preview.to ? `Text to ${preview.to}` : "Text"}</Text>
          <Text style={ui.body}>{preview.body}</Text>
          {preview.note ? <Text style={ui.hint}>{preview.note}</Text> : null}
          {preview.blocked ? <Text style={ui.error}>{preview.blocked}</Text> : null}
        </View>
      ) : null}
      {result ? <Text style={ui.notice}>{result}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <View style={[ui.row, { marginTop: 8 }]}>
        {!result ? (
          <Pressable style={[ui.primary, { flex: 1, marginTop: 0 }, (busy || Boolean(preview?.blocked)) && ui.disabled]} disabled={busy || Boolean(preview?.blocked)} onPress={() => void notify()} testID="dispatch-notify-yes">
            <Text style={ui.primaryText}>Notify customer</Text>
          </Pressable>
        ) : null}
        <Pressable style={[ui.secondaryFit, { marginTop: 0, paddingHorizontal: 16 }]} onPress={onClose} testID="dispatch-notify-no">
          <Text style={ui.secondaryText}>{result ? "Done" : "Don't notify"}</Text>
        </Pressable>
      </View>
    </View>
  );
}
