import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "./ui";
import { displayPhone } from "@serviceprolink/shared";

export type ReceiptPreview = {
  paymentId: string;
  alreadySent: boolean;
  lastSentAt: string | null;
  lastSentBy: string | null;
  payUrl: string;
  email: { to: string | null; subject: string; body: string; blocked: string | null; maxLength: number };
  text: { to: string | null; body: string; footer: string; blocked: string | null; maxLength: number };
  outbound: "open" | "blocked";
};

const withLink = (body: string, url: string) => (body.includes(url) ? body : `${body}\n${url}`);

/** Editable text + email receipt, same pattern as On my way and invoice send. */
export function SendReceiptCard({
  preview,
  onClose,
  onSent,
  onError,
}: {
  preview: ReceiptPreview;
  onClose: () => void;
  onSent: (notice: string) => void;
  onError: (message: string) => void;
}) {
  const [textBody, setTextBody] = useState(preview.text.body);
  const [emailBody, setEmailBody] = useState(preview.email.body);
  const [sendText, setSendText] = useState(!preview.text.blocked);
  const [sendEmail, setSendEmail] = useState(!preview.email.blocked);
  const [busy, setBusy] = useState(false);

  async function send() {
    const t = textBody.trim();
    const e = emailBody.trim();
    if (!sendText && !sendEmail) return onError("Pick text, email, or both.");
    if ((sendText && !t) || (sendEmail && !e)) return onError("Write the message before sending.");
    const parts = [
      sendText ? `TEXT to ${preview.text.to ? displayPhone(preview.text.to) : "the customer"}:\n${withLink(t, preview.payUrl)}\n\n${preview.text.footer}` : "",
      sendEmail ? `EMAIL to ${preview.email.to ?? "the customer"} — ${preview.email.subject}:\n${withLink(e, preview.payUrl)}` : "",
    ].filter(Boolean);
    const title = preview.alreadySent ? "Resend receipt?" : "Send receipt?";
    if (!(await confirmAction(title, parts.join("\n\n———\n\n"), preview.alreadySent ? "Resend" : "Send"))) return;
    setBusy(true);
    try {
      const data = await api<{ messages: { status: string; reason?: string | null }[]; outbound?: string }>(`/payments/${preview.paymentId}/receipt`, {
        method: "POST",
        body: JSON.stringify({ confirm: true, text: sendText, email: sendEmail, textBody: sendText ? t : undefined, emailBody: sendEmail ? e : undefined }),
      });
      const statuses = (data.messages ?? []).map((m) => m.status).join(", ");
      onSent(data.outbound === "blocked" ? `Saved as a receipt. Outbound messages are off on this server, so nothing reached the customer (${statuses}).` : `Receipt sent (${statuses}).`);
      onClose();
    } catch (err) {
      onError(err instanceof ApiError && err.status === 0 ? "Offline. Sending a receipt needs a connection." : err instanceof Error ? err.message : "The receipt didn't send.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={ui.card} testID="send-receipt">
      <Text style={ui.cardTitle}>{preview.alreadySent ? "Resend receipt" : "Send receipt"}</Text>
      {preview.alreadySent && preview.lastSentAt ? <Text style={ui.hint}>Last sent {preview.lastSentAt.slice(0, 16).replace("T", " ")}{preview.lastSentBy ? ` by ${preview.lastSentBy}` : ""}.</Text> : null}
      <Pressable onPress={() => !preview.text.blocked && setSendText(!sendText)} style={[ui.row, { marginTop: 8 }]} testID="receipt-toggle-text">
        <Text style={ui.body}>{sendText ? "☑" : "☐"} Text {preview.text.to ? `to ${displayPhone(preview.text.to)}` : ""}</Text>
      </Pressable>
      {preview.text.blocked ? <Text style={ui.error}>{preview.text.blocked}</Text> : null}
      {sendText && !preview.text.blocked ? (
        <>
          <TextInput testID="receipt-text-body" style={[ui.input, { minHeight: 100, textAlignVertical: "top" }]} multiline value={textBody} maxLength={preview.text.maxLength} onChangeText={setTextBody} />
          <Text style={ui.hint}>"{preview.text.footer}" is added at the end. The link is kept even if you delete it.</Text>
        </>
      ) : null}
      <Pressable onPress={() => !preview.email.blocked && setSendEmail(!sendEmail)} style={[ui.row, { marginTop: 8 }]} testID="receipt-toggle-email">
        <Text style={ui.body}>{sendEmail ? "☑" : "☐"} Email {preview.email.to ? `to ${preview.email.to}` : ""}</Text>
      </Pressable>
      {preview.email.blocked ? <Text style={ui.error}>{preview.email.blocked}</Text> : null}
      {sendEmail && !preview.email.blocked ? (
        <TextInput testID="receipt-email-body" style={[ui.input, { minHeight: 120, textAlignVertical: "top" }]} multiline value={emailBody} maxLength={preview.email.maxLength} onChangeText={setEmailBody} />
      ) : null}
      <View style={[ui.row, { marginTop: 8 }]}>
        <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void send()} testID="receipt-send">
          <Text style={ui.primaryText}>{busy ? "Sending…" : preview.alreadySent ? "Resend receipt" : "Send receipt"}</Text>
        </Pressable>
        <Pressable style={ui.secondary} onPress={onClose}><Text style={ui.secondaryText}>Not now</Text></Pressable>
      </View>
    </View>
  );
}

export async function loadReceipt(paymentId: string): Promise<ReceiptPreview> {
  return (await api<{ receipt: ReceiptPreview }>(`/payments/${paymentId}/receipt`)).receipt;
}
