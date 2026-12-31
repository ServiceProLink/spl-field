import { id, many, one, run } from "../db";
import { ApiError } from "./errors";
import { createEstimate } from "./office";
import { createManualJob } from "./jobs";
import { attachLeadMeasurementsToEstimate } from "./measure";
import type { AppDeps, SessionUser } from "./types";

type LeadRow = {
  id: string;
  number: string;
  customer_id: string | null;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  source: string | null;
  notes: string | null;
  status: string;
};

/** Copies the lead's photos onto the new estimate (same stored file, new photo row). */
function copyLeadPhotosToEstimate(deps: AppDeps, user: SessionUser, lead: LeadRow, estimateId: string) {
  const photos = many<{ caption: string | null; storage_path: string; content_type: string; taken_by: string | null; created_at: string }>(
    deps.db,
    `SELECT caption, storage_path, content_type, taken_by, created_at FROM lead_attachments WHERE lead_id = ? ORDER BY created_at`,
    lead.id,
  );
  for (const photo of photos) {
    run(
      deps.db,
      `INSERT INTO estimate_photos (id, company_id, estimate_id, category, caption, storage_path, content_type, taken_by, created_at) VALUES (?, ?, ?, 'site', ?, ?, ?, ?, ?)`,
      id("eph"),
      user.companyId,
      estimateId,
      photo.caption,
      photo.storage_path,
      photo.content_type,
      photo.taken_by,
      photo.created_at,
    );
  }
  return photos.length;
}


/**
 * One tap on a lead: "Convert to estimate" or "Convert to job" (HCP: Copy to Estimate / Copy to Job).
 * The new estimate or job is prefilled with the lead's customer and address, the lead's photos come along,
 * and the lead moves to Won. Nothing is sent to the customer.
 */
export async function convertLead(deps: AppDeps, user: SessionUser, leadId: string, target: "estimate" | "job") {
  const lead = one<LeadRow>(deps.db, `SELECT * FROM leads WHERE id = ? AND company_id = ?`, leadId, user.companyId);
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const customerId = lead.customer_id && one(deps.db, `SELECT id FROM customers WHERE id = ? AND company_id = ?`, lead.customer_id, user.companyId) ? lead.customer_id : undefined;
  const base = {
    customerId,
    firstName: lead.first_name,
    lastName: lead.last_name,
    phone: lead.phone,
    email: lead.email,
    address1: lead.address1,
    city: lead.city,
    state: lead.state,
    postalCode: lead.postal_code,
    leadSource: lead.source,
  };
  const now = deps.now().toISOString();
  if (target === "estimate") {
    const estimate = createEstimate(deps, user, { ...base, summary: lead.notes ?? null }) as { id: string; number: string };
    const photos = copyLeadPhotosToEstimate(deps, user, lead, estimate.id);
    attachLeadMeasurementsToEstimate(deps.db, user.companyId, lead.id, estimate.id);
    run(deps.db, `UPDATE leads SET status = 'Won', archived = 0, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, now, now, lead.id, user.companyId);
    return { target, estimateId: estimate.id, estimateNumber: estimate.number, photosCopied: photos };
  }
  const job = (await createManualJob(deps, user, { ...base, title: lead.notes?.slice(0, 120) || `${lead.first_name} ${lead.last_name}`.trim() || "Job" })) as { id: string; number: string };
  const photos = many<{ caption: string | null; storage_path: string; content_type: string; taken_by: string | null; created_at: string }>(
    deps.db,
    `SELECT caption, storage_path, content_type, taken_by, created_at FROM lead_attachments WHERE lead_id = ? ORDER BY created_at`,
    lead.id,
  );
  for (const photo of photos) {
    run(
      deps.db,
      `INSERT INTO photos (id, company_id, job_id, category, storage_path, content_type, taken_by, created_at) VALUES (?, ?, ?, 'site', ?, ?, ?, ?)`,
      id("pho"),
      user.companyId,
      job.id,
      photo.storage_path,
      photo.content_type,
      photo.taken_by,
      photo.created_at,
    );
  }
  run(deps.db, `UPDATE leads SET status = 'Won', archived = 0, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, now, now, lead.id, user.companyId);
  return { target, jobId: job.id, jobNumber: job.number, photosCopied: photos.length };
}
