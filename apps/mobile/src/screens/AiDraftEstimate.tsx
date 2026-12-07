import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { api, ApiError } from "../api";
import { addressLine, customerName, type Customer, type Estimate } from "../office/types";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";

type Confidence = "high" | "medium" | "low";
type Line = { itemId: string; name: string; qty: number; unit: string; unitPrice: number; total: number; kind: string; why: string; confidence: Confidence; flag?: string };
type Option = { name: string; lines: Line[]; subtotal: number; discountAmount: number; total: number; depositAmount: number };
type Proposal = {
  description: string;
  size: { sqFt: number | null; source: string; note: string };
  options: Option[];
  discount: { label: string; percent: number; cap: number; reason: string } | null;
  depositPercent: number;
  flags: string[];
  unmatched: string[];
  usedModel: boolean;
  note: string;
};

const money = (value: number) => `$${(Math.round(value * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const round2 = (value: number) => Math.round(value * 100) / 100;
const EXAMPLE = "two-car garage, flake, crack repair, 10% military";
const CONFIDENCE_LABEL: Record<Confidence, string> = { high: "Good match", medium: "Likely match", low: "Check this" };

/**
 * Draft with AI (office only). Type or dictate the job, get a DRAFT built only from the company price book, review and edit it,
 * then save. Saving creates an unsent estimate; nothing goes to the customer and nothing is marked won.
 */
export function AiDraftEstimateScreen({ customerId, backLabel, onBack, onSaved }: { customerId?: string | null; backLabel: string; onBack: () => void; onSaved: (estimateId: string) => void }) {
  const [mode, setMode] = useState<"existing" | "new">(customerId ? "existing" : "new");
  const [picked, setPicked] = useState<Customer | null>(null);
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState<Customer[]>([]);
  const [form, setForm] = useState({ firstName: "", lastName: "", phone: "", email: "", address1: "", city: "", state: "FL", postalCode: "" });
  const [description, setDescription] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [options, setOptions] = useState<Option[]>([]);
  const [active, setActive] = useState(0);
  const [applyDiscount, setApplyDiscount] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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
  const haveCustomer = mode === "existing" ? Boolean(picked) : form.firstName.trim().length > 0;
  const fail = (err: unknown, fallback: string) =>
    setError(err instanceof ApiError && err.status === 0 ? "Offline. Drafting needs a connection." : err instanceof ApiError && err.status === 404 ? "AI drafts aren't turned on yet." : err instanceof Error ? err.message : fallback);

  async function draft() {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ proposal: Proposal }>("/estimates/ai-draft", { method: "POST", body: JSON.stringify({ description: description.trim(), customerId: mode === "existing" ? picked?.id : undefined }) });
      setProposal(data.proposal);
      setOptions(data.proposal.options);
      setActive(0);
      setApplyDiscount(Boolean(data.proposal.discount));
    } catch (err) {
      fail(err, "The draft didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const pct = proposal?.discount?.percent ?? 0;
  const cap = proposal?.discount?.cap ?? 0;
  const view = options.map((option) => {
    const lines = option.lines.map((line) => ({ ...line, total: round2(line.qty * line.unitPrice) }));
    const subtotal = round2(lines.reduce((sum, line) => sum + line.total, 0));
    const discountAmount = applyDiscount && proposal?.discount ? Math.min(round2((subtotal * pct) / 100), cap) : 0;
    const total = round2(subtotal - discountAmount);
    return { ...option, lines, subtotal, discountAmount, total, depositAmount: round2((total * (proposal?.depositPercent ?? 0)) / 100) };
  });
  const current = view[Math.min(active, Math.max(view.length - 1, 0))];

  function setQty(lineIndex: number, text: string) {
    const qty = Number(text.replace(/[^0-9.]/g, ""));
    setOptions((all) => all.map((option, index) => (index === active ? { ...option, lines: option.lines.map((line, i) => (i === lineIndex ? { ...line, qty: Number.isFinite(qty) ? qty : 0 } : line)) } : option)));
  }
  const removeLine = (lineIndex: number) => setOptions((all) => all.map((option, index) => (index === active ? { ...option, lines: option.lines.filter((_, i) => i !== lineIndex) } : option)));
  const ready = view.length > 0 && view.every((option) => option.lines.length > 0 && option.lines.every((line) => line.qty > 0));

  async function save() {
    if (!proposal) return;
    setBusy(true);
    setError("");
    try {
      const customer = mode === "existing" && picked ? { customerId: picked.id } : Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim() || undefined]));
      const data = await api<{ estimate: Estimate }>("/estimates/ai-draft/save", {
        method: "POST",
        body: JSON.stringify({
          ...customer,
          description: proposal.description,
          options: options.map((option) => ({ name: option.name, lines: option.lines.map((line) => ({ itemId: line.itemId, qty: line.qty })) })),
          discount: proposal.discount ? { apply: applyDiscount, percent: proposal.discount.percent } : undefined,
          depositPercent: proposal.depositPercent,
        }),
      });
      onSaved(data.estimate.id);
    } catch (err) {
      fail(err, "The estimate wasn't saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="ai-draft-screen">
      <Pressable onPress={proposal ? () => setProposal(null) : onBack} testID="ai-draft-back"><Text style={ui.back}>‹ {proposal ? "Edit description" : backLabel}</Text></Pressable>
      <Text style={ui.title}>Draft with AI</Text>
      <Text style={ui.hint}>Built from your price book only. You review and edit it first. Nothing is sent to the customer.</Text>

      {!proposal ? (
        <>
          <Text style={ui.label}>Customer</Text>
          <View style={[ui.row, { marginTop: 4 }]}>
            {(["existing", "new"] as const).map((key) => (
              <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: mode === key }} disabled={Boolean(customerId)} onPress={() => setMode(key)} style={[ui.secondary, mode === key && { borderColor: "#ff7a1a" }]} testID={`ai-customer-${key}`}>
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
                <TextInput style={ui.input} placeholder="Search customers" value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} testID="ai-customer-search" />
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
              <TextInput style={ui.input} placeholder="First name *" value={form.firstName} onChangeText={set("firstName")} textContentType="givenName" testID="ai-first-name" />
              <TextInput style={ui.input} placeholder="Last name" value={form.lastName} onChangeText={set("lastName")} textContentType="familyName" />
              <TextInput style={ui.input} placeholder="Mobile phone" value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" textContentType="telephoneNumber" />
              <TextInput style={ui.input} placeholder="Email" value={form.email} onChangeText={set("email")} keyboardType="email-address" autoCapitalize="none" textContentType="emailAddress" />
              <TextInput style={ui.input} placeholder="Street address" value={form.address1} onChangeText={set("address1")} textContentType="streetAddressLine1" />
              <View style={ui.row}>
                <TextInput style={[ui.input, { flex: 2 }]} placeholder="City" value={form.city} onChangeText={set("city")} />
                <TextInput style={[ui.input, { flex: 1 }]} placeholder="State" value={form.state} onChangeText={set("state")} autoCapitalize="characters" maxLength={2} />
                <TextInput style={[ui.input, { flex: 1.3 }]} placeholder="ZIP" value={form.postalCode} onChangeText={set("postalCode")} keyboardType="number-pad" maxLength={10} />
              </View>
            </>
          )}

          <Text style={ui.label}>Describe the job</Text>
          <TextInput style={[ui.input, { minHeight: 96, textAlignVertical: "top" }]} multiline value={description} onChangeText={setDescription} placeholder={`e.g. ${EXAMPLE}`} maxLength={600} testID="ai-description" />
          <Text style={ui.hint}>Tip: tap the microphone on your keyboard to dictate. Mention the size, the coating, extras, and "10% military" or "good, better, best" if you want them.</Text>
          <Pressable onPress={() => setDescription(EXAMPLE)} accessibilityRole="button"><Text style={[ui.link, { marginTop: 8, fontSize: 13 }]}>Use an example</Text></Pressable>
          {error ? <Text style={ui.error} testID="ai-error">{error}</Text> : null}
          <Pressable accessibilityRole="button" style={[ui.primary, (!description.trim() || !haveCustomer || busy) && ui.disabled]} disabled={!description.trim() || !haveCustomer || busy} onPress={() => void draft()} testID="ai-draft-go">
            <Text style={ui.primaryText}>{busy ? "Drafting…" : "Draft estimate"}</Text>
          </Pressable>
        </>
      ) : (
        <>
          <View style={ui.card}>
            <Text style={ui.cardTitle}>{mode === "existing" && picked ? customerName(picked) : `${form.firstName} ${form.lastName}`.trim()}</Text>
            <Text style={ui.meta}>"{proposal.description}"</Text>
            <Text style={ui.meta}>{proposal.size.note}</Text>
          </View>

          {proposal.flags.length ? (
            <View style={[ui.card, { borderColor: colors.attention }]} testID="ai-flags">
              <Text style={[ui.cardTitle, { color: colors.attention }]}>Check before saving</Text>
              {proposal.flags.map((flag, index) => <Text key={index} style={[ui.body, { marginTop: 6 }]}>• {flag}</Text>)}
            </View>
          ) : null}

          {view.length > 1 ? (
            <View style={[ui.row, { marginTop: 12 }]}>
              {view.map((option, index) => (
                <Pressable key={index} accessibilityRole="button" accessibilityState={{ selected: active === index }} onPress={() => setActive(index)} style={[ui.secondary, active === index && { borderColor: "#ff7a1a" }]} testID={`ai-option-${index}`}>
                  <Text style={ui.secondaryText}>{option.name}</Text>
                  <Text style={ui.hint}>{money(option.total)}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {current?.lines.map((line, index) => (
            <View key={`${line.itemId}-${index}`} style={[ui.card, line.confidence === "low" && { borderColor: colors.attention }]} testID="ai-line">
              <View style={ui.between}>
                <Text style={[ui.cardTitle, { flex: 1 }]}>{line.name}</Text>
                <Text style={ui.money}>{money(line.total)}</Text>
              </View>
              <View style={[ui.row, { marginTop: 8 }]}>
                <Text style={ui.meta}>{money(line.unitPrice)} per {line.unit} ×</Text>
                <TextInput style={[ui.input, { marginTop: 0, width: 96, paddingVertical: 6 }]} value={String(line.qty)} onChangeText={(text) => setQty(index, text)} keyboardType="decimal-pad" testID={`ai-qty-${index}`} accessibilityLabel={`Quantity for ${line.name}`} />
              </View>
              <View style={[ui.pill, line.confidence === "low" && { backgroundColor: "#fde8e8" }]}>
                <Text style={[ui.pillText, line.confidence === "low" && { color: colors.attention }]}>{CONFIDENCE_LABEL[line.confidence]}</Text>
              </View>
              <Text style={[ui.body, { marginTop: 6, fontSize: 13 }]}>{line.why}</Text>
              {line.flag ? <Text style={[ui.hint, { color: colors.attention }]}>{line.flag}</Text> : null}
              <Pressable onPress={() => removeLine(index)} accessibilityRole="button"><Text style={[ui.link, { marginTop: 8, fontSize: 13 }]}>Remove line</Text></Pressable>
            </View>
          ))}
          {current && current.lines.length === 0 ? <Text style={ui.error}>This option has no lines. Go back and describe the job again.</Text> : null}

          {proposal.discount ? (
            <Pressable style={[ui.card, ui.between]} accessibilityRole="switch" accessibilityState={{ checked: applyDiscount }} onPress={() => setApplyDiscount((on) => !on)} testID="ai-discount">
              <View style={{ flex: 1 }}>
                <Text style={ui.cardTitle}>{proposal.discount.label}: {proposal.discount.percent}%</Text>
                <Text style={ui.meta}>Capped at {money(proposal.discount.cap)}</Text>
              </View>
              <Text style={[ui.link]}>{applyDiscount ? "On" : "Off"}</Text>
            </Pressable>
          ) : null}

          {current ? (
            <View style={ui.card} testID="ai-totals">
              <View style={ui.between}><Text style={ui.meta}>Subtotal</Text><Text style={ui.body}>{money(current.subtotal)}</Text></View>
              {current.discountAmount > 0 ? <View style={ui.between}><Text style={ui.meta}>{proposal.discount?.label}</Text><Text style={ui.body}>-{money(current.discountAmount)}</Text></View> : null}
              <View style={[ui.between, { marginTop: 4 }]}><Text style={[ui.cardTitle]}>Total</Text><Text style={ui.money}>{money(current.total)}</Text></View>
              <View style={[ui.between, { marginTop: 4 }]}><Text style={ui.meta}>{proposal.depositPercent}% deposit</Text><Text style={[ui.body, { fontFamily: fonts.semibold }]}>{money(current.depositAmount)}</Text></View>
            </View>
          ) : null}
          <Text style={ui.hint}>Prices come from your price book and are checked again when you save. You can change quantities here and edit anything else on the estimate afterward.</Text>

          {error ? <Text style={ui.error} testID="ai-error">{error}</Text> : null}
          <Pressable accessibilityRole="button" style={[ui.primary, (!ready || busy) && ui.disabled]} disabled={!ready || busy} onPress={() => void save()} testID="ai-save">
            <Text style={ui.primaryText}>{busy ? "Saving…" : "Save as draft estimate"}</Text>
          </Pressable>
          <Text style={[ui.hint, { textAlign: "center" }]}>Saving doesn't send anything to the customer.</Text>
        </>
      )}
    </ScrollView>
  );
}
