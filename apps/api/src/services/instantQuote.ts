/**
 * Public instant-quote widget paired with the Floor Visualizer.
 * Prices come from the company's price book; unit cost never leaves the server.
 */
import {
  INSTANT_QUOTE_SOURCE,
  QUOTE_SPACES,
  buildInstantQuote,
  isFloorSystemId,
  normalizePhone,
  type FloorSystemId,
  type QuoteSpace,
} from "@serviceprolink/shared";
import { id, one, run } from "../db";
import { companyPriceBook } from "./ai/assist";
import { ApiError } from "./errors";
import { companyFinancing } from "./estimateChoices";
import { featureOn } from "./features";
import { ensureLeadSetup, nextLeadNumber, rememberSource } from "./leads";
import { requirePublicVisualizerCompany } from "./publicVisualizer";
import type { AppDeps } from "./types";

const hits = new Map<string, number[]>();

function rateLimit(key: string, max: number, windowMs: number, now: Date): void {
  const list = (hits.get(key) ?? []).filter((at) => now.getTime() - at < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    throw new ApiError(429, "SLOW_DOWN", "Too many quote requests. Please wait a few minutes and try again.");
  }
  list.push(now.getTime());
  hits.set(key, list);
}

function spaceOf(value: unknown): QuoteSpace {
  return QUOTE_SPACES.some((item) => item.value === value) ? (value as QuoteSpace) : "garage";
}

export function publicInstantQuote(deps: AppDeps, slug: string, query: { squareFeet?: string; space?: string; system?: string; blendName?: string }) {
  const company = requirePublicVisualizerCompany(deps.db, slug);
  const squareFeet = Number(query.squareFeet);
  if (!(squareFeet > 0) || squareFeet > 200000) throw new ApiError(400, "BAD_SQFT", "Enter the approximate square feet.");
  const system: FloorSystemId = isFloorSystemId(query.system) ? query.system : "flake";
  const items = companyPriceBook(deps.db, company.id).map((item) => ({
    id: item.id,
    name: item.name,
    unit: item.unit,
    unitPrice: Number(item.unit_price) || 0,
    kind: item.kind,
    category: item.category,
  }));
  const quote = buildInstantQuote({
    squareFeet,
    space: spaceOf(query.space),
    system,
    blendName: query.blendName ?? null,
    items,
    showTiers: featureOn(deps.db, company.id, "goodBetterBest"),
  });
  const financing = companyFinancing(deps.db, company.id);
  const mid = quote.tiers.find((tier) => tier.recommended)?.high ?? quote.high;
  return {
    quote,
    financing: financing.available && mid >= financing.minAmount
      ? { enabled: true, url: financing.url, heading: financing.heading, body: financing.body, cta: financing.cta, disclosure: financing.disclosure }
      : { enabled: false },
  };
}

function splitName(value: unknown): { first: string; last: string } {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  if (name.length < 2) throw new ApiError(400, "NAME_REQUIRED", "Enter your name.");
  const parts = name.split(" ");
  return { first: parts[0]!, last: parts.slice(1).join(" ") };
}

export function submitInstantQuoteLead(deps: AppDeps, slug: string, input: Record<string, unknown>, ip: string) {
  const company = requirePublicVisualizerCompany(deps.db, slug);
  rateLimit(`quote-lead:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 8, 60 * 60_000, deps.now());
  const { first, last } = splitName(input.name ?? `${input.firstName ?? ""} ${input.lastName ?? ""}`);
  const phone = normalizePhone(typeof input.phone === "string" ? input.phone : "");
  if (!phone) throw new ApiError(400, "PHONE_REQUIRED", "Enter a phone number.");
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "EMAIL_REQUIRED", "Enter an email address.");
  const priced = publicInstantQuote(deps, slug, {
    squareFeet: String(input.squareFeet ?? ""),
    space: String(input.space ?? "garage"),
    system: String(input.floorSystem ?? input.system ?? "flake"),
    blendName: typeof input.blendName === "string" ? input.blendName : undefined,
  });
  const tierKey = typeof input.tier === "string" ? input.tier : "better";
  const tier = priced.quote.tiers.find((item) => item.key === tierKey) ?? priced.quote.tiers[0]!;
  const address1 = typeof input.address1 === "string" && input.address1.trim() ? input.address1.trim().slice(0, 120) : null;
  const city = typeof input.city === "string" && input.city.trim() ? input.city.trim().slice(0, 80) : null;
  const now = deps.now().toISOString();
  ensureLeadSetup(deps.db, company.id);
  rememberSource(deps.db, company.id, INSTANT_QUOTE_SOURCE);
  const customerId = id("cus");
  const leadId = id("lead");
  const notes = [
    "Instant Quote Widget",
    `Space: ${priced.quote.space}`,
    `Sq ft: ${priced.quote.squareFeet}`,
    `System: ${priced.quote.system}`,
    priced.quote.blendName ? `Blend: ${priced.quote.blendName}` : null,
    `Selected: ${tier.name} (${tier.itemName})`,
    `Range: $${tier.low.toFixed(0)} – $${tier.high.toFixed(0)}`,
    input.financingClicked === true ? "Homeowner opened the financing prequal link." : null,
  ].filter(Boolean).join("\n");
  run(
    deps.db,
    `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 'mobile', ?)`,
    customerId, company.id, first, last, phone, email, address1, city, now,
  );
  const number = nextLeadNumber(deps.db, company.id);
  run(
    deps.db,
    `INSERT INTO leads (
      id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code,
      source, notes, status, value, assignee_user_id, tags, archived, external_id, created_at, updated_at, last_activity_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 'New Lead', ?, NULL, NULL, 0, NULL, ?, ?, ?)`,
    leadId, company.id, number, customerId, first, last, phone, email, address1, city, INSTANT_QUOTE_SOURCE, notes, Math.round(tier.high), now, now, now,
  );
  run(deps.db, `UPDATE leads SET service_type = ? WHERE id = ?`, QUOTE_SPACES.find((item) => item.value === priced.quote.space)?.label ?? "Garage", leadId);
  return { ok: true, leadId, quote: priced.quote, selected: tier };
}
