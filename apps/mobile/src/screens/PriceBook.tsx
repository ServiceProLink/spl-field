import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { colors } from "../theme";

/**
 * Price book on the phone (step 5). Office people with "Edit the price book" (dispatchers by default).
 * Same API as the web: GET /price-book, POST /price-book/items, PATCH /price-book/items/:id (archive = archived: true).
 * Unit cost only shows (and saves) for people who see costs; the server ignores it for everyone else.
 */
type Item = {
  id: string;
  kind: "service" | "material";
  category: string;
  categoryLabel: string;
  name: string;
  description: string | null;
  unit: string;
  unitPrice: number;
  unitCost?: number;
  archived?: boolean;
};
type Book = { items: Item[]; categories: { key: string; label: string }[]; units: string[] };
type Draft = { id: string | null; kind: "service" | "material"; category: string; name: string; description: string; unit: string; unitPrice: string; unitCost: string };

const blank = (book: Book | null): Draft => ({ id: null, kind: "service", category: book?.categories[0]?.key ?? "other", name: "", description: "", unit: book?.units[0] ?? "each", unitPrice: "", unitCost: "" });

export function PriceBookScreen({ onBack, canSeeCosts }: { onBack: () => void; canSeeCosts: boolean }) {
  const [book, setBook] = useState<Book | null>(null);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    setLoading(true);
    try {
      setBook(await api<Book>("/price-book"));
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. The price book needs a connection." : err instanceof Error ? err.message : "The price book didn't load.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  function edit(item: Item) {
    setNotice("");
    setDraft({ id: item.id, kind: item.kind, category: item.category, name: item.name, description: item.description ?? "", unit: item.unit, unitPrice: String(item.unitPrice), unitCost: item.unitCost === undefined ? "" : String(item.unitCost) });
  }

  async function save() {
    if (!draft) return;
    const price = Number(draft.unitPrice.replace(/[^0-9.]/g, ""));
    if (!draft.name.trim()) return setError("Give the item a name.");
    if (!Number.isFinite(price) || draft.unitPrice.trim() === "") return setError("Enter the customer price.");
    const body: Record<string, unknown> = { kind: draft.kind, category: draft.category, name: draft.name.trim(), description: draft.description.trim() || null, unit: draft.unit, unitPrice: price };
    if (canSeeCosts && draft.unitCost.trim() !== "") body.unitCost = Number(draft.unitCost.replace(/[^0-9.]/g, "")) || 0;
    setBusy(true);
    setError("");
    try {
      if (draft.id) await api(`/price-book/items/${draft.id}`, { method: "PATCH", body: JSON.stringify(body) });
      else await api("/price-book/items", { method: "POST", body: JSON.stringify(body) });
      setNotice(draft.id ? `Saved ${draft.name.trim()}.` : `Added ${draft.name.trim()}.`);
      setDraft(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save didn't work.");
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (!draft?.id) return;
    if (!(await confirmAction("Archive item?", `${draft.name} comes off the price book picker. Estimates that already use it keep their lines.`, "Archive"))) return;
    setBusy(true);
    try {
      await api(`/price-book/items/${draft.id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) });
      setNotice(`Archived ${draft.name}.`);
      setDraft(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Archive didn't work.");
    } finally {
      setBusy(false);
    }
  }

  if (draft) {
    return (
      <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
        <Pressable onPress={() => setDraft(null)}><Text style={ui.back}>‹ Price book</Text></Pressable>
        <Text style={ui.title}>{draft.id ? "Edit item" : "New item"}</Text>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        <View style={[ui.row, { marginTop: 8 }]}>
          {(["service", "material"] as const).map((kind) => (
            <Pressable key={kind} onPress={() => setDraft({ ...draft, kind })} style={[ui.chip, draft.kind === kind && ui.chipOn]}>
              <Text style={draft.kind === kind ? ui.chipOnText : ui.secondaryText}>{kind === "service" ? "Service" : "Material"}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={ui.label}>Name</Text>
        <TextInput testID="pb-name" style={ui.input} value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })} />
        <Text style={ui.label}>Description (shows on estimates)</Text>
        <TextInput style={[ui.input, { minHeight: 70, textAlignVertical: "top" }]} multiline value={draft.description} onChangeText={(description) => setDraft({ ...draft, description })} />
        <Text style={ui.label}>Category</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 4 }}>
          {(book?.categories ?? []).map((cat) => (
            <Pressable key={cat.key} onPress={() => setDraft({ ...draft, category: cat.key })} style={[ui.chip, draft.category === cat.key && ui.chipOn]}>
              <Text style={draft.category === cat.key ? ui.chipOnText : ui.secondaryText}>{cat.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <Text style={ui.label}>Unit</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 4 }}>
          {(book?.units ?? []).map((unit) => (
            <Pressable key={unit} onPress={() => setDraft({ ...draft, unit })} style={[ui.chip, draft.unit === unit && ui.chipOn]}>
              <Text style={draft.unit === unit ? ui.chipOnText : ui.secondaryText}>{unit}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <Text style={ui.label}>Customer price (per {draft.unit})</Text>
        <TextInput testID="pb-price" style={ui.input} keyboardType="decimal-pad" value={draft.unitPrice} onChangeText={(unitPrice) => setDraft({ ...draft, unitPrice })} />
        {canSeeCosts ? (
          <>
            <Text style={ui.label}>Unit cost (only people who see costs)</Text>
            <TextInput testID="pb-cost" style={ui.input} keyboardType="decimal-pad" value={draft.unitCost} onChangeText={(unitCost) => setDraft({ ...draft, unitCost })} />
          </>
        ) : null}
        <Pressable testID="pb-save" style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void save()}>
          <Text style={ui.primaryText}>{busy ? "Saving…" : "Save"}</Text>
        </Pressable>
        {draft.id ? (
          <Pressable style={ui.secondary} disabled={busy} onPress={() => void archive()} testID="pb-archive">
            <Text style={ui.secondaryText}>Archive item</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    );
  }

  const q = search.trim().toLowerCase();
  const items = (book?.items ?? []).filter((item) => !item.archived && (!q || `${item.name} ${item.categoryLabel} ${item.description ?? ""}`.toLowerCase().includes(q)));
  return (
    <ScrollView contentContainerStyle={ui.pad} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <View style={ui.between}>
        <Text style={ui.title}>Price book</Text>
        <Pressable testID="pb-new" onPress={() => { setNotice(""); setError(""); setDraft(blank(book)); }}><Text style={ui.link}>+ New item</Text></Pressable>
      </View>
      <TextInput style={ui.search} placeholder="Search services and materials" placeholderTextColor={colors.muted} value={search} onChangeText={setSearch} />
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}
      {!loading && items.length === 0 ? <Text style={ui.empty}>Nothing matches.</Text> : null}
      {items.map((item) => (
        <Pressable key={item.id} style={ui.card} onPress={() => edit(item)} testID={`pb-item-${item.id}`}>
          <View style={ui.between}>
            <Text style={[ui.cardTitle, { flex: 1 }]} numberOfLines={1}>{item.name}</Text>
            <Text style={ui.money}>{formatMoney(item.unitPrice)}<Text style={ui.hint}> /{item.unit}</Text></Text>
          </View>
          <Text style={ui.meta}>{item.kind === "material" ? "Material" : "Service"} · {item.categoryLabel}{item.unitCost !== undefined ? ` · cost ${formatMoney(item.unitCost)}` : ""}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
