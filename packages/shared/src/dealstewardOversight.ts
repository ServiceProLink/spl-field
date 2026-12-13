/**
 * Broker oversight math for a managing broker. Pure functions only.
 * Quiet hours, contractor roles, and checklist text are not changed here.
 */

import { DEAL_STAGES } from "./dealsteward";
import { addDaysKey } from "./time";

export const OVERSIGHT_WINDOW_DAYS = 7;

export const REQUIRED_COMPLIANCE_DOCUMENTS = [
  { category: "disclosure", label: "Agency or property disclosure" },
  { category: "contract", label: "Purchase or listing contract" },
] as const;

const PACKET_STAGES = new Set(["offer", "under_contract", "inspection_financing", "clear_to_close", "closed"]);

export const OVERSIGHT_ATTENTION = ["all", "sign_off", "missing_docs", "overdue"] as const;
export type OversightAttention = (typeof OVERSIGHT_ATTENTION)[number];

const SIDE_LABELS: Record<string, string> = { buyer: "Buyer", seller: "Seller", dual: "Dual agency" };

const DEADLINE_LABELS: Record<string, string> = {
  escrow: "Earnest money",
  inspection: "Inspection",
  financing: "Financing",
  appraisal: "Appraisal",
  title: "Title",
  closing: "Closing",
};

const CATEGORY_LABELS: Record<string, string> = {
  contract: "Contract",
  addendum: "Addendum",
  disclosure: "Disclosure",
  earnest_money_receipt: "Earnest money receipt",
  inspection_report: "Inspection report",
  appraisal: "Appraisal",
  title_commitment: "Title commitment",
  closing_disclosure: "Closing disclosure",
  other: "Other",
};

const REVIEW_LABELS: Record<string, string> = {
  pending_review: "Waiting on review",
  approved: "Accepted",
  needs_fix: "Needs a new copy",
};

export type OversightTone = "danger" | "warn" | "good" | "neutral";

export type OversightDocumentInput = {
  id: string;
  category: string;
  name: string;
  version: number;
  reviewStatus: string;
  reviewNotes: string | null;
};

export type OversightDeadlineInput = { type: string; dueDate: string; status: string };

export type OversightDealInput = {
  id: string;
  agentId: string;
  side: string;
  propertyAddress: string;
  stage: string;
  purchasePrice: number | null;
  mlsNumber?: string | null;
  complianceStatus: string | null;
  complianceNotes: string | null;
  clientName: string | null;
  documents: OversightDocumentInput[];
  deadlines: OversightDeadlineInput[];
};

export type OversightPersonInput = { id: string; name: string; email: string; role: string };

export type OversightStageCount = { id: string; label: string; count: number };

export type OversightDealCard = {
  id: string;
  propertyAddress: string;
  agentId: string;
  agentName: string;
  sideLabel: string;
  stage: string;
  stageLabel: string;
  priceLabel: string | null;
  mlsLabel: string | null;
  clientName: string | null;
  complianceLabel: string;
  missingDocuments: string[];
  overdueCount: number;
  upcomingCount: number;
  attention: string[];
  tone: OversightTone;
  readinessPercent: number | null;
};

export type OversightAgentRow = {
  id: string;
  name: string;
  email: string;
  roleLabel: string;
  activeDeals: number;
  closedDeals: number;
  byStage: { label: string; count: number }[];
  readinessPercent: number | null;
  readinessLabel: string;
  missingDocs: number;
  pendingSignOffs: number;
  overdueDeadlines: number;
  upcomingDeadlines: number;
};

export type OversightSummary = {
  activeDeals: number;
  byStage: OversightStageCount[];
  needsSignOff: number;
  missingRequiredDocs: number;
  overdueDeadlines: number;
  upcomingDeadlines: number;
};

export type OversightBoard = {
  brokerage: string;
  asOfLabel: string;
  summary: OversightSummary;
  agents: OversightAgentRow[];
  deals: OversightDealCard[];
};

export type OversightPacketDocument = {
  id: string;
  name: string;
  categoryLabel: string;
  version: number;
  reviewLabel: string;
  notes: string | null;
};

export type OversightPacket = {
  deal: OversightDealCard;
  packetRequired: boolean;
  notes: string | null;
  documents: OversightPacketDocument[];
  requiredDocuments: { label: string; present: boolean }[];
  deadlines: { label: string; dueLabel: string; stateLabel: string; tone: OversightTone }[];
};

/** Managing broker (owner) or a platform admin on the company in their session. */
export function canOpenBrokerOversight(role: string, platformAdmin = false): boolean {
  return platformAdmin || role === "owner";
}

export function isOversightAttention(value: string): value is OversightAttention {
  return (OVERSIGHT_ATTENTION as readonly string[]).includes(value);
}

export function packetRequiredForStage(stage: string): boolean {
  return PACKET_STAGES.has(stage);
}

export function latestDocumentByCategory(docs: OversightDocumentInput[]): Map<string, OversightDocumentInput> {
  const map = new Map<string, OversightDocumentInput>();
  for (const doc of docs) {
    const current = map.get(doc.category);
    if (!current || doc.version >= current.version) map.set(doc.category, doc);
  }
  return map;
}

function documentSatisfied(doc: OversightDocumentInput | undefined): boolean {
  return !!doc && (doc.reviewStatus === "approved" || doc.reviewStatus === "pending_review");
}

export function missingRequiredDocuments(stage: string, docs: OversightDocumentInput[]): { category: string; label: string }[] {
  if (!packetRequiredForStage(stage)) return [];
  const latest = latestDocumentByCategory(docs);
  return REQUIRED_COMPLIANCE_DOCUMENTS.filter((item) => !documentSatisfied(latest.get(item.category))).map((item) => ({
    category: item.category,
    label: item.label,
  }));
}

export function needsBrokerSignOff(stage: string, complianceStatus: string | null, missingCount: number): boolean {
  if (complianceStatus === "pending_review") return true;
  if (!packetRequiredForStage(stage)) return false;
  if (complianceStatus === "approved" || complianceStatus === "needs_fix") return false;
  return missingCount === 0;
}

/** 70% of the score is the required documents on file. 30% is the broker sign-off. */
export function readinessPercent(stage: string, complianceStatus: string | null, docs: OversightDocumentInput[]): number | null {
  if (!packetRequiredForStage(stage)) return null;
  const required = REQUIRED_COMPLIANCE_DOCUMENTS.length;
  const satisfied = required - missingRequiredDocuments(stage, docs).length;
  const signed = complianceStatus === "approved" ? 1 : 0;
  return Math.round((satisfied * 70 + signed * 30 * required) / required);
}

export function deadlineTiming(dueDate: string, today: string, status: string): "overdue" | "upcoming" | "later" | "closed" {
  if (status === "done" || status === "waived" || status === "canceled") return "closed";
  const due = dueDate.slice(0, 10);
  if (due < today) return "overdue";
  if (due <= addDaysKey(today, OVERSIGHT_WINDOW_DAYS)) return "upcoming";
  return "later";
}

export function formatOfficeDate(key: string, style: "long" | "medium" = "medium"): string {
  const [year, month, day] = key.slice(0, 10).split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: style === "long" ? "long" : "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function formatDealPrice(value: number | null): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}

function stageLabel(stage: string): string {
  return DEAL_STAGES.find((item) => item.id === stage)?.label ?? "In progress";
}

function deadlineLabel(type: string): string {
  if (DEADLINE_LABELS[type]) return DEADLINE_LABELS[type];
  const words = type.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function complianceLabel(status: string | null, packet: boolean): string {
  if (status === "approved") return "Signed off";
  if (status === "needs_fix") return "Revision requested";
  if (status === "pending_review") return "Waiting on broker sign-off";
  if (!packet) return "Not in contract yet";
  return "Not signed off yet";
}

function roleLabel(role: string): string {
  if (role === "owner") return "Managing broker";
  if (role === "dispatcher") return "Transaction coordinator";
  return "Agent";
}

type AnalyzedDeal = {
  input: OversightDealInput;
  card: OversightDealCard;
  packetRequired: boolean;
  needsSignOff: boolean;
  missingCount: number;
  overdueCount: number;
  upcomingCount: number;
  readiness: number | null;
};

function analyzeDeal(deal: OversightDealInput, today: string, agentName: string): AnalyzedDeal {
  const packetRequired = packetRequiredForStage(deal.stage);
  const missing = missingRequiredDocuments(deal.stage, deal.documents);
  const needsSignOff = needsBrokerSignOff(deal.stage, deal.complianceStatus, missing.length);
  const readiness = readinessPercent(deal.stage, deal.complianceStatus, deal.documents);
  const overdue: string[] = [];
  const upcoming: string[] = [];
  for (const deadline of deal.deadlines) {
    const timing = deadlineTiming(deadline.dueDate, today, deadline.status);
    const label = deadlineLabel(deadline.type);
    if (timing === "overdue") overdue.push(`${label} overdue`);
    if (timing === "upcoming") upcoming.push(`${label} due ${formatOfficeDate(deadline.dueDate)}`);
  }
  const attention = [
    ...overdue,
    ...upcoming,
    ...(needsSignOff ? ["Waiting on sign-off"] : []),
    ...missing.map((item) => `Missing ${item.label.charAt(0).toLowerCase()}${item.label.slice(1)}`),
    ...(deal.complianceStatus === "needs_fix" ? ["Revision requested"] : []),
  ];
  if (attention.length === 0 && deal.complianceStatus === "approved") attention.push("Signed off");
  if (attention.length === 0) attention.push(packetRequired ? "In progress" : "Early stage");
  let tone: OversightTone = "neutral";
  if (overdue.length > 0) tone = "danger";
  else if (needsSignOff || missing.length > 0 || deal.complianceStatus === "needs_fix") tone = "warn";
  else if (packetRequired && deal.complianceStatus === "approved") tone = "good";
  const card: OversightDealCard = {
    id: deal.id,
    propertyAddress: deal.propertyAddress,
    agentId: deal.agentId,
    agentName,
    sideLabel: SIDE_LABELS[deal.side] ?? "Deal",
    stage: deal.stage,
    stageLabel: stageLabel(deal.stage),
    priceLabel: formatDealPrice(deal.purchasePrice),
    mlsLabel: deal.mlsNumber ? `MLS ${deal.mlsNumber}` : null,
    clientName: deal.clientName,
    complianceLabel: complianceLabel(deal.complianceStatus, packetRequired),
    missingDocuments: missing.map((item) => item.label),
    overdueCount: overdue.length,
    upcomingCount: upcoming.length,
    attention,
    tone,
    readinessPercent: readiness,
  };
  return { input: deal, card, packetRequired, needsSignOff, missingCount: missing.length, overdueCount: overdue.length, upcomingCount: upcoming.length, readiness };
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

const TONE_RANK: Record<OversightTone, number> = { danger: 0, warn: 1, neutral: 2, good: 3 };

export function buildBrokerOversight(input: {
  brokerage: string;
  today: string;
  people: OversightPersonInput[];
  deals: OversightDealInput[];
  agentId?: string | null;
  stage?: string | null;
  attention?: string | null;
}): OversightBoard {
  const people = [...input.people];
  const known = new Set(people.map((person) => person.id));
  for (const deal of input.deals) {
    if (!known.has(deal.agentId)) {
      known.add(deal.agentId);
      people.push({ id: deal.agentId, name: "Former teammate", email: "", role: "crew_lead" });
    }
  }
  const names = new Map(people.map((person) => [person.id, person.name]));
  const analyzed = input.deals.map((deal) => analyzeDeal(deal, input.today, names.get(deal.agentId) ?? "Former teammate"));
  const byPerson = new Map<string, AnalyzedDeal[]>();
  for (const person of people) byPerson.set(person.id, []);
  for (const deal of analyzed) byPerson.get(deal.input.agentId)?.push(deal);

  const stageCounts = new Map<string, number>(DEAL_STAGES.map((stage) => [stage.id, 0]));
  for (const deal of analyzed) stageCounts.set(deal.input.stage, (stageCounts.get(deal.input.stage) ?? 0) + 1);

  const agents: OversightAgentRow[] = people
    .map((person) => {
      const rows = byPerson.get(person.id) ?? [];
      const stageForPerson = new Map<string, number>(DEAL_STAGES.map((stage) => [stage.id, 0]));
      for (const row of rows) stageForPerson.set(row.input.stage, (stageForPerson.get(row.input.stage) ?? 0) + 1);
      const readiness = average(rows.map((row) => row.readiness).filter((value): value is number => value != null));
      return {
        id: person.id,
        name: person.name,
        email: person.email,
        roleLabel: roleLabel(person.role),
        activeDeals: rows.filter((row) => row.input.stage !== "closed").length,
        closedDeals: rows.filter((row) => row.input.stage === "closed").length,
        byStage: DEAL_STAGES.filter((stage) => (stageForPerson.get(stage.id) ?? 0) > 0).map((stage) => ({
          label: stage.label,
          count: stageForPerson.get(stage.id) ?? 0,
        })),
        readinessPercent: readiness,
        readinessLabel: readiness == null ? "Not in contract" : `${readiness}% ready`,
        missingDocs: rows.reduce((sum, row) => sum + row.missingCount, 0),
        pendingSignOffs: rows.filter((row) => row.needsSignOff).length,
        overdueDeadlines: rows.reduce((sum, row) => sum + row.overdueCount, 0),
        upcomingDeadlines: rows.reduce((sum, row) => sum + row.upcomingCount, 0),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const attention = input.attention && input.attention !== "all" ? input.attention : "all";
  const deals = analyzed
    .filter((row) => {
      if (input.agentId && row.input.agentId !== input.agentId) return false;
      if (input.stage && row.input.stage !== input.stage) return false;
      if (attention === "sign_off") return row.needsSignOff;
      if (attention === "missing_docs") return row.missingCount > 0;
      if (attention === "overdue") return row.overdueCount > 0;
      return attention === "all";
    })
    .sort((a, b) => TONE_RANK[a.card.tone] - TONE_RANK[b.card.tone] || a.card.propertyAddress.localeCompare(b.card.propertyAddress))
    .map((row) => row.card);

  return {
    brokerage: input.brokerage,
    asOfLabel: formatOfficeDate(input.today, "long"),
    summary: {
      activeDeals: analyzed.filter((row) => row.input.stage !== "closed").length,
      byStage: DEAL_STAGES.map((stage) => ({ id: stage.id, label: stage.label, count: stageCounts.get(stage.id) ?? 0 })),
      needsSignOff: analyzed.filter((row) => row.needsSignOff).length,
      missingRequiredDocs: analyzed.filter((row) => row.missingCount > 0).length,
      overdueDeadlines: analyzed.reduce((sum, row) => sum + row.overdueCount, 0),
      upcomingDeadlines: analyzed.reduce((sum, row) => sum + row.upcomingCount, 0),
    },
    agents,
    deals,
  };
}

export function describeOversightPacket(deal: OversightDealInput, today: string, agentName: string): OversightPacket {
  const analyzed = analyzeDeal(deal, today, agentName);
  const latest = latestDocumentByCategory(deal.documents);
  const documents = [...deal.documents]
    .sort((a, b) => a.category.localeCompare(b.category) || b.version - a.version)
    .map((doc) => ({
      id: doc.id,
      name: doc.name,
      categoryLabel: CATEGORY_LABELS[doc.category] ?? "Document",
      version: doc.version,
      reviewLabel: REVIEW_LABELS[doc.reviewStatus] ?? "Waiting on review",
      notes: doc.reviewNotes,
    }));
  const deadlines = [...deal.deadlines]
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .map((deadline) => {
      const timing = deadlineTiming(deadline.dueDate, today, deadline.status);
      const tone: OversightTone = timing === "overdue" ? "danger" : timing === "upcoming" ? "warn" : timing === "closed" ? "good" : "neutral";
      const stateLabel = timing === "overdue" ? "Overdue" : timing === "upcoming" ? "Due this week" : timing === "closed" ? "Done" : "On the calendar";
      return { label: deadlineLabel(deadline.type), dueLabel: formatOfficeDate(deadline.dueDate), stateLabel, tone };
    });
  return {
    deal: analyzed.card,
    packetRequired: analyzed.packetRequired,
    notes: deal.complianceNotes,
    documents,
    requiredDocuments: analyzed.packetRequired
      ? REQUIRED_COMPLIANCE_DOCUMENTS.map((item) => ({ label: item.label, present: documentSatisfied(latest.get(item.category)) }))
      : [],
    deadlines,
  };
}
