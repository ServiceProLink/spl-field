import { ApproveInPersonCard } from "../office/ApproveInPerson";
import { EstimateChecklistCard } from "../office/Round2Cards";
import { AttachmentsCard } from "../office/Attachments";
import { ESTIMATE_STATUS_LABEL, dateKeyInZone, formatMoney, isEstimateExpired, linesSubtotal, displayPhone } from "@serviceprolink/shared";
import { PhotoSection } from "../office/Photos";
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { api, ApiError, companyTimeZone } from "../api";
import { HousePhoto } from "../office/HousePhoto";
import { addressLine, customerName, type Estimate, type EstimateLine, type PriceItem, type SendPreview } from "../office/types";
import { TemplatesCard } from "../office/P2Cards";
import { SendReceiptCard, loadReceipt, type ReceiptPreview } from "../office/SendReceipt";
import { confirmAction, ui } from "../office/ui";
import { LineItemFields } from "../office/LineItemFields";
import { ScheduleJobSheet } from "../office/ScheduleJobSheet";
import { EstimatePricing } from "./EstimatePricing";
import { MeasureScreen } from "./Measure";
import { OnSiteMeasureScreen } from "./OnSiteMeasure";
import { ShowCustomerCard } from "../office/ShowCustomer";
import { FloorVisualizerCard } from "../office/FloorVisualizer";
import { WalkAndTalkCard } from "../office/WalkAndTalk";
import { featureOn } from "../features";

/**
 * Estimate detail (office only). Every action here is also office-only on the server:
 * PATCH /estimates/:id, GET send-preview, POST send, POST won all 403 for crew.
 * Cost and profit show only for people who see costs (the API scrubs them for everyone else anyway).
 */
export function EstimateDetailScreen({ estimateId, onBack, backLabel = "Estimates", canSeePrices = true, canSeeCosts = false, canSchedule = false, canEditJobs = true, onQueued, onMessage }: { estimateId: string; onBack: () => void; backLabel?: string; /** Opens the customer's text thread (message center). */ onMessage?: (customerId: string) => void; canSeePrices?: boolean; canSeeCosts?: boolean; /** "Add and edit jobs" switch (Dec 10 2026): off hides option / line / deposit edits that save through PATCH /estimates/:id. */ canEditJobs?: boolean; /** Office / owner: offer "Schedule job" after winning. */ canSchedule?: boolean; onQueued?: () => void }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [onSite, setOnSite] = useState(false);
  const [sendBy, setSendBy] = useState({ email: true, text: true });
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [optionIndex, setOptionIndex] = useState(0);
  const [lines, setLines] = useState<EstimateLine[]>([]);
  const [openLines, setOpenLines] = useState<Set<number>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [picker, setPicker] = useState(false);
  const [book, setBook] = useState<PriceItem[]>([]);
  const [bookQ, setBookQ] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [depositMethod, setDepositMethod] = useState<"cash" | "check" | "other">("cash");
  const [depositAmount, setDepositAmount] = useState("");
  const [depositCheck, setDepositCheck] = useState("");
  const [receipt, setReceipt] = useState<ReceiptPreview | null>(null);
  const [scheduleJobId, setScheduleJobId] = useState<string | null>(null);
  const [justWonJobId, setJustWonJobId] = useState<string | null>(null);

  const [todayKey, setTodayKey] = useState(() => new Date().toISOString().slice(0, 10));
  useEffect(() => {
    void companyTimeZone().then((zone) => setTodayKey(dateKeyInZone(new Date(), zone)));
  }, []);

  /** HCP-style expiration: shown on every estimate; office can push it out or clear it. Nothing is sent. */
  async function setExpiration(days: number | null) {
    if (!estimate) return;
    if (dirty && !(await save())) return;
    setBusy("expiration");
    setError("");
    try {
      let value: string | null = null;
      if (days !== null) {
        const base = new Date(`${todayKey}T12:00:00Z`);
        base.setUTCDate(base.getUTCDate() + days);
        value = base.toISOString().slice(0, 10);
      }
      const data = await api<{ estimate: Estimate }>(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ expirationDate: value }) });
      adopt(data.estimate, optionIndex);
      setNotice(value ? `Expiration set to ${new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}.` : "Expiration removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    } finally {
      setBusy("");
    }
  }

  // Unsaved line edits are kept when something else on the estimate reloads it (discount, deposit, expiration...).
  const dirtyRef = useRef(false);
  const optionIdRef = useRef<string | null>(null);
  const editVersion = useRef(0);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChain = useRef<Promise<boolean>>(Promise.resolve(true));
  const [saveState, setSaveState] = useState<"" | "pending" | "saving" | "saved" | "error">("");

  function markDirty() {
    dirtyRef.current = true;
    editVersion.current += 1;
    setDirty(true);
    setSaveState("pending");
    scheduleAutosave();
  }

  /**
   * Take the server's copy of the estimate. Lines are only replaced when the user has no unsaved edits on the option
   * being viewed, so adding a discount never wipes lines that were just typed.
   */
  function adopt(next: Estimate, index = optionIndex, opts: { lines?: boolean } = {}) {
    setEstimate(next);
    const option = next.options[index] ?? next.options[0];
    const sameOption = Boolean(option && option.id === optionIdRef.current);
    if (opts.lines || !(sameOption && dirtyRef.current)) {
      setLines((option?.lines ?? []).map((line) => ({ ...line })));
      setOpenLines(new Set());
      dirtyRef.current = false;
      setDirty(false);
    }
    optionIdRef.current = option?.id ?? null;
    const balance = next.payments?.deposit.balance ?? 0;
    setDepositAmount(balance > 0 ? String(balance) : "");
  }

  async function load() {
    try {
      const data = await api<{ estimate: Estimate }>(`/estimates/${estimateId}`);
      adopt(data.estimate);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Estimates need a connection." : err instanceof Error ? err.message : "The estimate didn't load.");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estimateId]);

  async function openPicker() {
    setPicker(true);
    if (book.length) return;
    try {
      const data = await api<{ services: PriceItem[]; materials: PriceItem[] }>("/price-book");
      setBook([...data.services, ...data.materials]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The price book didn't load.");
    }
  }

  function addItem(item: PriceItem) {
    setLines((current) => [...current, { itemId: item.id, name: item.name, kind: item.kind, unit: item.unit, description: item.description, qty: 1, unitPrice: item.unitPrice }]);
    markDirty();
    setPicker(false);
    setBookQ("");
  }

  function updateLine(index: number, patch: Partial<EstimateLine>) {
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
    markDirty();
  }

  // Latest lines and option for the autosave, which runs from a timer outside render.
  const linesRef = useRef<EstimateLine[]>([]);
  linesRef.current = lines;
  const estimateRef = useRef<Estimate | null>(null);
  estimateRef.current = estimate;
  const optionIndexRef = useRef(0);
  optionIndexRef.current = optionIndex;

  function linePayload(source: EstimateLine[]) {
    return source.map((line) => ({ id: line.id, itemId: line.itemId ?? null, name: line.name, kind: line.kind, unit: line.unit ?? null, description: line.description ?? null, color: line.color ?? null, notes: line.notes ?? null, qty: Number(line.qty) || 0, unitPrice: Number(line.unitPrice) || 0 }));
  }

  /** Saves the lines of the option being viewed. Queued so two saves never race. */
  function save(): Promise<boolean> {
    if (autosaveTimer.current) {
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }
    const run = async (): Promise<boolean> => {
      const current = estimateRef.current;
      if (!current) return false;
      if (!dirtyRef.current) return true;
      const option = current.options[optionIndexRef.current] ?? current.options[0];
      const version = editVersion.current;
      setSaveState("saving");
      try {
        const data = await api<{ estimate: Estimate }>(`/estimates/${current.id}`, {
          method: "PATCH",
          body: JSON.stringify({ optionId: option?.id, lines: linePayload(linesRef.current) }),
        });
        // Only mark clean if nothing was typed while this save was in flight.
        if (editVersion.current === version) {
          dirtyRef.current = false;
          setDirty(false);
          setSaveState("saved");
        } else {
          setSaveState("pending");
        }
        adopt(data.estimate, optionIndexRef.current);
        return true;
      } catch (err) {
        setSaveState("error");
        setError(err instanceof Error ? err.message : "Didn't save.");
        return false;
      }
    };
    saveChain.current = saveChain.current.then(run, run);
    return saveChain.current;
  }

  function scheduleAutosave() {
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      autosaveTimer.current = null;
      void save();
    }, 900);
  }

  useEffect(() => () => {
    if (autosaveTimer.current) {
      clearTimeout(autosaveTimer.current);
      void save();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function send() {
    if (!estimate) return;
    if (dirty && !(await save())) return;
    setBusy("send");
    setError("");
    setNotice("");
    try {
      const preview = await api<SendPreview>(`/estimates/${estimate.id}/send-preview`);
      if (!sendBy.email && !sendBy.text) {
        setError("Pick email, text, or both.");
        return;
      }
      const parts = [
        !sendBy.email ? "Email: not this time" : preview.email.enabled ? `Email to ${preview.email.to || "(no email on file)"}: "${preview.email.subject}"` : "Email: off in Settings",
        !sendBy.text ? "Text: not this time" : preview.text.enabled ? `Text to ${preview.textTo ? displayPhone(preview.textTo) : "(no phone on file)"}:\n${preview.text.body}` : "Text: off in Settings",
      ];
      if (preview.outbound !== "open") parts.push("Outbound messages are switched off on this server, so this will be logged but not delivered.");
      const ok = await confirmAction(`Send ${estimate.number} to ${customerName(estimate.customer)}?`, parts.join("\n\n"), "Send");
      if (!ok) return;
      const result = await api<{ estimate: Estimate; messages: { status: string; reason?: string | null }[]; outbound: string }>(`/estimates/${estimate.id}/send`, { method: "POST", body: JSON.stringify(sendBy) });
      adopt(result.estimate);
      const reasons = result.messages.map((m) => m.reason).filter(Boolean);
      setNotice(
        result.outbound !== "open"
          ? "Marked as sent. Messages were logged but not delivered (outbound is off on this server)."
          : result.messages.length
            ? `Sent.${reasons.length ? ` Not sent: ${reasons.join(" ")}` : ""}`
            : "Marked as sent. Email and text are both off in Settings.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't send.");
    } finally {
      setBusy("");
    }
  }

  async function markWon() {
    if (!estimate) return;
    if (dirty && !(await save())) return;
    const ok = await confirmAction("Mark as won?", `This approves ${estimate.number}, creates the job and moves it to Won on the pipeline. You can undo it from the web app.`, "Mark won");
    if (!ok) return;
    setBusy("won");
    setError("");
    try {
      const wonResult = await api<{ jobId?: string | null }>(`/estimates/${estimate.id}/won`, { method: "POST" });
      await load();
      setNotice("Won. The job was created.");
      if (canSchedule && wonResult.jobId) setJustWonJobId(wonResult.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't mark it won.");
    } finally {
      setBusy("");
    }
  }

  async function optionChange(body: Record<string, unknown>, message: string, nextIndex: number) {
    if (!estimate) return;
    if (dirty && !(await save())) return;
    setBusy("option");
    setError("");
    try {
      const data = await api<{ estimate: Estimate }>(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify(body) });
      const index = Math.min(nextIndex, data.estimate.options.length - 1);
      setOptionIndex(index);
      adopt(data.estimate, index);
      setNotice(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    } finally {
      setBusy("");
    }
  }

  if (!estimate) {
    return (
      <KeyboardScrollView contentContainerStyle={ui.pad}>
        <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
        <Text style={error ? ui.error : ui.meta}>{error || "Loading…"}</Text>
      </KeyboardScrollView>
    );
  }

  const customer = estimate.customer;
  const won = Boolean(estimate.jobId);
  const approved = estimate.status === "customer_approved" || estimate.status === "pro_approved";
  const option = estimate.options[optionIndex] ?? estimate.options[0];
  if (measuring) {
    return (
      <MeasureScreen
        estimateId={estimate.id}
        address={customer ? addressLine(customer) : ""}
        optionId={option?.id ?? null}
        lines={lines}
        onBack={() => setMeasuring(false)}
        onApplied={(message) => { setMeasuring(false); void load().then(() => setNotice(message)); }}
      />
    );
  }
  if (onSite) {
    return (
      <OnSiteMeasureScreen
        estimateId={estimate.id}
        onBack={() => setOnSite(false)}
        onSaved={(message) => { setOnSite(false); void load().then(() => setNotice(message)); }}
      />
    );
  }
  // Live totals from the lines on screen (saved or not), using the same rule as the server and the web:
  // percent of the subtotal up to the cap, or a flat amount; tax on the amount after the discount.
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const liveSubtotal = round2(linesSubtotal(lines));
  const percentOff = estimate.discountPercent ?? null;
  const rawDiscount = percentOff && percentOff > 0
    ? Math.min(round2(liveSubtotal * (percentOff / 100)), estimate.discountCap && estimate.discountCap > 0 ? round2(estimate.discountCap) : Number.POSITIVE_INFINITY)
    : round2(Math.max(Number(estimate.discountFlatAmount ?? estimate.discountAmount) || 0, 0));
  const liveDiscount = round2(Math.min(Math.max(rawDiscount, 0), Math.max(liveSubtotal, 0)));
  const liveTax = round2((liveSubtotal - liveDiscount) * ((Number(estimate.taxRate) || 0) / 100));
  const liveTotal = round2(liveSubtotal - liveDiscount + liveTax);
  const liveDeposit = estimate.depositPercent != null ? round2(Math.max(liveTotal, 0) * (estimate.depositPercent / 100)) : round2(Number(estimate.depositAmount) || 0);
  const live = { subtotal: liveSubtotal, discount: liveDiscount, tax: liveTax, total: liveTotal, deposit: liveDeposit };
  // Prices hidden for this person: line items are read-only (the API refuses price edits too).
  const editLines = !won && canSeePrices && canEditJobs;
  const filtered = book.filter((item) => !bookQ.trim() || item.name.toLowerCase().includes(bookQ.trim().toLowerCase()));

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <Text style={ui.meta}>{estimate.number}</Text>
      <Text style={ui.title}>{customerName(customer)}</Text>
      <View style={ui.pill}><Text style={ui.pillText}>{won ? "Won · job created" : ESTIMATE_STATUS_LABEL[estimate.status] ?? estimate.status}</Text></View>
      {won && canSchedule && estimate.jobId ? (
        <View style={[ui.card, { marginTop: 10 }]} testID="won-schedule-offer">
          <Text style={ui.cardTitle}>{justWonJobId ? "Won. Want to schedule the job now?" : "Job created from this estimate"}</Text>
          <Text style={ui.hint}>Pick the day, time and crew. It shows on Schedule and Dispatch.</Text>
          <View style={[ui.row, { marginTop: 8 }]}>
            <Pressable style={[ui.primary, { flex: 1, marginTop: 0 }]} onPress={() => setScheduleJobId(estimate.jobId)} testID="won-schedule-job">
              <Text style={ui.primaryText}>Schedule job</Text>
            </Pressable>
            {justWonJobId ? (
              <Pressable style={[ui.secondaryFit, { marginTop: 0, paddingHorizontal: 16 }]} onPress={() => setJustWonJobId(null)} testID="won-schedule-later">
                <Text style={ui.secondaryText}>Later</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      {!won ? (
        <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]} testID="estimate-expiration">
          {isEstimateExpired(estimate, todayKey) ? <View style={[ui.pill, { marginTop: 0, backgroundColor: "#fde8e8" }]} testID="estimate-expired"><Text style={[ui.pillText, { color: "#c81e1e" }]}>Expired</Text></View> : null}
          <Text style={ui.meta}>
            {estimate.expirationDate ? `Expires ${new Date(`${estimate.expirationDate.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}` : "No expiration"}
          </Text>
          {(canEditJobs ? [["30 days", 30], ["90 days", 90], ["No expiration", null]] as [string, number | null][] : []).map(([label, days]) => (
            <Pressable key={label} accessibilityRole="button" disabled={busy === "expiration"} onPress={() => void setExpiration(days)} testID={`estimate-expire-${days ?? "none"}`} style={{ borderWidth: 1, borderColor: "#d5dce6", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={ui.hint}>{label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {estimate.summary ? <Text style={[ui.body, { marginTop: 8 }]}>{estimate.summary}</Text> : null}

      {customer && (addressLine(customer) || customer.phone || customer.email) ? (
        <View style={ui.card}>
          {addressLine(customer) ? (
            <Pressable onPress={() => void Linking.openURL(`https://maps.apple.com/?q=${encodeURIComponent(addressLine(customer))}`)}>
              <Text style={ui.body}>{addressLine(customer)}</Text>
            </Pressable>
          ) : null}
          {addressLine(customer) ? <HousePhoto estimateId={estimateId} address={addressLine(customer)} /> : null}
          <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]}>
            {customer.phone ? <Pressable onPress={() => void Linking.openURL(`tel:${customer.phone}`)}><Text style={ui.link}>Call</Text></Pressable> : null}
            {customer.phone && onMessage && customer.id ? <Pressable onPress={() => onMessage(customer.id)} testID="estimate-message"><Text style={ui.link}>  Message</Text></Pressable> : customer.phone && !customer.smsOptedOut ? <Pressable onPress={() => void Linking.openURL(`sms:${customer.phone}`)}><Text style={ui.link}>  Text</Text></Pressable> : null}
            {customer.email ? <Pressable onPress={() => void Linking.openURL(`mailto:${customer.email}`)}><Text style={ui.link}>  Email</Text></Pressable> : null}
          </View>
        </View>
      ) : null}

      {estimate.options.length > 1 || (canSeePrices && !won) ? (
        <>
          <Text style={ui.section}>Options</Text>
          <View style={[ui.row, { marginTop: 6, flexWrap: "wrap" }]}>
            {estimate.options.map((option, index) => (
              <Pressable key={option.id} testID={`option-${index}`} onPress={() => { if (dirtyRef.current) { void save().then((ok) => { if (!ok) return; setOptionIndex(index); optionIdRef.current = null; adopt(estimateRef.current ?? estimate, index, { lines: true }); }); return; } setOptionIndex(index); optionIdRef.current = null; adopt(estimate, index, { lines: true }); }} style={[ui.secondaryFit, { marginTop: 0, paddingHorizontal: 14 }, index === optionIndex && { borderColor: "#ff7a1a" }]}>
                <Text style={ui.secondaryText}>{option.name}{canSeePrices && option.totals ? ` · ${formatMoney(option.totals.total)}` : ""}{estimate.chosenOptionId === option.id && estimate.options.length > 1 && (estimate.status === "customer_approved" || won) ? " ✓" : ""}</Text>
              </Pressable>
            ))}
            {canSeePrices && canEditJobs && !won && !approved ? (
              <Pressable testID="option-add" disabled={Boolean(busy)} onPress={() => void optionChange({ addOption: true }, "Option added.", estimate.options.length)} style={[ui.secondaryFit, { marginTop: 0, paddingHorizontal: 14 }]}>
                <Text style={ui.secondaryText}>+ Option</Text>
              </Pressable>
            ) : null}
          </View>
          {canSeePrices && canEditJobs && !won && !approved && estimate.options[optionIndex] ? (
            renaming !== null ? (
              <View style={[ui.row, { marginTop: 6 }]}>
                <TextInput testID="option-name" style={[ui.input, { flex: 1, marginTop: 0 }]} value={renaming} onChangeText={setRenaming} />
                <Pressable testID="option-rename-save" onPress={() => void optionChange({ renameOption: { id: estimate.options[optionIndex]!.id, name: renaming } }, "Option renamed.", optionIndex).then(() => setRenaming(null))}><Text style={ui.link}>Save</Text></Pressable>
                <Pressable onPress={() => setRenaming(null)}><Text style={ui.link}>  Cancel</Text></Pressable>
              </View>
            ) : (
              <View style={[ui.row, { marginTop: 6 }]}>
                <Pressable testID="option-rename" onPress={() => setRenaming(estimate.options[optionIndex]!.name)}><Text style={ui.link}>Rename option</Text></Pressable>
                {estimate.options.length > 1 ? (
                  <Pressable testID="option-remove" onPress={() => void (async () => { if (await confirmAction("Remove option?", `${estimate.options[optionIndex]!.name} and its line items come off this estimate.`, "Remove")) await optionChange({ removeOptionId: estimate.options[optionIndex]!.id }, "Option removed.", 0); })()}><Text style={ui.link}>   Remove option</Text></Pressable>
                ) : null}
              </View>
            )
          ) : null}
          {estimate.options.length > 1 ? <Text style={ui.hint}>The customer picks one option when they approve. Totals below are for the option you're viewing.</Text> : null}
        </>
      ) : null}

      {editLines && featureOn("voiceToEstimate") ? <WalkAndTalkCard estimateId={estimate.id} onApplied={() => { void load(); setNotice("Walk & Talk lines and notes are on this estimate. Nothing was sent."); }} /> : null}
      <Text style={ui.section}>Line items</Text>
      {lines.length === 0 ? <Text style={ui.meta}>No line items yet.</Text> : null}
      {lines.map((line, index) => (
        <View key={`${line.id ?? "new"}-${index}`} style={ui.card}>
          <View style={ui.between}>
            <Text style={[ui.cardTitle, { flex: 1 }]}>{line.name}</Text>
            {editLines ? <Pressable onPress={() => { setLines((current) => current.filter((_, i) => i !== index)); markDirty(); }}><Text style={ui.link}>Remove</Text></Pressable> : null}
          </View>
          <View style={[ui.row, { marginTop: 6 }]}>
            <View style={{ flex: 1 }}>
              <Text style={ui.hint}>Qty{line.unit ? ` (${line.unit})` : ""}</Text>
              <TextInput style={ui.input} editable={editLines} keyboardType="decimal-pad" value={String(line.qty)} onChangeText={(text) => updateLine(index, { qty: Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
            </View>
            {canSeePrices ? <><View style={{ flex: 1 }}>
              <Text style={ui.hint}>Price each</Text>
              <TextInput style={ui.input} editable={editLines} keyboardType="decimal-pad" value={String(line.unitPrice)} onChangeText={(text) => updateLine(index, { unitPrice: Number(text.replace(/[^0-9.]/g, "")) || 0 })} />
            </View>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text style={ui.hint}>Total</Text>
              <Text style={[ui.money, { marginTop: 16 }]}>{formatMoney((Number(line.qty) || 0) * (Number(line.unitPrice) || 0))}</Text>
            </View></> : null}
          </View>
          {!openLines.has(index) && !editLines && !(line.description || line.color || line.notes) ? null : openLines.has(index) ? (
            <>
              <LineItemFields
                testID={`line-${index}`}
                description={line.description ?? ""}
                color={line.color ?? ""}
                notes={line.notes ?? ""}
                editable={editLines}
                onChange={(patch) => updateLine(index, patch)}
              />
              <Pressable onPress={() => setOpenLines((current) => { const next = new Set(current); next.delete(index); return next; })} testID={`line-${index}-hide`}><Text style={ui.link}>Hide details</Text></Pressable>
            </>
          ) : (
            <Pressable onPress={() => setOpenLines((current) => new Set(current).add(index))} testID={`line-${index}-edit`} accessibilityRole="button">
              {line.color || line.notes || line.description ? (
                <View style={{ marginTop: 6 }}>
                  {line.description ? <Text style={ui.hint}>{line.description}</Text> : null}
                  {line.color ? <Text style={ui.hint}>Color: {line.color}</Text> : null}
                  {line.notes ? <Text style={ui.hint}>Notes: {line.notes}</Text> : null}
                </View>
              ) : null}
              <Text style={[ui.link, { marginTop: 6 }]}>{editLines ? "Edit details (description, color, notes)" : "Show details"}</Text>
            </Pressable>
          )}
        </View>
      ))}

      {!canSeePrices && !won ? <Text style={ui.hint}>Prices are turned off for your account, so line items are view-only.</Text> : null}
      {editLines ? (
        picker ? (
          <View style={ui.card}>
            <View style={ui.between}>
              <Text style={ui.cardTitle}>Price book</Text>
              <Pressable onPress={() => setPicker(false)}><Text style={ui.link}>Close</Text></Pressable>
            </View>
            <TextInput style={ui.input} placeholder="Search services and materials" value={bookQ} onChangeText={setBookQ} autoCapitalize="none" />
            {filtered.slice(0, 40).map((item) => (
              <Pressable key={item.id} onPress={() => addItem(item)} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#d5dce6" }}>
                <View style={ui.between}>
                  <Text style={[ui.body, { flex: 1 }]}>{item.name}</Text>
                  <Text style={ui.money}>{formatMoney(item.unitPrice)}{item.unit ? ` / ${item.unit}` : ""}</Text>
                </View>
              </Pressable>
            ))}
            {book.length && !filtered.length ? <Text style={ui.meta}>Nothing matches.</Text> : null}
          </View>
        ) : (
          <>
            <Pressable style={ui.secondary} onPress={() => void openPicker()} testID="add-line">
              <Text style={ui.secondaryText}>+ Add from price book</Text>
            </Pressable>
            {!approved && featureOn("satelliteArMeasuring") ? (
              <>
                <Pressable style={ui.secondary} onPress={() => { if (dirtyRef.current) { void save().then((ok) => { if (ok) setMeasuring(true); }); return; } setMeasuring(true); }} testID="open-measure">
                  <Text style={ui.secondaryText}>Measure from satellite</Text>
                </Pressable>
                <Pressable style={ui.secondary} onPress={() => { if (dirtyRef.current) { void save().then((ok) => { if (ok) setOnSite(true); }); return; } setOnSite(true); }} testID="open-onsite-measure">
                  <Text style={ui.secondaryText}>Measure on site / walk-around</Text>
                </Pressable>
                <Pressable style={ui.secondary} onPress={() => void api<{ share: { url: string } }>("/measure-shares", { method: "POST", body: JSON.stringify({ estimateId: estimate.id }) }).then((data) => setNotice(`Self-measure link: ${data.share.url}`)).catch((err: Error) => setError(err.message))} testID="create-self-measure">
                  <Text style={ui.secondaryText}>Homeowner self-measure link</Text>
                </Pressable>
              </>
            ) : null}
          </>
        )
      ) : null}

      {canSeePrices ? <View style={ui.card} testID="estimate-totals">
        <View style={ui.between}><Text style={ui.body}>Subtotal</Text><Text style={ui.body} testID="estimate-subtotal">{formatMoney(live.subtotal)}</Text></View>
        {live.discount ? <View style={ui.between}><Text style={ui.body}>{estimate.discountName || "Discount"}</Text><Text style={ui.body} testID="estimate-discount">-{formatMoney(live.discount)}</Text></View> : null}
        {live.tax ? <View style={ui.between}><Text style={ui.body}>Tax</Text><Text style={ui.body}>{formatMoney(live.tax)}</Text></View> : null}
        <View style={[ui.between, { marginTop: 6 }]}><Text style={ui.cardTitle}>Total</Text><Text style={ui.money} testID="estimate-total">{formatMoney(live.total)}</Text></View>
        {live.deposit ? <Text style={ui.hint}>Deposit due on approval: {formatMoney(live.deposit)}</Text> : null}
        {estimate.payments ? (
          <Text style={ui.hint}>Deposit paid {formatMoney(estimate.payments.deposit.paid)} of {formatMoney(estimate.payments.deposit.amount)}. Balance {formatMoney(estimate.payments.deposit.balance)}.</Text>
        ) : null}
      </View> : null}

      {canSeePrices && estimate.payments && estimate.payments.deposit.amount > 0 ? (
        <>
          <Text style={ui.section}>Deposit</Text>
          {estimate.payments.deposit.balance > 0 ? (
            <>
              <View style={[ui.row, { marginTop: 6 }]}>
                {(["cash", "check", "other"] as const).map((key) => (
                  <Pressable key={key} testID={`deposit-method-${key}`} onPress={() => setDepositMethod(key)} style={[ui.secondary, depositMethod === key && { borderColor: "#ff7a1a" }]}>
                    <Text style={ui.secondaryText}>{key === "other" ? "Other" : key === "check" ? "Check" : "Cash"}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={ui.label}>Amount</Text>
              <TextInput testID="deposit-amount" style={ui.input} keyboardType="decimal-pad" value={depositAmount} onChangeText={setDepositAmount} />
              {depositMethod === "check" ? <TextInput style={ui.input} placeholder="Check number" value={depositCheck} onChangeText={setDepositCheck} /> : null}
              <Pressable
                testID="deposit-record"
                style={[ui.primary, Boolean(busy) && ui.disabled]}
                disabled={Boolean(busy)}
                onPress={() => void (async () => {
                  const value = Math.round(Number(depositAmount.replace(/[^0-9.]/g, "")) * 100) / 100;
                  if (!Number.isFinite(value) || value <= 0) return setError("Enter an amount above $0.");
                  if (!(await confirmAction("Record deposit?", `${depositMethod} ${formatMoney(value)} on ${estimate.number}.`, "Record"))) return;
                  setBusy("deposit");
                  setError("");
                  try {
                    const data = await api<{ estimate: Estimate; receipt?: ReceiptPreview }>(`/estimates/${estimate.id}/payments`, { method: "POST", body: JSON.stringify({ method: depositMethod, amount: value, checkNumber: depositMethod === "check" ? depositCheck : undefined }) });
                    adopt(data.estimate);
                    setNotice(`Deposit ${formatMoney(value)} recorded.`);
                    if (data.receipt) setReceipt(data.receipt);
                    setDepositCheck("");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "The deposit wasn't recorded.");
                  } finally {
                    setBusy("");
                  }
                })()}
              >
                <Text style={ui.primaryText}>{busy === "deposit" ? "Recording…" : "Record deposit"}</Text>
              </Pressable>
            </>
          ) : <Text style={ui.meta}>Deposit paid in full.</Text>}
          {estimate.payments.history.map((payment) => (
            <View key={payment.id} style={[ui.between, { paddingVertical: 8 }]}>
              <View style={{ flex: 1 }}>
                <Text style={ui.body}>{payment.methodLabel ?? "Payment"} · {formatMoney(payment.amount)}</Text>
                <Pressable testID={`deposit-receipt-${payment.id}`} onPress={() => void loadReceipt(payment.id).then(setReceipt).catch((err) => setError(err instanceof Error ? err.message : "The receipt didn't load."))}>
                  <Text style={ui.link}>{payment.receiptSentAt ? "Resend receipt" : "Send receipt"}</Text>
                </Pressable>
              </View>
            </View>
          ))}
          {receipt ? <SendReceiptCard preview={receipt} onClose={() => setReceipt(null)} onSent={(message) => { setNotice(message); void load(); }} onError={setError} /> : null}
        </>
      ) : null}

      {canSeePrices ? (
        <EstimatePricing
          estimate={estimate}
          locked={won || approved || !canEditJobs}
          canSeeCosts={canSeeCosts}
          onChanged={(next, message) => { adopt(next); setNotice(message); setError(""); }}
          onError={(message) => { setError(message); setNotice(""); }}
        />
      ) : null}

      {featureOn("aiFloorVisualizer") ? <FloorVisualizerCard estimateId={estimateId} /> : null}
      <PhotoSection target={{ kind: "estimate", id: estimateId }} onQueued={onQueued} />
      <EstimateChecklistCard estimateId={estimateId} />

      {error ? <Text style={ui.error}>{error}</Text> : null}
      {notice ? <Text style={ui.notice}>{notice}</Text> : null}

      {!won ? (
        <>
          {dirty || saveState === "saving" ? (
            <Text style={ui.hint} testID="autosave-status">{saveState === "saving" ? "Saving changes…" : saveState === "error" ? "Changes aren't saved yet. Check your connection." : "Changes save automatically."}</Text>
          ) : saveState === "saved" ? (
            <Text style={ui.hint} testID="autosave-status">All changes saved.</Text>
          ) : null}
          {estimate.options.length > 1 ? (
            <View style={{ marginBottom: 8 }} testID="can-approve">
              <Text style={ui.label}>Customer can approve</Text>
              <View style={[ui.row, { gap: 6, marginTop: 6 }]}>
                {([["one", "One option"], ["multiple", "Several options"]] as const).map(([value, label]) => {
                  const on = (estimate.customerCanApprove === "multiple" ? "multiple" : "one") === value;
                  return (
                    <Pressable key={value} disabled={Boolean(busy) || !canEditJobs} style={on ? ui.chipOn : ui.chip} testID={`can-approve-${value}`} onPress={() => void api<{ estimate: Estimate }>(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ customerCanApprove: value }) }).then((data) => adopt(data.estimate, optionIndex, { lines: false })).catch((err) => setError(err instanceof Error ? err.message : "Didn't save."))}>
                      <Text style={on ? ui.chipOnText : ui.chipText}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
          <View style={[ui.row, { gap: 6, marginBottom: 8 }]} testID="send-by">
            <Text style={ui.label}>Send by</Text>
            {(["email", "text"] as const).map((key) => (
              <Pressable key={key} style={sendBy[key] ? ui.chipOn : ui.chip} testID={`send-by-${key}`} onPress={() => setSendBy((prev) => ({ ...prev, [key]: !prev[key] }))}>
                <Text style={sendBy[key] ? ui.chipOnText : ui.chipText}>{key === "email" ? "Email" : "Text"}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable style={[ui.primary, (busy || lines.length === 0) && ui.disabled]} disabled={Boolean(busy) || lines.length === 0} onPress={() => void send()} testID="send-estimate">
            <Text style={ui.primaryText}>{busy === "send" ? "Sending…" : estimate.status === "awaiting_approval" ? "Send again" : "Send to customer"}</Text>
          </Pressable>
          <Pressable style={[ui.secondary, (busy || lines.length === 0) && ui.disabled]} disabled={Boolean(busy) || lines.length === 0} onPress={() => void markWon()} testID="mark-won">
            <Text style={ui.secondaryText}>{busy === "won" ? "Working…" : "Mark as won job"}</Text>
          </Pressable>
          {lines.length ? <ShowCustomerCard estimateId={estimate.id} /> : null}
          {lines.length && !approved ? <ApproveInPersonCard estimateId={estimate.id} options={estimate.options} selectedIndex={optionIndex} onApproved={(message) => { setError(""); void load().then(() => setNotice(message)); }} onError={setError} /> : null}
          <AttachmentsCard kind="estimate" ownerId={estimate.id} />
          <TemplatesCard estimateId={estimate.id} locked={estimate.status === "customer_approved" || estimate.status === "pro_approved"} onApplied={() => void load()} />
          <Text style={ui.hint}>Terms and conditions are edited on the web app.</Text>
        </>
      ) : null}
      {scheduleJobId ? (
        <ScheduleJobSheet
          jobId={scheduleJobId}
          jobLabel={`${estimate.number} · ${customerName(estimate.customer)}`}
          scheduledStart={null}
          scheduledEnd={null}
          onClose={() => setScheduleJobId(null)}
          onSaved={(message) => { setScheduleJobId(null); setJustWonJobId(null); setNotice(message); }}
        />
      ) : null}
    </KeyboardScrollView>
  );
}
