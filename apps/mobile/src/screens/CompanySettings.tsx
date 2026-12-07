import { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { colors } from "../theme";

/**
 * Company settings on the phone (step 5), for people with "Update company settings" (dispatchers by default).
 * GET/PATCH /settings/company. Covers the everyday fields plus estimate defaults: deposit percent and discount types.
 * Logo, terms, business hours and GoHighLevel stay on the web.
 */
type DiscountType = { id: string; name: string; kind: "percent" | "amount"; value: number; cap: number | null; enabled: boolean };
type Company = {
  name: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  licenseNumber: string | null;
  timezone: string;
  estimateDepositPercent: number | null;
  estimatePaymentTerms: string | null;
  discountTypes: DiscountType[];
  autoSendReceipts?: boolean;
};
const FIELDS: { key: keyof Company; label: string; keyboard?: "phone-pad" | "email-address" | "url" | "number-pad" }[] = [
  { key: "name", label: "Company name" },
  { key: "phone", label: "Phone", keyboard: "phone-pad" },
  { key: "email", label: "Email", keyboard: "email-address" },
  { key: "website", label: "Website", keyboard: "url" },
  { key: "address1", label: "Street address" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "postalCode", label: "ZIP", keyboard: "number-pad" },
  { key: "licenseNumber", label: "License number" },
];

export function CompanySettingsScreen({ onBack }: { onBack: () => void }) {
  const [saved, setSaved] = useState<Company | null>(null);
  const [form, setForm] = useState<Company | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const data = await api<{ company: Company }>("/settings/company");
        setSaved(data.company);
        setForm(data.company);
      } catch (err) {
        setError(err instanceof ApiError && err.status === 0 ? "Offline. Settings need a connection." : err instanceof Error ? err.message : "Settings didn't load.");
      }
    })();
  }, []);

  if (!form || !saved) {
    return (
      <ScrollView contentContainerStyle={ui.pad}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
        <Text style={ui.title}>Company settings</Text>
        {error ? <Text style={ui.error}>{error}</Text> : <Text style={ui.meta}>Loading…</Text>}
      </ScrollView>
    );
  }

  const setType = (index: number, change: Partial<DiscountType>) => setForm({ ...form, discountTypes: form.discountTypes.map((t, i) => (i === index ? { ...t, ...change } : t)) });
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  async function save() {
    if (!form) return;
    const changes: string[] = [];
    for (const field of FIELDS) if ((form[field.key] ?? "") !== (saved![field.key] ?? "")) changes.push(`${field.label}: ${String(form[field.key] ?? "") || "(blank)"}`);
    if (form.estimateDepositPercent !== saved!.estimateDepositPercent) changes.push(`Default deposit: ${form.estimateDepositPercent ?? "none"}%`);
    if (form.estimatePaymentTerms !== saved!.estimatePaymentTerms) changes.push("Payment terms text");
    if (JSON.stringify(form.discountTypes) !== JSON.stringify(saved!.discountTypes)) changes.push("Discount types");
    if (Boolean(form.autoSendReceipts) !== Boolean(saved!.autoSendReceipts)) changes.push(`Automatic receipts after online payments: ${form.autoSendReceipts ? "on" : "off"}`);
    if (!(await confirmAction("Save company settings?", `${changes.join("\n")}\n\nThis changes every new estimate and invoice for the company.`, "Save"))) return;
    setBusy(true);
    setError("");
    try {
      const body: Record<string, unknown> = {};
      for (const field of FIELDS) body[field.key] = form[field.key] ?? "";
      body.estimateDepositPercent = form.estimateDepositPercent;
      body.estimatePaymentTerms = form.estimatePaymentTerms ?? "";
      body.discountTypes = form.discountTypes.map(({ id, name, kind, value, cap, enabled }) => ({ id, name, kind, value, cap, enabled }));
      body.autoSendReceipts = Boolean(form.autoSendReceipts);
      const data = await api<{ company: Company }>("/settings/company", { method: "PATCH", body: JSON.stringify(body) });
      setSaved(data.company);
      setForm(data.company);
      setNotice("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Company settings</Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice && !dirty ? <Text style={ui.notice}>{notice}</Text> : null}
      <Text style={ui.section}>Business</Text>
      {FIELDS.map((field) => (
        <View key={field.key}>
          <Text style={ui.label}>{field.label}</Text>
          <TextInput testID={`co-${field.key}`} style={ui.input} keyboardType={field.keyboard ?? "default"} autoCapitalize={field.keyboard ? "none" : "words"} value={String(form[field.key] ?? "")} onChangeText={(text) => setForm({ ...form, [field.key]: text })} />
        </View>
      ))}
      <Text style={ui.hint}>Time zone: {form.timezone} (change on the web).</Text>

      <Text style={ui.section}>Estimates</Text>
      <Text style={ui.label}>Default deposit (% of the estimate total)</Text>
      <TextInput testID="co-deposit" style={ui.input} keyboardType="decimal-pad" value={form.estimateDepositPercent === null ? "" : String(form.estimateDepositPercent)} placeholder="No default deposit" placeholderTextColor={colors.muted} onChangeText={(text) => setForm({ ...form, estimateDepositPercent: text.trim() === "" ? null : Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
      <Text style={ui.label}>Payment terms (shown on estimates)</Text>
      <TextInput style={[ui.input, { minHeight: 70, textAlignVertical: "top" }]} multiline value={form.estimatePaymentTerms ?? ""} onChangeText={(text) => setForm({ ...form, estimatePaymentTerms: text })} />

      <Text style={ui.section}>Discount types</Text>
      {form.discountTypes.map((type, index) => (
        <View key={type.id} style={ui.card} testID={`co-discount-${index}`}>
          <View style={ui.between}>
            <TextInput style={[ui.input, { flex: 1, marginRight: 8 }]} value={type.name} onChangeText={(name) => setType(index, { name })} />
            <Switch value={type.enabled} onValueChange={(enabled) => setType(index, { enabled })} />
          </View>
          <View style={[ui.row, { marginTop: 6 }]}>
            {(["percent", "amount"] as const).map((kind) => (
              <Pressable key={kind} onPress={() => setType(index, { kind, cap: kind === "amount" ? null : type.cap })} style={[ui.chip, type.kind === kind && ui.chipOn]}>
                <Text style={type.kind === kind ? ui.chipOnText : ui.secondaryText}>{kind === "percent" ? "Percent" : "Dollar amount"}</Text>
              </Pressable>
            ))}
          </View>
          <View style={[ui.row, { alignItems: "flex-end" }]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={ui.hint}>{type.kind === "percent" ? "Percent off" : "Dollars off"}</Text>
              <TextInput style={ui.input} keyboardType="decimal-pad" value={String(type.value)} onChangeText={(text) => setType(index, { value: Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
            </View>
            {type.kind === "percent" ? (
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={ui.hint}>Max discount ($, optional)</Text>
                <TextInput style={ui.input} keyboardType="decimal-pad" value={type.cap === null ? "" : String(type.cap)} placeholder="No max" placeholderTextColor={colors.muted} onChangeText={(text) => setType(index, { cap: text.trim() === "" ? null : Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
              </View>
            ) : null}
          </View>
          <Pressable onPress={() => setForm({ ...form, discountTypes: form.discountTypes.filter((_, i) => i !== index) })}><Text style={[ui.link, { marginTop: 6 }]}>Remove</Text></Pressable>
        </View>
      ))}
      <Pressable onPress={() => setForm({ ...form, discountTypes: [...form.discountTypes, { id: `new_${Date.now()}`, name: "New discount", kind: "percent", value: 10, cap: null, enabled: true }] })}>
        <Text style={ui.link}>+ Add discount type</Text>
      </Pressable>

      <Text style={ui.section}>Payment receipts</Text>
      <View style={[ui.between, { marginTop: 8 }]}>
        <View style={{ flex: 1, paddingRight: 12 }}>
          <Text style={ui.body}>Automatically send a receipt after online card/ACH payments</Text>
          <Text style={ui.hint}>Off by default. When this is on, a card or bank payment on the customer pay page sends the default receipt text and email. Cash and check still use the Send receipt step on the payment.</Text>
        </View>
        <Switch testID="co-auto-receipts" value={Boolean(form.autoSendReceipts)} onValueChange={(value) => setForm({ ...form, autoSendReceipts: value })} />
      </View>

      <Pressable testID="co-save" style={[ui.primary, (!dirty || busy) && ui.disabled]} disabled={!dirty || busy} onPress={() => void save()}>
        <Text style={ui.primaryText}>{busy ? "Saving…" : "Save settings"}</Text>
      </Pressable>
      <Text style={ui.hint}>Logo, terms and conditions, business hours and texting setup are on the web app.</Text>
    </ScrollView>
  );
}
