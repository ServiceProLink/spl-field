import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { api, ApiError } from "../api";
import { runOrQueue } from "../offline";
import { colors, fonts } from "../theme";

type ThreadMessage = {
  id: string;
  direction: string;
  body: string;
  templateKey: string | null;
  automated: boolean;
  status: string;
  quietHoursWarning: boolean;
  scheduledFor: string | null;
  error: string | null;
  senderName: string | null;
};

type JobBits = {
  job: {
    number: string;
    status: string;
    customer: { firstName: string; lastName: string; smsOptedOut: boolean };
  };
};

export function MessagesScreen({ jobId, onBack, onQueued, backLabel = "Job" }: { jobId: string; onBack: () => void; onQueued: () => void; backLabel?: string }) {
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [customer, setCustomer] = useState("");
  const [optedOut, setOptedOut] = useState(false);
  const [body, setBody] = useState("");
  const [eta, setEta] = useState("20 minutes");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const [thread, job] = await Promise.all([
        api<{ messages: ThreadMessage[] }>(`/jobs/${jobId}/messages`),
        api<JobBits>(`/jobs/${jobId}`),
      ]);
      setMessages(thread.messages);
      setCustomer(`${job.job.customer.firstName} ${job.job.customer.lastName}`);
      setOptedOut(job.job.customer.smsOptedOut);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. A text you send now waits on this phone." : err instanceof Error ? err.message : "Messages didn't load.");
    }
  }

  useEffect(() => {
    void load();
  }, [jobId]);

  async function send(input: { body?: string; templateKey?: string; eta?: string; label: string }) {
    if (optedOut) {
      setError("Customer opted out – call instead.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const outcome = await runOrQueue({ kind: "message", jobId, body: input.body, templateKey: input.templateKey, eta: input.eta }, async () => {
        const result = await api<{ message: { quietHoursWarning: boolean; status: string; body: string } }>(`/jobs/${jobId}/messages`, {
          method: "POST",
          body: JSON.stringify({ body: input.body, templateKey: input.templateKey, eta: input.eta }),
        });
        if (result.message.quietHoursWarning) {
          setNotice("Sent outside 7 AM–8 PM Central. The customer can still receive it.");
        } else if (result.message.status === "queued") {
          setNotice("Queued until the next 7 AM–8 PM window.");
        } else {
          setNotice(`${input.label} sent from the business number.`);
        }
      });
      if (outcome === "queued") {
        setNotice(`${input.label} saved on this phone. It sends when you're back online.`);
        onQueued();
      }
      if (!input.templateKey) setBody("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Text didn't send.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.pad}>
      <Pressable onPress={onBack}>
        <Text style={styles.back}>‹ {backLabel}</Text>
      </Pressable>
      <Text style={styles.title}>Text {customer || "customer"}</Text>
      <Text style={styles.meta}>Texts go out from your company's business number, not your cell. Review requests stay in GoHighLevel.</Text>
      {optedOut ? <Text style={styles.error}>Customer opted out – call instead.</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      <View style={styles.thread}>
        {messages.length === 0 ? <Text style={styles.meta}>No texts on this job yet.</Text> : null}
        {messages.map((message) => (
          <View key={message.id} style={[styles.bubble, message.direction === "inbound" ? styles.inbound : styles.outbound]}>
            <Text style={styles.body}>{message.body}</Text>
            <Text style={styles.meta}>
              {message.automated ? "Automatic" : message.senderName || "Crew"} · {message.status}
              {message.quietHoursWarning ? " · outside quiet hours" : ""}
              {message.error ? ` · ${message.error}` : ""}
            </Text>
          </View>
        ))}
      </View>
      <Text style={styles.label}>On my way</Text>
      <TextInput style={styles.input} value={eta} onChangeText={setEta} placeholder="Arrival estimate" />
      <Pressable style={styles.primary} disabled={busy || optedOut} onPress={() => void send({ templateKey: "on_my_way", eta, label: "On my way" })}>
        <Text style={styles.primaryText}>Send on my way</Text>
      </Pressable>
      <Pressable style={styles.secondary} disabled={busy || optedOut} onPress={() => void send({ templateKey: "job_complete", label: "Job complete" })}>
        <Text style={styles.secondaryText}>Send finished-floor text</Text>
      </Pressable>
      <Text style={styles.hint}>Completing the job also sends that text once, between 7 AM and 8 PM Central.</Text>
      <Text style={styles.label}>Custom text</Text>
      <TextInput style={[styles.input, styles.tall]} multiline value={body} onChangeText={setBody} placeholder="Write the customer" />
      <Pressable style={styles.secondary} disabled={busy || optedOut || !body.trim()} onPress={() => void send({ body, label: "Text" })}>
        <Text style={styles.secondaryText}>Send custom text</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16, paddingBottom: 48 },
  back: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16, marginBottom: 8, paddingVertical: 4 },
  title: { fontSize: 32, fontFamily: fonts.display, color: colors.ink },
  meta: { color: colors.muted, marginTop: 4, fontFamily: fonts.body },
  label: { marginTop: 16, fontSize: 12, fontFamily: fonts.bold, color: colors.muted, textTransform: "uppercase" },
  thread: { marginTop: 12, gap: 8 },
  bubble: { borderRadius: 12, padding: 12, borderWidth: 1, borderColor: colors.line },
  outbound: { backgroundColor: colors.panel },
  inbound: { backgroundColor: colors.tint },
  body: { color: colors.ink, fontSize: 16, fontFamily: fonts.body },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, marginTop: 8, fontFamily: fonts.body },
  tall: { minHeight: 80, textAlignVertical: "top" },
  primary: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 10 },
  primaryText: { color: colors.onAccent, fontFamily: fonts.bold },
  secondary: { borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 10 },
  secondaryText: { fontFamily: fonts.bold, color: colors.ink },
  error: { color: colors.attention, marginTop: 8, fontFamily: fonts.body },
  notice: { color: colors.complete, marginTop: 8, fontFamily: fonts.body },
  hint: { color: colors.muted, fontSize: 12, marginTop: 6, fontFamily: fonts.body },
});
