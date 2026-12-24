import { useEffect, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { api, ApiError, companyTimeZone } from "../api";
import { addressLine, customerName, type Customer, type Estimate } from "../office/types";
import { useAskStatus } from "../office/aiStatus";
import { ui } from "../office/ui";
import { AddressSuggest } from "../office/AddressSuggest";
import { HousePhoto } from "../office/HousePhoto";
import { CreateExtras, emptyExtras, extrasTimes, linesPayload } from "../office/CreateExtras";
import { WalkAndTalkCard } from "../office/WalkAndTalk";
import { featureOn } from "../features";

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

  // Address used for this estimate; starts as the picked customer's address and can be edited.
  const [jobAddress, setJobAddress] = useState({ address1: "", city: "", state: "FL", postalCode: "" });
  const [searched, setSearched] = useState("");

  function pick(customer: Customer) {
    setPicked(customer);
    setMode("existing");
    setJobAddress({ address1: customer.address1 ?? "", city: customer.city ?? "", state: customer.state ?? "FL", postalCode: customer.postalCode ?? "" });
    setMatches([]);
  }

  useEffect(() => {
    if (!customerId) return;
    api<{ customer: Customer }>(`/customers/${customerId}`).then((data) => pick(data.customer)).catch(() => setMode("new"));
  }, [customerId]);

  useEffect(() => {
    const text = q.trim();
    if (mode !== "existing" || picked || text.length < 2) {
      setMatches([]);
      setSearched("");
      return;
    }
    const timer = setTimeout(() => {
      api<{ customers: Customer[] }>(`/customers?q=${encodeURIComponent(text)}`)
        .then((data) => {
          const list = data.customers.slice(0, 20);
          setMatches(list);
          setSearched(text);
          // Typed the whole name of exactly one customer: select them without a tap.
          const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
          const exact = list.filter((customer) => norm(customerName(customer)) === norm(text));
          if (exact.length === 1) pick(exact[0]!);
        })
        .catch(() => {
          setMatches([]);
          setSearched(text);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [q, mode, picked]);

  function startNewNamed(text: string) {
    const [first, ...rest] = text.trim().split(/\s+/);
    setForm((current) => ({ ...current, firstName: first ?? "", lastName: rest.join(" ") }));
    setMode("new");
  }

  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
  const ready = mode === "existing" ? Boolean(picked) : form.firstName.trim().length > 0;
  const addressChanged = Boolean(picked) && (jobAddress.address1 !== (picked?.address1 ?? "") || jobAddress.city !== (picked?.city ?? "") || jobAddress.postalCode !== (picked?.postalCode ?? "") || jobAddress.state !== (picked?.state ?? "FL"));
  const notReadyHint = mode === "existing" ? (q.trim() ? "Pick a customer from the list, or create a new one." : "Search for the customer, then pick them from the list.") : "Add the customer's first name.";

  async function create() {
    setSaving(true);
    setError("");
    try {
      const body =
        mode === "existing" && picked
          ? { customerId: picked.id, firstName: picked.firstName, lastName: picked.lastName, summary: summary.trim() || undefined, leadSource: "Office" }
          : { ...Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim() || undefined])), summary: summary.trim() || undefined, leadSource: "Office" };
      if (mode === "existing" && picked && addressChanged) {
        // The estimate uses the customer's address, so an edited address is saved on the customer first.
        await api(`/customers/${picked.id}`, { method: "PATCH", body: JSON.stringify(jobAddress) });
      }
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
      {customerId && featureOn("voiceToEstimate") ? <WalkAndTalkCard customerId={customerId} onApplied={onCreated} /> : null}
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
          <View style={ui.card} testID="picked-customer">
            <View style={[ui.row, { alignSelf: "flex-start", backgroundColor: "#fff1e6", borderColor: "#ff7a1a", borderWidth: 1, borderRadius: 999, paddingLeft: 12, paddingRight: 4, paddingVertical: 4, alignItems: "center", gap: 6 }]}>
              <Text style={[ui.cardTitle, { marginBottom: 0 }]}>✓ {customerName(picked)}</Text>
              {!customerId ? (
                <Pressable onPress={() => { setPicked(null); setQ(""); }} accessibilityLabel="Change customer" testID="picked-customer-clear" style={{ paddingHorizontal: 8, paddingVertical: 2 }}>
                  <Text style={[ui.cardTitle, { marginBottom: 0 }]}>✕</Text>
                </Pressable>
              ) : null}
            </View>
            {picked.phone ? <Text style={ui.meta}>{displayPhone(picked.phone)}</Text> : null}
            {picked.email ? <Text style={ui.meta}>{picked.email}</Text> : null}
            <Text style={[ui.label, { marginTop: 8 }]}>Address for this estimate</Text>
            <AddressSuggest value={jobAddress} onChange={(next) => setJobAddress((prev) => ({ ...prev, ...next }))} testID="picked-address" />
            {addressChanged ? <Text style={ui.hint}>The new address is saved on the customer when you create the estimate.</Text> : null}
            <HousePhoto address={[jobAddress.address1, jobAddress.city, jobAddress.state, jobAddress.postalCode].filter(Boolean).join(", ")} />
          </View>
        ) : (
          <>
            <TextInput style={ui.input} placeholder="Type the customer's name, phone or address" value={q} onChangeText={setQ} autoCapitalize="words" autoCorrect={false} autoFocus={!customerId} testID="customer-search" />
            {matches.map((customer) => (
              <Pressable key={customer.id} style={ui.card} onPress={() => pick(customer)} testID={`customer-match-${customer.id}`} accessibilityRole="button">
                <Text style={ui.cardTitle}>{customerName(customer)}</Text>
                {addressLine(customer) ? <Text style={ui.meta}>{addressLine(customer)}</Text> : null}
                {customer.phone ? <Text style={ui.meta}>{displayPhone(customer.phone)}</Text> : null}
              </Pressable>
            ))}
            {searched && searched === q.trim() && !matches.length ? <Text style={ui.hint} testID="customer-no-match">No customer matches "{searched}".</Text> : null}
            {q.trim().length >= 2 ? (
              <Pressable style={ui.secondary} onPress={() => startNewNamed(q)} testID="customer-create-new">
                <Text style={ui.secondaryText}>Create new customer named "{q.trim()}"</Text>
              </Pressable>
            ) : null}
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
      {!ready ? <Text style={[ui.hint, { marginTop: 8 }]} testID="create-estimate-hint">{notReadyHint}</Text> : null}
      <Pressable accessibilityRole="button" style={[ui.primary, (!ready || saving) && ui.disabled]} disabled={!ready || saving} onPress={() => void create()} testID="create-estimate">
        <Text style={ui.primaryText}>{saving ? "Creating…" : extras.lines.length ? "Create estimate" : "Create and add line items"}</Text>
      </Pressable>
    </KeyboardScrollView>
  );
}
