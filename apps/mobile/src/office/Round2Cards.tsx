import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Linking, Pressable, TextInput, View } from "react-native";
import { api } from "../api";
import { useFeatures } from "../features";
import { Text } from "../i18n";
import { colors } from "../theme";
import { confirmAction, ui } from "./ui";

/**
 * HCP gaps round 2 (Dec 9 2026): small cards dropped into existing screens. Each hides itself when its company feature is off.
 * Nothing here texts or emails a customer.
 */
const errText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/* ---------------- Custom job fields (job page) ---------------- */
type JobField = { id: string; label: string; type: "text" | "number" | "date" | "select" | "checkbox"; options: string[]; required: boolean; value: string | null };

export function JobFieldsCard({ jobId, canEdit = true }: { jobId: string; canEdit?: boolean }) {
  const features = useFeatures();
  const [fields, setFields] = useState<JobField[]>([]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!features.job_fields) return;
    api<{ fields: JobField[] }>(`/jobs/${jobId}/fields`).then((d) => setFields(d.fields)).catch(() => undefined);
  }, [jobId, features.job_fields]);
  if (!features.job_fields || fields.length === 0) return null;

  function start() {
    setDraft(Object.fromEntries(fields.map((f) => [f.id, f.value ?? ""])));
    setEditing(true);
    setNotice("");
  }
  async function save() {
    setError("");
    try {
      const d = await api<{ fields: JobField[] }>(`/jobs/${jobId}/fields`, { method: "PUT", body: JSON.stringify({ values: draft }) });
      setFields(d.fields);
      setEditing(false);
      setNotice("Saved.");
    } catch (err) {
      setError(errText(err, "That didn't save."));
    }
  }
  const missing = fields.filter((f) => f.required && !f.value).length;
  return (
    <View style={ui.card} testID="job-fields">
      <View style={ui.between}>
        <Text style={ui.cardTitle}>Job fields</Text>
        {canEdit ? <Pressable onPress={() => (editing ? setEditing(false) : start())} testID="job-fields-edit"><Text style={ui.link}>{editing ? "Cancel" : "Edit"}</Text></Pressable> : null}
      </View>
      {missing && !editing ? <Text style={[ui.hint, { color: colors.attention }]}>{missing} required field{missing === 1 ? "" : "s"} to fill before Finish.</Text> : null}
      {fields.map((f) => (
        <View key={f.id} style={{ marginTop: 8 }}>
          <Text style={ui.hint}>{f.label}{f.required ? " *" : ""}</Text>
          {!editing ? (
            <Text style={ui.body}>{f.type === "checkbox" ? (f.value === "yes" ? "Yes" : f.value === "no" ? "No" : "—") : f.value || "—"}</Text>
          ) : f.type === "select" || f.type === "checkbox" ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
              {(f.type === "checkbox" ? ["yes", "no"] : f.options).map((opt) => (
                <Pressable key={opt} onPress={() => setDraft({ ...draft, [f.id]: draft[f.id] === opt ? "" : opt })} style={[ui.chip, draft[f.id] === opt && ui.chipOn]}>
                  <Text style={ui.chipText}>{f.type === "checkbox" ? (opt === "yes" ? "Yes" : "No") : opt}</Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <TextInput style={ui.input} value={draft[f.id] ?? ""} onChangeText={(v) => setDraft({ ...draft, [f.id]: v })} keyboardType={f.type === "number" ? "decimal-pad" : "default"} placeholder={f.type === "date" ? "YYYY-MM-DD" : ""} testID={`job-field-${f.id}`} />
          )}
        </View>
      ))}
      {editing ? <Pressable style={ui.primary} onPress={() => void save()} testID="job-fields-save"><Text style={ui.primaryText}>Save</Text></Pressable> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

/* ---------------- Checklist PDF (job checklist and estimate checklist) ---------------- */
export function ChecklistPdfButton({ kind, ownerId }: { kind: "job" | "estimate"; ownerId: string }) {
  const [error, setError] = useState("");
  async function open() {
    setError("");
    try {
      const d = await api<{ url: string }>(`/${kind === "job" ? "jobs" : "estimates"}/${ownerId}/checklist-pdf`, { method: "POST" });
      await Linking.openURL(d.url);
    } catch (err) {
      setError(errText(err, "The PDF didn't open."));
    }
  }
  return (
    <View>
      <Pressable style={ui.secondaryFit} onPress={() => void open()} testID={`${kind}-checklist-pdf`}><Text style={ui.secondaryText}>Checklist PDF</Text></Pressable>
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

/* ---------------- Checklists on estimates ---------------- */
type EstItem = { id: string; label: string; instructions: string; type: string; required: boolean; options: string[]; section: string | null; value: unknown; note: string | null; done: boolean };
type Template = { id: string; name: string };

export function EstimateChecklistCard({ estimateId }: { estimateId: string }) {
  const features = useFeatures();
  const [items, setItems] = useState<EstItem[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [picking, setPicking] = useState(false);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    if (!features.estimate_checklists) return;
    api<{ items: EstItem[] }>(`/estimates/${estimateId}/checklist`).then((d) => setItems(d.items)).catch(() => undefined);
  }, [estimateId, features.estimate_checklists]);
  useEffect(() => {
    if (picking) api<{ templates: Template[] }>("/checklist-templates").then((d) => setTemplates(d.templates)).catch(() => undefined);
  }, [picking]);
  if (!features.estimate_checklists) return null;

  async function call(path: string, method: string, body?: unknown) {
    setError("");
    try {
      const d = await api<{ items: EstItem[] }>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      setItems(d.items);
    } catch (err) {
      setError(errText(err, "That didn't save."));
    }
  }
  const done = items.filter((i) => i.done).length;
  return (
    <View style={ui.card} testID="estimate-checklist">
      <View style={ui.between}>
        <Text style={ui.cardTitle}>Checklist{items.length ? ` · ${done}/${items.length}` : ""}</Text>
        <Pressable onPress={() => setPicking(!picking)} testID="estimate-checklist-add"><Text style={ui.link}>{picking ? "Cancel" : "Add checklist"}</Text></Pressable>
      </View>
      {picking ? (
        <View style={{ marginTop: 6 }}>
          {templates.length === 0 ? <Text style={ui.hint}>No checklists yet. Make one in the office web app under Checklists.</Text> : null}
          {templates.map((t) => (
            <Pressable key={t.id} style={{ paddingVertical: 6 }} onPress={() => { setPicking(false); void call(`/estimates/${estimateId}/checklist`, "POST", { templateId: t.id }); }}>
              <Text style={ui.body}>+ {t.name}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {items.length === 0 && !picking ? <Text style={ui.hint}>Add a checklist for the site visit (moisture, cracks, measurements and so on).</Text> : null}
      {items.map((item) => (
        <View key={item.id} style={{ marginTop: 10, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8 }}>
          <View style={ui.between}>
            <Text style={[ui.body, { flex: 1 }]}>{item.done ? "✓ " : ""}{item.label}{item.required ? " *" : ""}</Text>
            <Pressable onPress={() => void confirmAction("Remove this item?", item.label, "Remove").then((yes) => { if (yes) void call(`/estimate-checklist-items/${item.id}`, "DELETE"); })}><Text style={[ui.hint, { color: colors.attention }]}>Remove</Text></Pressable>
          </View>
          {item.instructions ? <Text style={ui.hint}>{item.instructions}</Text> : null}
          {item.type === "check" ? (
            <Pressable onPress={() => void call(`/estimate-checklist-items/${item.id}`, "PATCH", { done: !item.done })} style={{ paddingVertical: 4 }}><Text style={ui.body}>{item.done ? "☑ Done" : "☐ Mark done"}</Text></Pressable>
          ) : item.type === "pass_fail" || item.type === "single" || item.type === "multi" ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
              {(item.type === "pass_fail" ? ["pass", "flag", "fail"] : item.options).map((opt) => {
                const on = Array.isArray(item.value) ? item.value.includes(opt) : item.value === opt;
                const next = item.type === "multi" ? (Array.isArray(item.value) ? (on ? item.value.filter((v) => v !== opt) : [...item.value, opt]) : [opt]) : opt;
                return (
                  <Pressable key={opt} onPress={() => void call(`/estimate-checklist-items/${item.id}`, "PATCH", { value: next })} style={[ui.chip, on && ui.chipOn]}>
                    <Text style={ui.chipText}>{opt === "pass" ? "Pass" : opt === "flag" ? "Flag" : opt === "fail" ? "Fail" : opt}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <View style={ui.row}>
              <TextInput style={[ui.input, { flex: 1 }]} value={texts[item.id] ?? (typeof item.value === "string" ? item.value : "")} onChangeText={(v) => setTexts({ ...texts, [item.id]: v })} placeholder="Answer" />
              <Pressable onPress={() => void call(`/estimate-checklist-items/${item.id}`, "PATCH", { value: texts[item.id] ?? "" })}><Text style={ui.link}>Save</Text></Pressable>
            </View>
          )}
        </View>
      ))}
      {items.length ? <ChecklistPdfButton kind="estimate" ownerId={estimateId} /> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

/* ---------------- Late fee buttons on an invoice ---------------- */
export function LateFeeActions({ invoiceId, hasLateFee, balance, onChanged }: { invoiceId: string; hasLateFee: boolean; balance: number; onChanged: () => void }) {
  const features = useFeatures();
  const [error, setError] = useState("");
  if (!features.late_fees) return null;
  async function act(path: string, title: string, body: string, yes: string) {
    if (!(await confirmAction(title, body, yes))) return;
    setError("");
    try {
      await api(path, { method: "POST" });
      onChanged();
    } catch (err) {
      setError(errText(err, "That didn't save."));
    }
  }
  return (
    <View style={ui.row} testID="late-fee-actions">
      {balance > 0 ? (
        <Pressable style={[ui.secondaryFit, { flex: 1 }]} onPress={() => void act(`/invoices/${invoiceId}/late-fee`, "Add a late fee?", "Adds your late fee (Settings › Late fees) to this invoice. The customer isn't messaged.", "Add fee")} testID="late-fee-add">
          <Text style={ui.secondaryText}>Add late fee</Text>
        </Pressable>
      ) : null}
      {hasLateFee ? (
        <Pressable style={[ui.secondaryFit, { flex: 1 }]} onPress={() => void act(`/invoices/${invoiceId}/late-fee/waive`, "Waive the late fee?", "Removes the latest late fee from this invoice. It won't be added again automatically.", "Waive")} testID="late-fee-waive">
          <Text style={ui.secondaryText}>Waive late fee</Text>
        </Pressable>
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

/* ---------------- Customer: company, billing address, extra contacts, duplicates/merge, batch invoice ---------------- */
type Contact = { id: string; name: string; role: string | null; phone: string | null; email: string | null };
type ContactsData = { companyName: string | null; billing: { address1: string; city: string | null; state: string | null; postalCode: string | null } | null; contacts: Contact[] };
type Dup = { id: string; name: string; phone: string | null; email: string | null; address: string; reasons: string[] };
type OpenJob = { id: string; number: string | null; title: string | null; status: string; total: number };

export function CustomerRound2Card({ customerId, customerName, canMerge, onMerged, onOpenInvoice }: { customerId: string; customerName: string; canMerge: boolean; onMerged: (intoId: string) => void; onOpenInvoice?: (invoiceId: string) => void }) {
  const features = useFeatures();
  const [data, setData] = useState<ContactsData | null>(null);
  const [dups, setDups] = useState<Dup[]>([]);
  const [jobs, setJobs] = useState<OpenJob[]>([]);
  const [pickJobs, setPickJobs] = useState<string[]>([]);
  const [mode, setMode] = useState<"" | "contact" | "billing" | "batch">("");
  const [form, setForm] = useState({ name: "", role: "", phone: "", email: "", companyName: "", address1: "", city: "", state: "", postalCode: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    if (features.customer_contacts) api<ContactsData>(`/customers/${customerId}/contacts`).then(setData).catch(() => undefined);
    if (features.merge_customers && canMerge) api<{ duplicates: Dup[] }>(`/customers/${customerId}/duplicates`).then((d) => setDups(d.duplicates)).catch(() => undefined);
    if (features.batch_invoicing) api<{ jobs: OpenJob[] }>(`/customers/${customerId}/uninvoiced-jobs`).then((d) => setJobs(d.jobs)).catch(() => undefined);
  }
  useEffect(() => {
    void load();
  }, [customerId, features.customer_contacts, features.merge_customers, features.batch_invoicing]);
  if (!features.customer_contacts && !(features.merge_customers && canMerge) && !features.batch_invoicing) return null;

  async function run(fn: () => Promise<unknown>, ok: string) {
    setError("");
    try {
      await fn();
      setNotice(ok);
      setMode("");
      await load();
    } catch (err) {
      setError(errText(err, "That didn't save."));
    }
  }
  const set = (k: keyof typeof form) => (v: string) => setForm({ ...form, [k]: v });

  async function merge(dup: Dup) {
    if (!(await confirmAction(`Merge ${dup.name} into ${customerName}?`, `Jobs, estimates, invoices, messages and notes from ${dup.name} move to ${customerName}. The duplicate goes to Recently deleted, so you can restore it.`, "Merge"))) return;
    setError("");
    try {
      await api(`/customers/${dup.id}/merge`, { method: "POST", body: JSON.stringify({ intoId: customerId }) });
      setNotice(`Merged ${dup.name} into this customer.`);
      onMerged(customerId);
      await load();
    } catch (err) {
      setError(errText(err, "The merge didn't go through."));
    }
  }

  async function batch() {
    if (pickJobs.length < 2) return setError("Pick at least two jobs.");
    const total = jobs.filter((j) => pickJobs.includes(j.id)).reduce((s, j) => s + j.total, 0);
    if (!(await confirmAction("Make one invoice?", `${pickJobs.length} jobs · ${formatMoney(total)}. Nothing is sent to the customer until you send it.`, "Make invoice"))) return;
    setError("");
    try {
      const d = await api<{ invoice: { id: string } }>(`/customers/${customerId}/batch-invoice`, { method: "POST", body: JSON.stringify({ jobIds: pickJobs }) });
      setPickJobs([]);
      setMode("");
      setNotice("Invoice made.");
      await load();
      onOpenInvoice?.(d.invoice.id);
    } catch (err) {
      setError(errText(err, "The invoice didn't save."));
    }
  }

  return (
    <View style={ui.card} testID="customer-round2">
      {features.customer_contacts && data ? (
        <>
          <View style={ui.between}>
            <Text style={ui.cardTitle}>Company and billing</Text>
            {canMerge ? <Pressable onPress={() => { setForm({ ...form, companyName: data.companyName ?? "", address1: data.billing?.address1 ?? "", city: data.billing?.city ?? "", state: data.billing?.state ?? "", postalCode: data.billing?.postalCode ?? "" }); setMode(mode === "billing" ? "" : "billing"); }} testID="customer-billing-edit"><Text style={ui.link}>{mode === "billing" ? "Cancel" : "Edit"}</Text></Pressable> : null}
          </View>
          <Text style={ui.hint}>{data.companyName ? `Company: ${data.companyName}` : "No company name."}</Text>
          <Text style={ui.hint}>{data.billing ? `Bill to: ${[data.billing.address1, data.billing.city, data.billing.state, data.billing.postalCode].filter(Boolean).join(", ")}` : "Billing address: same as service address."}</Text>
          {mode === "billing" ? (
            <View>
              <TextInput style={ui.input} placeholder="Company name (optional)" value={form.companyName} onChangeText={set("companyName")} />
              <TextInput style={ui.input} placeholder="Billing street (blank = same as service)" value={form.address1} onChangeText={set("address1")} />
              <View style={ui.row}>
                <TextInput style={[ui.input, { flex: 2 }]} placeholder="City" value={form.city} onChangeText={set("city")} />
                <TextInput style={[ui.input, { flex: 1 }]} placeholder="State" value={form.state} onChangeText={set("state")} />
                <TextInput style={[ui.input, { flex: 1 }]} placeholder="ZIP" value={form.postalCode} onChangeText={set("postalCode")} keyboardType="number-pad" />
              </View>
              <Pressable style={ui.primary} onPress={() => void run(() => api(`/customers/${customerId}/extras`, { method: "PATCH", body: JSON.stringify({ companyName: form.companyName, billing: { address1: form.address1, city: form.city, state: form.state, postalCode: form.postalCode } }) }), "Saved.")}><Text style={ui.primaryText}>Save</Text></Pressable>
            </View>
          ) : null}
          <View style={[ui.between, { marginTop: 12 }]}>
            <Text style={ui.cardTitle}>Other contacts</Text>
            {canMerge ? <Pressable onPress={() => setMode(mode === "contact" ? "" : "contact")} testID="customer-contact-add"><Text style={ui.link}>{mode === "contact" ? "Cancel" : "Add contact"}</Text></Pressable> : null}
          </View>
          {data.contacts.length === 0 ? <Text style={ui.hint}>None. Add a spouse, tenant, property manager or bookkeeper.</Text> : null}
          {data.contacts.map((c) => (
            <View key={c.id} style={[ui.between, { paddingVertical: 4 }]}>
              <View style={{ flex: 1 }}>
                <Text style={ui.body}>{c.name}{c.role ? ` · ${c.role}` : ""}</Text>
                <Text style={ui.hint}>{[c.phone, c.email].filter(Boolean).join(" · ")}</Text>
              </View>
              {c.phone ? <Pressable onPress={() => void Linking.openURL(`tel:${c.phone}`)}><Text style={ui.link}>Call</Text></Pressable> : null}
              {canMerge ? <Pressable onPress={() => void confirmAction("Remove contact?", c.name, "Remove").then((yes) => { if (yes) void run(() => api(`/customer-contacts/${c.id}`, { method: "DELETE" }), "Removed."); })}><Text style={[ui.hint, { color: colors.attention }]}>Remove</Text></Pressable> : null}
            </View>
          ))}
          {mode === "contact" ? (
            <View>
              <TextInput style={ui.input} placeholder="Name" value={form.name} onChangeText={set("name")} />
              <TextInput style={ui.input} placeholder="Who they are (e.g. wife, tenant)" value={form.role} onChangeText={set("role")} />
              <TextInput style={ui.input} placeholder="Phone" value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" />
              <TextInput style={ui.input} placeholder="Email" value={form.email} onChangeText={set("email")} keyboardType="email-address" autoCapitalize="none" />
              <Pressable style={ui.primary} onPress={() => void run(() => api(`/customers/${customerId}/contacts`, { method: "POST", body: JSON.stringify({ name: form.name, role: form.role, phone: form.phone, email: form.email }) }), "Contact added.")} testID="customer-contact-save"><Text style={ui.primaryText}>Save contact</Text></Pressable>
            </View>
          ) : null}
        </>
      ) : null}

      {features.batch_invoicing && jobs.length >= 2 ? (
        <View style={{ marginTop: 12 }}>
          <View style={ui.between}>
            <Text style={ui.cardTitle}>Jobs not invoiced yet · {jobs.length}</Text>
            <Pressable onPress={() => setMode(mode === "batch" ? "" : "batch")} testID="batch-invoice-open"><Text style={ui.link}>{mode === "batch" ? "Cancel" : "One invoice"}</Text></Pressable>
          </View>
          {mode === "batch" ? (
            <View>
              {jobs.map((j) => (
                <Pressable key={j.id} style={{ paddingVertical: 6 }} onPress={() => setPickJobs(pickJobs.includes(j.id) ? pickJobs.filter((x) => x !== j.id) : [...pickJobs, j.id])}>
                  <Text style={ui.body}>{pickJobs.includes(j.id) ? "☑" : "☐"} {j.number ? `#${j.number} ` : ""}{j.title || "Job"} · {formatMoney(j.total)}</Text>
                </Pressable>
              ))}
              <Pressable style={[ui.primary, pickJobs.length < 2 && ui.disabled]} disabled={pickJobs.length < 2} onPress={() => void batch()} testID="batch-invoice-make"><Text style={ui.primaryText}>Make one invoice for {pickJobs.length} jobs</Text></Pressable>
            </View>
          ) : <Text style={ui.hint}>Put several jobs on one invoice.</Text>}
        </View>
      ) : null}

      {features.merge_customers && canMerge && dups.length ? (
        <View style={{ marginTop: 12 }} testID="customer-duplicates">
          <Text style={ui.cardTitle}>Possible duplicates</Text>
          {dups.map((d) => (
            <View key={d.id} style={[ui.between, { paddingVertical: 6 }]}>
              <View style={{ flex: 1 }}>
                <Text style={ui.body}>{d.name}</Text>
                <Text style={ui.hint}>{[d.phone, d.email, d.address].filter(Boolean).join(" · ")} · {d.reasons.join(", ")}</Text>
              </View>
              <Pressable onPress={() => void merge(d)} testID="customer-merge"><Text style={ui.link}>Merge here</Text></Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
