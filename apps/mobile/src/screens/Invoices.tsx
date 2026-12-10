import { dateKeyInZone, formatMoney, displayPhone, formatDayKey, invoiceIsPastDue } from "@serviceprolink/shared";
import { LateFeeActions } from "../office/Round2Cards";
import { PayQrButton } from "../office/ShowCustomer";
import { useEffect, useState } from "react";
import { Linking, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError, companyTimeZone } from "../api";
import { SendReceiptCard, loadReceipt, type ReceiptPreview } from "../office/SendReceipt";
import { CheckoutCard, RefundButton } from "../office/Checkout";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors } from "../theme";

/**
 * Invoices and payments on the phone (step 4). Same endpoints as the web:
 * GET /invoices, POST /jobs/:id/invoice, PATCH /invoices/:id (draft lines), GET /invoices/:id/send-preview,
 * POST /invoices/:id/send (edited text/email, confirm first), POST /invoices/:id/payments (cash / check / other).
 * Card and bank (ACH) go through the customer pay page, which shows the company's own fees.
 */

/** "2026-12-19" -> "Sat, Dec 19, 2026"; anything unexpected is shown as-is (never throws). */
function dueLabel(value: string): string {
  const key = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return value;
  try {
    return `${formatDayKey(key)}, ${key.slice(0, 4)}`;
  } catch {
    return value;
  }
}

export type InvoiceLine = { name: string; description?: string | null; qty: number; unit?: string | null; unitPrice: number; total: number };
export type Payment = { id: string; method?: string; methodLabel?: string; amount: number; status?: string; note?: string | null; createdAt?: string; purpose?: string; receiptSentAt?: string | null; tipAmount?: number; refunded?: number; refundOf?: string | null; signed?: boolean };
export type Invoice = {
  id: string;
  number: string;
  title: string | null;
  jobId: string | null;
  jobNumber: string | null;
  customer: { id?: string; firstName: string; lastName: string; phone: string | null; email: string | null } | null;
  lines: InvoiceLine[];
  subtotal: number;
  tax: number;
  total: number;
  paid: number;
  balance: number;
  status: "paid" | "partial" | "unpaid";
  dueDate: string | null;
  paymentTermsDays?: number | null;
  sentAt: string | null;
  payments: Payment[];
  payUrl?: string;
  pdfUrl?: string;
  publicToken?: string;
  fees?: FeeRates | { acceptCash?: boolean; acceptCheck?: boolean; fees?: FeeRates };
};
type FeeRates = { passFees: boolean; card: { percent: number; fixed: number; text: string }; ach: { percent: number; cap: number; text: string } };
function feeRates(invoice: Invoice): FeeRates | undefined {
  const raw = invoice.fees;
  if (!raw) return undefined;
  if ("passFees" in raw) return raw;
  return raw.fees;
}

type Uninvoiced = { id: string; number: string; title: string; amount: number; customerName: string };
type Filter = "all" | "draft" | "unpaid" | "pastDue" | "partial" | "paid";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "draft", label: "Draft" },
  { key: "unpaid", label: "Unpaid" },
  { key: "pastDue", label: "Past due" },
  { key: "partial", label: "Partial" },
  { key: "paid", label: "Paid" },
];

export function invoiceLabel(invoice: Pick<Invoice, "status" | "sentAt" | "total" | "balance">): string {
  if (invoice.total <= 0) return "Nothing due";
  if (invoice.status === "paid") return "Paid";
  if (invoice.status === "partial") return "Partly paid";
  return invoice.sentAt ? "Sent · unpaid" : "Draft";
}
const isDraft = (invoice: Invoice) => !invoice.sentAt && invoice.paid <= 0;
const who = (invoice: Invoice) => (invoice.customer ? `${invoice.customer.firstName} ${invoice.customer.lastName}`.trim() : "No customer");

export function InvoicesScreen({ onOpen, onOpenJobInvoice, onBack }: { onOpen: (id: string) => void; onOpenJobInvoice: (jobId: string) => void; onBack: () => void }) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [ready, setReady] = useState<Uninvoiced[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [zone, setZone] = useState("America/Chicago");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    try {
      const data = await api<{ invoices: Invoice[]; uninvoicedJobs: Uninvoiced[] }>("/invoices");
      setInvoices(data.invoices ?? []);
      setReady(data.uninvoicedJobs ?? []);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Invoices need a connection." : err instanceof Error ? err.message : "Invoices didn't load.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    void companyTimeZone().then(setZone);
  }, []);

  const shown = invoices.filter((invoice) => (filter === "all" ? true : filter === "draft" ? isDraft(invoice) : filter === "unpaid" ? invoice.status === "unpaid" && !isDraft(invoice) : filter === "pastDue" ? !isDraft(invoice) && invoiceIsPastDue(invoice, dateKeyInZone(new Date(), zone)) : invoice.status === filter));
  const due = invoices.reduce((sum, invoice) => sum + (invoice.balance || 0), 0);

  return (
    <ScrollView contentContainerStyle={ui.pad} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <Text style={ui.title}>Invoices</Text>
      <Text style={ui.meta}>{invoices.length} invoice{invoices.length === 1 ? "" : "s"} · {formatMoney(due)} due</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 10 }}>
        {FILTERS.map((item) => (
          <Pressable key={item.key} testID={`inv-filter-${item.key}`} onPress={() => setFilter(item.key)} style={{ borderWidth: 1, borderColor: filter === item.key ? colors.accent : colors.line, backgroundColor: filter === item.key ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 }}>
            <Text style={filter === item.key ? ui.chipOnText : ui.secondaryText}>{item.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {!loading && !error && shown.length === 0 ? <Text style={ui.empty}>No {filter === "all" ? "" : `${FILTERS.find((f) => f.key === filter)?.label.toLowerCase()} `}invoices.</Text> : null}
      {shown.map((invoice) => (
        <Pressable key={invoice.id} style={ui.card} onPress={() => onOpen(invoice.id)} testID={`invoice-${invoice.id}`}>
          <View style={ui.between}>
            <Text style={[ui.cardTitle, { flex: 1 }]} numberOfLines={1}>{who(invoice)}</Text>
            <Text style={ui.money}>{formatMoney(invoice.total)}</Text>
          </View>
          <Text style={ui.meta} numberOfLines={1}>{[invoice.number, invoice.jobNumber, invoice.title].filter(Boolean).join(" · ")}</Text>
          <View style={[ui.between, { marginTop: 4 }]}>
            <View style={[ui.pill, { marginTop: 0 }]}><Text style={ui.pillText}>{invoiceLabel(invoice)}</Text></View>
            {invoice.balance > 0 ? <Text style={ui.hint}>Balance {formatMoney(invoice.balance)}</Text> : null}
          </View>
        </Pressable>
      ))}
      {ready.length ? (
        <>
          <Text style={ui.section}>Finished jobs to invoice · {ready.length}</Text>
          {ready.slice(0, 30).map((job) => (
            <Pressable key={job.id} style={ui.card} onPress={() => onOpenJobInvoice(job.id)} testID={`ready-${job.id}`}>
              <View style={ui.between}>
                <Text style={[ui.cardTitle, { flex: 1 }]} numberOfLines={1}>{job.customerName}</Text>
                <Text style={ui.money}>{formatMoney(job.amount)}</Text>
              </View>
              <Text style={ui.meta} numberOfLines={1}>{job.number} · {job.title}</Text>
              <Text style={ui.link}>Create invoice ›</Text>
            </Pressable>
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}

type SendPreview = {
  payUrl: string;
  email: { to: string | null; subject: string; body: string; blocked: string | null; maxLength: number };
  text: { to: string | null; body: string; footer: string; blocked: string | null; maxLength: number };
  outbound: string;
};
/** HCP-style payment terms. The due date is the invoice date (or the day it was sent) plus these days. */
const TERMS: { days: number; label: string }[] = [
  { days: 0, label: "Due on receipt" },
  { days: 7, label: "Net 7" },
  { days: 15, label: "Net 15" },
  { days: 30, label: "Net 30" },
];
const METHODS: { key: "cash" | "check" | "other"; label: string }[] = [
  { key: "cash", label: "Cash" },
  { key: "check", label: "Check" },
  { key: "other", label: "Other" },
];

/**
 * One invoice, opened by id (office list) or by job (job screen: field techs on their own jobs, or office).
 * With a job and no invoice yet, offers "Create invoice" (line items carry over from the job / won estimate).
 */
export function InvoiceScreen({ invoiceId, jobId, onBack, backLabel, canManage }: { invoiceId?: string; jobId?: string; onBack: () => void; backLabel: string; canManage: boolean }) {
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<"cash" | "check" | "other">("cash");
  const [amount, setAmount] = useState("");
  const [checkNumber, setCheckNumber] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<InvoiceLine[] | null>(null);
  const [preview, setPreview] = useState<SendPreview | null>(null);
  const [textBody, setTextBody] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [sendText, setSendText] = useState(true);
  const [sendEmail, setSendEmail] = useState(true);
  const [receipt, setReceipt] = useState<ReceiptPreview | null>(null);

  function adopt(next: Invoice | null) {
    // Keep the pay link if a response didn't carry it.
    setInvoice((prev) => (next && !next.payUrl && prev?.payUrl && prev.id === next.id ? { ...next, payUrl: prev.payUrl } : next));
    setMissing(!next);
    setLines(null);
    if (next) setAmount(next.balance > 0 ? String(next.balance) : "");
  }

  async function load() {
    try {
      if (invoiceId) adopt((await api<{ invoice: Invoice }>(`/invoices/${invoiceId}`)).invoice);
      else if (jobId) adopt((await api<{ invoice: Invoice | null }>(`/jobs/${jobId}/invoice`)).invoice);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Invoices need a connection." : err instanceof Error ? err.message : "The invoice didn't load.");
    }
  }
  useEffect(() => {
    void load();
  }, [invoiceId, jobId]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} didn't work.`);
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    if (!jobId) return;
    await run("Create invoice", async () => {
      adopt((await api<{ invoice: Invoice }>(`/jobs/${jobId}/invoice`, { method: "POST" })).invoice);
      setNotice("Invoice created from the job's line items.");
    });
  }

  async function setTerms(days: number) {
    if (!invoice) return;
    await run("Payment terms", async () => {
      adopt((await api<{ invoice: Invoice }>(`/invoices/${invoice.id}`, { method: "PATCH", body: JSON.stringify({ termsDays: days }) })).invoice);
      setNotice(days === 0 ? "Due on receipt." : `Net ${days}. Due date updated.`);
    });
  }

  async function recordPayment() {
    if (!invoice) return;
    const value = Math.round(Number(amount.replace(/[^0-9.]/g, "")) * 100) / 100;
    if (!Number.isFinite(value) || value <= 0) return setError("Enter an amount above $0.");
    if (value > invoice.balance + 0.004) return setError(`That's more than the ${formatMoney(invoice.balance)} balance.`);
    const label = METHODS.find((item) => item.key === method)?.label ?? method;
    if (!(await confirmAction("Record payment?", `${label} ${formatMoney(value)} on ${invoice.number}${method === "check" && checkNumber.trim() ? ` (check #${checkNumber.trim()})` : ""}. Balance after: ${formatMoney(Math.max(0, invoice.balance - value))}.`, "Record"))) return;
    await run("Record payment", async () => {
      const data = await api<{ invoice: Invoice; receipt?: ReceiptPreview }>(`/invoices/${invoice.id}/payments`, { method: "POST", body: JSON.stringify({ method, amount: value, checkNumber: method === "check" ? checkNumber : undefined, note: note.trim() || undefined }) });
      adopt(data.invoice);
      setCheckNumber("");
      setNote("");
      setNotice(`${label} ${formatMoney(value)} recorded.`);
      if (data.receipt) setReceipt(data.receipt);
    });
  }

  async function saveLines() {
    if (!invoice || !lines) return;
    await run("Save", async () => {
      adopt((await api<{ invoice: Invoice }>(`/invoices/${invoice.id}`, { method: "PATCH", body: JSON.stringify({ lines: lines.map((line) => ({ name: line.name, description: line.description ?? null, qty: Number(line.qty) || 0, unit: line.unit ?? null, unitPrice: Number(line.unitPrice) || 0 })) }) })).invoice);
      setNotice("Line items saved.");
    });
  }

  async function openSend() {
    if (!invoice) return;
    await run("Preview", async () => {
      const data = await api<SendPreview>(`/invoices/${invoice.id}/send-preview`);
      setPreview(data);
      setTextBody(data.text.body);
      setEmailBody(data.email.body);
      setSendText(!data.text.blocked);
      setSendEmail(!data.email.blocked);
    });
  }

  async function send() {
    if (!invoice || !preview) return;
    const t = textBody.trim();
    const e = emailBody.trim();
    if (!sendText && !sendEmail) return setError("Pick text, email, or both.");
    if ((sendText && !t) || (sendEmail && !e)) return setError("Write the message before sending.");
    const withLink = (body: string) => (body.includes(preview.payUrl) ? body : `${body}\nPay now: ${preview.payUrl}`);
    const parts = [
      sendText ? `TEXT to ${preview.text.to ?? "the customer"}:\n${withLink(t)}\n\n${preview.text.footer}` : "",
      sendEmail ? `EMAIL to ${preview.email.to ?? "the customer"} — ${preview.email.subject}:\n${withLink(e)}` : "",
    ].filter(Boolean);
    if (!(await confirmAction("Send invoice?", parts.join("\n\n———\n\n"), "Send"))) return;
    await run("Send", async () => {
      const data = await api<{ invoice: Invoice; messages: { status: string; channel?: string; reason?: string | null }[]; outbound?: string }>(`/invoices/${invoice.id}/send`, {
        method: "POST",
        body: JSON.stringify({ text: sendText, email: sendEmail, textBody: sendText ? t : undefined, emailBody: sendEmail ? e : undefined }),
      });
      adopt(data.invoice);
      setPreview(null);
      const statuses = (data.messages ?? []).map((m) => m.status).join(", ");
      setNotice(data.outbound === "blocked" ? `Saved as sent. Outbound messages are off on this server, so nothing reached the customer (${statuses}).` : `Sent (${statuses}).`);
    });
  }

  if (!invoice) {
    return (
      <KeyboardScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
        <Text style={ui.title}>Invoice</Text>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        {missing && jobId ? (
          <>
            <Text style={ui.meta}>No invoice for this job yet. Creating one copies the job's line items (from the won estimate, with its discount and deposit).</Text>
            <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void create()} testID="create-invoice">
              <Text style={ui.primaryText}>{busy ? "Creating…" : "Create invoice"}</Text>
            </Pressable>
          </>
        ) : !error ? <Text style={ui.meta}>Loading…</Text> : null}
      </KeyboardScrollView>
    );
  }

  const draft = isDraft(invoice) && canManage;
  const shownLines = lines ?? invoice.lines;
  const dirtyTotal = lines ? lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitPrice) || 0), 0) : null;

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.meta}>{[invoice.number, invoice.jobNumber].filter(Boolean).join(" · ")}</Text>
      <Text style={ui.title}>{who(invoice)}</Text>
      <View style={ui.pill}><Text style={ui.pillText}>{invoiceLabel(invoice)}</Text></View>
      {invoice.customer?.phone || invoice.customer?.email ? <Text style={ui.meta}>{[displayPhone(invoice.customer.phone), invoice.customer.email].filter(Boolean).join(" · ")}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}

      <Text style={ui.section}>Line items</Text>
      {shownLines.length === 0 ? <Text style={ui.meta}>No line items.</Text> : null}
      {shownLines.map((line, index) => (
        <View key={`${line.name}-${index}`} style={ui.card}>
          {draft && lines ? (
            <>
              <TextInput style={ui.input} value={line.name} onChangeText={(text) => setLines(lines.map((l, i) => (i === index ? { ...l, name: text } : l)))} />
              <View style={[ui.row, { alignItems: "flex-end" }]}>
                <View style={{ flex: 1, minWidth: 0 }}><Text style={ui.hint}>Qty</Text><TextInput style={ui.input} keyboardType="decimal-pad" value={String(line.qty)} onChangeText={(text) => setLines(lines.map((l, i) => (i === index ? { ...l, qty: Number(text.replace(/[^0-9.]/g, "")) || 0 } : l)))} /></View>
                <View style={{ flex: 1, minWidth: 0 }}><Text style={ui.hint}>Price each</Text><TextInput style={ui.input} keyboardType="numbers-and-punctuation" value={String(line.unitPrice)} onChangeText={(text) => setLines(lines.map((l, i) => (i === index ? { ...l, unitPrice: Number(text.replace(/[^0-9.-]/g, "")) || 0 } : l)))} /></View>
              </View>
              <Pressable onPress={() => setLines(lines.filter((_, i) => i !== index))}><Text style={[ui.link, { marginTop: 6 }]}>Remove line</Text></Pressable>
            </>
          ) : (
            <View style={ui.between}>
              <View style={{ flex: 1 }}>
                <Text style={ui.cardTitle}>{line.name}</Text>
                <Text style={ui.hint}>{line.qty}{line.unit ? ` ${line.unit}` : ""} × {formatMoney(line.unitPrice)}</Text>
              </View>
              <Text style={ui.money}>{formatMoney(line.total)}</Text>
            </View>
          )}
        </View>
      ))}
      {draft ? (
        lines ? (
          <View style={ui.row}>
            <Pressable style={ui.secondary} onPress={() => setLines([...lines, { name: "New item", qty: 1, unitPrice: 0, total: 0 }])}><Text style={ui.secondaryText}>+ Line</Text></Pressable>
            <Pressable style={[ui.secondary, busy && ui.disabled]} disabled={busy || lines.length === 0} onPress={() => void saveLines()} testID="invoice-save-lines"><Text style={ui.secondaryText}>Save</Text></Pressable>
            <Pressable style={ui.secondary} onPress={() => setLines(null)}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </View>
        ) : (
          <Pressable onPress={() => setLines(invoice.lines.map((line) => ({ ...line })))} testID="invoice-edit-lines"><Text style={[ui.link, { marginTop: 8 }]}>Edit line items (draft)</Text></Pressable>
        )
      ) : null}

      <View style={ui.card}>
        <View style={ui.between}><Text style={ui.body}>Subtotal</Text><Text style={ui.body}>{formatMoney(invoice.subtotal)}</Text></View>
        {invoice.tax ? <View style={ui.between}><Text style={ui.body}>Tax</Text><Text style={ui.body}>{formatMoney(invoice.tax)}</Text></View> : null}
        <View style={ui.between}><Text style={ui.cardTitle}>Total</Text><Text style={ui.money}>{dirtyTotal !== null ? "Save to update" : formatMoney(invoice.total)}</Text></View>
        <View style={ui.between}><Text style={ui.body}>Paid</Text><Text style={ui.body}>{formatMoney(invoice.paid)}</Text></View>
        <View style={ui.between}><Text style={ui.cardTitle}>Balance due</Text><Text style={[ui.money, { color: invoice.balance > 0 ? colors.attention : colors.complete }]}>{formatMoney(invoice.balance)}</Text></View>
        {invoice.dueDate ? <Text style={ui.hint}>Due {dueLabel(invoice.dueDate)}</Text> : null}
        {canManage ? <LateFeeActions invoiceId={invoice.id} balance={invoice.balance} hasLateFee={invoice.lines.some((line) => line.name === "Late fee")} onChanged={() => void load()} /> : null}
        {canManage && invoice.balance > 0 ? (
          <View style={{ marginTop: 10 }} testID="invoice-terms">
            <Text style={ui.label}>Payment terms</Text>
            <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 6 }]}>
              {TERMS.map((item) => {
                const on = (invoice.paymentTermsDays ?? null) === item.days;
                return (
                  <Pressable key={item.days} disabled={busy} onPress={() => void setTerms(item.days)} style={on ? ui.chipOn : ui.chip} testID={`invoice-terms-${item.days}`}>
                    <Text style={on ? ui.chipOnText : ui.chipText}>{item.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
      </View>
      {invoice.pdfUrl ? (
        <Pressable style={ui.secondary} onPress={() => void Linking.openURL(invoice.pdfUrl!)} testID="invoice-view-pdf">
          <Text style={ui.secondaryText}>View or print PDF</Text>
        </Pressable>
      ) : null}

      {invoice.balance > 0 ? (
        <>
          <Text style={ui.section}>Take a payment</Text>
          <View style={[ui.row, { marginTop: 6 }]}>
            {METHODS.map((item) => (
              <Pressable key={item.key} testID={`pay-method-${item.key}`} onPress={() => setMethod(item.key)} style={{ borderWidth: 1, borderColor: method === item.key ? colors.accent : colors.line, backgroundColor: method === item.key ? colors.accent : colors.panel, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 }}>
                <Text style={method === item.key ? ui.chipOnText : ui.secondaryText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={ui.label}>Amount (partial is fine)</Text>
          <TextInput testID="pay-amount" style={ui.input} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
          {method === "check" ? <TextInput testID="pay-check" style={ui.input} placeholder="Check number" value={checkNumber} onChangeText={setCheckNumber} /> : null}
          <TextInput style={ui.input} placeholder={method === "other" ? "What was it? (e.g. card on our terminal)" : "Note (optional)"} value={note} onChangeText={setNote} />
          <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void recordPayment()} testID="pay-record">
            <Text style={ui.primaryText}>Record payment</Text>
          </Pressable>
          <CheckoutCard invoiceId={invoice.id} customerId={invoice.customer?.id ?? null} balance={invoice.balance} onPaid={(message) => { setError(""); setNotice(message); void load(); }} onError={(message) => { setNotice(""); setError(message); }} />
          {invoice.payUrl ? (
            <Pressable style={ui.secondary} onPress={() => void Linking.openURL(invoice.payUrl!)} testID="pay-online">
              <Text style={ui.secondaryText}>Card or bank (ACH): open the pay page</Text>
            </Pressable>
          ) : null}
          {invoice.payUrl ? <PayQrButton payUrl={invoice.payUrl} /> : null}
          <Text style={ui.hint}>
            {feeRates(invoice)?.passFees
              ? `Card fee ${feeRates(invoice)!.card.text}. ACH ${feeRates(invoice)!.ach.text}. Cash and check have no fee. Card and bank payments go through the customer pay page, which adds the fee and records itself when paid.`
              : "Card and bank payments go through the customer pay page and record themselves when paid. Cash and check have no fee."}
          </Text>
        </>
      ) : null}

      {receipt ? (
        <SendReceiptCard preview={receipt} onClose={() => setReceipt(null)} onSent={(message) => { setNotice(message); void load(); }} onError={setError} />
      ) : null}

      <Text style={ui.section}>Payment history</Text>
      {invoice.payments.length === 0 ? <Text style={ui.meta}>No payments yet.</Text> : null}
      {invoice.payments.map((payment) => (
        <View key={payment.id} style={[ui.between, { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line }]}>
          <View style={{ flex: 1 }}>
            <Text style={ui.body}>{payment.methodLabel ?? payment.method ?? "Payment"}{payment.purpose === "deposit" ? " · deposit" : payment.purpose === "refund" ? " · refund" : ""}{payment.tipAmount ? ` · ${formatMoney(payment.tipAmount)} tip` : ""}{payment.signed ? " · signed" : ""}</Text>
            <Text style={ui.hint}>{[payment.createdAt ? payment.createdAt.slice(0, 10) : null, payment.status && payment.status !== "succeeded" ? payment.status : null, payment.note].filter(Boolean).join(" · ")}</Text>
          </View>
          <Text style={ui.money}>{formatMoney(payment.amount)}</Text>
          {canManage && payment.status === "succeeded" && payment.purpose !== "refund" && !payment.refundOf ? (
            <RefundButton paymentId={payment.id} amount={Math.round((payment.amount - (payment.refunded ?? 0)) * 100) / 100} onDone={(message) => { setNotice(message); void load(); }} onError={setError} />
          ) : null}
          {payment.status !== "failed" && payment.purpose !== "refund" ? (
            <Pressable testID={`receipt-resend-${payment.id}`} onPress={() => void loadReceipt(payment.id).then(setReceipt).catch((err) => setError(err instanceof Error ? err.message : "The receipt didn't load."))} style={{ marginLeft: 8 }}>
              <Text style={ui.link}>{payment.receiptSentAt ? "Resend receipt" : "Send receipt"}</Text>
            </Pressable>
          ) : null}
        </View>
      ))}

      {canManage ? (
        preview ? (
          <View style={ui.card} testID="invoice-send-preview">
            <Text style={ui.cardTitle}>Send to customer</Text>
            <Pressable onPress={() => !preview.text.blocked && setSendText(!sendText)} style={[ui.row, { marginTop: 8 }]} testID="send-toggle-text">
              <Text style={ui.body}>{sendText ? "☑" : "☐"} Text {preview.text.to ? `to ${preview.text.to}` : ""}</Text>
            </Pressable>
            {preview.text.blocked ? <Text style={ui.error}>{preview.text.blocked}</Text> : null}
            {sendText ? (
              <>
                <TextInput testID="send-text-body" style={[ui.input, { minHeight: 100, textAlignVertical: "top" }]} multiline value={textBody} maxLength={preview.text.maxLength} onChangeText={setTextBody} />
                <Text style={ui.hint}>"{preview.text.footer}" is added at the end. The pay link is kept even if you delete it.</Text>
              </>
            ) : null}
            <Pressable onPress={() => !preview.email.blocked && setSendEmail(!sendEmail)} style={[ui.row, { marginTop: 10 }]} testID="send-toggle-email">
              <Text style={ui.body}>{sendEmail ? "☑" : "☐"} Email {preview.email.to ? `to ${preview.email.to}` : ""}</Text>
            </Pressable>
            {preview.email.blocked ? <Text style={ui.error}>{preview.email.blocked}</Text> : null}
            {sendEmail ? (
              <>
                <Text style={ui.hint}>Subject: {preview.email.subject}</Text>
                <TextInput testID="send-email-body" style={[ui.input, { minHeight: 120, textAlignVertical: "top" }]} multiline value={emailBody} maxLength={preview.email.maxLength} onChangeText={setEmailBody} />
              </>
            ) : null}
            <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void send()} testID="invoice-send">
              <Text style={ui.primaryText}>Send</Text>
            </Pressable>
            <Pressable style={ui.secondary} onPress={() => setPreview(null)}><Text style={ui.secondaryText}>Cancel</Text></Pressable>
          </View>
        ) : (
          <Pressable style={[ui.primary, (busy || invoice.total <= 0) && ui.disabled]} disabled={busy || invoice.total <= 0} onPress={() => void openSend()} testID="invoice-open-send">
            <Text style={ui.primaryText}>{invoice.sentAt ? "Send again" : "Send invoice"}</Text>
          </Pressable>
        )
      ) : null}
    </KeyboardScrollView>
  );
}
