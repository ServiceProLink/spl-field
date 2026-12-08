import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { api, ApiError, companyTimeZone } from "../api";
import { addressLine, customerName, type Customer, type Estimate } from "../office/types";
import { useAskStatus } from "../office/aiStatus";
import { ui } from "../office/ui";
import { AddressSuggest } from "../office/AddressSuggest";
import { HousePhoto } from "../office/HousePhoto";
import { CreateExtras, emptyExtras, extrasTimes, linesPayload } from "../office/CreateExtras";

/**
 * New estimate (office only; POST /estimates is office-only on the server too).
 * Pick an existing customer or type a new one. Lines are added on the next screen.
 */
export function NewEstimateScreen({ customerId, onBack, onCreated, onAiDraft }: { customerId?: string | null; onBack: () => void; onCreated: (estimateId: string) => void; onAiDraft?: (customerId?: string | null) => void }) {
  const ask = useAskStatus();
  const [mode, setMode] = useState<"existing" | "new">(customerId ? "existing" : "new");
  const [picked, setPicked] = useState<Customer | null>(null);
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState<Customer[]>([]);
  const [form, setForm] = useState({ firstName: "", lastName: "", phone: "", email: "", address1: "", city: "", state: "FL", postalCode: "" });
  const [summary, setSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [extras, setExtras] = useState(emptyExtras());

  useEffect(() => {
    if (!customerId) return;
    api<{ customer: Customer }>(`/customers/${customerId}`).then((data) => setPicked(data.customer)).catch(() => setMode("new"));
  }, [customerId]);

  useEffect(() => {
    if (mode !== "existing" || picked || q.trim().length < 2) {
      setMatches([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ customers: Customer[] }>(`/customers?q=${encodeURIComponent(q.trim())}`).then((data) => setMatches(data.customers.slice(0, 20))).catch(() => setMatches([]));
    }, 300);
    return () => clearTimeout(timer);
  }, [q, mode, picked]);

  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
  const ready = mode === "existing" ? Boolean(picked) : form.firstName.trim().length > 0;

  async function create() {
    setSaving(true);
    setError("");
    try {
      const body =
        mode === "existing" && picked
          ? { customerId: picked.id, firstName: picked.firstName, lastName: picked.lastName, summary: summary.trim() || undefined, leadSource: "Office" }
          : { ...Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim() || undefined])), summary: summary.trim() || undefined, leadSource: "Office" };
      const times = extrasTimes(extras, await companyTimeZone());
      const data = await api<{ estimate: Estimate }>("/estimates", { method: "POST", body: JSON.stringify({ ...body, ...(times ?? {}), assigneeUserId: extras.assigneeUserId ?? undefined }) });
      const optionId = data.estimate.options?.[0]?.id;
      if (extras.lines.length && optionId) await api(`/estimates/${data.estimate.id}`, { method: "PATCH", body: JSON.stringify({ optionId, lines: linesPayload(extras.lines) }) });
      onCreated(data.estimate.id);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Creating an estimate needs a connection." : err instanceof Error ? err.message : "The estimate wasn't created.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ Back</Text></Pressable>
      <Text style={ui.title}>New estimate</Text>
      {onAiDraft && ask.status?.ai.canDraft ? (
        <Pressable style={[ui.secondaryFit, { alignSelf: "stretch" }]} onPress={() => onAiDraft(customerId)} testID="new-estimate-ai" accessibilityRole="button">
          <Text style={ui.secondaryText}>Draft with AI instead</Text>
          <Text style={ui.hint}>Describe the job and get a draft from your price book</Text>
        </Pressable>
      ) : null}
      <View style={[ui.row, { marginTop: 12 }]}>
        {(["existing", "new"] as const).map((key) => (
          <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: mode === key }} onPress={() => setMode(key)} style={[ui.secondary, mode === key && { borderColor: "#ff7a1a" }]}>
            <Text style={ui.secondaryText}>{key === "existing" ? "Existing customer" : "New customer"}</Text>
          </Pressable>
        ))}
      </View>

      {mode === "existing" ? (
        picked ? (
          <View style={ui.card}>
            <Text style={ui.cardTitle}>{customerName(picked)}</Text>
            {addressLine(picked) ? <Text style={ui.meta}>{addressLine(picked)}</Text> : null}
            {!customerId ? <Pressable onPress={() => setPicked(null)}><Text style={[ui.link, { marginTop: 8 }]}>Pick someone else</Text></Pressable> : null}
          </View>
        ) : (
          <>
            <TextInput style={ui.input} placeholder="Search customers" value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} />
            {matches.map((customer) => (
              <Pressable key={customer.id} style={ui.card} onPress={() => setPicked(customer)}>
                <Text style={ui.cardTitle}>{customerName(customer)}</Text>
                {addressLine(customer) ? <Text style={ui.meta}>{addressLine(customer)}</Text> : null}
              </Pressable>
            ))}
          </>
        )
      ) : (
        <>
          <Text style={ui.label}>First name *</Text>
          <TextInput style={ui.input} value={form.firstName} onChangeText={set("firstName")} textContentType="givenName" />
          <Text style={ui.label}>Last name</Text>
          <TextInput style={ui.input} value={form.lastName} onChangeText={set("lastName")} textContentType="familyName" />
          <Text style={ui.label}>Mobile phone</Text>
          <TextInput style={ui.input} value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" textContentType="telephoneNumber" />
          <Text style={ui.label}>Email</Text>
          <TextInput style={ui.input} value={form.email} onChangeText={set("email")} keyboardType="email-address" autoCapitalize="none" textContentType="emailAddress" />
          <AddressSuggest
            value={{ address1: form.address1, city: form.city, state: form.state, postalCode: form.postalCode }}
            onChange={(next) => setForm((prev) => ({ ...prev, ...next }))}
            testID="estimate-address"
          />
          <HousePhoto address={[form.address1, form.city, form.state, form.postalCode].filter(Boolean).join(", ")} />
        </>
      )}

      <Text style={ui.label}>What's the job?</Text>
      <TextInput style={ui.input} value={summary} onChangeText={setSummary} placeholder="e.g. 2-car garage, flake" />
      <CreateExtras kind="estimate" value={extras} onChange={setExtras} testID="estimate-extras" />
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <Pressable accessibilityRole="button" style={[ui.primary, (!ready || saving) && ui.disabled]} disabled={!ready || saving} onPress={() => void create()} testID="create-estimate">
        <Text style={ui.primaryText}>{saving ? "Creating…" : extras.lines.length ? "Create estimate" : "Create and add line items"}</Text>
      </Pressable>
    </KeyboardScrollView>
  );
}
