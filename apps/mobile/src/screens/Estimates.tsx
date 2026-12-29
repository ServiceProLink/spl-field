import { ESTIMATE_STATUS_LABEL, dateKeyInZone, estimateMatchesFilter, formatMoney, isEstimateExpired, type EstimateFilter } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, useWindowDimensions, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError, companyTimeZone } from "../api";
import { customerName, addressLine, type Estimate } from "../office/types";
import { ui } from "../office/ui";
import { listLayout } from "../theme";

const FILTERS: { key: EstimateFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "open", label: "Open" },
  { key: "draft", label: "Draft" },
  { key: "sent", label: "Sent" },
  { key: "approved", label: "Approved" },
  { key: "closed", label: "Declined" },
  { key: "expired", label: "Expired" },
];

/** Office only (owner / dispatcher). GET /estimates is already scoped by the API: crew would only get their own. */
export function EstimatesScreen({ onOpen, onNew }: { onOpen: (estimateId: string) => void; onNew: () => void }) {
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [filter, setFilter] = useState<EstimateFilter>("open");
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [todayKey, setTodayKey] = useState(() => new Date().toISOString().slice(0, 10));
  useEffect(() => {
    void companyTimeZone().then((zone) => setTodayKey(dateKeyInZone(new Date(), zone)));
  }, []);

  async function load(query = q) {
    if (!estimates.length) setLoading(true);
    try {
      const data = await api<{ estimates: Estimate[] }>(`/estimates?limit=200${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`);
      setEstimates(data.estimates);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Estimates need a connection." : err instanceof Error ? err.message : "Estimates didn't load.");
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
  const visible = estimates.filter((estimate) => estimateMatchesFilter(estimate.status, filter, isEstimateExpired(estimate, todayKey)));

  return (
    <View style={{ flex: 1 }}>
      <View style={ui.hero}>
        <View style={{ width: "100%", maxWidth, alignSelf: "center" }}>
          <View style={ui.between}>
            <View>
              <Text style={ui.brand}>SPL Field · Office</Text>
              <Text style={ui.heroTitle}>Estimates</Text>
            </View>
            <Pressable accessibilityRole="button" onPress={onNew} style={[ui.primary, { marginTop: 0, paddingVertical: 10, paddingHorizontal: 16 }]} testID="new-estimate">
              <Text style={ui.primaryText}>+ New</Text>
            </Pressable>
          </View>
          <TextInput style={ui.search} placeholder="Search name, address, phone or EST-#" value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" />
          <View style={[ui.row, { marginTop: 12, flexWrap: "wrap" }]}>
            {FILTERS.map((item) => (
              <Pressable key={item.key} accessibilityRole="button" accessibilityState={{ selected: filter === item.key }} onPress={() => setFilter(item.key)} style={[ui.chipDark, filter === item.key && ui.chipOn]} testID={`estimates-tab-${item.key}`}>
                <Text style={filter === item.key ? ui.chipOnText : ui.chipDarkText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
      <View style={{ flex: 1, width: "100%", maxWidth, alignSelf: "center", paddingHorizontal: 16 }}>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        <FlatList
          data={visible}
          keyExtractor={(item) => item.id}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
          ListEmptyComponent={loading ? undefined : <Text style={ui.empty}>{q ? "No estimates match that search." : "No estimates here."}</Text>}
          contentContainerStyle={{ paddingBottom: 32 }}
          renderItem={({ item }) => (
            <Pressable accessibilityRole="button" onPress={() => onOpen(item.id)} style={ui.card} testID={`estimate-${item.number}`}>
              <View style={ui.between}>
                <Text style={ui.cardTitle}>{customerName(item.customer)}</Text>
                {typeof item.total === "number" ? <Text style={ui.money}>{formatMoney(item.total)}</Text> : null}
              </View>
              <Text style={ui.meta}>{item.number}{item.summary ? ` · ${item.summary}` : ""}</Text>
              {addressLine(item.customer) ? <Text style={ui.meta}>{addressLine(item.customer)}</Text> : null}
              <View style={ui.pill}><Text style={ui.pillText}>{item.jobId ? "Won · job created" : isEstimateExpired(item, todayKey) ? "Expired" : ESTIMATE_STATUS_LABEL[item.status] ?? item.status}</Text></View>
            </Pressable>
          )}
        />
      </View>
    </View>
  );
}
