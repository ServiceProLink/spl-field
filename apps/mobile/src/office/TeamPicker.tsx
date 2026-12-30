import { useEffect, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { colors } from "../theme";
import { OptionPicker, type PickerOption } from "./OptionPicker";
import { ui } from "./ui";

type Person = { id: string; name: string };

const ROLES: [string, string][] = [
  ["crew_member", "Field tech"],
  ["crew_lead", "Crew lead"],
  ["dispatcher", "Office staff"],
  ["owner", "Admin / Owner"],
];

function useCanInvite() {
  const [can, setCan] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    api<{ user?: { role?: string } }>("/auth/me")
      .then((me) => {
        const role = me.user?.role;
        setCan(role === "owner" || role === "dispatcher");
        setIsOwner(role === "owner");
      })
      .catch(() => { setCan(false); setIsOwner(false); });
  }, []);
  return { can, isOwner };
}

/** Person picker. Owner and office staff get + Add team member, which uses the same invite as Team. */
export function TeamPicker({
  label,
  people,
  value,
  values,
  multiple = false,
  onChange,
  onChangeMany,
    onPersonAdded,
  emptyLabel = "Unassigned",
  testID,
  disabled,
}: {
  label?: string;
  people: Person[];
  value?: string | null;
  values?: string[];
  multiple?: boolean;
  onChange?: (id: string | null) => void;
  onChangeMany?: (ids: string[]) => void;
  onPersonAdded?: (person: Person) => void;
  emptyLabel?: string;
  testID?: string;
  disabled?: boolean;
}) {
  const { can, isOwner } = useCanInvite();
  const [adding, setAdding] = useState(false);
  const [extra, setExtra] = useState<Person[]>([]);
  const list = [...people, ...extra.filter((person) => !people.some((item) => item.id === person.id))];
  const options: PickerOption[] = list.map((person) => ({ id: person.id, label: person.name }));

  function added(person: Person) {
    const next = [...list, person];
    setExtra((current) => [...current, person]);
    onPersonAdded?.(person);
    if (multiple) onChangeMany?.([...(values ?? []), person.id]);
    else onChange?.(person.id);
    setAdding(false);
  }

  return (
    <View>
      {multiple ? (
        <OptionPicker multiple label={label} options={options} value={values ?? []} onChange={(ids) => onChangeMany?.(ids)} emptyLabel={emptyLabel} testID={testID} disabled={disabled} searchable footer={can ? <Pressable onPress={() => setAdding(true)} testID={testID ? `${testID}-add` : "add-team-member"} style={{ paddingVertical: 14 }}><Text style={ui.link}>+ Add team member</Text></Pressable> : null} />
      ) : (
        <OptionPicker label={label} options={options} value={value ?? null} onChange={(id) => onChange?.(id)} emptyLabel={emptyLabel} testID={testID} disabled={disabled} searchable footer={can ? <Pressable onPress={() => setAdding(true)} testID={testID ? `${testID}-add` : "add-team-member"} style={{ paddingVertical: 14 }}><Text style={ui.link}>+ Add team member</Text></Pressable> : null} />
      )}
      {adding ? <AddTeamMemberSheet isOwner={isOwner} onClose={() => setAdding(false)} onAdded={added} /> : null}
    </View>
  );
}

function AddTeamMemberSheet({ isOwner, onClose, onAdded }: { isOwner: boolean; onClose: () => void; onAdded: (person: Person) => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("crew_member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const roles = ROLES.filter(([key]) => key !== "owner" || isOwner);

  async function save() {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ userId: string; inviteUrl: string }>("/team/invite", {
        method: "POST",
        body: JSON.stringify({ name, email, phone: phone.trim() || undefined, role }),
      });
      setInviteUrl(data.inviteUrl);
      onAdded({ id: data.userId, name: name.trim() });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "The invite didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.paper, padding: 16, paddingTop: 48 }} testID="add-team-sheet">
        <Text style={ui.title}>Add team member</Text>
        <Text style={ui.hint}>Same invite as Team. They get a link to set their password. Each active person counts as a user on the plan. Extra users past the included seats are billed; there is no hard cap unless billing blocks the invite.</Text>
        <Text style={ui.label}>Name</Text>
        <TextInput style={ui.input} value={name} onChangeText={setName} autoCapitalize="words" testID="add-team-name" />
        <Text style={ui.label}>Email</Text>
        <TextInput style={ui.input} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" placeholder="Needed to sign in" testID="add-team-email" />
        <Text style={ui.label}>Phone</Text>
        <TextInput style={ui.input} value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="Optional" testID="add-team-phone" />
        <Text style={ui.label}>Role</Text>
        <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
          {roles.map(([key, text]) => (
            <Pressable key={key} onPress={() => setRole(key)} style={[ui.chip, role === key && ui.chipOn]} testID={`add-team-role-${key}`}>
              <Text style={role === key ? ui.chipOnText : ui.chipText}>{text}</Text>
            </Pressable>
          ))}
        </View>
        {error ? <Text style={ui.error} testID="add-team-error">{error}</Text> : null}
        {inviteUrl ? <Text style={ui.notice} selectable>{inviteUrl}</Text> : null}
        <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void save()} testID="add-team-save">
          <Text style={ui.primaryText}>{busy ? "Saving…" : "Make invite and select"}</Text>
        </Pressable>
        <Pressable onPress={onClose}><Text style={[ui.link, { textAlign: "center", marginTop: 12 }]}>Cancel</Text></Pressable>
      </View>
    </Modal>
  );
}
