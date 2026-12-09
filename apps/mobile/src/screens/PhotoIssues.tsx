import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { SystemSafeArea } from "../components/SystemSafeArea";
import { ApiError, api } from "../api";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { AuthImage } from "../office/Photos";
import { FlagIssueSheet } from "../office/FlagIssueSheet";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";

/**
 * Photo issues (Dec 9 2026), Housecall Pro style: flag a problem on a job with up to 3 photos, a category, urgency and
 * someone to handle it; see open / resolved issues as cards; open one to see the full photos, go to the job, and (office)
 * mark it resolved with a note. Crew can flag too, from here or from a job's photos. Nothing is sent to the customer.
 */
type Option = { key: string; label: string };
type Issue = {
  id: string;
  jobId: string;
  jobNumber: string;
  jobTitle: string | null;
  customerName: string | null;
  address: string | null;
  category: string;
  categoryLabel: string;
  note: string;
  urgency: string;
  urgencyLabel: string;
  assignedUserId: string | null;
  assignedName: string | null;
  status: "open" | "resolved";
  flaggedBy: string | null;
  flaggedByName: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolvedByName: string | null;
  resolutionNote: string | null;
  images: { id: string; path: string }[];
};
type ListData = { issues: Issue[]; open: number; resolved: number; canResolve: boolean; categories: Option[]; urgencies: Option[]; people: { id: string; name: string }[] };
type JobOption = { id: string; number: string; title: string; scheduledStart: string | null; customer: { firstName: string; lastName: string }; address1: string | null; city: string | null };
type Pick = { key: string; uri: string; base64: string; contentType: string };

const FALLBACK_CATEGORIES: Option[] = [
  { key: "damage_before", label: "Damage before work" },
  { key: "prep_problem", label: "Prep problem" },
  { key: "coating_defect", label: "Coating defect" },
  { key: "safety", label: "Safety" },
  { key: "other", label: "Other" },
];
const FALLBACK_URGENCIES: Option[] = [
  { key: "low", label: "Low" },
  { key: "normal", label: "Normal" },
  { key: "high", label: "Urgent" },
];

function when(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? `Today ${time}` : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

function urgencyColor(urgency: string) {
  return urgency === "high" ? colors.attention : urgency === "low" ? colors.muted : colors.accentText;
}

function Pill({ text, color }: { text: string; color: string }) {
  return (
    <View style={{ borderRadius: 999, borderWidth: 1, borderColor: color, paddingHorizontal: 8, paddingVertical: 2 }}>
      <Text style={{ color, fontFamily: fonts.bold, fontSize: 11 }}>{text}</Text>
    </View>
  );
}

// ---------- List screen ----------

export function PhotoIssuesScreen({ onBack, backLabel = "Back", onOpenJob, onChanged }: { onBack: () => void; backLabel?: string; onOpenJob: (jobId: string) => void; onChanged: (count: number) => void }) {
  const [data, setData] = useState<ListData | null>(null);
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [flagging, setFlagging] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api<ListData>("/photo-issue-records");
      setData(next);
      onChanged(next.open);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Photo issues need a connection." : err instanceof Error ? err.message : "Photo issues didn't load.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const shown = (data?.issues ?? []).filter((issue) => issue.status === filter);
  const detail = detailId ? (data?.issues ?? []).find((issue) => issue.id === detailId) ?? null : null;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={ui.pad} testID="photo-issues-screen">
        <Pressable onPress={onBack} testID="issues-back"><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
        <Text style={ui.title}>Photo issues</Text>
        <Text style={ui.meta}>Problems the crew or estimators found on a job, with photos, so the office can follow up. Customers never see these.</Text>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        {notice ? <Text style={ui.notice} testID="issues-notice">{notice}</Text> : null}
        <View style={[ui.row, { gap: 6, marginTop: 14 }]}>
          {(["open", "resolved"] as const).map((key) => (
            <Pressable key={key} onPress={() => setFilter(key)} style={filter === key ? [ui.chip, ui.chipOn] : ui.chip} testID={`issues-filter-${key}`}>
              <Text style={filter === key ? ui.chipOnText : ui.chipText}>{key === "open" ? `Open (${data?.open ?? 0})` : `Resolved (${data?.resolved ?? 0})`}</Text>
            </Pressable>
          ))}
        </View>
        {data && shown.length === 0 ? (
          <Text style={ui.empty}>{filter === "open" ? "No open issues. Tap “Flag a photo issue” to report a problem on a job." : "No resolved issues yet."}</Text>
        ) : null}
        {shown.map((issue) => (
          <Pressable key={issue.id} onPress={() => setDetailId(issue.id)} accessibilityRole="button" style={[ui.card, { flexDirection: "row", gap: 12 }]} testID={`issue-card-${issue.id}`}>
            <View style={{ width: 84, height: 84, borderRadius: 8, overflow: "hidden", backgroundColor: colors.line, alignItems: "center", justifyContent: "center" }}>
              {issue.images[0] ? <AuthImage path={issue.images[0].path} size={84} /> : <Ionicons name="image-outline" size={28} color={colors.muted} />}
            </View>
            <View style={{ flex: 1 }}>
              <View style={ui.between}>
                <Text style={[ui.cardTitle, { flex: 1 }]} numberOfLines={1}>{issue.customerName || issue.jobTitle || issue.jobNumber}</Text>
                <Pill text={issue.status === "open" ? "Open" : "Resolved"} color={issue.status === "open" ? colors.attention : colors.complete} />
              </View>
              <Text style={ui.hint}>{[issue.jobNumber, issue.jobTitle].filter(Boolean).join(" · ")}</Text>
              <View style={[ui.row, { gap: 6, marginTop: 4, flexWrap: "wrap" }]}>
                <Pill text={issue.categoryLabel} color={colors.ink} />
                {issue.urgency !== "normal" ? <Pill text={issue.urgencyLabel} color={urgencyColor(issue.urgency)} /> : null}
              </View>
              {issue.note ? <Text style={[ui.body, { marginTop: 4 }]} numberOfLines={2}>{issue.note}</Text> : null}
              <Text style={ui.hint}>Flagged by {issue.flaggedByName ?? "someone"} · {when(issue.createdAt)}{issue.assignedName ? ` · For ${issue.assignedName}` : ""}</Text>
            </View>
          </Pressable>
        ))}
      </ScrollView>
      <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.panel }}>
        <Pressable onPress={() => { setNotice(""); setFlagging(true); }} style={[ui.primary, { marginTop: 0 }]} testID="issues-flag">
          <Text style={ui.primaryText}>+ Flag a photo issue</Text>
        </Pressable>
      </View>

      <FlagIssueSheet
        visible={flagging}
        onClose={() => setFlagging(false)}
        onFlagged={() => {
          setFlagging(false);
          setFilter("open");
          setNotice("Issue flagged. The office can see it here.");
          void load();
        }}
      />
      <IssueDetail
        issue={detail}
        canResolve={Boolean(data?.canResolve)}
        onClose={() => setDetailId(null)}
        onOpenJob={(jobId) => { setDetailId(null); onOpenJob(jobId); }}
        onChanged={(message) => { setNotice(message); void load(); }}
      />
    </View>
  );
}

function IssueDetail({ issue, canResolve, onClose, onOpenJob, onChanged }: { issue: Issue | null; canResolve: boolean; onClose: () => void; onOpenJob: (jobId: string) => void; onChanged: (message: string) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [photoIndex, setPhotoIndex] = useState(0);
  useEffect(() => {
    setNote("");
    setError("");
    setPhotoIndex(0);
  }, [issue?.id]);

  async function resolve(reopen: boolean) {
    if (!issue) return;
    setBusy(true);
    setError("");
    try {
      await api(`/photo-issue-records/${issue.id}/resolve`, { method: "POST", body: JSON.stringify({ note: note.trim() || null, reopen }) });
      onChanged(reopen ? "Issue reopened." : "Issue marked resolved.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={Boolean(issue)} animationType="slide" onRequestClose={onClose}>
      <SystemSafeArea style={{ flex: 1, backgroundColor: colors.paper }}>
        {issue ? (
          <KeyboardScrollView style={{ flex: 1 }} contentContainerStyle={[ui.pad, { paddingBottom: 40 }]} keyboardShouldPersistTaps="handled" testID="issue-detail">
            <Pressable onPress={onClose} testID="issue-detail-back"><Text style={ui.back}>‹ Photo issues</Text></Pressable>
            <View style={ui.between}>
              <Text style={[ui.title, { flex: 1 }]} numberOfLines={2}>{issue.customerName || issue.jobTitle || issue.jobNumber}</Text>
              <Pill text={issue.status === "open" ? "Open" : "Resolved"} color={issue.status === "open" ? colors.attention : colors.complete} />
            </View>
            <Text style={ui.meta}>{[issue.jobNumber, issue.jobTitle, issue.address].filter(Boolean).join(" · ")}</Text>

            {issue.images.length ? (
              <View style={{ marginTop: 12, borderRadius: 12, overflow: "hidden", backgroundColor: colors.line }}>
                <AuthImage path={issue.images[Math.min(photoIndex, issue.images.length - 1)]!.path} contain />
              </View>
            ) : (
              <Text style={ui.hint}>No photos on this issue.</Text>
            )}
            {issue.images.length > 1 ? (
              <View style={[ui.row, { gap: 8, marginTop: 8 }]}>
                {issue.images.map((image, index) => (
                  <Pressable key={image.id} onPress={() => setPhotoIndex(index)} style={{ borderWidth: 2, borderColor: index === photoIndex ? colors.accent : "transparent", borderRadius: 8, overflow: "hidden" }}>
                    <AuthImage path={image.path} size={64} />
                  </Pressable>
                ))}
              </View>
            ) : null}

            <View style={[ui.card]}>
              <View style={[ui.row, { gap: 6, flexWrap: "wrap" }]}>
                <Pill text={issue.categoryLabel} color={colors.ink} />
                <Pill text={issue.urgency === "high" ? "Urgent" : `${issue.urgencyLabel} urgency`} color={urgencyColor(issue.urgency)} />
              </View>
              {issue.note ? <Text style={[ui.body, { marginTop: 8 }]}>{issue.note}</Text> : null}
              <Text style={ui.hint}>Flagged by {issue.flaggedByName ?? "someone"} · {when(issue.createdAt)}</Text>
              {issue.assignedName ? <Text style={ui.hint}>Assigned to {issue.assignedName}</Text> : null}
              {issue.status === "resolved" ? (
                <Text style={[ui.hint, { color: colors.complete }]}>Resolved{issue.resolvedByName ? ` by ${issue.resolvedByName}` : ""}{issue.resolvedAt ? ` · ${when(issue.resolvedAt)}` : ""}{issue.resolutionNote ? ` · ${issue.resolutionNote}` : ""}</Text>
              ) : null}
            </View>

            <Pressable onPress={() => onOpenJob(issue.jobId)} style={ui.secondary} testID="issue-open-job"><Text style={ui.secondaryText}>Open job {issue.jobNumber}</Text></Pressable>

            {error ? <Text style={ui.error}>{error}</Text> : null}
            {canResolve && issue.status === "open" ? (
              <>
                <Text style={ui.section}>Resolve</Text>
                <TextInput value={note} onChangeText={setNote} placeholder="What was done? (optional)" style={ui.input} maxLength={500} testID="issue-resolve-note" />
                <Pressable disabled={busy} onPress={() => void resolve(false)} style={[ui.primary, busy && ui.disabled]} testID="issue-resolve"><Text style={ui.primaryText}>Mark resolved</Text></Pressable>
              </>
            ) : null}
            {canResolve && issue.status === "resolved" ? (
              <Pressable disabled={busy} onPress={() => void resolve(true)} style={ui.secondary} testID="issue-reopen"><Text style={ui.secondaryText}>Reopen issue</Text></Pressable>
            ) : null}
          </KeyboardScrollView>
        ) : null}
      </SystemSafeArea>
    </Modal>
  );
}
