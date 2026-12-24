import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { AFTER_PHOTO_REVIEW_NOTE, draftMarketingPosts, photoCompleteness, reviewPhotoNote } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import { listJobLines } from "./jobs";
import { loadCompany, presentCompany, recordCustomerSend } from "./office";
import { reviewUrlFor } from "./marketing";
import { sendJobMessage } from "./messages";
import { buildBeforeAfterPng, buildBeforeAfterSvg, decodeImage } from "./collage";
import { featureOn } from "./features";
import type { AppDeps, JobRow, SessionUser } from "./types";

type PhotoRow = { id: string; category: string; storage_path: string; content_type: string; company_id: string; job_id: string };

function jobPhotos(db: DB, companyId: string, jobId: string): PhotoRow[] {
  return many<PhotoRow>(db, `SELECT id, category, storage_path, content_type, company_id, job_id FROM photos WHERE job_id = ? AND company_id = ? ORDER BY created_at`, jobId, companyId);
}

function factsFor(db: DB, job: JobRow, companyName: string) {
  const lines = listJobLines(db, job.id);
  return {
    companyName,
    city: job.city,
    areaType: job.area_type,
    serviceType: (job as { service_type?: string | null }).service_type ?? null,
    title: job.title,
    color: job.color,
    lineColors: lines.map((line) => line.color ?? null),
  };
}

function presentAsset(row: { id: string; kind: string; before_photo_id: string | null; after_photo_id: string | null; content_type: string; created_at: string }) {
  return {
    id: row.id,
    kind: row.kind,
    beforePhotoId: row.before_photo_id,
    afterPhotoId: row.after_photo_id,
    contentType: row.content_type,
    createdAt: row.created_at,
  };
}

function latestCollage(db: DB, companyId: string, jobId: string) {
  return one<{ id: string; kind: string; before_photo_id: string | null; after_photo_id: string | null; content_type: string; created_at: string; storage_path: string }>(
    db,
    `SELECT id, kind, before_photo_id, after_photo_id, content_type, created_at, storage_path FROM job_marketing_assets WHERE company_id = ? AND job_id = ? AND kind = 'collage' ORDER BY created_at DESC LIMIT 1`,
    companyId,
    jobId,
  );
}

function loadPosts(db: DB, companyId: string, jobId: string) {
  return many<{ id: string; channel: string; body: string; collage_id: string | null; updated_at: string }>(
    db,
    `SELECT id, channel, body, collage_id, updated_at FROM job_marketing_posts WHERE company_id = ? AND job_id = ?`,
    companyId,
    jobId,
  );
}

export function companyPhotoRelease(db: DB, companyId: string): boolean {
  return Boolean(one<{ estimate_photo_release: number | null }>(db, `SELECT estimate_photo_release FROM companies WHERE id = ?`, companyId)?.estimate_photo_release);
}

export function jobPhotoMarketingConsent(db: DB, job: { id: string; company_id: string; photo_marketing_consent?: number | null }): boolean {
  const stored = job.photo_marketing_consent ?? one<{ photo_marketing_consent: number | null }>(db, `SELECT photo_marketing_consent FROM jobs WHERE id = ? AND company_id = ?`, job.id, job.company_id)?.photo_marketing_consent;
  if (stored === 0 || stored === 1) return stored === 1;
  return companyPhotoRelease(db, job.company_id);
}

export function cleanAfterPhoto(db: DB, companyId: string, jobId: string): PhotoRow | null {
  return one<PhotoRow>(
    db,
    `SELECT id, category, storage_path, content_type, company_id, job_id FROM photos WHERE job_id = ? AND company_id = ? AND category = 'after' ORDER BY created_at DESC LIMIT 1`,
    jobId,
    companyId,
  ) ?? null;
}

function ensureAfterPhotoToken(db: DB, job: JobRow): string {
  const existing = one<{ after_photo_share_token: string | null }>(db, `SELECT after_photo_share_token FROM jobs WHERE id = ? AND company_id = ?`, job.id, job.company_id)?.after_photo_share_token;
  if (existing) return existing;
  const token = randomBytes(18).toString("hex");
  run(db, `UPDATE jobs SET after_photo_share_token = ? WHERE id = ? AND company_id = ?`, token, job.id, job.company_id);
  return token;
}

export function afterPhotoOffer(deps: AppDeps, job: JobRow) {
  if (!jobPhotoMarketingConsent(deps.db, job)) return null;
  const photo = cleanAfterPhoto(deps.db, job.company_id, job.id);
  if (!photo) return null;
  const token = ensureAfterPhotoToken(deps.db, job);
  const base = (deps.publicApiUrl ?? "").replace(/\/$/, "");
  return {
    photoId: photo.id,
    contentType: photo.content_type,
    viewUrl: `${base}/public/after-photos/${token}`,
    downloadUrl: `${base}/public/after-photos/${token}?download=1`,
    note: AFTER_PHOTO_REVIEW_NOTE,
  };
}

export function readPublicAfterPhoto(db: DB, token: string): { path: string; contentType: string; companyId: string } | null {
  const job = one<{ id: string; company_id: string; photo_marketing_consent: number | null }>(db, `SELECT id, company_id, photo_marketing_consent FROM jobs WHERE after_photo_share_token = ?`, token);
  if (!job || !jobPhotoMarketingConsent(db, job)) return null;
  const photo = cleanAfterPhoto(db, job.company_id, job.id);
  if (!photo) return null;
  return { path: photo.storage_path, contentType: photo.content_type, companyId: job.company_id };
}

export function setJobPhotoMarketingConsent(deps: AppDeps, user: SessionUser, jobId: string, consent: unknown) {
  const job = assertJobAccess(deps.db, user, jobId);
  const next = consent === true || consent === "true" || consent === 1 ? 1 : 0;
  run(deps.db, `UPDATE jobs SET photo_marketing_consent = ?, updated_at = ? WHERE id = ? AND company_id = ?`, next, deps.now().toISOString(), job.id, user.companyId);
  return jobMarketingOverview(deps, user, job.id);
}

export function jobMarketingOverview(deps: AppDeps, user: SessionUser, jobId: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  const company = presentCompany(deps.db, loadCompany(deps.db, user.companyId));
  const photos = jobPhotos(deps.db, user.companyId, job.id);
  const completeness = photoCompleteness(photos.map((photo) => photo.category));
  const collage = latestCollage(deps.db, user.companyId, job.id);
  const posts = loadPosts(deps.db, user.companyId, job.id);
  const google = posts.find((post) => post.channel === "google_business");
  const facebook = posts.find((post) => post.channel === "facebook");
  const review = reviewRequestState(deps, user, job);
  const consent = jobPhotoMarketingConsent(deps.db, job);
  const afterPhoto = consent ? cleanAfterPhoto(deps.db, user.companyId, job.id) : null;
  return {
    jobId: job.id,
    status: job.status,
    photoChecklist: completeness,
    photoMarketingConsent: consent,
    companyPhotoReleaseDefault: companyPhotoRelease(deps.db, user.companyId),
    photos: photos.map((photo) => ({ id: photo.id, category: photo.category })),
    afterPhoto: afterPhoto ? { id: afterPhoto.id, contentType: afterPhoto.content_type } : null,
    collage: collage ? presentAsset(collage) : null,
    posts: {
      google: google ? { id: google.id, channel: "google_business", body: google.body, updatedAt: google.updated_at, photo: afterPhoto ? { id: afterPhoto.id, kind: "clean_after" } : null, policy: "Google Business Profile photos must be a clean job photo with no borders, collage, or text overlay." } : null,
      facebook: facebook ? { id: facebook.id, channel: "facebook", body: facebook.body, updatedAt: facebook.updated_at, photo: collage ? { id: collage.id, kind: "collage" } : null } : null,
    },
    review,
    companyName: company.name,
  };
}

export function generateJobMarketingDrafts(deps: AppDeps, user: SessionUser, jobId: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  const company = loadCompany(deps.db, user.companyId);
  const drafts = draftMarketingPosts(factsFor(deps.db, job, company.name));
  const collage = latestCollage(deps.db, user.companyId, job.id);
  const now = deps.now().toISOString();
  upsertPost(deps.db, user.companyId, job.id, "google_business", drafts.google, collage?.id ?? null, now);
  upsertPost(deps.db, user.companyId, job.id, "facebook", drafts.facebook, collage?.id ?? null, now);
  return jobMarketingOverview(deps, user, job.id);
}

function upsertPost(db: DB, companyId: string, jobId: string, channel: string, body: string, collageId: string | null, now: string) {
  const existing = one<{ id: string }>(db, `SELECT id FROM job_marketing_posts WHERE company_id = ? AND job_id = ? AND channel = ?`, companyId, jobId, channel);
  if (existing) {
    run(db, `UPDATE job_marketing_posts SET body = ?, collage_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, body, collageId, now, existing.id, companyId);
    return;
  }
  run(
    db,
    `INSERT INTO job_marketing_posts (id, company_id, job_id, channel, body, collage_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id("mpost"),
    companyId,
    jobId,
    channel,
    body,
    collageId,
    now,
    now,
  );
}

export function buildJobCollage(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  const job = assertJobAccess(deps.db, user, jobId);
  const photos = jobPhotos(deps.db, user.companyId, job.id);
  const beforeId = String(input.beforePhotoId ?? photos.find((photo) => photo.category === "before")?.id ?? "");
  const afterId = String(input.afterPhotoId ?? photos.find((photo) => photo.category === "after")?.id ?? "");
  const before = photos.find((photo) => photo.id === beforeId);
  const after = photos.find((photo) => photo.id === afterId);
  if (!before || !after) throw new ApiError(400, "PHOTOS_REQUIRED", "Pick a Before photo and an After photo from this job.");
  if (before.company_id !== user.companyId || after.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
  const company = loadCompany(deps.db, user.companyId);
  const beforeBytes = readFileSync(before.storage_path);
  const afterBytes = readFileSync(after.storage_path);
  const beforeImg = decodeImage(beforeBytes, before.content_type);
  const afterImg = decodeImage(afterBytes, after.content_type);
  const assetId = id("collage");
  const dir = path.join(deps.uploadDir, user.companyId, job.id, "marketing");
  mkdirSync(dir, { recursive: true });
  let storagePath: string;
  let contentType: string;
  if (beforeImg && afterImg) {
    const png = buildBeforeAfterPng({ before: beforeImg, after: afterImg, companyName: company.name, logoDataUrl: company.logo_data_url });
    storagePath = path.join(dir, `${assetId}.png`);
    writeFileSync(storagePath, png);
    contentType = "image/png";
  } else {
    const svg = buildBeforeAfterSvg({
      beforeDataUrl: `data:${before.content_type};base64,${beforeBytes.toString("base64")}`,
      afterDataUrl: `data:${after.content_type};base64,${afterBytes.toString("base64")}`,
      companyName: company.name,
      logoDataUrl: company.logo_data_url,
    });
    storagePath = path.join(dir, `${assetId}.svg`);
    writeFileSync(storagePath, svg);
    contentType = "image/svg+xml";
  }
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO job_marketing_assets (id, company_id, job_id, kind, before_photo_id, after_photo_id, storage_path, content_type, created_by, created_at)
     VALUES (?, ?, ?, 'collage', ?, ?, ?, ?, ?, ?)`,
    assetId,
    user.companyId,
    job.id,
    before.id,
    after.id,
    storagePath,
    contentType,
    user.id,
    now,
  );
  return { collage: presentAsset({ id: assetId, kind: "collage", before_photo_id: before.id, after_photo_id: after.id, content_type: contentType, created_at: now }), marketing: jobMarketingOverview(deps, user, job.id) };
}

export function readJobCollage(deps: AppDeps, user: SessionUser, jobId: string, collageId: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  const row = one<{ storage_path: string; content_type: string }>(
    deps.db,
    `SELECT storage_path, content_type FROM job_marketing_assets WHERE id = ? AND job_id = ? AND company_id = ?`,
    collageId,
    job.id,
    user.companyId,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Before/After graphic not found.");
  return { path: row.storage_path, contentType: row.content_type, bytes: readFileSync(row.storage_path) };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function buildReviewRequestCopy(deps: AppDeps, job: JobRow, firstName: string) {
  const company = presentCompany(deps.db, loadCompany(deps.db, job.company_id));
  const reviewUrl = reviewUrlFor(company);
  const textTemplate = one<{ body: string }>(
    deps.db,
    `SELECT body FROM notification_settings WHERE company_id = ? AND key = 'review_request' AND channel = 'text' LIMIT 1`,
    job.company_id,
  );
  const emailTemplate = one<{ body: string; subject: string | null }>(
    deps.db,
    `SELECT body, subject FROM notification_settings WHERE company_id = ? AND key = 'review_request' AND channel = 'email' LIMIT 1`,
    job.company_id,
  );
  const fill = (raw: string) => raw.replace(/\{Company Name\}/g, company.name).replace(/\{Customer First Name\}/g, firstName || "there");
  const textBase = fill(textTemplate?.body ?? "Thanks for choosing {Company Name}. If you have a minute, tell us how the floor turned out.");
  const emailBase = fill(emailTemplate?.body ?? textBase);
  const withReview = (body: string) => (reviewUrl && !body.includes(reviewUrl) ? `${body}\n${reviewUrl}` : body);
  const photo = afterPhotoOffer(deps, job);
  const smsBody = photo ? `${withReview(textBase)}\n${reviewPhotoNote(photo.downloadUrl)}` : withReview(textBase);
  const emailBody = photo ? `${withReview(emailBase)}\n\n${reviewPhotoNote(photo.downloadUrl)}` : withReview(emailBase);
  const emailHtml = photo
    ? `<div style="font-family:Arial,sans-serif;color:#1c2430;line-height:1.5"><p>${escapeHtml(withReview(emailBase)).replace(/\n/g, "<br>")}</p><p>${escapeHtml(AFTER_PHOTO_REVIEW_NOTE)}</p><p><img src="${escapeHtml(photo.viewUrl)}" alt="Finished floor" style="max-width:100%;height:auto;border:0"></p><p><a href="${escapeHtml(photo.downloadUrl)}">Save the finished floor photo</a></p></div>`
    : `<p>${escapeHtml(withReview(emailBase)).replace(/\n/g, "<br>")}</p>`;
  return {
    reviewUrl,
    companyName: company.name,
    smsBody,
    emailBody,
    emailHtml,
    emailSubject: emailTemplate?.subject || `How did the floor turn out?`,
    afterPhoto: photo,
  };
}

function reviewBody(deps: AppDeps, job: JobRow, firstName: string) {
  const copy = buildReviewRequestCopy(deps, job, firstName);
  return { body: copy.smsBody, reviewUrl: copy.reviewUrl, companyName: copy.companyName, copy };
}

export function reviewRequestState(deps: AppDeps, user: SessionUser, job?: JobRow) {
  const row = job ?? null;
  if (!row) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  const customer = one<{ first_name: string; last_name: string; phone: string | null; email: string | null; sms_opted_out: number }>(
    deps.db,
    `SELECT first_name, last_name, phone, email, sms_opted_out FROM customers WHERE id = ? AND company_id = ?`,
    row.customer_id,
    user.companyId,
  );
  const requestedAt = one<{ review_requested_at: string | null }>(deps.db, `SELECT review_requested_at FROM jobs WHERE id = ? AND company_id = ?`, row.id, user.companyId)?.review_requested_at ?? null;
  const drafted = reviewBody(deps, row, customer?.first_name ?? "there");
  const channel = customer?.phone && !customer.sms_opted_out ? "text" : customer?.email ? "email" : null;
  return {
    requestedAt,
    alreadyRequested: Boolean(requestedAt),
    reviewUrl: drafted.reviewUrl,
    channel,
    to: channel === "text" ? customer?.phone ?? null : customer?.email ?? null,
    sms: { to: customer?.phone ?? null, body: drafted.copy.smsBody },
    email: { to: customer?.email ?? null, subject: drafted.copy.emailSubject, body: drafted.copy.emailBody, html: drafted.copy.emailHtml },
    afterPhoto: drafted.copy.afterPhoto,
    photoMarketingConsent: jobPhotoMarketingConsent(deps.db, row),
    canSend: row.status === "complete" && !requestedAt && Boolean(drafted.reviewUrl) && Boolean(customer?.phone || customer?.email),
    blockedReason: row.status !== "complete"
      ? "Finish the job before asking for a review."
      : requestedAt
        ? "A review request already went out for this job."
        : !drafted.reviewUrl
          ? "Add a Google Review URL in Company Settings first."
          : !(customer?.phone || customer?.email)
            ? "This customer has no phone or email on file. Copy the review link instead."
            : null,
  };
}

export function previewJobReviewRequest(deps: AppDeps, user: SessionUser, jobId: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  return { preview: reviewRequestState(deps, user, job), sent: false, notice: "Preview only. Nothing was sent." };
}

export async function sendJobReviewRequest(deps: AppDeps, user: SessionUser, jobId: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  const state = reviewRequestState(deps, user, job);
  if (state.alreadyRequested) {
    return { preview: state, sent: false, alreadyRequested: true, notice: "A review request already went out for this job. Nothing was sent again." };
  }
  if (job.status !== "complete") throw new ApiError(409, "NOT_COMPLETE", "Finish the job before asking for a review.");
  if (!state.reviewUrl) throw new ApiError(400, "REVIEW_URL_REQUIRED", "Add a Google Review URL in Company Settings first.");
  const stamp = deps.now().toISOString();
  let sms = null;
  let email = null;
  if (state.sms.to) {
    sms = await sendJobMessage(deps, {
      user,
      job,
      body: state.sms.body,
      templateKey: "review_request",
      automated: false,
      dedupeKey: `review_request:${job.id}`,
    });
  }
  if (state.email.to) {
    email = await recordCustomerSend(deps, {
      companyId: user.companyId,
      estimateId: null,
      customerId: job.customer_id,
      channel: "email",
      to: state.email.to,
      subject: state.email.subject,
      body: state.email.body,
      html: state.email.html,
      attachmentName: state.afterPhoto ? "finished-floor.jpg" : null,
      actorId: user.id,
    });
  }
  run(deps.db, `UPDATE jobs SET review_requested_at = ? WHERE id = ? AND company_id = ? AND review_requested_at IS NULL`, stamp, job.id, user.companyId);
  const next = reviewRequestState(deps, user, job);
  const outboundOff = process.env.GHL_ALLOW_OUTBOUND !== "1" && deps.ghl.mode !== "live";
  const delivered = sms?.status === "sent" || sms?.status === "queued" || email?.status === "sent";
  return {
    preview: next,
    sms,
    email,
    sent: delivered,
    alreadyRequested: false,
    notice: delivered
      ? "Review request sent."
      : outboundOff || sms?.status === "blocked" || sms?.status === "skipped" || email?.status === "blocked"
        ? "Saved. Outbound messaging is off or this customer can't get a text, so nothing reached them. Copy the review link if you want to send it yourself."
        : "Review request recorded. Copy the review link if the text did not go out.",
  };
}

export function generateDraftsAfterComplete(deps: AppDeps, user: SessionUser, jobId: string) {
  if (!featureOn(deps.db, user.companyId, "beforeAfterMarketing")) return;
  try {
    generateJobMarketingDrafts(deps, user, jobId);
  } catch {
    /* Drafts are optional. Finishing the job still succeeds. */
  }
}
