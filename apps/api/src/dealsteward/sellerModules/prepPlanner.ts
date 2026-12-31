import { id, many, run } from "../../db";
import { ApiError } from "../../services/errors";
import type { AppDeps, SessionUser } from "../../services/types";
import {
  agentScopeSql,
  assertBrandCopyCompliance,
  buildSmsConsentText,
  checkPublicRateLimit,
  COMPLIANCE_NOTES,
  createSellerModuleLead,
  getOrCreateModuleLink,
  isHoneypotTripped,
  presentLink,
  presentPublicBranding,
  publicLinkByCode,
  text,
  updateModuleLink,
} from "./shared";

export type PrepPriority = "priority_1_blockers" | "priority_2_high_impact" | "priority_3_optional";

export type PrepItem = {
  category: string;
  label: string;
  priority: PrepPriority;
  effortBand: "low" | "medium" | "high";
  guidance: string;
  affiliatedVendorAvailable?: boolean;
};

export const AFFILIATED_COATINGS_DISCLOSURE =
  "Affiliated Business Ownership Disclosure: Michael Menke is the owner of DealSteward / ServiceProLink as well as " +
  "Fortress Floor Coatings of NWFL and ArmorCoat Concrete Solutions. Neither Fortress Floor Coatings of NWFL nor " +
  "ArmorCoat Concrete Solutions is a franchise (ArmorCoat offers Authorized Dealer Opportunities). " +
  "You are NEVER required to use Fortress Floor Coatings of NWFL or ArmorCoat Concrete Solutions to list or sell your home, " +
  "and you are encouraged to obtain quotes from independent local contractors. " +
  "(Concrete coatings note: cracks, pits, and spalls are repaired prior to coating, while expansion joints and control joints are never filled; " +
  "return-to-service is 24 hours for light foot traffic and 48–72 hours for heavy items/full use; enclosed residential garages carry a Residential Limited Lifetime Warranty, " +
  "while outdoor exposed concrete such as driveways, patios, pool decks, and walkways and commercial jobs carry a 5-year warranty.)";

export const PREP_DISCLAIMERS = [
  COMPLIANCE_NOTES.estimatesNotAppraisals,
  "Prep recommendations and effort bands are general planning guides only — not contractor bids, engineering opinions, or home inspections.",
  "Always compare multiple licensed, insured local contractors before authorizing work. Have counsel review any referral arrangement under RESPA (12 U.S.C. § 2607) and Florida brokerage law.",
];

const FORBIDDEN_COPY_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\bterrazzo\b/i, reason: "Never mention terrazzo or terrazzo-style for Fortress/ArmorCoat." },
  { pattern: /\bfranchise\s+opportunit/i, reason: "Never call Fortress or ArmorCoat a franchise." },
  { pattern: /\b(?:fill|fills|filling|filled)\s+(?:all\s+)?(?:expansion|control)\s+joints?\b/i, reason: "Never claim expansion or control joints are filled." },
];

export function assertPrepCopyCompliance(copy: string): void {
  assertBrandCopyCompliance(copy);
}

export function buildPrepPlan(survey: Record<string, unknown>): {
  items: PrepItem[];
  includesConcreteCoating: boolean;
  affiliatedDisclosure: string | null;
} {
  const items: PrepItem[] = [];
  const val = (k: string) => text(survey[k], 40).toLowerCase();

  if (val("roof") === "repair_needed" || val("roof") === "aging") {
    items.push({
      category: "roof",
      label: "Roof inspection, permit verification & minor repairs",
      priority: "priority_1_blockers",
      effortBand: val("roof") === "repair_needed" ? "high" : "medium",
      guidance: "Florida insurance underwriting commonly requires a 4-point inspection and roof remaining-life documentation for older roofs.",
    });
  }
  if (val("hvac") === "repair_needed" || val("hvac") === "aging") {
    items.push({
      category: "hvac",
      label: "HVAC service tune-up & safety check",
      priority: "priority_1_blockers",
      effortBand: val("hvac") === "repair_needed" ? "high" : "low",
      guidance: "Documented recent HVAC servicing helps prevent buyer inspection credits and financing delays.",
    });
  }
  if (val("plumbing_electrical") === "repair_needed" || val("plumbing_electrical") === "aging") {
    items.push({
      category: "plumbing_electrical",
      label: "Plumbing & electrical panel 4-point check",
      priority: "priority_1_blockers",
      effortBand: "medium",
      guidance: "Address active leaks, polybutylene/aging water heater concerns, or outdated electrical panels before buyer inspections.",
    });
  }
  if (val("declutter_staging") === "needs_declutter" || !val("declutter_staging")) {
    items.push({
      category: "declutter_staging",
      label: "Declutter, deep clean & photo-ready staging",
      priority: "priority_2_high_impact",
      effortBand: "low",
      guidance: "Clear countertops, closets, and walkways before listing photography.",
    });
  }
  if (val("interior_paint") === "needs_paint" || val("interior_paint") === "dated") {
    items.push({
      category: "interior_paint",
      label: "Neutral interior paint touch-up",
      priority: "priority_2_high_impact",
      effortBand: "medium",
      guidance: "Fresh neutral paint in main living areas improves listing photos and first impressions.",
    });
  }
  if (val("exterior_curb_appeal") === "needs_work" || val("exterior_curb_appeal") === "dated") {
    items.push({
      category: "exterior_curb_appeal",
      label: "Pressure washing & front-entry curb appeal refresh",
      priority: "priority_2_high_impact",
      effortBand: "low",
      guidance: "Clean siding, walkways, and front entry hardware for strong drive-up appeal.",
    });
  }
  if (val("flooring_interior") === "needs_replacement" || val("flooring_interior") === "worn") {
    items.push({
      category: "flooring_interior",
      label: "Interior flooring cleaning or targeted repair",
      priority: "priority_2_high_impact",
      effortBand: val("flooring_interior") === "needs_replacement" ? "high" : "medium",
      guidance: "Compare professional cleaning vs. targeted replacement before committing to full-home flooring.",
    });
  }
  if (val("landscaping") === "overgrown") {
    items.push({
      category: "landscaping",
      label: "Trim shrubs, fresh mulch & lawn edging",
      priority: "priority_3_optional",
      effortBand: "low",
      guidance: "Trim vegetation away from the roof and siding (also helps wind/insurance inspections).",
    });
  }

  let includesConcreteCoating = false;
  if (val("garage_concrete_floor") === "cracked_stained" || val("garage_concrete_floor") === "needs_coating") {
    includesConcreteCoating = true;
    items.push({
      category: "garage_concrete_floor",
      label: "Garage, patio, or pool-deck concrete floor coating (optional upgrade)",
      priority: "priority_3_optional",
      effortBand: "medium",
      guidance:
        "Repairs concrete cracks, pits, and spalls (expansion and control joints are never filled) for a clean, durable finish. " +
        "Compare quotes from independent local contractors as well as optional affiliated providers.",
      affiliatedVendorAvailable: true,
    });
  }

  const affiliatedDisclosure = includesConcreteCoating ? AFFILIATED_COATINGS_DISCLOSURE : null;
  if (affiliatedDisclosure) assertPrepCopyCompliance(affiliatedDisclosure);
  for (const item of items) assertPrepCopyCompliance(item.guidance);

  return { items, includesConcreteCoating, affiliatedDisclosure };
}

export async function getPrepPlannerAgentSettings(deps: AppDeps, user: SessionUser) {
  const link = getOrCreateModuleLink(deps, user, "prep_planner");
  const scope = agentScopeSql(user);
  const plans = many<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_prep_plans WHERE company_id = ?${scope.sql} ORDER BY created_at DESC LIMIT 50`,
    user.companyId,
    ...scope.params,
  );
  return {
    link: await presentLink(link),
    plans: plans.map((p) => ({
      id: p.id,
      propertyAddress: p.property_address,
      includesConcreteCoating: p.includes_concrete_coating === 1,
      affiliatedDisclosureShown: p.affiliated_disclosure_shown === 1,
      items: JSON.parse(String(p.prioritized_items_json || "[]")),
      homeownerName: p.homeowner_name,
      homeownerEmail: p.homeowner_email,
      homeownerPhone: p.homeowner_phone,
      smsConsentGranted: p.sms_consent_granted === 1,
      dealId: p.deal_id,
      listingId: p.listing_id,
      createdAt: p.created_at,
    })),
    affiliatedDisclosureTemplate: AFFILIATED_COATINGS_DISCLOSURE,
  };
}

export async function savePrepPlannerAgentSettings(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const updated = updateModuleLink(deps, user, "prep_planner", body);
  return { link: await presentLink(updated) };
}

export function getPublicPrepPlannerBranding(deps: AppDeps, code: string) {
  const link = publicLinkByCode(deps.db, "prep_planner", code);
  return {
    branding: presentPublicBranding(link),
    affiliatedDisclosure: AFFILIATED_COATINGS_DISCLOSURE,
    disclaimers: PREP_DISCLAIMERS,
  };
}

export function submitPublicPrepPlan(
  deps: AppDeps,
  code: string,
  body: Record<string, unknown>,
  ipKey: string,
) {
  checkPublicRateLimit(`prep_plan:${ipKey}`);
  const link = publicLinkByCode(deps.db, "prep_planner", code);
  if (isHoneypotTripped(body)) {
    return { accepted: true, items: [], dealId: null, listingId: null };
  }

  const survey = (body.survey && typeof body.survey === "object" && !Array.isArray(body.survey)
    ? body.survey
    : body) as Record<string, unknown>;
  const built = buildPrepPlan(survey);
  const propertyAddress = text(body.propertyAddress, 240) || "Florida property";
  const quoteCategories = Array.isArray(body.quoteCategories)
    ? body.quoteCategories.map((c) => text(c, 60)).filter(Boolean)
    : [];
  const routeToAffiliatedCoatings = body.routeToAffiliatedCoatings === true && quoteCategories.includes("garage_concrete_floor");
  const effectiveDisclosure = built.affiliatedDisclosure || (routeToAffiliatedCoatings || quoteCategories.includes("garage_concrete_floor") ? AFFILIATED_COATINGS_DISCLOSURE : null);
  const affiliatedDisclosureAck = body.affiliatedDisclosureAck === true;

  if (routeToAffiliatedCoatings && !affiliatedDisclosureAck) {
    throw new ApiError(
      400,
      "DISCLOSURE_REQUIRED",
      "Routing a concrete floor coating quote to Fortress Floor Coatings of NWFL or ArmorCoat Concrete Solutions requires acknowledging the Michael Menke ownership disclosure.",
    );
  }

  const submitToAgent = body.submitToAgent === true || quoteCategories.length > 0;
  const homeownerName = text(body.homeownerName, 140);
  const homeownerEmail = text(body.homeownerEmail, 160);
  const homeownerPhone = text(body.homeownerPhone, 40);
  const smsConsentGranted = body.smsConsentGranted === true && Boolean(homeownerPhone);
  const smsConsentText = buildSmsConsentText(link.brokerage_name || link.display_name);
  const now = deps.now().toISOString();

  let planId: string | null = null;
  let dealId: string | null = null;
  let listingId: string | null = null;

  if (submitToAgent && (homeownerName || homeownerEmail || homeownerPhone)) {
    const handoff = createSellerModuleLead(deps, {
      companyId: link.company_id,
      agentId: link.agent_id,
      moduleKey: "prep_planner",
      propertyAddress,
      homeownerName: homeownerName || homeownerEmail || "Prep Planner Homeowner",
      homeownerEmail: homeownerEmail || null,
      homeownerPhone: homeownerPhone || null,
      smsConsentGranted,
      smsConsentSource: `Pre-Listing Prep Planner public page (${link.code})`,
      summaryNote: [
        `Pre-Listing Prep Planner (${built.items.length} items prioritized)`,
        quoteCategories.length > 0 ? `Quote requests: ${quoteCategories.join(", ")}` : "",
        routeToAffiliatedCoatings ? "Affiliated coatings quote requested (ownership disclosure acknowledged; independent alternatives offered)." : "",
      ]
        .filter(Boolean)
        .join(" | "),
    });
    dealId = handoff.dealId;
    listingId = handoff.listingId;

    planId = id("dsmpp");
    run(
      deps.db,
      `INSERT INTO dealsteward_sm_prep_plans (
        id, company_id, agent_id, link_id, property_address, survey_json, prioritized_items_json,
        includes_concrete_coating, affiliated_disclosure_shown, affiliated_disclosure_text,
        homeowner_name, homeowner_email, homeowner_phone, sms_consent_granted, sms_consent_text,
        sms_consent_at, deal_id, listing_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      planId,
      link.company_id,
      link.agent_id,
      link.id,
      propertyAddress,
      JSON.stringify(survey),
      JSON.stringify(built.items),
      built.includesConcreteCoating ? 1 : 0,
      effectiveDisclosure ? 1 : 0,
      effectiveDisclosure,
      homeownerName || null,
      homeownerEmail || null,
      homeownerPhone || null,
      smsConsentGranted ? 1 : 0,
      smsConsentGranted ? smsConsentText : null,
      smsConsentGranted ? now : null,
      dealId,
      listingId,
      now,
    );

    for (const cat of quoteCategories) {
      run(
        deps.db,
        `INSERT INTO dealsteward_sm_prep_quotes (
          id, company_id, plan_id, category, notes, route_to_affiliated_coatings, affiliated_disclosure_ack, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?)`,
        id("dsmpq"),
        link.company_id,
        planId,
        cat,
        text(body.quoteNotes, 600) || null,
        cat === "garage_concrete_floor" && routeToAffiliatedCoatings ? 1 : 0,
        cat === "garage_concrete_floor" && affiliatedDisclosureAck ? 1 : 0,
        now,
      );
    }
  }

  return {
    planId,
    propertyAddress,
    items: built.items,
    includesConcreteCoating: built.includesConcreteCoating,
    affiliatedDisclosure: effectiveDisclosure,
    alternativeContractorsNote: built.includesConcreteCoating
      ? "Independent local concrete/flooring contractors are always welcome — you are never required to use an affiliated company."
      : null,
    dealId,
    listingId,
    disclaimers: PREP_DISCLAIMERS,
  };
}
