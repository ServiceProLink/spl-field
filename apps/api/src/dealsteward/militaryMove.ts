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
import {
  INSTALLATIONS,
  MILITARY_MOVE_SOURCE,
  smsConsentText,
  buildMovePlan,
  parseMoveAnswers,
  planSummaryLines,
  type MoveAnswers,
  type MovePlan,
} from "./militaryMovePlan";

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
  move_date: string;
  housing_status: string;
  intent: string;
  installation: string | null;
  answers_json: string;
  plan_json: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  sms_consent: number;
  sms_consent_text: string | null;
  sms_consent_at: string | null;
  created_at: string;
};

const DEFAULT_COLOR = "#0f6e62";
const DEFAULT_HEADLINE = "Moving? Plan whether to sell or rent, working back from your move date.";
const PUBLIC_WEB = "https://dealsteward.ai";

/** Global switch. Off unless DEALSTEWARD_MILITARY_MOVE=1 is set on the API. */
export function militaryMoveFeatureOn(): boolean {
  return process.env.DEALSTEWARD_MILITARY_MOVE === "1";
}

function requireFeature(): void {
  if (!militaryMoveFeatureOn()) throw new ApiError(404, "NOT_FOUND", "Not found.");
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
  return one<LinkRow>(deps.db, `SELECT * FROM dealsteward_military_move_links WHERE company_id = ? AND agent_id = ?`, companyId, agentId);
}

function brokerageName(deps: AppDeps, companyId: string): string {
  const display = one<{ display_name: string | null }>(deps.db, `SELECT display_name FROM realtor_settings WHERE company_id = ?`, companyId)?.display_name?.trim();
  return display || one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, companyId)?.name || "Your agent";
}

function agentInfo(deps: AppDeps, companyId: string, agentId: string) {
  return one<{ name: string; email: string; phone: string | null }>(deps.db, `SELECT name, email, phone FROM users WHERE id = ? AND company_id = ?`, agentId, companyId);
}

/** Who the consent wording names: the agent, plus the brokerage's name so the brokerage is always identified. */
function senderName(deps: AppDeps, row: LinkRow): string {
  const brokerage = brokerageName(deps, row.company_id);
  const agent = agentInfo(deps, row.company_id, row.agent_id)?.name?.trim();
  return agent && agent !== brokerage ? `${agent} at ${brokerage}` : brokerage;
}

function presentLink(deps: AppDeps, row: LinkRow) {
  const agent = agentInfo(deps, row.company_id, row.agent_id);
  return {
    id: row.id,
    code: row.code,
    enabled: row.enabled === 1,
    path: `/military-move/${row.code}`,
    displayName: row.display_name ?? "",
    brandColor: row.brand_color ?? DEFAULT_COLOR,
    headline: row.headline ?? "",
    contactPhone: row.contact_phone ?? "",
    contactEmail: row.contact_email ?? "",
    agentName: agent?.name ?? "",
    brokerageName: brokerageName(deps, row.company_id),
    featureOn: militaryMoveFeatureOn(),
  };
}

/** The signed-in user's own share link, created (turned off) the first time they open the module. */
export function getMilitaryMoveLink(deps: AppDeps, user: SessionUser) {
  requireFeature();
  let row = linkForAgent(deps, user.companyId, user.id);
  if (!row) {
    const now = deps.now().toISOString();
    run(
      deps.db,
      `INSERT INTO dealsteward_military_move_links (id, company_id, agent_id, code, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)`,
      id("dmml"),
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

export function updateMilitaryMoveLink(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  requireFeature();
  getMilitaryMoveLink(deps, user);
  const row = linkForAgent(deps, user.companyId, user.id)!;
  const enabled = typeof body.enabled === "boolean" ? (body.enabled ? 1 : 0) : row.enabled;
  run(
    deps.db,
    `UPDATE dealsteward_military_move_links SET enabled = ?, display_name = ?, brand_color = ?, headline = ?, contact_phone = ?, contact_email = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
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

export async function militaryMoveQrSvg(deps: AppDeps, user: SessionUser, origin: string): Promise<string> {
  requireFeature();
  getMilitaryMoveLink(deps, user);
  const row = linkForAgent(deps, user.companyId, user.id)!;
  const base = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) ? origin : PUBLIC_WEB;
  return QRCode.toString(`${base}/military-move/${row.code}`, { type: "svg", errorCorrectionLevel: "M", margin: 1, width: 240 });
}

function publicLink(deps: AppDeps, code: string): LinkRow {
  requireFeature();
  if (!code || code.length < 6 || code.length > 40) throw new ApiError(404, "NOT_FOUND", "This planner link is not available.");
  const row = one<LinkRow>(deps.db, `SELECT * FROM dealsteward_military_move_links WHERE code = ?`, code);
  if (!row || row.enabled !== 1) throw new ApiError(404, "NOT_FOUND", "This planner link is not available.");
  const agent = one<{ id: string }>(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, row.agent_id, row.company_id);
  if (!agent) throw new ApiError(404, "NOT_FOUND", "This planner link is not available.");
  // Closed, suspended, or otherwise not fully active brokerages do not take new public plans.
  if (companyAccess(deps.db, row.company_id, deps.now()).mode !== "full") throw new ApiError(404, "NOT_FOUND", "This planner link is not available.");
  return row;
}

export function publicMilitaryMoveConfig(deps: AppDeps, code: string) {
  const row = publicLink(deps, code);
  const agent = agentInfo(deps, row.company_id, row.agent_id);
  return {
    branding: {
      displayName: row.display_name || brokerageName(deps, row.company_id),
      brokerageName: brokerageName(deps, row.company_id),
      consentSender: senderName(deps, row),
      agentName: agent?.name ?? "",
      brandColor: row.brand_color || DEFAULT_COLOR,
      headline: row.headline || DEFAULT_HEADLINE,
      // Shown only if the agent enters them on the planner settings page; account details are not published automatically.
      contactPhone: row.contact_phone || "",
      contactEmail: row.contact_email || "",
    },
    installations: INSTALLATIONS,
    smsConsentText: smsConsentText(senderName(deps, row)),
  };
}

function todayFor(deps: AppDeps, link: LinkRow): string {
  return todayKey(deps.now(), brokerageZone(deps.db, link.company_id, link.agent_id));
}

/** Builds the plan without storing anything or asking for contact details. */
export function previewMilitaryMove(deps: AppDeps, code: string, body: Record<string, unknown>, ip = "local") {
  const link = publicLink(deps, code);
  limitMilitaryMovePreview(code, ip, deps.now());
  const answers = parseMoveAnswers(body);
  return { plan: buildMovePlan(answers, todayFor(deps, link)), answers };
}

// In-memory limits per 10 minutes: each visitor (IP) gets a small allowance, and each link has a higher ceiling,
// so one visitor cannot lock out an agent's real homeowners. Same approach as the Seller Readiness Report.
const hits = new Map<string, number[]>();
function limit(key: string, max: number, now: Date): void {
  const windowMs = 10 * 60 * 1000;
  const list = (hits.get(key) ?? []).filter((time) => now.getTime() - time < windowMs);
  if (list.length >= max) throw new ApiError(429, "RATE_LIMITED", "Too many plans from this link. Try again in a few minutes.");
  list.push(now.getTime());
  hits.set(key, list);
  if (hits.size > 5000) {
    for (const [k, times] of hits) if (!times.some((time) => now.getTime() - time < windowMs)) hits.delete(k);
  }
}
export function limitMilitaryMovePreview(code: string, ip: string, now: Date): void {
  limit("preview:ip:" + code + ":" + ip, 40, now);
}
function limitSubmissions(code: string, ip: string, now: Date): void {
  limit("submit:ip:" + code + ":" + ip, 6, now);
  limit("submit:link:" + code, 120, now);
}
export function resetMilitaryMoveLimits(): void {
  hits.clear();
}

/** True when this phone number previously replied STOP (or was marked opted out) anywhere in this brokerage. */
function priorOptOut(deps: AppDeps, companyId: string, phone: string | null): boolean {
  if (!phone) return false;
  return Boolean(
    one(
      deps.db,
      `SELECT id FROM deal_parties WHERE company_id = ? AND phone = ? AND (sms_opted_out_at IS NOT NULL OR sms_consent_status = 'opted_out') LIMIT 1`,
      companyId,
      phone,
    ),
  );
}

export function submitMilitaryMove(deps: AppDeps, code: string, body: Record<string, unknown>, meta: { ip?: string; userAgent?: string } = {}) {
  const link = publicLink(deps, code);
  if (text(body.website, 50)) throw new ApiError(400, "BAD_REQUEST", "Could not send this plan.");
  const answers: MoveAnswers = parseMoveAnswers(body);
  const plan: MovePlan = buildMovePlan(answers, todayFor(deps, link));
  const name = text(body.name, 120);
  const email = text(body.email, 160);
  const phoneRaw = text(body.phone, 30);
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "BAD_REQUEST", "Enter a valid email address.");
  if (phoneRaw && !phone) throw new ApiError(400, "BAD_REQUEST", "Enter a valid phone number.");
  const hasContact = Boolean(email || phone);
  if (!hasContact) throw new ApiError(400, "BAD_REQUEST", "Add an email or phone number so your agent can reach you.");
  // A new public form cannot undo an earlier STOP from the same phone number.
  const optedOutBefore = priorOptOut(deps, link.company_id, phone);
  const consent = body.smsConsent === true && Boolean(phone) && !optedOutBefore;
  const consentText = smsConsentText(senderName(deps, link));
  limitSubmissions(code, meta.ip || "local", deps.now());
  // The consent record keeps the wording the homeowner actually saw. If the agent's name or brokerage name
  // changed after the page loaded, ask them to reload rather than store different wording.
  const shownConsent = text(body.consentText, 800);
  if (body.smsConsent === true && shownConsent && shownConsent !== consentText) {
    throw new ApiError(409, "CONFLICT", "The consent wording changed. Reload the page and try again.");
  }
  const consentSource = `public form /military-move/${link.code}${meta.ip ? ` ip ${meta.ip}` : ""}${meta.userAgent ? ` ua ${meta.userAgent.slice(0, 160)}` : ""}`;

  const now = deps.now();
  const stamp = now.toISOString();
  const submissionId = id("dmms");
  let dealId: string | null = null;
  let listingId: string | null = null;
  let newLead = false;
  const owns = answers.housingStatus === "own";
  // A repeat send from the same contact on the same link within 24 hours (for example a retry) updates the earlier plan instead of creating a second lead.
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const duplicate = one<{ id: string; deal_id: string | null; listing_id: string | null }>(
    deps.db,
    `SELECT id, deal_id, listing_id FROM dealsteward_military_move_submissions
     WHERE link_id = ? AND created_at >= ? AND deal_id IS NOT NULL
       AND ((? != '' AND lower(COALESCE(contact_email, '')) = lower(?)) OR (? != '' AND contact_phone = ?))
     ORDER BY created_at DESC LIMIT 1`,
    link.id,
    since,
    email,
    email,
    phone ?? "",
    phone ?? "",
  );
  if (duplicate) {
    // Keep an earlier opt-out: a repeat send never turns consent back on, and a newly checked box only counts if the phone never opted out.
    if (consent) {
      run(deps.db, `UPDATE dealsteward_military_move_submissions SET sms_consent = 1, sms_consent_text = ?, sms_consent_at = ?, sms_consent_source = ? WHERE id = ? AND sms_consent = 0 AND company_id = ?`, consentText, stamp, consentSource, duplicate.id, link.company_id);
      if (duplicate.deal_id) {
        run(deps.db, `UPDATE deal_parties SET sms_consent_status = 'granted', sms_consent_source = ?, sms_consent_at = ? WHERE company_id = ? AND deal_id = ? AND sms_consent_status = 'unknown' AND sms_opted_out_at IS NULL`, `${MILITARY_MOVE_SOURCE} form /military-move/${link.code}`, stamp, link.company_id, duplicate.deal_id);
      }
    }
    run(
      deps.db,
      `UPDATE dealsteward_military_move_submissions SET property_address = ?, move_date = ?, housing_status = ?, intent = ?, installation = ?, answers_json = ?, plan_json = ?, contact_name = COALESCE(?, contact_name) WHERE id = ? AND company_id = ?`,
      answers.propertyAddress,
      answers.moveDate,
      answers.housingStatus,
      answers.intent,
      answers.installation || null,
      JSON.stringify(answers),
      JSON.stringify(plan),
      name || null,
      duplicate.id, link.company_id,
    );
    return { ok: true, submissionId: duplicate.id, sentToAgent: true as const, updated: true as const, plan };
  }

  tx(deps.db, () => {
    if (hasContact) {
      const agent = loadUser(deps.db, link.agent_id);
      if (!agent) throw new ApiError(404, "NOT_FOUND", "This planner link is not available.");
      const created = createDeal(deps, agent, {
        side: owns ? "seller" : "buyer",
        stage: "lead",
        propertyAddress: answers.propertyAddress,
        agentId: agent.id,
        purchasePrice: owns ? answers.estimatedPrice ?? undefined : undefined,
      });
      dealId = created.deal.id;
      newLead = true;
      run(deps.db, `UPDATE deals SET lead_source = ? WHERE id = ? AND company_id = ?`, MILITARY_MOVE_SOURCE, dealId, link.company_id);
      run(
        deps.db,
        `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status, sms_consent_source, sms_consent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id("dpty"),
        dealId,
        link.company_id,
        owns ? "seller" : "buyer",
        name || (owns ? "Seller lead" : "Relocation lead"),
        email || null,
        phone,
        consent ? "granted" : optedOutBefore ? "opted_out" : "unknown",
        consent ? `${MILITARY_MOVE_SOURCE} form /military-move/${link.code}` : null,
        consent ? stamp : null,
      );
      if (optedOutBefore && phone) {
        run(deps.db, `UPDATE deal_parties SET sms_opted_out_at = ? WHERE company_id = ? AND deal_id = ? AND phone = ?`, stamp, link.company_id, dealId, phone);
      }
      if (owns && answers.intent !== "rent_out") {
        // Draft listing: Coming soon, linked to the seller lead. Owners who plan to rent the home out do not get one.
        listingId = id("lst");
        run(
          deps.db,
          `INSERT INTO listings (id, company_id, deal_id, agent_id, property_address, status, list_price, listed_at, seller_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'coming_soon', ?, ?, ?, ?, ?)`,
          listingId,
          link.company_id,
          dealId,
          agent.id,
          answers.propertyAddress,
          answers.estimatedPrice,
          todayKey(now, brokerageZone(deps.db, link.company_id, agent.id)),
          name || "Seller lead",
          stamp,
          stamp,
        );
        run(
          deps.db,
          `INSERT INTO listing_seller_updates (id, company_id, listing_id, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          id("lsu"),
          link.company_id,
          listingId,
          `Draft listing prefilled from the ${MILITARY_MOVE_SOURCE}.\n${planSummaryLines(answers, plan)}`,
          agent.id,
          stamp,
        );
      }
      run(
        deps.db,
        `INSERT INTO deal_audit (id, company_id, deal_id, actor_id, action, detail_json, created_at) VALUES (?, ?, ?, NULL, 'lead.military_move', ?, ?)`,
        id("daud"),
        link.company_id,
        dealId,
        JSON.stringify({ source: MILITARY_MOVE_SOURCE, submissionId, smsConsent: consent, summary: planSummaryLines(answers, plan) }),
        stamp,
      );
    }
    run(
      deps.db,
      `INSERT INTO dealsteward_military_move_submissions (
        id, company_id, agent_id, link_id, deal_id, listing_id, property_address, move_date, housing_status, intent, installation, answers_json, plan_json,
        contact_name, contact_email, contact_phone, sms_consent, sms_consent_text, sms_consent_at, sms_consent_source, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      submissionId,
      link.company_id,
      link.agent_id,
      link.id,
      dealId,
      listingId,
      answers.propertyAddress,
      answers.moveDate,
      answers.housingStatus,
      answers.intent,
      answers.installation || null,
      JSON.stringify(answers),
      JSON.stringify(plan),
      name || null,
      email || null,
      phone,
      consent ? 1 : 0,
      consent ? consentText : null,
      consent ? stamp : null,
      consent ? consentSource : null,
      stamp,
    );
  });

  // Lead alert goes out only after the save transaction above has committed.
  if (newLead && dealId) notifySellerLeadCreated(deps, { dealId, companyId: link.company_id, agentId: link.agent_id, source: MILITARY_MOVE_SOURCE });

  return { ok: true, submissionId, sentToAgent: hasContact, plan };
}

function presentSubmission(row: SubmissionRow) {
  return {
    id: row.id,
    dealId: row.deal_id,
    listingId: row.listing_id,
    propertyAddress: row.property_address,
    moveDate: row.move_date,
    housingStatus: row.housing_status,
    intent: row.intent,
    installation: row.installation,
    installationLabel: INSTALLATIONS.find((item) => item.key === row.installation)?.label ?? null,
    answers: JSON.parse(row.answers_json) as MoveAnswers,
    plan: JSON.parse(row.plan_json) as MovePlan,
    contact: row.contact_name || row.contact_email || row.contact_phone ? { name: row.contact_name, email: row.contact_email, phone: row.contact_phone } : null,
    smsConsent: row.sms_consent === 1,
    smsConsentText: row.sms_consent_text,
    smsConsentAt: row.sms_consent_at,
    source: MILITARY_MOVE_SOURCE,
    createdAt: row.created_at,
  };
}

export function listMilitaryMoveSubmissions(deps: AppDeps, user: SessionUser) {
  requireFeature();
  const rows = canSeeEveryDeal(user.role)
    ? many<SubmissionRow>(deps.db, `SELECT * FROM dealsteward_military_move_submissions WHERE company_id = ? ORDER BY created_at DESC LIMIT 200`, user.companyId)
    : many<SubmissionRow>(deps.db, `SELECT * FROM dealsteward_military_move_submissions WHERE company_id = ? AND agent_id = ? ORDER BY created_at DESC LIMIT 200`, user.companyId, user.id);
  return { submissions: rows.map(presentSubmission) };
}

export function getMilitaryMoveSubmission(deps: AppDeps, user: SessionUser, submissionId: string) {
  requireFeature();
  const row = one<SubmissionRow>(deps.db, `SELECT * FROM dealsteward_military_move_submissions WHERE id = ? AND company_id = ?`, submissionId, user.companyId);
  if (!row || (!canSeeEveryDeal(user.role) && row.agent_id !== user.id)) throw new ApiError(404, "NOT_FOUND", "Plan not found.");
  return { submission: presentSubmission(row) };
}
