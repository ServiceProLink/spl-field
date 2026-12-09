import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../i18n";
import { SvgXml } from "react-native-svg";
import { api } from "../api";
import { ui } from "./ui";

/**
 * Gap 10: hand the phone to the customer. Opens the same approval page the customer gets by text (options, approve,
 * e-sign, deposit), or shows a QR so they open it on their own phone. Nothing is sent.
 */
export function ShowCustomerCard({ estimateId }: { estimateId: string }) {
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function link() {
    setBusy(true);
    setError("");
    try {
      return await api<{ url: string; qrSvg: string }>(`/estimates/${estimateId}/customer-link`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The customer page didn't open.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[ui.card, { marginTop: 10 }]} testID="show-customer">
      <Text style={ui.cardTitle}>Show the customer</Text>
      <Text style={ui.hint}>Opens their approval page here so they can pick an option, approve and pay the deposit on your phone. Nothing is sent.</Text>
      <View style={[ui.row, { gap: 8, marginTop: 8 }]}>
        <Pressable style={[ui.primary, { flex: 1 }, busy ? ui.disabled : null]} disabled={busy} testID="show-customer-open" onPress={() => void link().then((data) => (data ? WebBrowser.openBrowserAsync(data.url) : null))}>
          <Text style={ui.primaryText}>Show customer</Text>
        </Pressable>
        <Pressable style={[ui.secondary, { flex: 1 }]} disabled={busy} testID="show-customer-qr" onPress={() => (qr ? setQr(null) : void link().then((data) => setQr(data?.qrSvg ?? null)))}>
          <Text style={ui.secondaryText}>{qr ? "Hide QR" : "QR for their phone"}</Text>
        </Pressable>
      </View>
      {qr ? <View style={{ alignItems: "center", marginTop: 10, backgroundColor: "#fff", padding: 8 }} testID="show-customer-qr-code"><SvgXml xml={qr} width={220} height={220} /></View> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}

/** Gap 22 (first step): QR of the invoice pay link so the customer pays on their own phone while the tech is there. */
export function PayQrButton({ payUrl }: { payUrl: string }) {
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState("");
  return (
    <View testID="pay-qr">
      <Pressable
        style={ui.secondary}
        testID="pay-qr-toggle"
        onPress={() => {
          if (qr) return setQr(null);
          setError("");
          void api<{ svg: string }>(`/qr?u=${encodeURIComponent(payUrl)}`).then((data) => setQr(data.svg)).catch((err) => setError(err instanceof Error ? err.message : "No QR."));
        }}
      >
        <Text style={ui.secondaryText}>{qr ? "Hide pay QR" : "Show pay QR to the customer"}</Text>
      </Pressable>
      {qr ? <View style={{ alignItems: "center", marginTop: 8, backgroundColor: "#fff", padding: 8 }} testID="pay-qr-code"><SvgXml xml={qr} width={220} height={220} /></View> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
    </View>
  );
}
