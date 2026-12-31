/**
 * HCP P2 gaps (Dec 8, 2026):
 *  11 estimate templates (save an estimate's options + lines, start a new one from it)
 *  12 add-on estimate on an existing job (customer approves on the normal page; approved lines are appended to the job)
 *  13 photos on the customer's copy (per-photo "show the customer" flag)
 *  16 job tags (+ filter)
 *  17 more than one service address per customer
 * Nothing here sends a message.
 */
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import { createEstimate } from "./office";
import { selectedAddonIds } from "./estimatePricing";
import type { AppDeps, SessionUser } from "./types";

function office(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can do that.");
}

/* ---------- 11: templates ---------- */
type TemplateLine = { kind: string; name: string; qty: number; unit_price: number; unit_cost: number | null; unit: string | null; item_id: string | null; description: string | null; color: string | null; notes: string | null };
type TemplateOption = { name: string; description: string | null; lines: TemplateLine[] };

export function listEstimateTemplates(db: DB, user: SessionUser) {
  office(user);
  return {
    templates: many<{ id: string; name: string; options_json: string; created_at: string }>(db, `SELECT id, name, options_json, created_at FROM estimate_templates WHERE company_id = ? ORDER BY name`, user.companyId).map((row) => {
      const options = JSON.parse(row.options_json) as TemplateOption[];
      return { id: row.id, name: row.name, optionCount: options.length, lineCount: options.reduce((n, o) => n + o.lines.length, 0), optionNames: options.map((o) => o.name), createdAt: row.created_at };
    }),
  };
}

export function saveEstimateTemplate(deps: AppDeps, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  office(user);
  const estimate = one<{ id: string; number: string }>(deps.db, `SELECT id, number FROM estimates WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const name = String(input.name ?? "").trim().slice(0, 80);
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Name the template (for example \"Garage: good / better / best\").");
  const options: TemplateOption[] = many<{ id: string; name: string; description: string | null }>(deps.db, `SELECT id, name, description FROM estimate_options WHERE estimate_id = ? ORDER BY position`, estimate.id).map((option) => ({
    name: option.name,
    description: option.description,
    lines: many<TemplateLine>(deps.db, `SELECT kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, notes FROM estimate_lines WHERE option_id = ? ORDER BY position`, option.id),
  }));
  if (!options.some((option) => option.lines.length)) throw new ApiError(400, "EMPTY", "Add line items before saving a template.");
  const templateId = id("etpl");
  run(deps.db, `INSERT INTO estimate_templates (id, company_id, name, options_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`, templateId, user.companyId, name, JSON.stringify(options), user.id, deps.now().toISOString());
  return { template: listEstimateTemplates(deps.db, user).templates.find((row) => row.id === templateId) };
}

export function deleteEstimateTemplate(db: DB, user: SessionUser, templateId: string) {
  office(user);
  if (!one(db, `SELECT id FROM estimate_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Template not found.");
  run(db, `DELETE FROM estimate_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId);
  return listEstimateTemplates(db, user);
}

/** Replaces the estimate's options with the template's (only while nothing is approved). */
export function applyEstimateTemplate(deps: AppDeps, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  office(user);
  const estimate = one<{ id: string; status: string }>(deps.db, `SELECT id, status FROM estimates WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  if (estimate.status === "customer_approved" || estimate.status === "pro_approved") throw new ApiError(409, "APPROVED", "This estimate is already approved.");
  const template = one<{ options_json: string }>(deps.db, `SELECT options_json FROM estimate_templates WHERE id = ? AND company_id = ?`, String(input.templateId ?? ""), user.companyId);
  if (!template) throw new ApiError(404, "NOT_FOUND", "Template not found.");
  const options = JSON.parse(template.options_json) as TemplateOption[];
  tx(deps.db, () => {
    for (const option of many<{ id: string }>(deps.db, `SELECT id FROM estimate_options WHERE estimate_id = ?`, estimate.id)) run(deps.db, `DELETE FROM estimate_lines WHERE option_id = ? AND company_id = ?`, option.id, user.companyId);
    run(deps.db, `DELETE FROM estimate_options WHERE estimate_id = ? AND company_id = ?`, estimate.id, user.companyId);
    options.forEach((option, index) => {
      const optionId = id("opt");
      run(deps.db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, ?, ?, ?)`, optionId, estimate.id, index + 1, option.name, option.description);
      option.lines.forEach((line, position) => {
        run(
          deps.db,
          `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id("eline"), optionId, position + 1, line.kind, line.name, line.qty, line.unit_price, line.unit_cost ?? 0, line.unit, line.item_id, line.description, line.color, line.notes,
        );
      });
    });
    run(deps.db, `UPDATE estimates SET updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), estimate.id, user.companyId);
  });
  return { ok: true, options: options.length };
}

/* ---------- 12: add-on estimate ---------- */
/** Appends the approved option(s) of an add-on estimate to its job. Called on customer approval and on "Mark won". */
export function appendAddonToJob(db: DB, estimateId: string, optionIds: string[], now: string): string | null {
  const row = one<{ addon_job_id: string | null; job_id: string | null; company_id: string; number: string }>(db, `SELECT addon_job_id, job_id, company_id, number FROM estimates WHERE id = ?`, estimateId);
  if (!row?.addon_job_id || row.job_id) return row?.job_id ?? null;
  const job = one<{ id: string }>(db, `SELECT id FROM jobs WHERE id = ? AND company_id = ?`, row.addon_job_id, row.company_id);
  if (!job) return null;
  const ids = optionIds.length ? optionIds : many<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, estimateId).map((o) => o.id);
  let position = one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM job_lines WHERE job_id = ?`, job.id)?.n ?? 0;
  for (const optionId of ids) {
    const selected = new Set(selectedAddonIds(db, estimateId));
    for (const line of many<TemplateLine & { id: string; optional?: number | null }>(db, `SELECT id, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, notes, optional FROM estimate_lines WHERE option_id = ? ORDER BY position`, optionId)) {
      if (line.optional && !selected.has(line.id)) continue;
      position += 1;
      run(
        db,
        `INSERT INTO job_lines (id, company_id, job_id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id("jline"), row.company_id, job.id, position, line.kind === "material" ? "material" : "service", line.name, line.description, line.color, line.notes ?? `Add-on ${row.number}`, line.unit, line.qty, line.unit_price, line.item_id,
      );
    }
  }
  run(db, `UPDATE estimates SET job_id = ?, pipeline_stage = 'Won Job', updated_at = ? WHERE id = ? AND company_id = ?`, job.id, now, estimateId, row.company_id);
  run(db, `INSERT INTO job_events (id, company_id, job_id, actor_id, type, from_status, to_status, detail, created_at) VALUES (?, ?, ?, NULL, 'addon_approved', NULL, NULL, ?, ?)`, id("jev"), row.company_id, job.id, `Add-on estimate ${row.number} approved; lines added to this job.`, now);
  return job.id;
}

/* ---------- 13: photos on the customer copy ---------- */
export function setPhotoCustomerVisible(db: DB, user: SessionUser, photoId: string, visible: boolean) {
  office(user);
  const job = one<{ id: string }>(db, `SELECT id FROM photos WHERE id = ? AND company_id = ?`, photoId, user.companyId);
  const est = job ? null : one<{ id: string }>(db, `SELECT id FROM estimate_photos WHERE id = ? AND company_id = ?`, photoId, user.companyId);
  if (!job && !est) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
  run(db, `UPDATE ${job ? "photos" : "estimate_photos"} SET show_customer = ? WHERE id = ? AND company_id = ?`, visible ? 1 : 0, photoId, user.companyId);
  return { id: photoId, showCustomer: visible };
}

/* ---------- 16: job tags ---------- */
export function parseTags(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const seen = new Set<string>();
  return list
    .map((tag) => String(tag).trim().slice(0, 30))
    .filter((tag) => tag && !seen.has(tag.toLowerCase()) && seen.add(tag.toLowerCase()))
    .slice(0, 12);
}
export function jobTags(db: DB, jobId: string): string[] {
  const row = one<{ tags_json: string | null }>(db, `SELECT tags_json FROM jobs WHERE id = ?`, jobId);
  try {
    return row?.tags_json ? (JSON.parse(row.tags_json) as string[]) : [];
  } catch {
    return [];
  }
}
export function setJobTags(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  office(user);
  assertJobAccess(deps.db, user, jobId);
  const tags = parseTags(input.tags);
  run(deps.db, `UPDATE jobs SET tags_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(tags), deps.now().toISOString(), jobId, user.companyId);
  return { tags };
}
export function companyJobTags(db: DB, user: SessionUser): { tags: string[] } {
  const all = new Map<string, string>();
  for (const row of many<{ tags_json: string }>(db, `SELECT tags_json FROM jobs WHERE company_id = ? AND tags_json IS NOT NULL AND tags_json <> '[]'`, user.companyId)) {
    try {
      for (const tag of JSON.parse(row.tags_json) as string[]) if (!all.has(tag.toLowerCase())) all.set(tag.toLowerCase(), tag);
    } catch {
      // skip bad rows
    }
  }
  return { tags: [...all.values()].sort((a, b) => a.localeCompare(b)) };
}

/* ---------- 17: more service addresses ---------- */
type AddressRow = { id: string; label: string | null; address1: string; city: string | null; state: string | null; postal_code: string | null; is_billing: number };
function presentAddress(row: AddressRow) {
  return { id: row.id, label: row.label, address1: row.address1, city: row.city, state: row.state, postalCode: row.postal_code, billing: row.is_billing === 1 };
}
function ownCustomer(db: DB, user: SessionUser, customerId: string) {
  const row = one<{ id: string; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(db, `SELECT id, address1, city, state, postal_code FROM customers WHERE id = ? AND company_id = ?`, customerId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  return row;
}
export function listCustomerAddresses(db: DB, user: SessionUser, customerId: string) {
  const customer = ownCustomer(db, user, customerId);
  const extra = many<AddressRow>(db, `SELECT * FROM customer_addresses WHERE customer_id = ? AND company_id = ? ORDER BY created_at`, customerId, user.companyId).map(presentAddress);
  const main = customer.address1 ? [{ id: "main", label: "Main", address1: customer.address1, city: customer.city, state: customer.state, postalCode: customer.postal_code, billing: !extra.some((a) => a.billing) }] : [];
  return { addresses: [...main, ...extra] };
}
export function addCustomerAddress(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  office(user);
  ownCustomer(deps.db, user, customerId);
  const address1 = String(input.address1 ?? "").trim().slice(0, 160);
  if (!address1) throw new ApiError(400, "ADDRESS_REQUIRED", "Enter the street address.");
  const count = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM customer_addresses WHERE customer_id = ?`, customerId)?.n ?? 0;
  if (count >= 25) throw new ApiError(400, "TOO_MANY", "Up to 25 extra addresses per customer.");
  const billing = Boolean(input.billing);
  if (billing) run(deps.db, `UPDATE customer_addresses SET is_billing = 0 WHERE customer_id = ? AND company_id = ?`, customerId, user.companyId);
  run(
    deps.db,
    `INSERT INTO customer_addresses (id, company_id, customer_id, label, address1, city, state, postal_code, is_billing, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("cadr"), user.companyId, customerId, String(input.label ?? "").trim().slice(0, 40) || null, address1,
    String(input.city ?? "").trim().slice(0, 80) || null, String(input.state ?? "").trim().slice(0, 20) || null, String(input.postalCode ?? "").trim().slice(0, 10) || null, billing ? 1 : 0, deps.now().toISOString(),
  );
  return listCustomerAddresses(deps.db, user, customerId);
}
export function deleteCustomerAddress(db: DB, user: SessionUser, customerId: string, addressId: string) {
  office(user);
  ownCustomer(db, user, customerId);
  if (!one(db, `SELECT id FROM customer_addresses WHERE id = ? AND customer_id = ? AND company_id = ?`, addressId, customerId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Address not found.");
  run(db, `DELETE FROM customer_addresses WHERE id = ? AND customer_id = ? AND company_id = ?`, addressId, customerId, user.companyId);
  return listCustomerAddresses(db, user, customerId);
}
/** Point a job at one of the customer's addresses (the job keeps its own copy, like today). */
export function useAddressOnJob(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  office(user);
  const job = assertJobAccess(deps.db, user, jobId) as { id: string; customer_id: string };
  const picked = listCustomerAddresses(deps.db, user, job.customer_id).addresses.find((a) => a.id === String(input.addressId ?? ""));
  if (!picked) throw new ApiError(404, "NOT_FOUND", "Address not found.");
  run(deps.db, `UPDATE jobs SET address1 = ?, city = ?, state = ?, postal_code = ?, updated_at = ? WHERE id = ? AND company_id = ?`, picked.address1, picked.city, picked.state, picked.postalCode, deps.now().toISOString(), job.id, user.companyId);
  return { address: picked };
}

/** Gap 12: new estimate for this job's customer that, once approved (online or "Mark won"), adds its lines to this same job. */
export function createAddonEstimate(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  office(user);
  const job = assertJobAccess(deps.db, user, jobId) as { id: string; customer_id: string; number: string; address1?: string | null };
  const customer = one<{ first_name: string; last_name: string }>(deps.db, `SELECT first_name, last_name FROM customers WHERE id = ?`, job.customer_id);
  const created = createEstimate(deps, user, { customerId: job.customer_id, firstName: customer?.first_name, lastName: customer?.last_name, summary: String(input.summary ?? "").trim() || `Add-on to job ${job.number}`, leadSource: "Office" }) as { estimate: { id: string } } | { id: string };
  const estimateId = "estimate" in created ? created.estimate.id : created.id;
  run(deps.db, `UPDATE estimates SET addon_job_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, job.id, deps.now().toISOString(), estimateId, user.companyId);
  run(deps.db, `INSERT INTO job_events (id, company_id, job_id, actor_id, type, from_status, to_status, detail, created_at) VALUES (?, ?, ?, ?, 'addon_started', NULL, NULL, ?, ?)`, id("jev"), user.companyId, job.id, user.id, "Add-on estimate started. Nothing was sent to the customer.", deps.now().toISOString());
  return { estimateId };
}

/** Gap 13: photos the office marked "show customer" for the public estimate page. */
export function customerPhotosForEstimate(db: DB, estimateId: string): { id: string; caption: string | null }[] {
  return many<{ id: string; caption: string | null }>(db, `SELECT id, caption FROM estimate_photos WHERE estimate_id = ? AND show_customer = 1 AND category <> 'issue' ORDER BY created_at LIMIT 12`, estimateId);
}
