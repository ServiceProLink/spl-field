import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { colors } from "../theme";
import { ui } from "./ui";
import { WalkAndTalkCard } from "./WalkAndTalk";
import { featureOn } from "../features";

type Member = { id: string; name: string };
type Attachment = { id: string; caption: string | null; createdAt: string };
type Lead = {
  id: string;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
  tags?: string[];
  attachmentCount?: number;
  notes?: string | null;
};

export function LeadExtras({ lead, members, onUpdated, onOpenEstimate }: { lead: Lead; members: Member[]; onUpdated: () => void; onOpenEstimate?: (estimateId: string) => void }) {
  const [tags, setTags] = useState((lead.tags ?? []).join(", "));
  const [assignee, setAssignee] = useState<string | null>(lead.assigneeUserId ?? null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draftTag, setDraftTag] = useState("");

  useEffect(() => {
    setTags((lead.tags ?? []).join(", "));
    setAssignee(lead.assigneeUserId ?? null);
  }, [lead.id, lead.assigneeUserId, (lead.tags ?? []).join(",")]);

  useEffect(() => {
    api<{ attachments: Attachment[] }>(`/leads/${lead.id}/attachments`)
      .then((data) => setAttachments(data.attachments))
      .catch(() => setAttachments([]));
  }, [lead.id, lead.attachmentCount]);

  async function save(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      await api(`/leads/${lead.id}`, { method: "PATCH", body: JSON.stringify(body) });
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. This needs a connection." : err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function addPhoto() {
    const picked = await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.5, mediaTypes: ["images"] });
    if (picked.canceled || !picked.assets[0]?.base64) return;
    const asset = picked.assets[0];
    setBusy(true);
    setError("");
    try {
      await api(`/leads/${lead.id}/attachments`, {
        method: "POST",
        body: JSON.stringify({ contentType: asset.mimeType || "image/jpeg", dataBase64: asset.base64, caption: asset.fileName || null }),
      });
      const data = await api<{ attachments: Attachment[] }>(`/leads/${lead.id}/attachments`);
      setAttachments(data.attachments);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The photo didn't upload.");
    } finally {
      setBusy(false);
    }
  }

  function addTag() {
    const next = draftTag.trim();
    if (!next) return;
    const list = [...new Set([...(lead.tags ?? []), next])];
    setDraftTag("");
    void save({ tags: list });
  }

  return (
    <View style={{ marginTop: 8 }} testID={`lead-extras-${lead.id}`}>
      {lead.notes ? <Text style={ui.body}>{lead.notes}</Text> : null}
      {onOpenEstimate && featureOn("voiceToEstimate") ? <WalkAndTalkCard leadId={lead.id} onApplied={onOpenEstimate} /> : null}
      <Text style={[ui.label, { marginTop: 8 }]}>Assigned to</Text>
      <View style={[ui.row, { flexWrap: "wrap", marginTop: 4 }]}>
        <Pressable testID={`lead-assignee-none-${lead.id}`} disabled={busy} onPress={() => void save({ assigneeUserId: null })} style={{ borderWidth: 1, borderColor: assignee === null ? colors.accent : colors.line, backgroundColor: assignee === null ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 }}>
          <Text style={assignee === null ? ui.chipOnText : ui.secondaryText}>Unassigned</Text>
        </Pressable>
        {members.map((member) => (
          <Pressable key={member.id} testID={`lead-assignee-${member.id}`} disabled={busy} onPress={() => void save({ assigneeUserId: member.id })} style={{ borderWidth: 1, borderColor: assignee === member.id ? colors.accent : colors.line, backgroundColor: assignee === member.id ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 }}>
            <Text style={assignee === member.id ? ui.chipOnText : ui.secondaryText}>{member.name}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={[ui.label, { marginTop: 8 }]}>Tags</Text>
      <View style={[ui.row, { flexWrap: "wrap", marginTop: 4 }]}>
        {(lead.tags ?? []).map((tag) => (
          <Pressable key={tag} testID={`lead-tag-${tag}`} disabled={busy} onPress={() => void save({ tags: (lead.tags ?? []).filter((item) => item !== tag) })} style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: colors.panel }}>
            <Text style={ui.secondaryText}>{tag} ×</Text>
          </Pressable>
        ))}
      </View>
      <View style={[ui.row, { marginTop: 6 }]}>
        <TextInput testID={`lead-tag-input-${lead.id}`} value={draftTag} onChangeText={setDraftTag} onSubmitEditing={addTag} placeholder="Add a tag" style={[ui.input, { flex: 1, marginTop: 0 }]} />
        <Pressable testID={`lead-tag-add-${lead.id}`} disabled={busy} onPress={addTag} style={{ paddingHorizontal: 10 }}><Text style={ui.link}>Add</Text></Pressable>
      </View>
      <View style={[ui.between, { marginTop: 10 }]}>
        <Text style={ui.label}>Photos · {attachments.length}</Text>
        <Pressable testID={`lead-photo-add-${lead.id}`} disabled={busy} onPress={() => void addPhoto()}><Text style={ui.link}>Add photo</Text></Pressable>
      </View>
      {attachments.map((item) => (
        <Text key={item.id} style={ui.meta}>{item.caption || "Photo"}</Text>
      ))}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

export function LeadCreateFields({
  members,
  assigneeUserId,
  onAssignee,
  tags,
  onTags,
}: {
  members: Member[];
  assigneeUserId: string | null;
  onAssignee: (id: string | null) => void;
  tags: string;
  onTags: (value: string) => void;
}) {
  return (
    <View>
      <Text style={ui.label}>Assigned to</Text>
      <View style={[ui.row, { flexWrap: "wrap", marginTop: 4 }]}>
        <Pressable testID="new-lead-assignee-none" onPress={() => onAssignee(null)} style={{ borderWidth: 1, borderColor: assigneeUserId === null ? colors.accent : colors.line, backgroundColor: assigneeUserId === null ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 }}>
          <Text style={assigneeUserId === null ? ui.chipOnText : ui.secondaryText}>Unassigned</Text>
        </Pressable>
        {members.map((member) => (
          <Pressable key={member.id} testID={`new-lead-assignee-${member.id}`} onPress={() => onAssignee(member.id)} style={{ borderWidth: 1, borderColor: assigneeUserId === member.id ? colors.accent : colors.line, backgroundColor: assigneeUserId === member.id ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 }}>
            <Text style={assigneeUserId === member.id ? ui.chipOnText : ui.secondaryText}>{member.name}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={ui.label}>Tags</Text>
      <TextInput testID="new-lead-tags" value={tags} onChangeText={onTags} placeholder="garage, follow-up" style={ui.input} />
    </View>
  );
}
