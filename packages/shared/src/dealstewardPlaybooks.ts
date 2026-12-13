/**
 * Stage playbooks for a brokerage: which documents, signatures, and dated
 * tasks a deal needs at each stage. Pure data and math. No messages are sent.
 */

import { DEAL_STAGES, isDealStage } from "./dealsteward";
import { missingRequiredDocuments, needsBrokerSignOff } from "./dealstewardOversight";
import { DOCUMENT_CATEGORIES } from "./dealstewardOffice";
import { addDaysKey } from "./time";

export const PLAYBOOK_TASK_KINDS = ["task", "inspection", "milestone", "deadline"] as const;
export type PlaybookTaskKind = (typeof PLAYBOOK_TASK_KINDS)[number];

export const PLAYBOOK_ANCHORS = ["effective", "closing"] as const;
export type PlaybookAnchor = (typeof PLAYBOOK_ANCHORS)[number];

export type PlaybookDocumentReq = {
  key: string;
  label: string;
  category: string;
  signatureRequired: boolean;
};

export type PlaybookTaskReq = {
  key: string;
  label: string;
  kind: PlaybookTaskKind;
  anchor: PlaybookAnchor;
  offsetDays: number;
  deadlineType: string | null;
};

export type StagePlaybook = {
  stage: string;
  enabled: boolean;
  documents: PlaybookDocumentReq[];
  tasks: PlaybookTaskReq[];
};

export type TaggedDocumentReq = PlaybookDocumentReq & { stage: string };
export type TaggedTaskReq = PlaybookTaskReq & { stage: string };

const KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
const CATEGORIES = new Set<string>(DOCUMENT_CATEGORIES);

const doc = (key: string, label: string, category: string, signatureRequired: boolean): PlaybookDocumentReq => ({
  key,
  label,
  category,
  signatureRequired,
});

const task = (
  key: string,
  label: string,
  kind: PlaybookTaskKind,
  anchor: PlaybookAnchor,
  offsetDays: number,
  deadlineType: string | null,
): PlaybookTaskReq => ({ key, label, kind, anchor, offsetDays, deadlineType });

/** Realistic Florida-style stage requirements. A brokerage can edit its own copy. */
export const STARTER_STAGE_PLAYBOOKS: StagePlaybook[] = [
  {
    stage: "lead",
    enabled: true,
    documents: [],
    tasks: [task("reach_client", "Confirm how to reach the client", "task", "effective", 0, null)],
  },
  {
    stage: "showing",
    enabled: true,
    documents: [],
    tasks: [task("showing_feedback", "Request showing feedback", "task", "effective", 0, null)],
  },
  {
    stage: "offer",
    enabled: true,
    documents: [
      doc("agency_disclosure", "Agency/Property Disclosure", "disclosure", true),
      doc("purchase_contract", "Purchase/Listing Contract", "contract", true),
    ],
    tasks: [],
  },
  {
    stage: "under_contract",
    enabled: true,
    documents: [doc("earnest_money", "Earnest Money Receipt", "earnest_money_receipt", false)],
    tasks: [
      task("earnest_money_due", "Earnest money due", "deadline", "effective", 3, "escrow"),
      task("schedule_inspection", "Schedule inspection", "inspection", "effective", 5, "schedule_inspection"),
      task("inspection_deadline", "Inspection deadline", "deadline", "effective", 10, "inspection"),
    ],
  },
  {
    stage: "inspection_financing",
    enabled: true,
    documents: [
      doc("inspection_report", "Inspection Report", "inspection_report", false),
      doc("appraisal_report", "Appraisal", "appraisal", false),
    ],
    tasks: [
      task("financing_deadline", "Financing deadline", "deadline", "effective", 21, "financing"),
      task("appraisal_deadline", "Appraisal deadline", "deadline", "effective", 21, "appraisal"),
    ],
  },
  {
    stage: "clear_to_close",
    enabled: true,
    documents: [
      doc("closing_disclosure", "Closing Disclosure", "closing_disclosure", true),
      doc("compliance_packet", "Broker Compliance Packet", "other", false),
    ],
    tasks: [task("final_walkthrough", "Final walkthrough", "milestone", "closing", -1, "walkthrough")],
  },
  {
    stage: "closed",
    enabled: true,
    documents: [],
    tasks: [task("archive_file", "Archive the signed file", "task", "closing", 0, null)],
  },
];

export function starterStagePlaybooks(): StagePlaybook[] {
  return STARTER_STAGE_PLAYBOOKS.map(copyPlaybook);
}

function copyPlaybook(playbook: StagePlaybook): StagePlaybook {
  return {
    stage: playbook.stage,
    enabled: playbook.enabled,
    documents: playbook.documents.map((item) => ({ ...item })),
    tasks: playbook.tasks.map((item) => ({ ...item })),
  };
}

export function stageIndex(stage: string): number {
  return DEAL_STAGES.findIndex((item) => item.id === stage);
}

/** Enabled requirements from the first stage through the deal's current stage. */
export function requirementsForStage(playbooks: StagePlaybook[], stage: string): { documents: TaggedDocumentReq[]; tasks: TaggedTaskReq[] } {
  const index = stageIndex(stage);
  if (index < 0) return { documents: [], tasks: [] };
  const allowed = new Set<string>(DEAL_STAGES.slice(0, index + 1).map((item) => item.id));
  const documents: TaggedDocumentReq[] = [];
  const tasks: TaggedTaskReq[] = [];
  const docKeys = new Set<string>();
  const taskKeys = new Set<string>();
  for (const playbook of playbooks) {
    if (!playbook.enabled || !allowed.has(playbook.stage)) continue;
    for (const item of playbook.documents) {
      if (docKeys.has(item.key)) continue;
      docKeys.add(item.key);
      documents.push({ ...item, stage: playbook.stage });
    }
    for (const item of playbook.tasks) {
      if (taskKeys.has(item.key)) continue;
      taskKeys.add(item.key);
      tasks.push({ ...item, stage: playbook.stage });
    }
  }
  return { documents, tasks };
}

export function dueDateForTask(
  requirement: { anchor: PlaybookAnchor; offsetDays: number },
  dates: { effectiveDate?: string | null; closingDate?: string | null },
): string | null {
  const anchor = requirement.anchor === "closing" ? dates.closingDate : dates.effectiveDate;
  if (!anchor || !/^\d{4}-\d{2}-\d{2}/.test(anchor)) return null;
  if (!Number.isInteger(requirement.offsetDays)) return null;
  return addDaysKey(anchor.slice(0, 10), requirement.offsetDays);
}

/**
 * A past date from an earlier stage is not backfilled onto a file that has
 * already moved on. The current stage still records a missed date.
 */
export function shouldCreatePlaybookDeadline(taskStage: string, dealStage: string, dueDate: string, today: string): boolean {
  if (dueDate >= today) return true;
  return taskStage === dealStage;
}

export function checklistKeyForDocument(key: string): string {
  return `doc:${key}`;
}

export function checklistKeyForTask(key: string): string {
  return `task:${key}`;
}

function cleanKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  return KEY_PATTERN.test(key) ? key : null;
}

function cleanLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim().replace(/\s+/g, " ");
  if (!label || label.length > 120) return null;
  return label;
}

export function parseStagePlaybook(input: unknown, stage: string): StagePlaybook | null {
  if (!isDealStage(stage)) return null;
  if (!input || typeof input !== "object") return null;
  const record = input as { enabled?: unknown; documents?: unknown; tasks?: unknown };
  const documents = parseDocuments(record.documents);
  const tasks = parseTasks(record.tasks);
  if (!documents || !tasks) return null;
  return { stage, enabled: record.enabled !== false, documents, tasks };
}

function parseDocuments(value: unknown): PlaybookDocumentReq[] | null {
  if (!Array.isArray(value) || value.length > 12) return null;
  const items: PlaybookDocumentReq[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as { key?: unknown; label?: unknown; category?: unknown; signatureRequired?: unknown };
    const key = cleanKey(record.key);
    const label = cleanLabel(record.label);
    const category = typeof record.category === "string" ? record.category.trim() : "";
    if (!key || !label || !CATEGORIES.has(category) || seen.has(key)) return null;
    seen.add(key);
    items.push({ key, label, category, signatureRequired: record.signatureRequired === true });
  }
  return items;
}

function parseTasks(value: unknown): PlaybookTaskReq[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const items: PlaybookTaskReq[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as {
      key?: unknown;
      label?: unknown;
      kind?: unknown;
      anchor?: unknown;
      offsetDays?: unknown;
      deadlineType?: unknown;
    };
    const key = cleanKey(record.key);
    const label = cleanLabel(record.label);
    const kind = typeof record.kind === "string" ? record.kind : "";
    const anchor = typeof record.anchor === "string" ? record.anchor : "";
    if (!key || !label || seen.has(key)) return null;
    if (!(PLAYBOOK_TASK_KINDS as readonly string[]).includes(kind)) return null;
    if (!(PLAYBOOK_ANCHORS as readonly string[]).includes(anchor)) return null;
    if (typeof record.offsetDays !== "number" || !Number.isInteger(record.offsetDays) || record.offsetDays < -90 || record.offsetDays > 180) return null;
    let deadlineType: string | null = null;
    if (record.deadlineType != null && record.deadlineType !== "") {
      deadlineType = cleanKey(record.deadlineType);
      if (!deadlineType) return null;
    }
    seen.add(key);
    items.push({ key, label, kind: kind as PlaybookTaskKind, anchor: anchor as PlaybookAnchor, offsetDays: record.offsetDays, deadlineType });
  }
  return items;
}

export type FileDocument = { id: string; category: string; name: string; version: number; reviewStatus: string };
export type FileSignature = { id: string; title: string; status: string; category: string | null; signers: string[] };
export type FileDeadline = { id: string; type: string; dueDate: string; status: string };
export type FileEvent = { id: string; eventType: string; title: string; startAt: string; status: string };

export type DealFileInput = {
  propertyAddress: string;
  stage: string;
  side: string;
  agentName: string;
  clients: string[];
  today: string;
  effectiveDate?: string | null;
  closingDate?: string | null;
  playbooks: StagePlaybook[];
  documents: FileDocument[];
  signatures: FileSignature[];
  deadlines: FileDeadline[];
  events: FileEvent[];
  complianceStatus: string | null;
  complianceNotes?: string | null;
};

export type FileTone = "danger" | "warn" | "good" | "neutral";

export type FileItem = {
  key: string;
  label: string;
  state: "missing" | "pending_signature" | "needs_fix" | "overdue" | "upcoming" | "later" | "open" | "done" | "sign_off";
  tone: FileTone;
};

export type FileRow = { label: string; detail: string; stateLabel: string; tone: FileTone };

export type DealFileSnapshot = {
  propertyAddress: string;
  stage: string;
  stageLabel: string;
  sideLabel: string;
  agentName: string;
  clients: string[];
  complianceStatus: string | null;
  complianceLabel: string;
  complianceNotes: string | null;
  summary: string[];
  items: FileItem[];
  documents: FileRow[];
  deadlines: FileRow[];
  inspections: FileRow[];
  appointments: FileRow[];
};

const DEADLINE_LABELS: Record<string, string> = {
  escrow: "Earnest money",
  inspection: "Inspection",
  financing: "Financing",
  appraisal: "Appraisal",
  title: "Title",
  closing: "Closing",
  schedule_inspection: "Schedule inspection",
  walkthrough: "Final walkthrough",
};

const SIDE_LABELS: Record<string, string> = { buyer: "Buyer", seller: "Seller", dual: "Dual agency" };

const CLOSED_DEADLINE = new Set(["done", "waived", "canceled"]);

function stageLabel(stage: string): string {
  return DEAL_STAGES.find((item) => item.id === stage)?.label ?? "In progress";
}

function significantWords(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 5);
}

function signatureMatches(requirement: PlaybookDocumentReq, signature: FileSignature): boolean {
  if (signature.category && signature.category === requirement.category) return true;
  const words = significantWords(requirement.label);
  if (words.length === 0) return false;
  const title = signature.title.toLowerCase();
  const hits = words.filter((word) => title.includes(word));
  return hits.length >= Math.min(2, words.length);
}

function latestDocument(requirement: PlaybookDocumentReq, documents: FileDocument[], siblings: PlaybookDocumentReq[]): FileDocument | undefined {
  const sameCategory = siblings.filter((item) => item.category === requirement.category);
  const pool = documents.filter((item) => item.category === requirement.category);
  const requireName = requirement.category === "other" || sameCategory.length > 1;
  const chosen = requireName ? pool.filter((item) => item.name.trim().toLowerCase() === requirement.label.trim().toLowerCase()) : pool;
  return chosen.sort((a, b) => b.version - a.version)[0];
}

function documentSatisfied(document: FileDocument | undefined): boolean {
  return !!document && (document.reviewStatus === "approved" || document.reviewStatus === "pending_review");
}

function toneFor(state: FileItem["state"]): FileTone {
  if (state === "overdue" || state === "needs_fix" || state === "missing") return "danger";
  if (state === "pending_signature" || state === "upcoming" || state === "sign_off") return "warn";
  if (state === "done") return "good";
  return "neutral";
}

function deadlineLabel(type: string, tasks: TaggedTaskReq[]): string {
  return tasks.find((item) => item.deadlineType === type)?.label ?? DEADLINE_LABELS[type] ?? type.replaceAll("_", " ");
}

function complianceLabel(status: string | null): string {
  if (status === "approved") return "Broker signed off";
  if (status === "needs_fix") return "Broker asked for a revision";
  if (status === "pending_review") return "Waiting on broker sign-off";
  return "No broker sign-off yet";
}

export function describeDealFile(input: DealFileInput): DealFileSnapshot {
  const requirements = requirementsForStage(input.playbooks, input.stage);
  const items: FileItem[] = [];
  const documentRows: FileRow[] = [];

  for (const requirement of requirements.documents) {
    const file = latestDocument(requirement, input.documents, requirements.documents);
    const signatures = input.signatures.filter((signature) => signatureMatches(requirement, signature));
    const signed = signatures.some((signature) => signature.status === "completed" || signature.status === "signed");
    const pending = signatures.some((signature) => signature.status === "pending");
    let state: FileItem["state"];
    if (signed || (!requirement.signatureRequired && documentSatisfied(file))) state = "done";
    else if (file?.reviewStatus === "needs_fix") state = "needs_fix";
    else if (requirement.signatureRequired && (pending || documentSatisfied(file))) state = "pending_signature";
    else state = "missing";
    const item: FileItem = { key: checklistKeyForDocument(requirement.key), label: requirement.label, state, tone: toneFor(state) };
    items.push(item);
    documentRows.push({
      label: requirement.label,
      detail: file ? file.name : "Not in the file",
      stateLabel: stateLabel(state),
      tone: item.tone,
    });
  }

  const seenDocIds = new Set(documentRows.map((row) => row.label));
  for (const file of input.documents) {
    if (requirements.documents.some((requirement) => latestDocument(requirement, input.documents, requirements.documents)?.id === file.id)) continue;
    if (seenDocIds.has(file.name)) continue;
    documentRows.push({
      label: file.name,
      detail: file.category.replaceAll("_", " "),
      stateLabel: file.reviewStatus === "approved" ? "Uploaded" : file.reviewStatus === "needs_fix" ? "Needs a new copy" : "Uploaded, waiting on review",
      tone: file.reviewStatus === "needs_fix" ? "danger" : "neutral",
    });
  }

  for (const requirement of requirements.tasks) {
    if (!requirement.deadlineType) {
      items.push({ key: checklistKeyForTask(requirement.key), label: requirement.label, state: "open", tone: "neutral" });
      continue;
    }
    const row = input.deadlines.find((deadline) => deadline.type === requirement.deadlineType);
    const due = row?.dueDate?.slice(0, 10) ?? dueDateForTask(requirement, input);
    let state: FileItem["state"] = "open";
    if (row && CLOSED_DEADLINE.has(row.status)) state = "done";
    else if (!due) state = "missing";
    else if (due < input.today) state = "overdue";
    else if (due <= addDaysKey(input.today, 2)) state = "upcoming";
    else state = "later";
    items.push({ key: checklistKeyForTask(requirement.key), label: requirement.label, state, tone: toneFor(state) });
  }

  const oversightDocs = input.documents.map((file) => ({
    id: file.id,
    category: file.category,
    name: file.name,
    version: file.version,
    reviewStatus: file.reviewStatus,
    reviewNotes: null,
  }));
  if (needsBrokerSignOff(input.stage, input.complianceStatus, missingRequiredDocuments(input.stage, oversightDocs).length)) {
    items.push({ key: "sign_off", label: "Needs broker sign-off", state: "sign_off", tone: "warn" });
  }

  const summary: string[] = [];
  const inspectionOverdue = items.some((item) => item.state === "overdue" && /inspect/i.test(item.label))
    || input.deadlines.some((deadline) => deadline.type === "inspection" && !CLOSED_DEADLINE.has(deadline.status) && deadline.dueDate.slice(0, 10) < input.today);
  if (inspectionOverdue) summary.push("Inspection overdue");
  for (const item of items) {
    if (item.state !== "overdue" || /inspect/i.test(item.label)) continue;
    summary.push(`${item.label} overdue`);
  }
  const awaiting = items.filter((item) => item.state === "pending_signature").length;
  if (awaiting === 1) summary.push("1 document awaiting signature");
  if (awaiting > 1) summary.push(`${awaiting} documents awaiting signature`);
  const missingDocs = items.filter((item) => item.key.startsWith("doc:") && (item.state === "missing" || item.state === "needs_fix"));
  if (missingDocs.length === 1) summary.push(`${missingDocs[0]!.label} still needed`);
  if (missingDocs.length > 1) summary.push(`${missingDocs.length} documents still needed`);
  for (const item of items) {
    if (item.key.startsWith("task:") && item.state === "missing") summary.push(`${item.label} needs a date`);
  }
  if (items.some((item) => item.state === "sign_off")) summary.push("Needs broker sign-off");

  const deadlines = input.deadlines.map((deadline) => deadlineRow(deadline, deadlineLabel(deadline.type, requirements.tasks), input.today));
  const inspections = [
    ...deadlines.filter((row) => /inspect/i.test(row.label)),
    ...input.events
      .filter((event) => event.eventType === "inspection")
      .map((event) => eventRow(event, input.today)),
  ];

  return {
    propertyAddress: input.propertyAddress,
    stage: input.stage,
    stageLabel: stageLabel(input.stage),
    sideLabel: SIDE_LABELS[input.side] ?? "Deal",
    agentName: input.agentName,
    clients: input.clients,
    complianceStatus: input.complianceStatus,
    complianceLabel: complianceLabel(input.complianceStatus),
    complianceNotes: input.complianceNotes ?? null,
    summary,
    items,
    documents: documentRows,
    deadlines,
  inspections,
  appointments: input.events.filter((event) => event.status !== "canceled").map((event) => eventRow(event, input.today)),
};
}

function stateLabel(state: FileItem["state"]): string {
  switch (state) {
    case "done":
      return "In the file";
    case "pending_signature":
      return "Awaiting signature";
    case "needs_fix":
      return "Needs a new copy";
    case "missing":
      return "Missing";
    case "overdue":
      return "Overdue";
    case "upcoming":
      return "Due soon";
    case "sign_off":
      return "Needs broker sign-off";
    default:
      return "Open";
  }
}

function deadlineState(dueDate: string, status: string, today: string): { stateLabel: string; tone: FileTone } {
  if (CLOSED_DEADLINE.has(status)) return { stateLabel: status === "waived" ? "Waived" : "Completed", tone: "good" };
  const due = dueDate.slice(0, 10);
  if (due < today) return { stateLabel: "Overdue", tone: "danger" };
  if (due <= addDaysKey(today, 7)) return { stateLabel: "Upcoming", tone: "warn" };
  return { stateLabel: "On the calendar", tone: "neutral" };
}

function deadlineRow(deadline: FileDeadline, label: string, today: string): FileRow {
  const state = deadlineState(deadline.dueDate, deadline.status, today);
  return { label, detail: deadline.dueDate.slice(0, 10), stateLabel: state.stateLabel, tone: state.tone };
}

function eventRow(event: FileEvent, today: string): FileRow {
  const due = event.startAt.slice(0, 10);
  if (event.status === "completed") return { label: event.title, detail: due, stateLabel: "Completed", tone: "good" };
  if (event.status === "canceled") return { label: event.title, detail: due, stateLabel: "Canceled", tone: "neutral" };
  if (due < today) return { label: event.title, detail: due, stateLabel: "Overdue", tone: "danger" };
  if (due <= addDaysKey(today, 7)) return { label: event.title, detail: due, stateLabel: "Upcoming", tone: "warn" };
  return { label: event.title, detail: due, stateLabel: "Scheduled", tone: "neutral" };
}

export type ReminderAudience = "agent" | "coordinator" | "client";

export function reminderDraftText(input: {
  audience: ReminderAudience;
  recipientName: string;
  agentName: string;
  address: string;
  kind: "overdue" | "upcoming" | "unsigned";
  label: string;
  dueDate?: string | null;
}): { subject: string; body: string } {
  const who = input.recipientName.trim().split(/\s+/)[0] || "there";
  const agent = input.agentName.trim() || "your agent";
  const address = input.address.trim() || "the property";
  const label = input.label.trim() || "deadline";
  const due = input.dueDate?.slice(0, 10) || null;
  const subject = `${label} · ${address}`;
  const place = mentionPlace(label, address);
  if (input.audience === "client") {
    if (input.kind === "unsigned") {
      return { subject, body: `Hi ${who}, it's ${agent}. ${place} is still waiting on a signature. Call or text me if you want to walk through it.` };
    }
    if (input.kind === "overdue") {
      return { subject, body: `Hi ${who}, it's ${agent}. ${place} was due ${due ?? "earlier"}. Call or text me when you want to line up the next step.` };
    }
    return { subject, body: `Hi ${who}, it's ${agent}. ${place} is due ${due ?? "soon"}.` };
  }
  const tail = input.audience === "coordinator" ? "Review this draft before anyone is contacted. Nothing has been sent." : "This draft is for you to review. Nothing has been sent.";
  const subjectLine = input.audience === "coordinator" ? `${label} on ${agent}'s file at ${address}` : place;
  if (input.kind === "unsigned") {
    const line = input.audience === "coordinator" ? `${agent}'s file at ${address} still has ${label} waiting on a signature.` : `${place} is still waiting on a signature.`;
    return { subject, body: `${line} ${tail}` };
  }
  if (input.kind === "overdue") {
    return { subject, body: `${subjectLine} is overdue${due ? ` (due ${due})` : ""}. ${tail}` };
  }
  return { subject, body: `${subjectLine}${due ? ` (${due})` : ""}. ${tail}` };
}

function mentionPlace(label: string, address: string): string {
  const street = address.split(",")[0]?.trim().toLowerCase() ?? "";
  if (street.length > 3 && label.toLowerCase().includes(street)) return label;
  return `${label} for ${address}`;
}

/** Date-only deadlines inside the next 48 hours are today or tomorrow in the office timezone. */
export function deadlineInReminderWindow(dueDate: string, today: string): "overdue" | "upcoming" | null {
  const due = dueDate.slice(0, 10);
  if (due < today) return "overdue";
  if (due <= addDaysKey(today, 1)) return "upcoming";
  return null;
}
