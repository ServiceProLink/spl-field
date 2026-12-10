import { useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useKeyboardLift } from "../office/KeyboardLift";
import { Text, TextInput } from "../i18n";
import { api, ApiError } from "../api";
import { useAskStatus } from "../office/aiStatus";
import { confirmAction, ui } from "../office/ui";
import { colors, fonts } from "../theme";

type Block =
  | { type: "stats"; title: string; items: { label: string; value: string }[] }
  | { type: "table"; title: string; columns: string[]; rows: string[][]; links?: (string | null)[] }
  | { type: "steps"; title: string; steps: string[]; notes?: string[]; href?: string | null }
  | { type: "draft"; title: string; text: string; href?: string | null; note?: string };
type Action = { id: string; label: string; kind: "navigate" | "api" | "feedback"; href?: string; method?: "POST"; path?: string; body?: Record<string, unknown>; confirm?: string };
type Answer = { question: string; answer: string; blocks: Block[]; actions: Action[]; capped?: boolean };
type Turn = { id: number; question: string; answer?: Answer; error?: string; pending?: boolean; notice?: string };

/** API actions the phone will run after a tap + confirm. Anything that would message a customer opens the normal screen instead. */
const SAFE_API_PATHS = new Set(["/ask/estimate-draft", "/feedback"]);

/**
 * Ask SPL: plain-English questions answered by GET/POST /ask. What comes back is already scoped to the role on the server
 * (field techs only see their own jobs and schedule, never revenue, profit or lead stats).
 */
export function AskScreen({ onBack, backLabel, resolveHref }: { onBack: () => void; backLabel: string; resolveHref: (href: string) => (() => void) | null }) {
  const { loading, status, error: statusError } = useAskStatus();
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const nextId = useRef(1);
  const scroller = useRef<any>(null);
  const container = useRef<any>(null);
  const lift = useKeyboardLift(container, () => scroller.current?.scrollToEnd?.({ animated: true }));

  async function send(raw: string) {
    const question = raw.trim();
    if (!question) return;
    const id = nextId.current++;
    setText("");
    setTurns((current) => [...current, { id, question, pending: true }]);
    try {
      const answer = await api<Answer>("/ask", { method: "POST", body: JSON.stringify({ question }) });
      setTurns((current) => current.map((turn) => (turn.id === id ? { id, question, answer } : turn)));
    } catch (err) {
      const message = err instanceof ApiError && err.status === 0 ? "Offline. Ask needs a connection." : err instanceof ApiError && err.status === 404 ? "Ask isn't turned on yet." : err instanceof Error ? err.message : "That didn't go through. Try again.";
      setTurns((current) => current.map((turn) => (turn.id === id ? { id, question, error: message } : turn)));
    }
    setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 60);
  }

  async function runAction(turnId: number, action: Action) {
    if (action.kind === "navigate" && action.href) {
      resolveHref(action.href)?.();
      return;
    }
    if (action.kind === "api" && action.path && SAFE_API_PATHS.has(action.path)) {
      const ok = await confirmAction(action.label, action.confirm ?? "Do this now?", "Yes");
      if (!ok) return;
      try {
        await api(action.path, { method: "POST", body: JSON.stringify(action.body ?? {}) });
        setTurns((current) => current.map((turn) => (turn.id === turnId ? { ...turn, notice: action.path === "/feedback" ? "Sent to the owner's feedback inbox." : "Saved as a draft estimate. Nothing was sent to the customer." } : turn)));
      } catch (err) {
        setTurns((current) => current.map((turn) => (turn.id === turnId ? { ...turn, notice: err instanceof Error ? err.message : "That didn't save." } : turn)));
      }
    }
  }

  const unavailable = !loading && (statusError || (status && (!status.available || status.mode === "off")));
  const chips = (status?.suggestions ?? []).slice(0, 8);

  return (
    <View ref={container} collapsable={false} style={{ flex: 1, paddingBottom: lift }}>
      <ScrollView ref={scroller} contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" testID="ask-screen">
        <Pressable onPress={onBack} testID="ask-back"><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
        <Text style={ui.title}>Ask SPL</Text>
        <Text style={ui.meta}>Ask about your jobs, schedule and how the app works.</Text>

        {loading ? <Text style={ui.hint}>Loading…</Text> : null}
        {unavailable ? (
          <View style={ui.card} testID="ask-unavailable">
            <Text style={ui.cardTitle}>{statusError ? "Ask isn't reachable" : "Ask SPL isn't turned on yet"}</Text>
            <Text style={ui.meta}>{statusError || "It isn't available in this version of the app yet. Everything else works as normal."}</Text>
          </View>
        ) : null}

        {status && status.available && status.mode === "help" ? (
          <View style={ui.card} testID="ask-help-only">
            <Text style={ui.meta}>Help mode: I can explain how the app works. Questions about your own jobs and numbers aren't on yet.</Text>
          </View>
        ) : null}

        {!unavailable && !loading && turns.length === 0 && chips.length ? (
          <>
            <Text style={ui.section}>Try asking</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              {chips.map((chip) => {
                const incomplete = /[:\s]$/.test(chip);
                return (
                  <Pressable key={chip} testID="ask-chip" accessibilityRole="button" onPress={() => (incomplete ? setText(chip) : void send(chip))} style={{ borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 }}>
                    <Text style={{ fontFamily: fonts.semibold, color: colors.ink, fontSize: 14 }}>{chip.trim()}</Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        ) : null}

        {turns.map((turn) => (
          <View key={turn.id} style={{ marginTop: 14 }}>
            <View style={{ alignSelf: "flex-end", backgroundColor: colors.navy, borderRadius: 12, padding: 10, maxWidth: "88%" }}>
              <Text style={{ color: colors.white, fontFamily: fonts.body }}>{turn.question}</Text>
            </View>
            <View style={[ui.card, { marginTop: 8 }]} testID="ask-answer">
              {turn.pending ? <Text style={ui.meta}>Thinking…</Text> : null}
              {turn.error ? <Text style={ui.error}>{turn.error}</Text> : null}
              {turn.answer ? (
                <>
                  <Text style={ui.body} selectable>{turn.answer.answer}</Text>
                  {turn.answer.blocks.map((block, index) => <BlockView key={index} block={block} resolveHref={resolveHref} />)}
                  {turn.answer.actions.map((action) => {
                    const canRun = action.kind === "navigate" ? Boolean(action.href && resolveHref(action.href)) : action.kind === "api" && Boolean(action.path && SAFE_API_PATHS.has(action.path));
                    // A pay-link reminder sends something to a customer, so the phone opens the invoice screen (editable text) instead of firing it.
                    const invoiceSend = action.kind === "api" && /^\/invoices\/[^/]+\/send$/.test(action.path ?? "");
                    const invoiceOpen = invoiceSend ? resolveHref(`/invoices/${action.path!.split("/")[2]}`) : null;
                    if (!canRun && !invoiceOpen) return null;
                    return (
                      <Pressable key={action.id} testID="ask-action" accessibilityRole="button" style={[ui.secondaryFit, { alignSelf: "stretch" }]} onPress={() => (invoiceOpen ? invoiceOpen() : void runAction(turn.id, action))}>
                        <Text style={ui.secondaryText}>{invoiceOpen ? `Open invoice to ${action.label.toLowerCase()}` : action.label}</Text>
                      </Pressable>
                    );
                  })}
                  {turn.notice ? <Text style={ui.notice}>{turn.notice}</Text> : null}
                </>
              ) : null}
            </View>
          </View>
        ))}
      </ScrollView>

      {!unavailable && !loading ? (
        <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.paper }}>
          <View style={ui.row}>
            <TextInput testID="ask-input" style={[ui.input, { flex: 1, marginTop: 0 }]} value={text} onChangeText={setText} placeholder="Ask a question" returnKeyType="send" onSubmitEditing={() => void send(text)} maxLength={500} />
            <Pressable testID="ask-send" accessibilityRole="button" disabled={!text.trim()} onPress={() => void send(text)} style={[ui.primary, { marginTop: 0, paddingVertical: 12 }, !text.trim() && ui.disabled]}>
              <Text style={ui.primaryText}>Ask</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function BlockView({ block, resolveHref }: { block: Block; resolveHref: (href: string) => (() => void) | null }) {
  const title = <Text style={[ui.section, { marginTop: 14 }]}>{block.title}</Text>;
  if (block.type === "stats") {
    return (
      <View>
        {title}
        {block.items.map((item) => (
          <View key={item.label} style={[ui.between, { marginTop: 6 }]}>
            <Text style={ui.meta}>{item.label}</Text>
            <Text style={ui.money}>{item.value}</Text>
          </View>
        ))}
      </View>
    );
  }
  if (block.type === "table") {
    return (
      <View>
        {title}
        {block.rows.map((row, index) => {
          const open = block.links?.[index] ? resolveHref(block.links[index]!) : null;
          const inner = (
            <View style={{ paddingVertical: 8, borderTopWidth: index ? 1 : 0, borderTopColor: colors.line }}>
              <Text style={[ui.body, { fontFamily: fonts.semibold }]}>{row[0]}</Text>
              {row.slice(1).map((cell, cellIndex) => (cell ? <Text key={cellIndex} style={ui.meta}>{block.columns[cellIndex + 1] ? `${block.columns[cellIndex + 1]}: ` : ""}{cell}</Text> : null))}
              {open ? <Text style={[ui.link, { marginTop: 4 }]}>Open</Text> : null}
            </View>
          );
          return open ? <Pressable key={index} onPress={open} accessibilityRole="button">{inner}</Pressable> : <View key={index}>{inner}</View>;
        })}
      </View>
    );
  }
  if (block.type === "steps") {
    const open = block.href ? resolveHref(block.href) : null;
    return (
      <View>
        {title}
        {block.steps.map((step, index) => <Text key={index} style={[ui.body, { marginTop: 6 }]}>{index + 1}. {step}</Text>)}
        {(block.notes ?? []).map((note, index) => <Text key={index} style={ui.hint}>{note}</Text>)}
        {open ? <Pressable onPress={open} accessibilityRole="button"><Text style={[ui.link, { marginTop: 8 }]}>Take me there</Text></Pressable> : null}
      </View>
    );
  }
  const open = block.href ? resolveHref(block.href) : null;
  return (
    <View>
      {title}
      <View style={{ backgroundColor: colors.paper, borderRadius: 8, padding: 10, marginTop: 6 }}><Text style={ui.body} selectable>{block.text}</Text></View>
      {block.note ? <Text style={ui.hint}>{block.note}</Text> : null}
      {open ? <Pressable onPress={open} accessibilityRole="button"><Text style={[ui.link, { marginTop: 8 }]}>Open</Text></Pressable> : null}
    </View>
  );
}
