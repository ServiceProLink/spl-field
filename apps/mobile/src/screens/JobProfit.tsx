import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "../i18n";
import { api } from "../api";
import { ui } from "../office/ui";
import { colors } from "../theme";

type Expected = {
  revenue: number;
  materials: { name: string; qty: number; unit: string | null; unitCost: number; amount: number; fromPriceBook: boolean }[];
  expectedMaterials: number;
  labor: { hours: number; people: { name: string; hourlyRate: number }[]; amount: number } | null;
  expectedLabor: number | null;
  expectedProfit: number;
  expectedMargin: number | null;
  hasLines: boolean;
};

type Financials = { revenue: number; revenueSource: string; materials: number; labor: number; otherCosts: number; totalCost: number; profit: number; margin: number | null; collected: number };

/** Job profit (step 5): only rendered for people who see costs (owner always). GET /jobs/:id/profit; hidden if the server says no. */
export function JobProfitCard({ jobId }: { jobId: string }) {
  const [fin, setFin] = useState<Financials | null>(null);
  const [expected, setExpected] = useState<Expected | null>(null);
  useEffect(() => {
    let alive = true;
    void api<{ financials: Financials | null; expected?: Expected | null }>(`/jobs/${jobId}/profit`)
      .then((data) => {
        if (!alive) return;
        setFin(data.financials);
        setExpected(data.expected ?? null);
      })
      .catch(() => alive && setFin(null));
    return () => {
      alive = false;
    };
  }, [jobId]);
  if (!fin && !(expected && expected.hasLines)) return null;
  const row = (label: string, value: string, strong = false, color?: string) => (
    <View style={ui.between}>
      <Text style={strong ? ui.cardTitle : ui.body}>{label}</Text>
      <Text style={[strong ? ui.money : ui.body, color ? { color } : null]}>{value}</Text>
    </View>
  );
  return (
    <View style={ui.card} testID="job-profit">
      <Text style={ui.cardTitle}>Job costs</Text>
      {expected && expected.hasLines ? (
        <View style={{ marginTop: 6, paddingBottom: 8, borderBottomWidth: fin ? 1 : 0, borderBottomColor: colors.line }} testID="job-expected-costs">
          <Text style={[ui.section, { marginTop: 0 }]}>Expected from price book</Text>
          {row("Job total (line items)", formatMoney(expected.revenue))}
          {expected.materials.map((line, index) =>
            row(`${line.name}: ${line.qty} ${line.unit ?? ""} × ${formatMoney(line.unitCost)}`.replace(/\s+/g, " "), line.fromPriceBook ? formatMoney(line.amount) : "No cost in price book"),
          )}
          {row("Expected materials", formatMoney(expected.expectedMaterials))}
          {expected.labor
            ? row(`Expected labor: ${expected.labor.hours} h × ${expected.labor.people.map((person) => formatMoney(person.hourlyRate)).join(" + ")}`, formatMoney(expected.labor.amount))
            : row("Expected labor", "Not set")}
          {row("Expected profit", formatMoney(expected.expectedProfit), true, expected.expectedProfit >= 0 ? colors.complete : colors.attention)}
          <Text style={ui.hint}>
            Materials use the price book's cost for each item. {expected.labor ? "Labor uses the scheduled hours and the assigned crew's pay rates." : "Labor shows once the job has a scheduled time and assigned crew with pay rates."}
            {expected.expectedMargin !== null ? ` Expected margin ${expected.expectedMargin}%.` : ""}
          </Text>
        </View>
      ) : null}
      {fin ? <Text style={[ui.section, { marginTop: 10 }]}>Actual</Text> : null}
      {fin ? row(`Revenue (${fin.revenueSource})`, formatMoney(fin.revenue)) : null}
      {fin ? row("Materials", formatMoney(fin.materials)) : null}
      {fin ? row("Labor", formatMoney(fin.labor)) : null}
      {fin && fin.otherCosts ? row("Other", formatMoney(fin.otherCosts)) : null}
      {fin ? row("Profit", formatMoney(fin.profit), true, fin.profit >= 0 ? colors.complete : colors.attention) : null}
      {fin ? <Text style={ui.hint}>{fin.margin !== null ? `Margin ${fin.margin}% · ` : ""}Collected {formatMoney(fin.collected)}. Add costs on the web app.</Text> : null}
    </View>
  );
}
