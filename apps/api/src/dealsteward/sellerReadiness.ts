import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { canSeeEveryDeal, normalizePhone } from "@serviceprolink/shared";
import { id, many, one, run, tx } from "../db";
import { ApiError } from "../services/errors";
import { loadUser } from "../services/access";
import { companyAccess } from "../services/platform";
import type { AppDeps, SessionUser } from "../services/types";
import { brokerageZone, todayKey } from "./clock";
import { createDeal } from "./service";
import { notifySellerLeadCreated } from "./pwa";
import { isDealStewardDemoCompany } from "./demo";
import { smsConsentText, parseAnswers, scoreReadiness, type ReadinessAnswers, type ReadinessResult } from "./sellerReadinessScoring";

export const SELLER_READINESS_SOURCE = "Seller Readiness Report";

type LinkRow = {
  id: string;
  company_id: string;
  agent_id: string;
  code: string;
  enabled: number;
  display_name: string | null;
  brand_color: string | null;
  headline: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  created_at: string;
  updated_at: string;
};

type SubmissionRow = {
  id: string;
  company_id: string;
  agent_id: string;
  link_id: string;
  deal_id: string | null;
  listing_id: string | null;
  property_address: string;
  property_type: string;
  answers_json: string;
  result_json: string;
  score: number;
  level: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  sms_consent: number;
  sms_consent_text: string | null;
  sms_consent_at: string | null;
  created_at: string;
};

const DEFAULT_COLOR = "#0f6e62";
const PUBLIC_WEB = "https://dealsteward.ai";

/** Global switch. Off unless DEALSTEWARD_SELLER_READINESS=1 is set on the API. */
export function sellerReadinessFeatureOn(): boolean {
  return process.env.DEALSTEWARD_SELLER_READINESS === "1";
}

function requireFeature(): void {
  if (!sellerReadinessFeatureOn()) throw new ApiError(404, "NOT_FOUND", "Not found.");
}

function text(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function color(value: unknown): string | null {
  const raw = text(value, 7);
  if (!raw) return null;
  if (!/^#[0-9a-fA-F]{6}$/.test(raw)) throw new ApiError(400, "BAD_REQUEST", "Brand color must be a hex color like #0f6e62.");
  return raw.toLowerCase();
}

function linkForAgent(deps: AppDeps, companyId: string, agentId: string): LinkRow | undefined {
  return one<LinkRow>(deps.db, `SELECT * FROM dealsteward_seller_readiness_links WHERE company_id = ? AND agent_id = ?`, companyId, agentId);
}

/** Registered brokerage name shown on public pages, separate from any custom display name. */
function brokerageName(deps: AppDeps, companyId: string): string {
  const display = one<{ display_name: string | null }>(deps.db, `SELECT display_name FROM realtor_settings WHERE company_id = ?`, companyId)?.display_name?.trim();
  return display || one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, companyId)?.name || "Your agent";
}

function agentInfo(deps: AppDeps, companyId: string, agentId: string) {
  return one<{ name: string; email: string; phone: string | null }>(deps.db, `SELECT name, email, phone FROM users WHERE id = ? AND company_id = ?`, agentId, companyId);
}

function presentLink(deps: AppDeps, row: LinkRow) {
  const agent = agentInfo(deps, row.company_id, row.agent_id);
  return {
    id: row.id,
    code: row.code,
    enabled: row.enabled === 1,
    path: `/seller-readiness/${row.code}`,
    displayName: row.display_name ?? "",
    brandColor: row.brand_color ?? DEFAULT_COLOR,
    headline: row.headline ?? "",
    contactPhone: row.contact_phone ?? "",
    contactEmail: row.contact_email ?? "",
    agentName: agent?.name ?? "",
    brokerageName: brokerageName(deps, row.company_id),
    featureOn: sellerReadinessFeatureOn(),
  };
}

/** The signed-in user's own share link, created (turned off) the first time they open the module. */
export function getSellerReadinessLink(deps: AppDeps, user: SessionUser) {
  requireFeature();
  let row = linkForAgent(deps, user.companyId, user.id);
  if (!row) {
    const now = deps.now().toISOString();
    run(
      deps.db,
      `INSERT INTO dealsteward_seller_readiness_links (id, company_id, agent_id, code, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)`,
      id("dsrl"),
      user.companyId,
      user.id,
      randomBytes(9).toString("base64url"),
      now,
      now,
    );
    row = linkForAgent(deps, user.companyId, user.id)!;
  }
  return { link: presentLink(deps, row) };
}

export function updateSellerReadinessLink(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  requireFeature();
  getSellerReadinessLink(deps, user);
  const row = linkForAgent(deps, user.companyId, user.id)!;
  const enabled = typeof body.enabled === "boolean" ? (body.enabled ? 1 : 0) : row.enabled;
  run(
    deps.db,
    `UPDATE dealsteward_seller_readiness_links SET enabled = ?, display_name = ?, brand_color = ?, headline = ?, contact_phone = ?, contact_email = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    enabled,
    body.displayName === undefined ? row.display_name : text(body.displayName, 80) || null,
    body.brandColor === undefined ? row.brand_color : color(body.brandColor),
    body.headline === undefined ? row.headline : text(body.headline, 140) || null,
    body.contactPhone === undefined ? row.contact_phone : text(body.contactPhone, 30) || null,
    body.contactEmail === undefined ? row.contact_email : text(body.contactEmail, 120) || null,
    deps.now().toISOString(),
    row.id, user.companyId,
  );
  return { link: presentLink(deps, linkForAgent(deps, user.companyId, user.id)!) };
}

export async function sellerReadinessQrSvg(deps: AppDeps, user: SessionUser, origin: string): Promise<string> {
  requireFeature();
  getSellerReadinessLink(deps, user);
  const row = linkForAgent(deps, user.companyId, user.id)!;
  const base = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) ? origin : PUBLIC_WEB;
  return QRCode.toString(`${base}/seller-readiness/${row.code}`, { type: "svg", errorCorrectionLevel: "M", margin: 1, width: 240 });
}

function publicLink(deps: AppDeps, code: string): LinkRow {
  requireFeature();
  if (!code || code.length < 6 || code.length > 40) throw new ApiError(404, "NOT_FOUND", "This report link is not available.");
  const row = one<LinkRow>(deps.db, `SELECT * FROM dealsteward_seller_readiness_links WHERE code = ?`, code);
  if (!row || row.enabled !== 1) throw new ApiError(404, "NOT_FOUND", "This report link is not available.");
  const agent = one<{ id: string }>(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, row.agent_id, row.company_id);
  if (!agent) throw new ApiError(404, "NOT_FOUND", "This report link is not available.");
  // Closed or suspended brokerages stop collecting public reports.
  if (companyAccess(deps.db, row.company_id, deps.now()).mode !== "full") throw new ApiError(404, "NOT_FOUND", "This report link is not available.");
  return row;
}

function consentTextFor(deps: AppDeps, row: LinkRow): string {
  return smsConsentText(agentInfo(deps, row.company_id, row.agent_id)?.name ?? "", brokerageName(deps, row.company_id));
}

export function publicSellerReadinessConfig(deps: AppDeps, code: string) {
  const row = publicLink(deps, code);
  const agent = agentInfo(deps, row.company_id, row.agent_id);
  return {
    branding: {
      displayName: row.display_name || brokerageName(deps, row.company_id),
      brokerageName: brokerageName(deps, row.company_id),
      demo: isDealStewardDemoCompany(row.company_id),
      agentName: agent?.name ?? "",
      brandColor: row.brand_color || DEFAULT_COLOR,
      headline: row.headline || "What could hold up your sale, and what might you walk away with?",
      contactPhone: row.contact_phone || agent?.phone || "",
      contactEmail: row.contact_email || agent?.email || "",
    },
    smsConsentText: consentTextFor(deps, row),
  };
}

function address(body: Record<string, unknown>): string {
  const value = text(body.propertyAddress, 200);
  if (value.length < 5) throw new ApiError(400, "BAD_REQUEST", "Enter the property address.");
  return value;
}

/** Scores answers without storing anything or asking for contact details. */
export function previewSellerReadiness(deps: AppDeps, code: string, body: Record<string, unknown>, ip = "local") {
  publicLink(deps, code);
  limitSellerReadinessPreview(code, ip, deps.now());
  const answers = parseAnswers(body);
  return { result: scoreReadiness(answers, { county: text(body.county, 60) }), answers };
}

// In-memory limits per 10 minutes: each visitor (IP) gets a small allowance, and each link has a higher ceiling,
// so one visitor cannot lock out an agent's real homeowners.
const hits = new Map<string, number[]>();
function limit(key: string, max: number, now: Date): void {
  const windowMs = 10 * 60 * 1000;
  const recent = (hits.get(key) ?? []).filter((time) => now.getTime() - time < windowMs);
  if (recent.length >= max) throw new ApiError(429, "RATE_LIMITED", "Too many reports from this link. Try again in a few minutes.");
  recent.push(now.getTime());
  hits.set(key, recent);
  if (hits.size > 5000) {
    for (const [k, times] of hits) if (!times.some((time) => now.getTime() - time < windowMs)) hits.delete(k);
  }
}
function limitSubmissions(code: string, ip: string, now: Date): void {
  limit("submit:ip:" + code + ":" + ip, 6, now);
  limit("submit:link:" + code, 120, now);
}
function limitSellerReadinessPreview(code: string, ip: string, now: Date): void {
  limit("preview:ip:" + code + ":" + ip, 40, now);
}
export function resetSellerReadinessLimits(): void {
  hits.clear();
}

function summaryLines(answers: ReadinessAnswers, result: ReadinessResult): string {
  const lines = [
    `${SELLER_READINESS_SOURCE}: ${result.levelLabel} (${result.score}/100)`,
    ...result.checklist.map((item) => `- [${item.severity}] ${item.title}`),
  ];
  if (result.netSheet) lines.push(`Estimated net at entered price: $${Math.round(result.netSheet.estimatedNet).toLocaleString("en-US")}`);
  if (answers.timeline !== "unknown") lines.push(`Timeline: ${answers.timeline.replace(/_/g, " ")}`);
  return lines.join("\n");
}

export type RequestMeta = { ip?: string; userAgent?: string };

export function submitSellerReadiness(deps: AppDeps, code: string, body: Record<string, unknown>, meta: RequestMeta = {}) {
  const link = publicLink(deps, code);
  if (text(body.website, 50)) throw new ApiError(400, "BAD_REQUEST", "Could not send this report.");
  const propertyAddress = address(body);
  const answers = parseAnswers(body);
  const result = scoreReadiness(answers, { county: text(body.county, 60) });
  const name = text(body.name, 120);
  const email = text(body.email, 160);
  const phoneRaw = text(body.phone, 30);
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "BAD_REQUEST", "Enter a valid email address.");
  if (phoneRaw && !phone) throw new ApiError(400, "BAD_REQUEST", "Enter a valid phone number.");
  const demo = isDealStewardDemoCompany(link.company_id);
  const hasContact = Boolean(email || phone);
  if ((name || email || phoneRaw) && !hasContact) throw new ApiError(400, "BAD_REQUEST", "Add an email or phone number so your agent can reach you.");
  let consent = body.smsConsent === true && Boolean(phone);
  limitSubmissions(code, meta.ip || "local", deps.now());
  // A phone that already replied STOP in this brokerage cannot grant consent again through this form.
  if (consent && phone && one(deps.db, `SELECT id FROM deal_parties WHERE company_id = ? AND phone = ? AND sms_consent_status = 'opted_out' LIMIT 1`, link.company_id, phone)) {
    consent = false;
  }

  const now = deps.now();
  const stamp = now.toISOString();
  const submissionId = id("dsrs");
  let dealId: string | null = null;
  let listingId: string | null = null;
  let newLead = false;

  tx(deps.db, () => {
    if (hasContact) {
      const agent = loadUser(deps.db, link.agent_id);
      if (!agent) throw new ApiError(404, "NOT_FOUND", "This report link is not available.");
      // Repeat sends from the same contact, agent, and address within 24 hours reuse the first lead.
      const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
      const duplicate = demo ? undefined : one<{ deal_id: string; listing_id: string | null }>(
        deps.db,
        `SELECT deal_id, listing_id FROM dealsteward_seller_readiness_submissions
         WHERE company_id = ? AND agent_id = ? AND deal_id IS NOT NULL AND created_at >= ?
           AND lower(property_address) = lower(?)
           AND ((? != '' AND lower(COALESCE(contact_email, '')) = lower(?)) OR (? != '' AND contact_phone = ?))
         ORDER BY created_at DESC LIMIT 1`,
        link.company_id,
        link.agent_id,
        since,
        propertyAddress,
        email,
        email,
        phone ?? "",
        phone ?? "",
      );
      if (duplicate && one(deps.db, `SELECT id FROM deals WHERE id = ? AND company_id = ?`, duplicate.deal_id, link.company_id)) {
        dealId = duplicate.deal_id;
        listingId = duplicate.listing_id;
        // Carry newer contact details and consent onto the existing seller party, never undoing an opt-out.
        const party = one<{ id: string; phone: string | null; email: string | null; sms_consent_status: string }>(
          deps.db,
          `SELECT id, phone, email, sms_consent_status FROM deal_parties WHERE deal_id = ? AND company_id = ? AND role = 'seller' ORDER BY rowid LIMIT 1`,
          dealId,
          link.company_id,
        );
        if (party) {
          const stopped = Boolean(one(deps.db, `SELECT id FROM deal_parties WHERE company_id = ? AND phone IN (?, ?) AND phone IS NOT NULL AND sms_consent_status = 'opted_out' LIMIT 1`, link.company_id, phone ?? '', party.phone ?? ''));
          const nextPhone = party.phone || phone;
          const grant = consent && Boolean(nextPhone) && !stopped && party.sms_consent_status !== 'opted_out';
          const status = stopped || party.sms_consent_status === 'opted_out' ? 'opted_out' : grant ? 'granted' : party.sms_consent_status;
          run(
            deps.db,
            `UPDATE deal_parties SET phone = ?, email = COALESCE(email, ?), sms_consent_status = ?,
               sms_consent_source = CASE WHEN ? THEN ? ELSE sms_consent_source END,
               sms_consent_at = CASE WHEN ? THEN ? ELSE sms_consent_at END
             WHERE id = ? AND company_id = ?`,
            nextPhone,
            email || null,
            status,
            grant ? 1 : 0,
            SELLER_READINESS_SOURCE + ' form /seller-readiness/' + link.code,
            grant ? 1 : 0,
            stamp,
            party.id,
            link.company_id,
          );
        }
      } else {
      const created = createDeal(deps, agent, {
        side: "seller",
        stage: "lead",
        propertyAddress,
        agentId: agent.id,
        // The homeowner's price guess stays on the report, not on the deal as a price.
      });
      dealId = created.deal.id;
      newLead = true;
      run(deps.db, `UPDATE deals SET lead_source = ? WHERE id = ? AND company_id = ?`, SELLER_READINESS_SOURCE, dealId, link.company_id);
      // A phone that already replied STOP in this brokerage stays opted out, even if the box is checked again.
      const optedOut = phone
        ? Boolean(one(deps.db, `SELECT id FROM deal_parties WHERE company_id = ? AND phone = ? AND sms_consent_status = 'opted_out' LIMIT 1`, link.company_id, phone))
        : false;
      const consentStatus = optedOut ? "opted_out" : consent ? "granted" : "unknown";
      const partyId = id("dpty");
      run(
        deps.db,
        `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status, sms_consent_source, sms_consent_at) VALUES (?, ?, ?, 'seller', ?, ?, ?, ?, ?, ?)`,
        partyId,
        dealId,
        link.company_id,
        demo ? "Demo visitor" : name || "Seller lead",
        demo ? null : email || null,
        demo ? null : phone,
        consentStatus,
        consent ? `${SELLER_READINESS_SOURCE} form /seller-readiness/${link.code}` : null,
        consent ? stamp : null,
      );
      // Draft listing: Coming soon, linked to the seller lead.
      listingId = id("lst");
      run(
        deps.db,
        `INSERT INTO listings (id, company_id, deal_id, agent_id, property_address, status, list_price, listed_at, seller_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'coming_soon', ?, ?, ?, ?, ?)`,
        listingId,
        link.company_id,
        dealId,
        agent.id,
        propertyAddress,
        null,
        todayKey(now, brokerageZone(deps.db, link.company_id, agent.id)),
        demo ? "Demo visitor" : name || "Seller lead",
        stamp,
        stamp,
      );
      run(
        deps.db,
        `INSERT INTO listing_seller_updates (id, company_id, listing_id, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        id("lsu"),
        link.company_id,
        listingId,
        `Draft listing (Coming soon, not yet listed) prefilled from the ${SELLER_READINESS_SOURCE}.\n${summaryLines(answers, result)}`,
        agent.id,
        stamp,
      );
      run(
        deps.db,
        `INSERT INTO deal_audit (id, company_id, deal_id, actor_id, action, detail_json, created_at) VALUES (?, ?, ?, NULL, 'lead.seller_readiness', ?, ?)`,
        id("daud"),
        link.company_id,
        dealId,
        JSON.stringify({ source: SELLER_READINESS_SOURCE, submissionId, smsConsent: consent }),
        stamp,
      );
      }
    }
    run(
      deps.db,
      `INSERT INTO dealsteward_seller_readiness_submissions (
        id, company_id, agent_id, link_id, deal_id, listing_id, property_address, property_type, answers_json, result_json, score, level,
        contact_name, contact_email, contact_phone, sms_consent, sms_consent_text, sms_consent_at, sms_consent_source, sms_consent_ip, sms_consent_user_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      submissionId,
      link.company_id,
      link.agent_id,
      link.id,
      dealId,
      listingId,
      propertyAddress,
      answers.propertyType,
      JSON.stringify({ ...answers, county: text(body.county, 60) }),
      JSON.stringify(result),
      result.score,
      result.level,
      demo ? (name ? "Demo visitor" : null) : name || null,
      demo ? null : email || null,
      demo ? null : phone,
      consent ? 1 : 0,
      consent ? consentTextFor(deps, link) : null,
      consent ? stamp : null,
      consent ? `public form /seller-readiness/${link.code}` : null,
      consent && !demo ? (meta.ip || null) : null,
      consent && !demo ? (meta.userAgent || "").slice(0, 300) || null : null,
      stamp,
    );
  });

  // Lead alert goes out only after the save transaction above has committed.
  if (newLead && dealId) notifySellerLeadCreated(deps, { dealId, companyId: link.company_id, agentId: link.agent_id, source: SELLER_READINESS_SOURCE });

  return { ok: true, submissionId, sentToAgent: hasContact, result };
}

function presentSubmission(row: SubmissionRow) {
  return {
    id: row.id,
    dealId: row.deal_id,
    listingId: row.listing_id,
    propertyAddress: row.property_address,
    propertyType: row.property_type,
    answers: JSON.parse(row.answers_json) as Record<string, unknown>,
    result: JSON.parse(row.result_json) as ReadinessResult,
    score: row.score,
    level: row.level,
    contact: row.contact_name || row.contact_email || row.contact_phone
      ? { name: row.contact_name, email: row.contact_email, phone: row.contact_phone }
      : null,
    smsConsent: row.sms_consent === 1,
    smsConsentText: row.sms_consent_text,
    smsConsentAt: row.sms_consent_at,
    source: SELLER_READINESS_SOURCE,
    createdAt: row.created_at,
  };
}

export function listSellerReadinessSubmissions(deps: AppDeps, user: SessionUser) {
  requireFeature();
  const rows = canSeeEveryDeal(user.role)
    ? many<SubmissionRow>(deps.db, `SELECT * FROM dealsteward_seller_readiness_submissions WHERE company_id = ? ORDER BY created_at DESC LIMIT 200`, user.companyId)
    : many<SubmissionRow>(deps.db, `SELECT * FROM dealsteward_seller_readiness_submissions WHERE company_id = ? AND agent_id = ? ORDER BY created_at DESC LIMIT 200`, user.companyId, user.id);
  return { submissions: rows.map(presentSubmission) };
}

export function getSellerReadinessSubmission(deps: AppDeps, user: SessionUser, submissionId: string) {
  requireFeature();
  const row = one<SubmissionRow>(deps.db, `SELECT * FROM dealsteward_seller_readiness_submissions WHERE id = ? AND company_id = ?`, submissionId, user.companyId);
  if (!row || (!canSeeEveryDeal(user.role) && row.agent_id !== user.id)) throw new ApiError(404, "NOT_FOUND", "Report not found.");
  return { submission: presentSubmission(row) };
}
