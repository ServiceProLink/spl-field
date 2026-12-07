import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { api } from "../api";
import { colors, fonts } from "../theme";
import { ui } from "./ui";

/** Job detail sections modeled on HCP's job page: Line items, Payment history, Activity. Prices only for people who may see them. */

type Line = { id: string; kind: string; name: string; description: string | null; unit: string | null; qty: number; unit_price: number };
export type JobEvent = { type: string; fromStatus: string | null; toStatus: string | null; detail: string | null; createdAt: string; actorName: string | null };
export type JobNote = { id: string; body: string; createdAt: string; authorName: string | null };
type Payment = { id: string; purposeLabel: string; methodLabel: string; amount: number; status: string; createdAt: string; payerName: string | null; recordedBy?: string | null };
type InvoiceResponse = {
  invoice: { number: string; total: number; paid?: number; balance?: number; status?: string; payments?: Payment[] } | null;
  invoiceStatus: string | null;
  deposit: { estimateNumber: string; amount: number; paid: number; balance: number; status: string; history?: Payment[] } | null;
};

const when = (iso: string, zone: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(iso));

export function LineItemsCard({ lines, canSeePrices }: { lines: Line[] | undefined; canSeePrices: boolean }) {
  if (!lines || lines.length === 0) return null;
  const total = lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unit_price) || 0), 0);
  return (
    <View style={ui.card} testID="job-line-items">
      <Text style={ui.cardTitle}>Line items</Text>
      {lines.map((line, index) => (
        <View key={line.id} style={[{ paddingVertical: 8 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
          <View style={ui.between}>
            <Text style={[ui.body, { fontFamily: fonts.semibold, flex: 1 }]}>{line.name}</Text>
            {canSeePrices ? <Text style={ui.body}>{formatMoney((Number(line.qty) || 0) * (Number(line.unit_price) || 0))}</Text> : null}
          </View>
          <Text style={ui.hint}>
            {line.kind === "material" ? "Material" : "Service"} · {Number(line.qty)} {line.unit ?? ""}
            {canSeePrices ? ` × ${formatMoney(Number(line.unit_price) || 0)}` : ""}
          </Text>
          {line.description ? <Text style={ui.hint}>{line.description}</Text> : null}
        </View>
      ))}
      {canSeePrices ? (
        <View style={[ui.between, { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8 }]}>
          <Text style={ui.cardTitle}>Subtotal</Text>
          <Text style={ui.money}>{formatMoney(total)}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Payment history for the job's invoice and the estimate deposit. Only rendered for people who can take payments (prices on). */
export function PaymentHistoryCard({ jobId, zone }: { jobId: string; zone: string }) {
  const [data, setData] = useState<InvoiceResponse | null>(null);
  useEffect(() => {
    api<InvoiceResponse>(`/jobs/${jobId}/invoice`).then(setData).catch(() => setData(null));
  }, [jobId]);
  if (!data) return null;
  const rows = [...(data.deposit?.history ?? []), ...(data.invoice?.payments ?? [])].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return (
    <View style={ui.card} testID="job-payment-history">
      <Text style={ui.cardTitle}>Payment history</Text>
      {data.deposit && data.deposit.amount > 0 ? <Text style={ui.hint}>Deposit on {data.deposit.estimateNumber}: {formatMoney(data.deposit.paid)} of {formatMoney(data.deposit.amount)} paid</Text> : null}
      {data.invoice ? (
        <Text style={ui.hint}>
          Invoice {data.invoice.number}: {formatMoney(data.invoice.total)}
          {typeof data.invoice.balance === "number" ? ` · ${formatMoney(data.invoice.balance)} due` : ""}
        </Text>
      ) : <Text style={ui.hint}>No invoice yet.</Text>}
      {rows.length === 0 ? <Text style={[ui.meta, { marginTop: 8 }]}>No payments yet.</Text> : null}
      {rows.map((row, index) => (
        <View key={row.id} style={[{ paddingVertical: 8 }, index === 0 ? { marginTop: 6 } : { borderTopWidth: 1, borderTopColor: colors.line }]}>
          <View style={ui.between}>
            <Text style={[ui.body, { fontFamily: fonts.semibold }]}>{row.purposeLabel} · {row.methodLabel}</Text>
            <Text style={[ui.body, row.status !== "succeeded" && row.status !== "paid" && { color: colors.muted }]}>{formatMoney(row.amount)}</Text>
          </View>
          <Text style={ui.hint}>{[when(row.createdAt, zone), row.status, row.recordedBy ? `by ${row.recordedBy}` : row.payerName].filter(Boolean).join(" · ")}</Text>
        </View>
      ))}
    </View>
  );
}

const EVENT_LABEL: Record<string, string> = { created: "Job created", signature: "Customer signed", estimate_approved: "Booked from an approved estimate", completed: "Job finished", complete: "Job finished", started: "Job started", en_route: "On my way", scheduled: "Scheduled" };

export function ActivityCard({ events, notes, zone }: { events: JobEvent[] | undefined; notes: JobNote[] | undefined; zone: string }) {
  const items = [
    ...(events ?? []).map((event) => ({ key: `e-${event.createdAt}-${event.type}`, at: event.createdAt, title: EVENT_LABEL[event.type] ?? event.type.replaceAll("_", " "), who: event.actorName, body: null as string | null })),
    ...(notes ?? []).map((note) => ({ key: `n-${note.id}`, at: note.createdAt, title: "Note", who: note.authorName, body: note.body })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1));
  if (!items.length) return null;
  return (
    <View style={ui.card} testID="job-activity">
      <Text style={ui.cardTitle}>Activity</Text>
      {items.slice(0, 30).map((item, index) => (
        <View key={item.key} style={[{ paddingVertical: 8 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
          <Text style={[ui.body, { fontFamily: fonts.semibold }]}>{item.title.charAt(0).toUpperCase() + item.title.slice(1)}</Text>
          {item.body ? <Text style={ui.body}>{item.body}</Text> : null}
          <Text style={ui.hint}>{[item.who, when(item.at, zone)].filter(Boolean).join(" · ")}</Text>
        </View>
      ))}
    </View>
  );
}
