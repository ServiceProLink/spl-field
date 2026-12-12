import { PUBLIC_DEMO_AI_CAP_MESSAGE, isPublicDemoCompany, publicDemoAiDailyCap } from "../../publicDemoIds";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../../db";
import { ApiError } from "../errors";
import { createEstimate, loadCompany, updateEstimate } from "../office";
import type { AppDeps, SessionUser } from "../types";
import { askMode } from "../capabilities";
import { AI_ENV_NEEDED, getAiProvider } from "./provider";
import { customerGuide } from "./companyKnowledge";
import { recordAiUsage, withAiUsageLogging } from "./usage";

/**
 * Ask helper actions that go past read-only answers, all scoped to the signed-in user's company:
 *   - draft an estimate from short notes, priced only from that company's price book (saved as an unsent draft)
 *   - draft a reply text to a lead (shown for the person to copy and send; nothing is ever sent from here)
 *   - a per-company daily question cap, counted from ask_log
 *
 * Every query below filters on user.companyId. A model (when one is connected) only picks price book item ids
 * and quantities from a list we hand it; ids are re-checked against this company's price book and prices always
 * come from the price book, never the model.
 */

const money = (value: number) => `$${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* ---------------- daily cap ---------------- */

export function dailyCap(companyId?: string): number {
  // Public demo (GB-118): one small shared cap for every anonymous visitor, so the demo can't run up AI costs.
  if (companyId && isPublicDemoCompany(companyId)) return publicDemoAiDailyCap();
  const n = Number(process.env.AI_DAILY_QUESTION_CAP);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 50;
}

export { dayStartIso } from "./usage";
import { dayStartIso } from "./usage";

export function questionsToday(db: DB, companyId: string, now: Date): number {
  const zone = loadCompany(db, companyId).timezone || "America/Chicago";
  return one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ask_log WHERE company_id = ? AND created_at >= ? AND provider <> 'refused'`, companyId, dayStartIso(now, zone))?.n ?? 0;
}

export function capReached(db: DB, companyId: string, now: Date): boolean {
  return questionsToday(db, companyId, now) >= dailyCap(companyId);
}

export const CAP_MESSAGE = (cap: number, companyId?: string) =>
  companyId && isPublicDemoCompany(companyId)
    ? PUBLIC_DEMO_AI_CAP_MESSAGE(cap)
    : `Your company has used today's ${cap} Ask questions. The count resets at midnight. The rest of the app works as usual.`;

export function logAssist(db: DB, user: SessionUser, kind: string, text: string, providerName: string, now: Date) {
  run(db, `INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("ask"), user.companyId, user.id, text.slice(0, 500), JSON.stringify([{ name: kind, args: {} }]), providerName, now.toISOString());
}

/* ---------------- status ---------------- */

export function assistStatus(db: DB, user: SessionUser, now: Date) {
  const provider = getAiProvider();
  return {
    connected: provider.live,
    provider: provider.name,
    model: provider.live ? process.env.AI_MODEL ?? null : null,
    envNeeded: provider.live ? [] : [...AI_ENV_NEEDED],
    dailyCap: dailyCap(user.companyId),
    usedToday: questionsToday(db, user.companyId, now),
    canDraft: canDispatch(user.role) && askMode() === "full",
  };
}

/* ---------------- estimate draft ---------------- */

export type PriceItem = { id: string; kind: string; category: string; name: string; unit: string; unit_price: number };
export type DraftLine = { itemId: string; name: string; qty: number; unit: string; unitPrice: number; total: number; kind: string };
export type EstimatePlan = { firstName: string; lastName: string; customerId: string | null; sqft: number | null; lines: DraftLine[]; total: number; notes: string; usedModel: boolean };

const GENERIC = new Set(["coating", "coatings", "floor", "floors", "system", "service", "services", "with", "and", "the", "full", "standard", "basic", "other", "each", "base"]);

export function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[_/]+/g, " ").split(/[^a-z]+/).filter((word) => word.length >= 4 && !GENERIC.has(word));
}

export function stem(word: string) {
  return word.replace(/(ing|es|s)$/, "");
}

export function companyPriceBook(db: DB, companyId: string): PriceItem[] {
  return many<PriceItem>(db, `SELECT id, kind, category, name, unit, unit_price FROM price_book_items WHERE company_id = ? AND archived = 0 ORDER BY kind DESC, position`, companyId);
}

export function parseSqft(notes: string): number | null {
  const q = notes.toLowerCase();
  const direct = q.match(/(\d[\d,]*(?:\.\d+)?)\s*(?:sq\.?\s*ft|sqft|sq\s*feet|square\s*f(?:ee|oo)t|sf\b)/);
  if (direct) return Number(direct[1].replace(/,/g, ""));
  const dims = q.match(/(\d{1,3})\s*(?:'|ft|feet)?\s*(?:x|by|×)\s*(\d{1,3})\s*(?:'|ft|feet)?/);
  if (dims) return Number(dims[1]) * Number(dims[2]);
  const car = q.match(/\b(1|2|3|4|one|two|three|four)[\s-]*car\b/);
  if (car) {
    const n = { one: 1, two: 2, three: 3, four: 4 }[car[1] as "one"] ?? Number(car[1]);
    return [0, 280, 480, 720, 960][n] ?? 480;
  }
  return null;
}

export function parseCount(notes: string, words: RegExp): number | null {
  const match = notes.toLowerCase().match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:lf|lin(?:ear)?\\.?\\s*f(?:ee)?t|ft|feet|x)?\\s*(?:of\\s+)?(?:${words.source})`));
  return match ? Number(match[1]) : null;
}

export function isArea(item: PriceItem) {
  return /sq/.test(item.unit.toLowerCase());
}

/** Rules engine: also the safety net when a model is connected. */
export function rulesEstimate(items: PriceItem[], notes: string): DraftLine[] {
  const q = notes.toLowerCase();
  const noteStems = new Set(tokens(q).map(stem));
  const sqft = parseSqft(notes);
  const services = items.filter((item) => item.kind === "service");
  const score = (item: PriceItem) => tokens(`${item.name} ${item.category}`).map(stem).filter((word) => noteStems.has(word)).length;
  const lines: DraftLine[] = [];
  const add = (item: PriceItem, qty: number) => {
    if (lines.some((line) => line.itemId === item.id) || !(qty > 0)) return;
    lines.push({ itemId: item.id, name: item.name, qty, unit: item.unit, unitPrice: item.unit_price, total: Math.round(qty * item.unit_price * 100) / 100, kind: item.kind });
  };
  const area = services.filter(isArea);
  if (area.length) {
    const ranked = [...area].sort((a, b) => score(b) - score(a));
    let main = score(ranked[0]) > 0 ? ranked[0] : undefined;
    if (!main && /garage|car\b|-car/.test(q)) main = area.find((item) => /garage/i.test(item.name));
    if (!main && (sqft || /flake|chip|coat|epoxy|polyurea|floor/.test(q))) main = area.find((item) => /flake|garage/i.test(`${item.category} ${item.name}`)) ?? area[0];
    if (main) add(main, sqft ?? 0);
    // A second area service only when it's named outright (e.g. "plus diamond grinding prep").
    for (const item of ranked.slice(1)) if (score(item) >= 1 && item !== main && /prep|grind/i.test(item.name) && /grind|prep/.test(q)) add(item, sqft ?? 0);
  }
  // Add-ons: one per category (so "crack repair" each and per-foot don't both land), priced items first.
  const usedCategories = new Set<string>();
  const addOns = services
    .filter((entry) => !isArea(entry) && entry.unit_price > 0 && score(entry) > 0)
    .sort((a, b) => score(b) - score(a) || Number(/each/i.test(b.unit)) - Number(/each/i.test(a.unit)));
  for (const item of addOns) {
    if (usedCategories.has(item.category)) continue;
    usedCategories.add(item.category);
    const unit = item.unit.toLowerCase();
    const word = new RegExp(tokens(`${item.name} ${item.category}`).map(stem).map((w) => `${w}\\w*`).join("|") || "zzz");
    const counted = parseCount(notes, word);
    add(item, counted ?? (/linear|lf|ft/.test(unit) ? 0 : 1));
  }
  // Materials only when named in full (most companies price material inside the service).
  for (const item of items.filter((entry) => entry.kind === "material")) {
    if (q.includes(item.name.toLowerCase())) add(item, isArea(item) ? sqft ?? 0 : 1);
  }
  return lines;
}

function parseName(notes: string): { first: string; last: string } | null {
  const match = notes.match(/\bfor\s+(?:mr\.?|mrs\.?|ms\.?)?\s*([A-Z][a-z]+)(?:\s+([A-Z][a-z]+))?/);
  if (!match) return null;
  if (/^(The|A|An|His|Her|Their|Garage|Patio|Pool)$/.test(match[1])) return null;
  return { first: match[1], last: match[2] ?? "" };
}

function findCustomer(db: DB, companyId: string, name: { first: string; last: string } | null): string | null {
  if (!name) return null;
  const row = one<{ id: string }>(
    db,
    `SELECT id FROM customers WHERE company_id = ? AND lower(first_name) = lower(?) AND (? = '' OR lower(last_name) = lower(?)) ORDER BY updated_at DESC LIMIT 1`,
    companyId,
    name.first,
    name.last,
    name.last,
  );
  return row?.id ?? null;
}

/**
 * `knowledge` (optional) is the signed-in company's own AI knowledge text. It only helps pick items and quantities; the model
 * still returns ids and quantities only, and unit prices are always read from the price book, never from the model or the knowledge.
 */
export async function modelLines(items: PriceItem[], notes: string, companyName: string, knowledge = ""): Promise<DraftLine[] | null> {
  const provider = getAiProvider();
  if (!provider.live) return null;
  const list = items.map((item) => `${item.id} | ${item.kind} | ${item.name} | per ${item.unit}`).join("\n");
  const text = await provider.complete({
    system: `You turn a floor coating contractor's job notes into estimate lines for ${companyName}. Use ONLY items from the price book list (by id). Pick the main coating service by area and add-ons that the notes mention. Quantities: area items use square feet; "each" items use counts; linear items use feet. If the notes give a car count but no size, use 1-car 280, 2-car 480, 3-car 720 sq ft. Don't add materials unless named. Reply with JSON only: {"lines":[{"itemId":"...","qty":123}]}${knowledge ? `\n\nBelow is what ${companyName} has written about its own products, warranty, terms and customers. Use it to choose the right price book items and quantities (for example which system fits the job, coverage, what is or isn't included). It is not a source of prices: never use any dollar amount from it, and never pick anything that is not in the price book list.\n\n${knowledge}` : ""}`,
    user: `Price book:\n${list}\n\nNotes: ${notes}`,
    maxTokens: 400,
  });
  if (!text) return null;
  try {
    const parsed = JSON.parse(text.replace(/^```(?:json)?|```$/g, "").trim()) as { lines?: { itemId?: string; qty?: number }[] };
    const byId = new Map(items.map((item) => [item.id, item]));
    const lines: DraftLine[] = [];
    for (const line of parsed.lines ?? []) {
      const item = byId.get(String(line.itemId ?? "")); // ids outside this company's price book are dropped
      const qty = Number(line.qty);
      if (!item || !Number.isFinite(qty) || qty <= 0 || qty > 100_000 || lines.some((l) => l.itemId === item.id)) continue;
      lines.push({ itemId: item.id, name: item.name, qty, unit: item.unit, unitPrice: item.unit_price, total: Math.round(qty * item.unit_price * 100) / 100, kind: item.kind });
    }
    return lines.length ? lines.slice(0, 20) : null;
  } catch {
    return null;
  }
}

export async function planEstimate(deps: AppDeps, user: SessionUser, notesRaw: string): Promise<EstimatePlan> {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can draft estimates.");
  const notes = notesRaw.trim().slice(0, 500);
  if (!notes) throw new ApiError(400, "EMPTY", "Add a few notes about the job.");
  const items = companyPriceBook(deps.db, user.companyId);
  const company = loadCompany(deps.db, user.companyId);
  const fromModel = await withAiUsageLogging(
    (usage) => recordAiUsage(deps.db, user.companyId, "estimate_draft", usage, deps.now()),
    () => modelLines(items, notes, company.name),
  );
  const lines = fromModel ?? rulesEstimate(items, notes);
  const name = parseName(notes);
  return {
    firstName: name?.first ?? "Draft",
    lastName: name?.last ?? "(from Ask)",
    customerId: findCustomer(deps.db, user.companyId, name),
    sqft: parseSqft(notes),
    lines,
    total: Math.round(lines.reduce((sum, line) => sum + line.total, 0) * 100) / 100,
    notes,
    usedModel: Boolean(fromModel),
  };
}

export function estimatePlanBlocks(plan: EstimatePlan) {
  return [
    {
      type: "table" as const,
      title: `Draft estimate${plan.sqft ? ` · ${plan.sqft.toLocaleString("en-US")} sq ft` : ""}`,
      columns: ["Line", "Qty", "Price", "Total"],
      rows: [...plan.lines.map((line) => [line.name, `${line.qty.toLocaleString("en-US")} ${line.unit}`, money(line.unitPrice), money(line.total)]), ["Subtotal", "", "", money(plan.total)]],
    },
  ];
}

/** Saves the plan as a new unsent estimate in the user's company. Nothing goes to the customer. */
export async function saveEstimateDraft(deps: AppDeps, user: SessionUser, notesRaw: string) {
  if (askMode() !== "full") throw new ApiError(404, "NOT_AVAILABLE", "Estimate drafts aren't turned on for this install.");
  if (capReached(deps.db, user.companyId, deps.now())) throw new ApiError(429, "ASK_CAP", CAP_MESSAGE(dailyCap(user.companyId), user.companyId));
  const plan = await planEstimate(deps, user, notesRaw);
  if (!plan.lines.length) throw new ApiError(400, "NO_LINES", "I couldn't match those notes to your price book. Add the size (like 480 sq ft) and the kind of floor.");
  const created = createEstimate(deps, user, {
    firstName: plan.firstName,
    lastName: plan.lastName,
    ...(plan.customerId ? { customerId: plan.customerId } : {}),
    summary: plan.notes.slice(0, 200),
    leadSource: "Ask draft",
    privateNotes: `Drafted by Ask from these notes: "${plan.notes}". Check the measurements and prices before you send it.`,
  }) as { id: string; number?: string };
  updateEstimate(deps.db, user, created.id, {
    lines: plan.lines.map((line) => ({ itemId: line.itemId, name: line.name, qty: line.qty, unitPrice: line.unitPrice, unit: line.unit, kind: line.kind })),
  });
  const row = one<{ number: string }>(deps.db, `SELECT number FROM estimates WHERE id = ? AND company_id = ?`, created.id, user.companyId);
  logAssist(deps.db, user, "estimate_draft_saved", plan.notes, getAiProvider().name, deps.now());
  return {
    estimateId: created.id,
    number: row?.number ?? null,
    href: `/estimates/${created.id}`,
    total: plan.total,
    confirmation: `Saved draft ${row?.number ?? "estimate"} (${money(plan.total)}). Nothing was sent. Open it to check the lines and send it when you're ready.`,
  };
}

/* ---------------- lead reply draft ---------------- */

type LeadRow = { id: string; number: string; customer_id: string | null; first_name: string; last_name: string; phone: string | null; email: string | null; source: string | null; notes: string | null; status: string; city: string | null; assignee_user_id: string | null };

export function findLead(db: DB, user: SessionUser, query: string): LeadRow | undefined {
  const terms = query.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((term) => term.length >= 2).slice(0, 3);
  const number = query.match(/\b[A-Z]{1,4}-\d{2,6}\b/i)?.[0];
  const office = canDispatch(user.role);
  const scope = office ? "" : " AND assignee_user_id = ?";
  const extra = office ? [] : [user.id];
  if (number) {
    const row = one<LeadRow>(db, `SELECT * FROM leads WHERE company_id = ? AND upper(number) = upper(?)${scope}`, user.companyId, number, ...extra);
    if (row) return row;
  }
  if (!terms.length) return undefined;
  const where = terms.map(() => `(lower(first_name) LIKE ? OR lower(last_name) LIKE ?)`).join(" AND ");
  return one<LeadRow>(db, `SELECT * FROM leads WHERE company_id = ? AND archived = 0 AND ${where}${scope} ORDER BY last_activity_at DESC LIMIT 1`, user.companyId, ...terms.flatMap((term) => [`${term}%`, `${term}%`]), ...extra);
}

function serviceFrom(notes: string | null): string {
  const q = (notes ?? "").toLowerCase();
  for (const [word, label] of [["garage", "your garage floor"], ["patio", "your patio"], ["pool", "your pool deck"], ["porch", "your porch"], ["driveway", "your driveway"], ["shop", "your shop floor"], ["basement", "your basement floor"], ["commercial", "your floor"]] as const) {
    if (q.includes(word)) return label;
  }
  return "your floor";
}

export function templateLeadReply(lead: LeadRow, companyName: string, senderFirst: string): string {
  const what = serviceFrom(lead.notes);
  const hi = `Hi ${lead.first_name}, this is ${senderFirst} with ${companyName}.`;
  if (/won|booked|scheduled/.test(lead.status)) return `${hi} Thanks again for choosing us for ${what}. If anything comes up before your appointment, just text me here.`;
  if (/lost|dead|closed/.test(lead.status)) return `${hi} Just checking back in on ${what}. If you're still thinking about it, I'm happy to set up a free estimate whenever it works for you.`;
  if (/contact|follow|quoted|estimate/.test(lead.status)) return `${hi} Following up on ${what}. Do you have a day this week that works for us to come out, measure, and test the concrete for moisture? The estimate is free.`;
  return `${hi} Thanks for reaching out about ${what}! To get you an accurate price we'll need to measure and test the concrete for moisture. What day and time work best for a free estimate?`;
}

export async function draftLeadReply(deps: AppDeps, user: SessionUser, query: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can draft lead replies.");
  const lead = findLead(deps.db, user, query);
  if (!lead) return null;
  const company = loadCompany(deps.db, user.companyId);
  const sender = user.name.split(/\s+/)[0] || "the team";
  const draft = templateLeadReply(lead, company.name, sender);
  const provider = getAiProvider();
  const history = many<{ author: string; body: string }>(
    deps.db,
    `SELECT CASE WHEN direction = 'inbound' THEN 'Lead' ELSE 'Us' END AS author, body FROM messages WHERE company_id = ? AND customer_id = ? ORDER BY created_at DESC LIMIT 6`,
    user.companyId,
    lead.customer_id ?? "",
  ).reverse();
  const text = provider.live
    ? await withAiUsageLogging(
        (usage) => recordAiUsage(deps.db, user.companyId, "lead_reply", usage, deps.now()),
        () => provider.phraseReply({ draft, tone: "friendly, short, like a person texting; no prices or promises", companyName: company.name, history, guide: customerGuide(deps.db, user.companyId) }),
      )
    : draft;
  logAssist(deps.db, user, "lead_reply_draft", `Reply draft for ${lead.number}`, provider.name, deps.now());
  return { lead: { id: lead.id, number: lead.number, name: `${lead.first_name} ${lead.last_name}`.trim(), phone: lead.phone, status: lead.status }, text, usedModel: provider.live };
}
