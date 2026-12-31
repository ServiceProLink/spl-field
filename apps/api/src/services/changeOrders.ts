/**
 * Job change orders: line adjustments, customer e-sign (in person or share link), PDF, job total.
 * Hidden unless Settings > Features > Change orders is on.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { renderChangeOrderPdf } from "./changeOrderDocument";
import { ApiError } from "./errors";
import { requireFeature } from "./features";
import { getJobDetail, listJobLines } from "./jobs";
import { publicWebUrl } from "./payments";
import type { AppDeps, SessionUser } from "./types";

type CoRow = {
  id: string;
  company_id: string;
  job_id: string;
  number: string;
  status: string;
  title: string;
  notes: string | null;
  public_token: string;
  subtotal: number;
  total: number;
  previous_job_total: number | null;
  new_job_total: number | null;
  signature_data: string | null;
  signer_name: string | null;
  signed_at: string | null;
  signed_via: string | null;
  pdf_path: string | null;
  created_at: string;
  updated_at: string;
};

type LineRow = {
  id: string;
  position: number;
  kind: string;
  name: string;
  description: string | null;
  unit: string | null;
  qty: number;
  unit_price: number;
  action: string;
};

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function lineTotal(line: { qty: number; unit_price?: number; unitPrice?: number; action: string }): number {
  const raw = money((Number(line.qty) || 0) * (Number(line.unitPrice ?? line.unit_price) || 0));
  return line.action === "remove" ? -Math.abs(raw) : raw;
}

function nextNumber(db: DB, companyId: string): string {
  const n = (one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM change_orders WHERE company_id = ?`, companyId)?.n ?? 0) + 1;
  return `CO-${String(n).padStart(4, "0")}`;
}

function linesFor(db: DB, changeOrderId: string) {
  return many<LineRow>(db, `SELECT * FROM change_order_lines WHERE change_order_id = ? ORDER BY position`, changeOrderId).map((line) => ({
    id: line.id,
    position: line.position,
    kind: line.kind,
    name: line.name,
    description: line.description,
    unit: line.unit,
    qty: Number(line.qty) || 0,
    unitPrice: Number(line.unit_price) || 0,
    action: line.action,
    total: lineTotal(line),
  }));
}

function present(deps: AppDeps, row: CoRow) {
  const lines = linesFor(deps.db, row.id);
  return {
    id: row.id,
    jobId: row.job_id,
    number: row.number,
    status: row.status,
    title: row.title,
    notes: row.notes,
    publicToken: row.public_token,
    publicUrl: `${publicWebUrl(deps)}/co/${row.public_token}`,
    lines,
    subtotal: Number(row.subtotal) || 0,
    total: Number(row.total) || 0,
    previousJobTotal: row.previous_job_total,
    newJobTotal: row.new_job_total,
    signerName: row.signer_name,
    signedAt: row.signed_at,
    signedVia: row.signed_via,
    hasSignature: Boolean(row.signature_data),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function load(db: DB, companyId: string, changeOrderId: string): CoRow {
  const row = one<CoRow>(db, `SELECT * FROM change_orders WHERE id = ? AND company_id = ?`, changeOrderId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Change order not found.");
  return row;
}

function cleanLines(input: unknown) {
  const list = Array.isArray(input) ? input : [];
  if (!list.length) throw new ApiError(400, "NO_LINES", "Add at least one change-order line.");
  return list.slice(0, 40).map((raw, index) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const name = String(item.name ?? "").trim().slice(0, 120);
    if (!name) throw new ApiError(400, "BAD_LINE", `Line ${index + 1} needs a name.`);
    const action = item.action === "remove" || item.action === "adjust" ? item.action : "add";
    return {
      kind: item.kind === "material" ? "material" : "service",
      name,
      description: typeof item.description === "string" ? item.description.trim().slice(0, 400) : null,
      unit: typeof item.unit === "string" ? item.unit.trim().slice(0, 40) : "each",
      qty: Number(item.qty) || 0,
      unitPrice: Number(item.unitPrice ?? item.unit_price) || 0,
      action,
    };
  });
}

function writeLines(db: DB, companyId: string, changeOrderId: string, lines: ReturnType<typeof cleanLines>) {
  run(db, `DELETE FROM change_order_lines WHERE change_order_id = ? AND company_id = ?`, changeOrderId, companyId);
  lines.forEach((line, index) => {
    run(
      db,
      `INSERT INTO change_order_lines (id, company_id, change_order_id, position, kind, name, description, unit, qty, unit_price, action)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id("coline"), companyId, changeOrderId, index + 1, line.kind, line.name, line.description, line.unit, line.qty, line.unitPrice, line.action,
    );
  });
  const total = money(lines.reduce((sum, line) => sum + lineTotal(line), 0));
  run(db, `UPDATE change_orders SET subtotal = ?, total = ?, updated_at = ? WHERE id = ? AND company_id = ?`, total, total, new Date().toISOString(), changeOrderId, companyId);
  return total;
}

function jobTotal(db: DB, jobId: string): number {
  const job = one<{ monetary_value: number | null }>(db, `SELECT monetary_value FROM jobs WHERE id = ?`, jobId);
  const lines = listJobLines(db, jobId);
  if (lines.length) return money(lines.reduce((sum, line) => sum + line.total, 0));
  return money(Number(job?.monetary_value) || 0);
}

async function savePdf(deps: AppDeps, row: CoRow) {
  const company = one<{ name: string; shop_phone: string | null }>(deps.db, `SELECT name, shop_phone FROM companies WHERE id = ?`, row.company_id);
  const job = one<{ number: string; customer_id: string }>(deps.db, `SELECT number, customer_id FROM jobs WHERE id = ?`, row.job_id);
  const customer = job ? one<{ first_name: string; last_name: string }>(deps.db, `SELECT first_name, last_name FROM customers WHERE id = ?`, job.customer_id) : null;
  const lines = linesFor(deps.db, row.id);
  const bytes = await renderChangeOrderPdf(
    { name: company?.name ?? "SPL Field", phone: company?.shop_phone ?? null },
    {
      number: row.number,
      title: row.title,
      jobNumber: job?.number ?? "",
      customerName: customer ? `${customer.first_name} ${customer.last_name}`.trim() : "Customer",
      notes: row.notes,
      lines,
      previousJobTotal: Number(row.previous_job_total) || 0,
      changeTotal: Number(row.total) || 0,
      newJobTotal: Number(row.new_job_total) || money((Number(row.previous_job_total) || 0) + (Number(row.total) || 0)),
      signerName: row.signer_name,
      signedAt: row.signed_at,
    },
  );
  const dir = path.join(deps.uploadDir, row.company_id, "change-orders");
  mkdirSync(dir, { recursive: true });
  const pdfPath = path.join(dir, `${row.id}.pdf`);
  writeFileSync(pdfPath, bytes);
  run(deps.db, `UPDATE change_orders SET pdf_path = ? WHERE id = ? AND company_id = ?`, pdfPath, row.id, row.company_id);
  return pdfPath;
}

function applyToJob(db: DB, row: CoRow) {
  const previous = jobTotal(db, row.job_id);
  const lines = linesFor(db, row.id);
  const start = one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM job_lines WHERE job_id = ?`, row.job_id)?.n ?? 0;
  tx(db, () => {
    lines.forEach((line, index) => {
      if (line.action === "remove") return;
      run(
        db,
        `INSERT INTO job_lines (id, company_id, job_id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL)`,
        id("jline"), row.company_id, row.job_id, start + index + 1, line.kind, `${row.number}: ${line.name}`, line.description, "Change order", line.unit, line.qty, line.unitPrice,
      );
    });
    const next = money(previous + (Number(row.total) || 0));
    run(db, `UPDATE jobs SET monetary_value = ?, updated_at = ? WHERE id = ? AND company_id = ?`, next, new Date().toISOString(), row.job_id, row.company_id);
    run(db, `UPDATE change_orders SET previous_job_total = ?, new_job_total = ?, status = 'approved', updated_at = ? WHERE id = ? AND company_id = ?`, previous, next, new Date().toISOString(), row.id, row.company_id);
  });
}

export function listChangeOrders(deps: AppDeps, user: SessionUser, jobId: string) {
  requireFeature(deps.db, user.companyId, "changeOrders");
  getJobDetail(deps.db, user, jobId);
  const rows = many<CoRow>(deps.db, `SELECT * FROM change_orders WHERE company_id = ? AND job_id = ? ORDER BY created_at DESC`, user.companyId, jobId);
  return { changeOrders: rows.map((row) => present(deps, row)), jobTotal: jobTotal(deps.db, jobId) };
}

export function createChangeOrder(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "changeOrders");
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can create a change order.");
  getJobDetail(deps.db, user, jobId);
  const title = String(input.title ?? "Change order").trim().slice(0, 120) || "Change order";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 1000) : null;
  const lines = cleanLines(input.lines);
  const now = deps.now().toISOString();
  const rowId = id("co");
  const token = randomBytes(18).toString("base64url");
  run(
    deps.db,
    `INSERT INTO change_orders (id, company_id, job_id, number, status, title, notes, public_token, subtotal, total, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, 0, 0, ?, ?, ?)`,
    rowId, user.companyId, jobId, nextNumber(deps.db, user.companyId), title, notes, token, user.id, now, now,
  );
  writeLines(deps.db, user.companyId, rowId, lines);
  return { changeOrder: present(deps, load(deps.db, user.companyId, rowId)) };
}

export function updateChangeOrder(deps: AppDeps, user: SessionUser, changeOrderId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "changeOrders");
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit a change order.");
  const row = load(deps.db, user.companyId, changeOrderId);
  if (row.status === "approved") throw new ApiError(409, "SIGNED", "This change order is already signed.");
  if (typeof input.title === "string") run(deps.db, `UPDATE change_orders SET title = ? WHERE id = ? AND company_id = ?`, input.title.trim().slice(0, 120) || row.title, row.id, user.companyId);
  if (input.notes !== undefined) run(deps.db, `UPDATE change_orders SET notes = ? WHERE id = ? AND company_id = ?`, typeof input.notes === "string" ? input.notes.trim().slice(0, 1000) : null, row.id, user.companyId);
  if (input.lines) writeLines(deps.db, user.companyId, row.id, cleanLines(input.lines));
  run(deps.db, `UPDATE change_orders SET updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.id, user.companyId);
  return { changeOrder: present(deps, load(deps.db, user.companyId, row.id)) };
}

export function sendChangeOrder(deps: AppDeps, user: SessionUser, changeOrderId: string) {
  requireFeature(deps.db, user.companyId, "changeOrders");
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can send a change order.");
  const row = load(deps.db, user.companyId, changeOrderId);
  if (row.status === "approved") throw new ApiError(409, "SIGNED", "This change order is already signed.");
  run(deps.db, `UPDATE change_orders SET status = 'sent', updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.id, user.companyId);
  return { changeOrder: present(deps, load(deps.db, user.companyId, row.id)) };
}

async function signRow(deps: AppDeps, row: CoRow, input: Record<string, unknown>, via: "in_person" | "link") {
  if (row.status === "approved") throw new ApiError(409, "SIGNED", "This change order is already signed.");
  const signer = String(input.signerName ?? input.name ?? "").trim().slice(0, 80);
  if (signer.length < 2) throw new ApiError(400, "NAME_REQUIRED", "Enter the customer's name.");
  const signature = String(input.signatureData ?? input.signature ?? "").trim();
  if (signature.length < 8) throw new ApiError(400, "SIGNATURE_REQUIRED", "The customer needs to sign.");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE change_orders SET signature_data = ?, signer_name = ?, signed_at = ?, signed_via = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    signature.slice(0, 200_000), signer, now, via, now, row.id, row.company_id,
  );
  applyToJob(deps.db, load(deps.db, row.company_id, row.id));
  const signed = load(deps.db, row.company_id, row.id);
  await savePdf(deps, signed);
  return { changeOrder: present(deps, load(deps.db, row.company_id, row.id)) };
}

export async function signChangeOrderInPerson(deps: AppDeps, user: SessionUser, changeOrderId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "changeOrders");
  const row = load(deps.db, user.companyId, changeOrderId);
  getJobDetail(deps.db, user, row.job_id);
  return signRow(deps, row, input, "in_person");
}

export function publicChangeOrder(deps: AppDeps, token: string) {
  const row = one<CoRow>(deps.db, `SELECT * FROM change_orders WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "This change order isn't available.");
  requireFeature(deps.db, row.company_id, "changeOrders");
  const company = one<{ name: string; slug: string; shop_phone: string | null }>(deps.db, `SELECT name, slug, shop_phone FROM companies WHERE id = ?`, row.company_id);
  const job = one<{ number: string; title: string }>(deps.db, `SELECT number, title FROM jobs WHERE id = ?`, row.job_id);
  return {
    company: { name: company?.name ?? "SPL Field", phone: company?.shop_phone ?? null, slug: company?.slug ?? "" },
    job: { number: job?.number ?? "", title: job?.title ?? "" },
    changeOrder: present(deps, row),
  };
}

export async function signPublicChangeOrder(deps: AppDeps, token: string, input: Record<string, unknown>) {
  const row = one<CoRow>(deps.db, `SELECT * FROM change_orders WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "This change order isn't available.");
  requireFeature(deps.db, row.company_id, "changeOrders");
  return signRow(deps, row, input, "link");
}

export async function changeOrderPdf(deps: AppDeps, user: SessionUser | null, idOrToken: string, publicToken = false) {
  const row = publicToken
    ? one<CoRow>(deps.db, `SELECT * FROM change_orders WHERE public_token = ?`, idOrToken)
    : user
      ? load(deps.db, user.companyId, idOrToken)
      : undefined;
  if (!row) throw new ApiError(404, "NOT_FOUND", "Change order not found.");
  requireFeature(deps.db, row.company_id, "changeOrders");
  if (user && !publicToken) getJobDetail(deps.db, user, row.job_id);
  const pdfPath = row.pdf_path ?? (await savePdf(deps, row));
  return { path: pdfPath, number: row.number };
}
