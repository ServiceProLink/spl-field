import { displayPhone, floridaCallConsentDisclosure, smsConsentDisclosure } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { api } from "../api";
import { AddressSuggest } from "../office/AddressSuggest";
import { HousePhoto } from "../office/HousePhoto";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";
import { useFeatures } from "../features";
import { contactsImportSupported, pickContact } from "../contactsImport";

export type CustomerProfile = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  phoneType?: string;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  smsOptedOut?: boolean;
  companyName?: string | null;
  customerType?: string;
  altPhone?: string | null;
  tags?: string[];
  leadSource?: string | null;
  referredBy?: string | null;
  notes?: string | null;
  doNotService?: boolean;
  emailOptedOut?: boolean;
  doNotCall?: boolean;
  smsConsent?: boolean;
  callConsent?: boolean;
};

type Form = {
  firstName: string; lastName: string; companyName: string; customerType: "homeowner" | "business"; email: string; phone: string; phoneType: string; altPhone: string;
  address1: string; city: string; state: string; postalCode: string; notes: string; tags: string; leadSource: string; referredBy: string;
  textNotifications: boolean; emailNotifications: boolean; doNotService: boolean; smsConsent: boolean; callConsent: boolean; doNotCall: boolean;
};

const fromProfile = (c?: CustomerProfile | null): Form => ({
  firstName: c?.firstName ?? "", lastName: c?.lastName ?? "", companyName: c?.companyName ?? "", customerType: c?.customerType === "business" ? "business" : "homeowner",
  email: c?.email ?? "", phone: c?.phone ? displayPhone(c.phone) : "", phoneType: c?.phoneType ?? "mobile", altPhone: c?.altPhone ? displayPhone(c.altPhone) : "",
  address1: c?.address1 ?? "", city: c?.city ?? "", state: c?.state ?? (c ? "" : "FL"), postalCode: c?.postalCode ?? "", notes: c?.notes ?? "",
  tags: (c?.tags ?? []).join(", "), leadSource: c?.leadSource ?? "", referredBy: c?.referredBy ?? "",
  textNotifications: c ? !c.smsOptedOut : false, emailNotifications: c ? !c.emailOptedOut : false, doNotService: Boolean(c?.doNotService),
  smsConsent: Boolean(c?.smsConsent), callConsent: Boolean(c?.callConsent), doNotCall: Boolean(c?.doNotCall),
});

/**
 * Create or edit a customer (structure like HCP's create-customer form: contact info, Homeowner/Business, address,
 * notes, tags, lead source, referred by, notification preferences, "Do not service"). Nothing is sent to the customer.
 */
export function CustomerFormScreen({ customer, onBack, onSaved }: { customer?: CustomerProfile | null; onBack: () => void; onSaved: (customerId: string) => void }) {
  const editing = Boolean(customer?.id);
  const [form, setForm] = useState<Form>(fromProfile(customer));
  const features = useFeatures();
  const [importNote, setImportNote] = useState("");
  const [sources, setSources] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [companyName, setCompanyName] = useState("this contractor");
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  useEffect(() => {
    api<{ sources: { name: string }[] }>("/lead-sources").then((data) => setSources(data.sources.map((s) => s.name).slice(0, 12))).catch(() => undefined);
    api<{ company: { name: string } }>("/settings/company").then((data) => setCompanyName(data.company.name)).catch(() => undefined);
  }, []);

  async function save() {
    if (!form.firstName.trim()) {
      setError("First name is required.");
      return;
    }
    setSaving(true);
    setError("");
    const body = {
      firstName: form.firstName, lastName: form.lastName, companyName: form.companyName, customerType: form.customerType, email: form.email, phone: form.phone, phoneType: form.phoneType,
      altPhone: form.altPhone, address1: form.address1, city: form.city, state: form.state, postalCode: form.postalCode, notes: form.notes,
      tags: form.tags, leadSource: form.leadSource, referredBy: form.referredBy, smsOptedOut: !form.textNotifications, emailOptedOut: !form.emailNotifications, doNotService: form.doNotService,
      smsConsent: form.smsConsent, callConsent: form.callConsent, emailConsent: form.emailNotifications, doNotCall: form.doNotCall || !form.callConsent,
    };
    try {
      if (editing && customer) {
        await api(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify(body) });
        onSaved(customer.id);
      } else {
        const made = await api<{ customer: { id: string } }>("/customers", { method: "POST", body: JSON.stringify(body) });
        onSaved(made.customer.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setSaving(false);
    }
  }

  const field = (label: string, key: keyof Form, props: Partial<React.ComponentProps<typeof TextInput>> = {}) => (
    <>
      <Text style={ui.label}>{label}</Text>
      <TextInput style={ui.input} value={String(form[key] ?? "")} onChangeText={(value) => set(key, value as never)} testID={`customer-form-${key}`} {...props} />
    </>
  );
  const toggle = (label: string, key: "textNotifications" | "emailNotifications" | "doNotService" | "smsConsent" | "callConsent" | "doNotCall", hint?: string) => (
    <View style={[ui.between, { marginTop: 12 }]}>
      <View style={{ flex: 1 }}>
        <Text style={[ui.body, { fontFamily: fonts.semibold }]}>{label}</Text>
        {hint ? <Text style={ui.hint}>{hint}</Text> : null}
      </View>
      <Switch value={form[key]} onValueChange={(value) => set(key, value)} testID={`customer-form-${key}`} />
    </View>
  );
  const choice = <T extends string>(options: [T, string][], value: T, onPick: (next: T) => void, testPrefix: string) => (
    <View style={[ui.row, { marginTop: 6, flexWrap: "wrap" }]}>
      {options.map(([key, label]) => (
        <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: value === key }} onPress={() => onPick(key)} testID={`${testPrefix}-${key}`} style={{ borderWidth: 1.5, borderColor: value === key ? colors.accent : colors.line, backgroundColor: value === key ? colors.tint : colors.panel, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 }}>
          <Text style={ui.secondaryText}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );

  async function importContact() {
    setImportNote("");
    try {
      const c = await pickContact();
      if (!c) return;
      setForm((prev) => ({
        ...prev,
        firstName: c.firstName || prev.firstName, lastName: c.lastName || prev.lastName, phone: c.phone ? displayPhone(c.phone) : prev.phone, email: c.email || prev.email,
        address1: c.address1 || prev.address1, city: c.city || prev.city, state: c.state || prev.state, postalCode: c.postalCode || prev.postalCode, companyName: c.companyName || prev.companyName,
      }));
      setImportNote("Filled in from your contacts. Check it, then save.");
    } catch (err) {
      setImportNote(err instanceof Error ? err.message : "Contacts didn't open.");
    }
  }

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="customer-form">
      <Pressable onPress={onBack} testID="customer-form-back"><Text style={ui.back}>‹ {editing ? "Customer" : "Back"}</Text></Pressable>
      <Text style={ui.title}>{editing ? "Edit customer" : "New customer"}</Text>
      {!editing && features.contacts_import && contactsImportSupported() ? (
        <Pressable style={ui.secondaryFit} onPress={() => void importContact()} testID="customer-import-contact"><Text style={ui.secondaryText}>Import from contacts</Text></Pressable>
      ) : null}
      {importNote ? <Text style={ui.hint}>{importNote}</Text> : null}
      <Text style={ui.section}>Contact info</Text>
      {choice([["homeowner", "Homeowner"], ["business", "Business"]], form.customerType, (next) => set("customerType", next), "customer-type")}
      {field("First name", "firstName", { autoCapitalize: "words" })}
      {field("Last name", "lastName", { autoCapitalize: "words" })}
      {field(form.customerType === "business" ? "Company" : "Company (optional)", "companyName", { autoCapitalize: "words" })}
      {field("Mobile phone", "phone", { keyboardType: "phone-pad" })}
      {choice([["mobile", "Mobile"], ["landline", "Landline"], ["other", "Other"]], form.phoneType, (next) => set("phoneType", next), "customer-phone-type")}
      {field("Other phone", "altPhone", { keyboardType: "phone-pad" })}
      {field("Email", "email", { keyboardType: "email-address", autoCapitalize: "none" })}
      <Text style={ui.section}>Service address</Text>
      <AddressSuggest
        value={{ address1: form.address1, city: form.city, state: form.state, postalCode: form.postalCode }}
        onChange={(next) => setForm((prev) => ({ ...prev, ...next }))}
        streetLabel="Street"
        testID="customer-address"
      />
      <HousePhoto address={[form.address1, form.city, form.state, form.postalCode].filter(Boolean).join(", ")} />
      <Text style={ui.section}>Details</Text>
      {field("Notes", "notes", { multiline: true, style: [ui.input, { minHeight: 80, textAlignVertical: "top" }] })}
      {field("Tags (comma separated)", "tags", { autoCapitalize: "none" })}
      {field("Lead source", "leadSource")}
      {sources.length ? (
        <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
          {sources.map((name) => (
            <Pressable key={name} onPress={() => set("leadSource", name)} style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={ui.hint}>{name}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {field("Referred by", "referredBy", { autoCapitalize: "words" })}
      <Text style={ui.section}>Notifications</Text>
      {toggle("SMS consent", "smsConsent", smsConsentDisclosure(companyName))}
      {toggle("Call consent", "callConsent", floridaCallConsentDisclosure(companyName))}
      {toggle("Text notifications", "textNotifications", "Appointment texts from your business number. Off = opted out.")}
      {toggle("Email notifications", "emailNotifications")}
      {toggle("Do not call", "doNotCall", "Blocks outbound and AI calls to this customer.")}
      {toggle("Do not service", "doNotService", "Flags this customer for the office. Nothing is sent to them.")}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <Pressable style={[ui.primary, saving && ui.disabled]} disabled={saving} onPress={() => void save()} testID="customer-form-save" accessibilityRole="button">
        <Text style={ui.primaryText}>{saving ? "Saving…" : editing ? "Save customer" : "Create customer"}</Text>
      </Pressable>
      <Text style={ui.hint}>Nothing is texted or emailed when you save.</Text>
    </KeyboardScrollView>
  );
}
