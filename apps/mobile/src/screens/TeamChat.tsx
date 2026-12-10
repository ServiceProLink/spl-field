import { formatTimeInZone } from "@serviceprolink/shared";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError, companyTimeZone } from "../api";
import { onPushReceived } from "../pushNative";
import { confirmAction, ui } from "../office/ui";
import { useKeyboardLift } from "../office/KeyboardLift";
import { colors, fonts } from "../theme";

/** HCP-style team chat (Dec 9 2026): one company-wide thread for the team. Never reaches customers. */
type Message = { id: string; userId: string; name: string; role: string; body: string; createdAt: string; mine: boolean };

export function TeamChatScreen({ onBack, backLabel, canModerate }: { onBack: () => void; backLabel: string; canModerate: boolean }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [zone, setZone] = useState("America/Chicago");
  const scroll = useRef<{ scrollToEnd: (options?: { animated?: boolean }) => void } | null>(null);
  const container = useRef<any>(null);
  // The keyboard no longer covers the message box, and the list stays scrolled to the newest message while typing.
  const lift = useKeyboardLift(container, () => scroll.current?.scrollToEnd({ animated: true }));

  async function load() {
    try {
      const data = await api<{ messages: Message[] }>("/team-chat");
      setMessages(data.messages);
      setError("");
      void api("/team-chat/read", { method: "POST" }).catch(() => undefined);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Team chat needs a connection." : err instanceof Error ? err.message : "Chat didn't load.");
    }
  }
  useEffect(() => {
    void companyTimeZone().then(setZone);
    void load();
    const timer = setInterval(() => void load(), 15_000);
    const off = onPushReceived((data) => {
      if (data.kind === "team_message") void load();
    });
    return () => { clearInterval(timer); off(); };
  }, []);

  async function send() {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try {
      await api("/team-chat", { method: "POST", body: JSON.stringify({ body }) });
      setText("");
      await load();
      setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The message didn't send.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(message: Message) {
    if (!(await confirmAction("Delete message?", message.body.slice(0, 120), "Delete"))) return;
    try {
      await api(`/team-chat/${message.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't delete.");
    }
  }

  return (
    <View ref={container} collapsable={false} style={{ flex: 1, paddingBottom: lift }} testID="team-chat-screen">
      <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
        <Text style={ui.title}>Team chat</Text>
        <Text style={ui.hint}>Everyone on your team sees this. Customers never do.</Text>
        {error ? <Text style={ui.error}>{error}</Text> : null}
      </View>
      <ScrollView ref={scroll as never} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 8 }} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        {messages.length === 0 ? <Text style={ui.empty}>No messages yet. Say hi to the team.</Text> : null}
        {messages.map((m) => (
          <Pressable key={m.id} onLongPress={() => (m.mine || canModerate) && void remove(m)} style={{ alignSelf: m.mine ? "flex-end" : "flex-start", maxWidth: "85%" }}>
            {!m.mine ? <Text style={[ui.hint, { marginTop: 0 }]}>{m.name}</Text> : null}
            <View style={{ backgroundColor: m.mine ? colors.accent : colors.panel, borderWidth: m.mine ? 0 : 1, borderColor: colors.line, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8 }}>
              <Text style={{ fontFamily: fonts.body, fontSize: 15, color: m.mine ? colors.onAccent : colors.ink }}>{m.body}</Text>
            </View>
            <Text style={[ui.hint, { marginTop: 2, alignSelf: m.mine ? "flex-end" : "flex-start" }]}>{formatTimeInZone(new Date(m.createdAt), zone)}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={[ui.row, { padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.paper }]}>
        <TextInput testID="team-chat-input" onFocus={() => setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 300)} style={[ui.input, { flex: 1, marginTop: 0 }]} placeholder="Message the team" value={text} onChangeText={setText} multiline maxLength={2000} />
        <Pressable style={[ui.primary, { marginTop: 0, paddingHorizontal: 16 }, (busy || !text.trim()) && ui.disabled]} disabled={busy || !text.trim()} onPress={() => void send()} testID="team-chat-send">
          <Text style={ui.primaryText}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}
