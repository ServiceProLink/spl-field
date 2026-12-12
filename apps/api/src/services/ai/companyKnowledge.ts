import { many, one, run, type DB } from "../../db";
import { ApiError } from "../errors";
import type { AppDeps, SessionUser } from "../types";
import { APP_BILLING_KNOWLEDGE } from "./appKnowledgeText";

/**
 * What the AI knows (Dec 10 2026).
 *  - APP_BILLING_KNOWLEDGE: how the app and ServiceProLink billing work. Same for every company; holds no company data.
 *  - company_ai_knowledge: one row per company, written by that company's owner (Settings > AI knowledge). Only the signed-in
 *    company's own row is ever read. Three parts: staff knowledge (no prices), pricing notes (only for people who can see prices)
 *    and a customer guide (rules for anything written to customers).
 *  - The live price book (selling prices only, never unit cost) is added to the pricing part at question time.
 */
export const KNOWLEDGE_MAX_CHARS = 60_000;

export type CompanyKnowledge = { staff: string; pricing: string; customer: string; updatedAt: string | null; updatedBy: string | null };

type Row = { staff_knowledge: string; pricing_knowledge: string; customer_guide: string; updated_at: string; updated_by: string | null };

export function loadCompanyKnowledge(db: DB, companyId: string): CompanyKnowledge {
  const row = one<Row>(db, `SELECT staff_knowledge, pricing_knowledge, customer_guide, updated_at, updated_by FROM company_ai_knowledge WHERE company_id = ?`, companyId);
  return { staff: row?.staff_knowledge ?? "", pricing: row?.pricing_knowledge ?? "", customer: row?.customer_guide ?? "", updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null };
}

function canEditKnowledge(db: DB, user: SessionUser): boolean {
  return user.role === "owner" || Boolean(one<{ platform_admin: number }>(db, `SELECT platform_admin FROM users WHERE id = ?`, user.id)?.platform_admin);
}

export function presentKnowledge(db: DB, user: SessionUser) {
  if (!canEditKnowledge(db, user)) throw new ApiError(403, "FORBIDDEN", "Only the owner can see or change what the AI knows about the business.");
  const knowledge = loadCompanyKnowledge(db, user.companyId);
  return { ...knowledge, maxChars: KNOWLEDGE_MAX_CHARS, appKnowledgeChars: APP_BILLING_KNOWLEDGE.length };
}

function clean(value: unknown, current: string, label: string): string {
  if (value === undefined) return current;
  if (typeof value !== "string") throw new ApiError(400, "BAD_KNOWLEDGE", `${label} must be text.`);
  const text = value.replace(/\r\n/g, "\n").trim();
  if (text.length > KNOWLEDGE_MAX_CHARS) throw new ApiError(400, "TOO_LONG", `${label} is too long (${text.length} characters; the limit is ${KNOWLEDGE_MAX_CHARS}).`);
  return text;
}

/** Owner-only. Fields left out keep their saved value. */
export function saveKnowledge(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (!canEditKnowledge(deps.db, user)) throw new ApiError(403, "FORBIDDEN", "Only the owner can change what the AI knows about the business.");
  const current = loadCompanyKnowledge(deps.db, user.companyId);
  const staff = clean(input.staff, current.staff, "Business knowledge");
  const pricing = clean(input.pricing, current.pricing, "Pricing notes");
  const customer = clean(input.customer, current.customer, "Customer guide");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO company_ai_knowledge (company_id, staff_knowledge, pricing_knowledge, customer_guide, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET staff_knowledge = excluded.staff_knowledge, pricing_knowledge = excluded.pricing_knowledge, customer_guide = excluded.customer_guide, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    user.companyId,
    staff,
    pricing,
    customer,
    now,
    user.id,
  );
  return presentKnowledge(deps.db, user);
}

const money = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

/**
 * The company's current price book as plain text for staff who can see prices. Selling prices only: unit cost, margins and the
 * price book's source notes (which mention vendor costs) are never included.
 */
export function livePriceBookText(db: DB, companyId: string): string {
  const items = many<{ kind: string; category: string | null; name: string; unit: string | null; unit_price: number; options_json: string | null; unit_size: string | null; coverage: number | null; coverage_unit: string | null }>(
    db,
    `SELECT kind, category, name, unit, unit_price, options_json, unit_size, coverage, coverage_unit FROM price_book_items WHERE company_id = ? AND archived = 0 ORDER BY kind DESC, category, position, name`,
    companyId,
  );
  if (!items.length) return "";
  const label = (category: string | null) => (category ? category.replaceAll("_", " ") : "other");
  const lines: string[] = ["LIVE PRICE BOOK (current selling prices, internal; for staff answers only, never for customer messages)"];
  const services = items.filter((item) => item.kind !== "material");
  const materials = items.filter((item) => item.kind === "material");
  if (services.length) {
    lines.push("Services and add-ons:");
    for (const item of services) {
      const options = parseOptions(item.options_json);
      lines.push(`- ${item.name}: ${item.unit_price > 0 ? `${money(item.unit_price)} per ${item.unit || "each"}` : "no selling price set"} (${label(item.category)})${options.length ? `. Options: ${options.join(", ")}` : ""}`);
    }
  }
  if (materials.length) {
    lines.push("Materials in the cost book (sold inside the services above, not priced to customers on their own):");
    for (const item of materials) {
      const size = item.unit_size ? `pack: ${item.unit_size}` : "";
      const cover = item.coverage && item.coverage_unit ? `planning coverage ${item.coverage} ${item.coverage_unit} per pack` : "";
      const price = item.unit_price > 0 ? `${money(item.unit_price)} per ${item.unit || "each"}` : "";
      lines.push(`- ${item.name} (${label(item.category)})${[price, size, cover].filter(Boolean).length ? `: ${[price, size, cover].filter(Boolean).join("; ")}` : ""}`);
    }
  }
  const company = one<{ estimate_deposit_percent: number | null; card_fee_percent: number | null; card_fee_fixed: number | null; ach_fee_percent: number | null; ach_fee_cap: number | null; pass_processing_fees: number | null }>(
    db,
    `SELECT estimate_deposit_percent, card_fee_percent, card_fee_fixed, ach_fee_percent, ach_fee_cap, pass_processing_fees FROM companies WHERE id = ?`,
    companyId,
  );
  const discounts = many<{ name: string; kind: string; value: number; cap: number | null }>(db, `SELECT name, kind, value, cap FROM company_discount_types WHERE company_id = ? AND enabled = 1 ORDER BY position`, companyId);
  const defaults: string[] = [];
  if (company?.estimate_deposit_percent) defaults.push(`usual deposit ${company.estimate_deposit_percent}%`);
  if (company?.pass_processing_fees) defaults.push(`processing fee passed to the customer: card ${company.card_fee_percent ?? 0}% + ${money(company.card_fee_fixed ?? 0)}, ACH ${company.ach_fee_percent ?? 0}%${company.ach_fee_cap ? ` (max ${money(company.ach_fee_cap)})` : ""}`);
  for (const discount of discounts) defaults.push(`discount "${discount.name}": ${discount.kind === "percent" ? `${discount.value}%` : money(discount.value)}${discount.cap ? `, capped at ${money(discount.cap)}` : ""}`);
  if (defaults.length) lines.push(`Estimate defaults: ${defaults.join("; ")}.`);
  return lines.join("\n");
}

function parseOptions(json: string | null): string[] {
  try {
    const parsed = JSON.parse(json || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 60) : [];
  } catch {
    return [];
  }
}

/** The knowledge block added to the Ask system prompt for this person. Only their own company's text is ever included. */
export function askKnowledgePrompt(db: DB, companyId: string, companyName: string, canSeePrices: boolean): string {
  const company = loadCompanyKnowledge(db, companyId);
  const parts = [`=== SERVICEPROLINK APP AND BILLING KNOWLEDGE (true for every company) ===\n${APP_BILLING_KNOWLEDGE.trim()}`];
  if (company.staff) parts.push(`=== ${companyName.toUpperCase()}: BUSINESS KNOWLEDGE (this company only; for its staff) ===\n${company.staff}`);
  if (canSeePrices) {
    const price = [company.pricing, livePriceBookText(db, companyId)].filter(Boolean).join("\n\n");
    if (price) parts.push(`=== ${companyName.toUpperCase()}: PRICING (internal; this person may see prices) ===\n${price}`);
  }
  if (company.customer) parts.push(`=== ${companyName.toUpperCase()}: HOW TO WRITE TO ITS CUSTOMERS (follow this for any message, text, email or reply meant for a customer) ===\n${company.customer}`);
  return parts.join("\n\n");
}

/** The customer-facing guide for this company, or "" when the owner hasn't written one. Used by text suggestions, lead replies and the AI rep. */
export function customerGuide(db: DB, companyId: string): string {
  return loadCompanyKnowledge(db, companyId).customer;
}

const ESTIMATE_DRAFT_LIMITS = { staff: 20_000, pricing: 8_000, customer: 8_000 };

/**
 * Knowledge block for estimate "Draft with AI" (Dec 12 2026). Only this company's own company_ai_knowledge row is read (scoped by
 * companyId). It helps the model choose price book items and quantities (products, TDS details, flake colors, warranty, terms,
 * customer guide). It never supplies prices: every unit price is re-read from the price book after the model answers, and the
 * live price book text is NOT added here (the model already gets the price book id list). Returns "" when the company has none.
 */
export function estimateDraftKnowledgePrompt(db: DB, companyId: string, companyName: string): string {
  const company = loadCompanyKnowledge(db, companyId);
  const name = companyName.toUpperCase();
  const parts: string[] = [];
  if (company.staff) parts.push(`=== ${name}: BUSINESS KNOWLEDGE (products, TDS details, flake colors, warranty, terms) ===\n${company.staff.slice(0, ESTIMATE_DRAFT_LIMITS.staff)}`);
  if (company.pricing) parts.push(`=== ${name}: PRICING NOTES (reference for quantities and coverage only; never a source of prices) ===\n${company.pricing.slice(0, ESTIMATE_DRAFT_LIMITS.pricing)}`);
  if (company.customer) parts.push(`=== ${name}: CUSTOMER GUIDE (what the company says and doesn't say to customers) ===\n${company.customer.slice(0, ESTIMATE_DRAFT_LIMITS.customer)}`);
  return parts.join("\n\n");
}
