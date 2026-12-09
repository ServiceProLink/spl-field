import { ESTIMATE_STATUS_LABEL, formatMoney, JOB_STATUS_LABEL, type JobStatus, displayPhone } from "@serviceprolink/shared";
import { CustomerRound2Card } from "../office/Round2Cards";
import { useEffect, useState } from "react";
import { FlatList, Linking, Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { api, ApiError } from "../api";
import { HousePhoto } from "../office/HousePhoto";
import { AddressesCard } from "../office/P2Cards";
import { CustomerExtrasCard } from "../office/CustomerExtras";
import { AttachmentsCard } from "../office/Attachments";
import { addressLine, customerName, type Customer } from "../office/types";
import { ui } from "../office/ui";
import { colors, fonts, listLayout } from "../theme";
import { AuthImage } from "../office/Photos";
import type { CustomerProfile } from "./CustomerForm";
import { useAskStatus } from "../office/aiStatus";

/** Office only. GET /customers is scoped by the API (crew would only get customers on their own jobs). */
export function CustomersScreen({ onOpen, onNew }: { onOpen: (customerId: string) => void; onNew?: () => void }) {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load(query = q) {
    setLoading(true);
    try {
      const data = await api<{ customers: Customer[] }>(`/customers${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""}`);
      setCustomers(data.customers);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Customers need a connection." : err instanceof Error ? err.message : "Customers didn't load.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => void load(q), q ? 300 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const { width } = useWindowDimensions();
  const { maxWidth } = listLayout(width);

  return (
    <View style={{ flex: 1 }}>
      <View style={ui.hero}>
        <View style={{ width: "100%", maxWidth, alignSelf: "center" }}>
          <View style={ui.between}>
            <View>
              <Text style={ui.brand}>SPL Field · Office</Text>
              <Text style={ui.heroTitle}>Customers</Text>
            </View>
            {onNew ? (
              <Pressable accessibilityRole="button" onPress={onNew} style={[ui.primary, { marginTop: 0, paddingVertical: 10, paddingHorizontal: 16 }]} testID="new-customer">
                <Text style={ui.primaryText}>+ New</Text>
              </Pressable>
            ) : null}
          </View>
          <TextInput style={ui.search} placeholder="Search name, address, phone or email" value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" />
        </View>
      </View>
      <View style={{ flex: 1, width: "100%", maxWidth, alignSelf: "center", paddingHorizontal: 16 }}>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        <FlatList
          data={customers.slice(0, 300)}
          keyExtractor={(item) => item.id}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
          ListEmptyComponent={loading ? undefined : <Text style={ui.empty}>{q ? "No customers match that search." : "No customers yet."}</Text>}
          contentContainerStyle={{ paddingBottom: 32 }}
          renderItem={({ item }) => (
            <Pressable accessibilityRole="button" onPress={() => onOpen(item.id)} style={ui.card} testID="customer-card">
              <Text style={ui.cardTitle}>{customerName(item)}{item.companyName ? ` · ${item.companyName}` : ""}</Text>
              {addressLine(item) ? <Text style={ui.meta}>{addressLine(item)}</Text> : null}
              {item.phone ? <Text style={ui.meta}>{displayPhone(item.phone)}</Text> : null}
            </Pressable>
          )}
        />
      </View>
    </View>
  );
}

type CustomerJob = { id: string; number: string; title: string; status: JobStatus; scheduledStart: string | null };
type CustomerEstimate = { id: string; number: string; status: string; jobId: string | null; total: number; summary: string | null };
type CustomerInvoice = { id: string; number: string; jobId: string | null; total: number; paid: number; balance: number; status: string; dueDate: string | null; createdAt: string };
type JobNote = { id: string; body: string; createdAt: string; jobId: string; jobNumber: string; authorName: string | null };
type Attachment = { id: string; kind: "job" | "estimate"; targetId: string; number: string; category: string; caption: string | null; createdAt: string; path: string };
type Summary = { lifetimeValue: number; outstanding: number; invoiceCount: number; averageInvoice: number };
type Detail = { customer: CustomerProfile; jobs: CustomerJob[]; estimates: CustomerEstimate[]; invoices: CustomerInvoice[]; jobNotes: JobNote[]; attachments: Attachment[]; summary: Summary | null };
type DetailTab = "profile" | "estimates" | "jobs" | "invoices" | "notes" | "attachments";

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Customer detail, tabs in HCP's order: Profile, Estimates, Jobs, Invoices, Notes, Attachments. Invoices and money only with prices. */
export function CustomerDetailScreen({ customerId, onBack, onOpenEstimate, onOpenJob, onOpenInvoice, onNewEstimate, onAiDraft, onEdit, onMessage, canEdit = false }: {
  /** Opens this customer's text thread in the Inbox (message center). */
  onMessage?: () => void;
  customerId: string;
  onBack: () => void;
  onOpenEstimate: (estimateId: string) => void;
  onOpenJob: (jobId: string) => void;
  onOpenInvoice?: (invoiceId: string) => void;
  onNewEstimate: (customerId: string) => void;
  onAiDraft?: (customerId: string) => void;
  onEdit?: (customer: CustomerProfile) => void;
  canEdit?: boolean;
}) {
  const ask = useAskStatus();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<DetailTab>("profile");
  const [note, setNote] = useState("");
  const [noteState, setNoteState] = useState("");

  async function load() {
    try {
      const next = await api<Detail>(`/customers/${customerId}`);
      setData({ ...next, invoices: next.invoices ?? [], jobNotes: next.jobNotes ?? [], attachments: next.attachments ?? [], summary: next.summary ?? null });
      setNote(next.customer.notes ?? "");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The customer didn't load.");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  async function saveNote() {
    setNoteState("Saving…");
    try {
      await api(`/customers/${customerId}`, { method: "PATCH", body: JSON.stringify({ notes: note }) });
      setNoteState("Saved.");
    } catch (err) {
      setNoteState(err instanceof Error ? err.message : "That didn't save.");
    }
  }

  if (!data) {
    return (
      <KeyboardScrollView contentContainerStyle={ui.pad}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ Customers</Text></Pressable>
        <Text style={error ? ui.error : ui.meta}>{error || "Loading…"}</Text>
      </KeyboardScrollView>
    );
  }

  const { customer, jobs, estimates, invoices, jobNotes, attachments, summary } = data;
  const tabs: [DetailTab, string][] = [
    ["profile", "Profile"],
    ["estimates", `Estimates (${estimates.length})`],
    ["jobs", `Jobs (${jobs.length})`],
    ...(summary ? ([["invoices", `Invoices (${invoices.length})`]] as [DetailTab, string][]) : []),
    ["notes", `Notes (${jobNotes.length + (customer.notes ? 1 : 0)})`],
    ["attachments", `Attachments (${attachments.length})`],
  ];
  const detailLine = (label: string, value: string | null | undefined) =>
    value ? (
      <View style={[ui.between, { marginTop: 8 }]} key={label}>
        <Text style={ui.meta}>{label}</Text>
        <Text style={[ui.body, { flexShrink: 1, textAlign: "right" }]}>{value}</Text>
      </View>
    ) : null;

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ Customers</Text></Pressable>
      <View style={ui.between}>
        <View style={{ flex: 1 }}>
          <Text style={ui.title}>{customerName(customer)}</Text>
          {customer.companyName ? <Text style={ui.meta}>{customer.companyName}</Text> : null}
        </View>
        {canEdit && onEdit ? (
          <Pressable accessibilityRole="button" onPress={() => onEdit(customer)} testID="customer-edit" style={[ui.secondaryFit, { marginTop: 0 }]}>
            <Text style={ui.secondaryText}>Edit</Text>
          </Pressable>
        ) : null}
      </View>
      {customer.doNotService ? (
        <View style={[ui.card, { borderColor: colors.attention, backgroundColor: "#fde8e8" }]} testID="customer-do-not-service">
          <Text style={{ color: colors.attention, fontFamily: fonts.bold }}>Do not service</Text>
        </View>
      ) : null}
      {summary ? (
        <View style={[ui.row, { marginTop: 10 }]} testID="customer-summary">
          {([["Lifetime value", summary.lifetimeValue], ["Outstanding", summary.outstanding], ["Avg invoice", summary.averageInvoice]] as const).map(([label, value]) => (
            <View key={label} style={{ flex: 1, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 10 }}>
              <Text style={[ui.hint, { marginTop: 0 }]}>{label}</Text>
              <Text style={ui.money}>{formatMoney(value)}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[ui.row, { marginTop: 12 }]} testID="customer-tabs">
        {tabs.map(([key, label]) => (
          <Pressable key={key} testID={`customer-tab-${key}`} accessibilityRole="button" accessibilityState={{ selected: tab === key }} onPress={() => setTab(key)} style={{ borderWidth: 1.5, borderColor: tab === key ? colors.accent : colors.line, backgroundColor: tab === key ? colors.tint : colors.panel, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 }}>
            <Text style={ui.secondaryText}>{label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {tab === "profile" ? (
        <>
          <View style={ui.card}>
            {addressLine(customer) ? (
              <Pressable onPress={() => void Linking.openURL(`https://maps.apple.com/?q=${encodeURIComponent(addressLine(customer))}`)}>
                <Text style={ui.body}>{addressLine(customer)}</Text>
              </Pressable>
            ) : <Text style={ui.meta}>No address on file.</Text>}
            {addressLine(customer) ? <HousePhoto address={addressLine(customer)} /> : null}
            {canEdit ? <AddressesCard customerId={customer.id} /> : null}
            {customer.phone ? <Text style={[ui.body, { marginTop: 6 }]}>{displayPhone(customer.phone)}{customer.smsOptedOut ? " · texts off (opted out)" : ""}</Text> : null}
            {customer.altPhone ? <Text style={[ui.body, { marginTop: 2 }]}>{displayPhone(customer.altPhone)} (other)</Text> : null}
            {customer.email ? <Text style={[ui.body, { marginTop: 2 }]}>{customer.email}</Text> : null}
            <View style={[ui.row, { marginTop: 8 }]}>
              {customer.phone ? <Pressable onPress={() => void Linking.openURL(`tel:${customer.phone}`)}><Text style={ui.link}>Call</Text></Pressable> : null}
              {customer.phone && onMessage ? <Pressable onPress={onMessage} testID="customer-message"><Text style={ui.link}>  Message</Text></Pressable> : customer.phone && !customer.smsOptedOut ? <Pressable onPress={() => void Linking.openURL(`sms:${customer.phone}`)}><Text style={ui.link}>  Text</Text></Pressable> : null}
              {customer.email ? <Pressable onPress={() => void Linking.openURL(`mailto:${customer.email}`)}><Text style={ui.link}>  Email</Text></Pressable> : null}
            </View>
          </View>
          <View style={ui.card} testID="customer-details">
            {detailLine("Type", customer.customerType === "business" ? "Business" : "Homeowner")}
            {detailLine("Lead source", customer.leadSource)}
            {detailLine("Referred by", customer.referredBy)}
            {detailLine("Tags", customer.tags && customer.tags.length ? customer.tags.join(", ") : null)}
            {detailLine("Email notifications", customer.emailOptedOut ? "Off" : "On")}
          </View>
          {canEdit ? <CustomerExtrasCard customerId={customer.id} firstName={customer.firstName} /> : null}
          {canEdit ? <CustomerRound2Card customerId={customer.id} customerName={`${customer.firstName} ${customer.lastName ?? ""}`.trim()} canMerge={canEdit} onMerged={() => void load()} onOpenInvoice={onOpenInvoice} /> : null}
          <AttachmentsCard kind="customer" ownerId={customer.id} />
          <Pressable style={ui.primary} onPress={() => onNewEstimate(customer.id)} testID="customer-new-estimate">
            <Text style={ui.primaryText}>+ New estimate for {customer.firstName}</Text>
          </Pressable>
          {onAiDraft && ask.status?.ai.canDraft ? (
            <Pressable style={[ui.secondaryFit, { alignSelf: "stretch" }]} onPress={() => onAiDraft(customer.id)} testID="customer-ai-draft" accessibilityRole="button">
              <Text style={ui.secondaryText}>Draft with AI</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
      {tab === "estimates" ? (
        <>
          {estimates.length === 0 ? <Text style={[ui.meta, { marginTop: 10 }]}>None yet.</Text> : null}
          {estimates.map((estimate) => (
            <Pressable key={estimate.id} style={ui.card} onPress={() => onOpenEstimate(estimate.id)}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{estimate.number}</Text>
                {typeof estimate.total === "number" ? <Text style={ui.money}>{formatMoney(estimate.total)}</Text> : null}
              </View>
              <Text style={ui.meta}>{estimate.jobId ? "Won · job created" : ESTIMATE_STATUS_LABEL[estimate.status] ?? estimate.status}{estimate.summary ? ` · ${estimate.summary}` : ""}</Text>
            </Pressable>
          ))}
        </>
      ) : null}
      {tab === "jobs" ? (
        <>
          {jobs.length === 0 ? <Text style={[ui.meta, { marginTop: 10 }]}>None yet.</Text> : null}
          {jobs.map((job) => (
            <Pressable key={job.id} style={ui.card} onPress={() => onOpenJob(job.id)}>
              <Text style={ui.cardTitle}>{job.number} · {job.title}</Text>
              <Text style={ui.meta}>{JOB_STATUS_LABEL[job.status] ?? job.status}{job.scheduledStart ? ` · ${new Date(job.scheduledStart).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}</Text>
            </Pressable>
          ))}
        </>
      ) : null}
      {tab === "invoices" ? (
        <>
          {invoices.length === 0 ? <Text style={[ui.meta, { marginTop: 10 }]}>No invoices yet.</Text> : null}
          {invoices.map((invoice) => (
            <Pressable key={invoice.id} style={ui.card} disabled={!onOpenInvoice} onPress={() => onOpenInvoice?.(invoice.id)} testID="customer-invoice">
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{invoice.number}</Text>
                <Text style={ui.money}>{formatMoney(invoice.total)}</Text>
              </View>
              <Text style={ui.meta}>{invoice.status}{invoice.balance > 0 ? ` · ${formatMoney(invoice.balance)} due` : ""}{invoice.dueDate ? ` · due ${shortDate(invoice.dueDate)}` : ""}</Text>
            </Pressable>
          ))}
        </>
      ) : null}
      {tab === "notes" ? (
        <>
          <Text style={ui.section}>Customer note</Text>
          {canEdit ? (
            <>
              <TextInput style={[ui.input, { minHeight: 90, textAlignVertical: "top" }]} multiline value={note} onChangeText={(value) => { setNote(value); setNoteState(""); }} placeholder="Private to your team. Gate codes, preferences…" testID="customer-note" />
              <Pressable style={[ui.secondaryFit, { alignSelf: "flex-start" }]} onPress={() => void saveNote()} testID="customer-note-save" accessibilityRole="button"><Text style={ui.secondaryText}>Save note</Text></Pressable>
              {noteState ? <Text style={ui.hint}>{noteState}</Text> : null}
            </>
          ) : <Text style={[ui.body, { marginTop: 8 }]}>{customer.notes || "No note."}</Text>}
          <Text style={ui.section}>Job notes</Text>
          {jobNotes.length === 0 ? <Text style={[ui.meta, { marginTop: 8 }]}>No job notes yet.</Text> : null}
          {jobNotes.map((item) => (
            <Pressable key={item.id} style={ui.card} onPress={() => onOpenJob(item.jobId)}>
              <Text style={ui.body}>{item.body}</Text>
              <Text style={ui.hint}>{[item.jobNumber, item.authorName, shortDate(item.createdAt)].filter(Boolean).join(" · ")}</Text>
            </Pressable>
          ))}
        </>
      ) : null}
      {tab === "attachments" ? (
        <>
          {attachments.length === 0 ? <Text style={[ui.meta, { marginTop: 10 }]}>No photos yet. Photos taken on this customer's jobs and estimates show up here.</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }} testID="customer-attachments">
            {attachments.map((item) => (
              <Pressable key={`${item.kind}-${item.id}`} accessibilityRole="button" onPress={() => (item.kind === "job" ? onOpenJob(item.targetId) : onOpenEstimate(item.targetId))} style={{ width: 104 }}>
                <AuthImage path={item.path} size={104} />
                <Text style={ui.hint} numberOfLines={1}>{item.number} · {item.category}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : null}
    </KeyboardScrollView>
  );
}
