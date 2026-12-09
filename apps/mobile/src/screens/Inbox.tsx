/**
 * Customer message center Inbox (Dec 8 2026, modeled on Housecall Pro's Inbox): one row per customer, newest first,
 * with the last text, time and an unread badge. All / Unread filters, search, and a pencil to start a new text.
 * Field techs only get customers on their own jobs (the API enforces it).
 */
import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, TextInput, View } from "react-native";
import { Text } from "../i18n";
import { displayPhone } from "@serviceprolink/shared";
import { api } from "../api";
import { ui } from "../office/ui";
import { colors, fonts } from "../theme";

export type ConversationRow = {
  customerId: string;
  customer: { firstName: string; lastName: string; phone: string | null };
  lastMessage: { body: string; direction: "inbound" | "outbound"; createdAt: string; status: string; automated: boolean; hasMedia: boolean };
  unread: number;
  waitingOnUs: boolean;
};

type Payload = { filter: "all" | "unread"; conversations: ConversationRow[]; unreadTotal: number; unreadThreads: number };

export function personName(customer: { firstName: string; lastName: string; phone?: string | null }): string {
  return `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() || (customer.phone ? displayPhone(customer.phone) : "Customer");
}

function initials(customer: { firstName: string; lastName: string }): string {
  return `${(customer.firstName ?? "").trim().charAt(0)}${(customer.lastName ?? "").trim().charAt(0)}`.toUpperCase() || "?";
}

/** "3:42 PM" today, "Yesterday", weekday this week, else "Dec 2". */
export function shortWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (d.getTime() >= startOfToday) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (d.getTime() >= startOfToday - day) return "Yesterday";
  if (d.getTime() >= startOfToday - 6 * day) return d.toLocaleDateString("en-US", { weekday: "short" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function preview(row: ConversationRow): string {
  const text = row.lastMessage.body.replace(/\s+/g, " ").replace(/Reply STOP to opt out\.?$/i, "").trim();
  const body = text || (row.lastMessage.hasMedia ? "Photo" : "");
  const who = row.lastMessage.direction === "inbound" ? "" : row.lastMessage.automated ? "Auto: " : "You: ";
  return `${who}${body}`;
}

export function InboxScreen({ onOpen, onUnread, onNew }: { onOpen: (customerId: string) => void; onUnread?: (count: number) => void; onNew?: () => void }) {
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [q, setQ] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const live = useRef(true);

  const load = useCallback(async () => {
    try {
      const result = await api<Payload>(`/conversations?filter=${filter}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`);
      if (!live.current) return;
      setData(result);
      setError("");
      onUnread?.(result.unreadTotal);
    } catch (err) {
      if (live.current) setError(err instanceof Error ? err.message : "Inbox didn't load.");
    }
  }, [filter, q, onUnread]);

  useEffect(() => {
    live.current = true;
    const timer = setTimeout(() => void load(), q ? 250 : 0);
    // New replies show up while the Inbox is open.
    const poll = setInterval(() => void load(), 15_000);
    return () => {
      live.current = false;
      clearTimeout(timer);
      clearInterval(poll);
    };
  }, [load, q]);

  const chip = (on: boolean) => [ui.chip, { borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.accent : colors.panel }];

  return (
    <ScrollView
      contentContainerStyle={[ui.pad, { paddingBottom: 110 }]}
      testID="inbox-screen"
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
    >
      <View style={ui.between}>
        <Text style={ui.title}>Inbox</Text>
        {onNew ? (
          <Pressable onPress={onNew} accessibilityRole="button" accessibilityLabel="New message" testID="inbox-new" hitSlop={10} style={{ padding: 6 }}>
            <Ionicons name="create-outline" size={26} color={colors.accentText} />
          </Pressable>
        ) : null}
      </View>
      <Text style={ui.meta}>{data && data.unreadTotal > 0 ? `${data.unreadTotal} unread text${data.unreadTotal === 1 ? "" : "s"}` : "Customer texts, all in one place"}</Text>
      <TextInput
        style={[ui.search, { borderWidth: 1, borderColor: colors.line }]}
        value={q}
        onChangeText={setQ}
        placeholder="Search customers or messages"
        placeholderTextColor={colors.muted}
        returnKeyType="search"
        testID="inbox-search"
      />
      <View style={[ui.row, { marginTop: 10 }]}>
        <Pressable testID="inbox-filter-all" onPress={() => setFilter("all")} style={chip(filter === "all")}>
          <Text style={filter === "all" ? ui.chipOnText : { color: colors.ink, fontFamily: fonts.semibold }}>All</Text>
        </Pressable>
        <Pressable testID="inbox-filter-unread" onPress={() => setFilter("unread")} style={chip(filter === "unread")}>
          <Text style={filter === "unread" ? ui.chipOnText : { color: colors.ink, fontFamily: fonts.semibold }}>Unread{data?.unreadThreads ? ` (${data.unreadThreads})` : ""}</Text>
        </Pressable>
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {!data && !error ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.accent} /> : null}
      {data && data.conversations.length === 0 ? (
        <Text style={ui.empty}>{q ? "No conversations match." : filter === "unread" ? "You're all caught up." : "No texts yet. Open a customer and tap Message to start one."}</Text>
      ) : null}
      <View style={{ marginTop: 6 }}>
        {data?.conversations.map((row) => {
          const unread = row.unread > 0;
          return (
            <Pressable
              key={row.customerId}
              onPress={() => onOpen(row.customerId)}
              testID={`inbox-thread-${row.customerId}`}
              style={({ pressed }) => [{ flexDirection: "row", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line, alignItems: "center", opacity: pressed ? 0.7 : 1 }]}
            >
              <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: unread ? colors.accent : colors.navySoft, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: unread ? colors.onAccent : colors.white, fontFamily: fonts.bold }}>{initials(row.customer)}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={ui.between}>
                  <Text style={{ flex: 1, fontFamily: unread ? fonts.bold : fonts.semibold, fontSize: 16, color: colors.ink }} numberOfLines={1}>{personName(row.customer)}</Text>
                  <Text style={{ color: unread ? colors.accentText : colors.muted, fontFamily: unread ? fonts.bold : fonts.body, fontSize: 12 }}>{shortWhen(row.lastMessage.createdAt)}</Text>
                </View>
                <View style={[ui.between, { marginTop: 2 }]}>
                  <Text style={{ flex: 1, color: unread ? colors.ink : colors.muted, fontFamily: unread ? fonts.medium : fonts.body, fontSize: 14 }} numberOfLines={2}>{preview(row)}</Text>
                  {unread ? (
                    <View style={{ backgroundColor: colors.attention, borderRadius: 999, minWidth: 22, height: 22, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" }} testID={`inbox-unread-${row.customerId}`}>
                      <Text style={{ color: colors.white, fontSize: 12, fontFamily: fonts.bold }}>{row.unread > 99 ? "99+" : row.unread}</Text>
                    </View>
                  ) : null}
                </View>
              </View>
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

/** Pencil → pick a customer to text (office: any customer; the API limits field techs to their own). */
export function NewMessagePicker({ onBack, onPick }: { onBack: () => void; onPick: (customerId: string) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ id: string; firstName: string; lastName: string; phone: string | null }[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      api<{ customers: { id: string; firstName: string; lastName: string; phone: string | null }[] }>(`/customers${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`)
        .then((data) => { if (live) { setRows(data.customers.slice(0, 50)); setError(""); } })
        .catch((err: unknown) => { if (live) setError(err instanceof Error ? err.message : "Customers didn't load."); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  return (
    <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="inbox-new-picker">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ Inbox</Text></Pressable>
      <Text style={ui.title}>New message</Text>
      <TextInput style={[ui.search, { borderWidth: 1, borderColor: colors.line }]} value={q} onChangeText={setQ} autoFocus placeholder="Search a customer by name or phone" placeholderTextColor={colors.muted} />
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {rows.map((row) => (
        <Pressable key={row.id} onPress={() => onPick(row.id)} style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line }}>
          <Text style={ui.cardTitle}>{personName(row)}</Text>
          {row.phone ? <Text style={ui.meta}>{displayPhone(row.phone)}</Text> : <Text style={ui.meta}>No phone on file</Text>}
        </Pressable>
      ))}
    </ScrollView>
  );
}
