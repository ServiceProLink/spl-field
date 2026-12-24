import { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors } from "../theme";
import { featureOn } from "../features";

/**
 * Company settings on the phone (step 5), for people with "Update company settings" (dispatchers by default).
 * GET/PATCH /settings/company. Covers the everyday fields plus estimate defaults: deposit percent and discount types.
 * Logo, terms and GoHighLevel stay on the web. Business hours and service area are on this screen too.
 */
type DiscountType = { id: string; name: string; kind: "percent" | "amount"; value: number; cap: number | null; enabled: boolean };
type HoursDay = { open: string; close: string; closed: boolean };
type Hours = { mon: HoursDay; tue: HoursDay; wed: HoursDay; thu: HoursDay; fri: HoursDay; sat: HoursDay; sun: HoursDay };
const WEEKDAYS: { key: keyof Hours; label: string }[] = [
  { key: "mon", label: "Monday" },
  { key: "tue", label: "Tuesday" },
  { key: "wed", label: "Wednesday" },
  { key: "thu", label: "Thursday" },
  { key: "fri", label: "Friday" },
  { key: "sat", label: "Saturday" },
  { key: "sun", label: "Sunday" },
];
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
  autoJobOnApproval?: boolean;
  estimatePaymentTerms: string | null;
  discountTypes: DiscountType[];
  autoSendReceipts?: boolean;
  defaultPaymentTermsDays?: number | null;
  businessHours?: Hours;
  serviceArea?: string[];
  reviewUrl?: string | null;
  estimatePhotoRelease?: boolean;
  financingEnabled?: boolean;
  financingProvider?: string;
  financingUrl?: string | null;
  financingMinAmount?: number;
  financingNote?: string | null;
};
function termsLabel(days: number | null | undefined): string {
  const value = days ?? 14;
  return value === 0 ? "Due on receipt" : `Net ${value}`;
}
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
  const [serviceAreaText, setServiceAreaText] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const data = await api<{ company: Company }>("/settings/company");
        setSaved(data.company);
        setForm(data.company);
        setServiceAreaText((data.company.serviceArea ?? []).join("\n"));
      } catch (err) {
        setError(err instanceof ApiError && err.status === 0 ? "Offline. Settings need a connection." : err instanceof Error ? err.message : "Settings didn't load.");
      }
    })();
  }, []);

  if (!form || !saved) {
    return (
      <KeyboardScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
        <Text style={ui.title}>Company settings</Text>
        {error ? <Text style={ui.error}>{error}</Text> : <Text style={ui.meta}>Loading…</Text>}
      </KeyboardScrollView>
    );
  }

  const setType = (index: number, change: Partial<DiscountType>) => setForm({ ...form, discountTypes: form.discountTypes.map((t, i) => (i === index ? { ...t, ...change } : t)) });
  const parsedArea = serviceAreaText.split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved) || JSON.stringify(parsedArea) !== JSON.stringify(saved.serviceArea ?? []);

  async function save() {
    if (!form) return;
    const changes: string[] = [];
    for (const field of FIELDS) if ((form[field.key] ?? "") !== (saved![field.key] ?? "")) changes.push(`${field.label}: ${String(form[field.key] ?? "") || "(blank)"}`);
    if (form.estimateDepositPercent !== saved!.estimateDepositPercent) changes.push(`Default deposit: ${form.estimateDepositPercent ?? "none"}%`);
    if (form.estimatePaymentTerms !== saved!.estimatePaymentTerms) changes.push("Payment terms text");
    if (Boolean(form.autoJobOnApproval) !== Boolean(saved!.autoJobOnApproval)) changes.push(`Auto-create job when customer approves or pays deposit: ${form.autoJobOnApproval ? "on" : "off"}`);
    if (JSON.stringify(form.discountTypes) !== JSON.stringify(saved!.discountTypes)) changes.push("Discount types");
    if (Boolean(form.autoSendReceipts) !== Boolean(saved!.autoSendReceipts)) changes.push(`Automatic receipts after online payments: ${form.autoSendReceipts ? "on" : "off"}`);
    if ((form.defaultPaymentTermsDays ?? null) !== (saved!.defaultPaymentTermsDays ?? null)) changes.push(`Invoice payment terms: ${termsLabel(form.defaultPaymentTermsDays)}`);
    if (JSON.stringify(form.businessHours) !== JSON.stringify(saved!.businessHours)) changes.push("Business hours");
    if (JSON.stringify(parsedArea) !== JSON.stringify(saved!.serviceArea ?? [])) changes.push("Service area");
    if ((form.reviewUrl ?? "") !== (saved!.reviewUrl ?? "")) changes.push("Google Review URL");
    if (Boolean(form.estimatePhotoRelease) !== Boolean(saved!.estimatePhotoRelease)) changes.push("Estimate photo release");
    if (Boolean(form.financingEnabled) !== Boolean(saved!.financingEnabled)) changes.push(`Customer financing: ${form.financingEnabled ? "on" : "off"}`);
    if ((form.financingUrl ?? "") !== (saved!.financingUrl ?? "")) changes.push("Financing prequalification link");
    if ((form.financingMinAmount ?? 500) !== (saved!.financingMinAmount ?? 500)) changes.push(`Financing minimum: $${form.financingMinAmount ?? 500}`);
    if ((form.financingNote ?? "") !== (saved!.financingNote ?? "")) changes.push("Financing note");
    if (!(await confirmAction("Save company settings?", `${changes.join("\n")}\n\nThis changes every new estimate and invoice for the company.`, "Save"))) return;
    setBusy(true);
    setError("");
    try {
      const body: Record<string, unknown> = {};
      for (const field of FIELDS) body[field.key] = form[field.key] ?? "";
      body.estimateDepositPercent = form.estimateDepositPercent;
      body.estimatePaymentTerms = form.estimatePaymentTerms ?? "";
      body.autoJobOnApproval = Boolean(form.autoJobOnApproval);
      body.discountTypes = form.discountTypes.map(({ id, name, kind, value, cap, enabled }) => ({ id, name, kind, value, cap, enabled }));
      body.autoSendReceipts = Boolean(form.autoSendReceipts);
      body.defaultPaymentTermsDays = form.defaultPaymentTermsDays ?? null;
      if (form.businessHours) body.businessHours = form.businessHours;
      body.serviceArea = parsedArea;
      body.reviewUrl = form.reviewUrl ?? "";
      body.estimatePhotoRelease = Boolean(form.estimatePhotoRelease);
      body.financingEnabled = Boolean(form.financingEnabled);
      body.financingProvider = form.financingProvider ?? "wisetack";
      body.financingUrl = form.financingUrl ?? "";
      body.financingMinAmount = form.financingMinAmount ?? 500;
      body.financingNote = form.financingNote ?? "";
      const data = await api<{ company: Company }>("/settings/company", { method: "PATCH", body: JSON.stringify(body) });
      setSaved(data.company);
      setForm(data.company);
      setServiceAreaText((data.company.serviceArea ?? []).join("\n"));
      setNotice("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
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
      {featureOn("beforeAfterMarketing") ? (
        <>
      <Text style={ui.label}>Google Review URL</Text>
      <TextInput testID="co-reviewUrl" style={ui.input} keyboardType="url" autoCapitalize="none" value={form.reviewUrl ?? ""} onChangeText={(text) => setForm({ ...form, reviewUrl: text })} placeholder="https://" />
      <Text style={ui.hint}>Used when you ask a customer for a review. Must start with https://.</Text>
      <View style={ui.between}>
        <Text style={ui.label}>Estimate photo release</Text>
        <Switch value={Boolean(form.estimatePhotoRelease)} onValueChange={(value) => setForm({ ...form, estimatePhotoRelease: value })} testID="co-estimatePhotoRelease" />
      </View>
      <Text style={ui.hint}>New jobs start with permission to use finished-floor photos in review requests and marketing.</Text>
        </>
      ) : null}

      <Text style={ui.section}>Business hours</Text>
      <Text style={ui.hint}>When the office is open. The schedule can hide hours outside this window.</Text>
      {(form.businessHours ? WEEKDAYS : []).map((day) => {
        const hours = form.businessHours![day.key];
        const setDay = (change: Partial<HoursDay>) => setForm({ ...form, businessHours: { ...form.businessHours!, [day.key]: { ...hours, ...change } } });
        return (
          <View key={day.key} style={ui.card} testID={`co-hours-${day.key}`}>
            <View style={ui.between}>
              <Text style={ui.cardTitle}>{day.label}</Text>
              <View style={ui.row}>
                <Text style={ui.hint}>{hours.closed ? "Closed" : "Open"}</Text>
                <Switch value={!hours.closed} onValueChange={(open) => setDay({ closed: !open })} />
              </View>
            </View>
            {hours.closed ? null : (
              <View style={[ui.row, { marginTop: 8, alignItems: "flex-end" }]}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={ui.hint}>Opens</Text>
                  <TextInput testID={`co-hours-${day.key}-open`} style={ui.input} value={hours.open} placeholder="07:00" placeholderTextColor={colors.muted} autoCapitalize="none" onChangeText={(open) => setDay({ open })} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={ui.hint}>Closes</Text>
                  <TextInput testID={`co-hours-${day.key}-close`} style={ui.input} value={hours.close} placeholder="17:00" placeholderTextColor={colors.muted} autoCapitalize="none" onChangeText={(close) => setDay({ close })} />
                </View>
              </View>
            )}
          </View>
        );
      })}

      <Text style={ui.section}>Service area</Text>
      <Text style={ui.hint}>Cities and ZIP codes you cover, one per line or separated by commas.</Text>
      <TextInput
        testID="co-service-area"
        style={[ui.input, { minHeight: 90, textAlignVertical: "top" }]}
        multiline
        value={serviceAreaText}
        placeholder={"Pensacola\n32507\nGulf Breeze"}
        placeholderTextColor={colors.muted}
        onChangeText={setServiceAreaText}
      />

      <Text style={ui.section}>Estimates</Text>
      <Text style={ui.label}>Default deposit (% of the estimate total)</Text>
      <TextInput testID="co-deposit" style={ui.input} keyboardType="decimal-pad" value={form.estimateDepositPercent === null ? "" : String(form.estimateDepositPercent)} placeholder="No default deposit" placeholderTextColor={colors.muted} onChangeText={(text) => setForm({ ...form, estimateDepositPercent: text.trim() === "" ? null : Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
      <Pressable
        testID="co-auto-job"
        accessibilityRole="switch"
        accessibilityState={{ checked: Boolean(form.autoJobOnApproval) }}
        onPress={() => setForm({ ...form, autoJobOnApproval: !form.autoJobOnApproval })}
        style={[ui.row, { marginTop: 12, alignItems: "flex-start" }]}
      >
        <View style={{ width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: form.autoJobOnApproval ? colors.accent : colors.line, backgroundColor: form.autoJobOnApproval ? colors.accent : colors.panel, alignItems: "center", justifyContent: "center", marginRight: 8 }}>
          {form.autoJobOnApproval ? <Text style={{ color: "#fff", fontWeight: "700" }}>✓</Text> : null}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={ui.body}>Create the job automatically when a customer approves an estimate or pays the deposit</Text>
          <Text style={ui.hint}>Off by default. The job lands in Needs scheduling. The customer isn't texted.</Text>
        </View>
      </Pressable>
      <Text style={ui.label}>Payment terms (shown on estimates)</Text>
      <TextInput style={[ui.input, { minHeight: 70, textAlignVertical: "top" }]} multiline value={form.estimatePaymentTerms ?? ""} onChangeText={(text) => setForm({ ...form, estimatePaymentTerms: text })} />
      <Text style={ui.section}>Customer financing</Text>
      <Text style={ui.hint}>Paste your Wisetack prequalification link. Customers only see financing when this is on and a link is saved.</Text>
      <View style={ui.between}>
        <Text style={ui.label}>Offer financing on estimates</Text>
        <Switch value={form.financingEnabled !== false} onValueChange={(value) => setForm({ ...form, financingEnabled: value })} testID="co-financingEnabled" />
      </View>
      <Text style={ui.label}>Prequalification link</Text>
      <TextInput testID="co-financingUrl" style={ui.input} keyboardType="url" autoCapitalize="none" value={form.financingUrl ?? ""} onChangeText={(text) => setForm({ ...form, financingUrl: text })} placeholder="https://" />
      <Text style={ui.label}>Minimum estimate amount ($)</Text>
      <TextInput testID="co-financingMin" style={ui.input} keyboardType="decimal-pad" value={form.financingMinAmount == null ? "500" : String(form.financingMinAmount)} onChangeText={(text) => setForm({ ...form, financingMinAmount: text.trim() === "" ? 500 : Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
      <Text style={ui.label}>Optional note</Text>
      <TextInput testID="co-financingNote" style={[ui.input, { minHeight: 70, textAlignVertical: "top" }]} multiline value={form.financingNote ?? ""} onChangeText={(text) => setForm({ ...form, financingNote: text })} />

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

      <Text style={ui.section}>Invoice payment terms</Text>
      <Text style={ui.hint}>Sets the due date on new invoices. You can still change it on any invoice.</Text>
      <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 8 }]} testID="co-terms">
        {[0, 7, 14, 15, 30].map((days) => {
          const on = (form.defaultPaymentTermsDays ?? 14) === days;
          return (
            <Pressable key={days} testID={`co-terms-${days}`} onPress={() => setForm({ ...form, defaultPaymentTermsDays: days })} style={on ? ui.chipOn : ui.chip}>
              <Text style={on ? ui.chipOnText : ui.chipText}>{termsLabel(days)}</Text>
            </Pressable>
          );
        })}
      </View>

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
      <Text style={ui.hint}>Logo, terms and conditions, and texting setup are on the web app.</Text>
    </KeyboardScrollView>
  );
}
