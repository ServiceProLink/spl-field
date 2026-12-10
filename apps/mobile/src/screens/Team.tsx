import { defaultMobilePermissions, MOBILE_PERMISSION_LABELS, OWNER_ONLY_PERMISSIONS, roleForChoice, TEAM_ROLE_CHOICES, teamRoleChoice, type MobilePermissionKey, type TeamRoleChoice } from "@serviceprolink/shared";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Share, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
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
      <KeyboardScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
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
      </KeyboardScrollView>
    );
  }

  return (
    <KeyboardScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Team</Text>
      <Text style={ui.meta}>Change someone's role or what they can see. Same settings as the web Team page.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      <InviteCard isOwner={isOwner} onInvited={() => void load()} />
      {members.map((member) => (
        <Pressable key={member.id} style={ui.card} onPress={() => edit(member)} testID={`member-${member.id}`} accessibilityRole="button">
          <View style={ui.between}>
            <Text style={[ui.cardTitle, { flex: 1 }]}>{member.name}{member.id === meId ? " (you)" : ""}</Text>
            <View style={[ui.pill, { marginTop: 0 }]}><Text style={ui.pillText}>{ROLE_NAME[member.role] ?? member.role}</Text></View>
          </View>
          <Text style={ui.meta}>{member.email}</Text>
        </Pressable>
      ))}
    </KeyboardScrollView>
  );
}

/** Invite someone from the phone (round 2): makes the invite and opens the share sheet with the link. SPL doesn't email it. */
function InviteCard({ isOwner, onInvited }: { isOwner: boolean; onInvited: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("crew_member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // QA R20: keep the link on screen after the invite is made. Before, the card closed right away, so if the share menu
  // was dismissed (or failed, like in a browser) the link was gone and the error "The invite didn't save" was wrong.
  const [made, setMade] = useState<{ name: string; url: string } | null>(null);
  const [shareNote, setShareNote] = useState("");
  const roles = [["crew_member", "Field tech"], ["crew_lead", "Crew lead"], ["dispatcher", "Office staff"], ...(isOwner ? [["owner", "Admin / Owner"]] : [])];
  async function share(link: { name: string; url: string }) {
    setShareNote("");
    try {
      await Share.share({ message: `Hi ${link.name.split(/\s+/)[0]}, here's your invite to SPL Field. Open it to set your password (good for 7 days): ${link.url}` });
    } catch {
      setShareNote("The share menu didn't open. Copy the link above and send it yourself.");
    }
  }
  async function invite() {
    setBusy(true);
    setError("");
    try {
      const d = await api<{ inviteUrl: string }>("/team/invite", { method: "POST", body: JSON.stringify({ name, email, role }) });
      const link = { name: name.trim() || "there", url: d.inviteUrl };
      setOpen(false);
      setName("");
      setEmail("");
      setMade(link);
      await Clipboard.setStringAsync(link.url).catch(() => undefined);
      onInvited();
      await share(link);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The invite didn't save.");
    } finally {
      setBusy(false);
    }
  }
  if (made && !open) {
    return (
      <View style={ui.card} testID="team-invite-made">
        <Text style={ui.cardTitle}>Invite link ready for {made.name}</Text>
        <Text style={[ui.body, { marginTop: 6 }]} selectable testID="team-invite-url">{made.url}</Text>
        <Text style={ui.hint}>Copied. Good for 7 days. SPL doesn't send it; text or email it yourself.</Text>
        {shareNote ? <Text style={ui.error}>{shareNote}</Text> : null}
        <View style={[ui.row, { marginTop: 8 }]}>
          <Pressable style={[ui.secondaryFit, { flex: 1 }]} onPress={() => void share(made)} testID="team-invite-share"><Text style={ui.secondaryText}>Share link</Text></Pressable>
          <Pressable style={[ui.secondaryFit, { flex: 1 }]} onPress={() => { setMade(null); setShareNote(""); }} testID="team-invite-done"><Text style={ui.secondaryText}>Done</Text></Pressable>
        </View>
      </View>
    );
  }
  if (!open) return <Pressable style={ui.secondaryFit} onPress={() => setOpen(true)} testID="team-invite-open"><Text style={ui.secondaryText}>+ Invite someone</Text></Pressable>;
  return (
    <View style={ui.card} testID="team-invite">
      <Text style={ui.cardTitle}>Invite someone</Text>
      <TextInput style={ui.input} placeholder="Name" value={name} onChangeText={setName} autoCapitalize="words" />
      <TextInput style={ui.input} placeholder="Email (their sign-in)" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
      <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 8 }]}>
        {roles.map(([key, label]) => <Pressable key={key} onPress={() => setRole(key!)} style={[ui.chip, role === key && ui.chipOn]}><Text style={ui.chipText}>{label}</Text></Pressable>)}
      </View>
      <Text style={ui.hint}>You'll get a link to text or email them yourself. SPL doesn't send it.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void invite()} testID="team-invite-send"><Text style={ui.primaryText}>{busy ? "Saving…" : "Make invite link"}</Text></Pressable>
      <Pressable onPress={() => setOpen(false)}><Text style={[ui.link, { textAlign: "center", marginTop: 12 }]}>Cancel</Text></Pressable>
    </View>
  );
}
