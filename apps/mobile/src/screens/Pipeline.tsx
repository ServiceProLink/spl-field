import { estimateBoardStage, formatMoney, jobBoardStage, pipelineMatches, PIPELINE_STAGES, WON_JOB_STAGE, type PipelineBoard } from "@serviceprolink/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Linking, Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { NewPipelineItemScreen, type PipelineCreateKind } from "./NewPipelineItem";
import { AiDraftEstimateScreen } from "./AiDraftEstimate";
import { api, ApiError } from "../api";
import { confirmAction, ui } from "../office/ui";
import { ScheduleJobSheet } from "../office/ScheduleJobSheet";
import { LeadExtras } from "../office/LeadExtras";
import { colors, fonts, listLayout } from "../theme";

/**
 * Pipeline board (owner / dispatcher), the phone version of the web board: Leads, Estimates and Jobs, one column
 * at a time, and "Move to" instead of drag. Same endpoints and rules as the web:
 * PATCH /leads/:id {status}, PATCH /estimates/:id {pipelineStage} (Won Job = mark won), PATCH /jobs/:id/stage.
 */
type Lead = { id: string; number: string; firstName: string; lastName: string; phone: string | null; email: string | null; address1?: string | null; postalCode?: string | null; city: string | null; source: string | null; notes: string | null; status: string; value?: number; archived: boolean; assigneeName: string | null; assigneeUserId?: string | null; tags?: string[]; attachmentCount?: number }; type TeamMember = { id: string; name: string; active?: boolean };
type BoardEstimate = { id: string; number: string; status: string; total?: number; jobId: string | null; pipelineStage: string | null; scheduledStart: string | null; summary: string | null; customer: { firstName: string; lastName: string; phone?: string | null; email?: string | null; address1?: string | null; city?: string | null; postalCode?: string | null } | null; assignee: { name: string } | null };
type BoardJob = { id: string; number: string; title: string; status: string; pipelineStage?: string | null; scheduledStart: string | null; monetaryValue?: number | null; customer: { firstName: string; lastName: string; phone?: string | null; email?: string | null }; address1?: string | null; city?: string | null; postalCode?: string | null; crew?: { name: string } | null; assigneeName?: string | null };

type Card = { kind: PipelineBoard; id: string; stage: string; title: string; subtitle: string; value: number | null; lead?: Lead; search?: unknown[] };

const BOARDS: { key: PipelineBoard; label: string }[] = [
  { key: "leads", label: "Leads" },
  { key: "estimates", label: "Estimates" },
  { key: "jobs", label: "Jobs" },
];

export function PipelineScreen({ onOpenEstimate, onOpenJob, canSeePrices = true, canSchedule = false, canCreate = true }: { onOpenEstimate: (id: string) => void; onOpenJob: (id: string) => void; canSeePrices?: boolean; /** Office / owner: offer "Schedule job" after a move to Won Job. */ canSchedule?: boolean; canCreate?: boolean }) {
  const [board, setBoard] = useState<PipelineBoard>("estimates");
  const [stage, setStage] = useState<string>("");
  const [data, setData] = useState<{ leads: Lead[]; estimates: BoardEstimate[]; jobs: BoardJob[] } | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [moving, setMoving] = useState<Card | null>(null);
  const [openLead, setOpenLead] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wonOffer, setWonOffer] = useState<{ jobId: string; label: string } | null>(null);
  const [scheduleJobId, setScheduleJobId] = useState<string | null>(null);
  const [creating, setCreating] = useState<PipelineCreateKind | "pick" | null>(null);
  const [aiDraft, setAiDraft] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const [next, team] = await Promise.all([
        api<{ leads: Lead[]; estimates: BoardEstimate[]; jobs: BoardJob[] }>("/pipeline"),
        api<{ members: TeamMember[] }>("/team").catch(() => ({ members: [] as TeamMember[] })),
      ]);
      setData(next);
      setMembers(team.members.filter((member) => member.active !== false));
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. The pipeline needs a connection." : err instanceof Error ? err.message : "The pipeline didn't load.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  // Every card on every board (search looks across all of them); the board view shows one board's cards.
  const allCards: Card[] = useMemo(() => {
    if (!data) return [];
    const leads: Card[] = data.leads
      .filter((lead) => !lead.archived)
      .map((lead) => ({ kind: "leads" as const, id: lead.id, stage: lead.status, title: `${lead.firstName} ${lead.lastName}`.trim(), subtitle: [lead.number, lead.source, lead.city, lead.assigneeName, (lead.tags ?? []).join(", ")].filter(Boolean).join(" · "), value: typeof lead.value === "number" && lead.value > 0 ? lead.value : null, lead, search: [lead.number, lead.firstName, lead.lastName, lead.phone, lead.email, lead.address1, lead.city, lead.postalCode, lead.source, lead.notes] }));
    const estimates: Card[] = data.estimates.map((item) => ({
      kind: "estimates" as const,
      id: item.id,
      stage: estimateBoardStage(item),
      title: item.customer ? `${item.customer.firstName} ${item.customer.lastName}`.trim() : "No customer",
      subtitle: [item.number, item.summary, item.assignee?.name].filter(Boolean).join(" · "),
      value: typeof item.total === "number" ? item.total : null,
      search: [item.number, item.summary, item.customer?.firstName, item.customer?.lastName, item.customer?.phone, item.customer?.email, item.customer?.address1, item.customer?.city, item.customer?.postalCode, item.assignee?.name],
    }));
    const jobs: Card[] = data.jobs.map((job) => ({
      kind: "jobs" as const,
      id: job.id,
      stage: jobBoardStage(job),
      title: `${job.customer.firstName} ${job.customer.lastName}`.trim(),
      subtitle: [job.number, job.title, job.crew?.name ?? job.assigneeName].filter(Boolean).join(" · "),
      value: typeof job.monetaryValue === "number" ? job.monetaryValue : null,
      search: [job.number, job.title, job.customer.firstName, job.customer.lastName, job.customer.phone, job.customer.email, job.address1, job.city, job.postalCode, job.crew?.name, job.assigneeName],
    }));
    return [...leads, ...estimates, ...jobs];
  }, [data]);
  const cards: Card[] = useMemo(() => allCards.filter((card) => card.kind === board), [allCards, board]);
  const [query, setQuery] = useState("");
  const results = useMemo(() => (query.trim().length >= 2 ? allCards.filter((card) => pipelineMatches(query, card.search ?? [card.title, card.subtitle])) : []), [allCards, query]);
  const BOARD_LABEL: Record<PipelineBoard, string> = { leads: "Leads", estimates: "Estimates", jobs: "Jobs" };
  function jumpTo(card: Card) {
    setBoard(card.kind);
    setStage(card.stage);
    setQuery("");
    setNotice(`${card.title} is in ${BOARD_LABEL[card.kind]} · ${card.stage}.`);
  }

  const stages = PIPELINE_STAGES[board] as readonly string[];
  const counts = useMemo(() => Object.fromEntries(stages.map((name) => [name, cards.filter((card) => card.stage === name).length])), [cards, stages]);
  // Open on the first column that has cards.
  useEffect(() => {
    if (!stages.includes(stage)) setStage(stages.find((name) => counts[name]) ?? stages[0] ?? "");
  }, [stage, stages, counts]);
  const visible = cards.filter((card) => card.stage === stage);
  // Keep the selected stage chip on screen (e.g. after "Move to Won Job" jumps to a column off to the right).
  const chipRow = useRef<{ scrollTo: (options: { x: number; animated?: boolean }) => void } | null>(null);
  const chipX = useRef<Record<string, number>>({});
  useEffect(() => {
    const x = chipX.current[stage];
    if (x !== undefined) chipRow.current?.scrollTo({ x: Math.max(0, x - 24), animated: true });
  }, [stage, board]);

  async function convertLead(leadId: string, target: "estimate" | "job") {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ estimateId?: string; jobId?: string }>(`/leads/${leadId}/convert`, { method: "POST", body: JSON.stringify({ target }) });
      setOpenLead(null);
      if (target === "estimate" && result.estimateId) onOpenEstimate(result.estimateId);
      else if (target === "job" && result.jobId) onOpenJob(result.jobId);
      else await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The lead didn't convert.");
    } finally {
      setBusy(false);
    }
  }

  async function move(card: Card, target: string) {
    setMoving(null);
    if (target === card.stage) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (card.kind === "leads") {
        await api(`/leads/${card.id}`, { method: "PATCH", body: JSON.stringify({ status: target }) });
      } else if (card.kind === "jobs") {
        await api(`/jobs/${card.id}/stage`, { method: "PATCH", body: JSON.stringify({ pipelineStage: target }) });
      } else {
        if (target === WON_JOB_STAGE) {
          if (!(await confirmAction("Mark as won?", `This approves the estimate for ${card.title}, creates the job and moves it to Won Job.`, "Mark won"))) return;
        } else if (card.stage === WON_JOB_STAGE) {
          if (!(await confirmAction("Undo won job?", `This takes the job created for ${card.title} back out (same as Undo on the web) and moves the estimate to ${target}.`, "Undo and move"))) return;
          await api(`/estimates/${card.id}/won/undo`, { method: "POST" });
        }
        const moved = await api<{ jobId?: string | null }>(`/estimates/${card.id}`, { method: "PATCH", body: JSON.stringify({ pipelineStage: target }) });
        if (target === WON_JOB_STAGE && canSchedule) {
          const jobId = moved.jobId ?? null;
          if (jobId) setWonOffer({ jobId, label: card.title });
        }
      }
      setNotice(`Moved ${card.title} to ${target}.`);
      setStage(target);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That move didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const { width } = useWindowDimensions();
  const { maxWidth } = listLayout(width);

  if (aiDraft) {
    return (
      <AiDraftEstimateScreen
        backLabel="New estimate"
        onBack={() => setAiDraft(false)}
        onSaved={(estimateId) => {
          setAiDraft(false);
          setCreating(null);
          onOpenEstimate(estimateId);
        }}
      />
    );
  }

  if (creating && creating !== "pick") {
    return (
      <NewPipelineItemScreen
        kind={creating}
        onBack={() => setCreating("pick")}
        onAiDraft={() => setAiDraft(true)}
        onCreatedLead={async (leadId, status) => {
          setCreating(null);
          setBoard("leads");
          setStage(status || "New Lead");
          setOpenLead(leadId);
          setNotice("Lead created. Nothing was sent to the customer.");
          await load();
        }}
        onCreatedEstimate={(estimateId) => {
          setCreating(null);
          onOpenEstimate(estimateId);
        }}
        onCreatedJob={(jobId) => {
          setCreating(null);
          onOpenJob(jobId);
        }}
      />
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={ui.hero}>
        <View style={{ width: "100%", maxWidth, alignSelf: "center" }}>
          <View style={ui.between}>
            <View style={{ flex: 1 }}>
              <Text style={ui.brand}>SPL Field · Office</Text>
              <Text style={ui.heroTitle}>Pipeline</Text>
            </View>
            {canCreate ? (
              <Pressable testID="pipeline-new" onPress={() => setCreating(creating === "pick" ? null : "pick")} style={ui.secondary}>
                <Text style={ui.secondaryText}>{creating === "pick" ? "Cancel" : "+ New"}</Text>
              </Pressable>
            ) : null}
          </View>
          {creating === "pick" ? (
            <View style={[ui.row, { marginTop: 10, flexWrap: "wrap" }]}>
              {([
                ["lead", "Lead"],
                ["estimate", "Estimate"],
                ["job", "Job"],
              ] as const).map(([key, label]) => (
                <Pressable key={key} testID={`pipeline-new-${key}`} onPress={() => setCreating(key)} style={ui.primary}>
                  <Text style={ui.primaryText}>+ {label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={[ui.row, { marginTop: 10 }]}>
            {BOARDS.map((item) => (
              <Pressable key={item.key} testID={`board-${item.key}`} accessibilityRole="button" accessibilityState={{ selected: board === item.key }} onPress={() => { if (item.key !== board) { setBoard(item.key); setStage(""); } setMoving(null); }} style={[ui.chipDark, board === item.key && ui.chipOn]}>
                <Text style={board === item.key ? ui.chipOnText : ui.chipDarkText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
      <View style={{ backgroundColor: colors.navySoft, paddingHorizontal: 12, paddingTop: 10 }}>
        <TextInput
          style={[ui.input, { marginTop: 0, backgroundColor: "#fff" }]}
          placeholder="Search name, phone, address or number"
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
          testID="pipeline-search"
        />
      </View>
      {query.trim().length >= 2 ? (
        <View style={{ flex: 1, width: "100%", maxWidth, alignSelf: "center", paddingHorizontal: 16 }} testID="pipeline-search-results">
          <Text style={[ui.hint, { marginTop: 8 }]}>{results.length} match{results.length === 1 ? "" : "es"} across leads, estimates and jobs</Text>
          <FlatList
            data={results}
            keyExtractor={(item) => `${item.kind}:${item.id}`}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={ui.empty}>No one matches "{query.trim()}".</Text>}
            contentContainerStyle={{ paddingBottom: 110 }}
            renderItem={({ item }) => (
              <View style={ui.card}>
                <Pressable onPress={() => jumpTo(item)} testID={`search-result-${item.id}`} accessibilityRole="button">
                  <View style={ui.between}>
                    <Text style={[ui.cardTitle, { flex: 1 }]}>{item.title}</Text>
                    {canSeePrices && item.value !== null ? <Text style={ui.money}>{formatMoney(item.value)}</Text> : null}
                  </View>
                  <Text style={[ui.meta, { fontWeight: "700" }]}>{BOARD_LABEL[item.kind]} · {item.stage}</Text>
                  {item.subtitle ? <Text style={ui.meta}>{item.subtitle}</Text> : null}
                </Pressable>
                <View style={[ui.row, { marginTop: 8, gap: 14 }]}>
                  <Pressable onPress={() => jumpTo(item)}><Text style={ui.link}>Show in {item.stage}</Text></Pressable>
                  {item.kind !== "leads" ? <Pressable onPress={() => (item.kind === "estimates" ? onOpenEstimate(item.id) : onOpenJob(item.id))} testID={`search-open-${item.id}`}><Text style={ui.link}>Open</Text></Pressable> : null}
                </View>
              </View>
            )}
          />
        </View>
      ) : null}
      <View style={{ backgroundColor: colors.navySoft, display: query.trim().length >= 2 ? "none" : "flex" }}>
        <ScrollView ref={chipRow as never} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
          {stages.map((name) => (
            <Pressable key={name} testID={`stage-${name}`} onLayout={(event) => { chipX.current[name] = event.nativeEvent.layout.x; }} accessibilityRole="button" accessibilityState={{ selected: stage === name }} onPress={() => setStage(name)} style={[ui.chipDark, stage === name && ui.chipOn]}>
              <Text style={stage === name ? ui.chipOnText : ui.chipDarkText}>{name} · {counts[name] ?? 0}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      <View style={{ flex: 1, width: "100%", maxWidth, alignSelf: "center", paddingHorizontal: 16, display: query.trim().length >= 2 ? "none" : "flex" }}>
        {error ? <Text style={ui.error}>{error}</Text> : null}
        {notice ? <Text style={ui.notice}>{notice}</Text> : null}
        {wonOffer ? (
          <View style={ui.card} testID="pipeline-won-schedule-offer">
            <Text style={ui.cardTitle}>Won. Want to schedule the job now?</Text>
            <Text style={ui.hint}>{wonOffer.label}: pick the day, time and crew. It shows on Schedule and Dispatch.</Text>
            <View style={[ui.row, { marginTop: 8 }]}>
              <Pressable style={[ui.primary, { flex: 1, marginTop: 0 }]} onPress={() => { setScheduleJobId(wonOffer.jobId); setWonOffer(null); }} testID="pipeline-schedule-job">
                <Text style={ui.primaryText}>Schedule job</Text>
              </Pressable>
              <Pressable style={[ui.secondaryFit, { marginTop: 0, paddingHorizontal: 16 }]} onPress={() => setWonOffer(null)} testID="pipeline-schedule-later">
                <Text style={ui.secondaryText}>Later</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        {scheduleJobId ? (
          <ScheduleJobSheet
            jobId={scheduleJobId}
            scheduledStart={null}
            scheduledEnd={null}
            onClose={() => setScheduleJobId(null)}
            onSaved={(message) => { setScheduleJobId(null); setNotice(message); void load(); }}
          />
        ) : null}
        <FlatList
          data={visible}
          keyExtractor={(item) => `${item.kind}:${item.id}`}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
          ListEmptyComponent={loading ? undefined : <Text style={ui.empty}>Nothing in {stage}.</Text>}
          contentContainerStyle={{ paddingBottom: 110 }}
          renderItem={({ item }) => (
            <View style={ui.card}>
              <Pressable
                accessibilityRole="button"
                testID={`card-${item.id}`}
                onPress={() => (item.kind === "estimates" ? onOpenEstimate(item.id) : item.kind === "jobs" ? onOpenJob(item.id) : setOpenLead(openLead === item.id ? null : item.id))}
              >
                <View style={ui.between}>
                  <Text style={[ui.cardTitle, { flex: 1 }]}>{item.title}</Text>
                  {canSeePrices && item.value !== null ? <Text style={ui.money}>{formatMoney(item.value)}</Text> : null}
                </View>
                {item.subtitle ? <Text style={ui.meta}>{item.subtitle}</Text> : null}
              </Pressable>
              {item.lead && openLead === item.id ? (
                <View style={{ marginTop: 8 }}>
                  <View style={[ui.row, { marginTop: 6 }]}>
                    {item.lead.phone ? <Pressable onPress={() => void Linking.openURL(`tel:${item.lead?.phone}`)}><Text style={ui.link}>Call</Text></Pressable> : null}
                    {item.lead.phone ? <Pressable onPress={() => void Linking.openURL(`sms:${item.lead?.phone}`)}><Text style={ui.link}>  Text</Text></Pressable> : null}
                    {item.lead.email ? <Pressable onPress={() => void Linking.openURL(`mailto:${item.lead?.email}`)}><Text style={ui.link}>  Email</Text></Pressable> : null}
                  </View>
                  <View style={[ui.row, { marginTop: 8, flexWrap: "wrap", gap: 8 }]}>
                    <Pressable style={[ui.secondaryFit, { marginTop: 0, paddingHorizontal: 14 }]} disabled={busy} onPress={() => void convertLead(item.lead!.id, "estimate")} testID={`lead-convert-estimate-${item.id}`}>
                      <Text style={ui.secondaryText}>Convert to estimate</Text>
                    </Pressable>
                    <Pressable style={[ui.secondaryFit, { marginTop: 0, paddingHorizontal: 14 }]} disabled={busy} onPress={() => void convertLead(item.lead!.id, "job")} testID={`lead-convert-job-${item.id}`}>
                      <Text style={ui.secondaryText}>Convert to job</Text>
                    </Pressable>
                  </View>
                  <LeadExtras lead={item.lead} members={members} onUpdated={() => void load()} />
                </View>
              ) : null}
              {moving?.id === item.id ? (
                <View style={{ marginTop: 8, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {stages.filter((name) => name !== item.stage).map((name) => (
                    <Pressable key={name} testID={`move-to-${name}`} onPress={() => void move(item, name)} style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: name === WON_JOB_STAGE ? colors.tint : colors.panel }}>
                      <Text style={{ fontFamily: fonts.semibold, color: colors.ink }}>{name}</Text>
                    </Pressable>
                  ))}
                  <Pressable onPress={() => setMoving(null)} style={{ paddingHorizontal: 10, paddingVertical: 6 }}><Text style={ui.link}>Cancel</Text></Pressable>
                </View>
              ) : (
                <Pressable testID={`move-${item.id}`} disabled={busy} onPress={() => setMoving(item)} style={{ marginTop: 8, alignSelf: "flex-start" }}>
                  <Text style={[ui.link, busy && ui.disabled]}>Move to…</Text>
                </Pressable>
              )}
            </View>
          )}
        />
      </View>
    </View>
  );
}
