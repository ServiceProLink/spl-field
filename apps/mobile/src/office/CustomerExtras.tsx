import { formatMoney } from "@serviceprolink/shared";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { Pressable, Share, View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { useFeatures } from "../features";
import { colors } from "../theme";
import { confirmAction, ui } from "./ui";

/**
 * Customer page extras (HCP parity, Dec 9 2026): customer portal link, saved cards and service plans.
 * Each part shows only when the owner turned its feature on. Nothing here messages the customer by itself;
 * the portal link is shared by the office person using the phone's share sheet.
 */
type Card = { id: string; label: string };
type Template = { id: string; name: string; price: number; billingLabel: string; visitsPerYear: number };
type Plan = { id: string; name: string; status: string; price: number; billingLabel: string; nextBillDate: string | null };

export function CustomerExtrasCard({ customerId, firstName }: { customerId: string; firstName: string }) {
  const features = useFeatures();
  const [cards, setCards] = useState<Card[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selling, setSelling] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [cardPick, setCardPick] = useState<string | null>(null);
  const [autoBill, setAutoBill] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    if (features.card_on_file) api<{ cards: Card[] }>(`/customers/${customerId}/cards`).then((d) => setCards(d.cards)).catch(() => undefined);
    if (features.service_plans) api<{ plans: Plan[] }>(`/service-plans?customerId=${customerId}`).then((d) => setPlans(d.plans)).catch(() => undefined);
  }
  useEffect(() => {
    void load();
  }, [customerId, features.card_on_file, features.service_plans]);
  useEffect(() => {
    if (selling) api<{ templates: Template[] }>("/service-plan-templates").then((d) => setTemplates(d.templates)).catch(() => undefined);
  }, [selling]);

  if (!features.customer_portal && !features.card_on_file && !features.service_plans) return null;

  async function portal(reset = false) {
    setError("");
    try {
      if (reset && !(await confirmAction("Make a new link?", "The old portal link stops working.", "New link"))) return;
      const data = await api<{ url: string }>(`/customers/${customerId}/portal-link`, { method: "POST", body: JSON.stringify({ reset }) });
      await Clipboard.setStringAsync(data.url);
      setMessage("Portal link copied.");
      await Share.share({ message: `Hi ${firstName}, here's your private page to see your estimates and invoices, pay, and request service: ${data.url}` });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The link didn't load.");
    }
  }

  async function removeCard(card: Card) {
    if (!(await confirmAction("Remove saved card?", card.label, "Remove"))) return;
    await api(`/cards/${card.id}`, { method: "DELETE" }).catch((err) => setError(err instanceof Error ? err.message : "That didn't save."));
    await load();
  }

  async function sell() {
    if (!pick) return setError("Pick a plan.");
    const template = templates.find((t) => t.id === pick);
    if (!(await confirmAction("Sell this plan?", `${template?.name} · ${formatMoney(template?.price ?? 0)} ${template?.billingLabel}.${cardPick && autoBill ? " The saved card is billed automatically (demo: no real money)." : " Billing shows as due for the office."}`, "Sell plan"))) return;
    setBusy(true);
    try {
      await api(`/customers/${customerId}/plans`, { method: "POST", body: JSON.stringify({ templateId: pick, cardId: cardPick ?? undefined, autoBill: Boolean(cardPick && autoBill) }) });
      setSelling(false);
      setMessage("Plan sold. Visit reminders were added to Tasks.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The plan didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={ui.card} testID="customer-extras">
      {features.customer_portal ? (
        <View style={ui.between}>
          <View style={{ flex: 1 }}>
            <Text style={ui.cardTitle}>Customer portal</Text>
            <Text style={ui.hint}>A private link for {firstName} to see estimates and invoices, pay, and ask for service.</Text>
          </View>
          <View>
            <Pressable onPress={() => void portal(false)} testID="portal-share"><Text style={ui.link}>Share link</Text></Pressable>
            <Pressable onPress={() => void portal(true)}><Text style={[ui.hint, { textAlign: "right" }]}>New link</Text></Pressable>
          </View>
        </View>
      ) : null}
      {features.card_on_file ? (
        <View style={{ marginTop: features.customer_portal ? 12 : 0 }}>
          <Text style={ui.cardTitle}>Saved cards</Text>
          {cards.length === 0 ? <Text style={ui.hint}>None. Save one when you take a card payment on an invoice.</Text> : null}
          {cards.map((card) => (
            <View key={card.id} style={[ui.between, { paddingVertical: 4 }]}>
              <Text style={ui.body}>{card.label}</Text>
              <Pressable onPress={() => void removeCard(card)}><Text style={[ui.hint, { color: colors.attention }]}>Remove</Text></Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {features.service_plans ? (
        <View style={{ marginTop: 12 }}>
          <View style={ui.between}>
            <Text style={ui.cardTitle}>Service plans</Text>
            <Pressable onPress={() => setSelling(!selling)} testID="plan-sell-open"><Text style={ui.link}>{selling ? "Cancel" : "Sell a plan"}</Text></Pressable>
          </View>
          {plans.filter((p) => p.status === "active").map((p) => <Text key={p.id} style={ui.hint}>{p.name} · {formatMoney(p.price)} {p.billingLabel}{p.nextBillDate ? ` · next bill ${p.nextBillDate}` : ""}</Text>)}
          {selling ? (
            <View style={{ marginTop: 8 }}>
              {templates.length === 0 ? <Text style={ui.hint}>No plans yet. Add one in More › Service plans.</Text> : null}
              {templates.map((t) => (
                <Pressable key={t.id} onPress={() => setPick(t.id)} style={{ paddingVertical: 6 }}>
                  <Text style={ui.body}>{pick === t.id ? "◉" : "○"} {t.name} · {formatMoney(t.price)} {t.billingLabel} · {t.visitsPerYear} visit{t.visitsPerYear === 1 ? "" : "s"}/yr</Text>
                </Pressable>
              ))}
              {cards.length ? (
                <>
                  <Text style={ui.label}>Bill to</Text>
                  <Pressable onPress={() => setCardPick(null)} style={{ paddingVertical: 4 }}><Text style={ui.body}>{cardPick === null ? "◉" : "○"} Office collects (pay link, cash or check)</Text></Pressable>
                  {cards.map((c) => <Pressable key={c.id} onPress={() => setCardPick(c.id)} style={{ paddingVertical: 4 }}><Text style={ui.body}>{cardPick === c.id ? "◉" : "○"} {c.label}</Text></Pressable>)}
                  {cardPick ? <Pressable onPress={() => setAutoBill(!autoBill)} style={{ paddingVertical: 4 }}><Text style={ui.body}>{autoBill ? "☑" : "☐"} Charge automatically each period</Text></Pressable> : null}
                </>
              ) : null}
              <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void sell()} testID="plan-sell"><Text style={ui.primaryText}>Sell plan</Text></Pressable>
            </View>
          ) : null}
        </View>
      ) : null}
      {message ? <Text style={ui.notice}>{message}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
