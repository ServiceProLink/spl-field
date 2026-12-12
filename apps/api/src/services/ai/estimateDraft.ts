import { canDispatch } from "@serviceprolink/shared";
import { many, one, type DB } from "../../db";
import { askMode } from "../capabilities";
import { DEFAULT_DISCOUNT_LABEL, listDiscountTypes } from "../discountTypes";
import { ApiError } from "../errors";
import { createEstimate, getEstimate, loadCompany, permissionsFor, updateEstimate } from "../office";
import type { AppDeps, SessionUser } from "../types";
import { CAP_MESSAGE, capReached, companyPriceBook, dailyCap, isArea, logAssist, modelLines, rulesEstimate, stem, tokens, type PriceItem } from "./assist";
import { estimateDraftKnowledgePrompt } from "./companyKnowledge";
import { getAiProvider } from "./provider";
import { recordAiUsage, withAiUsageLogging } from "./usage";

/**
 * "Draft with AI" for estimates (Michael, Dec 7, 2026). Builds a DRAFT proposal from a short description:
 *  - items and prices come only from the company's price book (a model, when one is connected, only picks ids and quantities;
 *    ids are re-checked and prices are always read from the price book). The model also sees the company's own
 *    company_ai_knowledge (Dec 12 2026) to choose items and quantities; it never carries prices and is scoped by companyId.
 *  - size comes from the text, else the measurements on file (this estimate or the customer's latest), else a car-count guess
 *  - Fortress rules: 10% military / first responder discount capped at $500 when mentioned, the company's deposit (50% if none set),
 *    good / better / best when asked for
 *  - every line carries a short "why" and a confidence; weak matches are flagged, never guessed silently
 *
 * Nothing here sends anything or marks anything won. `draftEstimateProposal` writes nothing but the usage log. `saveEstimateProposal`
 * creates an unsent estimate from the reviewed lines, re-reading every price from the price book.
 * The deterministic rules engine is the fallback and what tests use (no live model needed).
 */

export type Confidence = "high" | "medium" | "low";
export type ProposalLine = { itemId: string; name: string; qty: number; unit: string; unitPrice: number; total: number; kind: string; why: string; confidence: Confidence; flag?: string };
export type ProposalOption = { name: string; lines: ProposalLine[]; subtotal: number; discountAmount: number; total: number; depositAmount: number };
export type ProposalDiscount = { label: string; kind: "percent"; percent: number; cap: number; reason: string };
export type EstimateProposal = {
  description: string;
  customer: { id: string; name: string } | null;
  size: { sqFt: number | null; source: "text" | "measurement" | "car_count" | "none"; note: string };
  options: ProposalOption[];
  discount: ProposalDiscount | null;
  depositPercent: number;
  flags: string[];
  unmatched: string[];
  usedModel: boolean;
  note: string;
};

const round2 = (value: number) => Math.round((value + 1e-9) * 100) / 100;
const MAX_DESCRIPTION = 600;
const MILITARY = /military|veteran|first[\s-]*responder|firefighter|fire\s*fighter|police|law enforcement|\bems\b|paramedic|\bemt\b/i;
const GOOD_BETTER_BEST = /good[\s,/&-]*(?:and\s*)?better[\s,/&-]*(?:and\s*)?best|three options|3 options|three tiers|good\/better/i;

/** Who may draft: the office with "add and edit jobs" and "see prices". The save path (createEstimate) is office-only, so field techs are refused here too. */
export function assertCanDraftEstimate(deps: AppDeps, user: SessionUser) {
  if (askMode() !== "full") throw new ApiError(404, "NOT_AVAILABLE", "AI estimate drafts aren't turned on for this install.");
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can draft estimates with AI.");
  const row = one<{ permissions_json: string | null }>(deps.db, `SELECT permissions_json FROM users WHERE id = ?`, user.id);
  const perms = permissionsFor(user.role, row?.permissions_json ?? null);
  if (!perms.add_edit_jobs) throw new ApiError(403, "FORBIDDEN", "Your account can't create estimates.");
  if (!perms.see_prices) throw new ApiError(403, "FORBIDDEN", "Prices are turned off for your account.");
}

/** True when this user could open the AI draft (the mobile app shows the button off this). */
export function canDraftEstimate(deps: AppDeps, user: SessionUser): boolean {
  try { assertCanDraftEstimate(deps, user); return true; } catch { return false; }
}

function explicitSqft(text: string): number | null {
  const q = text.toLowerCase();
  const direct = q.match(/(\d[\d,]*(?:\.\d+)?)\s*(?:sq\.?\s*ft|sqft|sq\s*feet|square\s*f(?:ee|oo)t|sf\b)/);
  if (direct) return Number(direct[1].replace(/,/g, ""));
  const dims = q.match(/(\d{1,3})\s*(?:'|ft|feet)?\s*(?:x|by|×)\s*(\d{1,3})\s*(?:'|ft|feet)?/);
  if (dims) return Number(dims[1]) * Number(dims[2]);
  return null;
}

function carCountSqft(text: string): number | null {
  const car = text.toLowerCase().match(/\b(1|2|3|4|one|two|three|four)[\s-]*car\b/);
  if (!car) return null;
  const n = ({ one: 1, two: 2, three: 3, four: 4 } as Record<string, number>)[car[1]] ?? Number(car[1]);
  return [0, 280, 480, 720, 960][n] ?? null;
}

function measuredSqft(db: DB, companyId: string, estimateId: string | null, customerId: string | null): { sqFt: number; note: string } | null {
  let sourceId = estimateId;
  if (sourceId && !one(db, `SELECT 1 FROM estimates WHERE id = ? AND company_id = ?`, sourceId, companyId)) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  if (!sourceId && customerId) {
    sourceId = one<{ estimate_id: string }>(
      db,
      `SELECT a.estimate_id FROM measured_areas a JOIN estimates e ON e.id = a.estimate_id WHERE a.company_id = ? AND e.customer_id = ? ORDER BY a.created_at DESC LIMIT 1`,
      companyId,
      customerId,
    )?.estimate_id ?? null;
  }
  if (!sourceId) return null;
  const areas = many<{ label: string; sq_ft: number; source: string }>(db, `SELECT label, sq_ft, source FROM measured_areas WHERE company_id = ? AND estimate_id = ? ORDER BY position, created_at`, companyId, sourceId);
  if (!areas.length) return null;
  const total = Math.ceil(areas.reduce((sum, area) => sum + (Number(area.sq_ft) || 0), 0));
  if (!(total > 0)) return null;
  const kinds = [...new Set(areas.map((area) => (area.source === "ar" ? "AR" : "satellite")))].join(" + ");
  return { sqFt: total, note: `${areas.map((area) => `${area.label} ${Math.round(area.sq_ft)} sq ft`).join(", ")} (${kinds} measurement on file)` };
}

/** Add-on topics people name that a price book may not have. Mentioned but not covered by a chosen line -> reported as unmatched, never invented. */
const TOPICS: { re: RegExp; label: string }[] = [
  { re: /crack/i, label: "crack repair" },
  { re: /\bcove\b/i, label: "cove base" },
  { re: /moisture/i, label: "moisture testing / mitigation" },
  { re: /stair|steps?\b/i, label: "stairs" },
  { re: /stem\s*wall/i, label: "stem wall" },
  { re: /metallic/i, label: "metallic finish" },
  { re: /grind|\bprep\b/i, label: "grinding / prep" },
  { re: /patch|spall/i, label: "patching" },
  { re: /seal(?:er|ing)?\b/i, label: "sealer" },
];

function proposeDiscount(description: string, db: DB, companyId: string): ProposalDiscount | null {
  const hit = description.match(MILITARY);
  if (!hit || hit.index === undefined) return null;
  const type = listDiscountTypes(db, companyId).find((item) => item.enabled && /military|first/i.test(item.name));
  let percent = type && type.kind === "percent" && type.value > 0 ? type.value : 10;
  const near = [...description.matchAll(/(\d{1,2}(?:\.\d+)?)\s*%/g)]
    .map((match) => ({ value: Number(match[1]), distance: Math.abs((match.index ?? 0) - hit.index!) }))
    .filter((item) => item.distance <= 40)
    .sort((a, b) => a.distance - b.distance)[0];
  if (near && near.value > 0 && near.value <= 100) percent = near.value;
  const cap = type && type.cap !== null && type.cap >= 0 ? type.cap : 500;
  return { label: type?.name || DEFAULT_DISCOUNT_LABEL, kind: "percent", percent, cap, reason: `You mentioned "${hit[0].toLowerCase()}". ${percent}% off, no more than $${cap.toLocaleString("en-US")}.` };
}

function companyDepositPercent(db: DB, companyId: string, description: string): number {
  if (/no deposit|without (?:a )?deposit/i.test(description)) return 0;
  const said = description.match(/(\d{1,3}(?:\.\d+)?)\s*%\s*deposit/i);
  if (said && Number(said[1]) <= 100) return Number(said[1]);
  return loadCompany(db, companyId).estimate_deposit_percent ?? 50;
}

function totals(lines: ProposalLine[], discount: ProposalDiscount | null, depositPercent: number) {
  const subtotal = round2(lines.reduce((sum, line) => sum + line.total, 0));
  const discountAmount = discount ? Math.min(round2((subtotal * discount.percent) / 100), discount.cap) : 0;
  const total = round2(Math.max(0, subtotal - discountAmount));
  return { subtotal, discountAmount, total, depositAmount: round2((total * depositPercent) / 100) };
}

function lineFor(item: PriceItem, qty: number, why: string, confidence: Confidence, flag?: string): ProposalLine {
  return { itemId: item.id, name: item.name, qty, unit: item.unit, unitPrice: item.unit_price, total: round2(qty * item.unit_price), kind: item.kind, why, confidence, ...(flag ? { flag } : {}) };
}

export async function draftEstimateProposal(deps: AppDeps, user: SessionUser, input: { description: unknown; customerId?: unknown; estimateId?: unknown }): Promise<EstimateProposal> {
  assertCanDraftEstimate(deps, user);
  const description = String(input.description ?? "").trim().slice(0, MAX_DESCRIPTION);
  if (!description) throw new ApiError(400, "EMPTY", "Describe the job first, like \"two-car garage, flake, crack repair\".");
  if (capReached(deps.db, user.companyId, deps.now())) throw new ApiError(429, "ASK_CAP", CAP_MESSAGE(dailyCap(user.companyId), user.companyId));
  const customerId = typeof input.customerId === "string" && input.customerId ? input.customerId : null;
  let customer: EstimateProposal["customer"] = null;
  if (customerId) {
    const row = one<{ first_name: string; last_name: string }>(deps.db, `SELECT first_name, last_name FROM customers WHERE id = ? AND company_id = ?`, customerId, user.companyId);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
    customer = { id: customerId, name: `${row.first_name} ${row.last_name}`.trim() };
  }
  const estimateId = typeof input.estimateId === "string" && input.estimateId ? input.estimateId : null;

  // Size: text > measurements on file > car count.
  const flags: string[] = [];
  const fromText = explicitSqft(description);
  const measured = fromText ? null : measuredSqft(deps.db, user.companyId, estimateId, customerId);
  const carCount = fromText || measured ? null : carCountSqft(description);
  const sqFt = fromText ?? measured?.sqFt ?? carCount;
  const size: EstimateProposal["size"] = fromText
    ? { sqFt, source: "text", note: `${sqFt} sq ft from your description` }
    : measured
      ? { sqFt, source: "measurement", note: measured.note }
      : carCount
        ? { sqFt, source: "car_count", note: `Estimated ${sqFt} sq ft from the car count. Measure the floor to be sure.` }
        : { sqFt: null, source: "none", note: "No size given and none on file." };

  const items = companyPriceBook(deps.db, user.companyId);
  const byId = new Map(items.map((item) => [item.id, item]));
  const effective = `${description}${fromText || !sqFt ? "" : ` ${sqFt} sq ft`}`;
  const noteStems = new Set(tokens(description.toLowerCase()).map(stem));
  const score = (item: PriceItem) => tokens(`${item.name} ${item.category}`).map(stem).filter((word) => noteStems.has(word)).length;

  // Lines: a connected model picks ids and quantities from the price book; otherwise (and as the fallback) the rules engine.
  const company = loadCompany(deps.db, user.companyId);
  const fromModel = await withAiUsageLogging(
    (usage) => recordAiUsage(deps.db, user.companyId, "estimate_ai_draft", usage, deps.now()),
    () => modelLines(items, effective, company.name, estimateDraftKnowledgePrompt(deps.db, user.companyId, company.name)),
  );
  let picked: { item: PriceItem; qty: number }[];
  if (fromModel) picked = fromModel.map((line) => ({ item: byId.get(line.itemId)!, qty: line.qty })).filter((entry) => entry.item);
  else picked = rulesEstimate(items, effective).map((line) => ({ item: byId.get(line.itemId)!, qty: line.qty })).filter((entry) => entry.item);

  const lines: ProposalLine[] = [];
  for (const entry of picked) {
    const { item, qty } = entry;
    const s = score(item);
    const area = isArea(item);
    const isMain = area && !lines.some((line) => isArea({ unit: line.unit } as PriceItem));
    let confidence: Confidence = s >= 2 ? "high" : s === 1 ? "medium" : "low";
    let flag: string | undefined;
    let why: string;
    if (fromModel) why = `Picked by the AI from your price book for "${description.slice(0, 60)}".`;
    else if (isMain) why = s > 0 ? `Your price book item "${item.name}" matches what you described, ${qty} ${item.unit}.` : `Closest garage / floor coating in your price book for ${qty} ${item.unit}.`;
    else why = s > 0 ? `You mentioned this. Price book: ${item.name} at $${item.unit_price.toFixed(2)} per ${item.unit}.` : `From your price book.`;
    if (confidence === "low") flag = `Not a clear match for what you described. Check "${item.name}" before you send.`;
    if (isMain && size.source === "car_count") {
      flag = flag ?? `Size is a guess from the car count (${sqFt} sq ft).`;
      if (confidence === "high") confidence = "medium";
    }
    if (!area && qty === 1) flag = flag ?? "Quantity is 1. Change it if there is more."
    lines.push(lineFor(item, qty, why, confidence, flag));
  }
  if (!lines.some((line) => isArea({ unit: line.unit } as PriceItem)) && items.some((item) => item.kind === "service" && isArea(item))) {
    flags.push(sqFt ? "No area coating in your price book matched this job." : "Add the square footage (or measure the floor) so the coating can be priced.");
  }

  // Mentioned but not in the price book: say so, don't invent.
  const covered = lines.map((line) => `${line.name}`.toLowerCase()).join(" | ");
  const unmatched = TOPICS.filter((topic) => topic.re.test(description) && !topic.re.test(covered)).map((topic) => topic.label);
  for (const label of unmatched) flags.push(`Nothing in your price book matches "${label}", so it wasn't added. Add it by hand if you want it on the estimate.`);

  const discount = proposeDiscount(description, deps.db, user.companyId);
  const depositPercent = companyDepositPercent(deps.db, user.companyId, description);

  // Options: good / better / best from the price book's own area coatings, priced low to high.
  const options: ProposalOption[] = [];
  const main = lines.find((line) => isArea({ unit: line.unit } as PriceItem));
  if (GOOD_BETTER_BEST.test(description) && main) {
    const tiers = items.filter((item) => item.kind === "service" && isArea(item) && item.unit_price > 0).sort((a, b) => a.unit_price - b.unit_price || a.name.localeCompare(b.name));
    const at = Math.max(0, tiers.findIndex((item) => item.id === main.itemId));
    const start = Math.min(at, Math.max(0, tiers.length - 3));
    const chosen = tiers.slice(start, start + 3);
    const names = ["Good", "Better", "Best"];
    if (chosen.length < 3) flags.push(`Your price book only has ${chosen.length} area coating${chosen.length === 1 ? "" : "s"}, so there ${chosen.length === 1 ? "is one option" : "are " + chosen.length + " options"} instead of three.`);
    if (start !== at) flags.push(`"${main.name}" is your top tier, so it is the Best option.`);
    chosen.forEach((tier, index) => {
      const tierLines = lines.map((line) => (line.itemId === main.itemId ? lineFor(tier, main.qty, index === 0 && tier.id === main.itemId ? main.why : `${names[index]} tier: "${tier.name}" at $${tier.unit_price.toFixed(2)} per ${tier.unit} from your price book.`, tier.id === main.itemId ? main.confidence : "medium", main.flag) : line));
      options.push({ name: names[index], lines: tierLines, ...totals(tierLines, discount, depositPercent) });
    });
  }
  if (!options.length) options.push({ name: "Option #1", lines, ...totals(lines, discount, depositPercent) });

  if (lines.some((line) => line.confidence === "low")) flags.unshift("Some matches are low confidence. They're marked so you can check them.");
  logAssist(deps.db, user, "estimate_ai_draft", description, getAiProvider().name, deps.now());
  return {
    description,
    customer,
    size,
    options,
    discount,
    depositPercent,
    flags,
    unmatched,
    usedModel: Boolean(fromModel),
    note: "Draft only. Nothing is sent to the customer and nothing is marked won. Review the lines, then save.",
  };
}

type SaveOption = { name?: unknown; lines?: unknown };

/** Creates the reviewed draft as a new unsent estimate. Every line must be a price book item; names, units and prices are re-read from the price book. */
export function saveEstimateProposal(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  assertCanDraftEstimate(deps, user);
  const description = String(input.description ?? "").trim().slice(0, MAX_DESCRIPTION);
  const optionsIn = Array.isArray(input.options) ? (input.options as SaveOption[]) : [];
  if (!optionsIn.length || optionsIn.length > 3) throw new ApiError(400, "BAD_OPTIONS", "A draft needs one to three options.");
  const items = new Map(companyPriceBook(deps.db, user.companyId).map((item) => [item.id, item]));
  const options = optionsIn.map((option, index) => {
    const raw = Array.isArray(option.lines) ? (option.lines as Record<string, unknown>[]) : [];
    if (!raw.length || raw.length > 30) throw new ApiError(400, "BAD_LINES", "Each option needs 1 to 30 lines.");
    const lines = raw.map((line) => {
      const item = items.get(String(line.itemId ?? ""));
      if (!item) throw new ApiError(400, "NOT_IN_PRICE_BOOK", "Every line has to come from your price book. Add anything else after the draft is saved.");
      const qty = Number(line.qty);
      if (!Number.isFinite(qty) || qty <= 0 || qty > 100_000) throw new ApiError(400, "BAD_QTY", "Quantities must be above 0.");
      return { itemId: item.id, name: item.name, qty: round2(qty), unitPrice: item.unit_price, unit: item.unit, kind: item.kind };
    });
    return { name: String(option.name ?? "").trim().slice(0, 80) || `Option #${index + 1}`, lines };
  });

  const discountIn = input.discount && typeof input.discount === "object" ? (input.discount as Record<string, unknown>) : null;
  let discount: { label: string; kind: "percent"; value: number; cap: number } | null = null;
  if (discountIn && discountIn.apply !== false) {
    // Percent is the user's (capped at 100); the dollar cap always comes from the company's discount type (500 default), never from the client.
    const base = proposeDiscount("military", deps.db, user.companyId)!;
    const percent = Number(discountIn.percent ?? base.percent);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) throw new ApiError(400, "BAD_DISCOUNT", "Discount percent must be between 0 and 100.");
    discount = { label: base.label, kind: "percent", value: percent, cap: base.cap };
  }
  const depositPercent = input.depositPercent === undefined || input.depositPercent === null ? companyDepositPercent(deps.db, user.companyId, "") : Number(input.depositPercent);
  if (!Number.isFinite(depositPercent) || depositPercent < 0 || depositPercent > 100) throw new ApiError(400, "BAD_DEPOSIT", "Deposit percent must be between 0 and 100.");

  const customerId = typeof input.customerId === "string" && input.customerId ? input.customerId : null;
  const created = createEstimate(deps, user, {
    ...(customerId
      ? { customerId }
      : { firstName: input.firstName, lastName: input.lastName, phone: input.phone, email: input.email, address1: input.address1, city: input.city, state: input.state, postalCode: input.postalCode }),
    firstName: input.firstName ?? "Customer",
    summary: description.slice(0, 200) || undefined,
    leadSource: "AI draft",
    privateNotes: `Drafted with AI from: "${description}". Check the measurements and prices before you send it.`,
  }) as { id: string };
  let estimate = getEstimate(deps.db, user, created.id) as { id: string; options: { id: string }[] };
  for (let index = 0; index < options.length; index += 1) {
    if (index > 0) {
      updateEstimate(deps.db, user, created.id, { addOption: true });
      estimate = getEstimate(deps.db, user, created.id) as typeof estimate;
    }
    const option = estimate.options[index];
    updateEstimate(deps.db, user, created.id, { optionId: option.id, lines: options[index].lines, renameOption: { id: option.id, name: options[index].name } });
  }
  updateEstimate(deps.db, user, created.id, { ...(discount ? { discount } : {}), depositPercent });
  logAssist(deps.db, user, "estimate_ai_draft_saved", description, getAiProvider().name, deps.now());
  return { estimate: getEstimate(deps.db, user, created.id), message: "Saved as a draft. Nothing was sent to the customer." };
}
