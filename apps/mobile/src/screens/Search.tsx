import { ESTIMATE_STATUS_LABEL, formatMoney, JOB_STATUS_LABEL, type JobStatus } from "@serviceprolink/shared";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { api, ApiError } from "../api";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";

type Results = {
  query: string;
  customers: { id: string; firstName: string; lastName: string; companyName: string | null; phone: string | null; address1: string | null; city: string | null }[];
  jobs: { id: string; number: string; title: string; status: JobStatus; customerName: string; address: string }[];
  estimates: { id: string; number: string; status: string; customerName: string; total?: number }[];
  invoices: { id: string; number: string; customerName: string; status: string; total: number; balance: number }[];
};

/** Global search (HCP "Search records"). The API scopes every list to what this person may see. */
export function SearchScreen({
  onBack,
  onOpenCustomer,
  onOpenJob,
  onOpenEstimate,
  onOpenInvoice,
}: {
  onBack: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenJob: (id: string) => void;
  onOpenEstimate: (id: string) => void;
  onOpenInvoice?: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setResults(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      setLoading(true);
      api<Results>(`/search?q=${encodeURIComponent(query)}`)
        .then((data) => live && (setResults(data), setError("")))
        .catch((err) => live && setError(err instanceof ApiError && err.status === 0 ? "Offline. Search needs a connection." : err instanceof Error ? err.message : "Search didn't work."))
        .finally(() => live && setLoading(false));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  const total = results ? results.customers.length + results.jobs.length + results.estimates.length + results.invoices.length : 0;
  const row = (key: string, title: string, sub: string, onPress?: () => void, testID?: string) => (
    <Pressable key={key} accessibilityRole="button" disabled={!onPress} onPress={onPress} testID={testID} style={({ pressed }) => [{ paddingVertical: 12, paddingHorizontal: 14, borderTopWidth: 1, borderTopColor: colors.line }, pressed && { backgroundColor: colors.paper }]}>
      <Text style={[ui.body, { fontFamily: fonts.semibold }]}>{title}</Text>
      {sub ? <Text style={ui.hint}>{sub}</Text> : null}
    </Pressable>
  );
  const group = (label: string, children: ReactNode[]) =>
    children.length ? (
      <View key={label}>
        <Text style={ui.section}>{label}</Text>
        <View style={{ marginTop: 8, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 12, overflow: "hidden", borderTopWidth: 0 }}>{children}</View>
      </View>
    ) : null;

  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="search-screen">
      <Pressable onPress={onBack} testID="search-back"><Text style={ui.back}>‹ Back</Text></Pressable>
      <Text style={ui.title}>Search</Text>
      <TextInput style={ui.input} value={q} onChangeText={setQ} autoFocus placeholder="Name, phone, address, job or estimate #" autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" testID="search-input" />
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {q.trim().length < 2 ? <Text style={ui.hint}>Type at least 2 letters or numbers.</Text> : null}
      {results && !loading && total === 0 ? <Text style={ui.empty} testID="search-empty">No matches for “{results.query}”.</Text> : null}
      {results ? (
        <>
          {group("Customers", results.customers.map((c) => row(`c-${c.id}`, `${c.firstName} ${c.lastName}`.trim() + (c.companyName ? ` · ${c.companyName}` : ""), [c.phone, [c.address1, c.city].filter(Boolean).join(", ")].filter(Boolean).join(" · "), () => onOpenCustomer(c.id), "search-customer")))}
          {group("Jobs", results.jobs.map((j) => row(`j-${j.id}`, `${j.number} · ${j.customerName}`, [JOB_STATUS_LABEL[j.status] ?? j.status, j.address].filter(Boolean).join(" · "), () => onOpenJob(j.id), "search-job")))}
          {group("Estimates", results.estimates.map((e) => row(`e-${e.id}`, `${e.number} · ${e.customerName}`, [ESTIMATE_STATUS_LABEL[e.status] ?? e.status, e.total !== undefined ? formatMoney(e.total) : ""].filter(Boolean).join(" · "), () => onOpenEstimate(e.id), "search-estimate")))}
          {group("Invoices", results.invoices.map((i) => row(`i-${i.id}`, `${i.number} · ${i.customerName}`, `${i.status} · ${formatMoney(i.total)}${i.balance > 0 ? ` · ${formatMoney(i.balance)} due` : ""}`, onOpenInvoice ? () => onOpenInvoice(i.id) : undefined, "search-invoice")))}
        </>
      ) : null}
    </ScrollView>
  );
}
