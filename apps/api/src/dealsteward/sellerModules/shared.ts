import { createHash, randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { canSeeEveryDeal, normalizePhone } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../../db";
import { loadUser } from "../../services/access";
import { ApiError } from "../../services/errors";
import type { AppDeps, SessionUser } from "../../services/types";
import { addSellerUpdate, ensureListingForDeal } from "../listings";
import { addParty, createDeal, recordConsent } from "../service";
import { isPwaEnabled, isRepeatSellerModuleLead, notifySellerLeadCreated } from "../pwa";

export const SELLER_MODULE_KEYS = [
  "cash_offer_decoder",
  "homeowner_portal",
  "inherited_home",
  "prep_planner",
  "farm_dashboard",
] as const;

export type SellerModuleKey = (typeof SELLER_MODULE_KEYS)[number];

export const MODULE_LEAD_SOURCES: Record<SellerModuleKey, string> = {
  cash_offer_decoder: "Cash Offer Decoder",
  homeowner_portal: "Homeowner Portal",
  inherited_home: "Inherited Home Navigator",
  prep_planner: "Pre-Listing Prep Planner",
  farm_dashboard: "Farm & Expired Dashboard",
};

export const MODULE_PUBLIC_PREFIX: Record<SellerModuleKey, string> = {
  cash_offer_decoder: "/cash-offer",
  homeowner_portal: "/homeowner-portal",
  inherited_home: "/inherited-home",
  prep_planner: "/prep-planner",
  farm_dashboard: "/cash-offer",
};

export const MODULE_DEFAULT_HEADLINES: Record<SellerModuleKey, string> = {
  cash_offer_decoder: "Got a cash offer? Compare what you would actually net.",
  homeowner_portal: "Your Post-Closing Homeowner Equity & Market Hub",
  inherited_home: "Inherited Home Navigator: A Private Family Workspace",
  prep_planner: "Pre-Listing Prep Planner: Prioritize What Matters Before Listing",
  farm_dashboard: "Request a Local Florida Homeowner Review",
};

export function isSellerModulesEnabled(): boolean {
  return process.env.DEALSTEWARD_SELLER_MODULES === "1";
}

export function assertSellerModulesEnabled(): void {
  if (!isSellerModulesEnabled()) {
    throw new ApiError(404, "NOT_FOUND", "This DealSteward seller module is not enabled.");
  }
}

export function text(value: unknown, maxLen = 2000): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

export function num(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function nonNeg(value: unknown, fallback = 0): number {
  return Math.max(0, num(value, fallback));
}

export function hashSecretToken(scope: string, token: string): string {
  return createHash("sha256").update(`dealsteward-sm:${scope}:${token}`).digest("hex");
}

export function randomCode(bytes = 9): string {
  return randomBytes(bytes).toString("base64url");
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 40;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkPublicRateLimit(key: string, nowMs = Date.now()): void {
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets) {
      if (v.resetAt <= nowMs) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= nowMs) {
    rateBuckets.set(key, { count: 1, resetAt: nowMs + RATE_WINDOW_MS });
    return;
  }
  bucket.count += 1;
  if (bucket.count > RATE_MAX_REQUESTS) {
    throw new ApiError(429, "RATE_LIMITED", "Too many requests. Please wait a minute and try again.");
  }
}

export function resetPublicRateLimitForTests(): void {
  rateBuckets.clear();
}


const FORBIDDEN_BRAND_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\bterrazzo\b/i, reason: "Never mention terrazzo or terrazzo-style for Fortress/ArmorCoat." },
  { pattern: /\bfranchise\s+opportunit/i, reason: "Never call Fortress or ArmorCoat a franchise." },
  { pattern: /(?<!not\s+a\s+)(?<!is\s+a\s+)(?<!never\s+a\s+)\bour\s+franchise\b/i, reason: "Never call Fortress or ArmorCoat a franchise." },
  { pattern: /\b(?:fill|fills|filling|filled)\s+(?:all\s+|the\s+)?(?:expansion|control)\s+joints?\b/i, reason: "Never claim expansion or control joints are filled." },
  { pattern: /\b(?:expansion|control)\s+joints?\s+(?:are|get|will\s+be)\s+filled\b/i, reason: "Never claim expansion or control joints are filled." },
];

export function assertBrandCopyCompliance(copy: string): void {
  for (const rule of FORBIDDEN_BRAND_PATTERNS) {
    if (rule.pattern.test(copy)) {
      throw new ApiError(400, "COPY_POLICY_VIOLATION", rule.reason);
    }
  }
}

export function agentScopeSql(user: SessionUser): { sql: string; params: string[] } {
  if (canSeeEveryDeal(user.role)) return { sql: "", params: [] };
  return { sql: " AND agent_id = ?", params: [user.id] };
}

export function isHoneypotTripped(body: Record<string, unknown>): boolean {
  return Boolean(text(body.website_url) || text(body.company_fax) || text(body.hp_field));
}

export function buildSmsConsentText(senderName: string): string {
  const sender = senderName.trim() || "this real estate brokerage";
  return (
    `By checking this box, I provide prior express written consent to receive informational and marketing text messages ` +
    `and calls from ${sender} at the phone number I provided, including via automated technology. ` +
    `Consent is not a condition of receiving this estimate, report, or any service. ` +
    `Message frequency varies. Message & data rates may apply. Reply STOP to opt out or HELP for help. ` +
    `Florida Telephone Solicitation Act (Fla. Stat. § 501.059) and National/Florida Do Not Call rules apply.`
  );
}

export const COMPLIANCE_NOTES = {
  tcpaAndFtsa:
    "TCPA / Florida FTSA (Fla. Stat. § 501.059): SMS consent is unchecked by default, never required to use the tool, and records exact wording, timestamp, and source. No automated texts or calls are sent without A2P 10DLC approval and Do Not Call scrubbing.",
  fairHousing:
    "Fair Housing Act (42 U.S.C. § 3601 et seq.): All checklists, tools, and scoring use property and ownership facts only — never protected traits or demographic proxies.",
  estimatesNotAppraisals:
    "All values, equity figures, and net proceeds shown are planning estimates only — not an appraisal, broker price opinion (BPO), or guarantee of sale price.",
} as const;

export type LinkRow = {
  id: string;
  company_id: string;
  agent_id: string;
  module_key: string;
  code: string;
  enabled: number;
  display_name: string;
  brand_color: string;
  headline: string;
  phone: string | null;
  email: string | null;
  brokerage_name: string | null;
  created_at: string;
  updated_at: string;
};

export async function presentLink(row: LinkRow, publicBaseUrl = "https://dealsteward.ai") {
  const prefix = MODULE_PUBLIC_PREFIX[row.module_key as SellerModuleKey] ?? "/cash-offer";
  const publicPath = `${prefix}/${row.code}`;
  const shareUrl = `${publicBaseUrl.replace(/\/$/, "")}${publicPath}`;
  let qrSvg = "";
  try {
    qrSvg = await QRCode.toString(shareUrl, { type: "svg", margin: 1, width: 180 });
  } catch {
    qrSvg = "";
  }
  return {
    id: row.id,
    moduleKey: row.module_key,
    code: row.code,
    enabled: row.enabled === 1,
    displayName: row.display_name,
    brandColor: row.brand_color,
    headline: row.headline,
    phone: row.phone,
    email: row.email,
    brokerageName: row.brokerage_name,
    publicPath,
    shareUrl,
    qrSvg,
    smsConsentText: buildSmsConsentText(row.brokerage_name || row.display_name),
    updatedAt: row.updated_at,
  };
}

export function getOrCreateModuleLink(
  deps: AppDeps,
  user: SessionUser,
  moduleKey: SellerModuleKey,
): LinkRow {
  const existing = one<LinkRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_links WHERE company_id = ? AND agent_id = ? AND module_key = ?`,
    user.companyId,
    user.id,
    moduleKey,
  );
  if (existing) return existing;

  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, user.companyId);
  const now = deps.now().toISOString();
  const linkId = id("dsml");
  const code = randomCode(8);
  const displayName = user.name || company?.name || "DealSteward Agent";
  const brokerageName = company?.name || displayName;
  const headline = MODULE_DEFAULT_HEADLINES[moduleKey];

  run(
    deps.db,
    `INSERT INTO dealsteward_sm_links (
      id, company_id, agent_id, module_key, code, enabled, display_name, brand_color, headline, phone, email, brokerage_name, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?, '#0f4c81', ?, NULL, ?, ?, ?, ?)`,
    linkId,
    user.companyId,
    user.id,
    moduleKey,
    code,
    displayName,
    headline,
    user.email || null,
    brokerageName,
    now,
    now,
  );
  return one<LinkRow>(deps.db, `SELECT * FROM dealsteward_sm_links WHERE id = ?`, linkId)!;
}

export function updateModuleLink(
  deps: AppDeps,
  user: SessionUser,
  moduleKey: SellerModuleKey,
  body: Record<string, unknown>,
): LinkRow {
  const row = getOrCreateModuleLink(deps, user, moduleKey);
  const enabled = body.enabled === undefined ? row.enabled : body.enabled === true ? 1 : 0;
  const displayName = text(body.displayName, 120) || row.display_name;
  const rawColor = text(body.brandColor, 20);
  const brandColor = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : row.brand_color;
  const headline = text(body.headline, 240) || row.headline;
  assertBrandCopyCompliance(`${displayName} ${headline}`);
  const phone = body.phone === undefined ? row.phone : text(body.phone, 40) || null;
  const email = body.email === undefined ? row.email : text(body.email, 160) || null;
  const brokerageName = body.brokerageName === undefined ? row.brokerage_name : text(body.brokerageName, 140) || null;
  const now = deps.now().toISOString();

  run(
    deps.db,
    `UPDATE dealsteward_sm_links
     SET enabled = ?, display_name = ?, brand_color = ?, headline = ?, phone = ?, email = ?, brokerage_name = ?, updated_at = ?
     WHERE id = ? AND company_id = ?`,
    enabled,
    displayName,
    brandColor,
    headline,
    phone,
    email,
    brokerageName,
    now,
    row.id,
    user.companyId,
  );
  return one<LinkRow>(deps.db, `SELECT * FROM dealsteward_sm_links WHERE id = ?`, row.id)!;
}

export function publicLinkByCode(db: DB, moduleKey: SellerModuleKey, code: string): LinkRow {
  const cleaned = text(code, 80);
  if (!cleaned) throw new ApiError(404, "NOT_FOUND", "Link not found.");
  const row = one<LinkRow>(
    db,
    `SELECT * FROM dealsteward_sm_links WHERE module_key = ? AND code = ? AND enabled = 1`,
    moduleKey,
    cleaned,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "This link is unavailable or disabled.");
  return row;
}

export function presentPublicBranding(row: LinkRow) {
  return {
    moduleKey: row.module_key,
    code: row.code,
    displayName: row.display_name,
    brokerageName: row.brokerage_name,
    brandColor: row.brand_color,
    headline: row.headline,
    phone: row.phone,
    email: row.email,
    smsConsentText: buildSmsConsentText(row.brokerage_name || row.display_name),
    compliance: COMPLIANCE_NOTES,
  };
}

export type LeadHandoffInput = {
  companyId: string;
  agentId: string;
  moduleKey: SellerModuleKey;
  propertyAddress: string;
  estimatedPrice?: number | null;
  homeownerName: string;
  homeownerEmail?: string | null;
  homeownerPhone?: string | null;
  smsConsentGranted: boolean;
  smsConsentSource: string;
  summaryNote: string;
  createDraftListing?: boolean;
};

export function createSellerModuleLead(
  deps: AppDeps,
  input: LeadHandoffInput,
): { dealId: string; listingId: string | null; partyId: string | null } {
  const agentUser =
    loadUser(deps.db, input.agentId) ??
    (() => {
      const ownerId = one<{ id: string }>(
        deps.db,
        `SELECT id FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 ORDER BY created_at LIMIT 1`,
        input.companyId,
      )?.id;
      return ownerId ? loadUser(deps.db, ownerId) : null;
    })();

  if (!agentUser || agentUser.companyId !== input.companyId) {
    throw new ApiError(500, "AGENT_UNAVAILABLE", "Could not resolve agent for lead handoff.");
  }

  const leadSource = MODULE_LEAD_SOURCES[input.moduleKey];
  const created = createDeal(
    deps,
    agentUser,
    {
      side: "seller",
      stage: "lead",
      propertyAddress: input.propertyAddress || "Address pending homeowner review",
      purchasePrice: typeof input.estimatedPrice === "number" && input.estimatedPrice > 0 ? input.estimatedPrice : null,
      agentId: agentUser.id,
    },
    { allowBlankAddress: true },
  );
  const dealId = created.deal.id;

  run(
    deps.db,
    `UPDATE deals SET lead_source = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    leadSource,
    deps.now().toISOString(),
    dealId,
    input.companyId,
  );

  let partyId: string | null = null;
  const cleanName = input.homeownerName.trim();
  if (cleanName) {
    const normalizedPhone = input.homeownerPhone ? normalizePhone(input.homeownerPhone) : null;
    const party = addParty(deps, agentUser, dealId, {
      role: "seller",
      name: cleanName,
      email: input.homeownerEmail || undefined,
      phone: normalizedPhone || undefined,
    });
    partyId = party.id;
    if (input.smsConsentGranted && normalizedPhone) {
      recordConsent(deps, agentUser, partyId, {
        granted: true,
        source: input.smsConsentSource,
      });
    }
  }

  let listingId: string | null = null;
  if (input.createDraftListing !== false) {
    listingId = ensureListingForDeal(deps, agentUser, dealId, {
      sellerName: cleanName || undefined,
      listPrice: typeof input.estimatedPrice === "number" && input.estimatedPrice > 0 ? input.estimatedPrice : null,
      status: "coming_soon",
    });
    if (listingId && input.summaryNote.trim()) {
      addSellerUpdate(deps, agentUser, listingId, { body: input.summaryNote.trim() });
    }
  }

  // Every seller-module lead is new. The alert is queued and sent after any open save transaction commits.
  if (isPwaEnabled() && !isRepeatSellerModuleLead(deps, { dealId, companyId: input.companyId, agentId: agentUser.id, source: leadSource })) {
    notifySellerLeadCreated(deps, { dealId, companyId: input.companyId, agentId: agentUser.id, source: leadSource });
  }

  return { dealId, listingId, partyId };
}

export function listCompanyModuleLinks(db: DB, companyId: string, moduleKey: SellerModuleKey): LinkRow[] {
  return many<LinkRow>(
    db,
    `SELECT * FROM dealsteward_sm_links WHERE company_id = ? AND module_key = ? ORDER BY updated_at DESC`,
    companyId,
    moduleKey,
  );
}
