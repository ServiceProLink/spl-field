import { ESTIMATE_STATUS_LABEL, formatMoney, JOB_STATUS_LABEL, type JobStatus, displayPhone } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { FlatList, Linking, Pressable, RefreshControl, ScrollView, Text, TextInput, useWindowDimensions, View } from "react-native";
import { api, ApiError } from "../api";
import { addressLine, customerName, type Customer } from "../office/types";
import { ui } from "../office/ui";
import { colors, listLayout } from "../theme";
import { useAskStatus } from "../office/aiStatus";

/** Office only. GET /customers is scoped by the API (crew would only get customers on their own jobs). */
export function CustomersScreen({ onOpen }: { onOpen: (customerId: string) => void }) {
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
          <Text style={ui.brand}>SPL Field · Office</Text>
          <Text style={ui.heroTitle}>Customers</Text>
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
              <Text style={ui.cardTitle}>{customerName(item)}</Text>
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

export function CustomerDetailScreen({ customerId, onBack, onOpenEstimate, onOpenJob, onNewEstimate, onAiDraft }: {
  customerId: string;
  onBack: () => void;
  onOpenEstimate: (estimateId: string) => void;
  onOpenJob: (jobId: string) => void;
  onNewEstimate: (customerId: string) => void;
  onAiDraft?: (customerId: string) => void;
}) {
  const ask = useAskStatus();
  const [data, setData] = useState<{ customer: Customer; jobs: CustomerJob[]; estimates: CustomerEstimate[] } | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"profile" | "estimates" | "jobs">("profile");

  useEffect(() => {
    api<{ customer: Customer; jobs: CustomerJob[]; estimates: CustomerEstimate[] }>(`/customers/${customerId}`)
      .then((next) => { setData(next); setError(""); })
      .catch((err) => setError(err instanceof Error ? err.message : "The customer didn't load."));
  }, [customerId]);

  if (!data) {
    return (
      <ScrollView contentContainerStyle={ui.pad}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ Customers</Text></Pressable>
        <Text style={error ? ui.error : ui.meta}>{error || "Loading…"}</Text>
      </ScrollView>
    );
  }

  const { customer, jobs, estimates } = data;
  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ Customers</Text></Pressable>
      <Text style={ui.title}>{customerName(customer)}</Text>
      <View style={[ui.row, { marginTop: 12, flexWrap: "wrap" }]} testID="customer-tabs">
        {([["profile", "Profile"], ["estimates", `Estimates (${estimates.length})`], ["jobs", `Jobs (${jobs.length})`]] as const).map(([key, label]) => (
          <Pressable key={key} testID={`customer-tab-${key}`} accessibilityRole="button" accessibilityState={{ selected: tab === key }} onPress={() => setTab(key)} style={{ borderWidth: 1.5, borderColor: tab === key ? colors.accent : colors.line, backgroundColor: tab === key ? colors.tint : colors.panel, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 }}>
            <Text style={ui.secondaryText}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {tab === "profile" ? (
        <>
      <View style={ui.card}>
        {addressLine(customer) ? (
          <Pressable onPress={() => void Linking.openURL(`https://maps.apple.com/?q=${encodeURIComponent(addressLine(customer))}`)}>
            <Text style={ui.body}>{addressLine(customer)}</Text>
          </Pressable>
        ) : <Text style={ui.meta}>No address on file.</Text>}
        {customer.phone ? <Text style={[ui.body, { marginTop: 6 }]}>{displayPhone(customer.phone)}{customer.smsOptedOut ? " · texts off (opted out)" : ""}</Text> : null}
        {customer.email ? <Text style={[ui.body, { marginTop: 2 }]}>{customer.email}</Text> : null}
        <View style={[ui.row, { marginTop: 8 }]}>
          {customer.phone ? <Pressable onPress={() => void Linking.openURL(`tel:${customer.phone}`)}><Text style={ui.link}>Call</Text></Pressable> : null}
          {customer.phone && !customer.smsOptedOut ? <Pressable onPress={() => void Linking.openURL(`sms:${customer.phone}`)}><Text style={ui.link}>  Text</Text></Pressable> : null}
          {customer.email ? <Pressable onPress={() => void Linking.openURL(`mailto:${customer.email}`)}><Text style={ui.link}>  Email</Text></Pressable> : null}
        </View>
      </View>
      <Pressable style={ui.primary} onPress={() => onNewEstimate(customer.id)} testID="customer-new-estimate">
        <Text style={ui.primaryText}>+ New estimate for {customer.firstName}</Text>
      </Pressable>
      {onAiDraft && ask.status?.ai.canDraft ? (
        <Pressable style={[ui.secondary, { flex: 0, alignSelf: "stretch" }]} onPress={() => onAiDraft(customer.id)} testID="customer-ai-draft" accessibilityRole="button">
          <Text style={ui.secondaryText}>Draft with AI</Text>
        </Pressable>
      ) : null}

        </>
      ) : null}
      {tab === "estimates" ? (
        <>
      {estimates.length === 0 ? <Text style={ui.meta}>None yet.</Text> : null}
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
      {jobs.length === 0 ? <Text style={ui.meta}>None yet.</Text> : null}
      {jobs.map((job) => (
        <Pressable key={job.id} style={ui.card} onPress={() => onOpenJob(job.id)}>
          <Text style={ui.cardTitle}>{job.number} · {job.title}</Text>
          <Text style={ui.meta}>{JOB_STATUS_LABEL[job.status] ?? job.status}{job.scheduledStart ? ` · ${new Date(job.scheduledStart).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}</Text>
        </Pressable>
      ))}
        </>
      ) : null}
    </ScrollView>
  );
}
