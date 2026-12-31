import { id, many, one, run, type DB } from "../db";
import { requireDispatch } from "./access";
import { presentBookingChannel } from "./bookingChannel";
import { ApiError } from "./errors";
import { hasPermission, loadCompany, presentCompany } from "./office";
import { listSources } from "./leads";
import type { AppDeps, SessionUser } from "./types";

/** Public Fortress review page. Used when the company is Fortress or has not set another https link. */
export const FORTRESS_REVIEW_URL = "https://reviewfortress.com";

export function requireMarketingAccess(user: SessionUser): void {
  requireDispatch(user);
}

function publicBookingUrl(deps: AppDeps): string {
  return `${(deps.publicWebUrl ?? "").replace(/\/$/, "")}/booking`;
}


function isFortressCompany(name: string, slug: string): boolean {
  return `${name} ${slug}`.toLowerCase().includes("fortress");
}

export function reviewUrlFor(company: { name: string; slug: string; reviewUrl?: string | null }): string {
  const saved = (company.reviewUrl ?? "").trim();
  if (saved) return saved;
  if (isFortressCompany(company.name, company.slug)) return FORTRESS_REVIEW_URL;
  return "";
}

type CampaignRow = {
  id: string;
  name: string;
  channel: string;
  subject: string | null;
  body: string;
  audience: string | null;
  status: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

function presentCampaign(row: CampaignRow) {
  return {
    id: row.id,
    name: row.name,
    channel: row.channel === "email" ? "email" : "text",
    subject: row.subject,
    body: row.body,
    audience: row.audience,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sendable: false,
    sendBlockedReason: "Campaigns are saved as drafts and need approval before anything is sent. Nothing is sent from the app.",
  };
}

function loadCampaign(db: DB, companyId: string, campaignId: string): CampaignRow {
  const row = one<CampaignRow>(db, `SELECT * FROM marketing_campaigns WHERE id = ? AND company_id = ?`, campaignId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Campaign not found.");
  return row;
}

export function marketingOverview(deps: AppDeps, user: SessionUser) {
  requireMarketingAccess(user);
  const company = presentCompany(deps.db, loadCompany(deps.db, user.companyId));
  const reviews = listReviewJobs(deps.db, user);
  const campaigns = listCampaigns(deps.db, user);
  const booking = presentBookingChannel(deps.db, user, deps.now());
  const sources = listSources(deps.db, user.companyId, false);
  return {
    reviews: {
      reviewUrl: reviewUrlFor(company),
      fortressReviewUrl: FORTRESS_REVIEW_URL,
      pendingCount: reviews.jobs.filter((item) => !item.requestedAt).length,
      sentCount: reviews.jobs.filter((item) => item.requestedAt).length,
      autoRequest: reviews.autoRequest,
    },
    campaigns: {
      draftCount: campaigns.filter((item) => item.status === "draft").length,
      awaitingApprovalCount: campaigns.filter((item) => item.status === "awaiting_approval").length,
    },
    booking: {
      preferenceEnabled: booking.channel.preferenceEnabled,
      providerStatus: booking.channel.providerStatus,
      canActivate: booking.channel.canActivate,
      activationBlockedReason: booking.channel.activationBlockedReason,
    },
    website: {
      url: company.website,
      status: company.website ? "listed" : "missing",
      bookingUrl: publicBookingUrl(deps),
    },
    leadSources: { count: sources.length },
  };
}

export function listReviewJobs(db: DB, user: SessionUser) {
  requireMarketingAccess(user);
  const company = presentCompany(db, loadCompany(db, user.companyId));
  const auto = one<{ review_after_complete: number }>(db, `SELECT review_after_complete FROM ai_rep_settings WHERE company_id = ?`, user.companyId);
  const template = one<{ body: string; enabled: number }>(
    db,
    `SELECT body, enabled FROM notification_settings WHERE company_id = ? AND key = 'review_request' AND channel = 'text' LIMIT 1`,
    user.companyId,
  );
  const showContact = hasPermission(db, user, "see_contact");
  const jobs = many<{
    id: string;
    number: string;
    completed_at: string | null;
    review_requested_at: string | null;
    first_name: string;
    last_name: string;
    phone: string | null;
    email: string | null;
  }>(
    db,
    `SELECT j.id, j.number, j.completed_at, j.review_requested_at, c.first_name, c.last_name, c.phone, c.email
       FROM jobs j JOIN customers c ON c.id = j.customer_id
      WHERE j.company_id = ? AND j.status = 'complete'
      ORDER BY j.completed_at DESC, j.number DESC
      LIMIT 100`,
    user.companyId,
  ).map((row) => ({
    jobId: row.id,
    jobNumber: row.number,
    completedAt: row.completed_at,
    requestedAt: row.review_requested_at,
    customer: {
      firstName: row.first_name,
      lastName: row.last_name,
      phone: showContact ? row.phone : null,
      email: showContact ? row.email : null,
    },
  }));
  return {
    reviewUrl: reviewUrlFor(company),
    fortressReviewUrl: FORTRESS_REVIEW_URL,
    autoRequest: Boolean(auto?.review_after_complete),
    autoRequestAvailable: Boolean(auto),
    template: template?.body ?? "Thanks for choosing {Company Name}. If you have a minute, tell us how the floor turned out.",
    templateEnabled: template ? Boolean(template.enabled) : true,
    jobs,
    outbound: process.env.GHL_ALLOW_OUTBOUND === "1" ? "open" : "blocked",
    notice:
      "The job-complete text can include your review link. Automatic review requests go to the outbox and only go out when outbound messaging is on. This screen does not send a text or email.",
  };
}

export function previewReviewRequest(db: DB, user: SessionUser, jobId: string) {
  requireMarketingAccess(user);
  const data = listReviewJobs(db, user);
  const job = data.jobs.find((item) => item.jobId === jobId);
  if (!job) throw new ApiError(404, "NOT_FOUND", "That completed job wasn't found.");
  const company = presentCompany(db, loadCompany(db, user.companyId));
  const body = data.template
    .replace(/\{Company Name\}/g, company.name)
    .replace(/\{Customer First Name\}/g, job.customer.firstName || "there");
  const withLink = body.includes(data.reviewUrl) ? body : `${body}\n${data.reviewUrl}`;
  return {
    jobId: job.jobId,
    to: job.customer.phone || job.customer.email,
    body: withLink,
    reviewUrl: data.reviewUrl,
    alreadyRequested: Boolean(job.requestedAt),
    sent: false,
    notice: "Preview only. Nothing was sent.",
  };
}

export function setReviewAutoRequest(db: DB, user: SessionUser, enabled: boolean, now: Date) {
  requireMarketingAccess(user);
  const row = one<{ review_after_complete: number }>(db, `SELECT review_after_complete FROM ai_rep_settings WHERE company_id = ?`, user.companyId);
  if (!row) throw new ApiError(409, "UNAVAILABLE", "Automatic review requests aren't set up for this company yet.");
  run(
    db,
    `UPDATE ai_rep_settings SET review_after_complete = ?, review_since = CASE WHEN ? = 1 AND review_after_complete = 0 THEN ? ELSE review_since END, updated_at = ? WHERE company_id = ?`,
    enabled ? 1 : 0,
    enabled ? 1 : 0,
    now.toISOString(),
    now.toISOString(),
    user.companyId,
  );
  return listReviewJobs(db, user);
}

export function listCampaigns(db: DB, user: SessionUser) {
  requireMarketingAccess(user);
  return many<CampaignRow>(
    db,
    `SELECT * FROM marketing_campaigns WHERE company_id = ? ORDER BY updated_at DESC LIMIT 100`,
    user.companyId,
  ).map(presentCampaign);
}

function cleanChannel(value: unknown): "email" | "text" {
  const channel = String(value ?? "text");
  if (channel !== "email" && channel !== "text") throw new ApiError(400, "BAD_CHANNEL", "Choose email or text.");
  return channel;
}

function cleanCampaignInput(input: Record<string, unknown>, existing?: CampaignRow) {
  const name = String(input.name ?? existing?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Give the campaign a name.");
  const channel = input.channel !== undefined || !existing ? cleanChannel(input.channel ?? "text") : existing.channel === "email" ? "email" : "text";
  const body = String(input.body ?? existing?.body ?? "").trim();
  if (!body) throw new ApiError(400, "BODY_REQUIRED", "Write the message before saving.");
  if (body.length > 5000) throw new ApiError(400, "TOO_LONG", "Keep the message under 5,000 characters.");
  const subject = channel === "email" ? String(input.subject ?? existing?.subject ?? "").trim().slice(0, 160) || name : null;
  const audience = String(input.audience ?? existing?.audience ?? "").trim().slice(0, 500) || null;
  return { name, channel, subject, body, audience };
}

export function createCampaign(db: DB, user: SessionUser, input: Record<string, unknown>, now: Date) {
  requireMarketingAccess(user);
  const data = cleanCampaignInput(input);
  const stamp = now.toISOString();
  const campaignId = id("camp");
  run(
    db,
    `INSERT INTO marketing_campaigns (id, company_id, name, channel, subject, body, audience, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
    campaignId,
    user.companyId,
    data.name,
    data.channel,
    data.subject,
    data.body,
    data.audience,
    user.id,
    stamp,
    stamp,
  );
  return presentCampaign(loadCampaign(db, user.companyId, campaignId));
}

export function updateCampaign(db: DB, user: SessionUser, campaignId: string, input: Record<string, unknown>, now: Date) {
  requireMarketingAccess(user);
  const existing = loadCampaign(db, user.companyId, campaignId);
  const data = cleanCampaignInput(input, existing);
  run(
    db,
    `UPDATE marketing_campaigns SET name = ?, channel = ?, subject = ?, body = ?, audience = ?, status = 'draft', updated_at = ? WHERE id = ? AND company_id = ?`,
    data.name,
    data.channel,
    data.subject,
    data.body,
    data.audience,
    now.toISOString(),
    existing.id, user.companyId,
  );
  return presentCampaign(loadCampaign(db, user.companyId, existing.id));
}

export function submitCampaignForApproval(db: DB, user: SessionUser, campaignId: string, now: Date) {
  requireMarketingAccess(user);
  const existing = loadCampaign(db, user.companyId, campaignId);
  if (!existing.body.trim()) throw new ApiError(400, "BODY_REQUIRED", "Write the message before asking for approval.");
  run(db, `UPDATE marketing_campaigns SET status = 'awaiting_approval', updated_at = ? WHERE id = ? AND company_id = ?`, now.toISOString(), existing.id, user.companyId);
  return {
    campaign: presentCampaign(loadCampaign(db, user.companyId, existing.id)),
    sent: false,
    notice: "Saved. This campaign needs approval before anything is sent. Nothing was sent.",
  };
}

/** Intentionally never sends. Campaigns must stay drafts or awaiting approval. */
export function refuseCampaignSend(_db: DB, user: SessionUser, _campaignId?: string): never {
  requireMarketingAccess(user);
  throw new ApiError(403, "SEND_DISABLED", "Campaigns are saved as drafts and need approval before anything is sent. Nothing was sent.");
}

export function websiteOverview(deps: AppDeps, user: SessionUser) {
  requireMarketingAccess(user);
  const company = presentCompany(deps.db, loadCompany(deps.db, user.companyId));
  const url = company.website;
  return {
    url,
    status: url ? "listed" : "missing",
    bookingUrl: publicBookingUrl(deps),
    notice: url ? "This is the website listed in company settings." : "No website is listed in company settings yet.",
  };
}
