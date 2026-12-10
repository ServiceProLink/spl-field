import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors } from "../theme";

/**
 * HCP gaps 6 and 9: estimate follow-ups and invoice reminders.
 * The app queues each one as a draft. Nothing reaches a customer until someone here taps Approve & send,
 * and that still goes through the company's normal delivery rules.
 */
type Draft = {
  id: string;
  kind: "estimate_followup" | "invoice_reminder" | "review_request";
  refId: string;
  refNumber: string;
  customerName: string;
  step: number;
  channel: "text" | "email";
  to: string | null;
  subject: string | null;
  body: string;
  status: string;
  dueAt: string;
  resultStatus: string | null;
};
type Settings = { estimateFollowups: boolean; invoiceReminders: boolean; reminderEveryDays: number; reminderMax: number; reviewRequests?: boolean; reviewDelayHours?: number };

const KIND_LABEL: Record<Draft["kind"], string> = { estimate_followup: "Estimate follow-up", invoice_reminder: "Invoice reminder", review_request: "Review request" };
const RESULT_LABEL: Record<string, string> = { sent: "Sent", draft: "Saved as a draft in GoHighLevel", blocked: "Recorded. Outbound texting is off, so nothing was delivered" };

export function FollowUpsScreen({ onBack, onOpenEstimate, onOpenInvoice, onOpenJob }: { onBack: () => void; onOpenEstimate?: (id: string) => void; onOpenInvoice?: (id: string) => void; onOpenJob?: (id: string) => void }) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, s] = await Promise.all([api<{ drafts: Draft[] }>("/approval-drafts"), api<{ settings: Settings }>("/approval-drafts/settings")]);
      setDrafts(list.drafts);
      setSettings(s.settings);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Follow-ups didn't load.");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(change: Partial<Settings>) {
    try {
      const next = await api<{ settings: Settings }>("/approval-drafts/settings", { method: "PATCH", body: JSON.stringify(change) });
      setSettings(next.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That setting didn't save.");
    }
  }

  async function approve(draft: Draft) {
    const ok = await confirmAction("Approve and send?", `This ${draft.channel === "text" ? "text" : "email"} goes to ${draft.customerName}${draft.to ? ` (${draft.to})` : ""}.`, "Approve & send");
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      const body = editing[draft.id];
      const result = await api<{ delivery: string }>(`/approval-drafts/${draft.id}/approve`, { method: "POST", body: JSON.stringify(body !== undefined ? { body } : {}) });
      setNotice(RESULT_LABEL[result.delivery] ?? "Done.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  async function skip(draft: Draft) {
    setBusy(true);
    try {
      await api(`/approval-drafts/${draft.id}/skip`, { method: "POST", body: "{}" });
      setNotice("Skipped. Nothing was sent.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="followups-screen">
      <Pressable onPress={onBack} testID="followups-back">
        <Text style={ui.back}>‹ More</Text>
      </Pressable>
      <Text style={ui.title}>Follow-ups</Text>
      <Text style={ui.meta}>Estimate follow-ups and invoice reminders wait here. Nothing goes to a customer until you approve it.</Text>

      {settings ? (
        <View style={[ui.card, { marginTop: 14 }]} testID="followups-settings">
          <View style={ui.between}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={ui.cardTitle}>Estimate follow-ups</Text>
              <Text style={ui.hint}>Drafts 1, 3 and 5 days after an estimate is sent, while it waits on the customer.</Text>
            </View>
            <Switch value={settings.estimateFollowups} onValueChange={(value) => void save({ estimateFollowups: value })} testID="followups-toggle-estimates" />
          </View>
          <View style={[ui.between, { marginTop: 12 }]}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={ui.cardTitle}>Invoice reminders</Text>
              <Text style={ui.hint}>Drafts the day after an invoice is past due, then every {settings.reminderEveryDays} days (up to {settings.reminderMax}).</Text>
            </View>
            <Switch value={settings.invoiceReminders} onValueChange={(value) => void save({ invoiceReminders: value })} testID="followups-toggle-invoices" />
          </View>
          {settings.invoiceReminders ? (
            <View style={[ui.row, { flexWrap: "wrap", gap: 8, marginTop: 10 }]}>
              <Text style={ui.label}>Repeat every</Text>
              {[3, 7, 14].map((days) => (
                <Pressable key={days} onPress={() => void save({ reminderEveryDays: days })} style={settings.reminderEveryDays === days ? ui.chipOn : ui.chip} testID={`followups-every-${days}`}>
                  <Text style={settings.reminderEveryDays === days ? ui.chipOnText : ui.chipText}>{days} days</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={[ui.between, { marginTop: 12 }]}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={ui.cardTitle}>Review requests</Text>
              <Text style={ui.hint}>A draft asking for a review when a job is finished{settings.reviewDelayHours ? `, ${settings.reviewDelayHours < 24 ? `${settings.reviewDelayHours} hours` : `${settings.reviewDelayHours / 24} day(s)`} later` : ""}. Only jobs finished after you turn this on.</Text>
            </View>
            <Switch value={Boolean(settings.reviewRequests)} onValueChange={(value) => void save({ reviewRequests: value })} testID="followups-toggle-reviews" />
          </View>
          {settings.reviewRequests ? (
            <View style={[ui.row, { flexWrap: "wrap", gap: 8, marginTop: 10 }]}>
              <Text style={ui.label}>Wait</Text>
              {[0, 2, 24, 48].map((hours) => (
                <Pressable key={hours} onPress={() => void save({ reviewDelayHours: hours })} style={(settings.reviewDelayHours ?? 0) === hours ? ui.chipOn : ui.chip} testID={`followups-review-wait-${hours}`}>
                  <Text style={(settings.reviewDelayHours ?? 0) === hours ? ui.chipOnText : ui.chipText}>{hours === 0 ? "No wait" : hours < 24 ? `${hours} hrs` : `${hours / 24} day${hours > 24 ? "s" : ""}`}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {notice ? <Text style={[ui.notice, { marginTop: 12 }]} testID="followups-notice">{notice}</Text> : null}
      {error ? <Text style={[ui.error, { marginTop: 12 }]} testID="followups-error">{error}</Text> : null}

      <Text style={ui.section}>Waiting for approval ({drafts.length})</Text>
      {loaded && !drafts.length ? <Text style={ui.empty} testID="followups-empty">Nothing waiting. New drafts show up here when they're due.</Text> : null}
      {drafts.map((draft) => {
        const text = editing[draft.id] ?? draft.body;
        return (
          <View key={draft.id} style={[ui.card, { marginTop: 10 }]} testID={`followup-${draft.id}`}>
            <Text style={[ui.hint, { color: colors.accentText }]}>
              {KIND_LABEL[draft.kind]} · {draft.kind === "estimate_followup" ? `#${draft.step} of 3` : draft.kind === "review_request" ? "after the job" : `#${draft.step}`} · {draft.channel === "text" ? "Text" : "Email"}
            </Text>
            <Pressable onPress={() => (draft.kind === "estimate_followup" ? onOpenEstimate?.(draft.refId) : draft.kind === "review_request" ? onOpenJob?.(draft.refId) : onOpenInvoice?.(draft.refId))}>
              <Text style={ui.cardTitle}>
                {draft.customerName} · {draft.refNumber}
              </Text>
            </Pressable>
            <Text style={ui.meta}>To {draft.to ?? "no contact on file"} · due {new Date(draft.dueAt).toLocaleDateString()}</Text>
            {draft.subject ? <Text style={[ui.meta, { marginTop: 4 }]}>Subject: {draft.subject}</Text> : null}
            <TextInput
              multiline
              value={text}
              onChangeText={(value) => setEditing((current) => ({ ...current, [draft.id]: value }))}
              style={[ui.input, { minHeight: 90, marginTop: 8, textAlignVertical: "top" }]}
              testID={`followup-body-${draft.id}`}
            />
            <View style={[ui.row, { gap: 8, marginTop: 10 }]}>
              <Pressable disabled={busy || !text.trim()} onPress={() => void approve(draft)} style={[ui.primary, { flex: 1 }, busy ? ui.disabled : null]} testID={`followup-approve-${draft.id}`}>
                <Text style={ui.primaryText}>Approve & send</Text>
              </Pressable>
              <Pressable disabled={busy} onPress={() => void skip(draft)} style={[ui.secondary, { flex: 1 }]} testID={`followup-skip-${draft.id}`}>
                <Text style={ui.secondaryText}>Skip</Text>
              </Pressable>
            </View>
          </View>
        );
      })}
    </KeyboardScrollView>
  );
}
