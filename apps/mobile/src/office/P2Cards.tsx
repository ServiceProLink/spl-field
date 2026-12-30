import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { ui } from "./ui";
import { OptionPicker } from "./OptionPicker";

/** HCP P2 gaps (Dec 8, 2026): estimate templates (11), add-on estimate (12), job tags (16), more addresses per customer (17). Office only; nothing here messages a customer. */
const msg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

type Template = { id: string; name: string; optionCount: number; lineCount: number };

export function TemplatesCard({ estimateId, locked, onApplied }: { estimateId: string; locked?: boolean; onApplied: () => void }) {
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(() => api<{ templates: Template[] }>("/estimate-templates").then((data) => setTemplates(data.templates)).catch((err) => setError(msg(err, "Templates didn't load."))), []);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      setNotice(done);
      await load();
    } catch (err) {
      setError(msg(err, "That didn't work."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ marginTop: 10 }} testID="templates-card">
      <Pressable onPress={() => setOpen((value) => !value)} testID="templates-toggle"><Text style={ui.link}>{open ? "Hide templates" : "Templates"}</Text></Pressable>
      {open ? (
        <View style={ui.card}>
          <Text style={ui.cardTitle}>Estimate templates</Text>
          <Text style={ui.hint}>Save this estimate's options and lines to reuse, or start from one you saved. Using a template replaces the lines on this estimate.</Text>
          <TextInput style={ui.input} value={name} onChangeText={setName} placeholder='Name, e.g. "Garage: good / better / best"' maxLength={80} testID="template-name" />
          <Pressable style={[ui.secondary, (busy || !name.trim()) && ui.disabled]} disabled={busy || !name.trim()} testID="template-save" onPress={() => void run(async () => { await api(`/estimates/${estimateId}/save-template`, { method: "POST", body: JSON.stringify({ name }) }); setName(""); }, "Template saved.")}>
            <Text style={ui.secondaryText}>Save this estimate as a template</Text>
          </Pressable>
          {templates.map((template) => (
            <View key={template.id} style={[ui.between, { paddingVertical: 8 }]}>
              <View style={{ flex: 1 }}>
                <Text style={ui.body}>{template.name}</Text>
                <Text style={ui.meta}>{template.optionCount} option{template.optionCount === 1 ? "" : "s"} · {template.lineCount} line{template.lineCount === 1 ? "" : "s"}</Text>
              </View>
              <View style={[ui.row, { gap: 14 }]}>
                {!locked ? <Pressable disabled={busy} testID={`template-use-${template.id}`} onPress={() => void run(async () => { await api(`/estimates/${estimateId}/apply-template`, { method: "POST", body: JSON.stringify({ templateId: template.id }) }); onApplied(); }, `Used "${template.name}".`)}><Text style={ui.link}>Use</Text></Pressable> : null}
                <Pressable disabled={busy} testID={`template-delete-${template.id}`} onPress={() => void run(() => api(`/estimate-templates/${template.id}`, { method: "DELETE" }), "Template deleted.")}><Text style={ui.link}>Delete</Text></Pressable>
              </View>
            </View>
          ))}
          {!templates.length ? <Text style={ui.meta}>No templates yet.</Text> : null}
          {error ? <Text style={ui.error}>{error}</Text> : null}
          {notice ? <Text style={ui.notice}>{notice}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

export function AddonEstimateButton({ jobId, onOpenEstimate }: { jobId: string; onOpenEstimate: (estimateId: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <View style={{ marginTop: 8 }}>
      <Pressable style={[ui.secondary, busy && ui.disabled]} disabled={busy} testID="addon-estimate" onPress={() => {
        setBusy(true);
        setError("");
        api<{ estimateId: string }>(`/jobs/${jobId}/addon-estimate`, { method: "POST", body: JSON.stringify({}) })
          .then((data) => onOpenEstimate(data.estimateId))
          .catch((err) => setError(msg(err, "The add-on estimate didn't start.")))
          .finally(() => setBusy(false));
      }}>
        <Text style={ui.secondaryText}>{busy ? "Starting…" : "Add-on estimate for this job"}</Text>
      </Pressable>
      <Text style={ui.hint}>When the customer approves it (or you mark it won), its lines are added to this job. No new job.</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

export function JobTagsCard({ jobId, tags, onChanged }: { jobId: string; tags: string[]; onChanged?: () => void }) {
  const [list, setList] = useState<string[]>(tags);
  const [text, setText] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => setList(tags), [tags]);
  useEffect(() => {
    void api<{ tags: string[] }>("/job-tags").then((data) => setKnown(data.tags)).catch(() => undefined);
  }, []);
  async function save(next: string[]) {
    setError("");
    try {
      const data = await api<{ tags: string[] }>(`/jobs/${jobId}/tags`, { method: "PUT", body: JSON.stringify({ tags: next }) });
      setList(data.tags);
      setText("");
      onChanged?.();
    } catch (err) {
      setError(msg(err, "Tags didn't save."));
    }
  }
  const suggestions = known.filter((tag) => !list.some((value) => value.toLowerCase() === tag.toLowerCase())).slice(0, 8);
  return (
    <View style={{ marginTop: 8 }} testID="job-tags">
      <Text style={ui.label}>Tags</Text>
      <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
        {list.map((tag) => (
          <Pressable key={tag} style={ui.chipOn} testID={`job-tag-${tag}`} onPress={() => void save(list.filter((value) => value !== tag))}><Text style={ui.chipOnText}>{tag} ✕</Text></Pressable>
        ))}
        {suggestions.length > 4 ? (
          <OptionPicker options={suggestions.map((tag) => ({ id: tag, label: tag }))} value={null} onChange={(tag) => { if (tag) void save([...list, tag]); }} allowEmpty={false} emptyLabel="Add a saved tag" testID="job-tag-pick" />
        ) : suggestions.map((tag) => (
          <Pressable key={`s-${tag}`} style={ui.chip} onPress={() => void save([...list, tag])}><Text style={ui.chipText}>+ {tag}</Text></Pressable>
        ))}
      </View>
      <View style={[ui.row, { gap: 8, marginTop: 6 }]}>
        <TextInput style={[ui.input, { flex: 1, marginTop: 0 }]} value={text} onChangeText={setText} placeholder="New tag (warranty, rush…)" maxLength={30} autoCapitalize="none" testID="job-tag-input" onSubmitEditing={() => text.trim() && void save([...list, text.trim()])} />
        <Pressable style={[ui.secondaryFit, { marginTop: 0 }]} disabled={!text.trim()} onPress={() => void save([...list, text.trim()])} testID="job-tag-add"><Text style={ui.secondaryText}>Add</Text></Pressable>
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

type Addr = { id: string; label: string | null; address1: string; city: string | null; state: string | null; postalCode: string | null; billing: boolean };
const oneLine = (a: Addr) => [a.address1, a.city, [a.state, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");

/** Customer page: list, add and remove extra service addresses. On a job: pick one for this job. */
export function AddressesCard({ customerId, jobId, onUsed }: { customerId: string; jobId?: string; onUsed?: () => void }) {
  const [addresses, setAddresses] = useState<Addr[]>([]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ label: "", address1: "", city: "", state: "FL", postalCode: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(() => api<{ addresses: Addr[] }>(`/customers/${customerId}/addresses`).then((data) => setAddresses(data.addresses)).catch((err) => setError(msg(err, "Addresses didn't load."))), [customerId]);
  useEffect(() => void load(), [load]);
  async function add() {
    setError("");
    try {
      const data = await api<{ addresses: Addr[] }>(`/customers/${customerId}/addresses`, { method: "POST", body: JSON.stringify(form) });
      setAddresses(data.addresses);
      setAdding(false);
      setForm({ label: "", address1: "", city: "", state: "FL", postalCode: "" });
    } catch (err) {
      setError(msg(err, "The address didn't save."));
    }
  }
  if (jobId && addresses.length < 2) return null;
  return (
    <View style={ui.card} testID="customer-addresses">
      <Text style={ui.cardTitle}>{jobId ? "Use another address for this job" : "Service addresses"}</Text>
      {addresses.map((address) => (
        <View key={address.id} style={[ui.between, { paddingVertical: 6 }]}>
          <View style={{ flex: 1 }}>
            <Text style={ui.body}>{address.label || (address.id === "main" ? "Main" : "Address")}{address.billing ? " · billing" : ""}</Text>
            <Text style={ui.meta}>{oneLine(address)}</Text>
          </View>
          {jobId ? (
            <Pressable testID={`use-address-${address.id}`} onPress={() => void api(`/jobs/${jobId}/use-address`, { method: "POST", body: JSON.stringify({ addressId: address.id }) }).then(() => { setNotice("Job address changed."); onUsed?.(); }).catch((err) => setError(msg(err, "Didn't change.")))}><Text style={ui.link}>Use</Text></Pressable>
          ) : address.id !== "main" ? (
            <Pressable testID={`delete-address-${address.id}`} onPress={() => void api<{ addresses: Addr[] }>(`/customers/${customerId}/addresses/${address.id}`, { method: "DELETE" }).then((data) => setAddresses(data.addresses)).catch((err) => setError(msg(err, "Didn't delete.")))}><Text style={ui.link}>Remove</Text></Pressable>
          ) : null}
        </View>
      ))}
      {!jobId ? (
        adding ? (
          <View>
            <TextInput style={ui.input} placeholder="Label (Rental, Shop…)" value={form.label} onChangeText={(label) => setForm((f) => ({ ...f, label }))} testID="address-label" />
            <TextInput style={ui.input} placeholder="Street address" value={form.address1} onChangeText={(address1) => setForm((f) => ({ ...f, address1 }))} testID="address-street" />
            <View style={[ui.row, { gap: 8 }]}>
              <TextInput style={[ui.input, { flex: 2 }]} placeholder="City" value={form.city} onChangeText={(city) => setForm((f) => ({ ...f, city }))} />
              <TextInput style={[ui.input, { flex: 1 }]} placeholder="ST" autoCapitalize="characters" maxLength={2} value={form.state} onChangeText={(state) => setForm((f) => ({ ...f, state }))} />
              <TextInput style={[ui.input, { flex: 1.3 }]} placeholder="ZIP" keyboardType="number-pad" maxLength={5} value={form.postalCode} onChangeText={(postalCode) => setForm((f) => ({ ...f, postalCode }))} />
            </View>
            <Pressable style={[ui.primary, !form.address1.trim() && ui.disabled]} disabled={!form.address1.trim()} onPress={() => void add()} testID="address-save"><Text style={ui.primaryText}>Save address</Text></Pressable>
            <Pressable onPress={() => setAdding(false)}><Text style={[ui.link, { textAlign: "center", marginTop: 8 }]}>Cancel</Text></Pressable>
          </View>
        ) : (
          <Pressable onPress={() => setAdding(true)} testID="address-add"><Text style={ui.link}>+ Add another address</Text></Pressable>
        )
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
    </View>
  );
}
