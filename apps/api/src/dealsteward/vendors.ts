import { canSeeEveryDeal, INSPECTION_VENDOR_CATEGORIES, VENDOR_CATEGORY_LABEL, isVendorCategory } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";

type VendorRow = {
  id: string;
  company_id: string;
  owner_user_id: string | null;
  company: string;
  contact_name: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  category: string;
  service_area: string | null;
  notes: string | null;
  preferred: number;
  license_number: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function present(row: VendorRow, user: SessionUser) {
  return {
    id: row.id,
    company: row.company,
    contactName: row.contact_name,
    phone: row.phone,
    email: row.email,
    website: row.website,
    category: row.category,
    categoryLabel: VENDOR_CATEGORY_LABEL[row.category as keyof typeof VENDOR_CATEGORY_LABEL] ?? row.category,
    serviceArea: row.service_area,
    notes: row.notes,
    preferred: row.preferred === 1,
    licenseNumber: row.license_number,
    scope: row.owner_user_id ? "personal" : "brokerage",
    canEdit: row.owner_user_id ? row.owner_user_id === user.id : canSeeEveryDeal(user.role),
    createdAt: row.created_at,
  };
}

function visible(db: DB, user: SessionUser, vendorId: string): VendorRow {
  const row = one<VendorRow>(db, `SELECT * FROM deal_vendors WHERE id = ? AND company_id = ? AND (owner_user_id IS NULL OR owner_user_id = ?)`, vendorId, user.companyId, user.id);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Vendor not found.");
  return row;
}

export function listVendors(deps: AppDeps, user: SessionUser) {
  const rows = many<VendorRow>(
    deps.db,
    `SELECT * FROM deal_vendors WHERE company_id = ? AND (owner_user_id IS NULL OR owner_user_id = ?) ORDER BY preferred DESC, company`,
    user.companyId,
    user.id,
  );
  return { vendors: rows.map((row) => present(row, user)) };
}

export function createVendor(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const company = text(body.company);
  const contactName = text(body.contactName) || text(body.name);
  const category = text(body.category);
  if (!company || !contactName) throw new ApiError(400, "BAD_REQUEST", "Company and contact name are required.");
  if (!isVendorCategory(category)) throw new ApiError(400, "BAD_REQUEST", "Choose a vendor category.");
  const brokerage = canSeeEveryDeal(user.role) && body.personal !== true;
  const now = deps.now().toISOString();
  const vendorId = id("vnd");
  run(
    deps.db,
    `INSERT INTO deal_vendors (
      id, company_id, owner_user_id, company, contact_name, phone, email, website, category, service_area, notes, preferred, license_number, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    vendorId,
    user.companyId,
    brokerage ? null : user.id,
    company,
    contactName,
    text(body.phone) || null,
    text(body.email) || null,
    text(body.website) || null,
    category,
    text(body.serviceArea) || null,
    text(body.notes) || null,
    body.preferred === false ? 0 : 1,
    text(body.licenseNumber) || null,
    user.id,
    now,
    now,
  );
  return { vendor: present(visible(deps.db, user, vendorId), user) };
}

export function updateVendor(deps: AppDeps, user: SessionUser, vendorId: string, body: Record<string, unknown>) {
  const current = visible(deps.db, user, vendorId);
  if (!current.owner_user_id && !canSeeEveryDeal(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the managing broker can change a brokerage vendor.");
  if (current.owner_user_id && current.owner_user_id !== user.id) throw new ApiError(404, "NOT_FOUND", "Vendor not found.");
  const category = body.category === undefined ? current.category : text(body.category);
  if (!isVendorCategory(category)) throw new ApiError(400, "BAD_REQUEST", "Choose a vendor category.");
  run(
    deps.db,
    `UPDATE deal_vendors SET company = ?, contact_name = ?, phone = ?, email = ?, website = ?, category = ?, service_area = ?, notes = ?, preferred = ?, license_number = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    text(body.company) || current.company,
    text(body.contactName) || text(body.name) || current.contact_name,
    body.phone === undefined ? current.phone : text(body.phone) || null,
    body.email === undefined ? current.email : text(body.email) || null,
    body.website === undefined ? current.website : text(body.website) || null,
    category,
    body.serviceArea === undefined ? current.service_area : text(body.serviceArea) || null,
    body.notes === undefined ? current.notes : text(body.notes) || null,
    body.preferred === undefined ? current.preferred : body.preferred ? 1 : 0,
    body.licenseNumber === undefined ? current.license_number : text(body.licenseNumber) || null,
    deps.now().toISOString(),
    vendorId,
    user.companyId,
  );
  return { vendor: present(visible(deps.db, user, vendorId), user) };
}

export function assignVendor(deps: AppDeps, user: SessionUser, dealId: string, vendorId: string) {
  assertDeal(deps.db, user, dealId);
  visible(deps.db, user, vendorId);
  const existing = one<{ id: string }>(deps.db, `SELECT id FROM deal_vendor_assignments WHERE company_id = ? AND deal_id = ? AND vendor_id = ?`, user.companyId, dealId, vendorId);
  if (!existing) {
    run(deps.db, `INSERT INTO deal_vendor_assignments (id, company_id, deal_id, vendor_id, created_at) VALUES (?, ?, ?, ?, ?)`, id("dva"), user.companyId, dealId, vendorId, deps.now().toISOString());
  }
  return { vendors: vendorsForDeal(deps.db, user, dealId) };
}

export function vendorsForDeal(db: DB, user: SessionUser, dealId: string) {
  assertDeal(db, user, dealId);
  const rows = many<VendorRow>(
    db,
    `SELECT v.* FROM deal_vendors v
     JOIN deal_vendor_assignments a ON a.vendor_id = v.id AND a.company_id = v.company_id
     WHERE a.company_id = ? AND a.deal_id = ? AND (v.owner_user_id IS NULL OR v.owner_user_id = ?)
     ORDER BY v.preferred DESC, v.company`,
    user.companyId,
    dealId,
    user.id,
  );
  return rows.map((row) => present(row, user));
}

export type CalendarVendor = { company: string; contactName: string; phone: string | null; email: string | null; categoryLabel: string };

/** Inspector-type vendors assigned to these deals, for calendar chips. */
export function inspectionVendorsByDeal(db: DB, companyId: string, userId: string, dealIds: string[]): Map<string, CalendarVendor> {
  const map = new Map<string, CalendarVendor>();
  if (dealIds.length === 0) return map;
  const marks = dealIds.map(() => "?").join(", ");
  const categories = INSPECTION_VENDOR_CATEGORIES.map(() => "?").join(", ");
  const rows = many<VendorRow & { deal_id: string }>(
    db,
    `SELECT v.*, a.deal_id FROM deal_vendors v
     JOIN deal_vendor_assignments a ON a.vendor_id = v.id AND a.company_id = v.company_id
     WHERE a.company_id = ? AND a.deal_id IN (${marks}) AND v.category IN (${categories}) AND (v.owner_user_id IS NULL OR v.owner_user_id = ?)
     ORDER BY v.preferred DESC`,
    companyId,
    ...dealIds,
    ...INSPECTION_VENDOR_CATEGORIES,
    userId,
  );
  for (const row of rows) {
    if (map.has(row.deal_id)) continue;
    map.set(row.deal_id, { company: row.company, contactName: row.contact_name, phone: row.phone, email: row.email, categoryLabel: VENDOR_CATEGORY_LABEL[row.category as keyof typeof VENDOR_CATEGORY_LABEL] ?? "Inspector" });
  }
  return map;
}
