import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { api } from "../api";
import { ui } from "../office/ui";
import { colors } from "../theme";

type Conversation = {
  jobId: string;
  jobNumber: string;
  jobStatus: string;
  customer: { firstName: string; lastName: string; phone: string | null };
  lastMessage: { body: string; direction: string; createdAt: string; status: string };
  unread: number;
  waitingOnUs: boolean;
};

type InboxPayload = {
  category: "chats" | "calls";
  filter: "all" | "unread" | "waiting";
  conversations: Conversation[];
  unreadTotal: number;
  note: string | null;
};

function who(item: Conversation): string {
  return `${item.customer.firstName} ${item.customer.lastName}`.trim() || "Customer";
}

function preview(body: string): string {
  const text = body.replace(/\s+/g, " ").trim();
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

function when(iso: string): string {
  if (!iso) return "";
  const d = iso.slice(0, 10);
  const t = iso.slice(11, 16);
  return t ? `${d} ${t}` : d;
}

export function InboxScreen({
  backLabel,
  onBack,
  onOpen,
}: {
  backLabel: string;
  onBack: () => void;
  onOpen: (jobId: string) => void;
}) {
  const [category, setCategory] = useState<"chats" | "calls">("chats");
  const [filter, setFilter] = useState<"all" | "unread" | "waiting">("all");
  const [data, setData] = useState<InboxPayload | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const result = await api<InboxPayload>(`/inbox?category=${category}&filter=${filter}`);
      setData(result);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Inbox didn't load.");
    }
  }, [category, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const chip = (on: boolean) => ({
    borderWidth: 1,
    borderColor: on ? colors.accent : colors.line,
    backgroundColor: on ? colors.accent : colors.panel,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  });
  const chipText = (on: boolean) => (on ? ui.chipOnText : ui.secondaryText);

  return (
    <ScrollView contentContainerStyle={ui.pad} testID="inbox-screen">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.title}>Inbox</Text>
      <Text style={ui.meta}>
        {data && data.unreadTotal > 0 ? `${data.unreadTotal} unread` : "Customer texts on your jobs"}
      </Text>
      {error ? <Text style={ui.error}>{error}</Text> : null}

      <View style={[ui.row, { marginTop: 12, flexWrap: "wrap" }]}>
        <Pressable testID="inbox-cat-chats" onPress={() => setCategory("chats")} style={chip(category === "chats")}>
          <Text style={chipText(category === "chats")}>Chats</Text>
        </Pressable>
        <Pressable testID="inbox-cat-calls" onPress={() => setCategory("calls")} style={chip(category === "calls")}>
          <Text style={chipText(category === "calls")}>Calls</Text>
        </Pressable>
      </View>
      {category === "chats" ? (
        <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]}>
          <Pressable testID="inbox-filter-all" onPress={() => setFilter("all")} style={chip(filter === "all")}>
            <Text style={chipText(filter === "all")}>All</Text>
          </Pressable>
          <Pressable testID="inbox-filter-unread" onPress={() => setFilter("unread")} style={chip(filter === "unread")}>
            <Text style={chipText(filter === "unread")}>Unread</Text>
          </Pressable>
          <Pressable testID="inbox-filter-waiting" onPress={() => setFilter("waiting")} style={chip(filter === "waiting")}>
            <Text style={chipText(filter === "waiting")}>Needs reply</Text>
          </Pressable>
        </View>
      ) : null}

      {data?.note ? <Text style={[ui.meta, { marginTop: 16 }]} testID="inbox-calls-note">{data.note}</Text> : null}
      {category === "chats" && data && data.conversations.length === 0 && !error ? (
        <Text style={[ui.meta, { marginTop: 16 }]}>No texts in this list yet.</Text>
      ) : null}
      {data?.conversations.map((item) => (
        <Pressable key={item.jobId} style={ui.card} onPress={() => onOpen(item.jobId)} testID={`inbox-thread-${item.jobId}`}>
          <View style={ui.between}>
            <Text style={ui.cardTitle}>{who(item)}</Text>
            {item.unread > 0 ? (
              <View style={{ backgroundColor: colors.accent, borderRadius: 999, minWidth: 22, paddingHorizontal: 6, paddingVertical: 2, alignItems: "center" }}>
                <Text style={{ color: colors.onAccent, fontSize: 12 }}>{item.unread > 99 ? "99+" : item.unread}</Text>
              </View>
            ) : null}
          </View>
          <Text style={ui.meta}>{[item.jobNumber, when(item.lastMessage.createdAt)].filter(Boolean).join(" · ")}</Text>
          <Text style={ui.body} numberOfLines={2}>
            {item.waitingOnUs ? "Customer: " : "You: "}
            {preview(item.lastMessage.body)}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
