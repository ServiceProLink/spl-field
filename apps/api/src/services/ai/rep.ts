import { featureOn } from "../features";
import { queueReviewDrafts, reviewDelayMs, reviewDraftSettings } from "../approvalDrafts";
import { canDispatch, canManageWorkspace, isStartKeyword, isStopKeyword, isWithinSendWindow, zonedParts } from "@serviceprolink/shared";
import { customerDoNotCall, logOptOut, requireAutomationConsent } from "../consentRecords";
import { phoneOptedOut } from "../../smsOptOut";
import { id, many, one, run, type DB } from "../../db";
import { loadUser } from "../access";
import { ghlDelivery, withStopFooter } from "../compliance";
import { ApiError } from "../errors";
import { ensureGhlContact } from "../ghlConnect";
import { createEstimate, loadCompany, presentCompany, recordCustomerSend } from "../office";
import { loadConnection } from "../stageSync";
import type { AppDeps, JobRow, SessionUser } from "../types";
import { buildReviewRequestCopy } from "../jobMarketing";
import { aiProviderStatus, getAiProvider } from "./provider";
import { customerGuide } from "./companyKnowledge";
import { dayStartIso, recordAiUsage, withAiUsageLogging } from "./usage";

/**
 * Cost guard for the AI rep: each inbound customer text can trigger one model rewrite, and customers (or a spammer) decide how many
 * texts arrive, so Ask's AI_DAILY_QUESTION_CAP doesn't cover it. After AI_REP_DAILY_MODEL_CAP rewrites per company per day
 * (default 200) the rep keeps working with its rule-based wording, at no cost.
 */
export function repDailyModelCap(): number {
  const n = Number(process.env.AI_REP_DAILY_MODEL_CAP);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 200;
}

export function repModelCallsToday(db: DB, companyId: string, now: Date): number {
  const zone = loadCompany(db, companyId).timezone || "America/Chicago";
  return one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ai_usage_events WHERE company_id = ? AND source = 'ai_rep' AND created_at >= ?`, companyId, dayStartIso(now, zone))?.n ?? 0;
}
import { conflictMessage, conflictsFor, explainTime, loadRouting, locate, normalizeRouting, parseRouteNote, rankSlots, routeNoteJson, type Nearby, type RoutingSettings } from "../routing";

/**
 * GB-7 AI rep. Answers a new lead within seconds, qualifies it (service, size, location in the
 * service area, timeline), offers estimate slots from the company's booking window and books the
 * estimate on the calendar. The office sees every conversation and can take over at any time.
 *
 * Safety: the AI rep is a Phase 2 feature. It runs only in DEMO_MODE, in tests, or when
 * FEATURE_PHASE2=1 (never set on live). Every outbound message is written to the outbox. While
 * GHL_ALLOW_OUTBOUND is unset the outbox row is "blocked" and nothing is sent. When outbound and
 * the company's direct-send switch are both on, approved (or auto-send) replies go out through
 * GoHighLevel, looking up or creating the contact first. Opt-outs, quiet hours, and GHL_MODE still apply.
 */

export const AI_CHANNELS = ["text", "email", "chat", "dm", "call"] as const;
export type AiChannel = (typeof AI_CHANNELS)[number];
export const AI_TONES = ["friendly", "professional", "brief"] as const;

export type Slot = { start: string; end: string; label: string; estimatorId?: string | null; estimatorName?: string | null; miles?: number | null; reason?: string; nearby?: Nearby[]; place?: string | null };
type Facts = {
  service?: string;
  sqft?: number;
  sqftNote?: string;
  city?: string;
  postalCode?: string;
  inArea?: boolean;
  locationTries?: number;
  timeline?: string;
};
type Booking = { weekdays: number[]; startHour: number; endHour: number; slotMinutes: number; minNoticeHours: number; maxDays: number; slotsToOffer: number };
export type AiSettings = {
  enabled: boolean;
  tone: (typeof AI_TONES)[number];
  agentName: string;
  hoursMode: "always" | "business_hours";
  serviceArea: string[];
  services: string[];
  booking: Booking;
  channels: Record<AiChannel, boolean>;
  minSqft: number;
  estimatorUserId: string | null;
  reviewAfterComplete: boolean;
  /** "auto": AI replies send (or land in the outbox if outbound is off). "approve": AI replies wait as drafts until the office approves each one. */
  replyMode: "auto" | "approve";
  /** Route-based scheduling: estimator home bases, territories and max drive distance. */
  routing: RoutingSettings;
};

const DEFAULT_BOOKING: Booking = { weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 16, slotMinutes: 60, minNoticeHours: 18, maxDays: 14, slotsToOffer: 3 };
const DEFAULT_SERVICES = ["Garage floor coating", "Patio or porch coating", "Pool deck coating", "Driveway coating", "Commercial floor", "Metallic epoxy"];
const DEFAULT_AREA = ["Gulf Breeze", "Pensacola", "Navarre", "Pace", "Milton", "Pensacola Beach", "32561", "32563", "32566", "32501", "32502", "32503", "32504", "32505", "32507", "32514", "32571"];

export function aiFeaturesAvailable(): boolean {
  if (process.env.DEMO_MODE === "1") return true;
  if (process.env.FEATURE_PHASE2 === "0") return false; // explicit off, so a test can run the live setup
  return process.env.FEATURE_PHASE2 === "1" || process.env.NODE_ENV === "test";
}

function simulatorAvailable(): boolean {
  return process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test" || process.env.AI_REP_SIMULATOR === "1";
}

function requireOffice(user: SessionUser): void {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can see AI rep conversations.");
}

function requireAvailable(): void {
  if (!aiFeaturesAvailable()) throw new ApiError(404, "NOT_AVAILABLE", "The AI rep is not turned on for this install.");
}

function parse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

/* ---------------- settings ---------------- */

type SettingsRow = {
  company_id: string;
  enabled: number;
  tone: string;
  agent_name: string;
  hours_mode: string;
  service_area_json: string;
  services_json: string;
  booking_json: string;
  channels_json: string;
  min_sqft: number;
  estimator_user_id: string | null;
  review_after_complete: number;
  reply_mode: string | null;
  review_since: string | null;
  updated_at: string;
};

/** Fortress keeps its approved NWFL list; any other company starts with its own city and ZIP. */
function defaultAreaFor(db: DB, companyId: string): string[] {
  if (companyId === "co_fortress") return DEFAULT_AREA;
  const company = one<{ city: string | null; postal_code: string | null }>(db, `SELECT city, postal_code FROM companies WHERE id = ?`, companyId);
  return [company?.city, company?.postal_code].filter((value): value is string => Boolean(value && value.trim()));
}

/**
 * "Ask for a review" starts ON only where messages can actually go out (or on the demo / in tests). On a real server
 * with GHL_ALLOW_OUTBOUND unset it starts OFF, so nothing piles up in the outbox before texting is live. When the owner
 * turns it on later, review_since is reset to that moment, so older jobs are never picked up.
 */
export function reviewRequestsDefaultOn(): boolean {
  return process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test" || process.env.GHL_ALLOW_OUTBOUND === "1";
}

export function ensureAiSettings(db: DB, companyId: string, now = new Date()): SettingsRow {
  const existing = one<SettingsRow>(db, `SELECT * FROM ai_rep_settings WHERE company_id = ?`, companyId);
  if (existing) return existing;
  const owner = one<{ id: string }>(db, `SELECT id FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 ORDER BY name LIMIT 1`, companyId);
  run(
    db,
    `INSERT INTO ai_rep_settings (company_id, enabled, tone, agent_name, hours_mode, service_area_json, services_json, booking_json, channels_json, min_sqft, estimator_user_id, review_after_complete, reply_mode, review_since, updated_at)
     VALUES (?, 0, 'friendly', 'Avery', 'always', ?, ?, ?, ?, 0, ?, ?, 'approve', ?, ?)`,
    companyId,
    JSON.stringify(defaultAreaFor(db, companyId)),
    JSON.stringify(DEFAULT_SERVICES),
    JSON.stringify(DEFAULT_BOOKING),
    JSON.stringify(Object.fromEntries(AI_CHANNELS.map((channel) => [channel, true]))),
    owner?.id ?? null,
    reviewRequestsDefaultOn() ? 1 : 0,
    now.toISOString(),
    now.toISOString(),
  );
  return one<SettingsRow>(db, `SELECT * FROM ai_rep_settings WHERE company_id = ?`, companyId) as SettingsRow;
}

export function loadAiSettings(db: DB, companyId: string): AiSettings {
  const row = ensureAiSettings(db, companyId);
  const channels = parse<Record<string, boolean>>(row.channels_json, {});
  return {
    enabled: row.enabled === 1,
    tone: (AI_TONES as readonly string[]).includes(row.tone) ? (row.tone as AiSettings["tone"]) : "friendly",
    agentName: row.agent_name,
    hoursMode: row.hours_mode === "business_hours" ? "business_hours" : "always",
    serviceArea: parse<string[]>(row.service_area_json, DEFAULT_AREA),
    services: parse<string[]>(row.services_json, DEFAULT_SERVICES),
    booking: { ...DEFAULT_BOOKING, ...parse<Partial<Booking>>(row.booking_json, {}) },
    channels: Object.fromEntries(AI_CHANNELS.map((channel) => [channel, channels[channel] !== false])) as Record<AiChannel, boolean>,
    minSqft: Number(row.min_sqft ?? 0),
    estimatorUserId: row.estimator_user_id,
    reviewAfterComplete: row.review_after_complete === 1,
    replyMode: row.reply_mode === "auto" ? "auto" : "approve",
    routing: loadRouting(db, companyId),
  };
}

export function updateAiSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireAvailable();
  if (!canManageWorkspace(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can change AI rep rules.");
  const current = loadAiSettings(deps.db, user.companyId);
  if (input.enabled === true && !current.enabled) requireAutomationConsent(deps.db, user.companyId);
  const list = (value: unknown, fallback: string[]) =>
    Array.isArray(value) ? [...new Set(value.map((item) => String(item).trim()).filter(Boolean))].slice(0, 80) : fallback;
  const booking: Booking = { ...current.booking };
  if (input.booking && typeof input.booking === "object") {
    const raw = input.booking as Record<string, unknown>;
    const intIn = (value: unknown, min: number, max: number, fallback: number) => {
      const number = Math.round(Number(value));
      return Number.isFinite(number) && number >= min && number <= max ? number : fallback;
    };
    if (Array.isArray(raw.weekdays)) booking.weekdays = [...new Set(raw.weekdays.map(Number).filter((day) => day >= 0 && day <= 6))].sort();
    booking.startHour = intIn(raw.startHour, 5, 20, booking.startHour);
    booking.endHour = intIn(raw.endHour, booking.startHour + 1, 22, Math.max(booking.endHour, booking.startHour + 1));
    booking.slotMinutes = intIn(raw.slotMinutes, 30, 240, booking.slotMinutes);
    booking.minNoticeHours = intIn(raw.minNoticeHours, 0, 168, booking.minNoticeHours);
    booking.maxDays = intIn(raw.maxDays, 1, 60, booking.maxDays);
    booking.slotsToOffer = intIn(raw.slotsToOffer, 1, 5, booking.slotsToOffer);
  }
  const channels = { ...current.channels };
  if (input.channels && typeof input.channels === "object") {
    for (const channel of AI_CHANNELS) {
      const value = (input.channels as Record<string, unknown>)[channel];
      if (typeof value === "boolean") channels[channel] = value;
    }
  }
  let estimator = current.estimatorUserId;
  if (input.estimatorUserId !== undefined) {
    const candidate = input.estimatorUserId ? String(input.estimatorUserId) : null;
    if (candidate && !one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, candidate, user.companyId)) {
      throw new ApiError(400, "BAD_ESTIMATOR", "Pick an active team member for estimates.");
    }
    estimator = candidate;
  }
  const tone = typeof input.tone === "string" && (AI_TONES as readonly string[]).includes(input.tone) ? input.tone : current.tone;
  const replyMode = input.replyMode === "auto" || input.replyMode === "approve" ? input.replyMode : current.replyMode;
  const reviewOn = input.reviewAfterComplete === undefined ? current.reviewAfterComplete : Boolean(input.reviewAfterComplete);
  const routing = normalizeRouting(deps.db, user.companyId, input.routing, current.routing);
  run(
    deps.db,
    `UPDATE ai_rep_settings SET enabled = ?, tone = ?, agent_name = ?, hours_mode = ?, service_area_json = ?, services_json = ?, booking_json = ?, channels_json = ?,
       min_sqft = ?, estimator_user_id = ?, review_after_complete = ?, reply_mode = ?, routing_json = ?, review_since = CASE WHEN ? = 1 AND review_after_complete = 0 THEN ? ELSE review_since END, updated_at = ?, updated_by = ? WHERE company_id = ?`,
    input.enabled === undefined ? (current.enabled ? 1 : 0) : input.enabled ? 1 : 0,
    tone,
    typeof input.agentName === "string" && input.agentName.trim() ? input.agentName.trim().slice(0, 40) : current.agentName,
    input.hoursMode === "business_hours" || input.hoursMode === "always" ? input.hoursMode : current.hoursMode,
    JSON.stringify(list(input.serviceArea, current.serviceArea)),
    JSON.stringify(list(input.services, current.services)),
    JSON.stringify(booking),
    JSON.stringify(channels),
    input.minSqft === undefined ? current.minSqft : Math.max(0, Math.round(Number(input.minSqft) || 0)),
    estimator,
    reviewOn ? 1 : 0,
    replyMode,
    JSON.stringify(routing),
    reviewOn ? 1 : 0,
    deps.now().toISOString(),
    deps.now().toISOString(),
    user.id,
    user.companyId,
  );
  return aiRepOverview(deps, user);
}

/* ---------------- understanding a message (rules, no model) ---------------- */

const SERVICE_WORDS: [RegExp, string][] = [
  [/metallic|marble|swirl/i, "Metallic epoxy"],
  [/pool/i, "Pool deck coating"],
  [/patio|porch|lanai|sunroom|deck/i, "Patio or porch coating"],
  [/driveway|walkway|sidewalk/i, "Driveway coating"],
  [/commercial|warehouse|restaurant|kitchen|shop|bay|showroom|office|gym|hangar/i, "Commercial floor"],
  [/basement/i, "Basement floor"],
  [/garage|flake|chip|epoxy|polyaspartic|floor/i, "Garage floor coating"],
];

const CAR_SIZES: Record<string, number> = { "1": 250, one: 250, single: 250, "2": 450, two: 450, double: 450, "3": 650, three: 650, triple: 650, "4": 850, four: 850 };
const MONTHS = /(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/i;

export function extractFacts(text: string, step: string, settings: AiSettings, facts: Facts): Facts {
  const next: Facts = { ...facts };
  const lower = text.toLowerCase();
  if (!next.service) {
    for (const [pattern, name] of SERVICE_WORDS) {
      if (pattern.test(lower)) {
        next.service = name;
        break;
      }
    }
    if (!next.service && step === "service" && lower.trim().length > 2 && !/^(hi|hey|hello|yes|ok|okay)\b/.test(lower.trim())) next.service = text.trim().slice(0, 60);
  }
  if (!next.sqft) {
    const sq = lower.match(/(\d[\d,]{1,6})\s*(?:sq\.?\s*(?:ft|feet)|square\s*(?:feet|foot|ft)|sqft|sf\b|ft2)/);
    const cars = lower.match(/\b(1|2|3|4|one|two|three|four|single|double|triple)[\s-]*(?:car|stall|bay)/);
    const dims = lower.match(/\b(\d{1,3})\s*(?:'|ft|feet)?\s*(?:x|by|×)\s*(\d{1,3})\b/);
    if (sq) next.sqft = Number(sq[1].replace(/,/g, ""));
    else if (dims) {
      next.sqft = Number(dims[1]) * Number(dims[2]);
      next.sqftNote = `${dims[1]} x ${dims[2]} ft (about ${next.sqft} sq ft)`;
    } else if (cars) {
      next.sqft = CAR_SIZES[cars[1]];
      next.sqftNote = `${cars[1]}-car garage (about ${CAR_SIZES[cars[1]]} sq ft)`;
    } else if (step === "sqft") {
      const bare = lower.match(/\b(\d{2,5})\b/);
      if (bare && !/^\d{5}$/.test(bare[1])) next.sqft = Number(bare[1]);
    }
  }
  if (next.inArea === undefined || (!next.postalCode && !next.city)) {
    const zip = text.match(/\b(\d{5})(?:-\d{4})?\b/);
    const area = settings.serviceArea.map((item) => item.toLowerCase());
    const city = settings.serviceArea.filter((item) => !/^\d{5}$/.test(item)).sort((a, b) => b.length - a.length).find((item) => lower.includes(item.toLowerCase()));
    if (zip) {
      next.postalCode = zip[1];
      next.inArea = area.includes(zip[1]) || Boolean(city);
      if (city) next.city = city;
      else if (!next.inArea) next.city = text.replace(/\s+/g, " ").trim().slice(0, 60);
    } else if (city) {
      next.city = city;
      next.inArea = true;
    } else if (step === "location" && lower.trim()) {
      next.locationTries = (next.locationTries ?? 0) + 1;
      if (next.locationTries >= 2 || /\b(al|ga|ms|la|tx|alabama|georgia|mississippi|louisiana)\b|mobile|tallahassee|panama city|destin|crestview|niceville|fort walton/i.test(lower)) {
        next.city = text.trim().slice(0, 60);
        next.inArea = false;
      }
    }
  }
  if (!next.timeline) {
    const time = lower.match(/asap|as soon as|right away|this week|next week|this month|next month|couple (?:of )?weeks|few weeks|\d+\s*(?:days?|weeks?|months?)|spring|summer|fall|winter|before|by the|no rush|flexible|whenever|not sure|holiday|christmas|thanksgiving|new year/);
    const month = lower.match(MONTHS);
    if (time) next.timeline = time[0];
    else if (month && step === "timeline") next.timeline = month[0];
    else if (step === "timeline" && lower.trim().length > 1) next.timeline = text.trim().slice(0, 60);
  }
  return next;
}

function wantsHuman(text: string): boolean {
  return /\b(human|real person|a person|someone|speak to|talk to|call me|manager|owner)\b/i.test(text);
}

function optedOut(text: string): boolean {
  return isStopKeyword(text);
}

function pickSlot(text: string, slots: Slot[]): Slot | "other" | null {
  const lower = text.toLowerCase().trim();
  if (!slots.length) return null;
  if (/none|neither|other|different|later|doesn.?t work|don.?t work|can.?t/.test(lower)) return "other";
  const index = lower.match(/^\s*#?([1-5])\b/) ?? lower.match(/\b(?:option|number|#)\s*([1-5])\b/);
  if (index) return slots[Number(index[1]) - 1] ?? null;
  const ordinal = ["first", "second", "third", "fourth", "fifth"].findIndex((word) => lower.includes(word));
  if (ordinal >= 0) return slots[ordinal] ?? null;
  const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const day = days.findIndex((value) => new RegExp(`\\b${value}`).test(lower));
  if (day >= 0) {
    const match = slots.find((slot) => slot.label.toLowerCase().startsWith(days[day]));
    if (match) return match;
  }
  if (/^(yes|yep|sure|ok|okay|sounds good|perfect|that works)\b/.test(lower) && slots.length === 1) return slots[0];
  return null;
}

/* ---------------- booking window ---------------- */

function slotLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone }).format(new Date(iso)).replace(",", "").replace(/, (\d)/, " at $1");
}

export function availableSlots(db: DB, companyId: string, settings: AiSettings, now: Date, skip: string[] = []): Slot[] {
  return rankSlots(db, companyId, { booking: settings.booking, defaultEstimatorId: settings.estimatorUserId, now, target: null, skip }).map(({ score: _score, ...slot }) => slot);
}

/** Where the lead is (street address if we have one, else the town / ZIP the lead gave). */
export function leadTarget(db: DB, facts: Facts, lead: LeadRow | undefined) {
  const parts = [lead?.address1, facts.city ?? lead?.city, facts.postalCode ?? lead?.postal_code];
  const target = locate(db, [parts[0], parts[1], parts[0] ? "fl" : null, parts[2]]) ?? locate(db, [parts[1], parts[2]]);
  return { target, query: parts.filter(Boolean).join(", ") };
}

/** Route-ranked times for this lead: closest estimator/day first. */
function routedSlots(db: DB, companyId: string, settings: AiSettings, now: Date, facts: Facts, lead: LeadRow | undefined, skip: string[] = []): Slot[] {
  const { target, query } = leadTarget(db, facts, lead);
  return rankSlots(db, companyId, { booking: settings.booking, defaultEstimatorId: settings.estimatorUserId, now, target, targetQuery: query, skip }).map(({ score: _score, ...slot }) => slot);
}

function isOpenNow(db: DB, companyId: string, now: Date): boolean {
  const company = presentCompany(db, loadCompany(db, companyId));
  const parts = zonedParts(now, company.timezone || "America/Chicago");
  const weekday = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()] as keyof typeof company.businessHours;
  const day = company.businessHours[weekday];
  if (!day || day.closed) return false;
  const minute = parts.hour * 60 + parts.minute;
  const [oh, om] = day.open.split(":").map(Number);
  const [ch, cm] = day.close.split(":").map(Number);
  return minute >= oh * 60 + om && minute < ch * 60 + cm;
}

/* ---------------- replies ---------------- */

function voice(tone: AiSettings["tone"], friendly: string, professional: string, brief: string): string {
  return tone === "professional" ? professional : tone === "brief" ? brief : friendly;
}

function question(step: string, settings: AiSettings, facts: Facts): string {
  const t = settings.tone;
  switch (step) {
    case "service":
      return voice(t, "What are we coating: a garage, patio or porch, pool deck, or something commercial?", "Which area would you like coated: garage, patio or porch, pool deck, or a commercial space?", "What area: garage, patio, pool deck, or commercial?");
    case "sqft":
      return voice(t, `About how big is the ${facts.service?.toLowerCase().includes("garage") ? "garage" : "area"}? Square feet is great, or just say 1, 2 or 3-car.`, "Approximately how many square feet is the area? A garage size (1, 2 or 3-car) also works.", "Rough size? Sq ft or 1/2/3-car.");
    case "location":
      return voice(t, "What city and ZIP is the property in?", "What is the city and ZIP code of the property?", "City and ZIP?");
    case "timeline":
      return voice(t, "And when are you hoping to get it done?", "What timeline are you working with?", "When do you want it done?");
    default:
      return "";
  }
}

function offerText(settings: AiSettings, slots: Slot[], estimatorName: string): string {
  const names = [...new Set(slots.map((slot) => slot.estimatorName ?? estimatorName))];
  const mixed = names.length > 1;
  const who = mixed ? "one of our estimators" : names[0] ?? estimatorName;
  const list = slots.map((slot, index) => `${index + 1}) ${slot.label}${mixed ? ` with ${(slot.estimatorName ?? estimatorName).split(" ")[0]}` : ""}`).join("  ");
  return voice(
    settings.tone,
    `Great, that's everything I need. I can hold a time for your free estimate with ${who}: ${list}. Reply with 1${slots.length > 1 ? `-${slots.length}` : ""}, or tell me a better day.`,
    `Thank you. ${mixed ? "Our estimators are" : `${who} is`} available for a complimentary on-site estimate at: ${list}. Please reply with the number that suits you, or suggest another day.`,
    `Free estimate times: ${list}. Reply with a number.`,
  );
}

function nextStep(facts: Facts): "service" | "sqft" | "location" | "timeline" | "offer" {
  if (!facts.service) return "service";
  if (!facts.sqft) return "sqft";
  if (facts.inArea === undefined) return "location";
  if (!facts.timeline) return "timeline";
  return "offer";
}

/* ---------------- conversations ---------------- */

type ConversationRow = {
  id: string;
  company_id: string;
  lead_id: string | null;
  customer_id: string | null;
  channel: AiChannel;
  status: string;
  step: string;
  facts_json: string;
  offered_slots_json: string;
  estimate_id: string | null;
  job_id: string | null;
  taken_over_by: string | null;
  taken_over_at: string | null;
  handoff_reason: string | null;
  first_response_ms: number | null;
  review_requested_at: string | null;
  provider: string;
  created_at: string;
  updated_at: string;
};

type LeadRow = { id: string; number: string; customer_id: string | null; first_name: string; last_name: string; phone: string | null; email: string | null; city: string | null; postal_code: string | null; address1: string | null; source: string | null; notes: string | null; created_at: string; status: string };

export function channelForLead(lead: { source?: string | null; phone?: string | null; email?: string | null }): AiChannel {
  const source = (lead.source ?? "").toLowerCase();
  if (/facebook|instagram|messenger|\bdm\b|tiktok|nextdoor/.test(source)) return "dm";
  if (/chat|widget/.test(source)) return "chat";
  if (/call|phone|missed/.test(source)) return "call";
  if (/email|e-mail/.test(source) || (!lead.phone && lead.email)) return "email";
  return lead.phone ? "text" : "email";
}

const starting = new Map<string, Promise<string | null>>();

/** Starts the AI rep for a brand-new lead. Failures are logged; they never fail lead intake. */
export async function startAiForNewLead(deps: AppDeps, companyId: string, leadId: string): Promise<void> {
  try {
    await startAiConversation(deps, companyId, leadId);
  } catch (error) {
    console.error("AI rep start failed", error instanceof Error ? error.message : error);
  }
}

/** Called for every brand-new lead. Returns the conversation id, or null when the AI rep is off. */
export function startAiConversation(deps: AppDeps, companyId: string, leadId: string, channelHint?: AiChannel | null): Promise<string | null> {
  const key = `${companyId}:${leadId}`;
  const inflight = starting.get(key);
  if (inflight) return inflight;
  const promise = (async () => {
    if (!aiFeaturesAvailable()) return null;
    const settings = loadAiSettings(deps.db, companyId);
    if (!settings.enabled) return null;
    const existing = one<{ id: string }>(deps.db, `SELECT id FROM ai_conversations WHERE company_id = ? AND lead_id = ?`, companyId, leadId);
    if (existing) return existing.id;
    const lead = one<LeadRow>(deps.db, `SELECT * FROM leads WHERE id = ? AND company_id = ?`, leadId, companyId);
    if (!lead) return null;
    const channel = channelHint ?? channelForLead(lead);
    if (!settings.channels[channel]) return null;
    if (channel === "call" && customerDoNotCall(deps.db, companyId, lead.customer_id)) return null;
    const started = Date.now();
    const now = deps.now().toISOString();
    const conversationId = id("aic");
    let facts: Facts = {};
    if (lead.city || lead.postal_code) facts = extractFacts(`${lead.city ?? ""} ${lead.postal_code ?? ""}`, "", settings, facts);
    if (lead.notes) facts = extractFacts(lead.notes, "", settings, facts);
    run(
      deps.db,
      `INSERT INTO ai_conversations (id, company_id, lead_id, customer_id, channel, status, step, facts_json, provider, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', 'service', ?, ?, ?, ?)`,
      conversationId,
      companyId,
      leadId,
      lead.customer_id,
      channel,
      JSON.stringify(facts),
      getAiProvider().name,
      now,
      now,
    );
    if (lead.notes) logMessage(deps, { companyId, conversationId, direction: "in", author: "lead", body: lead.notes, delivery: "received" });
    await respond(deps, conversationId, { first: true });
    const elapsed = Math.max(0, Date.now() - started);
    run(deps.db, `UPDATE ai_conversations SET first_response_ms = ? WHERE id = ? AND company_id = ?`, elapsed, conversationId, companyId);
    run(deps.db, `UPDATE leads SET status = CASE WHEN status = 'New Lead' THEN 'First Contact' ELSE status END, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, now, now, leadId, companyId);
    return conversationId;
  })().finally(() => starting.delete(key));
  starting.set(key, promise);
  return promise;
}

function logMessage(
  deps: AppDeps,
  input: { companyId: string; conversationId: string; direction: "in" | "out"; author: "lead" | "ai" | "staff" | "system"; body: string; delivery: string; outboxId?: string | null; userId?: string | null },
): void {
  run(
    deps.db,
    `INSERT INTO ai_messages (id, company_id, conversation_id, direction, author, author_user_id, body, delivery, outbox_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("aim"),
    input.companyId,
    input.conversationId,
    input.direction,
    input.author,
    input.userId ?? null,
    input.body,
    input.delivery,
    input.outboxId ?? null,
    deps.now().toISOString(),
  );
}

function leadForConversation(deps: AppDeps, conversation: Pick<ConversationRow, "company_id" | "lead_id" | "customer_id">): LeadRow | undefined {
  if (conversation.lead_id) return one<LeadRow>(deps.db, `SELECT * FROM leads WHERE id = ? AND company_id = ?`, conversation.lead_id, conversation.company_id);
  return undefined;
}

function sendChannelFor(conversation: Pick<ConversationRow, "channel">, lead: LeadRow | undefined): "text" | "email" | null {
  if (conversation.channel === "email") return lead?.email ? "email" : lead?.phone ? "text" : null;
  if (conversation.channel === "text" || conversation.channel === "call") return lead?.phone ? "text" : lead?.email ? "email" : null;
  if (lead?.phone) return "text";
  if (lead?.email) return "email";
  return null;
}

function autoSendHoldReason(deps: AppDeps, conversation: ConversationRow): string | null {
  const settings = loadAiSettings(deps.db, conversation.company_id);
  if (settings.hoursMode === "business_hours" && !isOpenNow(deps.db, conversation.company_id, deps.now())) {
    return "Office is closed. Held until business hours.";
  }
  if (conversation.channel === "text" || conversation.channel === "call") {
    try {
      const connection = loadConnection(deps.db, conversation.company_id);
      if (!isWithinSendWindow(deps.now(), connection.timezone, connection.quiet_start_hour, connection.quiet_end_hour)) {
        return "Outside quiet hours. Held in the outbox.";
      }
    } catch {
      // No GHL connection row: quiet hours cannot be checked; the send path will fail closed later.
    }
  }
  return null;
}

/** Writes one outbound message to the outbox and, when live sending is on, posts it through GoHighLevel. */
async function writeOutbox(
  deps: AppDeps,
  conversation: Pick<ConversationRow, "company_id" | "lead_id" | "customer_id" | "channel" | "estimate_id">,
  text: string,
  kind: string,
  options: { live: boolean } = { live: true },
): Promise<{ outboxId: string; status: string }> {
  const lead = leadForConversation(deps, conversation);
  const channel = conversation.channel;
  const to = channel === "email" ? lead?.email ?? null : channel === "text" || channel === "call" ? lead?.phone ?? null : `${channel}:${lead?.number ?? "lead"}`;
  return writeOutboxTo(deps, conversation.company_id, conversation.estimate_id, channel, to, text, kind, {
    live: options.live,
    customerId: conversation.customer_id ?? lead?.customer_id ?? null,
    lead,
  });
}

async function writeOutboxTo(
  deps: AppDeps,
  companyId: string,
  estimateId: string | null,
  channel: string,
  to: string | null,
  text: string,
  kind: string,
  extra: { live?: boolean; customerId?: string | null; lead?: LeadRow; holdReason?: string | null } = {},
): Promise<{ outboxId: string; status: string }> {
  const delivery = ghlDelivery(deps.db, companyId);
  if (channel === "call" && customerDoNotCall(deps.db, companyId, extra.customerId ?? extra.lead?.customer_id ?? null)) {
    return writeOutboxDraft(deps, companyId, estimateId, channel, to, text, kind, "Customer is on the do-not-call list.");
  }
  const sendChannel: "text" | "email" | null =
    channel === "email" ? "email" : channel === "text" || channel === "call" ? "text" : extra.lead?.phone ? "text" : extra.lead?.email ? "email" : channel === "chat" || channel === "dm" ? (extra.lead?.phone ? "text" : extra.lead?.email ? "email" : null) : null;
  const resolvedChannel = sendChannel ?? sendChannelFor({ channel: channel as AiChannel }, extra.lead);
  if (extra.live !== false && delivery === "direct" && resolvedChannel && extra.customerId && !extra.holdReason) {
    // Mock mode skips contact lookup inside recordCustomerSend; link first so inbound replies still match.
    if (deps.ghl.mode === "mock") {
      await ensureGhlContact(deps, { companyId, customerId: extra.customerId, channel: resolvedChannel, emailOverride: extra.lead?.email ?? to });
    }
    const company = loadCompany(deps.db, companyId);
    const sent = await recordCustomerSend(deps, {
      companyId,
      estimateId,
      customerId: extra.customerId,
      channel: resolvedChannel,
      to: resolvedChannel === "email" ? extra.lead?.email ?? to : extra.lead?.phone ?? to,
      subject: resolvedChannel === "email" ? (kind === "Review request" ? `How did your floor turn out? ${company.name}` : `Your floor coating request with ${company.name}`) : null,
      body: text,
      html: null,
      attachmentName: null,
      actorId: null,
    });
    return { outboxId: sent.id, status: sent.status };
  }

  return writeOutboxDraft(deps, companyId, estimateId, channel, to, text, kind, extra.holdReason ?? null);
}

function writeOutboxDraft(
  deps: AppDeps,
  companyId: string,
  estimateId: string | null,
  channel: string,
  to: string | null,
  text: string,
  kind: string,
  holdReason: string | null,
  html: string | null = null,
): { outboxId: string; status: string } {
  const delivery = ghlDelivery(deps.db, companyId);
  const blocked = delivery === "blocked";
  const status = blocked ? "blocked" : "draft";
  const reason = holdReason
    ? `${kind} message stored as a draft. ${holdReason}`
    : blocked
      ? `${kind} ${channel === "call" ? "call script" : channel} message. Outbound is off, so nothing was sent.`
      : delivery === "draft"
        ? `${kind} message stored as a draft. Direct GoHighLevel send is off for this company.`
        : `${kind} message stored as a draft.`;
  const outboxId = id("out");
  const company = loadCompany(deps.db, companyId);
  run(
    deps.db,
    `INSERT INTO outbox_messages (id, company_id, estimate_id, channel, to_address, subject, body, html, attachment_name, status, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    outboxId,
    companyId,
    estimateId,
    channel === "call" ? "call" : channel,
    to,
    channel === "email" ? (kind === "Review request" ? `How did your floor turn out? ${company.name}` : `Your floor coating request with ${company.name}`) : null,
    text,
    html,
    status,
    reason,
    deps.now().toISOString(),
  );
  return { outboxId, status };
}

async function deliver(deps: AppDeps, conversation: ConversationRow, body: string, author: "ai" | "staff", userId: string | null, options: { stopFooter: boolean; auto?: boolean }): Promise<void> {
  const text = conversation.channel === "text" && options.stopFooter ? withStopFooter(body) : body;
  const holdReason = options.auto ? autoSendHoldReason(deps, conversation) : null;
  const lead = leadForConversation(deps, conversation);
  const to = conversation.channel === "email" ? lead?.email ?? null : conversation.channel === "text" || conversation.channel === "call" ? lead?.phone ?? null : `${conversation.channel}:${lead?.number ?? "lead"}`;
  const { outboxId, status } = holdReason
    ? await writeOutboxTo(deps, conversation.company_id, conversation.estimate_id, conversation.channel, to, text, author === "staff" ? "Office" : "AI rep", {
        live: false,
        customerId: conversation.customer_id ?? lead?.customer_id ?? null,
        lead,
        holdReason,
      })
    : await writeOutbox(deps, conversation, text, author === "staff" ? "Office" : "AI rep");
  logMessage(deps, { companyId: conversation.company_id, conversationId: conversation.id, direction: "out", author, body: text, delivery: status, outboxId, userId });
}

function load(db: DB, companyId: string, conversationId: string): ConversationRow {
  const row = one<ConversationRow>(db, `SELECT * FROM ai_conversations WHERE id = ? AND company_id = ?`, conversationId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
  return row;
}

async function say(deps: AppDeps, conversation: ConversationRow, settings: AiSettings, draft: string, first = false): Promise<void> {
  const provider = getAiProvider();
  const history = many<{ author: string; body: string }>(deps.db, `SELECT author, body FROM ai_messages WHERE conversation_id = ? ORDER BY created_at, rowid`, conversation.id);
  const company = loadCompany(deps.db, conversation.company_id);
  const overCap = provider.live && repModelCallsToday(deps.db, conversation.company_id, deps.now()) >= repDailyModelCap();
  const text = overCap
    ? draft
    : await withAiUsageLogging(
        (usage) => recordAiUsage(deps.db, conversation.company_id, "ai_rep", usage, deps.now()),
        () => provider.phraseReply({ draft, tone: settings.tone, companyName: company.name, history, guide: customerGuide(deps.db, conversation.company_id) }),
      );
  if (settings.replyMode === "approve") {
    // Office approves each reply: keep it as a draft in the conversation. Nothing reaches the outbox yet.
    const body = conversation.channel === "text" && first ? withStopFooter(text) : text;
    logMessage(deps, { companyId: conversation.company_id, conversationId: conversation.id, direction: "out", author: "ai", body, delivery: "pending_approval" });
    return;
  }
  await deliver(deps, conversation, text, "ai", null, { stopFooter: first, auto: true });
}

function discardPendingDrafts(deps: AppDeps, conversationId: string, userId: string | null): void {
  run(deps.db, `UPDATE ai_messages SET delivery = 'discarded', approved_by = ?, approved_at = ? WHERE conversation_id = ? AND delivery = 'pending_approval'`, userId, deps.now().toISOString(), conversationId);
}

function notifyOffice(deps: AppDeps, companyId: string, leadId: string | null, body: string): void {
  const office = many<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND role IN ('owner','dispatcher') AND active = 1`, companyId);
  for (const person of office) {
    run(deps.db, `INSERT INTO staff_notifications (id, company_id, user_id, lead_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`, id("note"), companyId, person.id, leadId, body, deps.now().toISOString());
  }
}

async function respond(deps: AppDeps, conversationId: string, options: { first?: boolean; inbound?: string } = {}): Promise<void> {
  const row = one<ConversationRow>(deps.db, `SELECT * FROM ai_conversations WHERE id = ?`, conversationId) as ConversationRow;
  if (row.status !== "active") return;
  const settings = loadAiSettings(deps.db, row.company_id);
  const lead = row.lead_id ? one<LeadRow>(deps.db, `SELECT * FROM leads WHERE id = ?`, row.lead_id) : undefined;
  const company = loadCompany(deps.db, row.company_id);
  const estimator = settings.estimatorUserId ? one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, settings.estimatorUserId) : undefined;
  const estimatorName = estimator?.name ?? "our estimator";
  const now = deps.now();
  const stamp = now.toISOString();
  const first = lead?.first_name && lead.first_name !== "Lead" ? lead.first_name : "there";
  const set = (fields: Partial<Record<"status" | "step" | "facts_json" | "offered_slots_json" | "estimate_id" | "handoff_reason", string | null>>) => {
    const keys = Object.keys(fields);
    run(deps.db, `UPDATE ai_conversations SET ${keys.map((key) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND company_id = ?`, ...keys.map((key) => fields[key as keyof typeof fields] ?? null), stamp, row.id, row.company_id);
    Object.assign(row, fields);
  };
  const handoff = async (reason: string, message: string) => {
    set({ status: "handed_off", handoff_reason: reason });
    await say(deps, row, settings, message, options.first);
    notifyOffice(deps, row.company_id, row.lead_id, `AI rep handed ${lead?.number ?? "a lead"} to the office: ${reason}.`);
  };

  const inbound = options.inbound ?? "";
  if (inbound && optedOut(inbound)) {
    set({ status: "closed", handoff_reason: "Lead opted out (STOP). AI rep stopped." });
    discardPendingDrafts(deps, row.id, null);
    return;
  }
  if (row.channel === "call" && customerDoNotCall(deps.db, row.company_id, row.customer_id)) {
    set({ status: "handed_off", handoff_reason: "Customer is on the do-not-call list." });
    notifyOffice(deps, row.company_id, row.lead_id, `AI calling skipped for ${lead?.number ?? "a lead"}: do not call.`);
    return;
  }
  if (inbound && wantsHuman(inbound)) {
    await handoff("Lead asked for a person", voice(settings.tone, `No problem, ${first}. I'm passing you to the ${company.name} office now and someone will reach out shortly.`, `Certainly. I'm connecting you with our office team, and someone will contact you shortly.`, "Passing you to the office now."));
    return;
  }

  if (options.first && settings.hoursMode === "business_hours" && !isOpenNow(deps.db, row.company_id, now)) {
    await handoff("After hours. Office to follow up when open", voice(settings.tone, `Hi ${first}, thanks for reaching out to ${company.name}! Our office is closed right now. We'll pick this up first thing when we open.`, `Thank you for contacting ${company.name}. Our office is currently closed; a team member will follow up when we reopen.`, `Thanks for contacting ${company.name}. We're closed; we'll reply when we open.`));
    return;
  }

  let facts = parse<Facts>(row.facts_json, {});
  const slots = parse<Slot[]>(row.offered_slots_json, []);

  if (row.step === "offer" && inbound) {
    const choice = pickSlot(inbound, slots);
    if (choice && choice !== "other") {
      await book(deps, row, settings, lead, choice, estimatorName);
      return;
    }
    if (choice === "other") {
      const more = routedSlots(deps.db, row.company_id, settings, now, facts, lead, slots.map((slot) => slot.start)).filter((slot) => !slots.some((old) => old.start === slot.start && old.estimatorId === slot.estimatorId));
      const later = more.length ? more : [];
      if (!later.length) {
        await handoff("No open estimate slot fit", "Thanks! I'll have the office reach out to find a time that works.");
        return;
      }
      set({ offered_slots_json: JSON.stringify(later) });
      await say(deps, row, settings, offerText(settings, later, estimatorName));
      return;
    }
    await say(deps, row, settings, voice(settings.tone, `Sorry, which time works best? ${slots.map((slot, index) => `${index + 1}) ${slot.label}`).join("  ")}`, `Which of these times would you prefer? ${slots.map((slot, index) => `${index + 1}) ${slot.label}`).join("  ")}`, `Reply 1-${slots.length}.`));
    return;
  }

  if (inbound) facts = extractFacts(inbound, row.step, settings, facts);
  set({ facts_json: JSON.stringify(facts) });

  if (facts.inArea === false) {
    await handoff(`Outside service area (${facts.city ?? facts.postalCode ?? "unknown"})`, voice(settings.tone, `Thanks, ${first}. ${facts.city ?? "That area"} is outside where we normally work, so I'm passing this to the office to see if we can make it work. Someone will follow up.`, `Thank you. ${facts.city ?? "That location"} is outside our standard service area; I've forwarded your request to the office for review.`, "That's outside our usual area. The office will follow up."));
    return;
  }

  const step = nextStep(facts);
  const intro = options.first
    ? voice(settings.tone, `Hi ${first}, this is ${settings.agentName} with ${company.name}. Thanks for reaching out${facts.service ? ` about your ${facts.service.toLowerCase()}` : ""}! `, `Hello ${first}, this is ${settings.agentName} with ${company.name}. Thank you for your inquiry${facts.service ? ` about ${facts.service.toLowerCase()}` : ""}. `, `Hi ${first}, ${settings.agentName} from ${company.name}. `)
    : voice(settings.tone, "Thanks! ", "Thank you. ", "");
  const callLead = row.channel === "call" && options.first ? "(Answered the call.) " : "";

  if (step !== "offer") {
    set({ step });
    await say(deps, row, settings, `${callLead}${intro}${question(step, settings, facts)}`, options.first);
    return;
  }
  const offered = routedSlots(deps.db, row.company_id, settings, now, facts, lead);
  if (!offered.length) {
    await handoff("Qualified, but no open estimate slot in the booking window", `${intro}I have everything I need. The office will reach out to set a time for your free estimate.`);
    return;
  }
  const small = settings.minSqft > 0 && (facts.sqft ?? 0) < settings.minSqft;
  set({ step: "offer", offered_slots_json: JSON.stringify(offered), handoff_reason: small ? `Below the ${settings.minSqft} sq ft minimum. Office should confirm pricing.` : null });
  await say(deps, row, settings, `${callLead}${options.first ? intro : ""}${offerText(settings, offered, estimatorName)}`, options.first);
}

async function book(deps: AppDeps, row: ConversationRow, settings: AiSettings, lead: LeadRow | undefined, slot: Slot, defaultName: string): Promise<void> {
  const facts = parse<Facts>(row.facts_json, {});
  const estimatorId = slot.estimatorId ?? settings.estimatorUserId;
  const estimatorName = slot.estimatorName ?? defaultName;
  // The calendar may have changed since the offer: never double-book the estimator.
  if (estimatorId && conflictsFor(deps.db, row.company_id, estimatorId, slot.start, slot.end).length) {
    const fresh = routedSlots(deps.db, row.company_id, settings, deps.now(), facts, lead, [slot.start]);
    if (!fresh.length) {
      run(deps.db, `UPDATE ai_conversations SET status = 'handed_off', handoff_reason = 'Picked time was taken and no other slot fit', updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.id, row.company_id);
      row.status = "handed_off";
      await say(deps, row, settings, "Sorry, that time was just taken. I'll have the office reach out to find another time.");
      return;
    }
    run(deps.db, `UPDATE ai_conversations SET offered_slots_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(fresh), deps.now().toISOString(), row.id, row.company_id);
    row.offered_slots_json = JSON.stringify(fresh);
    await say(deps, row, settings, `Sorry, that time was just taken. ${offerText(settings, fresh, defaultName)}`);
    return;
  }
  const actor = loadUser(deps.db, estimatorId ?? "") ?? ownerOf(deps.db, row.company_id);
  const officeUser = actor && canDispatch(actor.role) ? actor : ownerOf(deps.db, row.company_id);
  if (!officeUser || !lead) throw new ApiError(409, "NO_OFFICE_USER", "No office user to own the estimate.");
  const summary = [facts.service, facts.sqftNote ?? (facts.sqft ? `${facts.sqft} sq ft` : null), facts.timeline ? `Timeline: ${facts.timeline}` : null].filter(Boolean).join(" · ");
  const estimate = createEstimate(deps, officeUser, {
    customerId: lead.customer_id ?? undefined,
    firstName: lead.first_name,
    lastName: lead.last_name,
    phone: lead.phone,
    email: lead.email,
    city: facts.city ?? lead.city,
    postalCode: facts.postalCode ?? lead.postal_code,
    scheduledStart: slot.start,
    scheduledEnd: slot.end,
    assigneeUserId: estimatorId,
    summary: `${summary}. Booked by the AI rep.`,
    leadSource: lead.source ?? "AI rep",
    privateNotes: `AI rep qualified this lead (${lead.number}) over ${row.channel}. ${facts.inArea ? "In service area." : ""}`,
  }) as { id: string; number: string };
  const stamp = deps.now().toISOString();
  // Held, not booked: the office confirms (or reschedules/declines) before it counts.
  run(deps.db, `UPDATE estimates SET pipeline_stage = 'Pending confirmation', booking_hold = 'pending', route_note = ? WHERE id = ? AND company_id = ?`, routeNoteJson(slot.reason ? { start: slot.start, end: slot.end, label: slot.label, estimatorId: estimatorId ?? null, estimatorName, miles: slot.miles ?? null, reason: slot.reason, nearby: slot.nearby ?? [], place: slot.place ?? null } : null, "AI rep", deps.now()), estimate.id, row.company_id);
  // Keep the town / ZIP the lead gave on the customer so the hold has a map location.
  run(deps.db, `UPDATE customers SET city = COALESCE(NULLIF(city, ''), ?), postal_code = COALESCE(NULLIF(postal_code, ''), ?) WHERE id = (SELECT customer_id FROM estimates WHERE id = ?) AND company_id = ?`, facts.city ?? null, facts.postalCode ?? null, estimate.id, row.company_id);
  if (!lead.customer_id) {
    const created = one<{ customer_id: string }>(deps.db, `SELECT customer_id FROM estimates WHERE id = ?`, estimate.id);
    if (created) run(deps.db, `UPDATE leads SET customer_id = ? WHERE id = ? AND company_id = ?`, created.customer_id, lead.id, row.company_id);
  }
  run(deps.db, `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, NULL, 'ai_hold', ?, ?)`, id("eact"), row.company_id, estimate.id, `AI rep is holding ${slot.label} with ${estimatorName} for lead ${lead.number}.${slot.reason ? ` Why: ${slot.reason}.` : ""} Waiting for the office to confirm.`, stamp);
  run(deps.db, `UPDATE leads SET notes = COALESCE(notes, '') || ?, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, `\nAI rep is holding ${estimate.number} for ${slot.label} (office to confirm).`, stamp, stamp, lead.id, row.company_id);
  run(deps.db, `UPDATE ai_conversations SET status = 'pending_confirmation', step = 'hold', estimate_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, estimate.id, stamp, row.id, row.company_id);
  row.estimate_id = estimate.id;
  await say(
    deps,
    row,
    settings,
    voice(
      settings.tone,
      `Great, I've penciled you in for ${slot.label} with ${estimatorName}${facts.city ? ` in ${facts.city}` : ""}. The office will confirm shortly and you'll get a message once it's locked in.`,
      `I have reserved ${slot.label} with ${estimatorName}. Our office will confirm the appointment shortly.`,
      `Holding ${slot.label}. The office will confirm shortly.`,
    ),
  );
  notifyOffice(deps, row.company_id, lead.id, `AI rep is holding ${estimate.number} for ${lead.first_name} ${lead.last_name} on ${slot.label} with ${estimatorName}. Confirm, reschedule or decline it in the AI rep inbox.`);
}

function ownerOf(db: DB, companyId: string): SessionUser | null {
  const owner = one<{ id: string }>(db, `SELECT id FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 ORDER BY name LIMIT 1`, companyId);
  return owner ? loadUser(db, owner.id) : null;
}

function recordAiOptOut(deps: AppDeps, row: ConversationRow, body: string, senderPhone?: string | null): void {
  if (row.channel === "email") {
    if (row.customer_id && row.status === "active") run(deps.db, `UPDATE customers SET sms_opted_out = 1 WHERE id = ? AND company_id = ?`, row.customer_id, row.company_id);
    return;
  }
  const now = deps.now().toISOString();
  const lead = row.lead_id ? one<{ customer_id: string | null; phone: string | null }>(deps.db, `SELECT customer_id, phone FROM leads WHERE id = ? AND company_id = ?`, row.lead_id, row.company_id) : undefined;
  const customerId = row.customer_id ?? lead?.customer_id ?? null;
  const customer = customerId ? one<{ id: string; phone: string | null }>(deps.db, `SELECT id, phone FROM customers WHERE id = ? AND company_id = ?`, customerId, row.company_id) : undefined;
  const phones = new Map<string, string>();
  for (const value of [senderPhone, customer?.phone, lead?.phone]) {
    const digits = String(value ?? "").replace(/\D/g, "");
    if (digits.length >= 10 && value) phones.set(digits.slice(-10), value);
  }
  if (customer) run(deps.db, `UPDATE customers SET sms_opted_out = 1, sms_consent = 0, updated_at = ? WHERE id = ? AND company_id = ?`, now, customer.id, row.company_id);
  for (const [key, value] of phones) {
    run(deps.db, `UPDATE customers SET sms_opted_out = 1, sms_consent = 0, updated_at = ? WHERE company_id = ? AND substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ?`, now, row.company_id, key);
    if (!phoneOptedOut(deps.db, row.company_id, value)) {
      logOptOut(deps.db, row.company_id, { customerId: customer?.id ?? null, phone: value, channel: "sms", action: "opt_out", reason: "ai_stop:" + row.id, body }, now);
    }
  }
}

function recordAiOptIn(deps: AppDeps, row: ConversationRow, body: string, senderPhone?: string | null): void {
  if (row.channel === "email") return;
  const now = deps.now().toISOString();
  const reason = "ai_stop:" + row.id;
  const candidates = many<{ phone: string | null }>(deps.db, "SELECT DISTINCT phone FROM opt_out_log WHERE company_id = ? AND channel = 'sms' AND action = 'opt_out' AND reason = ?", row.company_id, reason)
    .map((entry) => entry.phone);
  const normalize = (value: string | null | undefined) => {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits.length >= 10 ? digits.slice(-10) : "";
  };
  const restore = new Map<string, string>();
  for (const value of candidates) {
    const key = normalize(value);
    if (!key || !value) continue;
    const latest = one<{ action: string; reason: string | null }>(deps.db,
      "SELECT action, reason FROM opt_out_log WHERE company_id = ? AND channel IN ('sms', 'text') AND action IN ('opt_out', 'opt_in') AND substr(replace(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), '/', ''), -10) = ? ORDER BY rowid DESC LIMIT 1",
      row.company_id, key);
    // A later STOP from another source still has to be cleared by that number's own START.
    if (latest?.action === "opt_out" && latest.reason === reason) restore.set(key, value);
  }
  if (senderPhone && normalize(senderPhone)) restore.set(normalize(senderPhone), senderPhone);

  if (!senderPhone) {
    const own = one<{ phone: string | null }>(deps.db,
      "SELECT COALESCE(c.phone, l.phone) AS phone FROM ai_conversations a LEFT JOIN customers c ON c.id = a.customer_id AND c.company_id = a.company_id LEFT JOIN leads l ON l.id = a.lead_id AND l.company_id = a.company_id WHERE a.id = ? AND a.company_id = ?",
      row.id, row.company_id)?.phone;
    if (own && normalize(own)) restore.set(normalize(own), own);
  }

  for (const [key, value] of restore) {
    const customers = many<{ id: string }>(deps.db,
      "SELECT id FROM customers WHERE company_id = ? AND sms_opted_out = 1 AND substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ?",
      row.company_id, key);
    if (phoneOptedOut(deps.db, row.company_id, value)) {
      logOptOut(deps.db, row.company_id, { customerId: null, phone: value, channel: "sms", action: "opt_in", reason: "start_keyword", body }, now);
    }
    for (const customer of customers) {
      run(deps.db, "UPDATE customers SET sms_opted_out = 0, sms_consent = 1, updated_at = ? WHERE id = ? AND company_id = ?", now, customer.id, row.company_id);
    }
  }
}

/** Inbound reply from the lead (GHL inbound webhook via routeInboundToAiRep, or the demo simulator). */
export async function receiveLeadMessage(deps: AppDeps, companyId: string, conversationId: string, body: string, senderPhone?: string | null): Promise<void> {
  const row = load(deps.db, companyId, conversationId);
  const text = body.trim().slice(0, 1000);
  if (!text) throw new ApiError(400, "EMPTY", "Type a message.");
  logMessage(deps, { companyId, conversationId, direction: "in", author: "lead", body: text, delivery: "received" });
  run(deps.db, `UPDATE ai_conversations SET updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.id, companyId);
  if (row.lead_id) run(deps.db, `UPDATE leads SET last_activity_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.lead_id, companyId);
  // Save STOP regardless of the conversation's state, including conversations the office is handling.
  if (optedOut(text)) recordAiOptOut(deps, row, text, senderPhone);
  const starting = !optedOut(text) && isStartKeyword(text);
  if (starting && row.channel !== "email") {
    recordAiOptIn(deps, row, text, senderPhone);
  }
  if (row.status === "active") await respond(deps, row.id, { inbound: text });
  else if ((row.status === "booked" || row.status === "pending_confirmation") && optedOut(text)) {
    run(deps.db, `UPDATE ai_conversations SET status = 'closed', handoff_reason = 'Lead opted out (STOP).' WHERE id = ? AND company_id = ?`, row.id, companyId);
    discardPendingDrafts(deps, row.id, null);
    if (row.status === "pending_confirmation" && row.estimate_id) releaseHold(deps, companyId, row.estimate_id, "Lead opted out (STOP). Hold released.");
  } else if (row.status === "booked" || row.status === "pending_confirmation") notifyOffice(deps, companyId, row.lead_id, `New reply on an AI rep conversation with an estimate. Check the inbox.`);
  else if (row.status === "taken_over" || row.status === "handed_off") notifyOffice(deps, companyId, row.lead_id, `New reply on an AI rep conversation the office is handling. Check the inbox.`);
}

const lastTen = (value: string | null | undefined) => {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
};

/**
 * Finds the AI rep conversation an incoming GoHighLevel text or message belongs to: same GHL contact id (the lead's
 * external id or its customer's contact id), else the same phone number (last 10 digits), else the same email.
 * Most recently active conversation wins. Company-scoped.
 */
export function findAiConversationForInbound(db: DB, companyId: string, match: { contactId?: string | null; phone?: string | null; email?: string | null }): ConversationRow | undefined {
  const rows = many<ConversationRow & { lead_external_id: string | null; lead_phone: string | null; lead_email: string | null; customer_contact_id: string | null }>(
    db,
    `SELECT a.*, l.external_id AS lead_external_id, l.phone AS lead_phone, l.email AS lead_email, c.ghl_contact_id AS customer_contact_id
     FROM ai_conversations a
     LEFT JOIN leads l ON l.id = a.lead_id AND l.company_id = a.company_id
     LEFT JOIN customers c ON c.id = a.customer_id AND c.company_id = a.company_id
     WHERE a.company_id = ?
     ORDER BY a.updated_at DESC, a.rowid DESC
     LIMIT 500`,
    companyId,
  );
  const contactId = match.contactId?.trim() || "";
  const phone = lastTen(match.phone);
  const email = match.email?.trim().toLowerCase() || "";
  if (contactId) {
    const byContact = rows.find((row) => row.lead_external_id === contactId || row.customer_contact_id === contactId);
    if (byContact) return byContact;
  }
  if (phone) {
    const byPhone = rows.find((row) => lastTen(row.lead_phone) === phone);
    if (byPhone) return byPhone;
  }
  if (email) return rows.find((row) => (row.lead_email ?? "").trim().toLowerCase() === email);
  return undefined;
}

/**
 * GHL inbound text/message -> the lead's AI rep conversation. The AI answers only while the conversation is active
 * (a draft when the office approves each reply). STOP closes it, "talk to a person" hands it to the office, and a
 * taken-over or handed-off conversation just logs the reply and pings the office. Returns null when Phase 2 is off,
 * the message is empty, or no conversation matches (the caller then keeps its old behavior).
 */
export async function routeInboundToAiRep(
  deps: AppDeps,
  companyId: string,
  input: { contactId?: string | null; phone?: string | null; email?: string | null; body: string },
): Promise<{ conversationId: string; status: string } | null> {
  if (!aiFeaturesAvailable()) return null;
  if (!input.body.trim()) return null;
  const conversation = findAiConversationForInbound(deps.db, companyId, input);
  if (!conversation) return null;
  await receiveLeadMessage(deps, companyId, conversation.id, input.body, input.phone);
  const after = one<{ status: string }>(deps.db, `SELECT status FROM ai_conversations WHERE id = ?`, conversation.id);
  return { conversationId: conversation.id, status: after?.status ?? conversation.status };
}

/* ---------------- office actions ---------------- */

export function takeOver(deps: AppDeps, user: SessionUser, conversationId: string) {
  requireAvailable();
  requireOffice(user);
  const row = load(deps.db, user.companyId, conversationId);
  const stamp = deps.now().toISOString();
  run(deps.db, `UPDATE ai_conversations SET status = 'taken_over', taken_over_by = ?, taken_over_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, user.id, stamp, stamp, row.id, user.companyId);
  discardPendingDrafts(deps, row.id, user.id);
  logMessage(deps, { companyId: user.companyId, conversationId, direction: "out", author: "system", body: `${user.name} took over. The AI rep is paused on this conversation.`, delivery: "internal", userId: user.id });
  return getConversation(deps, user, conversationId);
}

export function releaseToAi(deps: AppDeps, user: SessionUser, conversationId: string) {
  requireAvailable();
  requireOffice(user);
  const row = load(deps.db, user.companyId, conversationId);
  if (row.status === "closed") throw new ApiError(409, "CLOSED", "This lead opted out. The AI rep cannot resume.");
  const hold = row.estimate_id ? one<{ booking_hold: string | null }>(deps.db, `SELECT booking_hold FROM estimates WHERE id = ?`, row.estimate_id)?.booking_hold : null;
  const status = row.estimate_id ? (hold === "pending" ? "pending_confirmation" : hold === "declined" ? "handed_off" : "booked") : "active";
  run(deps.db, `UPDATE ai_conversations SET status = ?, taken_over_by = NULL, handoff_reason = NULL, updated_at = ? WHERE id = ? AND company_id = ?`, status, deps.now().toISOString(), row.id, user.companyId);
  logMessage(deps, { companyId: user.companyId, conversationId, direction: "out", author: "system", body: `${user.name} handed the conversation back to the AI rep.`, delivery: "internal", userId: user.id });
  return getConversation(deps, user, conversationId);
}

export async function staffReply(deps: AppDeps, user: SessionUser, conversationId: string, body: string) {
  requireAvailable();
  requireOffice(user);
  const row = load(deps.db, user.companyId, conversationId);
  const text = body.trim().slice(0, 1000);
  if (!text) throw new ApiError(400, "EMPTY", "Type a message.");
  if (row.status === "closed") throw new ApiError(409, "OPTED_OUT", "This lead opted out. Do not message them.");
  if (row.status !== "taken_over") takeOver(deps, user, conversationId);
  await deliver(deps, { ...row, status: "taken_over" }, text, "staff", user.id, { stopFooter: false });
  return getConversation(deps, user, conversationId);
}

export async function simulateLeadReply(deps: AppDeps, user: SessionUser, conversationId: string, body: string) {
  requireAvailable();
  requireOffice(user);
  if (!simulatorAvailable()) throw new ApiError(404, "NOT_AVAILABLE", "The lead simulator only runs in the demo.");
  await receiveLeadMessage(deps, user.companyId, conversationId, body);
  return getConversation(deps, user, conversationId);
}

export async function simulateNewLead(deps: AppDeps, user: SessionUser, input: Record<string, unknown>, ingest: (input: Record<string, unknown>) => { leadId: string }) {
  requireAvailable();
  requireOffice(user);
  if (!simulatorAvailable()) throw new ApiError(404, "NOT_AVAILABLE", "The lead simulator only runs in the demo.");
  const channel = (AI_CHANNELS as readonly string[]).includes(String(input.channel)) ? (String(input.channel) as AiChannel) : "text";
  const settings = loadAiSettings(deps.db, user.companyId);
  if (!settings.enabled) throw new ApiError(409, "AI_OFF", "Turn the AI rep on first.");
  const sourceByChannel: Record<AiChannel, string> = { text: "Website", email: "Email", chat: "Website", dm: "Facebook", call: "Phone call" };
  const stamp = Date.now().toString(36).slice(-4).toUpperCase();
  const firstName = String(input.firstName ?? "").trim() || "Sample";
  const { leadId } = ingest({
    firstName,
    lastName: String(input.lastName ?? "").trim() || `Lead ${stamp}`,
    phone: channel === "email" ? null : `+1850555${String(Math.floor(1000 + Math.random() * 8999))}`,
    email: `${firstName.toLowerCase().replace(/[^a-z]/g, "") || "lead"}.${stamp.toLowerCase()}@example.com`,
    city: input.city ? String(input.city) : null,
    postalCode: input.postalCode ? String(input.postalCode) : null,
    notes: input.message ? String(input.message).slice(0, 600) : null,
    source: sourceByChannel[channel],
    externalId: `demo-ai-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
  });
  const conversationId = await startAiConversation(deps, user.companyId, leadId, channel);
  if (!conversationId) throw new ApiError(409, "AI_CHANNEL_OFF", `The AI rep is off for ${channel}.`);
  return getConversation(deps, user, conversationId);
}

/**
 * Review requests are sent by the app (not GHL). Setting: Settings > AI rep > "Send review requests", on by default.
 * Every job completed after the setting was turned on gets one review request, once, by text (or email if the
 * customer has no phone or opted out of texts). It goes to the outbox; nothing is sent while outbound is off.
 */
export function queueReviewRequests(deps: AppDeps, companyId: string): number {
  if (!featureOn(deps.db, companyId, "review_requests")) return 0;
  // Gap 19: "Review request drafts" (Follow-ups) work without the AI flag and always wait for the office to approve.
  if (reviewDraftSettings(deps.db, companyId).reviewRequests) return queueReviewDrafts(deps, companyId);
  if (!aiFeaturesAvailable()) return 0;
  const settings = loadAiSettings(deps.db, companyId);
  if (!settings.reviewAfterComplete) return 0;
  const since = ensureAiSettings(deps.db, companyId).review_since ?? deps.now().toISOString();
  const due = many<{ id: string; number: string; completed_at: string; first_name: string; phone: string | null; email: string | null; sms_opted_out: number }>(
    deps.db,
    `SELECT j.id, j.number, j.completed_at, c.first_name, c.phone, c.email, c.sms_opted_out FROM jobs j JOIN customers c ON c.id = j.customer_id
     WHERE j.company_id = ? AND j.status = 'complete' AND j.review_requested_at IS NULL AND j.completed_at IS NOT NULL AND j.completed_at >= ? AND j.completed_at <= ?`,
    companyId,
    since,
    new Date(deps.now().getTime() - reviewDelayMs(deps.db, companyId)).toISOString(),
  );
  const company = loadCompany(deps.db, companyId);
  const template = one<{ body: string }>(deps.db, `SELECT body FROM notification_settings WHERE company_id = ? AND key = 'review_request' AND channel = 'text' LIMIT 1`, companyId);
  let queued = 0;
  for (const job of due) {
    const stamp = deps.now().toISOString();
    const channel = job.phone && !job.sms_opted_out ? "text" : job.email ? "email" : null;
    run(deps.db, `UPDATE jobs SET review_requested_at = ? WHERE id = ? AND company_id = ?`, stamp, job.id, companyId);
    if (!channel) continue;
    const fullJob = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ? AND company_id = ?`, job.id, companyId);
    const copy = fullJob ? buildReviewRequestCopy(deps, fullJob, job.first_name || "there") : null;
    const body = copy ? (channel === "email" ? copy.emailBody : copy.smsBody) : (template?.body ?? "Thanks for choosing {Company Name}. If you have a minute, tell us how the floor turned out.")
      .replace(/\{Company Name\}/g, company.name)
      .replace(/\{Customer First Name\}/g, job.first_name || "there");
    const estimate = one<{ id: string }>(deps.db, `SELECT id FROM estimates WHERE job_id = ? LIMIT 1`, job.id);
    const { outboxId, status } = writeOutboxDraft(deps, companyId, estimate?.id ?? null, channel, channel === "text" ? job.phone : job.email, body, "Review request", null, channel === "email" ? copy?.emailHtml ?? null : null);
    queued += 1;
    // AI-booked jobs: show it in the conversation too, so the hand-off pipeline reaches "Review request".
    const conversation = estimate ? one<ConversationRow>(deps.db, `SELECT * FROM ai_conversations WHERE estimate_id = ? AND company_id = ?`, estimate.id, companyId) : undefined;
    if (conversation && conversation.status !== "closed") {
      logMessage(deps, { companyId, conversationId: conversation.id, direction: "out", author: "ai", body, delivery: status, outboxId });
      run(deps.db, `UPDATE ai_conversations SET review_requested_at = ?, job_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, stamp, job.id, stamp, conversation.id, companyId);
    }
  }
  return queued;
}

/** Kept for existing callers. */
export const queueAiReviewRequests = queueReviewRequests;

/* ---------------- office: approve AI replies ---------------- */

export async function reviewDraft(deps: AppDeps, user: SessionUser, conversationId: string, messageId: string, input: Record<string, unknown>) {
  requireAvailable();
  requireOffice(user);
  const row = load(deps.db, user.companyId, conversationId);
  const message = one<{ id: string; body: string; delivery: string }>(deps.db, `SELECT id, body, delivery FROM ai_messages WHERE id = ? AND conversation_id = ?`, messageId, row.id);
  if (!message) throw new ApiError(404, "NOT_FOUND", "Draft not found.");
  if (message.delivery !== "pending_approval") throw new ApiError(409, "NOT_PENDING", "This reply was already approved or discarded.");
  const stamp = deps.now().toISOString();
  if (input.action === "discard") {
    run(deps.db, `UPDATE ai_messages SET delivery = 'discarded', approved_by = ?, approved_at = ? WHERE id = ? AND company_id = ?`, user.id, stamp, message.id, user.companyId);
    return getConversation(deps, user, conversationId);
  }
  if (input.action !== "approve") throw new ApiError(400, "BAD_ACTION", "Approve or discard.");
  if (row.status === "closed") throw new ApiError(409, "OPTED_OUT", "This lead opted out. Do not message them.");
  const edited = typeof input.body === "string" && input.body.trim() ? input.body.trim().slice(0, 1000) : null;
  let body = edited ?? message.body;
  // The first text to a lead always carries the opt-out line, even after an edit.
  const firstOut = !one(deps.db, `SELECT id FROM ai_messages WHERE conversation_id = ? AND direction = 'out' AND delivery IN ('blocked', 'draft', 'sent', 'failed')`, row.id);
  if (row.channel === "text" && firstOut) body = withStopFooter(body);
  const { outboxId, status } = await writeOutbox(deps, row, body, "AI rep (approved by office)");
  run(
    deps.db,
    `UPDATE ai_messages SET body = ?, original_body = CASE WHEN ? <> body THEN body ELSE NULL END, delivery = ?, outbox_id = ?, approved_by = ?, approved_at = ? WHERE id = ? AND company_id = ?`,
    body,
    body,
    status,
    outboxId,
    user.id,
    stamp,
    message.id, user.companyId,
  );
  return getConversation(deps, user, conversationId);
}

/* ---------------- office: confirm AI booking holds ---------------- */

function releaseHold(deps: AppDeps, companyId: string, estimateId: string, why: string): void {
  const stamp = deps.now().toISOString();
  run(deps.db, `UPDATE estimates SET booking_hold = 'declined', scheduled_start = NULL, scheduled_end = NULL, pipeline_stage = 'Needs scheduling', updated_at = ? WHERE id = ? AND company_id = ?`, stamp, estimateId, companyId);
  run(deps.db, `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, NULL, 'hold_released', ?, ?)`, id("eact"), companyId, estimateId, why, stamp);
}

export async function resolveHold(deps: AppDeps, user: SessionUser, estimateId: string, action: string, input: Record<string, unknown>) {
  requireAvailable();
  requireOffice(user);
  const estimate = one<{ id: string; number: string; booking_hold: string | null; scheduled_start: string | null; scheduled_end: string | null; assignee_user_id: string | null }>(
    deps.db,
    `SELECT id, number, booking_hold, scheduled_start, scheduled_end, assignee_user_id FROM estimates WHERE id = ? AND company_id = ?`,
    estimateId,
    user.companyId,
  );
  if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  if (estimate.booking_hold !== "pending") throw new ApiError(409, "NOT_HELD", "This estimate isn't waiting for confirmation.");
  const conversation = one<ConversationRow>(deps.db, `SELECT * FROM ai_conversations WHERE estimate_id = ? AND company_id = ?`, estimate.id, user.companyId);
  const lead = conversation?.lead_id ? one<LeadRow>(deps.db, `SELECT * FROM leads WHERE id = ?`, conversation.lead_id) : undefined;
  const settings = loadAiSettings(deps.db, user.companyId);
  const zone = loadCompany(deps.db, user.companyId).timezone || "America/Chicago";
  let estimator = estimate.assignee_user_id ? one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, estimate.assignee_user_id)?.name ?? "our estimator" : "our estimator";
  const stamp = deps.now().toISOString();
  const activity = (type: string, detail: string) =>
    run(deps.db, `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("eact"), user.companyId, estimate.id, user.id, type, detail, stamp);
  const tell = async (text: string) => {
    if (conversation && conversation.status !== "closed") await deliver(deps, conversation, text, "staff", user.id, { stopFooter: false });
  };

  if (action === "decline") {
    releaseHold(deps, user.companyId, estimate.id, `${user.name} declined the held time.${input.reason ? ` ${String(input.reason).slice(0, 200)}` : ""}`);
    if (conversation) {
      run(deps.db, `UPDATE ai_conversations SET status = CASE WHEN status = 'closed' THEN status ELSE 'handed_off' END, handoff_reason = ?, updated_at = ? WHERE id = ? AND company_id = ?`, "Office declined the held time. Call the lead to find another time.", stamp, conversation.id, user.companyId);
      await tell(voice(settings.tone, `Sorry${lead ? `, ${lead.first_name}` : ""}, that time ended up not working on our side. Someone from the office will reach out to find a better time.`, "We apologize, that time is no longer available. Our office will contact you to arrange another time.", "That time no longer works. The office will reach out with another time."));
    }
    return { ok: true, status: "declined" };
  }

  let start = estimate.scheduled_start;
  let end = estimate.scheduled_end;
  if (action === "reschedule") {
    const at = new Date(String(input.start ?? ""));
    if (Number.isNaN(at.getTime())) throw new ApiError(400, "BAD_TIME", "Pick the new date and time.");
    if (at.getTime() < deps.now().getTime()) throw new ApiError(400, "BAD_TIME", "Pick a time in the future.");
    start = at.toISOString();
    end = new Date(at.getTime() + settings.booking.slotMinutes * 60_000).toISOString();
    let assignee = estimate.assignee_user_id;
    if (input.estimatorUserId) {
      const picked = one<{ id: string; name: string }>(deps.db, `SELECT id, name FROM users WHERE id = ? AND company_id = ? AND active = 1`, String(input.estimatorUserId), user.companyId);
      if (!picked) throw new ApiError(400, "BAD_ESTIMATOR", "Pick an active estimator.");
      assignee = picked.id;
      estimator = picked.name;
    }
    // Fix for the GB-7 gap: never move a hold on top of the estimator's other estimates, jobs or events.
    const conflict = assignee ? conflictsFor(deps.db, user.companyId, assignee, start, end, estimate.id)[0] : undefined;
    if (assignee && conflict) throw new ApiError(409, "CONFLICT", conflictMessage(deps.db, user.companyId, assignee, conflict));
    const where = one<{ address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(deps.db, `SELECT c.address1, c.city, c.state, c.postal_code FROM estimates e LEFT JOIN customers c ON c.id = e.customer_id WHERE e.id = ?`, estimate.id);
    const parts = [where?.address1, where?.city, where?.state, where?.postal_code];
    const why = assignee ? explainTime(deps.db, user.companyId, assignee, start, end, locate(deps.db, parts) ?? locate(deps.db, [where?.city, where?.postal_code]), parts.filter(Boolean).join(", "), estimate.id) : null;
    run(deps.db, `UPDATE estimates SET scheduled_start = ?, scheduled_end = ?, assignee_user_id = ?, route_note = COALESCE(?, route_note) WHERE id = ? AND company_id = ?`, start, end, assignee, routeNoteJson(why, user.name, deps.now()), estimate.id, user.companyId);
  } else if (action !== "confirm") {
    throw new ApiError(400, "BAD_ACTION", "Confirm, reschedule or decline.");
  }
  if (!start) throw new ApiError(409, "NO_TIME", "This hold has no time. Reschedule it.");
  if (action === "confirm" && estimate.assignee_user_id) {
    const conflict = conflictsFor(deps.db, user.companyId, estimate.assignee_user_id, start, end ?? start, estimate.id)[0];
    if (conflict) throw new ApiError(409, "CONFLICT", `${conflictMessage(deps.db, user.companyId, estimate.assignee_user_id, conflict)} Reschedule the hold instead.`);
  }
  const label = slotLabel(start, zone);
  run(deps.db, `UPDATE estimates SET booking_hold = 'confirmed', pipeline_stage = 'Scheduled', updated_at = ? WHERE id = ? AND company_id = ?`, stamp, estimate.id, user.companyId);
  activity(action === "reschedule" ? "hold_rescheduled" : "hold_confirmed", `${user.name} ${action === "reschedule" ? "moved the hold to" : "confirmed"} ${label}.`);
  if (lead) run(deps.db, `UPDATE leads SET status = 'Won', notes = COALESCE(notes, '') || ?, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, `\n${user.name} confirmed ${estimate.number} for ${label}.`, stamp, stamp, lead.id, user.companyId);
  if (conversation) {
    run(deps.db, `UPDATE ai_conversations SET status = CASE WHEN status IN ('closed', 'taken_over') THEN status ELSE 'booked' END, step = 'booked', updated_at = ? WHERE id = ? AND company_id = ?`, stamp, conversation.id, user.companyId);
    await tell(
      voice(
        settings.tone,
        `You're all set${lead ? `, ${lead.first_name}` : ""}! Your free estimate is confirmed for ${label} with ${estimator}. We'll send a reminder the day before.`,
        `Your estimate is confirmed for ${label} with ${estimator}. You will receive a reminder the day before.`,
        `Confirmed: ${label}. Reminder the day before.`,
      ),
    );
  }
  return { ok: true, status: "confirmed", start, end, label };
}

export function pendingHolds(db: DB, companyId: string) {
  const zone = loadCompany(db, companyId).timezone || "America/Chicago";
  return many<{ id: string; number: string; scheduled_start: string | null; scheduled_end: string | null; first_name: string; last_name: string; estimator: string | null; conversation_id: string | null; assignee_user_id: string | null; route_note: string | null }>(
    db,
    `SELECT e.id, e.number, e.scheduled_start, e.scheduled_end, e.assignee_user_id, e.route_note, c.first_name, c.last_name, u.name AS estimator, a.id AS conversation_id
     FROM estimates e JOIN customers c ON c.id = e.customer_id LEFT JOIN users u ON u.id = e.assignee_user_id LEFT JOIN ai_conversations a ON a.estimate_id = e.id
     WHERE e.company_id = ? AND e.booking_hold = 'pending' ORDER BY e.scheduled_start`,
    companyId,
  ).map((row) => ({
    estimateId: row.id,
    number: row.number,
    customerName: `${row.first_name} ${row.last_name}`.trim(),
    start: row.scheduled_start,
    end: row.scheduled_end,
    label: row.scheduled_start ? slotLabel(row.scheduled_start, zone) : null,
    estimatorName: row.estimator,
    estimatorId: row.assignee_user_id,
    conversationId: row.conversation_id,
    route: parseRouteNote(row.route_note),
  }));
}

/* ---------------- reading ---------------- */

const STATUS_LABEL: Record<string, string> = { active: "AI handling", pending_confirmation: "Hold: office to confirm", booked: "Estimate booked", handed_off: "Needs office", taken_over: "Office took over", closed: "Closed" };

function presentSummary(db: DB, row: ConversationRow) {
  const lead = row.lead_id ? one<LeadRow>(db, `SELECT * FROM leads WHERE id = ?`, row.lead_id) : undefined;
  const last = one<{ body: string; author: string; created_at: string }>(db, `SELECT body, author, created_at FROM ai_messages WHERE conversation_id = ? AND author != 'system' ORDER BY created_at DESC, rowid DESC LIMIT 1`, row.id);
  const count = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ai_messages WHERE conversation_id = ? AND author != 'system'`, row.id)?.n ?? 0;
  const pendingDrafts = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ai_messages WHERE conversation_id = ? AND delivery = 'pending_approval'`, row.id)?.n ?? 0;
  const facts = parse<Facts>(row.facts_json, {});
  return {
    pendingDrafts,
    id: row.id,
    leadId: row.lead_id,
    lead: lead ? { number: lead.number, name: `${lead.first_name} ${lead.last_name}`.trim(), phone: lead.phone, email: lead.email, source: lead.source } : null,
    channel: row.channel,
    status: row.status,
    statusLabel: STATUS_LABEL[row.status] ?? row.status,
    step: row.step,
    facts: { service: facts.service ?? null, sqft: facts.sqft ?? null, sqftNote: facts.sqftNote ?? null, city: facts.city ?? null, postalCode: facts.postalCode ?? null, inArea: facts.inArea ?? null, timeline: facts.timeline ?? null },
    handoffReason: row.handoff_reason,
    firstResponseMs: row.first_response_ms,
    estimateId: row.estimate_id,
    lastMessage: last ? { body: last.body, author: last.author, at: last.created_at } : null,
    messageCount: count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listConversations(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  if (!aiFeaturesAvailable()) return [];
  queueAiReviewRequests(deps, user.companyId);
  return many<ConversationRow>(deps.db, `SELECT * FROM ai_conversations WHERE company_id = ? ORDER BY updated_at DESC LIMIT 200`, user.companyId).map((row) => presentSummary(deps.db, row));
}

export function getConversation(deps: AppDeps, user: SessionUser, conversationId: string) {
  requireAvailable();
  requireOffice(user);
  const row = load(deps.db, user.companyId, conversationId);
  const messages = many<{ id: string; direction: string; author: string; author_user_id: string | null; body: string; delivery: string; created_at: string; user_name: string | null; original_body: string | null; approver_name: string | null; approved_at: string | null }>(
    deps.db,
    `SELECT m.*, u.name AS user_name, ap.name AS approver_name FROM ai_messages m LEFT JOIN users u ON u.id = m.author_user_id LEFT JOIN users ap ON ap.id = m.approved_by WHERE m.conversation_id = ? ORDER BY m.created_at, m.rowid`,
    row.id,
  );
  const estimate = row.estimate_id
    ? one<{ id: string; number: string; scheduled_start: string | null; job_id: string | null; status: string; booking_hold: string | null; route_note: string | null; assignee_user_id: string | null }>(deps.db, `SELECT id, number, scheduled_start, job_id, status, booking_hold, route_note, assignee_user_id FROM estimates WHERE id = ?`, row.estimate_id)
    : undefined;
  const job = estimate?.job_id ? one<{ id: string; number: string; status: string }>(deps.db, `SELECT id, number, status FROM jobs WHERE id = ?`, estimate.job_id) : undefined;
  const takenBy = row.taken_over_by ? one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, row.taken_over_by) : undefined;
  const summary = presentSummary(deps.db, row);
  const facts = summary.facts;
  return {
    ...summary,
    offeredSlots: parse<Slot[]>(row.offered_slots_json, []),
    takenOverBy: takenBy?.name ?? null,
    estimate: estimate ? { id: estimate.id, number: estimate.number, scheduledStart: estimate.scheduled_start, status: estimate.status, hold: estimate.booking_hold, route: parseRouteNote(estimate.route_note), estimatorId: estimate.assignee_user_id, holdLabel: estimate.scheduled_start ? slotLabel(estimate.scheduled_start, loadCompany(deps.db, user.companyId).timezone || "America/Chicago") : null } : null,
    job: job ? { id: job.id, number: job.number, status: job.status } : null,
    reviewRequestedAt: row.review_requested_at,
    pipeline: [
      ((): { key: string; label: string; done: boolean } => {
        const speed = row.first_response_ms !== null ? ` in ${(row.first_response_ms / 1000).toFixed(1)}s` : "";
        const sent = messages.some((m) => m.author === "ai" && m.delivery !== "discarded" && m.delivery !== "pending_approval");
        const waiting = messages.some((m) => m.author === "ai" && m.delivery === "pending_approval");
        return sent ? { key: "replied", label: `Replied${speed}`, done: true } : { key: "replied", label: waiting ? `Reply drafted${speed}, waiting for approval` : "Replied", done: false };
      })(),
      { key: "qualified", label: "Qualified", done: Boolean(facts.service && facts.sqft && facts.inArea && facts.timeline) },
      { key: "estimate", label: estimate ? (estimate.booking_hold === "pending" ? `Hold ${estimate.number} (confirm)` : `Estimate ${estimate.number}`) : "Estimate booked", done: Boolean(estimate) && estimate?.booking_hold !== "pending" && estimate?.booking_hold !== "declined" },
      { key: "job", label: job ? `Job ${job.number}` : "Job", done: Boolean(job) },
      { key: "complete", label: "Job complete", done: job?.status === "complete" },
      { key: "review", label: "Review request", done: Boolean(row.review_requested_at) },
    ],
    messages: messages.map((message) => ({
      id: message.id,
      direction: message.direction,
      author: message.author,
      authorName: message.author === "ai" ? "AI rep" : message.author === "lead" ? summary.lead?.name ?? "Lead" : message.user_name ?? "Office",
      body: message.body,
      delivery: message.delivery,
      originalBody: message.original_body,
      approvedBy: message.approver_name,
      approvedAt: message.approved_at,
      createdAt: message.created_at,
    })),
    suggestions: simulatorAvailable() && row.status === "active" ? suggestedLeadReplies(row.step) : [],
    simulator: simulatorAvailable(),
  };
}

function suggestedLeadReplies(step: string): string[] {
  switch (step) {
    case "service":
      return ["My garage floor, want the flake look", "Pool deck is cracking", "A restaurant kitchen floor"];
    case "sqft":
      return ["It's a 2-car garage", "About 600 sq ft", "Not sure, maybe 20 x 24"];
    case "location":
      return ["Gulf Breeze 32563", "Pensacola 32503", "Mobile, AL 36602"];
    case "timeline":
      return ["Next couple weeks", "ASAP", "Before Christmas"];
    case "offer":
      return ["1", "The second one", "None of those work", "Can I talk to a person?"];
    default:
      return [];
  }
}

export function aiRepOverview(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  const available = aiFeaturesAvailable();
  const settings = loadAiSettings(deps.db, user.companyId);
  const team = many<{ id: string; name: string; role: string }>(deps.db, `SELECT id, name, role FROM users WHERE company_id = ? AND active = 1 ORDER BY name`, user.companyId);
  const conversations = available ? listConversations(deps, user) : [];
  const responses = conversations.map((item) => item.firstResponseMs).filter((value): value is number => typeof value === "number");
  return {
    available,
    simulator: simulatorAvailable(),
    provider: aiProviderStatus(),
    outbound: ghlDelivery(deps.db, user.companyId) === "direct" ? "live" : ghlDelivery(deps.db, user.companyId),
    settings,
    team: team.map((person) => ({ id: person.id, name: person.name, role: person.role })),
    nextSlots: available ? availableSlots(deps.db, user.companyId, settings, deps.now()) : [],
    holds: available ? pendingHolds(deps.db, user.companyId) : [],
    conversations,
    stats: {
      total: conversations.length,
      active: conversations.filter((item) => item.status === "active").length,
      booked: conversations.filter((item) => item.status === "booked").length,
      pendingConfirmation: conversations.filter((item) => item.status === "pending_confirmation").length,
      pendingDrafts: conversations.reduce((sum, item) => sum + item.pendingDrafts, 0),
      needsOffice: conversations.filter((item) => item.status === "handed_off").length,
      takenOver: conversations.filter((item) => item.status === "taken_over").length,
      avgFirstResponseMs: responses.length ? Math.round(responses.reduce((sum, value) => sum + value, 0) / responses.length) : null,
    },
  };
}

/** Lead id -> AI conversation status, for the lead list and pipeline board. */
export function aiStatusByLead(db: DB, companyId: string): Map<string, { conversationId: string; status: string; label: string }> {
  const map = new Map<string, { conversationId: string; status: string; label: string }>();
  if (!aiFeaturesAvailable()) return map;
  for (const row of many<{ id: string; lead_id: string; status: string }>(db, `SELECT id, lead_id, status FROM ai_conversations WHERE company_id = ? AND lead_id IS NOT NULL`, companyId)) {
    map.set(row.lead_id, { conversationId: row.id, status: row.status, label: STATUS_LABEL[row.status] ?? row.status });
  }
  return map;
}
