import { stampLocation } from "../gps";
import { JobFieldsCard } from "../office/Round2Cards";
import { JobExtrasCard } from "../office/JobExtras";
import { AttachmentsCard } from "../office/Attachments";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { HousePhoto } from "../office/HousePhoto";
import { BalanceLinkCard } from "../office/BalanceLink";
import { VisitsCard } from "../office/Visits";
import { ReceiptCard } from "../office/ReceiptCard";
import { AddonEstimateButton, AddressesCard, JobTagsCard } from "../office/P2Cards";
import { ScheduleJobSheet } from "../office/ScheduleJobSheet";
import { PhotoSection } from "../office/Photos";
import { FloorVisualizerCard } from "../office/FloorVisualizer";
import { JobMarketingCard } from "../office/JobMarketing";
import { checklistStatus, formatTimeInZone, JOB_STATUS_LABEL, jobProgressSteps, photoCompleteness, type JobStatus, displayPhone } from "@serviceprolink/shared";
import { JobProgress } from "../office/JobProgress";
import { useEffect, useState } from "react";
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { api, localCacheWriter, ApiError, companyTimeZone } from "../api";
import { confirmAction } from "../office/ui";
import { JobProfitCard } from "./JobProfit";
import { WalkAndTalkCard } from "../office/WalkAndTalk";
import { ActivityCard, LineItemsCard, PaymentHistoryCard, type JobEvent, type JobNote } from "../office/JobSections";
import { runOrQueue } from "../offline";
import { colors, fonts } from "../theme";
import { featureOn } from "../features";
import { ChangeOrdersCard } from "../office/ChangeOrders";
import { LightningCard } from "../office/LightningCard";


type OnMyWayPreview = { to: string | null; customerName: string; body: string; draft?: string; footer?: string; maxLength?: number; blocked: string | null; lastSentAt: string | null; lastSentBy: string | null };

type DetailJob = {
  id: string;
  number: string;
  status: JobStatus;
  scheduledStart: string | null;
  scheduledEnd?: string | null;
  crew?: { id: string; name: string } | null;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
  assigneeUserIds?: string[];
  assignees?: { id: string; name: string }[];
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  areaType: string | null;
  squareFootage: number | null;
  color: string | null;
  gateCode: string | null;
  salesNotes: string | null;
  customer: { id?: string; firstName: string; lastName: string; phone: string | null; smsOptedOut: boolean };
  checklist: { total: number; complete: number };
  // Owner switch "Techs must finish the checklist". Older servers don't send it (treated as required).
  checklistRequired?: boolean;
  timeEntries: { id: string; clockOut: string | null; userId: string }[];
  lastSync: { warning?: string; status: string; detail?: { warning?: string } | null } | null;
  lines?: { id: string; kind: string; name: string; description: string | null; color?: string | null; notes?: string | null; unit: string | null; qty: number; unit_price?: number; unitPrice?: number }[];
  events?: JobEvent[];
  notes?: JobNote[];
  photos?: { id: string; category: string }[];
  photoChecklist?: { warning: string | null };
};

export function JobDetailScreen({
  jobId,
  onBack,
  backLabel = "Jobs",
  onChecklist,
  onMessages,
  onInvoice,
  canSeeCosts = false,
  canSeePrices = false,
  canSeeContact = true,
  canText = true,
  onQueued,
  canSchedule = false,
  canEditJobs = true,
  onOpenEstimate,
}: {
  jobId: string;
  onBack: () => void;
  backLabel?: string;
  onChecklist: () => void;
  /** Omitted when "Chat with customers" is off for this person. */
  onMessages?: () => void;
  /** Invoice & payment: office with prices on, or a field tech on their own job with "Take payments and see prices". */
  onInvoice?: () => void;
  /** Job profit card: people who see costs (owner always). */
  canSeeCosts?: boolean;
  /** Line prices and subtotal on the job (HCP Line items). */
  canSeePrices?: boolean;
  canSeeContact?: boolean;
  /** "Chat with customers": the On my way text needs it; marking on my way without a text doesn't. */
  canText?: boolean;
  onQueued: () => void;
  /** Office / owner: show Schedule / Reschedule. */
  canSchedule?: boolean;
  /** "Add and edit jobs" switch (Dec 10 2026): off hides Schedule / Reschedule, which saves through PATCH /jobs/:id. */
  canEditJobs?: boolean;
  /** Office: open the add-on estimate just started for this job. */
  onOpenEstimate?: (estimateId: string) => void;
}) {
  const [job, setJob] = useState<DetailJob | null>(null);
  const [notifyOnFinish, setNotifyOnFinish] = useState(true);
  const [invoiceState, setInvoiceState] = useState<{ status: string; sentAt?: string | null } | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [omw, setOmw] = useState<OnMyWayPreview | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [omwBusy, setOmwBusy] = useState(false);
  const [omwText, setOmwText] = useState("");
  const [notice, setNotice] = useState("");
  // QA Dec 9 (R20): Start / Complete / Clock / Note results also show right under those buttons. The top message was
  // off screen when you tapped "Complete job" at the bottom, so a blocked Finish (required field) looked like nothing happened.
  const [actMsg, setActMsg] = useState<{ error: boolean; text: string } | null>(null);
  const [zone, setZone] = useState("America/Chicago");

  async function load() {
    const saveCache = await localCacheWriter();
    void companyTimeZone().then(setZone);
    try {
      const data = await api<{ job: DetailJob }>(`/jobs/${jobId}`);
      setJob(data.job);
      if (onInvoice) void api<{ invoice: { status: string; sentAt?: string | null } | null }>(`/jobs/${jobId}/invoice`).then((r) => setInvoiceState(r.invoice)).catch(() => undefined);
      await saveCache(`spl.cache.job.${jobId}`, JSON.stringify(data.job));
      setError("");
    } catch (err) {
      const cached = await AsyncStorage.getItem(`spl.cache.job.${jobId}`);
      if (cached) setJob(JSON.parse(cached) as DetailJob);
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Showing the last copy of this job." : err instanceof Error ? err.message : "Job didn't load.");
    }
  }

  useEffect(() => {
    void load();
  }, [jobId]);

  async function act(label: string, action: Parameters<typeof runOrQueue>[0], attempt: () => Promise<void>) {
    try {
      setActMsg(null);
      const result = await runOrQueue(action, attempt);
      setNotice(result === "queued" ? `${label} saved on this phone.` : `${label} saved.`);
      setActMsg({ error: false, text: result === "queued" ? `${label} saved on this phone.` : `${label} saved.` });
      if (result === "queued") onQueued();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
      setActMsg({ error: true, text: err instanceof Error ? err.message : "That didn't save." });
    }
  }

  /** "On my way": show exactly what the customer would get, then only send after an explicit yes. */
  async function openOnMyWay() {
    setError("");
    setNotice("");
    try {
      const data = await api<{ onMyWay: OnMyWayPreview }>(`/jobs/${jobId}/on-my-way`);
      setOmw(data.onMyWay);
      setOmwText(data.onMyWay.draft ?? data.onMyWay.body);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. On my way needs a connection." : err instanceof Error ? err.message : "Couldn't load the On my way text.");
    }
  }

  async function sendOnMyWay() {
    if (!omw) return;
    const text = omwText.trim();
    if (!text) {
      setError("Write the On my way text before sending.");
      return;
    }
    // The confirm shows exactly what goes out: the edited text plus the opt-out line the server adds.
    const outgoing = omw.footer ? `${text}\n\n${omw.footer}` : text;
    if (!(await confirmAction("Text the customer?", `To ${omw.customerName}${omw.to ? ` (${displayPhone(omw.to)})` : ""}:\n\n${outgoing}`, "Send text"))) return;
    setOmwBusy(true);
    try {
      await api(`/jobs/${jobId}/on-my-way`, { method: "POST", body: JSON.stringify({ confirm: true, body: text }) });
      void stampLocation("on_my_way", jobId);
      setOmw(null);
      setNotice("On my way sent.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The text didn't go out.");
    } finally {
      setOmwBusy(false);
    }
  }

  async function markOnMyWay() {
    setOmwBusy(true);
    try {
      await api(`/jobs/${jobId}/en-route`, { method: "POST" });
      void stampLocation("on_my_way", jobId);
      setOmw(null);
      setNotice("Marked on my way. No text sent.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setOmwBusy(false);
    }
  }

  if (!job) return <Text style={styles.pad}>{error || "Loading job…"}</Text>;
  const checklistInfo = checklistStatus({ required: job.checklistRequired !== false, complete: job.checklist.complete, total: job.checklist.total });
  const address = [job.address1, job.city, job.state, job.postalCode].filter(Boolean).join(", ");
  const openClock = job.timeEntries.some((entry) => !entry.clockOut);

  function navigate() {
    const query = encodeURIComponent(address);
    const url = Platform.OS === "ios" ? `maps:0,0?q=${query}` : `https://maps.google.com/?q=${query}`;
    void Linking.openURL(url);
  }

  return (
    <KeyboardScrollView contentContainerStyle={styles.pad}>
      <Pressable onPress={onBack}>
        <Text style={styles.back}>‹ {backLabel}</Text>
      </Pressable>
      <Text style={styles.kicker}>{job.scheduledStart ? formatTimeInZone(new Date(job.scheduledStart), zone) : "Unscheduled"} · {JOB_STATUS_LABEL[job.status]}</Text>
      {canSchedule && canEditJobs && job.status !== "complete" ? (
        <Pressable style={[styles.secondary, { alignSelf: "flex-start", marginTop: 8, paddingHorizontal: 16 }]} onPress={() => setScheduling(true)} testID="job-schedule">
          <Text style={styles.secondaryText}>{job.scheduledStart ? "Reschedule" : "Schedule"}</Text>
        </Pressable>
      ) : null}
      {job.scheduledStart && job.scheduledEnd ? (
        <Text style={styles.meta} testID="job-schedule-range">
          {formatTimeInZone(new Date(job.scheduledStart), zone)} – {formatTimeInZone(new Date(job.scheduledEnd), zone)}
          {job.crew?.name ? ` · Crew: ${job.crew.name}` : ""}{job.assignees?.length ? ` · ${job.assignees.map((person) => person.name).join(", ")}` : job.assigneeName ? ` · ${job.assigneeName}` : ""}
        </Text>
      ) : null}
      <Text style={styles.title}>
        {job.customer.firstName} {job.customer.lastName}
      </Text>
      <Text style={styles.meta}>{job.number}</Text>
      <JobProgress steps={jobProgressSteps(job, invoiceState, Boolean(onInvoice))} />
      <LightningCard jobId={jobId} />
      <VisitsCard jobId={jobId} />
      {canSchedule ? <JobExtrasCard jobId={jobId} hasSchedule={Boolean(job.scheduledStart)} scheduledStart={job.scheduledStart} arrivalStart={(job as { arrivalStart?: string | null }).arrivalStart ?? null} arrivalEnd={(job as { arrivalEnd?: string | null }).arrivalEnd ?? null} onChanged={(message) => { setNotice(message); void load(); }} onError={setError} /> : null}
      <JobFieldsCard jobId={jobId} />
      <AttachmentsCard kind="job" ownerId={jobId} />
      <ReceiptCard jobId={jobId} />
      {canSchedule ? <JobTagsCard jobId={jobId} tags={(job as { tags?: string[] }).tags ?? []} /> : null}
      {canSchedule && onOpenEstimate ? <AddonEstimateButton jobId={jobId} onOpenEstimate={onOpenEstimate} /> : null}
      {canSchedule && onOpenEstimate && featureOn("voiceToEstimate") ? <WalkAndTalkCard jobId={jobId} onApplied={onOpenEstimate} /> : null}
      {canSchedule && job.customer.id ? <AddressesCard customerId={job.customer.id} jobId={jobId} onUsed={() => void load()} /> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      <Text style={styles.address}>{address || "No address yet"}</Text>
      {address ? <HousePhoto address={address} /> : null}
      <Pressable style={styles.primary} onPress={navigate} disabled={!address}>
        <Text style={styles.primaryText}>Navigate</Text>
      </Pressable>
      <View style={styles.row}>
        {canSeeContact ? (<Pressable
          style={styles.secondary}
          onPress={() =>
            Alert.alert(
              "Call through the business line",
              "Place the call in the LeadConnector app so the customer sees your company's business number, not your cell. This build does not dial from the phone.",
            )
          }
        >
          <Text style={styles.secondaryText}>Call</Text>
        </Pressable>) : null}
        {onMessages ? (
          <Pressable style={styles.secondary} onPress={onMessages}>
            <Text style={styles.secondaryText}>{job.customer.smsOptedOut ? "Opted out" : "Text"}</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.card}>
        <Text style={styles.cardLabel}>Gate code</Text>
        {job.gateCode ? <Text style={styles.gate}>{job.gateCode}</Text> : <Text style={styles.noGate}>No gate code on file</Text>}
        <Text style={styles.meta}>
          {job.areaType?.replaceAll("_", " ") || "Floor"}
          {job.squareFootage ? ` · ${job.squareFootage} sq ft` : ""}
          {job.color ? ` · ${job.color}` : ""}
        </Text>
        {job.salesNotes ? <Text style={styles.notes}>{job.salesNotes}</Text> : null}
      </View>
      <Pressable style={styles.primary} onPress={onChecklist}>
        <Text style={styles.primaryText}>
          Checklist{checklistInfo.buttonSuffix} {job.checklist.complete}/{job.checklist.total}
        </Text>
      </Pressable>
      <LineItemsCard lines={job.lines} canSeePrices={canSeePrices} jobId={job.id} canEdit={canSeePrices} onSaved={() => void load()} />
      {featureOn("changeOrders") ? <ChangeOrdersCard jobId={jobId} onChanged={() => void load()} /> : null}
      {featureOn("aiFloorVisualizer") ? <FloorVisualizerCard jobId={jobId} /> : null}
      <PhotoSection target={{ kind: "job", id: jobId }} onQueued={onQueued} />
      {featureOn("beforeAfterMarketing") ? (() => {
        const warning = job.photoChecklist?.warning ?? photoCompleteness((job.photos ?? []).map((photo) => photo.category)).warning;
        return warning && job.status !== "complete" ? <Text style={[styles.notice, { marginTop: 8 }]} testID="photo-complete-warning">{warning}</Text> : null;
      })() : null}
      {canSeeCosts ? <JobProfitCard jobId={jobId} /> : null}
      {onInvoice && canSchedule && job.status === "complete" && invoiceState?.status !== "paid" && !invoiceState?.sentAt ? (
        <BalanceLinkCard jobId={jobId} onSent={() => void api<{ invoice: { status: string; sentAt?: string | null } | null }>(`/jobs/${jobId}/invoice`).then((r) => setInvoiceState(r.invoice)).catch(() => undefined)} />
      ) : null}
      {onInvoice ? <PaymentHistoryCard jobId={jobId} zone={zone} /> : null}
      {onInvoice ? (
        <Pressable style={styles.secondary} onPress={onInvoice} testID="job-invoice" accessibilityRole="button">
          <Text style={styles.secondaryText}>Invoice & payment</Text>
        </Pressable>
      ) : null}
      {job.status === "scheduled" || job.status === "needs_attention" ? (
        omw ? (
          <View style={styles.card} testID="omw-preview">
            <Text style={styles.cardLabel}>On my way text</Text>
            {canText ? (
              <>
                <TextInput testID="omw-text" style={[styles.input, { minHeight: 110, textAlignVertical: "top" }]} multiline value={omwText} maxLength={omw.maxLength ?? 480} onChangeText={setOmwText} />
                <Text style={styles.hint}>{omw.footer ? `"${omw.footer}" is added at the end. ` : ""}{omwText.trim().length}/{omw.maxLength ?? 480}</Text>
              </>
            ) : (
              <Text style={styles.notes}>{omw.body}</Text>
            )}
            <Text style={styles.hint}>{omw.to ? `To ${omw.customerName} · ${displayPhone(omw.to)}` : `To ${omw.customerName}`}{omw.lastSentAt ? ` · last sent ${formatTimeInZone(new Date(omw.lastSentAt), zone)}${omw.lastSentBy ? ` by ${omw.lastSentBy}` : ""}` : ""}</Text>
            {omw.blocked ? <Text style={styles.error}>{omw.blocked}</Text> : null}
            {canText && !omw.blocked ? (
              <Pressable style={[styles.primary, omwBusy && { opacity: 0.5 }]} disabled={omwBusy} onPress={() => void sendOnMyWay()} testID="omw-send">
                <Text style={styles.primaryText}>Send text and mark on my way</Text>
              </Pressable>
            ) : null}
            <View style={styles.row}>
              <Pressable style={[styles.secondary, omwBusy && { opacity: 0.5 }]} disabled={omwBusy} onPress={() => void markOnMyWay()} testID="omw-mark">
                <Text style={styles.secondaryText}>Mark on my way, no text</Text>
              </Pressable>
              <Pressable style={styles.secondary} onPress={() => setOmw(null)}>
                <Text style={styles.secondaryText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable style={styles.primary} onPress={() => void openOnMyWay()} testID="omw-open">
            <Text style={styles.primaryText}>On my way</Text>
          </Pressable>
        )
      ) : null}
      {job.status === "en_route" || job.status === "scheduled" ? (
        <View style={styles.card} testID="live-track-card">
          <Text style={styles.cardLabel}>Live tracking</Text>
          <Text style={styles.hint}>Share a private arrival link. It expires when you mark Arrived.</Text>
          <Pressable style={styles.secondary} onPress={() => void api<{ tracking: { url: string } }>(`/jobs/${jobId}/tracking/start`, { method: "POST", body: JSON.stringify({ etaMinutes: 20 }) }).then((data) => { setNotice(`Tracking link: ${data.tracking.url}`); }).catch((err) => setError(err instanceof Error ? err.message : "Tracking didn't start."))}>
            <Text style={styles.secondaryText}>Start / copy tracking link</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => void api(`/jobs/${jobId}/tracking/status`, { method: "POST", body: JSON.stringify({ status: "arrived" }) }).then(() => { setNotice("Marked arrived. Tracking link expired."); void load(); }).catch((err) => setError(err instanceof Error ? err.message : "Couldn't mark arrived."))}>
            <Text style={styles.secondaryText}>Arrived</Text>
          </Pressable>
        </View>
      ) : null}
      {job.status !== "in_progress" && job.status !== "complete" ? (
        <Pressable style={styles.primary} onPress={() => { void stampLocation("job_start", jobId); void act("Start", { kind: "start_job", jobId }, () => api(`/jobs/${jobId}/start`, { method: "POST" }).then(() => undefined)); }}>
          <Text style={styles.primaryText}>Start job</Text>
        </Pressable>
      ) : null}
      {job.status === "in_progress" ? (
        <>
          {checklistInfo.softNote ? <Text style={[styles.meta, { marginTop: 8 }]} testID="checklist-soft-note">{checklistInfo.softNote}</Text> : null}
          {/* Gap 20: same "Notify customer" choice HCP has on Finish. Off = no "job complete" text. */}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8 }} testID="notify-on-finish">
            <Text style={{ flex: 1, color: "#334" }}>Text the customer that the job is done</Text>
            <Switch value={notifyOnFinish} onValueChange={setNotifyOnFinish} testID="notify-on-finish-switch" />
          </View>
          <Pressable style={styles.primary} testID="complete-job" onPress={() => {
            const warning = job.photoChecklist?.warning ?? photoCompleteness((job.photos ?? []).map((photo) => photo.category)).warning;
            const finish = () => { void stampLocation("job_finish", jobId); void act("Complete", { kind: "complete_job", jobId, ...(notifyOnFinish ? {} : { notifyCustomer: false }) }, () => api(`/jobs/${jobId}/complete`, { method: "POST", body: JSON.stringify(notifyOnFinish ? {} : { notifyCustomer: false }) }).then(() => undefined)); };
            if (warning) Alert.alert("Photos still missing", `${warning} Finish anyway?`, [{ text: "Keep working", style: "cancel" }, { text: "Finish job", onPress: finish }]);
            else finish();
          }}>
            <Text style={styles.primaryText}>Complete job</Text>
          </Pressable>
        </>
      ) : null}
      {featureOn("beforeAfterMarketing") && (job.status === "complete" || job.status === "in_progress") ? <JobMarketingCard jobId={jobId} /> : null}
      {job.lastSync?.detail?.warning ? <Text style={styles.notice}>{job.lastSync.detail.warning}</Text> : null}
      {actMsg ? <Text style={actMsg.error ? styles.error : styles.notice} testID="job-action-message">{actMsg.text}</Text> : null}
      <Pressable
        style={styles.secondary}
        onPress={() =>
          void act(openClock ? "Clock out" : "Clock in", { kind: "clock", jobId, direction: openClock ? "out" : "in" }, () =>
            api(`/jobs/${jobId}/time`, { method: "POST", body: JSON.stringify({ direction: openClock ? "out" : "in" }) }).then(() => undefined),
          )
        }
      >
        <Text style={styles.secondaryText}>{openClock ? "Clock out" : "Clock in"}</Text>
      </Pressable>
      <TextInput style={styles.input} placeholder="Note for the office" value={note} onChangeText={setNote} />
      <Pressable style={styles.secondary} onPress={() => void act("Note", { kind: "note", jobId, body: note }, () => api(`/jobs/${jobId}/notes`, { method: "POST", body: JSON.stringify({ body: note }) }).then(() => setNote("")))}>
        <Text style={styles.secondaryText}>Save note</Text>
      </Pressable>
      <ActivityCard events={job.events} notes={job.notes} zone={zone} />
      {scheduling && job ? (
        <ScheduleJobSheet
          jobId={job.id}
          jobLabel={`${job.number} · ${job.customer.firstName} ${job.customer.lastName}`.trim()}
          scheduledStart={job.scheduledStart}
          scheduledEnd={job.scheduledEnd ?? null}
          assigneeUserId={job.assigneeUserId ?? null}
          assigneeUserIds={job.assigneeUserIds ?? (job.assignees ?? []).map((person) => person.id)}
          crewId={job.crew?.id ?? null}
          onClose={() => setScheduling(false)}
          onSaved={(message) => { setScheduling(false); setNotice(message); void load(); }}
        />
      ) : null}
    </KeyboardScrollView>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16, paddingBottom: 40 },
  back: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 16, marginBottom: 8, paddingVertical: 4 },
  kicker: { color: colors.muted, fontFamily: fonts.bold },
  title: { fontSize: 32, fontFamily: fonts.display, color: colors.ink },
  meta: { color: colors.muted, marginTop: 4, fontFamily: fonts.body },
  address: { marginTop: 12, fontSize: 16, color: colors.ink, fontFamily: fonts.body },
  primary: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 10 },
  primaryText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 16 },
  secondary: { borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, alignItems: "center", marginTop: 10, flex: 1 },
  secondaryText: { fontFamily: fonts.bold, color: colors.ink },
  row: { flexDirection: "row", gap: 8 },
  card: { marginTop: 14, backgroundColor: colors.panel, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.line },
  cardLabel: { marginTop: 16, fontSize: 12, fontFamily: fonts.bold, color: colors.muted, textTransform: "uppercase" },
  gate: { fontSize: 36, fontFamily: fonts.display, color: colors.ink },
  noGate: { fontSize: 16, color: colors.muted, marginTop: 4, fontFamily: fonts.body },
  notes: { marginTop: 8, color: colors.ink, fontFamily: fonts.body },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, marginTop: 8, fontFamily: fonts.body },
  error: { color: colors.attention, marginTop: 8, fontFamily: fonts.body },
  notice: { color: colors.complete, marginTop: 8, fontFamily: fonts.body },
  hint: { color: colors.muted, fontSize: 12, marginTop: 6, fontFamily: fonts.body },
});
