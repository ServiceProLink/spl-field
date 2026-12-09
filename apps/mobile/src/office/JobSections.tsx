import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { LineItemFields } from "./LineItemFields";
import { api } from "../api";
import { colors, fonts } from "../theme";
import { useRevealFocusedInput } from "./KeyboardScroll";
import { ui } from "./ui";

/** Job detail sections modeled on HCP's job page: Line items, Payment history, Activity. Prices only for people who may see them. */

type Line = {
  id: string;
  kind: string;
  name: string;
  description: string | null;
  color?: string | null;
  notes?: string | null;
  unit: string | null;
  qty: number;
  unit_price?: number;
  unitPrice?: number;
  itemId?: string | null;
};

const unitPriceOf = (line: Line) => Number(line.unitPrice ?? line.unit_price) || 0;

export type JobEvent = { type: string; fromStatus: string | null; toStatus: string | null; detail: string | null; createdAt: string; actorName: string | null };
export type JobNote = { id: string; body: string; createdAt: string; authorName: string | null };
type Payment = { id: string; purposeLabel: string; methodLabel: string; amount: number; status: string; createdAt: string; payerName: string | null; recordedBy?: string | null };
type InvoiceResponse = {
  invoice: { number: string; total: number; paid?: number; balance?: number; status?: string; payments?: Payment[] } | null;
  invoiceStatus: string | null;
  deposit: { estimateNumber: string; amount: number; paid: number; balance: number; status: string; history?: Payment[] } | null;
};

const when = (iso: string, zone: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(iso));

export function LineItemsCard({ lines, canSeePrices, jobId, canEdit = false, onSaved }: { lines: Line[] | undefined; canSeePrices: boolean; jobId?: string; canEdit?: boolean; onSaved?: () => void }) {
  const reveal = useRevealFocusedInput();
  const [draft, setDraft] = useState<Line[]>(() => (lines ?? []).map((line) => ({ ...line })));
  const [open, setOpen] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirtyRef = useRef(false);
  const version = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef<Line[]>(draft);
  draftRef.current = draft;
  const [status, setStatus] = useState<"" | "saving" | "saved" | "error">("");
  useEffect(() => {
    // Don't overwrite edits that haven't saved yet.
    if (dirtyRef.current) return;
    setDraft((lines ?? []).map((line) => ({ ...line })));
  }, [lines]);
  useEffect(() => () => {
    if (timer.current) {
      clearTimeout(timer.current);
      void saveNow();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!lines || lines.length === 0) return null;
  const shown = dirty ? draft : draft.length ? draft : lines;
  const total = shown.reduce((sum, line) => sum + (Number(line.qty) || 0) * unitPriceOf(line), 0);
  const editable = Boolean(canEdit && jobId);
  function patch(index: number, next: Partial<Line>) {
    setDraft((current) => current.map((line, i) => (i === index ? { ...line, ...next } : line)));
    dirtyRef.current = true;
    version.current += 1;
    setDirty(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void saveNow();
    }, 900);
  }
  async function saveNow() {
    if (!jobId || !dirtyRef.current) return;
    const savedVersion = version.current;
    setSaving(true);
    setStatus("saving");
    setError("");
    try {
      await api(`/jobs/${jobId}/lines`, {
        method: "PUT",
        body: JSON.stringify({
          lines: draftRef.current.map((line) => ({
            id: line.id,
            kind: line.kind,
            name: line.name,
            description: line.description ?? null,
            color: line.color ?? null,
            notes: line.notes ?? null,
            unit: line.unit ?? null,
            qty: Number(line.qty) || 0,
            unitPrice: unitPriceOf(line),
            itemId: line.itemId ?? null,
          })),
        }),
      });
      setStatus("saved");
      // Mark clean only if nothing changed while saving.
      if (savedVersion === version.current) {
        dirtyRef.current = false;
        setDirty(false);
      }
    } catch (err) {
      setStatus("error");
      setError(err instanceof Error ? err.message : "Line items didn't save.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <View style={ui.card} testID="job-line-items">
      <Text style={ui.cardTitle}>Line items</Text>
      {shown.map((line, index) => (
        <View key={line.id || index} style={[{ paddingVertical: 8 }, index > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
          <View style={ui.between}>
            <Text style={[ui.body, { fontFamily: fonts.semibold, flex: 1 }]}>{line.name}</Text>
            {canSeePrices ? <Text style={ui.body}>{formatMoney((Number(line.qty) || 0) * unitPriceOf(line))}</Text> : null}
          </View>
          <Text style={ui.hint}>
            {line.kind === "material" ? "Material" : "Service"} · {Number(line.qty)} {line.unit ?? ""}
            {canSeePrices ? ` × ${formatMoney(unitPriceOf(line))}` : ""}
          </Text>
          {open === index ? (
            <>
              {editable ? (
                <View style={[ui.row, { marginTop: 6 }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={ui.hint}>Qty</Text>
                    <TextInput style={ui.input} keyboardType="decimal-pad" value={String(line.qty)} onChangeText={(text) => patch(index, { qty: Number(text.replace(/[^0-9.]/g, "")) || 0 })} testID={`job-line-${index}-qty`}
        onFocus={() => reveal(160)}
      />
                  </View>
                  {canSeePrices ? (
                    <View style={{ flex: 1 }}>
                      <Text style={ui.hint}>Price each</Text>
                      <TextInput style={ui.input} keyboardType="decimal-pad" value={String(unitPriceOf(line))} onChangeText={(text) => patch(index, { unitPrice: Number(text.replace(/[^0-9.]/g, "")) || 0 })} testID={`job-line-${index}-price`}
        onFocus={() => reveal(160)}
      />
                    </View>
                  ) : null}
                </View>
              ) : null}
              <LineItemFields
                testID={`job-line-${index}`}
                description={line.description ?? ""}
                color={line.color ?? ""}
                notes={line.notes ?? ""}
                editable={editable}
                onChange={(next) => patch(index, next)}
              />
              <Pressable onPress={() => setOpen(null)}><Text style={ui.link}>Hide details</Text></Pressable>
            </>
          ) : (
            <Pressable onPress={() => setOpen(index)} testID={`job-line-${index}-edit`}>
              {line.description ? <Text style={ui.hint}>{line.description}</Text> : null}
              {line.color ? <Text style={ui.hint}>Color: {line.color}</Text> : null}
              {line.notes ? <Text style={ui.hint}>Notes: {line.notes}</Text> : null}
              <Text style={[ui.link, { marginTop: 4 }]}>{editable ? "Edit details (description, color, notes)" : "Show details"}</Text>
            </Pressable>
          )}
        </View>
      ))}
      {canSeePrices ? (
        <View style={[ui.between, { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8 }]}>
          <Text style={ui.cardTitle}>Subtotal</Text>
          <Text style={ui.money}>{formatMoney(total)}</Text>
        </View>
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {editable && (dirty || status) ? (
        <Text style={ui.hint} testID="job-lines-status">{status === "saving" ? "Saving changes…" : status === "error" ? "Changes aren't saved yet." : dirty ? "Changes save automatically." : "All changes saved."}</Text>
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
