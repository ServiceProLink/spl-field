import { formatMoney, type SignatureStroke } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { SignaturePad } from "../components/SignaturePad";
import { useFeatures } from "../features";
import { colors } from "../theme";
import { confirmAction, ui } from "./ui";
import { OptionPicker } from "./OptionPicker";

/**
 * HCP-style card checkout on the phone (Dec 9 2026). Each piece is a company feature the owner switches on:
 * saved card, typed card, Tap to Pay / reader, tips, and the customer's signature.
 *
 * Safety: this build talks to the demo payment provider only. In demo mode no money moves and only the Stripe test
 * cards work. With real Stripe, typed card numbers are never sent to SPL (the server refuses them) — the customer
 * uses the secure pay page, and Tap to Pay needs Stripe Terminal set up first.
 */
type Card = { id: string; brand: string; last4: string; expMonth: number | null; expYear: number | null; isDefault: boolean };
type Method = "card_on_file" | "card" | "tap";

export function CheckoutCard({ invoiceId, customerId, balance, onPaid: onPaidOuter, onError: onErrorOuter }: { invoiceId: string; customerId: string | null; balance: number; onPaid: (message: string) => void; onError: (message: string) => void }) {
  const features = useFeatures();
  // QA R20: the invoice screen shows messages near the top, far above this card, so a declined card or a
  // "sign first" message looked like nothing happened. Show the latest result under the Charge button too.
  const [result, setResult] = useState<{ error: boolean; text: string } | null>(null);
  const onPaid = (message: string) => { setResult({ error: false, text: message }); onPaidOuter(message); };
  const onError = (message: string) => { setResult({ error: true, text: message }); onErrorOuter(message); };
  const methods: { key: Method; label: string }[] = [
    ...(features.card_on_file ? [{ key: "card_on_file" as const, label: "Saved card" }] : []),
    ...(features.in_app_card ? [{ key: "card" as const, label: "Type card" }] : []),
    ...(features.tap_to_pay ? [{ key: "tap" as const, label: "Tap to Pay" }] : []),
  ];
  const [method, setMethod] = useState<Method | null>(methods[0]?.key ?? null);
  const [cards, setCards] = useState<Card[]>([]);
  const [mode, setMode] = useState<string>("demo");
  const [cardId, setCardId] = useState<string | null>(null);
  const [amount, setAmount] = useState(String(balance));
  const [tipPct, setTipPct] = useState<number | "custom" | null>(null);
  const [customTip, setCustomTip] = useState("");
  const [number, setNumber] = useState("");
  const [exp, setExp] = useState("");
  const [saveCard, setSaveCard] = useState(false);
  const [consent, setConsent] = useState(false);
  const [strokes, setStrokes] = useState<SignatureStroke[]>([]);
  const [padKey, setPadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [tapping, setTapping] = useState(false);

  useEffect(() => setAmount(String(balance)), [balance]);
  useEffect(() => {
    if (!features.card_on_file || !customerId) return;
    api<{ cards: Card[]; mode: string }>(`/customers/${customerId}/cards`)
      .then((data) => {
        setCards(data.cards);
        setMode(data.mode);
        setCardId((current) => current ?? data.cards.find((c) => c.isDefault)?.id ?? data.cards[0]?.id ?? null);
      })
      .catch(() => undefined);
  }, [customerId, features.card_on_file]);
  useEffect(() => {
    if (method && !methods.some((m) => m.key === method)) setMethod(methods[0]?.key ?? null);
  }, [features.card_on_file, features.in_app_card, features.tap_to_pay]);

  // QA R20: the card fee (when the company passes it on) is added on top, so show the real card total before Charge.
  const [quote, setQuote] = useState<{ key: string; fee: number; total: number } | null>(null);
  const quoteKey = `${amount}|${tipPct}|${customTip}`;
  useEffect(() => {
    const a = Math.round(Number(amount.replace(/[^0-9.]/g, "")) * 100) / 100;
    if (!Number.isFinite(a) || a <= 0) { setQuote(null); return; }
    const t = !features.tips || tipPct === null ? 0 : tipPct === "custom" ? Math.round(Number(customTip.replace(/[^0-9.]/g, "")) * 100) / 100 || 0 : Math.round(a * tipPct) / 100;
    const timer = setTimeout(() => {
      api<{ fee: number; total: number }>(`/invoices/${invoiceId}/field-charge/quote?amount=${a}&tip=${t}`).then((q) => setQuote({ key: quoteKey, fee: q.fee, total: q.total })).catch(() => setQuote(null));
    }, 350);
    return () => clearTimeout(timer);
  }, [quoteKey, invoiceId, features.tips]);
  if (!methods.length || !method) return null;
  const base = Math.round(Number(amount.replace(/[^0-9.]/g, "")) * 100) / 100;
  const tip = !features.tips || tipPct === null ? 0 : tipPct === "custom" ? Math.round(Number(customTip.replace(/[^0-9.]/g, "")) * 100) / 100 || 0 : Math.round(base * tipPct) / 100;
  const needsSignature = features.payment_signature;
  async function quoteFor(amountValue: number, tipValue: number) {
    return api<{ amount: number; tip: number; fee: number; total: number }>(`/invoices/${invoiceId}/field-charge/quote?amount=${amountValue}&tip=${tipValue}`);
  }

  async function charge() {
    setResult(null);
    if (!Number.isFinite(base) || base <= 0) return onError("Enter an amount above $0.");
    if (base > balance + 0.004) return onError(`That's more than the ${formatMoney(balance)} balance.`);
    if (method === "card_on_file" && !cardId) return onError("Pick a saved card, or add one first.");
    if (needsSignature && !strokes.length) return onError("Ask the customer to sign in the box first.");
    const [mm, yy] = exp.split("/").map((part) => Number(part.trim()));
    if (method === "card" && number.replace(/\D/g, "").length < 13) return onError("Enter the card number.");
    if (method === "card" && saveCard && !consent) return onError("Tick that the customer agrees to save the card.");
    const label = method === "card_on_file" ? `the saved ${cards.find((c) => c.id === cardId)?.brand ?? "card"} ending ${cards.find((c) => c.id === cardId)?.last4 ?? ""}` : method === "card" ? "this card" : "Tap to Pay";
    let q: { fee: number; total: number } | null = null;
    try { q = await quoteFor(base, tip); } catch { q = null; }
    const parts = q && q.fee > 0 ? ` (${formatMoney(base)}${tip ? ` + ${formatMoney(tip)} tip` : ""} + ${formatMoney(q.fee)} card fee)` : tip ? ` (includes ${formatMoney(tip)} tip)` : "";
    if (!(await confirmAction("Charge the card?", `Charge ${formatMoney(q ? q.total : base + tip)}${parts} with ${label}.${mode === "demo" ? "\n\nDEMO: no real money moves." : ""}`, "Charge"))) return;
    setBusy(true);
    if (method === "tap") setTapping(true);
    try {
      if (method === "tap") {
        const token = await api<{ mode: string }>("/payments/terminal/connection-token", { method: "POST" });
        if (token.mode !== "demo") throw new Error("Tap to Pay needs Stripe Terminal set up for this company. Use the pay page for now.");
        // Demo: pretend the customer tapped their card.
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      const data = await api<{ ok: boolean; message: string }>(`/invoices/${invoiceId}/field-charge`, {
        method: "POST",
        body: JSON.stringify({
          method,
          amount: base,
          tip: tip || undefined,
          signature: needsSignature ? strokes : undefined,
          cardId: method === "card_on_file" ? cardId : undefined,
          cardNumber: method === "card" ? number.replace(/\D/g, "") : undefined,
          expMonth: method === "card" ? mm : undefined,
          expYear: method === "card" ? (yy && yy < 100 ? 2000 + yy : yy) : undefined,
          saveCard: method === "card" && saveCard ? true : undefined,
          consent: method === "card" && saveCard ? consent : undefined,
        }),
      });
      if (!data.ok) onError(data.message);
      else {
        setNumber("");
        setExp("");
        setStrokes([]);
        setPadKey((k) => k + 1);
        setTipPct(null);
        onPaid(data.message);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "The charge didn't go through.");
    } finally {
      setBusy(false);
      setTapping(false);
    }
  }

  async function addCard() {
    if (!customerId) return;
    const [mm, yy] = exp.split("/").map((part) => Number(part.trim()));
    if (!consent) return onError("Tick that the customer agrees to save the card.");
    setBusy(true);
    try {
      const data = await api<{ card: Card; cards: Card[] }>(`/customers/${customerId}/cards`, { method: "POST", body: JSON.stringify({ cardNumber: number.replace(/\D/g, ""), expMonth: mm, expYear: yy && yy < 100 ? 2000 + yy : yy, consent: true }) });
      setCards(data.cards);
      setCardId(data.card.id);
      setNumber("");
      setExp("");
      setConsent(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "The card wasn't saved.");
    } finally {
      setBusy(false);
    }
  }

  const cardFields = (
    <>
      <TextInput testID="checkout-card-number" style={ui.input} placeholder="Card number" keyboardType="number-pad" value={number} onChangeText={setNumber} maxLength={23} autoComplete="off" />
      <TextInput testID="checkout-card-exp" style={ui.input} placeholder="MM/YY" keyboardType="numbers-and-punctuation" value={exp} onChangeText={setExp} maxLength={5} autoComplete="off" />
      {mode === "demo" ? <Text style={ui.hint}>Demo: use 4242 4242 4242 4242 (approves) or 4000 0000 0000 0002 (declines). No real money moves.</Text> : null}
    </>
  );

  return (
    <View style={ui.card} testID="checkout-card">
      <Text style={ui.cardTitle}>Charge a card</Text>
      <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]}>
        {methods.map((item) => (
          <Pressable key={item.key} testID={`checkout-method-${item.key}`} onPress={() => setMethod(item.key)} style={[ui.chip, method === item.key && ui.chipOn]}>
            <Text style={method === item.key ? ui.chipOnText : ui.chipText}>{item.label}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={ui.label}>Amount</Text>
      <TextInput testID="checkout-amount" style={ui.input} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />

      {method === "card_on_file" ? (
        <>
          {cards.length === 0 ? <Text style={ui.hint}>No saved cards for this customer yet. Add one below (with their OK).</Text> : null}
          {cards.map((card) => (
            <Pressable key={card.id} onPress={() => setCardId(card.id)} style={[ui.row, { paddingVertical: 8 }]} testID={`checkout-saved-${card.last4}`}>
              <Text style={ui.body}>{cardId === card.id ? "◉" : "○"} {card.brand} ending {card.last4}{card.expMonth ? ` · exp ${String(card.expMonth).padStart(2, "0")}/${String(card.expYear ?? "").slice(-2)}` : ""}</Text>
            </Pressable>
          ))}
          {mode === "demo" ? (
            <>
              <Text style={ui.label}>Add a card</Text>
              {cardFields}
              <Pressable onPress={() => setConsent(!consent)} style={[ui.row, { marginTop: 8 }]}>
                <Text style={ui.body}>{consent ? "☑" : "☐"} Customer agrees to save this card for future payments</Text>
              </Pressable>
              <Pressable style={[ui.secondaryFit, busy && ui.disabled]} disabled={busy} onPress={() => void addCard()} testID="checkout-add-card">
                <Text style={ui.secondaryText}>Save card</Text>
              </Pressable>
            </>
          ) : (
            <Text style={ui.hint}>New cards are saved through Stripe's secure form when the customer pays online.</Text>
          )}
        </>
      ) : null}

      {method === "card" ? (
        <>
          {cardFields}
          {features.card_on_file ? (
            <>
              <Pressable onPress={() => setSaveCard(!saveCard)} style={[ui.row, { marginTop: 8 }]}>
                <Text style={ui.body}>{saveCard ? "☑" : "☐"} Save this card for next time</Text>
              </Pressable>
              {saveCard ? (
                <Pressable onPress={() => setConsent(!consent)} style={[ui.row, { marginTop: 6 }]}>
                  <Text style={ui.body}>{consent ? "☑" : "☐"} Customer agrees to save it</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      {method === "tap" ? <Text style={ui.hint}>When you tap Charge, hand the phone to the customer to hold their card or phone near the back.{mode === "demo" ? " Demo: it approves by itself after a moment." : ""}</Text> : null}

      {features.tips ? (
        <>
          <OptionPicker
            label="Tip"
            options={[{ id: "none", label: "No tip" }, { id: "10", label: "10%" }, { id: "15", label: "15%" }, { id: "20", label: "20%" }, { id: "custom", label: "Custom" }]}
            value={tipPct === null ? "none" : String(tipPct)}
            onChange={(id) => { if (!id) return; setTipPct(id === "none" ? null : id === "custom" ? "custom" : Number(id) as 10 | 15 | 20); }}
            allowEmpty={false}
            emptyLabel="No tip"
            searchable={false}
            testID="checkout-tip"
          />
          {tipPct === "custom" ? <TextInput style={ui.input} keyboardType="decimal-pad" placeholder="Tip amount" value={customTip} onChangeText={setCustomTip} /> : null}
        </>
      ) : null}

      {needsSignature ? (
        <>
          <Text style={ui.label}>Customer signature</Text>
          <SignaturePad key={padKey} onChange={setStrokes} />
        </>
      ) : null}

      {quote && quote.key === quoteKey && quote.fee > 0 ? <Text style={ui.hint} testID="checkout-fee">Card total {formatMoney(quote.total)}, includes a {formatMoney(quote.fee)} card fee.</Text> : null}
      <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void charge()} testID="checkout-charge">
        {tapping ? (
          <View style={ui.row}><ActivityIndicator color={colors.onAccent} /><Text style={ui.primaryText}>Hold card near the phone…</Text></View>
        ) : (
          <Text style={ui.primaryText}>{busy ? "Charging…" : `Charge ${Number.isFinite(base) && base > 0 ? formatMoney(base + tip) : ""}`}</Text>
        )}
      </Pressable>
      {result ? <Text style={result.error ? ui.error : ui.notice} testID="checkout-result">{result.text}</Text> : null}
    </View>
  );
}

/** Refund button on a payment row (office, when Refunds is on). */
export function RefundButton({ paymentId, amount, onDone, onError }: { paymentId: string; amount: number; onDone: (message: string) => void; onError: (message: string) => void }) {
  const features = useFeatures();
  const [busy, setBusy] = useState(false);
  if (!features.refunds || amount <= 0) return null;
  async function refund() {
    if (!(await confirmAction("Refund this payment?", `Refund ${formatMoney(amount)}. For cash or check, give the money back yourself; SPL records it.`, "Refund"))) return;
    setBusy(true);
    try {
      await api(`/payments/${paymentId}/refund`, { method: "POST", body: JSON.stringify({}) });
      onDone(`Refunded ${formatMoney(amount)}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "The refund didn't go through.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Pressable onPress={() => void refund()} disabled={busy} style={{ marginLeft: 8 }} testID={`refund-${paymentId}`}>
      <Text style={[ui.link, { color: colors.attention }]}>{busy ? "…" : "Refund"}</Text>
    </Pressable>
  );
}
