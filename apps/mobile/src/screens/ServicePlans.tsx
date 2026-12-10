import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors } from "../theme";

/**
 * HCP-style service plans (Dec 9 2026). Office only, behind Settings > Features > Service plans.
 * Plans: maintenance agreements with included visits (each becomes a "schedule this" task) and recurring billing.
 * Billing: in demo, a saved card is auto-billed with no real money; with real Stripe, charges show "due" here.
 */
type Template = { id: string; name: string; description: string; visitsPerYear: number; billingFrequency: string; billingLabel: string; price: number; durationMonths: number | null };
type Plan = { id: string; name: string; status: string; customerId: string; customerName: string; price: number; billingLabel: string; startDate: string; endDate: string | null; nextBillDate: string | null; autoBill: boolean; card: string | null; visits: { id: string; dueMonth: string; status: string }[]; charges: { id: string; amount: number; status: string; note: string | null; createdAt: string }[]; dueForBilling: boolean };

export function ServicePlansScreen({ onBack, onOpenCustomer }: { onBack: () => void; onOpenCustomer: (customerId: string) => void }) {
  const [tab, setTab] = useState<"plans" | "templates">("plans");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState<{ name: string; price: string; visits: string; billing: string; months: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  async function load() {
    try {
      const [p, t] = await Promise.all([api<{ plans: Plan[] }>("/service-plans"), api<{ templates: Template[] }>("/service-plan-templates")]);
      setPlans(p.plans);
      setTemplates(t.templates);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Plans need a connection." : err instanceof Error ? err.message : "Plans didn't load.");
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function saveTemplate() {
    if (!form) return;
    try {
      await api("/service-plan-templates", { method: "POST", body: JSON.stringify({ name: form.name, price: Number(form.price), visitsPerYear: Number(form.visits), billingFrequency: form.billing, durationMonths: form.months ? Number(form.months) : null }) });
      setForm(null);
      setNotice("Plan saved. Sell it from a customer's page.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The plan didn't save.");
    }
  }

  async function archive(t: Template) {
    if (!(await confirmAction("Stop selling this plan?", `${t.name}. Customers already on it keep it.`, "Archive"))) return;
    await api(`/service-plan-templates/${t.id}`, { method: "PUT", body: JSON.stringify({ archived: true }) }).catch((err) => setError(err instanceof Error ? err.message : "That didn't save."));
    await load();
  }

  async function cancel(plan: Plan) {
    if (!(await confirmAction("Cancel this plan?", `${plan.name} for ${plan.customerName}. Future visit tasks and unpaid charges are removed. Nothing is sent to the customer.`, "Cancel plan"))) return;
    await api(`/service-plans/${plan.id}/cancel`, { method: "POST" }).catch((err) => setError(err instanceof Error ? err.message : "That didn't save."));
    await load();
  }

  async function settle(chargeId: string, action: "paid" | "void", method?: string) {
    await api(`/plan-charges/${chargeId}/settle`, { method: "POST", body: JSON.stringify({ action, method }) }).catch((err) => setError(err instanceof Error ? err.message : "That didn't save."));
    await load();
  }

  const due = plans.filter((p) => p.dueForBilling).length;

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Service plans</Text>
      <Text style={ui.meta}>{plans.filter((p) => p.status === "active").length} active{due ? ` · ${due} due for billing` : ""}</Text>
      <View style={[ui.row, { marginTop: 8 }]}>
        {(["plans", "templates"] as const).map((key) => (
          <Pressable key={key} style={[ui.chip, tab === key && ui.chipOn]} onPress={() => setTab(key)}><Text style={tab === key ? ui.chipOnText : ui.chipText}>{key === "plans" ? "Customers on plans" : "Plans you sell"}</Text></Pressable>
        ))}
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}

      {tab === "templates" ? (
        <>
          {templates.map((t) => (
            <View key={t.id} style={ui.card}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{t.name}</Text>
                <Pressable onPress={() => void archive(t)}><Text style={ui.hint}>Archive</Text></Pressable>
              </View>
              <Text style={ui.hint}>{formatMoney(t.price)} {t.billingLabel} · {t.visitsPerYear} visit{t.visitsPerYear === 1 ? "" : "s"} a year{t.durationMonths ? ` · ${t.durationMonths}-month term` : " · ongoing"}</Text>
            </View>
          ))}
          {form ? (
            <View style={ui.card}>
              <Text style={ui.label}>Plan name</Text>
              <TextInput style={ui.input} value={form.name} onChangeText={(name) => setForm({ ...form, name })} placeholder="Annual floor checkup" />
              <Text style={ui.label}>Price per billing period</Text>
              <TextInput style={ui.input} value={form.price} onChangeText={(price) => setForm({ ...form, price })} keyboardType="decimal-pad" />
              <Text style={ui.label}>Billing</Text>
              <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
                {[["month", "Monthly"], ["quarter", "Quarterly"], ["year", "Yearly"], ["once", "One payment"]].map(([key, label]) => (
                  <Pressable key={key} style={[ui.chip, form.billing === key && ui.chipOn]} onPress={() => setForm({ ...form, billing: key! })}><Text style={form.billing === key ? ui.chipOnText : ui.chipText}>{label}</Text></Pressable>
                ))}
              </View>
              <Text style={ui.label}>Visits per year</Text>
              <TextInput style={ui.input} value={form.visits} onChangeText={(visits) => setForm({ ...form, visits })} keyboardType="number-pad" />
              <Text style={ui.label}>Term in months (blank = ongoing)</Text>
              <TextInput style={ui.input} value={form.months} onChangeText={(months) => setForm({ ...form, months })} keyboardType="number-pad" />
              <Pressable style={ui.primary} onPress={() => void saveTemplate()}><Text style={ui.primaryText}>Save plan</Text></Pressable>
              <Pressable onPress={() => setForm(null)} style={{ alignItems: "center", marginTop: 10 }}><Text style={ui.link}>Cancel</Text></Pressable>
            </View>
          ) : (
            <Pressable style={ui.secondaryFit} onPress={() => setForm({ name: "", price: "", visits: "1", billing: "year", months: "12" })}><Text style={ui.secondaryText}>+ New plan</Text></Pressable>
          )}
        </>
      ) : (
        <>
          {plans.length === 0 ? <Text style={ui.empty}>No customers on plans yet. Open a customer and tap "Sell a plan".</Text> : null}
          {plans.map((plan) => (
            <View key={plan.id} style={ui.card}>
              <Pressable onPress={() => setOpenId(openId === plan.id ? null : plan.id)}>
                <View style={ui.between}>
                  <Text style={ui.cardTitle}>{plan.customerName}</Text>
                  <Text style={[ui.hint, plan.dueForBilling && { color: colors.attention }]}>{plan.dueForBilling ? "Due" : plan.status}</Text>
                </View>
                <Text style={ui.hint}>{plan.name} · {formatMoney(plan.price)} {plan.billingLabel}{plan.nextBillDate ? ` · next bill ${plan.nextBillDate}` : ""}{plan.card ? ` · ${plan.card}${plan.autoBill ? " (auto)" : ""}` : ""}</Text>
              </Pressable>
              {openId === plan.id ? (
                <View style={{ marginTop: 8 }}>
                  <Text style={ui.label}>Visits</Text>
                  {plan.visits.map((v) => <Text key={v.id} style={ui.hint}>{v.dueMonth} · {v.status}</Text>)}
                  <Text style={ui.label}>Billing</Text>
                  {plan.charges.length === 0 ? <Text style={ui.hint}>Nothing billed yet.</Text> : null}
                  {plan.charges.map((c) => (
                    <View key={c.id} style={{ paddingVertical: 4 }}>
                      <Text style={ui.hint}>{c.createdAt.slice(0, 10)} · {formatMoney(c.amount)} · {c.status}{c.note ? ` · ${c.note}` : ""}</Text>
                      {c.status === "due" ? (
                        <View style={[ui.row, { flexWrap: "wrap" }]}>
                          <Pressable style={ui.chip} onPress={() => void settle(c.id, "paid", "cash")}><Text style={ui.chipText}>Paid cash</Text></Pressable>
                          <Pressable style={ui.chip} onPress={() => void settle(c.id, "paid", "check")}><Text style={ui.chipText}>Paid check</Text></Pressable>
                          <Pressable style={ui.chip} onPress={() => void settle(c.id, "void")}><Text style={ui.chipText}>Skip</Text></Pressable>
                        </View>
                      ) : null}
                    </View>
                  ))}
                  <View style={ui.row}>
                    <Pressable style={ui.secondary} onPress={() => onOpenCustomer(plan.customerId)}><Text style={ui.secondaryText}>Customer</Text></Pressable>
                    {plan.status === "active" ? <Pressable style={ui.secondary} onPress={() => void cancel(plan)}><Text style={[ui.secondaryText, { color: colors.attention }]}>Cancel plan</Text></Pressable> : null}
                  </View>
                </View>
              ) : null}
            </View>
          ))}
        </>
      )}
    </KeyboardScrollView>
  );
}
