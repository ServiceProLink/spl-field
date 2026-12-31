import QRCode from "qrcode";
import { id, many, one, run } from "../../db";
import { ApiError } from "../../services/errors";
import type { AppDeps, SessionUser } from "../../services/types";
import {
  agentScopeSql,
  buildSmsConsentText,
  checkPublicRateLimit,
  COMPLIANCE_NOTES,
  createSellerModuleLead,
  isHoneypotTripped,
  nonNeg,
  text,
} from "./shared";

export const FREE_PUBLIC_DATA_SOURCES = [
  {
    name: "Florida Dept. of Revenue — Property Tax Data Portal (NAL Assessment Rolls)",
    url: "https://floridarevenue.com/property/Pages/DataPortal.aspx",
    cost: "Free public download",
  },
  {
    name: "Escambia County Property Appraiser",
    url: "https://escpa.org/",
    cost: "Free public records",
  },
  {
    name: "Santa Rosa County Property Appraiser",
    url: "https://srcpa.gov/",
    cost: "Free public records",
  },
  {
    name: "Okaloosa County Property Appraiser",
    url: "https://okaloosapa.com/",
    cost: "Free public records",
  },
] as const;

export const PLUGGABLE_DATA_PROVIDERS = [
  {
    key: "mls_expired_feed",
    name: "MLS Expired / Withdrawn Feed",
    status: "stub_not_connected",
    paidDataPurchased: false,
    note: "Requires licensed brokerage MLS RETS/RESO Web API agreement. Import expired CSV manually until connected.",
  },
  {
    key: "paid_avm_enrichment",
    name: "Automated Valuation / Property Enrichment (e.g., RentCast)",
    status: "stub_not_connected",
    paidDataPurchased: false,
    note: "Optional paid connector — disabled by default; no subscription purchased.",
  },
  {
    key: "county_gis_api",
    name: "County Property Appraiser Direct API",
    status: "stub_not_connected",
    paidDataPurchased: false,
    note: "Pluggable stub for future automated Florida county parcel sync.",
  },
] as const;

export const FARM_COMPLIANCE_NOTES = [
  COMPLIANCE_NOTES.fairHousing,
  "Do Not Call & Florida FTSA (Fla. Stat. § 501.059): Expired, withdrawn, or FSBO status is NOT consent to call or text. Scrub any phone outreach against National DNC, Florida DNC, and your brokerage's internal suppression list.",
  "Direct mail with a tracked QR code lets homeowners opt in voluntarily online before any phone/SMS follow-up.",
  COMPLIANCE_NOTES.estimatesNotAppraisals,
];

/**
 * Fair Housing-compliant transparent parcel scoring.
 * Uses strictly public property/ownership signals — never protected traits or demographic proxies.
 */
export function scoreFarmParcel(input: {
  yearsOwned: number;
  absenteeOwner: boolean;
  listingStatus: string;
}): { score: number; breakdown: { factor: string; points: number; reason: string }[] } {
  const breakdown: { factor: string; points: number; reason: string }[] = [];
  if (input.yearsOwned >= 15) {
    breakdown.push({ factor: "ownership_tenure", points: 30, reason: `Owned ${Math.round(input.yearsOwned)} years (15+ years public tenure)` });
  } else if (input.yearsOwned >= 7) {
    breakdown.push({ factor: "ownership_tenure", points: 20, reason: `Owned ${Math.round(input.yearsOwned)} years (7–14 years public tenure)` });
  } else if (input.yearsOwned >= 4) {
    breakdown.push({ factor: "ownership_tenure", points: 10, reason: `Owned ${Math.round(input.yearsOwned)} years (4–6 years public tenure)` });
  }

  if (input.absenteeOwner) {
    breakdown.push({ factor: "absentee_mailing", points: 25, reason: "Public mailing address differs from property address" });
  }

  const st = input.listingStatus.toLowerCase();
  if (st === "expired" || st === "withdrawn") {
    breakdown.push({ factor: "prior_listing_status", points: 35, reason: `Prior listing marked ${st} (agent-supplied CSV)` });
  }

  const score = Math.min(100, breakdown.reduce((sum, b) => sum + b.points, 0));
  return { score, breakdown };
}

function parseCsvLines(csvText: string): Record<string, string>[] {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitRow(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length && rows.length < 2000; i++) {
    const vals = splitRow(lines[i]);
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) rec[h] = vals[idx] ?? "";
    });
    rows.push(rec);
  }
  return rows;
}

function csvEscape(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function listFarmsDashboard(deps: AppDeps, user: SessionUser) {
  const scope = agentScopeSql(user);
  const farms = many<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_farms WHERE company_id = ?${scope.sql} ORDER BY updated_at DESC LIMIT 50`,
    user.companyId,
    ...scope.params,
  );
  const suppressions = many<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_farm_suppressions WHERE company_id = ? ORDER BY created_at DESC LIMIT 200`,
    user.companyId,
  );
  const mailings = many<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_farm_mailings WHERE company_id = ? ORDER BY created_at DESC LIMIT 50`,
    user.companyId,
  );
  return {
    farms: farms.map((f) => {
      const count = one<{ c: number }>(deps.db, `SELECT COUNT(*) AS c FROM dealsteward_sm_farm_parcels WHERE farm_id = ?`, String(f.id))?.c ?? 0;
      return {
        id: f.id,
        name: f.name,
        county: f.county,
        zipCodes: f.zip_codes,
        targetLandingUrl: f.target_landing_url,
        notes: f.notes,
        parcelCount: count,
        updatedAt: f.updated_at,
      };
    }),
    suppressions: suppressions.map((s) => ({
      id: s.id,
      matchValue: s.match_value,
      reason: s.reason,
      createdAt: s.created_at,
    })),
    mailings: mailings.map((m) => ({
      id: m.id,
      farmId: m.farm_id,
      recipientCount: m.recipient_count,
      suppressedCount: m.suppressed_count,
      unitCost: m.unit_cost,
      estimatedTotalCost: m.estimated_total_cost,
      createdAt: m.created_at,
    })),
    freePublicSources: FREE_PUBLIC_DATA_SOURCES,
    pluggableProviders: PLUGGABLE_DATA_PROVIDERS,
    compliance: FARM_COMPLIANCE_NOTES,
  };
}

export function createFarmArea(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const name = text(body.name, 140);
  const county = text(body.county, 80);
  if (!name || !county) throw new ApiError(400, "BAD_REQUEST", "Farm name and Florida county are required.");
  const now = deps.now().toISOString();
  const farmId = id("dsmfm");
  run(
    deps.db,
    `INSERT INTO dealsteward_sm_farms (id, company_id, agent_id, name, county, zip_codes, target_landing_url, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    farmId,
    user.companyId,
    user.id,
    name,
    county,
    text(body.zipCodes, 200) || null,
    text(body.targetLandingUrl, 300) || "https://dealsteward.ai/seller-readiness",
    text(body.notes, 600) || null,
    now,
    now,
  );
  return { id: farmId, name, county, createdAt: now };
}

export function importFarmParcelsCsv(deps: AppDeps, user: SessionUser, farmId: string, body: Record<string, unknown>) {
  const farm = one<{ id: string }>(
    deps.db,
    `SELECT id FROM dealsteward_sm_farms WHERE id = ? AND company_id = ?`,
    farmId,
    user.companyId,
  );
  if (!farm) throw new ApiError(404, "NOT_FOUND", "Farm area not found.");

  const csvText = text(body.csvText, 500_000);
  const sourceLabel = text(body.sourceLabel, 120) || "Florida DOR / County Property Appraiser CSV";
  const rows = parseCsvLines(csvText);
  if (rows.length === 0) throw new ApiError(400, "BAD_REQUEST", "Provide CSV text with a header row and at least one parcel row.");

  const now = deps.now();
  const nowIso = now.toISOString();
  const currentYear = now.getUTCFullYear();
  let imported = 0;

  for (const r of rows) {
    const propertyAddress = text(r.property_address || r.phy_addr1 || r.site_address || r.address, 240);
    if (!propertyAddress) continue;
    const parcelId = text(r.parcel_id || r.parcelno || r.parcel, 80) || null;
    const ownerName = text(r.owner_name || r.own_name || r.owner, 140) || null;
    const mailCityStateZip = [r.own_city, r.own_state, r.own_zipcd].filter(Boolean).join(" ").trim();
    const rawMail = text(r.mailing_address || r.own_addr1 || r.mail_address, 240);
    const mailingAddress = (rawMail ? (mailCityStateZip && !rawMail.includes(mailCityStateZip) ? `${rawMail}, ${mailCityStateZip}` : rawMail) : propertyAddress);
    const rawVal = String(r.assessed_value || r.jv || r.just_value || "").replace(/[$,\s]/g, "");
    const assessedValue = nonNeg(rawVal, 0) || null;
    const lastSaleYear = Number(r.last_sale_year || r.sale_yr1 || 0);
    const yearsOwned =
      r.years_owned !== undefined && r.years_owned !== ""
        ? nonNeg(r.years_owned, 0)
        : lastSaleYear > 1900 && lastSaleYear <= currentYear
          ? currentYear - lastSaleYear
          : 0;
    const absenteeOwner =
      mailingAddress.toLowerCase().replace(/[^a-z0-9]/g, "") !== propertyAddress.toLowerCase().replace(/[^a-z0-9]/g, "");
    const listingStatus = text(r.listing_status || r.status, 40) || "off_market";
    const expiredDate = text(r.expired_date, 30) || null;

    const scored = scoreFarmParcel({ yearsOwned, absenteeOwner, listingStatus });

    run(
      deps.db,
      `INSERT INTO dealsteward_sm_farm_parcels (
        id, company_id, farm_id, parcel_id, property_address, owner_name, mailing_address,
        assessed_value, years_owned, absentee_owner, listing_status, expired_date,
        score, score_breakdown_json, source_label, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id("dsmfp"),
      user.companyId,
      farmId,
      parcelId,
      propertyAddress,
      ownerName,
      mailingAddress,
      assessedValue,
      yearsOwned,
      absenteeOwner ? 1 : 0,
      listingStatus,
      expiredDate,
      scored.score,
      JSON.stringify(scored.breakdown),
      sourceLabel,
      nowIso,
    );
    imported += 1;
  }

  return { farmId, imported, sourceLabel };
}

export function listFarmParcels(deps: AppDeps, user: SessionUser, farmId: string) {
  const farm = one<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_farms WHERE id = ? AND company_id = ?`,
    farmId,
    user.companyId,
  );
  if (!farm) throw new ApiError(404, "NOT_FOUND", "Farm area not found.");
  const parcels = many<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_farm_parcels WHERE company_id = ? AND farm_id = ? ORDER BY score DESC, property_address ASC LIMIT 500`,
    user.companyId,
    farmId,
  );
  return {
    farm: { id: farm.id, name: farm.name, county: farm.county, targetLandingUrl: farm.target_landing_url },
    parcels: parcels.map((p) => ({
      id: p.id,
      parcelId: p.parcel_id,
      propertyAddress: p.property_address,
      ownerName: p.owner_name,
      mailingAddress: p.mailing_address,
      assessedValue: p.assessed_value,
      yearsOwned: p.years_owned,
      absenteeOwner: p.absentee_owner === 1,
      listingStatus: p.listing_status,
      expiredDate: p.expired_date,
      score: p.score,
      scoreBreakdown: JSON.parse(String(p.score_breakdown_json || "[]")),
      sourceLabel: p.source_label,
    })),
  };
}

export function addFarmSuppression(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const matchValue = text(body.matchValue, 240);
  if (!matchValue) throw new ApiError(400, "BAD_REQUEST", "Address, parcel ID, or owner name to suppress is required.");
  const reason = text(body.reason, 200) || "Internal Do-Not-Mail / Do-Not-Contact request";
  const now = deps.now().toISOString();
  const suppId = id("dsmfs");
  run(
    deps.db,
    `INSERT INTO dealsteward_sm_farm_suppressions (id, company_id, match_value, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    suppId,
    user.companyId,
    matchValue.toLowerCase(),
    reason,
    user.id,
    now,
  );
  return { id: suppId, matchValue: matchValue.toLowerCase(), reason, createdAt: now };
}

export async function exportFarmDirectMailCsv(deps: AppDeps, user: SessionUser, farmId: string, body: Record<string, unknown>) {
  const farm = one<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_farms WHERE id = ? AND company_id = ?`,
    farmId,
    user.companyId,
  );
  if (!farm) throw new ApiError(404, "NOT_FOUND", "Farm area not found.");

  const minScore = nonNeg(body.minScore, 0);
  const unitCost = nonNeg(body.unitCost, 0.85);
  const baseLanding = text(body.targetLandingUrl, 300) || String(farm.target_landing_url || "https://dealsteward.ai/seller-readiness");

  const parcels = many<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_farm_parcels WHERE company_id = ? AND farm_id = ? AND score >= ? ORDER BY score DESC`,
    user.companyId,
    farmId,
    minScore,
  );
  const suppressions = many<{ match_value: string }>(
    deps.db,
    `SELECT match_value FROM dealsteward_sm_farm_suppressions WHERE company_id = ?`,
    user.companyId,
  ).map((s) => s.match_value.toLowerCase());

  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const normSupps = suppressions.map(norm).filter((s) => s.length >= 3);
  const isSuppressed = (p: Record<string, unknown>) => {
    const hay = [p.parcel_id, p.property_address, p.mailing_address, p.owner_name]
      .filter(Boolean)
      .map((v) => norm(String(v)));
    return normSupps.some((s) => hay.some((h) => h === s || h.includes(s)));
  };

  const kept: Record<string, unknown>[] = [];
  let suppressedCount = 0;
  for (const p of parcels) {
    if (isSuppressed(p)) suppressedCount += 1;
    else kept.push(p);
  }

  const sep = baseLanding.includes("?") ? "&" : "?";
  const csvRows = [
    ["parcel_id", "owner_name", "mailing_address", "property_address", "score", "listing_status", "qr_target_url"].join(","),
    ...kept.map((p) => {
      const qrUrl = `${baseLanding}${sep}farm=${encodeURIComponent(farmId)}&parcel=${encodeURIComponent(String(p.parcel_id || p.id))}&src=farm_qr`;
      return [
        csvEscape(p.parcel_id as string | null),
        csvEscape(p.owner_name as string | null),
        csvEscape(p.mailing_address as string | null),
        csvEscape(p.property_address as string | null),
        csvEscape(p.score as number),
        csvEscape(p.listing_status as string),
        csvEscape(qrUrl),
      ].join(",");
    }),
  ].join("\n");

  const sampleQrUrl = `${baseLanding}${sep}farm=${encodeURIComponent(farmId)}&src=farm_qr`;
  let sampleQrSvg = "";
  try {
    sampleQrSvg = await QRCode.toString(sampleQrUrl, { type: "svg", margin: 1, width: 180 });
  } catch {
    sampleQrSvg = "";
  }

  const estimatedTotalCost = Math.round(kept.length * unitCost * 100) / 100;
  const mailingId = id("dsmfm_mail");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO dealsteward_sm_farm_mailings (
      id, company_id, farm_id, agent_id, recipient_count, suppressed_count, unit_cost, estimated_total_cost, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    mailingId,
    user.companyId,
    farmId,
    user.id,
    kept.length,
    suppressedCount,
    unitCost,
    estimatedTotalCost,
    now,
  );

  return {
    mailingId,
    recipientCount: kept.length,
    suppressedCount,
    unitCost,
    estimatedTotalCost,
    sampleQrUrl,
    sampleQrSvg,
    csv: csvRows,
    compliance: FARM_COMPLIANCE_NOTES,
  };
}

export function capturePublicFarmQrLead(deps: AppDeps, farmId: string, body: Record<string, unknown>, ipKey: string) {
  checkPublicRateLimit(`farm_qr:${ipKey}`);
  if (isHoneypotTripped(body)) return { accepted: true, dealId: null, listingId: null };
  const farm = one<{ id: string; company_id: string; agent_id: string; name: string }>(
    deps.db,
    `SELECT id, company_id, agent_id, name FROM dealsteward_sm_farms WHERE id = ?`,
    farmId,
  );
  if (!farm) throw new ApiError(404, "NOT_FOUND", "Farm QR campaign not found.");

  const propertyAddress = text(body.propertyAddress, 240);
  const homeownerName = text(body.homeownerName, 140);
  if (!propertyAddress || !homeownerName) {
    throw new ApiError(400, "BAD_REQUEST", "Property address and homeowner name are required.");
  }
  const homeownerEmail = text(body.homeownerEmail, 160) || null;
  const homeownerPhone = text(body.homeownerPhone, 40) || null;
  const smsConsentGranted = body.smsConsentGranted === true && Boolean(homeownerPhone);

  const handoff = createSellerModuleLead(deps, {
    companyId: farm.company_id,
    agentId: farm.agent_id,
    moduleKey: "farm_dashboard",
    propertyAddress,
    homeownerName,
    homeownerEmail,
    homeownerPhone,
    smsConsentGranted,
    smsConsentSource: `Farm QR Direct Mail (${farm.name})`,
    summaryNote: `Inbound QR scan from Farm campaign "${farm.name}" (parcel: ${text(body.parcelId, 80) || "unspecified"}).`,
  });

  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, farm.company_id);
  return {
    dealId: handoff.dealId,
    listingId: handoff.listingId,
    smsConsentText: buildSmsConsentText(company?.name || farm.name),
  };
}
