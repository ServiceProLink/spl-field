import { defaultMobilePermissions, MOBILE_PERMISSION_LABELS, OWNER_ONLY_PERMISSIONS, roleForChoice, TEAM_ROLE_CHOICES, teamRoleChoice, type MobilePermissionKey, type TeamRoleChoice } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, Text, View } from "react-native";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { colors } from "../theme";

/**
 * Team and permissions on the phone (admins / office staff with "Update company account info").
 * Same GET /team and PATCH /team/:id the web Team page uses, so the server rules apply unchanged:
 * only an owner makes owners or turns on cost/profit and company settings, the last owner stays an owner,
 * and nobody but an owner changes their own role.
 */
type Member = { id: string; name: string; email: string; role: string; active: boolean; permissions: Record<MobilePermissionKey, boolean> };
const ROLE_NAME: Record<string, string> = { owner: "Admin / Owner", dispatcher: "Office staff", crew_lead: "Field tech · crew lead", crew_member: "Field tech" };

export function TeamScreen({ onBack, meId, isOwner }: { onBack: () => void; meId: string | null; isOwner: boolean }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [choice, setChoice] = useState<TeamRoleChoice>("field");
  const [perms, setPerms] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const data = await api<{ members: Member[] }>("/team");
      setMembers(data.members.filter((member) => member.active));
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. The team list needs a connection." : err instanceof Error ? err.message : "The team didn't load.");
    }
  }
  useEffect(() => {
    void load();
  }, []);

  const open = members.find((member) => member.id === openId) ?? null;
  function edit(member: Member) {
    setOpenId(member.id);
    setChoice(teamRoleChoice(member.role));
    setPerms({ ...member.permissions });
    setNotice("");
    setError("");
  }

  /** A new role starts from that role's default switches (like a new hire); owner-only switches stay as they were unless you're the owner. */
  function pickRole(next: TeamRoleChoice) {
    if (!open || next === choice) return;
    setChoice(next);
    const defaults = defaultMobilePermissions(roleForChoice(next, open.role));
    setPerms((current) => {
      const merged: Record<string, boolean> = { ...defaults };
      if (!isOwner) for (const key of OWNER_ONLY_PERMISSIONS) merged[key] = Boolean(current[key]);
      return merged;
    });
  }

  async function save() {
    if (!open) return;
    const role = roleForChoice(choice, open.role);
    if (role !== open.role && !(await confirmAction("Change role?", `${open.name} goes from ${ROLE_NAME[open.role] ?? open.role} to ${ROLE_NAME[role] ?? role}. Their tabs change the next time they open the app.`, "Change role"))) return;
    setBusy(true);
    setError("");
    try {
      await api(`/team/${open.id}`, { method: "PATCH", body: JSON.stringify({ role, permissions: perms }) });
      setNotice(`Saved ${open.name}.`);
      setOpenId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    } finally {
      setBusy(false);
    }
  }

  if (open) {
    const ownerTarget = open.role === "owner";
    const self = open.id === meId;
    // Mirrors the API so the screen doesn't offer what the server will refuse.
    const lockedRole = (ownerTarget && !isOwner) || (self && !isOwner);
    return (
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
        <Pressable onPress={() => setOpenId(null)}><Text style={ui.back}>‹ Team</Text></Pressable>
        <Text style={ui.title}>{open.name}</Text>
        <Text style={ui.meta}>{open.email}</Text>
        <Text style={ui.section}>Role</Text>
        <View style={[ui.row, { flexWrap: "wrap", marginTop: 8 }]}>
          {TEAM_ROLE_CHOICES.map((item) => {
            const disabled = lockedRole || (item.key === "owner" && !isOwner);
            const on = choice === item.key;
            return (
              <Pressable key={item.key} testID={`role-${item.key}`} disabled={disabled} onPress={() => pickRole(item.key)} style={[{ borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: on ? colors.accent : colors.panel }, disabled && !on && ui.disabled]}>
                <Text style={on ? ui.chipOnText : ui.secondaryText}>{item.label}</Text>
              </Pressable>
            );
          })}
        </View>
        {lockedRole ? <Text style={ui.hint}>{self ? "Only an owner can change their own role." : "Only an owner can change an owner."}</Text> : null}
        {!isOwner ? <Text style={ui.hint}>Only an owner can make someone an Admin / Owner.</Text> : null}
        {choice === "owner" ? <Text style={ui.hint}>Owners always have every permission.</Text> : null}
        <Text style={ui.section}>Permissions</Text>
        {MOBILE_PERMISSION_LABELS.map(([key, label]) => {
          const ownerOnly = OWNER_ONLY_PERMISSIONS.includes(key);
          const disabled = choice === "owner" || (ownerOnly && !isOwner && !perms[key]) || (ownerTarget && !isOwner);
          return (
            <View key={key} style={[ui.between, { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line }]}>
              <View style={{ flex: 1 }}>
                <Text style={ui.body}>{label}</Text>
                {ownerOnly && !isOwner ? <Text style={ui.hint}>Owner turns this on</Text> : null}
              </View>
              <Switch testID={`perm-${key}`} value={choice === "owner" ? true : Boolean(perms[key])} disabled={disabled} onValueChange={(value) => setPerms((current) => ({ ...current, [key]: value }))} trackColor={{ true: colors.accent, false: colors.line }} thumbColor={colors.white} />
            </View>
          );
        })}
        {error ? <Text style={ui.error}>{error}</Text> : null}
        <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void save()} testID="team-save">
          <Text style={ui.primaryText}>{busy ? "Saving…" : "Save"}</Text>
        </Pressable>
      </ScrollView>
    );
  }

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Team</Text>
      <Text style={ui.meta}>Change someone's role or what they can see. Same settings as the web Team page.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      {members.map((member) => (
        <Pressable key={member.id} style={ui.card} onPress={() => edit(member)} testID={`member-${member.id}`} accessibilityRole="button">
          <View style={ui.between}>
            <Text style={[ui.cardTitle, { flex: 1 }]}>{member.name}{member.id === meId ? " (you)" : ""}</Text>
            <View style={[ui.pill, { marginTop: 0 }]}><Text style={ui.pillText}>{ROLE_NAME[member.role] ?? member.role}</Text></View>
          </View>
          <Text style={ui.meta}>{member.email}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
