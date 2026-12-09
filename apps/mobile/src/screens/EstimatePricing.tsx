import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import type { Estimate } from "../office/types";
import { confirmAction, ui } from "../office/ui";
import { colors } from "../theme";

/**
 * Step 5 estimate pricing on the phone: discount (company types, e.g. Military / First responder 10% up to $500, or custom),
 * deposit (company default percent, custom percent or dollars, none), profit for people who see costs, and recording a deposit
 * payment (cash / check / other). Same PATCH /estimates/:id fields as the web; the server locks discounts once approved.
 */
type DiscountType = { id: string; name: string; kind: "percent" | "amount"; value: number; cap: number | null; enabled: boolean };

export function EstimatePricing({ estimate, locked, canSeeCosts, onChanged, onError }: { estimate: Estimate; locked: boolean; canSeeCosts: boolean; onChanged: (next: Estimate, notice: string) => void; onError: (message: string) => void }) {
  const [types, setTypes] = useState<DiscountType[]>([]);
  const [defaultDeposit, setDefaultDeposit] = useState<number | null>(null);
  const [panel, setPanel] = useState<"" | "discount" | "deposit" | "pay">("");
  const [customKind, setCustomKind] = useState<"percent" | "amount">("percent");
  const [customValue, setCustomValue] = useState("");
  const [customName, setCustomName] = useState("Discount");
  const [depositMode, setDepositMode] = useState<"percent" | "amount">("percent");
  const [depositValue, setDepositValue] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "check" | "other">("cash");
  const [payAmount, setPayAmount] = useState("");
  const [checkNumber, setCheckNumber] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<{ company: { discountTypes?: DiscountType[]; estimateDepositPercent?: number | null } }>("/settings/company")
      .then((data) => {
        setTypes((data.company.discountTypes ?? []).filter((t) => t.enabled));
        setDefaultDeposit(data.company.estimateDepositPercent ?? null);
      })
      .catch(() => undefined);
  }, []);

  async function patch(body: Record<string, unknown>, notice: string) {
    setBusy(true);
    try {
      const data = await api<{ estimate: Estimate }>(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setPanel("");
      onChanged(data.estimate, notice);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const discountLabel = estimate.discountAmount
    ? `${estimate.discountName || "Discount"}${estimate.discountKind === "percent" && estimate.discountPercent ? ` (${estimate.discountPercent}%${estimate.discountCap ? `, max ${formatMoney(estimate.discountCap)}` : ""})` : ""}: -${formatMoney(estimate.discountAmount)}`
    : "No discount";
  const depositLabel = estimate.depositAmount
    ? `${formatMoney(estimate.depositAmount)}${estimate.depositPercent ? ` (${estimate.depositPercent}%)` : ""} due on approval`
    : "No deposit";
  const deposit = estimate.payments?.deposit;

  async function applyCustomDiscount() {
    const value = Number(customValue.replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(value) || value <= 0) return onError("Enter the discount.");
    if (customKind === "percent" && value > 100) return onError("A percent discount can't be over 100.");
    await patch({ discount: { label: customName.trim() || "Discount", kind: customKind, value } }, "Discount applied.");
  }

  async function applyDeposit() {
    const value = Number(depositValue.replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(value) || value < 0) return onError("Enter the deposit.");
    if (depositMode === "percent" && value > 100) return onError("A deposit can't be over 100%.");
    await patch(depositMode === "percent" ? { depositPercent: value } : { depositAmount: value }, "Deposit updated.");
  }

  async function recordDeposit() {
    const value = Math.round(Number(payAmount.replace(/[^0-9.]/g, "")) * 100) / 100;
    if (!deposit || !Number.isFinite(value) || value <= 0) return onError("Enter an amount above $0.");
    if (value > deposit.balance + 0.004) return onError(`That's more than the ${formatMoney(deposit.balance)} deposit still due.`);
    const label = payMethod === "cash" ? "Cash" : payMethod === "check" ? "Check" : "Other";
    if (!(await confirmAction("Record deposit?", `${label} ${formatMoney(value)} toward the ${estimate.number} deposit.${payMethod === "check" && checkNumber.trim() ? ` Check #${checkNumber.trim()}.` : ""}`, "Record"))) return;
    setBusy(true);
    try {
      const data = await api<{ estimate: Estimate }>(`/estimates/${estimate.id}/payments`, { method: "POST", body: JSON.stringify({ method: payMethod, amount: value, checkNumber: payMethod === "check" ? checkNumber : undefined }) });
      setPanel("");
      setCheckNumber("");
      onChanged(data.estimate, `${label} ${formatMoney(value)} deposit recorded.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Didn't record it.");
    } finally {
      setBusy(false);
    }
  }

  const chip = (on: boolean) => [ui.chip, on && ui.chipOn];
  const chipText = (on: boolean) => (on ? ui.chipOnText : ui.secondaryText);

  return (
    <View testID="estimate-pricing">
      <Text style={ui.section}>Discount</Text>
      <View style={ui.between}>
        <Text style={[ui.body, { flex: 1 }]} testID="discount-label">{discountLabel}</Text>
        {!locked ? <Pressable onPress={() => setPanel(panel === "discount" ? "" : "discount")} testID="discount-edit"><Text style={ui.link}>{panel === "discount" ? "Close" : "Change"}</Text></Pressable> : null}
      </View>
      {panel === "discount" ? (
        <View style={ui.card}>
          {types.map((type) => (
            <Pressable key={type.id} style={[ui.secondary, busy && ui.disabled]} disabled={busy} onPress={() => void patch({ applyDiscountTypeId: type.id }, `${type.name} applied.`)} testID={`discount-type-${type.id}`}>
              <Text style={ui.secondaryText}>{type.name} · {type.kind === "percent" ? `${type.value}%${type.cap ? ` up to ${formatMoney(type.cap)}` : ""}` : formatMoney(type.value)}</Text>
            </Pressable>
          ))}
          <Text style={ui.label}>Custom</Text>
          <TextInput style={ui.input} value={customName} onChangeText={setCustomName} placeholder="Label" />
          <View style={[ui.row, { marginTop: 6 }]}>
            <Pressable style={chip(customKind === "percent")} onPress={() => setCustomKind("percent")}><Text style={chipText(customKind === "percent")}>%</Text></Pressable>
            <Pressable style={chip(customKind === "amount")} onPress={() => setCustomKind("amount")}><Text style={chipText(customKind === "amount")}>$</Text></Pressable>
            <TextInput testID="discount-custom-value" style={[ui.input, { flex: 1, marginTop: 0 }]} keyboardType="decimal-pad" value={customValue} onChangeText={setCustomValue} placeholder={customKind === "percent" ? "Percent off" : "Dollars off"} placeholderTextColor={colors.muted} />
          </View>
          <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void applyCustomDiscount()} testID="discount-custom-apply"><Text style={ui.primaryText}>Apply custom discount</Text></Pressable>
          {estimate.discountAmount ? (
            <Pressable style={ui.secondary} disabled={busy} onPress={() => void patch({ discount: null }, "Discount removed.")} testID="discount-remove"><Text style={ui.secondaryText}>Remove discount</Text></Pressable>
          ) : null}
        </View>
      ) : null}

      <Text style={ui.section}>Deposit</Text>
      <View style={ui.between}>
        <Text style={[ui.body, { flex: 1 }]} testID="deposit-label">{depositLabel}</Text>
        {!locked ? <Pressable onPress={() => { setPanel(panel === "deposit" ? "" : "deposit"); setDepositValue(String(estimate.depositPercent ?? defaultDeposit ?? 50)); setDepositMode("percent"); }} testID="deposit-edit"><Text style={ui.link}>{panel === "deposit" ? "Close" : "Change"}</Text></Pressable> : null}
      </View>
      {deposit && deposit.amount > 0 ? <Text style={ui.hint}>Paid {formatMoney(deposit.paid)} · still due {formatMoney(deposit.balance)}</Text> : null}
      {panel === "deposit" ? (
        <View style={ui.card}>
          {defaultDeposit !== null ? (
            <Pressable style={[ui.secondary, busy && ui.disabled]} disabled={busy} onPress={() => void patch({ depositPercent: defaultDeposit }, `Deposit set to ${defaultDeposit}%.`)} testID="deposit-default"><Text style={ui.secondaryText}>Company default · {defaultDeposit}%</Text></Pressable>
          ) : null}
          <View style={[ui.row, { marginTop: 8 }]}>
            <Pressable style={chip(depositMode === "percent")} onPress={() => setDepositMode("percent")}><Text style={chipText(depositMode === "percent")}>%</Text></Pressable>
            <Pressable style={chip(depositMode === "amount")} onPress={() => setDepositMode("amount")}><Text style={chipText(depositMode === "amount")}>$</Text></Pressable>
            <TextInput testID="deposit-value" style={[ui.input, { flex: 1, marginTop: 0 }]} keyboardType="decimal-pad" value={depositValue} onChangeText={setDepositValue} />
          </View>
          <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void applyDeposit()} testID="deposit-apply"><Text style={ui.primaryText}>Set deposit</Text></Pressable>
          {estimate.depositAmount ? <Pressable style={ui.secondary} disabled={busy} onPress={() => void patch({ depositPercent: null, depositAmount: 0 }, "Deposit removed.")} testID="deposit-none"><Text style={ui.secondaryText}>No deposit</Text></Pressable> : null}
        </View>
      ) : null}
      {deposit && deposit.balance > 0 ? (
        panel === "pay" ? (
          <View style={ui.card}>
            <Text style={ui.cardTitle}>Record deposit payment</Text>
            <View style={[ui.row, { marginTop: 6 }]}>
              {(["cash", "check", "other"] as const).map((m) => (
                <Pressable key={m} style={chip(payMethod === m)} onPress={() => setPayMethod(m)} testID={`deposit-pay-${m}`}><Text style={chipText(payMethod === m)}>{m === "cash" ? "Cash" : m === "check" ? "Check" : "Other"}</Text></Pressable>
              ))}
            </View>
            <TextInput testID="deposit-pay-amount" style={ui.input} keyboardType="decimal-pad" value={payAmount} onChangeText={setPayAmount} />
            {payMethod === "check" ? <TextInput style={ui.input} placeholder="Check number" value={checkNumber} onChangeText={setCheckNumber} /> : null}
            <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void recordDeposit()} testID="deposit-pay-record"><Text style={ui.primaryText}>Record</Text></Pressable>
            <Pressable style={ui.secondary} onPress={() => setPanel("")}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </View>
        ) : (
          <Pressable onPress={() => { setPanel("pay"); setPayAmount(String(deposit.balance)); }} testID="deposit-pay-open"><Text style={[ui.link, { marginTop: 6 }]}>Record deposit payment</Text></Pressable>
        )
      ) : null}

      {canSeeCosts && typeof estimate.cost === "number" ? (
        <View style={ui.card} testID="estimate-profit">
          <Text style={ui.cardTitle}>Profit (only people who see costs)</Text>
          <View style={ui.between}><Text style={ui.body}>Estimated cost</Text><Text style={ui.body}>{formatMoney(estimate.cost)}</Text></View>
          <View style={ui.between}><Text style={ui.body}>Profit</Text><Text style={[ui.money, { color: (estimate.profit ?? 0) >= 0 ? colors.complete : colors.attention }]}>{formatMoney(estimate.profit ?? 0)}</Text></View>
          {estimate.total > 0 ? <Text style={ui.hint}>Margin {Math.round(((estimate.profit ?? 0) / estimate.total) * 1000) / 10}%</Text> : null}
        </View>
      ) : null}
    </View>
  );
}
