import { canDispatch } from "@serviceprolink/shared";
import { many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { estimateLink, recordCustomerSend } from "./office";
import { withStopFooter } from "./compliance";
import { featureOn, requireFeature } from "./features";
import type { AppDeps, SessionUser } from "./types";

const DAY = 86_400_000;

function requireOffice(user: SessionUser): void {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can follow up on unopened estimates.");
}

export function unopenedSettings(db: DB, companyId: string) {
  const row = one<{ unopened_estimate_followup: number | null; unopened_estimate_auto: number | null }>(
    db,
    `SELECT unopened_estimate_followup, unopened_estimate_auto FROM companies WHERE id = ?`,
    companyId,
  );
  return {
    enabled: Boolean(row?.unopened_estimate_followup),
    autoFollowUp: Boolean(row?.unopened_estimate_auto),
  };
}

export function updateUnopenedSettings(db: DB, user: SessionUser, input: Record<string, unknown>) {
  requireOffice(user);
  requireFeature(db, user.companyId, "unopenedEstimateFollowUp");
  const current = unopenedSettings(db, user.companyId);
  const enabled = input.enabled === undefined ? current.enabled : Boolean(input.enabled);
  const autoFollowUp = input.autoFollowUp === undefined ? current.autoFollowUp : Boolean(input.autoFollowUp);
  run(db, `UPDATE companies SET unopened_estimate_followup = ?, unopened_estimate_auto = ? WHERE id = ?`, enabled ? 1 : 0, enabled && autoFollowUp ? 1 : 0, user.companyId);
  return unopenedSettings(db, user.companyId);
}

/** Count a customer opening the public estimate link. Office preview iframes should not call this. */
export function recordEstimateView(deps: AppDeps, token: string): void {
  const row = one<{ id: string; first_viewed_at: string | null; view_count: number | null }>(
    deps.db,
    `SELECT id, first_viewed_at, view_count FROM estimates WHERE public_token = ?`,
    token,
  );
  if (!row) return;
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE estimates SET first_viewed_at = COALESCE(first_viewed_at, ?), last_viewed_at = ?, view_count = COALESCE(view_count, 0) + 1 WHERE id = ?`,
    now,
    now,
    row.id,
  );
}

type UnopenedRow = {
  id: string;
  number: string;
  sent_at: string;
  public_token: string;
  view_count: number | null;
  first_viewed_at: string | null;
  unopened_followup_at: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  email: string | null;
  sms_opted_out: number | null;
  phone_type: string | null;
};

function listUnopened(db: DB, companyId: string, now: Date): UnopenedRow[] {
  const cutoff = new Date(now.getTime() - DAY).toISOString();
  return many<UnopenedRow>(
    db,
    `SELECT e.id, e.number, e.sent_at, e.public_token, e.view_count, e.first_viewed_at, e.unopened_followup_at,
            c.first_name, c.last_name, c.phone, c.email, c.sms_opted_out, c.phone_type
     FROM estimates e JOIN customers c ON c.id = e.customer_id
     WHERE e.company_id = ? AND e.status = 'awaiting_approval' AND e.sent_at IS NOT NULL AND e.sent_at <= ?
       AND COALESCE(e.view_count, 0) = 0 AND e.first_viewed_at IS NULL
     ORDER BY e.sent_at ASC`,
    companyId,
    cutoff,
  );
}

export function unopenedQueue(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  if (!featureOn(deps.db, user.companyId, "unopenedEstimateFollowUp")) {
    return { settings: { enabled: false, autoFollowUp: false }, estimates: [] };
  }
  const settings = unopenedSettings(deps.db, user.companyId);
  const rows = settings.enabled ? listUnopened(deps.db, user.companyId, deps.now()) : [];
  return {
    settings,
    estimates: rows.map((row) => ({
      id: row.id,
      number: row.number,
      customerName: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim(),
      sentAt: row.sent_at,
      viewCount: row.view_count ?? 0,
      firstViewedAt: row.first_viewed_at,
      followUpAt: row.unopened_followup_at,
      phone: row.phone,
      email: row.email,
    })),
  };
}

function reminderBody(deps: AppDeps, companyId: string, row: UnopenedRow): string {
  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, companyId);
  const first = row.first_name?.trim() || "there";
  const link = estimateLink(deps, row.public_token);
  return `Hi ${first}, just checking you received estimate ${row.number} from ${company?.name ?? "SPL Field"}. You can review it here: ${link}`;
}

export async function sendUnopenedFollowUp(deps: AppDeps, user: SessionUser, estimateId: string) {
  requireOffice(user);
  requireFeature(deps.db, user.companyId, "unopenedEstimateFollowUp");
  const settings = unopenedSettings(deps.db, user.companyId);
  if (!settings.enabled) throw new ApiError(409, "FOLLOWUP_OFF", "Turn on unopened estimate follow-up in Settings first.");
  const row = listUnopened(deps.db, user.companyId, deps.now()).find((item) => item.id === estimateId)
    ?? one<UnopenedRow>(
      deps.db,
      `SELECT e.id, e.number, e.sent_at, e.public_token, e.view_count, e.first_viewed_at, e.unopened_followup_at,
              c.first_name, c.last_name, c.phone, c.email, c.sms_opted_out, c.phone_type
       FROM estimates e JOIN customers c ON c.id = e.customer_id
       WHERE e.id = ? AND e.company_id = ?`,
      estimateId,
      user.companyId,
    );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  if ((row.view_count ?? 0) > 0 || row.first_viewed_at) throw new ApiError(409, "ALREADY_VIEWED", "The customer already opened this estimate.");
  const textable = Boolean(row.phone && !row.sms_opted_out && (row.phone_type ?? "mobile") === "mobile");
  const channel = textable ? "text" : row.email ? "email" : null;
  if (!channel) throw new ApiError(400, "NO_CONTACT", "This customer has no mobile number or email for a reminder.");
  const body = reminderBody(deps, user.companyId, row);
  const result = await recordCustomerSend(deps, {
    companyId: user.companyId,
    estimateId: row.id,
    customerId: null,
    channel,
    to: channel === "text" ? row.phone : row.email,
    subject: channel === "email" ? `Estimate ${row.number}` : null,
    body: channel === "text" ? withStopFooter(body) : body,
    html: null,
    attachmentName: null,
    actorId: user.id,
  });
  run(deps.db, `UPDATE estimates SET unopened_followup_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), deps.now().toISOString(), row.id, user.companyId);
  run(
    deps.db,
    `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, 'unopened_followup', ?, ?)`,
    `eact_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    user.companyId,
    row.id,
    user.id,
    `${user.name} sent an unopened-estimate reminder.`,
    deps.now().toISOString(),
  );
  return { ok: true, delivery: result.status, estimateId: row.id };
}

/** Optional automated rule: queue a reminder draft-style send through the outbox. Off until the contractor turns it on. */
export async function runUnopenedAutoFollowUp(deps: AppDeps, companyId: string): Promise<number> {
  if (!featureOn(deps.db, companyId, "unopenedEstimateFollowUp")) return 0;
  const settings = unopenedSettings(deps.db, companyId);
  if (!settings.enabled || !settings.autoFollowUp) return 0;
  const office = one<{ id: string; name: string; role: string; company_id: string }>(
    deps.db,
    `SELECT id, name, role, company_id FROM users WHERE company_id = ? AND role IN ('owner', 'dispatcher') AND active = 1 ORDER BY role = 'owner' DESC LIMIT 1`,
    companyId,
  );
  if (!office) return 0;
  const actor: SessionUser = {
    id: office.id,
    companyId,
    officeId: null,
    name: office.name,
    email: "",
    phone: null,
    role: office.role as SessionUser["role"],
    notes: null,
    crewIds: [],
    mustChangePassword: false,
  };
  let sent = 0;
  for (const row of listUnopened(deps.db, companyId, deps.now())) {
    if (row.unopened_followup_at) continue;
    try {
      await sendUnopenedFollowUp(deps, actor, row.id);
      sent += 1;
    } catch {
      /* skip a single estimate; the rest of the company still runs */
    }
  }
  return sent;
}
