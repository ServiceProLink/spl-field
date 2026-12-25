import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api } from "../api";
import { SignaturePad } from "../components/SignaturePad";
import { featureOn } from "../features";
import { ui } from "./ui";

type ChangeOrder = { id: string; number: string; title: string; status: string; total: number; publicUrl: string };

export function ChangeOrdersCard({ jobId, onChanged }: { jobId: string; onChanged?: () => void }) {
  const [orders, setOrders] = useState<ChangeOrder[]>([]);
  const [title, setTitle] = useState("Additional work");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [signer, setSigner] = useState("");
  const [strokes, setStrokes] = useState<unknown[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    const data = await api<{ changeOrders: ChangeOrder[] }>(`/jobs/${jobId}/change-orders`);
    setOrders(data.changeOrders);
  }

  useEffect(() => {
    if (!featureOn("changeOrders")) return;
    void load().catch(() => setOrders([]));
  }, [jobId]);

  if (!featureOn("changeOrders")) return null;

  async function create() {
    setError("");
    try {
      await api(`/jobs/${jobId}/change-orders`, { method: "POST", body: JSON.stringify({ title, lines: [{ name: name || "Change", qty: 1, unitPrice: Number(price) || 0, action: "add" }] }) });
      setName("");
      setPrice("");
      await load();
      onChanged?.();
      setMessage("Change order saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    }
  }

  async function sign(id: string) {
    setError("");
    try {
      await api(`/change-orders/${id}/sign`, { method: "POST", body: JSON.stringify({ signerName: signer, signatureData: JSON.stringify(strokes) }) });
      await load();
      onChanged?.();
      setMessage("Signed. Job total updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signature didn't save.");
    }
  }

  return (
    <View style={ui.card} testID="change-orders-card">
      <Text style={ui.cardTitle}>Change orders</Text>
      {message ? <Text style={ui.notice}>{message}</Text> : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      <TextInput style={ui.input} value={title} onChangeText={setTitle} placeholder="Title" />
      <TextInput style={ui.input} value={name} onChangeText={setName} placeholder="Line item" />
      <TextInput style={ui.input} value={price} onChangeText={setPrice} placeholder="Amount" keyboardType="decimal-pad" />
      <Pressable style={ui.secondary} onPress={() => void create()} testID="create-change-order"><Text style={ui.secondaryText}>Create change order</Text></Pressable>
      {orders.map((order) => (
        <View key={order.id} style={{ marginTop: 8 }}>
          <Text style={ui.body}>{order.number} · {order.title} · {order.status} · ${order.total.toFixed(2)}</Text>
          {order.status !== "approved" ? (
            <>
              <TextInput style={ui.input} value={signer} onChangeText={setSigner} placeholder="Customer name" />
              <SignaturePad onChange={setStrokes} />
              <Pressable style={ui.primary} onPress={() => void sign(order.id)} testID="sign-change-order"><Text style={ui.primaryText}>Customer signs here</Text></Pressable>
            </>
          ) : null}
        </View>
      ))}
    </View>
  );
}
