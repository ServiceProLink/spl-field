import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";

export type PhotoIssue = { kind: "job" | "estimate"; photoId: string; targetId: string; number: string; title: string | null; customerName: string | null; note: string; takenByName: string | null; createdAt: string };

/** Office / owner: issue photos waiting for someone to look. Opening one goes to the job or estimate; "Mark handled" clears it. No customer message. */
export function PhotoIssuesScreen({ onBack, onOpen, onChanged }: { onBack: () => void; onOpen: (issue: PhotoIssue) => void; onChanged: (count: number) => void }) {
  const [issues, setIssues] = useState<PhotoIssue[] | null>(null);
  const [error, setError] = useState("");

  async function load() {
    try {
      const data = await api<{ count: number; issues: PhotoIssue[] }>("/photo-issues");
      setIssues(data.issues);
      onChanged(data.count);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Issues need a connection." : err instanceof Error ? err.message : "Issues didn't load.");
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handled(issue: PhotoIssue) {
    if (!(await confirmAction("Mark handled?", "This clears the flag. Nothing is sent to anyone.", "Mark handled"))) return;
    try {
      const data = await api<{ count: number; issues: PhotoIssue[] }>(`/photo-issues/${issue.kind}/${issue.photoId}/resolve`, { method: "POST" });
      setIssues(data.issues);
      onChanged(data.count);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    }
  }

  return (
    <ScrollView contentContainerStyle={ui.pad} testID="photo-issues-screen">
      <Pressable onPress={onBack} testID="issues-back"><Text style={ui.back}>‹ Back</Text></Pressable>
      <Text style={ui.title}>Photo issues</Text>
      <Text style={ui.meta}>Issue photos from the field and estimates. The customer isn't told.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {issues && issues.length === 0 ? <Text style={ui.empty}>Nothing flagged. All clear.</Text> : null}
      {(issues ?? []).map((issue) => (
        <View key={issue.photoId} style={ui.card} testID="issue-card">
          <Text style={ui.cardTitle}>{issue.number}{issue.customerName ? ` · ${issue.customerName}` : ""}</Text>
          <Text style={[ui.body, { marginTop: 6 }]}>{issue.note}</Text>
          <Text style={ui.hint}>{issue.kind === "job" ? "Job" : "Estimate"} · {[issue.takenByName, new Date(issue.createdAt).toLocaleString()].filter(Boolean).join(" · ")}</Text>
          <View style={ui.row}>
            <Pressable style={ui.secondary} onPress={() => onOpen(issue)} accessibilityRole="button" testID="issue-open"><Text style={ui.secondaryText}>Open {issue.kind}</Text></Pressable>
            <Pressable style={ui.secondary} onPress={() => void handled(issue)} accessibilityRole="button" testID="issue-handled"><Text style={ui.secondaryText}>Mark handled</Text></Pressable>
          </View>
        </View>
      ))}
    </ScrollView>
  );
}
