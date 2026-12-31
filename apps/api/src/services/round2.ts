/**
 * HCP gaps, round 2 (Dec 9 2026 afternoon; Michael: "Go ahead and finish the gaps so that I can test them also").
 * Custom job fields, batch invoices, late fees, merge customers, extra contacts, checklists on estimates, checklist PDFs,
 * photo markup, team schedule for techs, leaderboard, language, delivery-failure alerts.
 * Every part checks its Settings > Features switch on the server.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { assertJobAccess, requireDispatch } from "./access";
import { checklistType, cleanAnswer, itemDone, parseOptions, parseValue } from "./checklistTypes";
import { ApiError } from "./errors";
import { featureOn, requireFeature } from "./features";
import { pdfBytes, textWidth, wrap } from "./estimateDocument";
import { getEstimate } from "./office";
import {
  assertOffice, defaultTermsDays, getInvoice, invoiceDraftForJob, invoiceLedger, loadInvoice, nextInvoiceNumber, roundMoney, type InvoiceLine,
} from "./payments";
import { canSeeCosts } from "./priceBook";
import { notifyUsers } from "./push";
import { reports } from "./reports";
import { trashRecord } from "./trash";
import type { AppDeps, SessionUser } from "./types";

const clean = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/* ============================== custom job fields ============================== */

export const JOB_FIELD_TYPES = ["text", "number", "date", "select", "checkbox"] as const;
type JobFieldType = (typeof JOB_FIELD_TYPES)[number];
type FieldDef = { id: string; label: string; field_type: string; options_json: string | null; required: number; position: number };

function presentDef(row: FieldDef) {
  return { id: row.id, label: row.label, type: row.field_type as JobFieldType, options: parseOptions(row.options_json), required: Boolean(row.required), position: row.position };
}

export function listJobFieldDefs(db: DB, user: SessionUser) {
  requireFeature(db, user.companyId, "job_fields");
  return { fields: many<FieldDef>(db, `SELECT * FROM job_field_defs WHERE company_id = ? AND archived = 0 ORDER BY position, created_at`, user.companyId).map(presentDef), canEdit: canDispatch(user.role) };
}

export function saveJobFieldDef(deps: AppDeps, user: SessionUser, input: Record<string, unknown>, fieldId?: string) {
  requireFeature(deps.db, user.companyId, "job_fields");
  requireDispatch(user);
  const label = clean(input.label, 60);
  if (!label) throw new ApiError(400, "BAD_FIELD", "Give the field a name.");
  const type = (JOB_FIELD_TYPES as readonly string[]).includes(String(input.type)) ? (String(input.type) as JobFieldType) : null;
  if (!type) throw new ApiError(400, "BAD_FIELD", "Pick a field type: text, number, date, list or yes/no.");
  const options = type === "select" ? parseOptions(input.options) : [];
  if (type === "select" && options.length < 2) throw new ApiError(400, "BAD_FIELD", "A list field needs at least two choices.");
  const required = input.required === true ? 1 : 0;
  const now = deps.now().toISOString();
  if (fieldId) {
    const row = one<FieldDef>(deps.db, `SELECT * FROM job_field_defs WHERE id = ? AND company_id = ? AND archived = 0`, fieldId, user.companyId);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Field not found.");
    run(deps.db, `UPDATE job_field_defs SET label = ?, field_type = ?, options_json = ?, required = ?, position = COALESCE(?, position) WHERE id = ? AND company_id = ?`, label, type, JSON.stringify(options), required, Number.isFinite(Number(input.position)) ? Number(input.position) : null, fieldId, user.companyId);
  } else {
    const count = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM job_field_defs WHERE company_id = ? AND archived = 0`, user.companyId)?.n ?? 0;
    if (count >= 30) throw new ApiError(400, "TOO_MANY", "You can have up to 30 job fields.");
    fieldId = id("jfd");
    run(deps.db, `INSERT INTO job_field_defs (id, company_id, label, field_type, options_json, required, position, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`, fieldId, user.companyId, label, type, JSON.stringify(options), required, count, now);
  }
  return listJobFieldDefs(deps.db, user);
}

export function archiveJobFieldDef(deps: AppDeps, user: SessionUser, fieldId: string) {
  requireDispatch(user);
  run(deps.db, `UPDATE job_field_defs SET archived = 1 WHERE id = ? AND company_id = ?`, fieldId, user.companyId);
  return listJobFieldDefs(deps.db, user);
}

export function jobFieldValues(db: DB, user: SessionUser, jobId: string) {
  assertJobAccess(db, user, jobId);
  if (!featureOn(db, user.companyId, "job_fields")) return { fields: [] };
  const values = new Map(many<{ field_id: string; value: string | null }>(db, `SELECT field_id, value FROM job_field_values WHERE job_id = ?`, jobId).map((row) => [row.field_id, row.value]));
  return {
    fields: many<FieldDef>(db, `SELECT * FROM job_field_defs WHERE company_id = ? AND archived = 0 ORDER BY position, created_at`, user.companyId).map((row) => ({ ...presentDef(row), value: values.get(row.id) ?? null })),
  };
}

function cleanFieldValue(def: FieldDef, raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const type = def.field_type as JobFieldType;
  if (type === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new ApiError(400, "BAD_VALUE", `${def.label} must be a number.`);
    return String(n);
  }
  if (type === "date") {
    const text = String(raw).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ApiError(400, "BAD_VALUE", `${def.label} must be a date.`);
    return text;
  }
  if (type === "checkbox") return raw === true || raw === "true" || raw === "yes" ? "yes" : "no";
  if (type === "select") {
    const text = String(raw);
    if (!parseOptions(def.options_json).includes(text)) throw new ApiError(400, "BAD_VALUE", `Pick one of the choices for ${def.label}.`);
    return text;
  }
  return String(raw).trim().slice(0, 500) || null;
}

export function setJobFieldValues(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  assertJobAccess(deps.db, user, jobId);
  requireFeature(deps.db, user.companyId, "job_fields");
  const values = (input.values && typeof input.values === "object" ? input.values : {}) as Record<string, unknown>;
  const now = deps.now().toISOString();
  tx(deps.db, () => {
    for (const [fieldId, raw] of Object.entries(values)) {
      const def = one<FieldDef>(deps.db, `SELECT * FROM job_field_defs WHERE id = ? AND company_id = ? AND archived = 0`, fieldId, user.companyId);
      if (!def) throw new ApiError(400, "BAD_FIELD", "That field no longer exists.");
      const value = cleanFieldValue(def, raw);
      run(deps.db, `INSERT INTO job_field_values (job_id, field_id, company_id, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(job_id, field_id) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`, jobId, fieldId, user.companyId, value, user.id, now);
    }
  });
  return jobFieldValues(deps.db, user, jobId);
}

/** Labels of required fields still empty on a job (used by Finish). */
export function missingRequiredJobFields(db: DB, jobId: string): string[] {
  const job = one<{ company_id: string }>(db, `SELECT company_id FROM jobs WHERE id = ?`, jobId);
  if (!job) return [];
  return many<{ label: string; value: string | null }>(db, `SELECT d.label, v.value FROM job_field_defs d LEFT JOIN job_field_values v ON v.field_id = d.id AND v.job_id = ? WHERE d.company_id = ? AND d.archived = 0 AND d.required = 1 ORDER BY d.position`, jobId, job.company_id)
    .filter((row) => !row.value)
    .map((row) => row.label);
}

/* ============================== batch invoices ============================== */

export function uninvoicedJobs(db: DB, user: SessionUser, customerId: string) {
  assertOffice(user, "make invoices", db);
  requireFeature(db, user.companyId, "batch_invoicing");
  const jobs = many<{ id: string; number: string; title: string; status: string; completed_at: string | null; scheduled_start: string | null }>(db,
    `SELECT id, number, title, status, completed_at, scheduled_start FROM jobs j WHERE company_id = ? AND customer_id = ? AND status <> 'canceled'
       AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = j.id) AND NOT EXISTS (SELECT 1 FROM invoice_jobs x WHERE x.job_id = j.id)
     ORDER BY COALESCE(completed_at, scheduled_start, created_at) DESC LIMIT 50`, user.companyId, customerId);
  return {
    jobs: jobs.map((job) => {
      const draft = invoiceDraftForJob(db, user, job.id);
      return { id: job.id, number: job.number, title: job.title, status: job.status, completedAt: job.completed_at, scheduledStart: job.scheduled_start, total: draft.total };
    }),
  };
}

export function createBatchInvoice(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  assertOffice(user, "make invoices", deps.db);
  requireFeature(deps.db, user.companyId, "batch_invoicing");
  const jobIds = Array.isArray(input.jobIds) ? [...new Set(input.jobIds.map(String))].slice(0, 30) : [];
  if (jobIds.length < 2) throw new ApiError(400, "PICK_JOBS", "Pick at least two jobs to put on one invoice.");
  const lines: InvoiceLine[] = [];
  let subtotal = 0;
  let tax = 0;
  let total = 0;
  const numbers: string[] = [];
  for (const jobId of jobIds) {
    const job = one<{ id: string; number: string; customer_id: string }>(deps.db, `SELECT id, number, customer_id FROM jobs WHERE id = ? AND company_id = ?`, jobId, user.companyId);
    if (!job || job.customer_id !== customerId) throw new ApiError(400, "BAD_JOB", "Every job must belong to this customer.");
    if (one(deps.db, `SELECT id FROM invoices WHERE job_id = ? UNION SELECT invoice_id FROM invoice_jobs WHERE job_id = ?`, jobId, jobId)) throw new ApiError(409, "ALREADY_INVOICED", `Job ${job.number} is already on an invoice.`);
    const draft = invoiceDraftForJob(deps.db, user, jobId);
    numbers.push(job.number);
    for (const line of draft.lines) lines.push({ ...line, description: [`Job ${job.number}`, line.description].filter(Boolean).join(" · ") });
    subtotal += draft.subtotal;
    tax += draft.tax;
    total += draft.total;
  }
  const now = deps.now();
  const terms = defaultTermsDays(deps.db, user.companyId, customerId);
  const due = new Date(now);
  due.setUTCDate(due.getUTCDate() + terms);
  const invoiceId = id("inv");
  tx(deps.db, () => {
    run(deps.db,
      `INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, sent_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      invoiceId, user.companyId, nextInvoiceNumber(deps.db, user.companyId), jobIds[0], customerId, `Jobs ${numbers.join(", ")}`.slice(0, 200),
      JSON.stringify(lines), roundMoney(subtotal), roundMoney(tax), roundMoney(total), due.toISOString().slice(0, 10), `pay${randomBytes(12).toString("hex")}`, now.toISOString(), now.toISOString());
    run(deps.db, `UPDATE invoices SET payment_terms_days = ? WHERE id = ? AND company_id = ?`, terms, invoiceId, user.companyId);
    for (const jobId of jobIds) run(deps.db, `INSERT INTO invoice_jobs (invoice_id, job_id, company_id) VALUES (?, ?, ?)`, invoiceId, jobId, user.companyId);
  });
  return getInvoice(deps.db, user, invoiceId);
}

/* ============================== late fees ============================== */

export type LateFeeSettings = { kind: "flat" | "percent"; amount: number; graceDays: number; repeat: "once" | "monthly"; maxFees: number };
const DEFAULT_LATE_FEE: LateFeeSettings = { kind: "flat", amount: 25, graceDays: 7, repeat: "once", maxFees: 3 };

export function lateFeeSettings(db: DB, companyId: string): LateFeeSettings {
  const row = one<{ late_fee_json: string | null }>(db, `SELECT late_fee_json FROM companies WHERE id = ?`, companyId);
  try {
    return { ...DEFAULT_LATE_FEE, ...(row?.late_fee_json ? (JSON.parse(row.late_fee_json) as Partial<LateFeeSettings>) : {}) };
  } catch {
    return DEFAULT_LATE_FEE;
  }
}

export function presentLateFees(db: DB, user: SessionUser) {
  assertOffice(user, "see late fees", db);
  return { settings: lateFeeSettings(db, user.companyId), enabled: featureOn(db, user.companyId, "late_fees"), canEdit: user.role === "owner" };
}

export function saveLateFees(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only the owner can change late fees.");
  const kind = input.kind === "percent" ? "percent" : "flat";
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0 || (kind === "percent" ? amount > 25 : amount > 1000)) throw new ApiError(400, "BAD_FEE", kind === "percent" ? "Enter a percent between 0 and 25." : "Enter a fee between $0 and $1,000.");
  const graceDays = Math.round(Number(input.graceDays ?? 0));
  if (!Number.isFinite(graceDays) || graceDays < 0 || graceDays > 90) throw new ApiError(400, "BAD_FEE", "Grace period must be 0 to 90 days.");
  const repeat = input.repeat === "monthly" ? "monthly" : "once";
  const maxFees = Math.min(12, Math.max(1, Math.round(Number(input.maxFees ?? 3)) || 1));
  const settings: LateFeeSettings = { kind, amount: roundMoney(amount), graceDays, repeat, maxFees: repeat === "once" ? 1 : maxFees };
  run(deps.db, `UPDATE companies SET late_fee_json = ? WHERE id = ?`, JSON.stringify(settings), user.companyId);
  return presentLateFees(deps.db, user);
}

function addDaysKey(key: string, days: number): string {
  const date = new Date(`${key}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Appends a "Late fee" line (no tax) to one invoice. */
function applyLateFee(deps: AppDeps, invoiceId: string, companyId: string, byUserId: string | null): number {
  const row = loadInvoice(deps.db, companyId, invoiceId);
  const ledger = invoiceLedger(deps.db, row);
  if (ledger.balance <= 0) throw new ApiError(409, "PAID", "This invoice is paid.");
  const settings = lateFeeSettings(deps.db, companyId);
  const fee = settings.kind === "percent" ? roundMoney((ledger.balance * settings.amount) / 100) : settings.amount;
  if (fee <= 0) throw new ApiError(400, "BAD_FEE", "The late fee works out to $0.");
  const lines = JSON.parse(row.lines_json || "[]") as InvoiceLine[];
  const now = deps.now().toISOString();
  lines.push({ name: "Late fee", description: `Added ${now.slice(0, 10)}`, qty: 1, unit: null, unitPrice: fee, total: fee, kind: "fee" });
  tx(deps.db, () => {
    run(deps.db, `UPDATE invoices SET lines_json = ?, subtotal = ?, total = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(lines), roundMoney(row.subtotal + fee), roundMoney(row.total + fee), now, row.id, companyId);
    run(deps.db, `INSERT INTO invoice_late_fees (id, company_id, invoice_id, amount, applied_at, applied_by) VALUES (?, ?, ?, ?, ?, ?)`, id("lfee"), companyId, row.id, fee, now, byUserId);
  });
  return fee;
}

export function addLateFeeNow(deps: AppDeps, user: SessionUser, invoiceId: string) {
  assertOffice(user, "add late fees", deps.db);
  requireFeature(deps.db, user.companyId, "late_fees");
  applyLateFee(deps, invoiceId, user.companyId, user.id);
  return getInvoice(deps.db, user, invoiceId);
}

/** Removes the most recent late fee line from an invoice (office waives it). */
export function waiveLateFee(deps: AppDeps, user: SessionUser, invoiceId: string) {
  assertOffice(user, "waive late fees", deps.db);
  const row = loadInvoice(deps.db, user.companyId, invoiceId);
  const fee = one<{ id: string; amount: number }>(deps.db, `SELECT id, amount FROM invoice_late_fees WHERE invoice_id = ? AND waived_at IS NULL ORDER BY applied_at DESC LIMIT 1`, row.id);
  if (!fee) throw new ApiError(404, "NO_FEE", "There's no late fee on this invoice.");
  const lines = JSON.parse(row.lines_json || "[]") as InvoiceLine[];
  const index = lines.map((line) => line.kind === "fee" && line.name === "Late fee").lastIndexOf(true);
  if (index >= 0) lines.splice(index, 1);
  const now = deps.now().toISOString();
  tx(deps.db, () => {
    run(deps.db, `UPDATE invoices SET lines_json = ?, subtotal = ?, total = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(lines), roundMoney(row.subtotal - fee.amount), roundMoney(row.total - fee.amount), now, row.id, user.companyId);
    run(deps.db, `UPDATE invoice_late_fees SET waived_at = ? WHERE id = ? AND company_id = ?`, now, fee.id, user.companyId);
  });
  return getInvoice(deps.db, user, invoiceId);
}

/** Timer (every 5 minutes): adds due late fees. Sent invoices only; never messages the customer. */
export function runLateFees(deps: AppDeps, companyId: string): number {
  if (!featureOn(deps.db, companyId, "late_fees")) return 0;
  const settings = lateFeeSettings(deps.db, companyId);
  const zone = one<{ timezone: string | null }>(deps.db, `SELECT timezone FROM companies WHERE id = ?`, companyId)?.timezone || "America/Chicago";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(deps.now());
  let added = 0;
  for (const invoice of many<{ id: string; due_date: string | null }>(deps.db, `SELECT id, due_date FROM invoices WHERE company_id = ? AND sent_at IS NOT NULL AND due_date IS NOT NULL`, companyId)) {
    if (!invoice.due_date || addDaysKey(invoice.due_date, settings.graceDays) >= today) continue;
    const fees = many<{ applied_at: string }>(deps.db, `SELECT applied_at FROM invoice_late_fees WHERE invoice_id = ? AND waived_at IS NULL ORDER BY applied_at`, invoice.id);
    const waived = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM invoice_late_fees WHERE invoice_id = ? AND waived_at IS NOT NULL`, invoice.id)?.n ?? 0;
    // The office waived it: don't add it back on the timer (once or monthly). The waive prompt promises this.
    // QA Dec 9 (R20): with "Every 30 days" a waived fee came back on the next 5-minute run.
    if (waived > 0 && fees.length === 0) continue;
    if (fees.length >= settings.maxFees) continue;
    if (fees.length > 0 && (settings.repeat === "once" || addDaysKey(fees.at(-1)!.applied_at.slice(0, 10), 30) > today)) continue;
    try {
      const row = loadInvoice(deps.db, companyId, invoice.id);
      if (invoiceLedger(deps.db, row).balance <= 0) continue;
      applyLateFee(deps, invoice.id, companyId, null);
      added += 1;
    } catch {
      /* paid or zero */
    }
  }
  return added;
}

/* ============================== merge customers, contacts ============================== */

function customerRow(db: DB, companyId: string, customerId: string) {
  const row = one<Record<string, unknown> & { id: string; first_name: string; last_name: string }>(db, `SELECT * FROM customers WHERE id = ? AND company_id = ?`, customerId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  return row;
}

export function duplicateCustomers(db: DB, user: SessionUser, customerId: string) {
  requireDispatch(user);
  requireFeature(db, user.companyId, "merge_customers");
  const me = customerRow(db, user.companyId, customerId);
  const phone = String(me.phone ?? "").replace(/\D/g, "").slice(-10);
  const email = String(me.email ?? "").trim().toLowerCase();
  const name = `${me.first_name} ${me.last_name}`.trim().toLowerCase();
  const rows = many<{ id: string; first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null }>(db,
    `SELECT id, first_name, last_name, phone, email, address1, city FROM customers WHERE company_id = ? AND id != ?`, user.companyId, customerId);
  return {
    duplicates: rows
      .map((row) => {
        const reasons: string[] = [];
        if (phone.length === 10 && String(row.phone ?? "").replace(/\D/g, "").slice(-10) === phone) reasons.push("same phone");
        if (email && String(row.email ?? "").trim().toLowerCase() === email) reasons.push("same email");
        if (name && `${row.first_name} ${row.last_name}`.trim().toLowerCase() === name) reasons.push("same name");
        return { id: row.id, name: `${row.first_name} ${row.last_name}`.trim(), phone: row.phone, email: row.email, address: [row.address1, row.city].filter(Boolean).join(", "), reasons };
      })
      .filter((row) => row.reasons.length)
      .slice(0, 10),
  };
}

/** Moves everything that points at `fromId` to `intoId`, fills blanks on the kept record, then puts the old one in Recently deleted. */
export function mergeCustomers(deps: AppDeps, user: SessionUser, fromId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  requireFeature(deps.db, user.companyId, "merge_customers");
  const intoId = String(input.intoId ?? "");
  if (!intoId || intoId === fromId) throw new ApiError(400, "PICK_CUSTOMER", "Pick the customer to keep.");
  const from = customerRow(deps.db, user.companyId, fromId);
  const into = customerRow(deps.db, user.companyId, intoId);
  const tables = (deps.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('customers', 'trash', 'customer_merges')`).all() as { name: string }[])
    .map((t) => t.name)
    .filter((table) => (deps.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === "customer_id"));
  const moved: Record<string, number> = {};
  const fill = ["phone", "email", "address1", "city", "state", "postal_code", "company_name", "billing_address1", "billing_city", "billing_state", "billing_postal_code", "ghl_contact_id"];
  tx(deps.db, () => {
    for (const table of tables) {
      const hasCompany = (deps.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === "company_id");
      const where = hasCompany ? ` AND company_id = ?` : "";
      const args = hasCompany ? [intoId, fromId, user.companyId] : [intoId, fromId];
      const result = deps.db.prepare(`UPDATE OR IGNORE ${table} SET customer_id = ? WHERE customer_id = ?${where}`).run(...args) as { changes: number | bigint };
      const n = Number(result.changes);
      if (n) moved[table] = n;
      // Rows that clash with a unique key on the kept customer (read markers and such) are just dropped.
      deps.db.prepare(`DELETE FROM ${table} WHERE customer_id = ?${where}`).run(...(hasCompany ? [fromId, user.companyId] : [fromId]));
    }
    for (const column of fill) {
      if (!(column in into) || !(column in from)) continue;
      if ((into[column] === null || into[column] === "") && from[column] !== null && from[column] !== "") {
        // The GHL link only moves when no other customer would share it.
        run(deps.db, `UPDATE customers SET ${column} = ? WHERE id = ? AND company_id = ?`, from[column] as string, intoId, user.companyId);
        if (column === "ghl_contact_id") run(deps.db, `UPDATE customers SET ghl_contact_id = NULL WHERE id = ? AND company_id = ?`, fromId, user.companyId);
      }
    }
    // Keep the old number as an extra contact so nothing is lost.
    if (from.phone && from.phone !== into.phone && featureOn(deps.db, user.companyId, "customer_contacts")) {
      run(deps.db, `INSERT INTO customer_contacts (id, company_id, customer_id, name, role, phone, email, created_at) VALUES (?, ?, ?, ?, 'From merge', ?, ?, ?)`, id("ccon"), user.companyId, intoId, `${from.first_name} ${from.last_name}`.trim(), String(from.phone), from.email ? String(from.email) : null, deps.now().toISOString());
    }
    run(deps.db, `INSERT INTO customer_merges (id, company_id, from_customer_id, into_customer_id, from_label, moved_json, merged_by, merged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id("cmrg"), user.companyId, fromId, intoId, `${from.first_name} ${from.last_name}`.trim(), JSON.stringify(moved), user.id, deps.now().toISOString());
  });
  trashRecord(deps.db, user, "customer", fromId);
  return { ok: true, intoId, moved };
}

export function listContacts(db: DB, user: SessionUser, customerId: string) {
  customerRow(db, user.companyId, customerId);
  if (!featureOn(db, user.companyId, "customer_contacts")) return { contacts: [], companyName: null, billing: null };
  const c = customerRow(db, user.companyId, customerId);
  return {
    companyName: (c.company_name as string | null) ?? null,
    billing: c.billing_address1 ? { address1: c.billing_address1 as string, city: (c.billing_city as string | null) ?? null, state: (c.billing_state as string | null) ?? null, postalCode: (c.billing_postal_code as string | null) ?? null } : null,
    contacts: many<{ id: string; name: string; role: string | null; phone: string | null; email: string | null }>(db, `SELECT id, name, role, phone, email FROM customer_contacts WHERE customer_id = ? AND company_id = ? ORDER BY created_at`, customerId, user.companyId),
  };
}

export function saveCustomerExtras(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  requireFeature(deps.db, user.companyId, "customer_contacts");
  customerRow(deps.db, user.companyId, customerId);
  if (input.companyName !== undefined) run(deps.db, `UPDATE customers SET company_name = ? WHERE id = ? AND company_id = ?`, clean(input.companyName, 120) || null, customerId, user.companyId);
  if (input.billing !== undefined) {
    const b = (input.billing ?? {}) as Record<string, unknown>;
    run(deps.db, `UPDATE customers SET billing_address1 = ?, billing_city = ?, billing_state = ?, billing_postal_code = ? WHERE id = ? AND company_id = ?`, clean(b.address1, 160) || null, clean(b.city, 80) || null, clean(b.state, 30) || null, clean(b.postalCode, 12) || null, customerId, user.companyId);
  }
  return listContacts(deps.db, user, customerId);
}

export function addContact(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  requireFeature(deps.db, user.companyId, "customer_contacts");
  customerRow(deps.db, user.companyId, customerId);
  const name = clean(input.name, 100);
  const phone = clean(input.phone, 30);
  const email = clean(input.email, 160).toLowerCase();
  if (!name) throw new ApiError(400, "BAD_CONTACT", "Enter the contact's name.");
  if (!phone && !email) throw new ApiError(400, "BAD_CONTACT", "Add a phone or an email.");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError(400, "BAD_CONTACT", "That email doesn't look right.");
  run(deps.db, `INSERT INTO customer_contacts (id, company_id, customer_id, name, role, phone, email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id("ccon"), user.companyId, customerId, name, clean(input.role, 60) || null, phone || null, email || null, deps.now().toISOString());
  return listContacts(deps.db, user, customerId);
}

export function removeContact(deps: AppDeps, user: SessionUser, contactId: string) {
  requireDispatch(user);
  const row = one<{ customer_id: string }>(deps.db, `SELECT customer_id FROM customer_contacts WHERE id = ? AND company_id = ?`, contactId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Contact not found.");
  run(deps.db, `DELETE FROM customer_contacts WHERE id = ? AND company_id = ?`, contactId, user.companyId);
  return listContacts(deps.db, user, row.customer_id);
}

/* ============================== checklists on estimates ============================== */

type EstItem = { id: string; position: number; label: string; instructions: string; item_type: string; required: number; options_json: string | null; section: string | null; value_json: string | null; note: string | null; completed: number; completed_by: string | null; completed_at: string | null };

export function estimateChecklist(db: DB, user: SessionUser, estimateId: string) {
  getEstimate(db, user, estimateId);
  if (!featureOn(db, user.companyId, "estimate_checklists")) return { items: [] };
  return {
    items: many<EstItem>(db, `SELECT * FROM estimate_checklist_items WHERE estimate_id = ? AND company_id = ? ORDER BY position`, estimateId, user.companyId).map((row) => ({
      id: row.id, label: row.label, instructions: row.instructions, type: checklistType(row.item_type), required: Boolean(row.required), options: parseOptions(row.options_json),
      section: row.section, value: parseValue(row.value_json), note: row.note, done: itemDone(row, 0), completedAt: row.completed_at,
    })),
  };
}

export function addEstimateChecklist(deps: AppDeps, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  getEstimate(deps.db, user, estimateId);
  requireFeature(deps.db, user.companyId, "estimate_checklists");
  const templateId = String(input.templateId ?? "");
  const template = one<{ id: string }>(deps.db, `SELECT id FROM checklist_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId);
  if (!template) throw new ApiError(404, "NOT_FOUND", "Pick a checklist.");
  const items = many<{ label: string; instructions: string; item_type: string | null; required: number | null; options_json: string | null; section: string | null }>(deps.db, `SELECT label, instructions, item_type, required, options_json, section FROM checklist_template_items WHERE template_id = ? ORDER BY position`, templateId);
  const have = new Set(many<{ label: string }>(deps.db, `SELECT label FROM estimate_checklist_items WHERE estimate_id = ? AND company_id = ?`, estimateId, user.companyId).map((row) => row.label.trim().toLowerCase()));
  const fresh = items.filter((item) => !have.has(String(item.label ?? "").trim().toLowerCase()));
  if (items.length && !fresh.length) throw new ApiError(409, "ALREADY_ADDED", "That checklist is already on this estimate.");
  const start = one<{ n: number }>(deps.db, `SELECT COALESCE(MAX(position), -1) + 1 AS n FROM estimate_checklist_items WHERE estimate_id = ?`, estimateId)?.n ?? 0;
  tx(deps.db, () => {
    fresh.forEach((item, index) => {
      run(deps.db, `INSERT INTO estimate_checklist_items (id, company_id, estimate_id, position, label, instructions, item_type, required, options_json, section) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id("eck"), user.companyId, estimateId, start + index, item.label, item.instructions ?? "", checklistType(item.item_type) === "photo" ? "check" : checklistType(item.item_type), item.required ?? 0, item.options_json, item.section);
    });
  });
  return estimateChecklist(deps.db, user, estimateId);
}

export function answerEstimateChecklist(deps: AppDeps, user: SessionUser, itemId: string, input: Record<string, unknown>) {
  const row = one<EstItem & { estimate_id: string }>(deps.db, `SELECT * FROM estimate_checklist_items WHERE id = ? AND company_id = ?`, itemId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Checklist item not found.");
  getEstimate(deps.db, user, row.estimate_id);
  const type = checklistType(row.item_type);
  const now = deps.now().toISOString();
  let valueJson = row.value_json;
  let completed = row.completed;
  if (input.value !== undefined) {
    try {
      valueJson = cleanAnswer(type, parseOptions(row.options_json), input.value);
    } catch (error) {
      throw new ApiError(400, "BAD_ANSWER", error instanceof Error ? error.message : "That answer doesn't fit.");
    }
    completed = valueJson ? 1 : 0;
  }
  if (input.done !== undefined && type === "check") completed = input.done ? 1 : 0;
  const note = input.note !== undefined ? clean(input.note, 1000) || null : row.note;
  run(deps.db, `UPDATE estimate_checklist_items SET value_json = ?, completed = ?, note = ?, completed_by = ?, completed_at = ? WHERE id = ? AND company_id = ?`, valueJson, completed, note, completed ? user.id : null, completed ? now : null, itemId, user.companyId);
  return estimateChecklist(deps.db, user, row.estimate_id);
}

export function removeEstimateChecklistItem(deps: AppDeps, user: SessionUser, itemId: string) {
  const row = one<{ estimate_id: string }>(deps.db, `SELECT estimate_id FROM estimate_checklist_items WHERE id = ? AND company_id = ?`, itemId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Checklist item not found.");
  getEstimate(deps.db, user, row.estimate_id);
  run(deps.db, `DELETE FROM estimate_checklist_items WHERE id = ? AND company_id = ?`, itemId, user.companyId);
  return estimateChecklist(deps.db, user, row.estimate_id);
}

/* ============================== checklist PDF (signed link) ============================== */

function docSign(secret: string, value: string): string {
  return createHmac("sha256", secret).update(`doc:${value}`).digest("base64url").slice(0, 32);
}

export function checklistPdfLink(deps: AppDeps, user: SessionUser, kind: "job" | "estimate", ownerId: string) {
  if (kind === "job") assertJobAccess(deps.db, user, ownerId);
  else getEstimate(deps.db, user, ownerId);
  const exp = Math.floor(deps.now().getTime() / 1000) + 15 * 60;
  const payload = `${kind}.${ownerId}.${exp}`;
  return { url: `${deps.publicApiUrl.replace(/\/$/, "")}/public/checklists/${payload}.${docSign(deps.authSecret, payload)}.pdf`, expiresAt: new Date(exp * 1000).toISOString() };
}

function answerText(type: string, value: string | string[] | null, done: boolean): string {
  if (type === "check") return done ? "Done" : "Not done";
  if (value === null || value === undefined || (Array.isArray(value) && !value.length)) return "-";
  if (type === "pass_fail") return String(value).replace(/^./, (c) => c.toUpperCase());
  return Array.isArray(value) ? value.join(", ") : String(value);
}

export function checklistPdfByToken(deps: AppDeps, token: string): { bytes: Uint8Array; filename: string } {
  const parts = token.replace(/\.pdf$/, "").split(".");
  if (parts.length !== 4) throw new ApiError(404, "NOT_FOUND", "Checklist not found.");
  const [kind, ownerId, expText, mac] = parts as [string, string, string, string];
  const expected = docSign(deps.authSecret, `${kind}.${ownerId}.${expText}`);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ApiError(404, "NOT_FOUND", "Checklist not found.");
  if (Number(expText) * 1000 < deps.now().getTime()) throw new ApiError(410, "LINK_EXPIRED", "This link expired. Open it again from the app.");
  let title: string;
  let companyId: string;
  let rows: { label: string; section: string | null; type: string; value: string | string[] | null; done: boolean; note: string | null; who: string | null; at: string | null; photos: number }[];
  if (kind === "job") {
    const job = one<{ number: string; title: string; company_id: string; address1: string | null; city: string | null }>(deps.db, `SELECT number, title, company_id, address1, city FROM jobs WHERE id = ?`, ownerId);
    if (!job) throw new ApiError(404, "NOT_FOUND", "Checklist not found.");
    title = `Job ${job.number} · ${job.title}${job.address1 ? ` · ${[job.address1, job.city].filter(Boolean).join(", ")}` : ""}`;
    companyId = job.company_id;
    rows = many<{ id: string; label: string; section: string | null; item_type: string | null; value_json: string | null; completed: number; note: string | null; completed_by: string | null; completed_at: string | null; reading_value: string | null; reading_unit: string | null }>(deps.db,
      `SELECT id, label, section, item_type, value_json, completed, note, completed_by, completed_at, reading_value, reading_unit FROM job_checklist_items WHERE job_id = ? ORDER BY position`, ownerId).map((item) => {
      const photos = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM photos WHERE checklist_item_id = ?`, item.id)?.n ?? 0;
      const value = parseValue(item.value_json) ?? (item.reading_value ? `${item.reading_value}${item.reading_unit ? ` ${item.reading_unit}` : ""}` : null);
      return { label: item.label, section: item.section, type: checklistType(item.item_type), value, done: itemDone(item, photos), note: item.note, who: item.completed_by, at: item.completed_at, photos };
    });
  } else {
    const est = one<{ number: string; company_id: string }>(deps.db, `SELECT number, company_id FROM estimates WHERE id = ?`, ownerId);
    if (!est) throw new ApiError(404, "NOT_FOUND", "Checklist not found.");
    title = `Estimate ${est.number}`;
    companyId = est.company_id;
    rows = many<EstItem>(deps.db, `SELECT * FROM estimate_checklist_items WHERE estimate_id = ? ORDER BY position`, ownerId).map((item) => ({ label: item.label, section: item.section, type: checklistType(item.item_type), value: parseValue(item.value_json), done: itemDone(item, 0), note: item.note, who: item.completed_by, at: item.completed_at, photos: 0 }));
  }
  const company = one<{ name: string; timezone: string | null }>(deps.db, `SELECT name, timezone FROM companies WHERE id = ?`, companyId)!;
  const zone = company.timezone || "America/Chicago";
  const names = new Map(many<{ id: string; name: string }>(deps.db, `SELECT id, name FROM users WHERE company_id = ?`, companyId).map((u) => [u.id, u.name]));
  const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso)) : "");
  // Simple one-column PDF (Helvetica, Letter).
  const W = 612, H = 792, L = 50, R = 562;
  const pages: string[][] = [[]];
  let y = H - 60;
  const page = () => pages[pages.length - 1]!;
  const text = (x: number, yy: number, value: string, size: number, bold = false, gray = false) => page().push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${gray ? "0.4 0.45 0.5" : "0.09 0.12 0.17"} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td (${pdfBytes(value)}) Tj ET`);
  const need = (h: number) => {
    if (y - h < 60) {
      pages.push([]);
      y = H - 60;
    }
  };
  text(L, y, company.name, 16, true);
  y -= 22;
  for (const line of wrap(`Checklist · ${title}`, 11, R - L, true)) {
    text(L, y, line, 11, true);
    y -= 15;
  }
  const doneCount = rows.filter((r) => r.done).length;
  text(L, y, `${doneCount} of ${rows.length} done · printed ${when(deps.now().toISOString())} (${zone.replace("America/", "").replace("_", " ")} time)`, 9, false, true);
  y -= 22;
  let section: string | null = null;
  for (const row of rows) {
    if (row.section && row.section !== section) {
      need(26);
      section = row.section;
      text(L, y, section.toUpperCase(), 9, true, true);
      y -= 16;
    }
    const answer = answerText(row.type, row.value, row.done);
    const labelLines = wrap(row.label, 10.5, R - L - 150);
    const detail = [row.note ? `Note: ${row.note}` : "", row.photos ? `${row.photos} photo${row.photos === 1 ? "" : "s"}` : "", row.who ? `${names.get(row.who) ?? "Someone"} ${when(row.at)}` : ""].filter(Boolean).join(" · ");
    const detailLines = detail ? wrap(detail, 8.5, R - L - 20) : [];
    need(labelLines.length * 14 + detailLines.length * 11 + 10);
    text(L, y, row.done ? "[x]" : "[ ]", 10, true);
    labelLines.forEach((line, i) => text(L + 24, y - i * 14, line, 10.5));
    const aw = textWidth(answer, 10, true);
    text(R - aw, y, answer.slice(0, 60), 10, true);
    y -= labelLines.length * 14;
    for (const line of detailLines) {
      text(L + 24, y, line, 8.5, false, true);
      y -= 11;
    }
    y -= 8;
  }
  if (!rows.length) text(L, y, "No checklist items.", 10, false, true);
  // Assemble.
  const objects: Buffer[] = [];
  const firstPage = 5;
  const kids = pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(" ");
  objects.push(Buffer.from(`1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n`));
  objects.push(Buffer.from(`2 0 obj<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>endobj\n`));
  objects.push(Buffer.from(`3 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>endobj\n`));
  objects.push(Buffer.from(`4 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>endobj\n`));
  pages.forEach((commands, i) => {
    const pageId = firstPage + i * 2;
    if (pages.length > 1) commands.push(`BT /F1 8 Tf 0.4 0.45 0.5 rg ${R - 60} 36 Td (Page ${i + 1} of ${pages.length}) Tj ET`);
    const stream = Buffer.from(commands.join("\n"), "latin1");
    objects.push(Buffer.from(`${pageId} 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${pageId + 1} 0 R /Resources<< /Font<< /F1 3 0 R /F2 4 0 R >> >> >>endobj\n`));
    objects.push(Buffer.concat([Buffer.from(`${pageId + 1} 0 obj<< /Length ${stream.length} >>stream\n`), stream, Buffer.from("\nendstream endobj\n")]));
  });
  let body = Buffer.from("%PDF-1.4\n");
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body = Buffer.concat([body, object]);
  }
  const xref = body.length;
  let trailer = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) trailer += `${String(offset).padStart(10, "0")} 00000 n \n`;
  trailer += `trailer<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return { bytes: Buffer.concat([body, Buffer.from(trailer)]), filename: `checklist-${title.split(" · ")[0]!.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf` };
}

/* ============================== photo markup ============================== */

type Stroke = { color: string; width: number; points: [number, number][] };
const COLORS = new Set(["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ffffff", "#000000"]);

function assertPhotoAccess(db: DB, user: SessionUser, kind: string, photoId: string) {
  if (kind === "job") {
    const row = one<{ job_id: string }>(db, `SELECT job_id FROM photos WHERE id = ? AND company_id = ?`, photoId, user.companyId);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
    assertJobAccess(db, user, row.job_id);
  } else if (kind === "estimate") {
    const row = one<{ estimate_id: string }>(db, `SELECT estimate_id FROM estimate_photos WHERE id = ? AND company_id = ?`, photoId, user.companyId);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
    getEstimate(db, user, row.estimate_id);
  } else throw new ApiError(400, "BAD_KIND", "Unknown photo type.");
}

export function photoMarkup(db: DB, user: SessionUser, kind: string, photoId: string) {
  assertPhotoAccess(db, user, kind, photoId);
  const row = one<{ strokes_json: string; updated_at: string }>(db, `SELECT strokes_json, updated_at FROM photo_markups WHERE photo_id = ? AND kind = ?`, photoId, kind);
  return { strokes: row ? (JSON.parse(row.strokes_json) as Stroke[]) : [], updatedAt: row?.updated_at ?? null };
}

export function savePhotoMarkup(deps: AppDeps, user: SessionUser, kind: string, photoId: string, input: Record<string, unknown>) {
  assertPhotoAccess(deps.db, user, kind, photoId);
  requireFeature(deps.db, user.companyId, "photo_markup");
  const raw = Array.isArray(input.strokes) ? input.strokes.slice(0, 200) : [];
  let pointCount = 0;
  const strokes: Stroke[] = raw.map((item) => {
    const s = (item ?? {}) as Record<string, unknown>;
    const color = COLORS.has(String(s.color)) ? String(s.color) : "#ff3b30";
    const width = Math.min(20, Math.max(1, Number(s.width) || 4));
    const points = (Array.isArray(s.points) ? s.points : []).slice(0, 2000).map((p) => {
      const [x, y] = Array.isArray(p) ? p : [0, 0];
      return [Math.min(1, Math.max(0, Math.round(Number(x) * 10000) / 10000 || 0)), Math.min(1, Math.max(0, Math.round(Number(y) * 10000) / 10000 || 0))] as [number, number];
    });
    pointCount += points.length;
    return { color, width, points };
  }).filter((s) => s.points.length > 0);
  if (pointCount > 20000) throw new ApiError(400, "TOO_BIG", "That drawing is too detailed. Undo a few lines.");
  const now = deps.now().toISOString();
  if (!strokes.length) run(deps.db, `DELETE FROM photo_markups WHERE photo_id = ? AND kind = ? AND company_id = ?`, photoId, kind, user.companyId);
  else run(deps.db, `INSERT INTO photo_markups (photo_id, kind, company_id, strokes_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(photo_id, kind) DO UPDATE SET strokes_json = excluded.strokes_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`, photoId, kind, user.companyId, JSON.stringify(strokes), user.id, now);
  return photoMarkup(deps.db, user, kind, photoId);
}

/** Which photos in a list have markup (so lists can show the drawing without one call per photo). */
export function markupsFor(db: DB, user: SessionUser, kind: string, photoIds: string[]) {
  const out: Record<string, Stroke[]> = {};
  for (const photoId of photoIds.slice(0, 200)) {
    const row = one<{ strokes_json: string }>(db, `SELECT strokes_json FROM photo_markups WHERE photo_id = ? AND kind = ? AND company_id = ?`, photoId, kind, user.companyId);
    if (row) out[photoId] = JSON.parse(row.strokes_json) as Stroke[];
  }
  return { markups: out };
}

/* ============================== team schedule for techs ============================== */

export function teamSchedule(db: DB, user: SessionUser, query: { from?: string | null; days?: string | null }) {
  if (!canDispatch(user.role)) requireFeature(db, user.companyId, "techs_full_schedule");
  const from = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : new Date().toISOString().slice(0, 10);
  const days = Math.min(14, Math.max(1, Number(query.days) || 7));
  const start = new Date(`${from}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() - 1);
  const end = new Date(`${from}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + days + 1);
  const jobs = many<{ id: string; number: string; title: string; status: string; scheduled_start: string; scheduled_end: string | null; city: string | null; assignee_user_id: string | null }>(db,
    `SELECT id, number, title, status, scheduled_start, scheduled_end, city, assignee_user_id FROM jobs WHERE company_id = ? AND scheduled_start >= ? AND scheduled_start < ? ORDER BY scheduled_start`,
    user.companyId, start.toISOString(), end.toISOString());
  const names = new Map(many<{ id: string; name: string }>(db, `SELECT id, name FROM users WHERE company_id = ?`, user.companyId).map((u) => [u.id, u.name]));
  return {
    jobs: jobs.map((job) => {
      const people = many<{ user_id: string }>(db, `SELECT user_id FROM job_assignees WHERE job_id = ?`, job.id).map((r) => r.user_id);
      const ids = people.length ? people : job.assignee_user_id ? [job.assignee_user_id] : [];
      // Read only: no prices, phone numbers or street address.
      return { id: job.id, number: job.number, title: job.title, status: job.status, start: job.scheduled_start, end: job.scheduled_end, city: job.city, people: ids.map((pid) => names.get(pid) ?? "Former member"), mine: ids.includes(user.id) };
    }),
  };
}

/* ============================== leaderboard ============================== */

export function leaderboard(deps: AppDeps, user: SessionUser, period: string | null) {
  requireFeature(deps.db, user.companyId, "tech_leaderboard");
  const finance = canSeeCosts(deps.db, user);
  const data = reports(deps, { ...user, role: "owner" }, period || "this_month") as unknown as { period: { key: string; label: string }; byTeamMember: { userId: string | null; name: string; jobsCompleted: number; hoursWorked: number; hoursOnJobs: number; revenue?: number; avgJobSize?: number }[]; estimators: { userId: string | null; name: string; won: number; winRate: number | null; wonValue?: number }[] };
  const people = data.byTeamMember.filter((row) => row.userId).map((row) => ({
    userId: row.userId, name: row.name, jobsCompleted: row.jobsCompleted, hoursWorked: row.hoursWorked, me: row.userId === user.id,
    ...(finance ? { revenue: row.revenue ?? 0, avgJobSize: row.avgJobSize ?? 0 } : {}),
  }));
  people.sort((a, b) => (finance ? ((b as { revenue?: number }).revenue ?? 0) - ((a as { revenue?: number }).revenue ?? 0) : 0) || b.jobsCompleted - a.jobsCompleted || b.hoursWorked - a.hoursWorked);
  return {
    period: data.period,
    canSeeMoney: finance,
    people: people.map((row, index) => ({ rank: index + 1, ...row })),
    estimators: data.estimators.filter((row) => row.userId).map((row) => ({ name: row.name, won: row.won, winRate: row.winRate, ...(finance ? { wonValue: row.wonValue ?? 0 } : {}) })),
  };
}

/* ============================== language ============================== */

export function setLanguage(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const language = input.language === "es" ? "es" : "en";
  if (language === "es") requireFeature(deps.db, user.companyId, "spanish");
  run(deps.db, `UPDATE users SET language = ? WHERE id = ? AND company_id = ?`, language, user.id, user.companyId);
  return { language };
}

export function userLanguage(db: DB, user: SessionUser): "en" | "es" {
  const row = one<{ language: string | null }>(db, `SELECT language FROM users WHERE id = ?`, user.id);
  return row?.language === "es" && featureOn(db, user.companyId, "spanish") ? "es" : "en";
}

/* ============================== failed text/email alerts ============================== */

export async function runDeliveryAlerts(deps: AppDeps, companyId: string): Promise<number> {
  if (!featureOn(deps.db, companyId, "delivery_alerts")) return 0;
  const since = new Date(deps.now().getTime() - 2 * 86_400_000).toISOString();
  const failed = [
    ...many<{ id: string; customer_id: string; error: string | null; created_at: string }>(deps.db, `SELECT id, customer_id, error, created_at FROM messages WHERE company_id = ? AND status = 'failed' AND created_at > ?`, companyId, since).map((m) => ({ ...m, channel: "Text" })),
    ...many<{ id: string; to_address: string | null; channel: string; created_at: string }>(deps.db, `SELECT id, to_address, channel, created_at FROM outbox_messages WHERE company_id = ? AND status = 'failed' AND created_at > ?`, companyId, since).map((m) => ({ id: m.id, customer_id: null as string | null, error: m.to_address, created_at: m.created_at, channel: m.channel === "email" ? "Email" : "Text" })),
  ];
  let sent = 0;
  const office = many<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND active = 1 AND role IN ('owner','dispatcher')`, companyId).map((u) => u.id);
  for (const item of failed) {
    if (one(deps.db, `SELECT source_id FROM delivery_alerts WHERE source_id = ?`, item.id)) continue;
    run(deps.db, `INSERT INTO delivery_alerts (source_id, company_id, created_at) VALUES (?, ?, ?)`, item.id, companyId, deps.now().toISOString());
    const customer = item.customer_id ? one<{ first_name: string; last_name: string }>(deps.db, `SELECT first_name, last_name FROM customers WHERE id = ?`, item.customer_id) : null;
    const who = customer ? `${customer.first_name} ${customer.last_name}`.trim() : item.error || "a customer";
    await notifyUsers(deps, { companyId, userIds: office, kind: "delivery_failed", refId: item.id, title: `${item.channel} didn't go through`, body: `Your ${item.channel.toLowerCase()} to ${who} wasn't delivered. Call or try again.`, data: item.customer_id ? { customerId: item.customer_id } : {} });
    sent += 1;
  }
  return sent;
}
