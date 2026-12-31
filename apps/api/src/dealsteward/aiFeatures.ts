import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  PARTY_ROLES,
  addContractDays,
  addDaysKey,
  canSeeEveryDeal,
  type PartyRole,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { capReached } from "../services/ai/assist";
import { chatRequestBody } from "../services/ai/provider";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { phraseListingCopyDetailed } from "./ai";
import { brokerageZone, todayKey } from "./clock";
import { humanDate } from "./humanDate";
import { AUDIO_BYTE_LIMIT, aiAvailability, aiSourceLabel, audioFile, audioModelConfigured, audioModelName, completeForCompany, demoAiLocked, type AiLabelMode, dealstewardTokenBudget } from "./modelGate";
import { extractPdfText, renderApprovedPdf } from "./pdf";
import { applyStagePlaybook } from "./playbooks";

export type ContractExtraction = {
  key: string;
  label: string;
  value: string;
  quote: string;
  page: number;
  math: string | null;
};

export type ContractParty = { role: PartyRole; name: string; quote: string; page: number };

export type ContractRead = {
  fields: {
    buyer: string;
    seller: string;
    property: string;
    price: string;
    deposit: string;
    financing: string;
    effectiveDate: string;
    closingDate: string;
    inspectionDays: string;
  };
  extractions: ContractExtraction[];
  parties: ContractParty[];
  dayCounts: { inspectionDays?: number; financingDays?: number; appraisalDays?: number; titleEvidenceDays?: number; depositDays?: number };
  bindingDate: string;
  sourceLabel: string;
};

const FAIR_HOUSING: { test: RegExp; reason: string }[] = [
  { test: /\bno children\b|\bno kids\b|\badults only\b|\bsingles only\b|\bcouples only\b/i, reason: "Familial status" },
  { test: /\bperfect for families\b|\bgreat for families\b|\bfamily neighborhood\b|\bfamily-friendly neighborhood\b/i, reason: "Familial status or steering" },
  { test: /\bwhite (neighborhood|community|buyers|families)\b|\bblack (neighborhood|community|buyers)\b|\basian (neighborhood|community)\b|\bhispanic (neighborhood|community)\b/i, reason: "Race or national origin" },
  { test: /\bchristian (community|neighborhood)\b|\bjewish (community|neighborhood)\b|\bmuslim (community|neighborhood)\b|\bnear the (church|synagogue|mosque)\b/i, reason: "Religion" },
  { test: /\bexclusive (neighborhood|community|area)\b|\byou people\b|\bthose people\b/i, reason: "Steering" },
  { test: /\bhandicapped\b|\bdisabled (buyers|tenants|people)\b/i, reason: "Disability" },
  { test: /\bmales only\b|\bfemales only\b|\bno gays\b/i, reason: "Sex or sexual orientation" },
];

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function sourceLabel(mode: AiLabelMode): string {
  return aiSourceLabel(mode);
}

async function maybeModel(deps: AppDeps, user: SessionUser, system: string, userText: string, maxTokens: number): Promise<{ text: string | null; mode: AiLabelMode }> {
  return completeForCompany(deps, user, { system, user: userText, maxTokens });
}

function officeToday(deps: AppDeps, user: SessionUser): string {
  return todayKey(deps.now(), brokerageZone(deps.db, user.companyId, user.id));
}

function blankFields(): ContractRead["fields"] {
  return { buyer: "", seller: "", property: "", price: "", deposit: "", financing: "", effectiveDate: "", closingDate: "", inspectionDays: "" };
}

function grabLine(source: string, label: string): string {
  return source.match(new RegExp(`^${label}:\\s*(.+)$`, "im"))?.[1]?.trim() ?? "";
}

function pageOf(source: string, quote: string, pages?: { page: number; text: string }[]): number {
  if (!quote) return 1;
  const found = pages?.find((item) => item.text.includes(quote));
  if (found) return found.page;
  const before = source.split(quote)[0] ?? "";
  const marks = [...before.matchAll(/---\s*page\s+(\d+)\s*---/gi)];
  const last = marks.at(-1);
  return last ? Number(last[1]) : 1;
}

function isoDate(raw: string): string {
  const value = raw.trim();
  const iso = value.match(/\d{4}-\d{2}-\d{2}/);
  if (iso) return iso[0];
  const slash = value.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slash) return `${slash[3]}-${slash[1].padStart(2, "0")}-${slash[2].padStart(2, "0")}`;
  const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const named = value.match(/(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2}),?\s+(\d{4})/i);
  if (!named) return "";
  const month = months.indexOf(named[1].toLowerCase()) + 1;
  return `${named[3]}-${String(month).padStart(2, "0")}-${named[2].padStart(2, "0")}`;
}

function lineMatching(source: string, pattern: RegExp): string {
  return source.split(/\n/).map((line) => line.trim()).find((line) => pattern.test(line)) ?? "";
}

function dayMath(days: number, effective: string): { due: string; math: string } {
  const due = addContractDays(effective, days, "calendar", "weekend_and_holiday");
  return {
    due,
    math: `${days} calendar days after Effective Date ${effective} = ${due} (${humanDate(due)}). Weekends and federal holidays roll to the next open day.`,
  };
}

/** Deterministic contract read. Values come only from the uploaded text. */
export function extractContractRules(source: string, pages?: { page: number; text: string }[]): Omit<ContractRead, "sourceLabel"> & { sourceLabel?: string } {
  const fields = blankFields();
  fields.buyer = grabLine(source, "Buyer");
  fields.seller = grabLine(source, "Seller");
  fields.property = grabLine(source, "Property") || grabLine(source, "Property address");
  fields.price = grabLine(source, "Price") || grabLine(source, "Purchase price");
  fields.deposit = grabLine(source, "Deposit") || grabLine(source, "Escrow deposit");
  fields.financing = grabLine(source, "Financing");
  fields.effectiveDate = isoDate(grabLine(source, "Effective") || grabLine(source, "Effective Date") || grabLine(source, "Effective date"));
  fields.closingDate = isoDate(grabLine(source, "Closing") || grabLine(source, "Closing date") || grabLine(source, "Closing Date"));
  fields.inspectionDays = (grabLine(source, "Inspection days").match(/\d+/)?.[0] ?? "");
  const bindingRaw = grabLine(source, "Binding date") || grabLine(source, "Binding Date");
  const bindingDate = isoDate(bindingRaw);
  const extractions: ContractExtraction[] = [];
  const push = (key: string, label: string, value: string, quote: string, math: string | null) => {
    if (!value || !quote) return;
    extractions.push({ key, label, value, quote, page: pageOf(source, quote, pages), math });
  };
  if (fields.buyer) push("buyer", "Buyer", fields.buyer, lineMatching(source, /^buyer\s*:/i), null);
  if (fields.seller) push("seller", "Seller", fields.seller, lineMatching(source, /^seller\s*:/i), null);
  if (fields.property) push("property", "Property", fields.property, lineMatching(source, /^property/i), null);
  if (fields.price) push("price", "Purchase price", fields.price, lineMatching(source, /^(price|purchase price)\s*:/i), null);
  if (fields.deposit) push("deposit", "Escrow deposit", fields.deposit, lineMatching(source, /^(deposit|escrow deposit)\s*:/i), null);
  if (fields.financing) push("financing", "Financing", fields.financing, lineMatching(source, /^financing\s*:/i), null);
  if (fields.effectiveDate) push("effectiveDate", "Effective date", fields.effectiveDate, lineMatching(source, /^effective/i), null);
  if (bindingDate) push("bindingDate", "Binding date", bindingDate, lineMatching(source, /^binding date/i), null);
  if (fields.closingDate) push("closingDate", "Closing date", fields.closingDate, lineMatching(source, /^closing/i), null);

  const dayCounts: ContractRead["dayCounts"] = {};
  const periods: { key: keyof ContractRead["dayCounts"]; label: string; pattern: RegExp }[] = [
    { key: "depositDays", label: "Escrow deposit due", pattern: /deposit due|earnest money due|escrow deposit due/i },
    { key: "inspectionDays", label: "Inspection period", pattern: /inspection/i },
    { key: "financingDays", label: "Financing and loan approval", pattern: /financing|loan approval/i },
    { key: "appraisalDays", label: "Appraisal", pattern: /appraisal/i },
    { key: "titleEvidenceDays", label: "Title", pattern: /title/i },
  ];
  for (const line of source.split(/\n/).map((item) => item.trim()).filter(Boolean)) {
    const days = Number(line.match(/(\d+)\s+days?/i)?.[1] ?? (line.match(/inspection days:\s*(\d+)/i)?.[1] ?? ""));
    if (!Number.isFinite(days) || days <= 0) continue;
    const period = periods.find((item) => item.pattern.test(line));
    if (!period || dayCounts[period.key]) continue;
    dayCounts[period.key] = days;
    if (period.key === "inspectionDays") fields.inspectionDays = String(days);
    if (fields.effectiveDate) {
      const counted = dayMath(days, fields.effectiveDate);
      push(period.key, period.label, counted.due, line, counted.math);
    } else {
      push(period.key, period.label, `${days} days`, line, "This count needs an effective date before it can be turned into a calendar day.");
    }
  }

  const parties: ContractParty[] = [];
  const partyLines: { role: PartyRole; pattern: RegExp }[] = [
    { role: "buyer", pattern: /^buyer\s*:/i },
    { role: "seller", pattern: /^seller\s*:/i },
    { role: "lender", pattern: /^lender\s*:/i },
    { role: "title", pattern: /^title company\s*:/i },
  ];
  for (const line of source.split(/\n/).map((item) => item.trim())) {
    const direct = partyLines.find((item) => item.pattern.test(line));
    if (direct) {
      const name = line.split(":").slice(1).join(":").trim();
      if (name) parties.push({ role: direct.role, name, quote: line, page: pageOf(source, line, pages) });
      continue;
    }
    if (/^buyer'?s agent\s*:/i.test(line) || /^seller'?s agent\s*:/i.test(line)) {
      const name = line.split(":").slice(1).join(":").trim();
      if (name) parties.push({ role: "co_op_agent", name: name.split(",")[0].trim(), quote: line, page: pageOf(source, line, pages) });
    }
  }
  return { fields, extractions, parties, dayCounts, bindingDate, sourceLabel: sourceLabel("unconfigured") };
}

function grounded(value: string, source: string): boolean {
  const needle = value.trim().toLowerCase();
  if (needle.length < 2) return false;
  return source.toLowerCase().includes(needle);
}

export async function interpretContract(deps: AppDeps, user: SessionUser, source: string, pages?: { page: number; text: string }[]): Promise<ContractRead> {
  const rules = extractContractRules(source, pages);
  const model = await maybeModel(
    deps,
    user,
    "Extract contract facts as JSON with keys buyer, seller, property, price, deposit, financing, effectiveDate, closingDate, inspectionDays, bindingDate, lender, titleCompany, buyerAgent, sellerAgent. Copy only text that appears in the notes. Use empty strings when unknown. Add quotes as an object of the same keys. Do not invent numbers or dates.",
    source.slice(0, 12000),
    700,
  );
  if (!model.text) return { ...rules, sourceLabel: sourceLabel(model.mode) };
  try {
    const start = model.text.indexOf("{");
    const end = model.text.lastIndexOf("}");
    const parsed = JSON.parse(model.text.slice(start, end + 1)) as Record<string, unknown>;
    const fields = { ...rules.fields };
    for (const key of Object.keys(fields) as (keyof ContractRead["fields"])[]) {
      const value = text(parsed[key]);
      if (!fields[key] && value && grounded(value, source)) fields[key] = key.endsWith("Date") ? isoDate(value) || value : value;
    }
    return { ...rules, fields, sourceLabel: sourceLabel("model") };
  } catch {
    return { ...rules, sourceLabel: sourceLabel("failed") };
  }
}

export function pdfPages(pdf: Buffer): { page: number; text: string }[] {
  const whole = extractPdfText(pdf);
  if (!whole) return [];
  return [{ page: 1, text: whole }];
}

async function readScannedImage(deps: AppDeps, user: SessionUser, bytes: Buffer, contentType: string): Promise<{ text: string; mode: AiLabelMode }> {
  const gate = aiAvailability(deps, user);
  if (gate !== "ready") return { text: "", mode: gate };
  try {
    const model = process.env.AI_MODEL!.trim();
    const key = process.env.AI_API_KEY!.trim();
    const base = (process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(chatRequestBody(model, [
        { role: "system", content: "Transcribe the visible words on this scanned real-estate page. Plain text only. Do not add clauses that are not on the page." },
        { role: "user", content: [{ type: "text", text: "Transcribe this page." }, { type: "image_url", image_url: { url: `data:${contentType};base64,${bytes.toString("base64")}` } }] },
      ], undefined, dealstewardTokenBudget(1200))),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { text: "", mode: "failed" };
    const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content?.trim() || "";
    return { text, mode: text ? "model" : "failed" };
  } catch {
    return { text: "", mode: "failed" };
  }
}

export async function buildContractRead(deps: AppDeps, user: SessionUser, body: Record<string, unknown>): Promise<ContractRead & { note: string }> {
  const pasted = text(body.text);
  const contentType = text(body.contentType) || "application/pdf";
  const bytes = Buffer.from(text(body.fileBase64), "base64");
  if (pasted.length < 8 && bytes.length < 8) throw new ApiError(400, "BAD_REQUEST", "Upload the contract PDF or paste the contract text.");
  let source = pasted;
  let pages = pasted ? undefined : bytes.length >= 8 && !contentType.startsWith("image/") ? pdfPages(bytes) : undefined;
  let mode: AiLabelMode = "unconfigured";
  if (!source && contentType.startsWith("image/")) {
    const scanned = await readScannedImage(deps, user, bytes, contentType);
    source = scanned.text;
    mode = scanned.mode;
  } else if (!source) {
    source = extractPdfText(bytes);
  }
  if (!source.trim()) {
    const empty = extractContractRules("");
    return {
      ...empty,
      sourceLabel: contentType.startsWith("image/") ? sourceLabel(mode) : "Rule-based — no readable text in that file. Paste the contract text.",
      note: "Nothing is saved onto the deal until you confirm each field.",
    };
  }
  const read = await interpretContract(deps, user, source, pages);
  return { ...read, note: "Nothing is saved onto the deal until you confirm each field. Check the quote and the day-count math before you save." };
}

type StoredRead = ContractRead["fields"] & {
  extractions?: ContractExtraction[];
  parties?: ContractParty[];
  dayCounts?: ContractRead["dayCounts"];
  bindingDate?: string;
  sourceLabel?: string;
};

export function applyConfirmedContract(deps: AppDeps, user: SessionUser, dealId: string, stored: StoredRead): { parties: number; tasksApplied: true } {
  assertDeal(deps.db, user, dealId);
  const now = deps.now().toISOString();
  if (stored.bindingDate && /^\d{4}-\d{2}-\d{2}$/.test(stored.bindingDate)) {
    run(deps.db, `UPDATE deals SET binding_date = ?, updated_at = ? WHERE id = ? AND company_id = ?`, stored.bindingDate, now, dealId, user.companyId);
  }
  const side = one<{ side: string }>(deps.db, `SELECT side FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId)?.side ?? "buyer";
  let parties = 0;
  for (const party of stored.parties ?? []) {
    if (!PARTY_ROLES.includes(party.role)) continue;
    if (party.role === "co_op_agent") {
      const ours = side === "seller" ? /buyer'?s agent/i.test(party.quote) : /seller'?s agent/i.test(party.quote);
      if (!ours && /agent/i.test(party.quote)) continue;
    }
    const existing = one<{ id: string }>(deps.db, `SELECT id FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role = ?`, user.companyId, dealId, party.role);
    if (existing) run(deps.db, `UPDATE deal_parties SET name = ? WHERE id = ? AND company_id = ?`, party.name, existing.id, user.companyId);
    else {
      run(
        deps.db,
        `INSERT INTO deal_parties (id, deal_id, company_id, role, name, sms_consent_status) VALUES (?, ?, ?, ?, ?, 'unknown')`,
        id("dpty"),
        dealId,
        user.companyId,
        party.role,
        party.name,
      );
    }
    parties += 1;
  }
  if (stored.deposit) {
    const escrow = one<{ id: string; basis: string | null }>(deps.db, `SELECT id, basis FROM deal_deadlines WHERE company_id = ? AND deal_id = ? AND type = 'escrow'`, user.companyId, dealId);
    if (escrow) run(deps.db, `UPDATE deal_deadlines SET basis = ? WHERE id = ? AND company_id = ?`, `${escrow.basis || "Deposit due"}. Amount ${stored.deposit}`, escrow.id, user.companyId);
  }
  applyStagePlaybook(deps.db, user.companyId, dealId, deps.now());
  return { parties, tasksApplied: true };
}

function visibleSql(user: SessionUser): { sql: string; params: string[] } {
  if (canSeeEveryDeal(user.role)) return { sql: "", params: [] };
  return { sql: " AND agent_id = ?", params: [user.id] };
}

type DealLite = { id: string; property_address: string; stage: string; side: string; agent_id: string; closing_date: string | null; created_at: string };

function visibleDeals(db: DB, user: SessionUser): DealLite[] {
  const scope = visibleSql(user);
  return many<DealLite>(db, `SELECT id, property_address, stage, side, agent_id, closing_date, created_at FROM deals WHERE company_id = ? AND status = 'active'${scope.sql}`, user.companyId, ...scope.params);
}

function addressOf(value: string): string {
  const trimmed = value.trim();
  return trimmed || "Address TBD";
}

export type RiskAlert = {
  id: string;
  dealId: string;
  address: string;
  type: string;
  dueDate: string;
  humanDue: string;
  reason: string;
  partyId: string | null;
  partyName: string | null;
  sourceLabel: string;
};

const RISK_DOCS: Record<string, { category: string; name: RegExp; reason: string }> = {
  inspection: { category: "inspection_report", name: /inspection/i, reason: "Inspection period is coming up and there is no inspection report on the file." },
  financing: { category: "other", name: /loan|financing|pre-?approv|approval/i, reason: "Financing is due and there is no loan approval document on the file." },
  appraisal: { category: "appraisal", name: /appraisal/i, reason: "Appraisal is due and there is no appraisal on the file." },
  title: { category: "title_commitment", name: /title/i, reason: "Title is due and there is no title document on the file." },
  escrow: { category: "earnest_money_receipt", name: /earnest|escrow deposit|deposit receipt/i, reason: "The escrow deposit is due and there is no deposit receipt on the file." },
};

export function riskAlertsFor(deps: AppDeps, user: SessionUser): RiskAlert[] {
  const deals = visibleDeals(deps.db, user);
  if (deals.length === 0) return [];
  const ids = deals.map((deal) => deal.id);
  const today = officeToday(deps, user);
  const until = addDaysKey(today, 7);
  const deadlines = many<{ id: string; deal_id: string; type: string; due_date: string }>(
    deps.db,
    `SELECT id, deal_id, type, due_date FROM deal_deadlines WHERE company_id = ? AND status = 'pending' AND deal_id IN (${ids.map(() => "?").join(",")}) AND due_date <= ?`,
    user.companyId,
    ...ids,
    until,
  );
  const docs = many<{ deal_id: string; category: string; name: string }>(
    deps.db,
    `SELECT deal_id, category, name FROM deal_documents WHERE company_id = ? AND deal_id IN (${ids.map(() => "?").join(",")})`,
    user.companyId,
    ...ids,
  );
  const parties = many<{ id: string; deal_id: string; role: string; name: string }>(
    deps.db,
    `SELECT id, deal_id, role, name FROM deal_parties WHERE company_id = ? AND deal_id IN (${ids.map(() => "?").join(",")})`,
    user.companyId,
    ...ids,
  );
  const alerts: RiskAlert[] = [];
  for (const row of deadlines) {
    const rule = RISK_DOCS[row.type];
    if (!rule) continue;
    const onFile = docs.filter((doc) => doc.deal_id === row.deal_id);
    const present = onFile.some((doc) => doc.category === rule.category || rule.name.test(doc.name));
    if (present) continue;
    const deal = deals.find((item) => item.id === row.deal_id);
    if (!deal) continue;
    const party = parties.find((item) => item.deal_id === row.deal_id && (item.role === "buyer" || item.role === "seller")) ?? parties.find((item) => item.deal_id === row.deal_id);
    alerts.push({
      id: `risk_${row.deal_id}_${row.type}`,
      dealId: row.deal_id,
      address: addressOf(deal.property_address),
      type: row.type,
      dueDate: row.due_date.slice(0, 10),
      humanDue: humanDate(row.due_date),
      reason: rule.reason,
      partyId: party?.id ?? null,
      partyName: party?.name ?? null,
      sourceLabel: sourceLabel("unconfigured"),
    });
  }
  return alerts.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

function insertDraft(deps: AppDeps, user: SessionUser, party: { id: string; deal_id: string }, channel: "sms" | "email", body: string, subject: string | null, key: string | null) {
  const messageId = id("dmsg");
  run(
    deps.db,
    `INSERT INTO deal_messages (
      id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft, provider_message_id, quiet_hours_warning, created_at
    ) VALUES (?, ?, ?, ?, ?, 'outbound', ?, ?, 'draft', 1, 1, ?, 0, ?)`,
    messageId,
    user.companyId,
    party.deal_id,
    party.id,
    channel,
    body,
    subject,
    key,
    deps.now().toISOString(),
  );
  return { id: messageId, status: "draft" as const, aiDraft: true, sent: false as const };
}

export function draftRiskAlert(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const dealId = text(body.dealId);
  const type = text(body.type);
  assertDeal(deps.db, user, dealId);
  const alert = riskAlertsFor(deps, user).find((item) => item.dealId === dealId && item.type === type);
  if (!alert) throw new ApiError(404, "NOT_FOUND", "That alert is not on a file you can open.");
  const partyId = text(body.partyId) || alert.partyId;
  if (!partyId) throw new ApiError(400, "BAD_REQUEST", "Add a person on the deal before drafting a message.");
  const party = one<{ id: string; deal_id: string; name: string }>(deps.db, `SELECT id, deal_id, name FROM deal_parties WHERE id = ? AND company_id = ?`, partyId, user.companyId);
  if (!party || party.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "That person is not on this deal.");
  const channel = text(body.channel) === "email" ? "email" : "sms";
  const message = `Hi ${party.name}, it's ${user.name}. A quick note on ${alert.address}: the ${type.replaceAll("_", " ")} date is ${alert.humanDue}. ${alert.reason} Tell me if you want me to line up the next step.`;
  const draft = insertDraft(deps, user, party, channel, message, channel === "email" ? `${alert.address} — ${type.replaceAll("_", " ")}` : null, `risk:${alert.id}`);
  return { ...draft, alert, sourceLabel: alert.sourceLabel };
}

function missingLabels(db: DB, companyId: string, deal: DealLite): string[] {
  const required = deal.side === "seller" ? ["Listing agreement", "Disclosures", "Contract"] : ["Contract", "Inspection", "Financing", "Appraisal", "Title"];
  const docs = many<{ name: string }>(db, `SELECT name FROM deal_documents WHERE company_id = ? AND deal_id = ?`, companyId, deal.id);
  return required.filter((label) => !docs.some((doc) => doc.name.toLowerCase().includes(label.toLowerCase())));
}

export async function morningBriefing(deps: AppDeps, user: SessionUser) {
  const deals = visibleDeals(deps.db, user);
  const today = officeToday(deps, user);
  const ids = deals.map((deal) => deal.id);
  const dueToday = ids.length === 0 ? [] : many<{ deal_id: string; type: string; due_date: string }>(
    deps.db,
    `SELECT deal_id, type, due_date FROM deal_deadlines WHERE company_id = ? AND status = 'pending' AND due_date = ? AND deal_id IN (${ids.map(() => "?").join(",")})`,
    user.companyId,
    today,
    ...ids,
  );
  const quietDays = 7;
  const quietBefore = addDaysKey(today, -quietDays);
  const parties = ids.length === 0 ? [] : many<{ id: string; deal_id: string; name: string; role: string }>(
    deps.db,
    `SELECT id, deal_id, name, role FROM deal_parties WHERE company_id = ? AND role IN ('buyer', 'seller') AND deal_id IN (${ids.map(() => "?").join(",")})`,
    user.companyId,
    ...ids,
  );
  const quietClients = parties.flatMap((party) => {
    const last = one<{ created_at: string }>(
      deps.db,
      `SELECT created_at FROM deal_messages WHERE company_id = ? AND party_id = ? AND status != 'draft' AND direction IN ('outbound', 'inbound') ORDER BY created_at DESC LIMIT 1`,
      user.companyId,
      party.id,
    );
    const stamp = last?.created_at.slice(0, 10) ?? "";
    if (stamp && stamp >= quietBefore) return [];
    const deal = deals.find((item) => item.id === party.deal_id);
    if (!deal) return [];
    return [{ dealId: deal.id, address: addressOf(deal.property_address), partyId: party.id, name: party.name, lastContact: stamp || null }];
  });
  const missingDocuments = deals
    .filter((deal) => deal.stage !== "lead" && deal.stage !== "closed")
    .map((deal) => ({ dealId: deal.id, address: addressOf(deal.property_address), missing: missingLabels(deps.db, user.companyId, deal) }))
    .filter((row) => row.missing.length > 0);
  const atRisk = riskAlertsFor(deps, user);
  const lines = [
    `Good morning. Here is ${humanDate(today)} for your files.`,
    dueToday.length ? `Due today: ${dueToday.map((row) => `${addressOf(deals.find((deal) => deal.id === row.deal_id)?.property_address || "")} ${row.type.replaceAll("_", " ")}`).join("; ")}.` : "Nothing is due today.",
    atRisk.length ? `At risk in the next 7 days: ${atRisk.map((row) => `${row.address} ${row.type.replaceAll("_", " ")} on ${row.humanDue}`).join("; ")}.` : "No missing-document risks in the next 7 days.",
    missingDocuments.length ? `Files with missing documents: ${missingDocuments.map((row) => `${row.address} (${row.missing.join(", ")})`).join("; ")}.` : "No missing document list on your open files.",
    quietClients.length ? `Not contacted in ${quietDays} days: ${quietClients.map((row) => `${row.name} on ${row.address}`).join("; ")}.` : `Every client has a message in the last ${quietDays} days.`,
  ];
  let digest = lines.join(" ");
  const model = await maybeModel(deps, user, "Rewrite the FACTS as a short morning note. Do not add addresses, dates, or names that are not in the FACTS. Do not say anything was sent.", lines.join("\n"), 400);
  let usedModel = false;
  if (model.text) {
    const invented = (model.text.match(/\d{4}-\d{2}-\d{2}/g) ?? []).some((date) => !lines.join(" ").includes(date));
    if (!invented) {
      digest = model.text;
      usedModel = model.mode === "model";
    }
  }
  const payload = {
    day: today,
    digest,
    dueToday: dueToday.map((row) => ({
      dealId: row.deal_id,
      address: addressOf(deals.find((deal) => deal.id === row.deal_id)?.property_address || ""),
      type: row.type,
      dueDate: row.due_date,
      humanDue: humanDate(row.due_date),
    })),
    atRisk,
    missingDocuments,
    quietClients,
    sourceLabel: sourceLabel(usedModel ? "model" : model.mode === "model" ? "failed" : model.mode),
    sending: false,
  };
  run(
    deps.db,
    `INSERT INTO deal_briefings (user_id, company_id, day, payload_json, source_label, email_draft, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET payload_json = excluded.payload_json, source_label = excluded.source_label`,
    user.id,
    user.companyId,
    today,
    JSON.stringify(payload),
    payload.sourceLabel,
    deps.now().toISOString(),
  );
  return payload;
}

export function saveBriefingEmailDraft(deps: AppDeps, user: SessionUser) {
  const today = officeToday(deps, user);
  const row = one<{ payload_json: string }>(deps.db, `SELECT payload_json FROM deal_briefings WHERE user_id = ? AND company_id = ? AND day = ?`, user.id, user.companyId, today);
  const digest = row ? (JSON.parse(row.payload_json) as { digest?: string }).digest : null;
  const body = digest || "Your morning briefing is ready to review.";
  run(deps.db, `UPDATE deal_briefings SET email_draft = ? WHERE user_id = ? AND company_id = ? AND day = ?`, body, user.id, user.companyId, today);
  return { status: "draft" as const, sent: false as const, body, note: "This email is a draft for you. It is not sent." };
}

export async function runMorningBriefingJob(deps: AppDeps): Promise<{ users: number; emailDrafts: number; sending: false }> {
  const any = one(deps.db, `SELECT id FROM deals LIMIT 1`);
  if (!any) return { users: 0, emailDrafts: 0, sending: false };
  const people = many<{ id: string; company_id: string; name: string; email: string; role: string }>(
    deps.db,
    `SELECT DISTINCT u.id, u.company_id, u.name, u.email, u.role FROM users u
     JOIN deals d ON d.company_id = u.company_id AND d.status = 'active' AND (d.agent_id = u.id OR u.role = 'owner')
     WHERE u.active = 1`,
  );
  let users = 0;
  let emailDrafts = 0;
  const queueEmail = process.env.DEALSTEWARD_BRIEFING_EMAIL === "1";
  for (const person of people) {
    const user: SessionUser = { id: person.id, companyId: person.company_id, officeId: null, name: person.name, email: person.email, phone: null, role: person.role as SessionUser["role"], notes: null, crewIds: [], mustChangePassword: false };
    const today = officeToday(deps, user);
    const have = one(deps.db, `SELECT user_id FROM deal_briefings WHERE user_id = ? AND day = ?`, user.id, today);
    if (have && process.env.DEALSTEWARD_BRIEFING_FORCE !== "1") continue;
    await morningBriefing(deps, user);
    users += 1;
    if (queueEmail) {
      saveBriefingEmailDraft(deps, user);
      emailDrafts += 1;
    }
  }
  return { users, emailDrafts, sending: false };
}

type Issue = { title: string; severity: "material" | "moderate" | "minor"; costRange: string | null; quote: string };

function issuesFromReport(source: string): Issue[] {
  const issues: Issue[] = [];
  for (const line of source.split(/\n/).map((item) => item.trim()).filter(Boolean)) {
    const severity = /^material\b/i.test(line) ? "material" : /^moderate\b/i.test(line) ? "moderate" : /^minor\b/i.test(line) ? "minor" : null;
    if (!severity) continue;
    const money = line.match(/\$[\d,]+(?:\s*(?:to|-)\s*\$[\d,]+)?/);
    issues.push({
      title: line.replace(/^(material|moderate|minor)\s*[:\-]\s*/i, "").replace(/\s*Cost:.*$/i, "").trim(),
      severity,
      costRange: money ? money[0] : null,
      quote: line,
    });
  }
  return issues;
}

function repairRequestFrom(address: string, issues: Issue[]): string {
  const rows = issues.filter((issue) => issue.severity !== "minor").map((issue) => `- ${issue.title}${issue.costRange ? ` (cost stated in the report: ${issue.costRange})` : " (cost not stated in the report)"}`);
  return [
    `Repair request notes for ${address}.`,
    "This is DealSteward's own summary for the agent to edit. It is not a licensed form.",
    rows.length ? rows.join("\n") : "No material items were listed.",
    "Please review and tell me which items you want to request.",
  ].join("\n");
}

export async function summarizeInspection(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = assertDeal(deps.db, user, dealId);
  const pasted = text(body.text);
  const bytes = Buffer.from(text(body.fileBase64), "base64");
  const source = pasted || (bytes.length >= 8 ? extractPdfText(bytes) : "");
  if (source.trim().length < 8) throw new ApiError(400, "BAD_REQUEST", "Upload the inspection PDF or paste the report text.");
  let issues = issuesFromReport(source);
  let mode: AiLabelMode = "unconfigured";
  const model = await maybeModel(
    deps,
    user,
    "List material inspection issues as JSON {issues:[{title,severity,costRange,quote}]}. severity is material, moderate, or minor. costRange is null unless a dollar amount is in the quote. quote must be copied from the report. Do not invent costs.",
    source.slice(0, 12000),
    800,
  );
  mode = model.mode;
  if (model.text) {
    try {
      const start = model.text.indexOf("{");
      const end = model.text.lastIndexOf("}");
      const parsed = JSON.parse(model.text.slice(start, end + 1)) as { issues?: { title?: string; severity?: string; costRange?: string | null; quote?: string }[] };
      const kept = (parsed.issues ?? []).flatMap((issue) => {
        const quote = text(issue.quote);
        if (!quote || !source.includes(quote)) return [];
        const severity: Issue["severity"] = issue.severity === "material" || issue.severity === "moderate" || issue.severity === "minor" ? issue.severity : "moderate";
        const cost = text(issue.costRange);
        return [{ title: text(issue.title) || quote, severity, costRange: cost && quote.includes(cost.replace(/[^0-9]/g, "").slice(0, 3)) ? cost : (quote.match(/\$[\d,]+(?:\s*(?:to|-)\s*\$[\d,]+)?/)?.[0] ?? null), quote }];
      });
      if (kept.length) issues = kept;
      else if (mode === "model") mode = "failed";
    } catch {
      mode = "failed";
    }
  }
  const repairRequest = repairRequestFrom(addressOf(deal.property_address), issues);
  const artifactId = id("art");
  const now = deps.now().toISOString();
  const payload = { issues, repairRequest, address: addressOf(deal.property_address) };
  run(
    deps.db,
    `INSERT INTO deal_ai_artifacts (id, company_id, deal_id, user_id, kind, payload_json, source_label, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'inspection', ?, ?, 'draft', ?, ?)`,
    artifactId,
    user.companyId,
    dealId,
    user.id,
    JSON.stringify(payload),
    sourceLabel(mode),
    now,
    now,
  );
  const pdf = renderApprovedPdf("Inspection summary", [
    `Inspection summary for ${addressOf(deal.property_address)}`,
    "DealSteward notes. Not a licensed inspection form.",
    ...issues.map((issue) => `${issue.severity}: ${issue.title}${issue.costRange ? ` — ${issue.costRange}` : " — cost not stated"}`),
  ]);
  const docId = id("ddoc");
  const folder = path.join(deps.uploadDir, "dealsteward", user.companyId, "documents");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, docId), pdf);
  run(
    deps.db,
    `INSERT INTO deal_documents (
      id, company_id, deal_id, category, name, version, storage_path, file_url, sha256, content_type, uploaded_by, review_status, created_at
    ) VALUES (?, ?, ?, 'inspection_report', 'Inspection summary', 1, ?, ?, ?, 'application/pdf', ?, 'pending_review', ?)`,
    docId,
    user.companyId,
    dealId,
    path.join(folder, docId),
    `/dealsteward/documents/${docId}/file`,
    createHash("sha256").update(pdf).digest("hex"),
    user.id,
    now,
  );
  return { id: artifactId, ...payload, documentId: docId, sourceLabel: sourceLabel(mode), saved: true };
}

export function updateInspectionSummary(deps: AppDeps, user: SessionUser, dealId: string, artifactId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const row = one<{ payload_json: string; source_label: string }>(deps.db, `SELECT payload_json, source_label FROM deal_ai_artifacts WHERE id = ? AND company_id = ? AND deal_id = ? AND kind = 'inspection'`, artifactId, user.companyId, dealId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "That inspection summary was not found.");
  const payload = JSON.parse(row.payload_json) as { issues: Issue[]; repairRequest: string; address: string };
  if (typeof body.repairRequest === "string") payload.repairRequest = body.repairRequest;
  run(deps.db, `UPDATE deal_ai_artifacts SET payload_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(payload), deps.now().toISOString(), artifactId, user.companyId);
  return { id: artifactId, ...payload, sourceLabel: row.source_label };
}

export function inspectionRepairDraft(deps: AppDeps, user: SessionUser, dealId: string, artifactId: string) {
  assertDeal(deps.db, user, dealId);
  const row = one<{ payload_json: string }>(deps.db, `SELECT payload_json FROM deal_ai_artifacts WHERE id = ? AND company_id = ? AND deal_id = ? AND kind = 'inspection'`, artifactId, user.companyId, dealId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "That inspection summary was not found.");
  const payload = JSON.parse(row.payload_json) as { repairRequest: string };
  const party = one<{ id: string; deal_id: string; name: string }>(deps.db, `SELECT id, deal_id, name FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role IN ('seller', 'co_op_agent', 'buyer') ORDER BY CASE role WHEN 'co_op_agent' THEN 0 WHEN 'seller' THEN 1 ELSE 2 END LIMIT 1`, user.companyId, dealId);
  if (!party) throw new ApiError(400, "BAD_REQUEST", "Add the other agent or the seller before drafting a repair request.");
  return insertDraft(deps, user, party, "email", payload.repairRequest, "Repair request for review", `inspection:${artifactId}`);
}

export function getInspectionSummary(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const row = one<{ id: string; payload_json: string; source_label: string }>(deps.db, `SELECT id, payload_json, source_label FROM deal_ai_artifacts WHERE company_id = ? AND deal_id = ? AND kind = 'inspection' ORDER BY created_at DESC LIMIT 1`, user.companyId, dealId);
  if (!row) return { summary: null };
  return { summary: { id: row.id, ...(JSON.parse(row.payload_json) as object), sourceLabel: row.source_label } };
}

export function statusUpdateSetting(deps: AppDeps, user: SessionUser, dealId: string, enabled?: boolean) {
  assertDeal(deps.db, user, dealId);
  if (enabled !== undefined) {
    run(
      deps.db,
      `INSERT INTO deal_ai_settings (deal_id, company_id, weekly_status, quiet_days, updated_at) VALUES (?, ?, ?, 7, ?)
       ON CONFLICT(deal_id) DO UPDATE SET weekly_status = excluded.weekly_status, updated_at = excluded.updated_at`,
      dealId,
      user.companyId,
      enabled ? 1 : 0,
      deps.now().toISOString(),
    );
  }
  const row = one<{ weekly_status: number }>(deps.db, `SELECT weekly_status FROM deal_ai_settings WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  return { enabled: row?.weekly_status === 1, sent: false };
}

export function queueStatusUpdates(deps: AppDeps, user: SessionUser) {
  const deals = visibleDeals(deps.db, user).filter((deal) => deal.stage !== "closed" && deal.stage !== "lead");
  const drafts: { id: string; dealId: string; status: "draft" }[] = [];
  const week = officeToday(deps, user);
  for (const deal of deals) {
    const setting = one<{ weekly_status: number }>(deps.db, `SELECT weekly_status FROM deal_ai_settings WHERE deal_id = ? AND company_id = ?`, deal.id, user.companyId);
    if (setting?.weekly_status !== 1) continue;
    const party = one<{ id: string; deal_id: string; name: string; role: string }>(deps.db, `SELECT id, deal_id, name, role FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role IN ('buyer', 'seller') ORDER BY role LIMIT 1`, user.companyId, deal.id);
    if (!party) continue;
    const key = `status:${deal.id}:${week}`;
    const existing = one<{ id: string }>(deps.db, `SELECT id FROM deal_messages WHERE company_id = ? AND provider_message_id = ?`, user.companyId, key);
    if (existing) continue;
    const next = one<{ type: string; due_date: string }>(deps.db, `SELECT type, due_date FROM deal_deadlines WHERE company_id = ? AND deal_id = ? AND status = 'pending' AND due_date >= ? ORDER BY due_date LIMIT 1`, user.companyId, deal.id, week);
    const body = `Hi ${party.name}, it's ${user.name}. Here is where ${addressOf(deal.property_address)} stands. The file is in ${deal.stage.replaceAll("_", " ")}.${deal.closing_date ? ` Closing is ${humanDate(deal.closing_date)}.` : ""}${next ? ` Next date: ${next.type.replaceAll("_", " ")} on ${humanDate(next.due_date)}.` : ""} Reply if you want a call.`;
    const draft = insertDraft(deps, user, party, "email", body, `Where ${addressOf(deal.property_address)} stands`, key);
    drafts.push({ id: draft.id, dealId: deal.id, status: "draft" });
  }
  return { drafts, sent: false as const };
}

function scoreLead(notes: string, source: string): { score: "hot" | "warm" | "cold"; reasons: string[] } {
  const blob = `${notes} ${source}`.toLowerCase();
  if (/pre-?approv|this week|cash buyer|ready to (write|offer|buy)|asap|immediately/.test(blob)) {
    return { score: "hot", reasons: ["The note mentions a near-term timeline or financing that is already lined up."] };
  }
  if (/just looking|next year|not sure|someday|no hurry|maybe later/.test(blob)) {
    return { score: "cold", reasons: ["The note does not show a near-term plan."] };
  }
  return { score: "warm", reasons: [notes.trim() ? "The note has interest, without a firm timeline." : "No timeline was in the message."] };
}

export async function scoreAndDraftLead(deps: AppDeps, user: SessionUser, input: { dealId: string; partyId: string; name: string; notes: string; address: string; source: string }) {
  const scored = scoreLead(input.notes, input.source);
  const who = input.name || "there";
  const where = input.address ? addressOf(input.address) : "the home you asked about";
  let reply = `Hi ${who}, it's ${user.name}. Thanks for reaching out about ${where}. I can help with the next step. What timing are you hoping for?`;
  const model = await maybeModel(
    deps,
    user,
    "Rewrite this first reply to a real-estate lead. Keep the agent's name and the property. Do not invent prices, showings, or promises. Do not say the message was sent. Under 400 characters.",
    reply,
    200,
  );
  let labelMode: AiLabelMode = model.mode;
  if (model.mode === "model" && model.text && model.text.length <= 500 && !/\$[\d,]/.test(model.text)) {
    reply = model.text.trim();
    labelMode = "model";
  } else if (model.mode === "model") labelMode = "failed";
  const party = { id: input.partyId, deal_id: input.dealId };
  const draft = insertDraft(deps, user, party, "sms", reply, null, `lead:${input.dealId}`);
  const artifactId = id("art");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO deal_ai_artifacts (id, company_id, deal_id, user_id, kind, payload_json, source_label, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'lead_score', ?, ?, 'draft', ?, ?)`,
    artifactId,
    user.companyId,
    input.dealId,
    user.id,
    JSON.stringify({ ...scored, draftId: draft.id, reply }),
    sourceLabel(labelMode),
    now,
    now,
  );
  return { ...scored, draftId: draft.id, reply, sourceLabel: sourceLabel(labelMode), sent: false as const };
}

export function listLeadInbox(deps: AppDeps, user: SessionUser) {
  const deals = many<DealLite & { lead_source: string | null }>(
    deps.db,
    `SELECT id, property_address, stage, side, agent_id, closing_date, created_at, lead_source FROM deals WHERE company_id = ? AND status = 'active' AND stage = 'lead'${visibleSql(user).sql} ORDER BY created_at DESC`,
    user.companyId,
    ...visibleSql(user).params,
  );
  return {
    leads: deals.map((deal) => {
      const score = one<{ payload_json: string; source_label: string }>(deps.db, `SELECT payload_json, source_label FROM deal_ai_artifacts WHERE company_id = ? AND deal_id = ? AND kind = 'lead_score' ORDER BY created_at DESC LIMIT 1`, user.companyId, deal.id);
      const parsed = score ? JSON.parse(score.payload_json) as { score?: string; reasons?: string[]; draftId?: string; reply?: string } : null;
      const party = one<{ name: string }>(deps.db, `SELECT name FROM deal_parties WHERE company_id = ? AND deal_id = ? ORDER BY name LIMIT 1`, user.companyId, deal.id);
      return {
        dealId: deal.id,
        address: addressOf(deal.property_address),
        name: party?.name ?? "New lead",
        source: deal.lead_source,
        score: parsed?.score ?? "warm",
        reasons: parsed?.reasons ?? ["No score stored yet."],
        draftId: parsed?.draftId ?? null,
        reply: parsed?.reply ?? null,
        sourceLabel: score?.source_label ?? sourceLabel("unconfigured"),
        sent: false,
      };
    }),
  };
}

export function fairHousingFlags(copy: string): { phrase: string; reason: string }[] {
  const flags: { phrase: string; reason: string }[] = [];
  for (const rule of FAIR_HOUSING) {
    const match = copy.match(rule.test);
    if (match?.[0]) flags.push({ phrase: match[0], reason: rule.reason });
  }
  return flags;
}

export type ListingKit = {
  mlsRemarks: string;
  posts: { network: "facebook" | "instagram" | "facebook"; text: string }[];
  flyer: string;
  openHouseInvite: string;
  flags: { phrase: string; reason: string }[];
  sourceLabel: string;
};

export async function buildListingKit(deps: AppDeps, user: SessionUser, packId: string, body: Record<string, unknown> = {}) {
  const pack = one<{ id: string; deal_id: string; property_facts_json: string; public_remarks: string | null; kit_json: string | null }>(deps.db, `SELECT id, deal_id, property_facts_json, public_remarks, kit_json FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId);
  if (!pack) throw new ApiError(404, "NOT_FOUND", "Listing pack not found.");
  assertDeal(deps.db, user, pack.deal_id);
  const facts = JSON.parse(pack.property_facts_json || "{}") as Record<string, unknown>;
  const address = text(body.address) || text(facts.address) || addressOf(one<{ property_address: string }>(deps.db, `SELECT property_address FROM deals WHERE id = ?`, pack.deal_id)?.property_address || "");
  const beds = text(body.beds) || String(facts.beds ?? "");
  const baths = text(body.baths) || String(facts.baths ?? "");
  const remarks = text(body.remarks) || pack.public_remarks || [beds && `${beds} bedroom`, baths && `${baths} bathroom`, address].filter(Boolean).join(", ");
  const notes = text(body.notes) || text(facts.publicNotes);
  let mls = remarks || `${address}. Facts are limited to what is on the listing.`;
  const model = await phraseListingCopyDetailed({ tone: "clear and specific", rules: "Do not add rooms, renovations, people, or neighborhood claims. No fair-housing steering.", draft: mls, companyId: user.companyId, deps, user });
  if (model.mode === "model" && model.text.length < 1200) mls = model.text.trim();
  const factBit = [beds && `${beds} bd`, baths && `${baths} ba`].filter(Boolean).join(", ");
  const posts = [
    { network: "facebook" as const, text: `${address}${factBit ? ` — ${factBit}` : ""}. Message me to set a time to see it.` },
    { network: "instagram" as const, text: `New listing: ${address.split(",")[0]}.${factBit ? ` ${factBit}.` : ""} Ask me for the details.` },
    { network: "facebook" as const, text: `I'm scheduling showings at ${address}. Tell me what day works.` },
  ];
  const flyer = [`${address}`, factBit || "See the listing for the room count.", "Private showings by appointment.", "Draft copy for the agent to edit."].join("\n");
  const openHouseInvite = `You're invited to see ${address}. Reply with a time and I will confirm. This message stays a draft until you approve it.`;
  const flags = fairHousingFlags([mls, notes, ...posts.map((post) => post.text), flyer, openHouseInvite].join("\n"));
  const kit: ListingKit = { mlsRemarks: mls, posts, flyer, openHouseInvite, flags, sourceLabel: sourceLabel(model.mode === "model" && mls === model.text.trim() ? "model" : model.mode === "model" ? "failed" : model.mode) };
  run(deps.db, `UPDATE listing_packs SET kit_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(kit), deps.now().toISOString(), packId, user.companyId);
  return { packId, dealId: pack.deal_id, kit };
}

export function saveListingKit(deps: AppDeps, user: SessionUser, packId: string, body: Record<string, unknown>) {
  const pack = one<{ id: string; deal_id: string; kit_json: string | null }>(deps.db, `SELECT id, deal_id, kit_json FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId);
  if (!pack) throw new ApiError(404, "NOT_FOUND", "Listing pack not found.");
  assertDeal(deps.db, user, pack.deal_id);
  const current = pack.kit_json ? JSON.parse(pack.kit_json) as ListingKit : { mlsRemarks: "", posts: [], flyer: "", openHouseInvite: "", flags: [], sourceLabel: sourceLabel("unconfigured") };
  if (typeof body.mlsRemarks === "string") current.mlsRemarks = body.mlsRemarks;
  if (typeof body.flyer === "string") current.flyer = body.flyer;
  if (typeof body.openHouseInvite === "string") current.openHouseInvite = body.openHouseInvite;
  if (Array.isArray(body.posts)) {
    current.posts = body.posts.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as { network?: string; text?: string };
      const network = row.network === "instagram" ? "instagram" : "facebook";
      return text(row.text) ? [{ network, text: text(row.text) }] : [];
    });
  }
  current.flags = fairHousingFlags([current.mlsRemarks, current.flyer, current.openHouseInvite, ...current.posts.map((post) => post.text)].join("\n"));
  current.sourceLabel = current.sourceLabel || sourceLabel("unconfigured");
  run(deps.db, `UPDATE listing_packs SET kit_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(current), deps.now().toISOString(), packId, user.companyId);
  return { packId, kit: current };
}

export function createShowingFeedbackLink(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const eventId = text(body.eventId) || null;
  const token = randomBytes(24).toString("base64url");
  run(
    deps.db,
    `INSERT INTO showing_feedback_links (token, company_id, deal_id, event_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    token,
    user.companyId,
    dealId,
    eventId,
    user.id,
    deps.now().toISOString(),
  );
  const party = one<{ id: string; deal_id: string; name: string }>(deps.db, `SELECT id, deal_id, name FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role = 'co_op_agent' LIMIT 1`, user.companyId, dealId)
    ?? one<{ id: string; deal_id: string; name: string }>(deps.db, `SELECT id, deal_id, name FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role IN ('buyer', 'seller') LIMIT 1`, user.companyId, dealId);
  const address = addressOf(one<{ property_address: string }>(deps.db, `SELECT property_address FROM deals WHERE id = ?`, dealId)?.property_address || "");
  let draft: { id: string; status: "draft"; sent: false } | null = null;
  if (party) {
    draft = insertDraft(
      deps,
      user,
      party,
      "sms",
      `Hi ${party.name}, it's ${user.name}. When you have a minute, how did the showing at ${address} go? You can reply here or use the feedback link I'll send after you approve this draft.`,
      null,
      `feedback-link:${token}`,
    );
  }
  return { token, path: `/showing-feedback/${token}`, draft, sent: false as const };
}

export function publicShowingFeedbackForm(deps: AppDeps, token: string) {
  const link = one<{ company_id: string; deal_id: string; revoked_at: string | null }>(deps.db, `SELECT company_id, deal_id, revoked_at FROM showing_feedback_links WHERE token = ?`, token);
  if (!link || link.revoked_at) throw new ApiError(404, "NOT_FOUND", "This feedback link is not active.");
  const deal = one<{ property_address: string }>(deps.db, `SELECT property_address FROM deals WHERE id = ? AND company_id = ?`, link.deal_id, link.company_id);
  return { address: addressOf(deal?.property_address || "the home"), prompt: "How did the showing go? No login is required." };
}

export function submitPublicShowingFeedback(deps: AppDeps, token: string, body: Record<string, unknown>) {
  const link = one<{ company_id: string; deal_id: string; event_id: string | null; revoked_at: string | null; created_by: string }>(deps.db, `SELECT company_id, deal_id, event_id, revoked_at, created_by FROM showing_feedback_links WHERE token = ?`, token);
  if (!link || link.revoked_at) throw new ApiError(404, "NOT_FOUND", "This feedback link is not active.");
  const interest = text(body.interestLevel);
  const condition = text(body.conditionRating);
  if (interest && !["high", "medium", "low", "none"].includes(interest)) throw new ApiError(400, "BAD_REQUEST", "Interest level must be high, medium, low, or none.");
  if (condition && !["excellent", "good", "fair", "poor"].includes(condition)) throw new ApiError(400, "BAD_REQUEST", "Condition rating must be excellent, good, fair, or poor.");
  const feedbackId = id("sfb");
  run(
    deps.db,
    `INSERT INTO showing_feedback (id, company_id, deal_id, event_id, interest_level, price_opinion, condition_rating, notes, recorded_by, recorded_at, via_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    feedbackId,
    link.company_id,
    link.deal_id,
    link.event_id,
    interest || null,
    text(body.priceOpinion) || null,
    condition || null,
    text(body.notes) || null,
    link.created_by,
    deps.now().toISOString(),
  );
  return { saved: true, id: feedbackId };
}

export async function summarizeShowingFeedback(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const rows = many<{ interest_level: string | null; price_opinion: string | null; condition_rating: string | null; notes: string | null }>(deps.db, `SELECT interest_level, price_opinion, condition_rating, notes FROM showing_feedback WHERE company_id = ? AND deal_id = ? ORDER BY recorded_at DESC`, user.companyId, dealId);
  const address = addressOf(one<{ property_address: string }>(deps.db, `SELECT property_address FROM deals WHERE id = ?`, dealId)?.property_address || "");
  const themes = new Map<string, number>();
  for (const row of rows) {
    for (const word of (row.notes || "").toLowerCase().split(/[^a-z]+/).filter((token) => token.length > 4 && !["about", "would", "their", "there", "house"].includes(token))) {
      themes.set(word, (themes.get(word) ?? 0) + 1);
    }
  }
  const themeList = [...themes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([word]) => word);
  const prices = rows.map((row) => row.price_opinion).filter((item): item is string => !!item);
  const high = rows.filter((row) => row.interest_level === "high").length;
  let paragraph = rows.length
    ? `${rows.length} showing note${rows.length === 1 ? "" : "s"} on ${address}. ${high} marked high interest.${prices.length ? ` Price comments: ${prices.join("; ")}.` : ""}${themeList.length ? ` Themes: ${themeList.join(", ")}.` : ""}`
    : `No showing feedback is on ${address} yet.`;
  const model = await maybeModel(deps, user, "Rewrite the FACTS as one seller-ready paragraph. Do not add prices, repairs, or opinions that are not in the FACTS.", paragraph, 300);
  if (model.text && !(model.text.match(/\$[\d,]+/g) ?? []).some((price) => !paragraph.includes(price))) paragraph = model.text.trim();
  return {
    paragraph,
    themes: themeList,
    priceSignals: prices,
    count: rows.length,
    sourceLabel: sourceLabel(model.text && paragraph === model.text.trim() ? "model" : model.mode === "model" ? "failed" : model.mode),
  };
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function dueFromTranscript(transcript: string, today: string): { title: string; dueDate: string; quote: string }[] {
  const tasks: { title: string; dueDate: string; quote: string }[] = [];
  for (const line of transcript.split(/[.\n]/).map((item) => item.trim()).filter(Boolean)) {
    const inDays = line.match(/in (\d+) days?/i);
    const tomorrow = /\btomorrow\b/i.test(line);
    const weekday = WEEKDAYS.find((day) => new RegExp(`\\b${day}\\b`, "i").test(line));
    const explicit = line.match(/\d{4}-\d{2}-\d{2}/)?.[0] || "";
    let due = explicit;
    if (!due && inDays) due = addDaysKey(today, Number(inDays[1]));
    if (!due && tomorrow) due = addDaysKey(today, 1);
    if (!due && weekday) {
      const target = WEEKDAYS.indexOf(weekday);
      const current = new Date(`${today}T12:00:00Z`).getUTCDay();
      const delta = (target - current + 7) % 7 || 7;
      due = addDaysKey(today, delta);
    }
    if (!due) continue;
    const title = line.replace(/^(please|remind me to|i need to|need to|task:)\s*/i, "").slice(0, 140);
    tasks.push({ title, dueDate: due, quote: line });
  }
  return tasks.slice(0, 8);
}

async function transcribeAudio(deps: AppDeps, user: SessionUser, bytes: Buffer, contentType: string): Promise<{ transcript: string | null; mode: AiLabelMode; reason: "ok" | "empty" | "large" | "unconfigured" | "demo" | "capped" | "failed" }> {
  if (bytes.length > AUDIO_BYTE_LIMIT) return { transcript: null, mode: "failed", reason: "large" };
  if (bytes.length === 0) return { transcript: null, mode: "failed", reason: "empty" };
  if (demoAiLocked(user.companyId)) return { transcript: null, mode: "demo", reason: "demo" };
  const gate = aiAvailability(deps, user);
  if (gate === "capped") return { transcript: null, mode: "capped", reason: "capped" };
  if (!audioModelConfigured()) return { transcript: null, mode: "unconfigured", reason: "unconfigured" };
  try {
    const key = process.env.AI_API_KEY!.trim();
    const base = (process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
    const file = audioFile(contentType);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: file.mime }), file.filename);
    form.append("model", audioModelName());
    const response = await fetch(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return { transcript: null, mode: "failed", reason: "failed" };
    const data = (await response.json()) as { text?: string };
    const transcript = data.text?.trim() || null;
    return { transcript, mode: transcript ? "model" : "failed", reason: transcript ? "ok" : "failed" };
  } catch {
    return { transcript: null, mode: "failed", reason: "failed" };
  }
}

export type VoiceAvailability = "available" | "demo" | "capped" | "unconfigured";

/** What the Voice notes screen should say before anyone records or pastes. */
export function voiceAvailability(deps: AppDeps, user: SessionUser): { status: VoiceAvailability; label: string; audioModel: string | null } {
  if (demoAiLocked(user.companyId)) {
    return { status: "demo", label: "Rule-based — the demo stays on built-in rules. Paste the note.", audioModel: null };
  }
  if (!audioModelConfigured()) {
    return { status: "unconfigured", label: "No audio transcription is configured. Paste the note.", audioModel: null };
  }
  if (capReachedForVoice(deps, user)) {
    return { status: "capped", label: `${sourceLabel("capped")} Paste the note.`, audioModel: audioModelName() };
  }
  const model = audioModelName();
  return { status: "available", label: `Audio transcription is available (${model}). Record or upload a note.`, audioModel: model };
}

function capReachedForVoice(deps: AppDeps, user: SessionUser): boolean {
  return capReached(deps.db, user.companyId, deps.now());
}

function pasteLabel(status: VoiceAvailability): string {
  if (status === "demo") return "Rule-based — the demo stays on built-in rules";
  if (status === "capped") return sourceLabel("capped");
  if (status === "unconfigured") return "No audio transcription is configured. Paste the note.";
  return "Pasted note. Tasks are read from the text.";
}

function voiceFallback(reason: "empty" | "large" | "unconfigured" | "demo" | "capped" | "failed" | "ok"): string {
  if (reason === "capped") return sourceLabel("capped");
  if (reason === "demo") return "Rule-based — the demo stays on built-in rules. Paste the note.";
  if (reason === "large") return "That recording is over 24 MB. Paste the note.";
  if (reason === "empty") return "That recording was empty. Paste the note.";
  if (reason === "failed") return "Audio transcription failed. Paste the note.";
  return "No audio transcription is configured. Paste the note.";
}

export async function previewVoiceNote(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = assertDeal(deps.db, user, dealId);
  const availability = voiceAvailability(deps, user);
  const pasted = text(body.transcript);
  let transcript = pasted;
  let mode: AiLabelMode = availability.status === "available" ? "unconfigured" : availability.status;
  let reason: "ok" | "empty" | "large" | "unconfigured" | "demo" | "capped" | "failed" = availability.status === "available" ? "unconfigured" : availability.status;
  if (!transcript && text(body.audioBase64)) {
    const audio = await transcribeAudio(deps, user, Buffer.from(text(body.audioBase64), "base64"), text(body.contentType) || "audio/webm");
    transcript = audio.transcript || "";
    mode = audio.mode;
    reason = audio.reason;
  }
  if (!transcript) {
    return {
      transcript: "",
      notes: "",
      tasks: [],
      followUp: null,
      needsTranscript: true,
      saved: false,
      sourceLabel: voiceFallback(reason),
    };
  }
  const today = officeToday(deps, user);
  const tasks = dueFromTranscript(transcript, today);
  const party = one<{ id: string; name: string }>(deps.db, `SELECT id, name FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role IN ('buyer', 'seller') LIMIT 1`, user.companyId, dealId);
  const followUp = party
    ? { partyId: party.id, channel: "sms" as const, body: `Hi ${party.name}, it's ${user.name}. Following up on ${addressOf(deal.property_address)}. ${tasks[0] ? `I'm tracking ${tasks[0].title}.` : "I'll follow up on the note I just took."}` }
    : null;
  return {
    transcript,
    notes: transcript,
    tasks: tasks.map((task) => ({ ...task, humanDue: humanDate(task.dueDate) })),
    followUp,
    needsTranscript: false,
    saved: false,
    sourceLabel: pasted ? pasteLabel(availability.status) : sourceLabel(mode),
  };
}

export function voiceNoteStatus(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  return voiceAvailability(deps, user);
}

export function confirmVoiceNote(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const notes = text(body.notes) || text(body.transcript);
  if (!notes) throw new ApiError(400, "BAD_REQUEST", "Nothing to save yet.");
  const party = one<{ id: string; deal_id: string; name: string }>(deps.db, `SELECT id, deal_id, name FROM deal_parties WHERE company_id = ? AND deal_id = ? ORDER BY role LIMIT 1`, user.companyId, dealId);
  if (party) {
    run(
      deps.db,
      `INSERT INTO deal_messages (
        id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft, quiet_hours_warning, created_at
      ) VALUES (?, ?, ?, ?, 'note', 'note', ?, NULL, 'saved', 0, 0, 0, ?)`,
      id("dmsg"),
      user.companyId,
      dealId,
      party.id,
      notes,
      deps.now().toISOString(),
    );
  }
  const tasks = Array.isArray(body.tasks) ? body.tasks : [];
  const savedTasks: { title: string; dueDate: string }[] = [];
  let position = one<{ n: number }>(deps.db, `SELECT COALESCE(MAX(position), 0) AS n FROM deal_checklist_items WHERE company_id = ? AND deal_id = ?`, user.companyId, dealId)?.n ?? 0;
  for (const item of tasks) {
    if (!item || typeof item !== "object") continue;
    const row = item as { title?: string; dueDate?: string };
    const title = text(row.title);
    const due = text(row.dueDate);
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(due)) continue;
    position += 1;
    run(deps.db, `INSERT INTO deal_checklist_items (id, deal_id, company_id, label, position, done) VALUES (?, ?, ?, ?, ?, 0)`, id("chk"), dealId, user.companyId, title, position);
    const now = deps.now().toISOString();
    run(
      deps.db,
      `INSERT INTO deal_events (
        id, company_id, deal_id, agent_id, event_type, title, start_at, end_at, timezone, party_ids_json, status, reminder_enabled, reminder_minutes_before, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'task', ?, ?, ?, ?, '[]', 'scheduled', 0, 60, ?, ?)`,
      id("devt"),
      user.companyId,
      dealId,
      user.id,
      title,
      `${due}T14:00:00.000Z`,
      `${due}T14:30:00.000Z`,
      brokerageZone(deps.db, user.companyId, user.id),
      now,
      now,
    );
    savedTasks.push({ title, dueDate: due });
  }
  let followUp: { id: string; status: "draft"; sent: false } | null = null;
  const follow = body.followUp && typeof body.followUp === "object" ? body.followUp as { partyId?: string; channel?: string; body?: string } : null;
  if (follow && text(follow.body) && text(follow.partyId)) {
    const target = one<{ id: string; deal_id: string }>(deps.db, `SELECT id, deal_id FROM deal_parties WHERE id = ? AND company_id = ?`, text(follow.partyId), user.companyId);
    if (!target || target.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "That person is not on this deal.");
    followUp = insertDraft(deps, user, target, text(follow.channel) === "email" ? "email" : "sms", text(follow.body), null, `voice:${dealId}:${deps.now().toISOString()}`);
  }
  return { saved: true, tasks: savedTasks, followUp, sent: false as const };
}

export function savedVoiceSample(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const row = one<{ payload_json: string; source_label: string }>(deps.db, `SELECT payload_json, source_label FROM deal_ai_artifacts WHERE company_id = ? AND deal_id = ? AND kind = 'voice_sample' ORDER BY created_at DESC LIMIT 1`, user.companyId, dealId);
  if (!row) return { sample: null };
  return { sample: { ...(JSON.parse(row.payload_json) as object), sourceLabel: row.source_label, saved: false } };
}

export function dealsClosingThisMonth(deps: AppDeps, user: SessionUser) {
  const month = officeToday(deps, user).slice(0, 7);
  return visibleDeals(deps.db, user).filter((deal) => (deal.closing_date || "").startsWith(month));
}

export function missingOnDeal(deps: AppDeps, user: SessionUser, dealId: string) {
  const deal = visibleDeals(deps.db, user).find((item) => item.id === dealId);
  if (!deal) return null;
  const checklist = many<{ label: string; done: number }>(deps.db, `SELECT label, done FROM deal_checklist_items WHERE company_id = ? AND deal_id = ? AND done = 0`, user.companyId, dealId);
  return { address: addressOf(deal.property_address), documents: missingLabels(deps.db, user.companyId, deal), tasks: checklist.map((row) => row.label) };
}
