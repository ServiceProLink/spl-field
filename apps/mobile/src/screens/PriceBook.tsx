import { formatMoney } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, RefreshControl, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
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
type DiscountType = { id: string; name: string; kind: "percent" | "amount"; value: number; cap: number | null; enabled: boolean };
type CompanyBits = { discountTypes: DiscountType[]; defaultTaxRate: number | null };

const blank = (book: Book | null): Draft => ({ id: null, kind: "service", category: book?.categories[0]?.key ?? "other", name: "", description: "", unit: book?.units[0] ?? "each", unitPrice: "", unitCost: "" });

export function PriceBookScreen({ onBack, canSeeCosts, canEditSettings = false }: { onBack: () => void; canSeeCosts: boolean; canEditSettings?: boolean }) {
  const [book, setBook] = useState<Book | null>(null);
  const [company, setCompany] = useState<CompanyBits | null>(null);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<"items" | "discounts" | "tax">("items");
  const [kind, setKind] = useState<"all" | "service" | "material">("all");
  const [category, setCategory] = useState<string>("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [discounts, setDiscounts] = useState<DiscountType[] | null>(null);
  const [taxRate, setTaxRate] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    setLoading(true);
    try {
      const [nextBook, nextCompany] = await Promise.all([
        api<Book>("/price-book"),
        api<{ company: CompanyBits }>("/settings/company").then((data) => data.company).catch(() => null),
      ]);
      setBook(nextBook);
      if (nextCompany) {
        setCompany(nextCompany);
        setDiscounts(nextCompany.discountTypes.map((item) => ({ ...item })));
        setTaxRate(nextCompany.defaultTaxRate == null ? "" : String(nextCompany.defaultTaxRate));
      }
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
      <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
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
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 4 }}>
          {(book?.categories ?? []).map((cat) => (
            <Pressable key={cat.key} onPress={() => setDraft({ ...draft, category: cat.key })} style={[ui.chip, draft.category === cat.key && ui.chipOn]}>
              <Text style={draft.category === cat.key ? ui.chipOnText : ui.secondaryText}>{cat.label}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={ui.label}>Unit</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 4 }}>
          {(book?.units ?? []).map((unit) => (
            <Pressable key={unit} onPress={() => setDraft({ ...draft, unit })} style={[ui.chip, draft.unit === unit && ui.chipOn]}>
              <Text style={draft.unit === unit ? ui.chipOnText : ui.secondaryText}>{unit}</Text>
            </Pressable>
          ))}
        </View>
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
      </KeyboardScrollView>
    );
  }

  const q = search.trim().toLowerCase();
  const live = (book?.items ?? []).filter((item) => !item.archived);
  const items = live.filter((item) => {
    if (kind !== "all" && item.kind !== kind) return false;
    if (category !== "all" && item.category !== category) return false;
    if (q && !`${item.name} ${item.categoryLabel} ${item.description ?? ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const categoryCounts = (book?.categories ?? []).map((cat) => ({ ...cat, count: live.filter((item) => item.category === cat.key).length }));
  const chip = (on: boolean) => [ui.chip, on && ui.chipOn];
  const chipText = (on: boolean) => (on ? ui.chipOnText : ui.secondaryText);

  function setDiscount(index: number, change: Partial<DiscountType>) {
    setDiscounts((current) => (current ?? []).map((item, i) => (i === index ? { ...item, ...change } : item)));
  }

  async function saveDiscounts() {
    if (!discounts) return;
    if (!(await confirmAction("Save discount types?", "This updates the discounts the office can apply on new estimates.", "Save"))) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<{ company: CompanyBits }>("/settings/company", { method: "PATCH", body: JSON.stringify({ discountTypes: discounts.map(({ id, name, kind, value, cap, enabled }) => ({ id, name, kind, value, cap, enabled })) }) });
      setCompany(data.company);
      setDiscounts(data.company.discountTypes.map((item) => ({ ...item })));
      setNotice("Discount types saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save didn't work.");
    } finally {
      setBusy(false);
    }
  }

  async function saveTax() {
    const value = taxRate.trim() === "" ? null : Number(taxRate.replace(/[^0-9.]/g, ""));
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 25)) return setError("Tax rate must be between 0 and 25 percent.");
    if (!(await confirmAction("Save default tax rate?", value == null ? "New estimates will start with no tax." : `New estimates will start at ${value}% tax. Existing estimates stay as they are.`, "Save"))) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<{ company: CompanyBits }>("/settings/company", { method: "PATCH", body: JSON.stringify({ defaultTaxRate: value }) });
      setCompany(data.company);
      setTaxRate(data.company.defaultTaxRate == null ? "" : String(data.company.defaultTaxRate));
      setNotice("Default tax rate saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />} keyboardShouldPersistTaps="handled" testID="price-book-screen">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ More</Text></Pressable>
      <View style={ui.between}>
        <Text style={ui.title}>Price book</Text>
        {tab === "items" ? <Pressable testID="pb-new" onPress={() => { setNotice(""); setError(""); setDraft(blank(book)); }}><Text style={ui.link}>+ New item</Text></Pressable> : null}
      </View>
      <View style={[ui.row, { marginTop: 10, flexWrap: "wrap" }]}>
        <Pressable testID="pb-tab-items" onPress={() => setTab("items")} style={chip(tab === "items")}><Text style={chipText(tab === "items")}>Items</Text></Pressable>
        <Pressable testID="pb-tab-discounts" onPress={() => setTab("discounts")} style={chip(tab === "discounts")}><Text style={chipText(tab === "discounts")}>Discounts</Text></Pressable>
        <Pressable testID="pb-tab-tax" onPress={() => setTab("tax")} style={chip(tab === "tax")}><Text style={chipText(tab === "tax")}>Tax rates</Text></Pressable>
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}

      {tab === "items" ? (
        <>
          <TextInput style={ui.search} placeholder="Search services and materials" placeholderTextColor={colors.muted} value={search} onChangeText={setSearch} testID="pb-search" />
          <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]}>
            {(["all", "service", "material"] as const).map((key) => (
              <Pressable key={key} testID={`pb-kind-${key}`} onPress={() => setKind(key)} style={chip(kind === key)}>
                <Text style={chipText(kind === key)}>{key === "all" ? "All" : key === "service" ? "Services" : "Materials"}</Text>
              </Pressable>
            ))}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 8 }}>
            <Pressable testID="pb-cat-all" onPress={() => setCategory("all")} style={chip(category === "all")}>
              <Text style={chipText(category === "all")}>All categories ({live.length})</Text>
            </Pressable>
            {categoryCounts.filter((cat) => cat.count > 0 || cat.key === category).map((cat) => (
              <Pressable key={cat.key} testID={`pb-cat-${cat.key}`} onPress={() => setCategory(cat.key)} style={chip(category === cat.key)}>
                <Text style={chipText(category === cat.key)}>{cat.label} ({cat.count})</Text>
              </Pressable>
            ))}
          </View>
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
        </>
      ) : null}

      {tab === "discounts" ? (
        <>
          <Text style={ui.meta}>These are the discounts the office can apply on an estimate (same list as Company settings).</Text>
          {(discounts ?? company?.discountTypes ?? []).map((type, index) => (
            <View key={type.id} style={ui.card} testID={`pb-discount-${index}`}>
              {canEditSettings && discounts ? (
                <>
                  <View style={ui.between}>
                    <TextInput style={[ui.input, { flex: 1, marginRight: 8 }]} value={type.name} onChangeText={(name) => setDiscount(index, { name })} />
                    <Switch value={type.enabled} onValueChange={(enabled) => setDiscount(index, { enabled })} />
                  </View>
                  <View style={[ui.row, { marginTop: 6 }]}>
                    {(["percent", "amount"] as const).map((itemKind) => (
                      <Pressable key={itemKind} onPress={() => setDiscount(index, { kind: itemKind, cap: itemKind === "amount" ? null : type.cap })} style={[ui.chip, type.kind === itemKind && ui.chipOn]}>
                        <Text style={type.kind === itemKind ? ui.chipOnText : ui.secondaryText}>{itemKind === "percent" ? "Percent" : "Dollar amount"}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <View style={[ui.row, { alignItems: "flex-end" }]}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={ui.hint}>{type.kind === "percent" ? "Percent off" : "Dollars off"}</Text>
                      <TextInput style={ui.input} keyboardType="decimal-pad" value={String(type.value)} onChangeText={(text) => setDiscount(index, { value: Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
                    </View>
                    {type.kind === "percent" ? (
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={ui.hint}>Max discount ($, optional)</Text>
                        <TextInput style={ui.input} keyboardType="decimal-pad" value={type.cap === null ? "" : String(type.cap)} placeholder="No max" placeholderTextColor={colors.muted} onChangeText={(text) => setDiscount(index, { cap: text.trim() === "" ? null : Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
                      </View>
                    ) : null}
                  </View>
                  <Pressable onPress={() => setDiscounts(discounts.filter((_, i) => i !== index))}><Text style={[ui.link, { marginTop: 6 }]}>Remove</Text></Pressable>
                </>
              ) : (
                <>
                  <Text style={ui.cardTitle}>{type.name}{type.enabled ? "" : " (off)"}</Text>
                  <Text style={ui.meta}>{type.kind === "percent" ? `${type.value}% off` : `${formatMoney(type.value)} off`}{type.cap != null ? ` · max ${formatMoney(type.cap)}` : ""}</Text>
                </>
              )}
            </View>
          ))}
          {canEditSettings && discounts ? (
            <>
              <Pressable testID="pb-discount-add" onPress={() => setDiscounts([...discounts, { id: `new_${Date.now()}`, name: "New discount", kind: "percent", value: 10, cap: null, enabled: true }])}><Text style={ui.link}>+ Add discount type</Text></Pressable>
              <Pressable testID="pb-discount-save" style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void saveDiscounts()}>
                <Text style={ui.primaryText}>{busy ? "Saving…" : "Save discounts"}</Text>
              </Pressable>
            </>
          ) : (
            <Text style={ui.hint}>Only people who can edit company settings can change discount types.</Text>
          )}
        </>
      ) : null}

      {tab === "tax" ? (
        <>
          <Text style={ui.meta}>The default tax percent is copied onto each new estimate. You can still change tax on the estimate itself.</Text>
          <Text style={ui.label}>Default Tax Rate (%)</Text>
          <TextInput testID="pb-tax-rate" style={ui.input} keyboardType="decimal-pad" value={taxRate} placeholder="0" placeholderTextColor={colors.muted} editable={canEditSettings} onChangeText={setTaxRate} />
          <Text style={ui.hint}>0% is off. Use 0 for Florida service work that is not taxed. New estimates and invoices copy this rate when it is above 0.</Text>
          {canEditSettings ? (
            <Pressable testID="pb-tax-save" style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void saveTax()}>
              <Text style={ui.primaryText}>{busy ? "Saving…" : "Save tax rate"}</Text>
            </Pressable>
          ) : (
            <Text style={ui.hint}>Only people who can edit company settings can change the default tax rate.</Text>
          )}
        </>
      ) : null}
    </KeyboardScrollView>
  );
}
