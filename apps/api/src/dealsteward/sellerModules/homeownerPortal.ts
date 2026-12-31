import { normalizePhone } from "@serviceprolink/shared";
import { id, many, one, run } from "../../db";
import { ApiError } from "../../services/errors";
import type { AppDeps, SessionUser } from "../../services/types";
import {
  agentScopeSql,
  buildSmsConsentText,
  checkPublicRateLimit,
  COMPLIANCE_NOTES,
  createSellerModuleLead,
  hashSecretToken,
  nonNeg,
  randomCode,
  text,
} from "./shared";

type EnrollmentRow = {
  id: string;
  company_id: string;
  agent_id: string;
  source_deal_id: string | null;
  token_hash: string;
  homeowner_name: string;
  homeowner_email: string | null;
  homeowner_phone: string | null;
  property_address: string;
  closing_date: string | null;
  purchase_price: number | null;
  estimated_value_low: number | null;
  estimated_value_high: number | null;
  estimated_mortgage_balance: number | null;
  value_source_label: string;
  value_updated_at: string;
  agent_market_note: string | null;
  email_opt_in: number;
  sms_opt_in: number;
  consent_text: string;
  consent_at: string;
  consent_source: string;
  opted_out_at: string | null;
  created_at: string;
  updated_at: string;
};

type AlertRow = {
  id: string;
  company_id: string;
  agent_id: string;
  enrollment_id: string;
  signal_type: string;
  summary: string;
  status: string;
  lead_deal_id: string | null;
  created_at: string;
};

const PORTAL_DISCLAIMERS = [
  COMPLIANCE_NOTES.estimatesNotAppraisals,
  "Equity figures are rough estimates based on the value range and mortgage balance shown, and do not reflect closing costs, payoff fees, or liens.",
  "You may opt out of updates at any time with one click. No automated texts are sent without prior express written consent.",
];

const FLORIDA_HOMEOWNER_REMINDERS = [
  {
    title: "Florida Homestead Exemption (Mar 1 Deadline)",
    detail: "Primary Florida residents may file for Homestead Exemption with their county property appraiser by March 1 following the year of purchase.",
    sourceUrl: "https://floridarevenue.com/property/Pages/Taxpayers_Exemptions.aspx",
    sourceLabel: "Florida Dept. of Revenue — Property Tax Exemptions (Fla. Stat. § 196.011)",
  },
  {
    title: "Save Our Homes & Portability",
    detail: "Homesteaded properties benefit from the Save Our Homes assessment cap (3% or CPI, whichever is lower) and portability when moving to a new Florida homestead.",
    sourceUrl: "https://floridarevenue.com/property/Pages/Taxpayers_Homestead.aspx",
    sourceLabel: "Florida Dept. of Revenue — Homestead & Portability",
  },
  {
    title: "Annual Wind Mitigation & Insurance Checkup",
    detail: "Keep roof permits, wind mitigation reports, and flood policy documents together in case you refinance or decide to sell.",
    sourceUrl: "https://www.floir.com/",
    sourceLabel: "Florida Office of Insurance Regulation",
  },
];

function presentEnrollment(row: EnrollmentRow) {
  const low = row.estimated_value_low ?? row.purchase_price ?? 0;
  const high = row.estimated_value_high ?? row.purchase_price ?? 0;
  const mortgage = row.estimated_mortgage_balance ?? 0;
  return {
    id: row.id,
    sourceDealId: row.source_deal_id,
    homeownerName: row.homeowner_name,
    homeownerEmail: row.homeowner_email,
    homeownerPhone: row.homeowner_phone,
    propertyAddress: row.property_address,
    closingDate: row.closing_date,
    purchasePrice: row.purchase_price,
    estimatedValueLow: row.estimated_value_low,
    estimatedValueHigh: row.estimated_value_high,
    estimatedMortgageBalance: row.estimated_mortgage_balance,
    estimatedEquityLow: Math.max(0, Math.round(low - mortgage)),
    estimatedEquityHigh: Math.max(0, Math.round(high - mortgage)),
    valueSourceLabel: row.value_source_label,
    valueUpdatedAt: row.value_updated_at,
    agentMarketNote: row.agent_market_note,
    emailOptIn: row.email_opt_in === 1,
    smsOptIn: row.sms_opt_in === 1,
    consentAt: row.consent_at,
    consentSource: row.consent_source,
    optedOut: Boolean(row.opted_out_at),
    optedOutAt: row.opted_out_at,
    updatedAt: row.updated_at,
  };
}

export function listHomeownerPortals(deps: AppDeps, user: SessionUser) {
  const scope = agentScopeSql(user);
  const enrollments = many<EnrollmentRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_portal_enrollments WHERE company_id = ?${scope.sql} ORDER BY updated_at DESC LIMIT 100`,
    user.companyId,
    ...scope.params,
  );
  const alerts = many<AlertRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_portal_alerts WHERE company_id = ?${scope.sql} ORDER BY created_at DESC LIMIT 100`,
    user.companyId,
    ...scope.params,
  );
  return {
    enrollments: enrollments.map(presentEnrollment),
    alerts: alerts.map((a) => ({
      id: a.id,
      enrollmentId: a.enrollment_id,
      signalType: a.signal_type,
      summary: a.summary,
      status: a.status,
      leadDealId: a.lead_deal_id,
      createdAt: a.created_at,
    })),
    compliance: COMPLIANCE_NOTES,
  };
}

export function enrollHomeownerPortal(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const homeownerName = text(body.homeownerName, 140);
  const propertyAddress = text(body.propertyAddress, 240);
  if (!homeownerName || !propertyAddress) {
    throw new ApiError(400, "BAD_REQUEST", "Homeowner name and property address are required.");
  }
  const emailOptIn = body.emailOptIn === true;
  const smsOptIn = body.smsOptIn === true;
  if (!emailOptIn && !smsOptIn) {
    throw new ApiError(400, "CONSENT_REQUIRED", "Past clients must explicitly opt in to email or SMS portal updates before enrollment.");
  }
  const consentSource = text(body.consentSource, 200) || "Closing opt-in form";
  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, user.companyId);
  const consentText = text(body.consentText, 800) || buildSmsConsentText(company?.name || user.name || "DealSteward Brokerage");

  const now = deps.now().toISOString();
  const enrollmentId = id("dsmhp");
  const rawToken = randomCode(18);
  const tokenHash = hashSecretToken("homeowner_portal", rawToken);

  const purchasePrice = body.purchasePrice === undefined ? null : nonNeg(body.purchasePrice, 0) || null;
  const estimatedValueLow = body.estimatedValueLow === undefined ? purchasePrice : nonNeg(body.estimatedValueLow, 0) || null;
  const estimatedValueHigh =
    body.estimatedValueHigh === undefined
      ? estimatedValueLow
        ? Math.round(estimatedValueLow * 1.06)
        : null
      : nonNeg(body.estimatedValueHigh, 0) || null;
  const estimatedMortgageBalance = body.estimatedMortgageBalance === undefined ? null : nonNeg(body.estimatedMortgageBalance, 0);

  run(
    deps.db,
    `INSERT INTO dealsteward_sm_portal_enrollments (
      id, company_id, agent_id, source_deal_id, token_hash, homeowner_name, homeowner_email, homeowner_phone,
      property_address, closing_date, purchase_price, estimated_value_low, estimated_value_high,
      estimated_mortgage_balance, value_source_label, value_updated_at, agent_market_note,
      email_opt_in, sms_opt_in, consent_text, consent_at, consent_source, opted_out_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    enrollmentId,
    user.companyId,
    user.id,
    text(body.sourceDealId, 80) || null,
    tokenHash,
    homeownerName,
    text(body.homeownerEmail, 160) || null,
    text(body.homeownerPhone, 40) ? normalizePhone(text(body.homeownerPhone, 40)) : null,
    propertyAddress,
    text(body.closingDate, 30) || null,
    purchasePrice,
    estimatedValueLow,
    estimatedValueHigh,
    estimatedMortgageBalance,
    text(body.valueSourceLabel, 180) || "Agent-entered planning estimate (not an appraisal)",
    now,
    text(body.agentMarketNote, 1000) || null,
    emailOptIn ? 1 : 0,
    smsOptIn ? 1 : 0,
    consentText,
    now,
    consentSource,
    now,
    now,
  );

  const row = one<EnrollmentRow>(deps.db, `SELECT * FROM dealsteward_sm_portal_enrollments WHERE id = ?`, enrollmentId)!;
  return {
    enrollment: presentEnrollment(row),
    portalToken: rawToken,
    portalPath: `/homeowner-portal/${rawToken}`,
  };
}

export function updateHomeownerPortalSnapshot(
  deps: AppDeps,
  user: SessionUser,
  enrollmentId: string,
  body: Record<string, unknown>,
) {
  const scope = agentScopeSql(user);
  const row = one<EnrollmentRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_portal_enrollments WHERE id = ? AND company_id = ?${scope.sql}`,
    enrollmentId,
    user.companyId,
    ...scope.params,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Portal enrollment not found.");

  const now = deps.now().toISOString();
  const low = body.estimatedValueLow === undefined ? row.estimated_value_low : nonNeg(body.estimatedValueLow, 0);
  const high = body.estimatedValueHigh === undefined ? row.estimated_value_high : nonNeg(body.estimatedValueHigh, 0);
  const mortgage =
    body.estimatedMortgageBalance === undefined ? row.estimated_mortgage_balance : nonNeg(body.estimatedMortgageBalance, 0);
  const sourceLabel = text(body.valueSourceLabel, 180) || row.value_source_label;
  const marketNote = body.agentMarketNote === undefined ? row.agent_market_note : text(body.agentMarketNote, 1000) || null;

  run(
    deps.db,
    `UPDATE dealsteward_sm_portal_enrollments
     SET estimated_value_low = ?, estimated_value_high = ?, estimated_mortgage_balance = ?,
         value_source_label = ?, value_updated_at = ?, agent_market_note = ?, updated_at = ?
     WHERE id = ? AND company_id = ?`,
    low,
    high,
    mortgage,
    sourceLabel,
    now,
    marketNote,
    now,
    enrollmentId,
    user.companyId,
  );
  const updated = one<EnrollmentRow>(deps.db, `SELECT * FROM dealsteward_sm_portal_enrollments WHERE id = ?`, enrollmentId)!;
  return { enrollment: presentEnrollment(updated) };
}

function enrollmentByToken(deps: AppDeps, token: string): EnrollmentRow {
  const cleaned = text(token, 120);
  if (!cleaned) throw new ApiError(404, "NOT_FOUND", "Homeowner portal link not found.");
  const row = one<EnrollmentRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_portal_enrollments WHERE token_hash = ?`,
    hashSecretToken("homeowner_portal", cleaned),
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Homeowner portal link not found.");
  return row;
}

export function getPublicHomeownerPortal(deps: AppDeps, token: string, ipKey: string) {
  checkPublicRateLimit(`portal_open:${ipKey}`);
  const row = enrollmentByToken(deps, token);
  const now = deps.now().toISOString();

  run(
    deps.db,
    `INSERT INTO dealsteward_sm_portal_events (id, company_id, enrollment_id, event_type, details_json, created_at)
     VALUES (?, ?, ?, 'open', NULL, ?)`,
    id("dsmpe"),
    row.company_id,
    row.id,
    now,
  );

  // If homeowner opens their portal 3+ times, log a gentle engagement signal (property/action only — never protected traits)
  const openCount = one<{ c: number }>(
    deps.db,
    `SELECT COUNT(*) AS c FROM dealsteward_sm_portal_events WHERE enrollment_id = ? AND event_type = 'open'`,
    row.id,
  )?.c ?? 0;

  if (openCount === 3 && !row.opted_out_at) {
    run(
      deps.db,
      `INSERT INTO dealsteward_sm_portal_alerts (id, company_id, agent_id, enrollment_id, signal_type, summary, status, created_at)
       VALUES (?, ?, ?, ?, 'repeat_portal_opens', ?, 'open', ?)`,
      id("dsmpa"),
      row.company_id,
      row.agent_id,
      row.id,
      `${row.homeowner_name} (${row.property_address}) opened their Homeowner Portal 3 times.`,
      now,
    );
  }

  const full = presentEnrollment(row);
  return {
    portal: {
      homeownerName: full.homeownerName,
      propertyAddress: full.propertyAddress,
      closingDate: full.closingDate,
      purchasePrice: full.purchasePrice,
      estimatedValueLow: full.estimatedValueLow,
      estimatedValueHigh: full.estimatedValueHigh,
      estimatedEquityLow: full.estimatedEquityLow,
      estimatedEquityHigh: full.estimatedEquityHigh,
      valueSourceLabel: full.valueSourceLabel,
      valueUpdatedAt: full.valueUpdatedAt,
      agentMarketNote: full.agentMarketNote,
      optedOut: full.optedOut,
    },
    reminders: FLORIDA_HOMEOWNER_REMINDERS,
    disclaimers: PORTAL_DISCLAIMERS,
  };
}

const ALLOWED_SIGNALS = new Set(["valuation_check", "thinking_of_selling", "refi_equity_check"]);

export function recordPublicPortalSignal(
  deps: AppDeps,
  token: string,
  body: Record<string, unknown>,
  ipKey: string,
) {
  checkPublicRateLimit(`portal_signal:${ipKey}`);
  const row = enrollmentByToken(deps, token);
  if (row.opted_out_at) {
    throw new ApiError(400, "OPTED_OUT", "You have opted out of portal updates.");
  }
  const signalType = text(body.signalType, 60);
  if (!ALLOWED_SIGNALS.has(signalType)) {
    throw new ApiError(400, "BAD_REQUEST", "Unknown homeowner action.");
  }
  const note = text(body.note, 500);
  const now = deps.now().toISOString();

  run(
    deps.db,
    `INSERT INTO dealsteward_sm_portal_events (id, company_id, enrollment_id, event_type, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id("dsmpe"),
    row.company_id,
    row.id,
    signalType,
    note ? JSON.stringify({ note }) : null,
    now,
  );

  const labelMap: Record<string, string> = {
    valuation_check: "requested an updated home value estimate",
    thinking_of_selling: "indicated they may be thinking of selling",
    refi_equity_check: "checked refinance / equity options",
  };
  const summary = `${row.homeowner_name} (${row.property_address}) ${labelMap[signalType]}${note ? `: "${note}"` : "."}`;
  const alertId = id("dsmpa");
  run(
    deps.db,
    `INSERT INTO dealsteward_sm_portal_alerts (id, company_id, agent_id, enrollment_id, signal_type, summary, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    alertId,
    row.company_id,
    row.agent_id,
    row.id,
    signalType,
    summary,
    now,
  );

  return { recorded: true, alertId, signalType };
}

export function optOutPublicHomeownerPortal(deps: AppDeps, token: string, ipKey: string) {
  checkPublicRateLimit(`portal_optout:${ipKey}`);
  const row = enrollmentByToken(deps, token);
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE dealsteward_sm_portal_enrollments SET email_opt_in = 0, sms_opt_in = 0, opted_out_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    now,
    now,
    row.id, row.company_id,
  );
  run(
    deps.db,
    `INSERT INTO dealsteward_sm_portal_events (id, company_id, enrollment_id, event_type, details_json, created_at)
     VALUES (?, ?, ?, 'opt_out', NULL, ?)`,
    id("dsmpe"),
    row.company_id,
    row.id,
    now,
  );
  const convertedAlerts = many<{ lead_deal_id: string | null }>(
    deps.db,
    `SELECT lead_deal_id FROM dealsteward_sm_portal_alerts WHERE enrollment_id = ? AND lead_deal_id IS NOT NULL`,
    row.id,
  );
  for (const a of convertedAlerts) {
    if (a.lead_deal_id) {
      run(
        deps.db,
        `UPDATE deal_parties SET sms_consent_status = 'opted_out' WHERE deal_id = ? AND company_id = ?`,
        a.lead_deal_id,
        row.company_id,
      );
    }
  }
  return { optedOut: true, optedOutAt: now };
}

export function convertPortalAlertToLead(deps: AppDeps, user: SessionUser, alertId: string) {
  const scope = agentScopeSql(user);
  const alert = one<AlertRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_portal_alerts WHERE id = ? AND company_id = ?${scope.sql}`,
    alertId,
    user.companyId,
    ...scope.params,
  );
  if (!alert) throw new ApiError(404, "NOT_FOUND", "Alert not found.");
  if (alert.status === "converted" && alert.lead_deal_id) {
    throw new ApiError(409, "ALREADY_CONVERTED", "This sell-signal alert has already been converted to a lead.");
  }
  const enrollment = one<EnrollmentRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_portal_enrollments WHERE id = ? AND company_id = ?`,
    alert.enrollment_id,
    user.companyId,
  );
  if (!enrollment) throw new ApiError(404, "NOT_FOUND", "Enrollment not found.");
  if (enrollment.opted_out_at) {
    throw new ApiError(400, "OPTED_OUT", "Cannot convert an opted-out homeowner into an outreach lead.");
  }

  const midPrice =
    enrollment.estimated_value_low && enrollment.estimated_value_high
      ? Math.round((enrollment.estimated_value_low + enrollment.estimated_value_high) / 2)
      : enrollment.purchase_price;

  const handoff = createSellerModuleLead(deps, {
    companyId: user.companyId,
    agentId: user.id,
    moduleKey: "homeowner_portal",
    propertyAddress: enrollment.property_address,
    estimatedPrice: midPrice,
    homeownerName: enrollment.homeowner_name,
    homeownerEmail: enrollment.homeowner_email,
    homeownerPhone: enrollment.homeowner_phone,
    smsConsentGranted: enrollment.sms_opt_in === 1,
    smsConsentSource: `Homeowner Portal enrollment (${enrollment.consent_source})`,
    summaryNote: `Converted from Homeowner Portal sell signal: ${alert.summary}`,
  });

  run(
    deps.db,
    `UPDATE dealsteward_sm_portal_alerts SET status = 'converted', lead_deal_id = ? WHERE id = ? AND company_id = ?`,
    handoff.dealId,
    alert.id,
    user.companyId,
  );

  return { dealId: handoff.dealId, listingId: handoff.listingId, alertId: alert.id };
}
