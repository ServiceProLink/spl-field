import { canDispatch, normalizePhone } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { hasPermission } from "./office";
import { invoiceBalances } from "./payments";
import type { AppDeps, SessionUser } from "./types";
import { applyConsentCapture, parseConsentFields } from "./consentRecords";

/**
 * HCP-style customer record: the full create form (contact info, Homeowner/Business, company, extra phone, tags,
 * lead source, referred by, notes, notification preferences, "Do not service") and the detail tabs
 * (Invoices, Notes, Attachments, summary). Structure only; nothing here sends anything to the customer.
 */
export const CUSTOMER_TYPES = ["homeowner", "business"] as const;

type Body = Record<string, unknown>;

function text(body: Body, key: string, max: number): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (value !== null && typeof value !== "string") throw new ApiError(400, "BAD_INPUT", `${key} must be text.`);
  const trimmed = (value ?? "").trim();
  if (trimmed.length > max) throw new ApiError(400, "TOO_LONG", `${key} is too long.`);
  return trimmed;
}

function phoneValue(body: Body, key: string): string | null | undefined {
  const raw = text(body, key, 40);
  if (raw === undefined) return undefined;
  if (!raw) return null;
  const normalized = normalizePhone(raw);
  if (!normalized) throw new ApiError(400, "BAD_PHONE", "That phone number doesn't look right.");
  return normalized;
}

/** Columns to write for the given body. `creating` requires a first name. Unknown keys are ignored. */
export function customerColumns(body: Body, creating: boolean): [string, string | number | null][] {
  const out: [string, string | number | null][] = [];
  const first = text(body, "firstName", 80);
  if (creating || first !== undefined) {
    if (!first) throw new ApiError(400, "NAME_REQUIRED", "First name is required.");
    out.push(["first_name", first]);
  }
  const last = text(body, "lastName", 80);
  if (last !== undefined || creating) out.push(["last_name", last ?? ""]);
  const email = text(body, "email", 200);
  if (email !== undefined) {
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "BAD_EMAIL", "That email doesn't look right.");
    out.push(["email", email || null]);
  }
  const phone = phoneValue(body, "phone");
  if (phone !== undefined) out.push(["phone", phone]);
  const alt = phoneValue(body, "altPhone");
  if (alt !== undefined) out.push(["alt_phone", alt]);
  if (body.phoneType !== undefined) out.push(["phone_type", ["mobile", "landline", "other"].includes(String(body.phoneType)) ? String(body.phoneType) : "mobile"]);
  for (const [key, column, max] of [
    ["address1", "address1", 200],
    ["city", "city", 80],
    ["state", "state", 40],
    ["postalCode", "postal_code", 20],
    ["companyName", "company_name", 120],
    ["leadSource", "lead_source", 80],
    ["referredBy", "referred_by", 120],
    ["notes", "notes", 4000],
  ] as const) {
    const value = text(body, key, max);
    if (value !== undefined) out.push([column, value || null]);
  }
  if (body.customerType !== undefined) {
    const type = String(body.customerType);
    if (!(CUSTOMER_TYPES as readonly string[]).includes(type)) throw new ApiError(400, "BAD_TYPE", "Customer type must be Homeowner or Business.");
    out.push(["customer_type", type]);
  } else if (creating) out.push(["customer_type", "homeowner"]);
  if (body.tags !== undefined) {
    const list = (Array.isArray(body.tags) ? body.tags : String(body.tags ?? "").split(","))
      .map((tag) => String(tag).trim())
      .filter(Boolean)
      .slice(0, 20);
    if (list.some((tag) => tag.length > 40)) throw new ApiError(400, "TOO_LONG", "A tag is too long.");
    out.push(["tags", list.length ? [...new Set(list)].join(", ") : null]);
  }
  for (const [key, column] of [["doNotService", "do_not_service"], ["smsOptedOut", "sms_opted_out"], ["emailOptedOut", "email_opted_out"], ["doNotCall", "do_not_call"]] as const) {
    if (body[key] !== undefined) out.push([column, body[key] ? 1 : 0]);
  }
  return out;
}

export function createCustomer(deps: AppDeps, user: SessionUser, body: Body) {
  if (!canDispatch(user.role) && !hasPermission(deps.db, user, "edit_customers")) throw new ApiError(403, "FORBIDDEN", "Creating customers is turned off for your account.");
  const columns = customerColumns(body, true);
  const customerId = id("cus");
  const now = deps.now().toISOString();
  const all: [string, string | number | null][] = [["id", customerId], ["company_id", user.companyId], ...columns, ["updated_at", now]];
  if (!columns.some(([column]) => column === "sms_opted_out")) all.push(["sms_opted_out", 0]);
  run(deps.db, `INSERT INTO customers (${all.map(([column]) => column).join(", ")}) VALUES (${all.map(() => "?").join(", ")})`, ...all.map(([, value]) => value));
  applyConsentCapture(deps.db, user.companyId, parseConsentFields(body), {
    source: "office_customer",
    actorId: user.id,
    customerId,
    phone: typeof body.phone === "string" ? body.phone : null,
    email: typeof body.email === "string" ? body.email : null,
  }, now);
  return { id: customerId };
}

export function updateCustomerColumns(db: DB, user: SessionUser, customerId: string, body: Body) {
  const columns = customerColumns(body, false);
  if (!columns.length) return;
  run(db, `UPDATE customers SET ${columns.map(([column]) => `${column} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND company_id = ?`, ...columns.map(([, value]) => value), new Date().toISOString(), customerId, user.companyId);
}

/** Extra profile fields for GET /customers/:id. */
export function customerProfileFields(row: Record<string, unknown>) {
  const str = (key: string) => (row[key] ? String(row[key]) : null);
  return {
    companyName: str("company_name"),
    customerType: str("customer_type") ?? "homeowner",
    altPhone: str("alt_phone"),
    tags: str("tags") ? String(row.tags).split(",").map((tag) => tag.trim()).filter(Boolean) : [],
    leadSource: str("lead_source"),
    referredBy: str("referred_by"),
    notes: str("notes"),
    doNotService: Boolean(row.do_not_service),
    emailOptedOut: Boolean(row.email_opted_out),
    doNotCall: Boolean(row.do_not_call),
    smsConsent: Boolean(row.sms_consent),
    callConsent: Boolean(row.call_consent),
    sendUpdates: row.sms_opted_out ? false : row.updates_enabled !== 0,
    updatesSetBy: row.updates_set_by ? String(row.updates_set_by) : null,
    updatesSetAt: row.updates_set_at ? String(row.updates_set_at) : null,
  };
}

/** Office tabs on the customer: invoices (prices permission), notes (customer note + job notes), attachments (job and estimate photos), summary. */
export function customerTabs(db: DB, user: SessionUser, customerId: string, visibleJobIds: string[]) {
  const office = canDispatch(user.role);
  const prices = hasPermission(db, user, "see_prices");
  const invoices = office && prices ? invoiceBalances(db, user.companyId).filter((inv) => inv.customerId === customerId) : [];
  const jobIds = new Set(visibleJobIds);
  const jobNotes = many<{ id: string; body: string; created_at: string; job_id: string; number: string; author: string | null }>(
    db,
    `SELECT n.id, n.body, n.created_at, n.job_id, j.number, u.name AS author FROM notes n JOIN jobs j ON j.id = n.job_id LEFT JOIN users u ON u.id = n.author_id
     WHERE n.company_id = ? AND j.customer_id = ? ORDER BY n.created_at DESC LIMIT 100`,
    user.companyId,
    customerId,
  )
    .filter((note) => jobIds.has(note.job_id))
    .map((note) => ({ id: note.id, body: note.body, createdAt: note.created_at, jobId: note.job_id, jobNumber: note.number, authorName: note.author }));
  const jobPhotos = many<{ id: string; category: string; caption: string | null; created_at: string; job_id: string; number: string }>(
    db,
    `SELECT p.id, p.category, p.caption, p.created_at, p.job_id, j.number FROM photos p JOIN jobs j ON j.id = p.job_id WHERE p.company_id = ? AND j.customer_id = ? ORDER BY p.created_at DESC LIMIT 200`,
    user.companyId,
    customerId,
  )
    .filter((photo) => jobIds.has(photo.job_id))
    .map((photo) => ({ id: photo.id, kind: "job" as const, targetId: photo.job_id, number: photo.number, category: photo.category, caption: photo.caption, createdAt: photo.created_at, path: `/photos/${photo.id}/content` }));
  const estimatePhotos = office
    ? many<{ id: string; category: string; caption: string | null; created_at: string; estimate_id: string; number: string }>(
        db,
        `SELECT p.id, p.category, p.caption, p.created_at, p.estimate_id, e.number FROM estimate_photos p JOIN estimates e ON e.id = p.estimate_id WHERE p.company_id = ? AND e.customer_id = ? ORDER BY p.created_at DESC LIMIT 200`,
        user.companyId,
        customerId,
      ).map((photo) => ({ id: photo.id, kind: "estimate" as const, targetId: photo.estimate_id, number: photo.number, category: photo.category, caption: photo.caption, createdAt: photo.created_at, path: `/estimate-photos/${photo.id}/content` }))
    : [];
  const attachments = [...jobPhotos, ...estimatePhotos].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const summary =
    office && prices
      ? {
          lifetimeValue: round2(invoices.reduce((sum, inv) => sum + inv.paid, 0)),
          outstanding: round2(invoices.reduce((sum, inv) => sum + inv.balance, 0)),
          invoiceCount: invoices.length,
          averageInvoice: invoices.length ? round2(invoices.reduce((sum, inv) => sum + inv.total, 0) / invoices.length) : 0,
        }
      : null;
  return { invoices, jobNotes, attachments, summary };
}

export function customerExists(db: DB, companyId: string, customerId: string): boolean {
  return Boolean(one(db, `SELECT id FROM customers WHERE id = ? AND company_id = ?`, customerId, companyId));
}
