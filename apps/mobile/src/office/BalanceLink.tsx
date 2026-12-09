import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../i18n";
import { formatMoney } from "@serviceprolink/shared";
import { api } from "../api";
import { confirmAction, ui } from "./ui";

type Preview = {
  invoice: { exists: boolean; number: string; total: number; depositPaid: number; balance: number };
  text: { to: string | null; body: string; blocked: string | null };
  email: { to: string | null; subject: string; blocked: string | null };
  previewNote: string | null;
  warnings: string[];
  outbound: string;
};

/** HCP "job complete: collect the balance". Shows exactly what would go out, then sends only after a confirm. */
export function BalanceLinkCard({ jobId, onSent }: { jobId: string; onSent?: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function open() {
    setBusy(true);
    setError("");
    try {
      setPreview(await api<Preview>(`/jobs/${jobId}/balance-link`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The balance link didn't load.");
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!preview) return;
    const ok = await confirmAction("Send balance link?", `${formatMoney(preview.invoice.balance)} on ${preview.invoice.number}. Text${preview.text.to ? ` to ${preview.text.to}` : ""} and email${preview.email.to ? ` to ${preview.email.to}` : ""}.`, "Send");
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ outbound: string }>(`/jobs/${jobId}/balance-link/send`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      setNotice(result.outbound === "open" ? "Balance link sent." : "Invoice created and recorded. Outbound messages are off, so nothing was delivered.");
      setPreview(null);
      onSent?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[ui.card, { marginTop: 10 }]} testID="balance-link-card">
      <Text style={ui.cardTitle}>Collect the balance</Text>
      {!preview ? (
        <>
          <Text style={ui.hint}>Job's done. Send the customer the invoice with a pay link.</Text>
          <Pressable disabled={busy} onPress={() => void open()} style={[ui.secondary, { marginTop: 8 }]} testID="balance-link-open">
            <Text style={ui.secondaryText}>{busy ? "Loading…" : "Send balance link"}</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={ui.body}>
            {preview.invoice.number} · balance {formatMoney(preview.invoice.balance)}
            {preview.invoice.depositPaid ? ` (deposit ${formatMoney(preview.invoice.depositPaid)} paid)` : ""}
          </Text>
          <Text style={[ui.meta, { marginTop: 6 }]} testID="balance-link-text">{preview.text.body}</Text>
          {preview.previewNote ? <Text style={ui.hint}>{preview.previewNote}</Text> : null}
          {preview.warnings.map((warning) => (
            <Text key={warning} style={ui.hint}>{warning}</Text>
          ))}
          <View style={[ui.row, { gap: 8, marginTop: 10 }]}>
            <Pressable disabled={busy || preview.invoice.balance <= 0.004} onPress={() => void send()} style={[ui.primary, { flex: 1 }, busy ? ui.disabled : null]} testID="balance-link-send">
              <Text style={ui.primaryText}>Send</Text>
            </Pressable>
            <Pressable onPress={() => setPreview(null)} style={[ui.secondary, { flex: 1 }]} testID="balance-link-cancel">
              <Text style={ui.secondaryText}>Cancel</Text>
            </Pressable>
          </View>
        </>
      )}
      {notice ? <Text style={ui.notice} testID="balance-link-notice">{notice}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
