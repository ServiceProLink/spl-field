import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB, type SqlValue } from "../db";
import { ApiError } from "./errors";
import { assertPermission } from "./office";
import { canSeeCosts } from "./priceBook";
import type { SessionUser } from "./types";

/**
 * Delete = move to "Recently deleted".
 * The record and everything that only exists because of it (estimate options/lines, job notes/photos/checklist, unpaid invoices…)
 * are snapshotted into `trash`, then removed from the live tables, so every list, report and public link stops showing them
 * without touching each query. Rows that must outlive the record (time-clock hours, expenses, leads, the estimate a job came from)
 * are only unlinked, and relinked on restore. Anything with money already collected is never deleted.
 */

export const TRASH_KINDS = ["customer", "estimate", "job", "invoice", "lead", "event", "price_book_item", "expense", "note", "photo", "time_shift", "lead_source"] as const;
export type TrashKind = (typeof TRASH_KINDS)[number];

type Row = Record<string, SqlValue>;
type Snapshot = { table: string; row: Row };
type Unlink = { table: string; id: string; column: string; value: string };
type Payload = { rows: Snapshot[]; unlinks: Unlink[]; links: Snapshot[] };

const ROOT_TABLE: Record<TrashKind, string> = {
  customer: "customers",
  estimate: "estimates",
  job: "jobs",
  invoice: "invoices",
  lead: "leads",
  event: "calendar_events",
  price_book_item: "price_book_items",
  expense: "expenses",
  note: "notes",
  photo: "photos",
  time_shift: "time_shifts",
  lead_source: "lead_sources",
};

/** Children that go to the trash with their parent (parent table -> [child table, fk column]). */
const CASCADE: Record<string, [string, string][]> = {
  customers: [["estimates", "customer_id"], ["jobs", "customer_id"], ["invoices", "customer_id"], ["messages", "customer_id"]],
  estimates: [["estimate_options", "estimate_id"], ["estimate_activity", "estimate_id"], ["estimate_approvals", "estimate_id"], ["payments", "estimate_id"]],
  estimate_options: [["estimate_lines", "option_id"]],
  jobs: [
    ["job_checklist_items", "job_id"], ["photos", "job_id"], ["notes", "job_id"], ["messages", "job_id"], ["share_links", "job_id"],
    ["signatures", "job_id"], ["time_entries", "job_id"], ["job_events", "job_id"], ["job_costs", "job_id"], ["invoices", "job_id"], ["payments", "job_id"],
    ["job_marketing_assets", "job_id"], ["job_marketing_posts", "job_id"],
  ],
  invoices: [["payments", "invoice_id"]],
  time_shifts: [["time_breaks", "shift_id"], ["time_edit_requests", "shift_id"]],
};

/** Rows that stay but lose their pointer while the parent is in the trash. */
const UNLINK: Record<string, [string, string][]> = {
  customers: [["leads", "customer_id"], ["ai_conversations", "customer_id"]],
  estimates: [["invoices", "estimate_id"], ["ai_conversations", "estimate_id"], ["outbox_messages", "estimate_id"]],
  jobs: [["estimates", "job_id"], ["estimate_requests", "job_id"], ["ai_conversations", "job_id"], ["expenses", "job_id"], ["time_shifts", "job_id"]],
};

/** Integration bookkeeping keyed by local id (QuickBooks links, import links) — removed with the record and put back on restore. */
const LINK_TABLES: { table: string; column: string }[] = [
  { table: "accounting_links", column: "local_id" },
  { table: "import_links", column: "app_id" },
];

const MONEY_KEPT = `status NOT IN ('failed', 'canceled', 'cancelled', 'expired', 'requires_payment', 'pending')`;

function pkOf(table: string, row: Row): string {
  return String(row.id ?? `${table}:${JSON.stringify(row)}`);
}

function collect(db: DB, companyId: string, table: string, rootId: string): Payload {
  const rows: Snapshot[] = [];
  const seen = new Set<string>();
  const unlinks: Unlink[] = [];
  const visit = (tableName: string, row: Row) => {
    const key = `${tableName}:${pkOf(tableName, row)}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ table: tableName, row });
    for (const [child, fk] of CASCADE[tableName] ?? []) {
      for (const childRow of many<Row>(db, `SELECT * FROM ${child} WHERE ${fk} = ? AND company_id = ?`, String(row.id), companyId)) visit(child, childRow);
    }
  };
  const root = one<Row>(db, `SELECT * FROM ${table} WHERE id = ? AND company_id = ?`, rootId, companyId);
  if (!root) throw new ApiError(404, "NOT_FOUND", "That record was not found. It may already be deleted.");
  visit(table, root);
  const gone = new Set(rows.map((item) => `${item.table}:${item.row.id}`));
  for (const item of rows) {
    for (const [other, column] of UNLINK[item.table] ?? []) {
      for (const linked of many<{ id: string }>(db, `SELECT id FROM ${other} WHERE ${column} = ? AND company_id = ?`, String(item.row.id), companyId)) {
        if (gone.has(`${other}:${linked.id}`)) continue;
        unlinks.push({ table: other, id: linked.id, column, value: String(item.row.id) });
      }
    }
  }
  const links: Snapshot[] = [];
  const ids = rows.map((item) => String(item.row.id)).filter(Boolean);
  for (const link of LINK_TABLES) {
    for (const chunk of chunks(ids, 200)) {
      const found = many<Row>(db, `SELECT * FROM ${link.table} WHERE company_id = ? AND ${link.column} IN (${chunk.map(() => "?").join(",")})`, companyId, ...chunk);
      for (const row of found) links.push({ table: link.table, row });
    }
  }
  return { rows, unlinks, links };
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < list.length; index += size) out.push(list.slice(index, index + size));
  return out;
}

function money(value: number) {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function labelFor(kind: TrashKind, row: Row, db: DB): string {
  const customerName = (customerId: SqlValue) => {
    const customer = one<{ first_name: string; last_name: string }>(db, `SELECT first_name, last_name FROM customers WHERE id = ?`, customerId);
    return customer ? `${customer.first_name} ${customer.last_name}`.trim() : "";
  };
  switch (kind) {
    case "customer": return `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || "Customer";
    case "estimate": return `Estimate ${row.number}${customerName(row.customer_id) ? ` · ${customerName(row.customer_id)}` : ""}`;
    case "job": return `Job ${row.number} · ${row.title}${customerName(row.customer_id) ? ` · ${customerName(row.customer_id)}` : ""}`;
    case "invoice": return `Invoice ${row.number}${customerName(row.customer_id) ? ` · ${customerName(row.customer_id)}` : ""}`;
    case "lead": return `Lead ${row.number} · ${`${row.first_name ?? ""} ${row.last_name ?? ""}`.trim()}`;
    case "event": return `Event · ${row.name}`;
    case "price_book_item": return `Price book · ${row.name}`;
    case "expense": return `Expense · ${row.vendor} ${money(Number(row.amount ?? 0))}`;
    case "note": return `Note · ${String(row.body ?? "").slice(0, 60)}`;
    case "photo": return `Photo · ${row.category}`;
    case "time_shift": {
      const person = one<{ name: string }>(db, `SELECT name FROM users WHERE id = ?`, row.user_id);
      return `Time entry · ${person?.name ?? "Team member"} · ${String(row.clock_in).slice(0, 10)}`;
    }
    case "lead_source": return `Lead source · ${row.name}`;
  }
}

function isOffice(user: SessionUser) {
  return canDispatch(user.role);
}

/** Who may delete what. Field techs never delete customers, estimates, jobs or invoices. */
function assertCanDelete(db: DB, user: SessionUser, kind: TrashKind, row: Row) {
  const deny = (message: string) => { throw new ApiError(403, "FORBIDDEN", message); };
  switch (kind) {
    case "customer":
    case "estimate":
    case "job":
    case "invoice":
      if (!isOffice(user)) deny("Only the owner or office can delete that.");
      assertPermission(user, db, "delete_jobs");
      return;
    case "lead":
    case "event":
    case "lead_source":
    case "time_shift":
      if (!isOffice(user)) deny("Only the owner or office can delete that.");
      return;
    case "price_book_item":
      assertPermission(user, db, "manage_price_book");
      return;
    case "expense":
      if (!canSeeCosts(db, user) && row.created_by !== user.id) throw new ApiError(404, "NOT_FOUND", "Expense not found.");
      return;
    case "note":
      if (!isOffice(user) && row.author_id !== user.id) deny("You can delete your own notes. The office can delete any note.");
      return;
    case "photo":
      if (!isOffice(user) && row.taken_by !== user.id) deny("You can delete photos you took. The office can delete any photo.");
      return;
  }
}

export type DeletePreview = {
  kind: TrashKind;
  id: string;
  label: string;
  canDelete: boolean;
  blocked: string | null;
  counts: Record<string, number>;
  warnings: string[];
};

const COUNT_LABELS: Record<string, string> = {
  estimates: "estimates",
  jobs: "jobs",
  invoices: "invoices",
  photos: "photos",
  notes: "notes",
  messages: "messages",
  payments: "payment records",
  job_costs: "job cost lines",
  time_breaks: "breaks",
};

function inspect(db: DB, user: SessionUser, kind: TrashKind, recordId: string) {
  if (!TRASH_KINDS.includes(kind)) throw new ApiError(400, "BAD_KIND", "That can't be deleted here.");
  const table = ROOT_TABLE[kind];
  const payload = collect(db, user.companyId, table, recordId);
  const root = payload.rows[0].row;
  const counts: Record<string, number> = {};
  for (const item of payload.rows.slice(1)) if (COUNT_LABELS[item.table]) counts[item.table] = (counts[item.table] ?? 0) + 1;
  const warnings: string[] = [];
  let blocked: string | null = null;
  const paid = payload.rows.filter((item) => item.table === "payments" && !["failed", "canceled", "cancelled", "expired", "requires_payment", "pending"].includes(String(item.row.status)));
  if (paid.length) {
    const total = paid.reduce((sum, item) => sum + Number(item.row.amount ?? 0), 0);
    blocked = `This has ${money(total)} in recorded payments, so it's kept for your records and can't be deleted. Refund or void the payment first if it was a mistake.`;
  }
  if (!blocked && kind === "time_shift" && (root.status === "open" || !root.clock_out)) blocked = "This person is still clocked in. Clock them out first, then delete the entry.";
  if (kind === "time_shift" && root.status === "approved") warnings.push("This time entry is already approved for payroll.");
  if (kind === "job" && (root.status === "in_progress" || root.started_at) && !root.completed_at) warnings.push("The crew has already started this job.");
  if (kind === "estimate" && root.job_id) warnings.push("This estimate was already copied to a job. The job stays.");
  if ((kind === "customer" || kind === "job") && counts.invoices) warnings.push("Unpaid invoices for it are deleted too.");
  if (payload.links.some((item) => item.table === "accounting_links")) warnings.push("It was synced to your accounting software. Delete it there too if needed.");
  if (payload.unlinks.some((item) => item.table === "time_shifts")) warnings.push("Clock-in hours logged to it are kept for payroll, just no longer tied to this job.");
  if (payload.unlinks.some((item) => item.table === "expenses")) warnings.push("Expenses tied to it are kept, just no longer tied to this job.");
  let canDelete = true;
  try {
    assertCanDelete(db, user, kind, root);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw error;
    canDelete = false;
  }
  return { payload, root, preview: { kind, id: recordId, label: labelFor(kind, root, db), canDelete, blocked, counts, warnings } satisfies DeletePreview };
}

export function previewDelete(db: DB, user: SessionUser, kind: TrashKind, recordId: string): DeletePreview {
  return inspect(db, user, kind, recordId).preview;
}

export function trashRecord(db: DB, user: SessionUser, kind: TrashKind, recordId: string) {
  const { payload, root, preview } = inspect(db, user, kind, recordId);
  assertCanDelete(db, user, kind, root);
  if (preview.blocked) throw new ApiError(409, kind === "time_shift" && !preview.blocked.includes("payments") ? "STILL_CLOCKED_IN" : "HAS_PAYMENTS", preview.blocked);
  const trashId = id("trash");
  const now = new Date().toISOString();
  tx(db, () => {
    for (const unlink of payload.unlinks) run(db, `UPDATE ${unlink.table} SET ${unlink.column} = NULL WHERE id = ? AND company_id = ?`, unlink.id, user.companyId);
    for (const link of payload.links) {
      const column = LINK_TABLES.find((item) => item.table === link.table)!.column;
      run(db, `DELETE FROM ${link.table} WHERE company_id = ? AND ${column} = ?`, user.companyId, String(link.row[column]));
    }
    for (const item of [...payload.rows].reverse()) run(db, `DELETE FROM ${item.table} WHERE id = ? AND company_id = ?`, String(item.row.id), user.companyId);
    if (kind === "time_shift") run(db, `INSERT INTO time_audit (id, company_id, shift_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, 'deleted', ?, ?)`, id("tau"), user.companyId, recordId, user.id, `Deleted by ${user.name}`, now);
    run(
      db,
      `INSERT INTO trash (id, company_id, kind, record_id, label, summary_json, payload_json, deleted_by, deleted_by_name, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      trashId, user.companyId, kind, recordId, preview.label, JSON.stringify({ counts: preview.counts }), JSON.stringify(payload), user.id, user.name, now,
    );
  });
  return { deleted: true, trashId, label: preview.label };
}

function assertTrashAccess(db: DB, user: SessionUser, kind: string, deletedBy: string | null) {
  if (isOffice(user)) return;
  // Crew can bring back only their own notes, photos and expenses.
  if ((kind === "note" || kind === "photo" || kind === "expense") && deletedBy === user.id) return;
  throw new ApiError(403, "FORBIDDEN", "Only the owner or office can restore that.");
}

export function listTrash(db: DB, user: SessionUser) {
  const rows = many<{ id: string; kind: string; record_id: string; label: string; summary_json: string; deleted_by: string | null; deleted_by_name: string | null; deleted_at: string }>(
    db,
    `SELECT id, kind, record_id, label, summary_json, deleted_by, deleted_by_name, deleted_at FROM trash
      WHERE company_id = ? AND restored_at IS NULL AND purged_at IS NULL ${isOffice(user) ? "" : "AND deleted_by = ? AND kind IN ('note', 'photo', 'expense')"}
      ORDER BY deleted_at DESC LIMIT 500`,
    ...(isOffice(user) ? [user.companyId] : [user.companyId, user.id]),
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    recordId: row.record_id,
    label: row.label,
    counts: (JSON.parse(row.summary_json || "{}") as { counts?: Record<string, number> }).counts ?? {},
    deletedBy: row.deleted_by_name,
    deletedAt: row.deleted_at,
  }));
}

export function restoreTrash(db: DB, user: SessionUser, trashId: string) {
  const entry = one<{ id: string; kind: string; record_id: string; label: string; payload_json: string | null; deleted_by: string | null; restored_at: string | null; purged_at: string | null }>(
    db,
    `SELECT * FROM trash WHERE id = ? AND company_id = ?`,
    trashId,
    user.companyId,
  );
  if (!entry || entry.restored_at || entry.purged_at || !entry.payload_json) throw new ApiError(404, "NOT_FOUND", "Nothing to restore. It may already be restored or permanently deleted.");
  assertTrashAccess(db, user, entry.kind, entry.deleted_by);
  const payload = JSON.parse(entry.payload_json) as Payload;
  try {
    tx(db, () => {
      for (const item of payload.rows) insertRow(db, item);
      for (const link of payload.links) insertRow(db, link, true);
      for (const unlink of payload.unlinks) run(db, `UPDATE ${unlink.table} SET ${unlink.column} = ? WHERE id = ? AND company_id = ? AND ${unlink.column} IS NULL`, unlink.value, unlink.id, user.companyId);
      if (entry.kind === "time_shift") run(db, `INSERT INTO time_audit (id, company_id, shift_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, 'restored', ?, ?)`, id("tau"), user.companyId, entry.record_id, user.id, `Restored by ${user.name}`, new Date().toISOString());
      run(db, `UPDATE trash SET restored_at = ?, restored_by = ?, payload_json = NULL WHERE id = ? AND company_id = ?`, new Date().toISOString(), user.id, entry.id, user.companyId);
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const message = String((error as Error)?.message ?? "");
    if (/FOREIGN KEY/i.test(message)) throw new ApiError(409, "RESTORE_PARENT_FIRST", "Restore the customer or job it belonged to first, then try again.");
    if (/UNIQUE/i.test(message)) throw new ApiError(409, "RESTORE_CONFLICT", "Something with the same number already exists, so this can't be restored automatically.");
    throw error;
  }
  return { restored: true, kind: entry.kind, recordId: entry.record_id, label: entry.label };
}

function insertRow(db: DB, item: Snapshot, ignoreExisting = false) {
  const columns = Object.keys(item.row);
  const known = new Set(many<{ name: string }>(db, `PRAGMA table_info(${item.table})`).map((column) => column.name));
  const usable = columns.filter((column) => known.has(column));
  // A job restored after its crew was deleted comes back with no crew instead of failing.
  if (item.table === "jobs" && item.row.crew_id && !one(db, `SELECT id FROM crews WHERE id = ?`, item.row.crew_id as string)) item.row.crew_id = null;
  run(db, `INSERT ${ignoreExisting ? "OR IGNORE " : ""}INTO ${item.table} (${usable.join(", ")}) VALUES (${usable.map(() => "?").join(", ")})`, ...usable.map((column) => item.row[column]));
}

/** Owner only: drop the saved copy so it can never be restored. */
export function purgeTrash(db: DB, user: SessionUser, trashId: string) {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can permanently delete.");
  const entry = one<{ id: string }>(db, `SELECT id FROM trash WHERE id = ? AND company_id = ? AND restored_at IS NULL AND purged_at IS NULL`, trashId, user.companyId);
  if (!entry) throw new ApiError(404, "NOT_FOUND", "Not in Recently deleted.");
  run(db, `UPDATE trash SET purged_at = ?, payload_json = NULL WHERE id = ? AND company_id = ?`, new Date().toISOString(), entry.id, user.companyId);
  return { purged: true };
}

export { MONEY_KEPT };
