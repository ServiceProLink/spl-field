import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { api } from "../api";
import { ui } from "../office/ui";
import { colors } from "../theme";

type Financials = { revenue: number; revenueSource: string; materials: number; labor: number; otherCosts: number; totalCost: number; profit: number; margin: number | null; collected: number };

/** Job profit (step 5): only rendered for people who see costs (owner always). GET /jobs/:id/profit; hidden if the server says no. */
export function JobProfitCard({ jobId }: { jobId: string }) {
  const [fin, setFin] = useState<Financials | null>(null);
  useEffect(() => {
    let alive = true;
    void api<{ financials: Financials | null }>(`/jobs/${jobId}/profit`)
      .then((data) => alive && setFin(data.financials))
      .catch(() => alive && setFin(null));
    return () => {
      alive = false;
    };
  }, [jobId]);
  if (!fin) return null;
  const row = (label: string, value: string, strong = false, color?: string) => (
    <View style={ui.between}>
      <Text style={strong ? ui.cardTitle : ui.body}>{label}</Text>
      <Text style={[strong ? ui.money : ui.body, color ? { color } : null]}>{value}</Text>
    </View>
  );
  return (
    <View style={ui.card} testID="job-profit">
      <Text style={ui.cardTitle}>Job profit</Text>
      {row(`Revenue (${fin.revenueSource})`, formatMoney(fin.revenue))}
      {row("Materials", formatMoney(fin.materials))}
      {row("Labor", formatMoney(fin.labor))}
      {fin.otherCosts ? row("Other", formatMoney(fin.otherCosts)) : null}
      {row("Profit", formatMoney(fin.profit), true, fin.profit >= 0 ? colors.complete : colors.attention)}
      <Text style={ui.hint}>{fin.margin !== null ? `Margin ${fin.margin}% · ` : ""}Collected {formatMoney(fin.collected)}. Add costs on the web app.</Text>
    </View>
  );
}
