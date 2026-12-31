/**
 * Data importer (demo): Housecall Pro (CSV exports or read-only API) and any other tool's CSV via the
 * column-mapping screen (Jobber, spreadsheets...). Generic CSVs use their own link namespace ("csv") and IMP- numbers.
 *
 * - Targets one company_id.
 * - Idempotent: every HCP record is keyed (job/estimate/invoice number, else HCP id; customers by HCP id, else
 *   phone/email/name) in import_links, so a re-run updates instead of duplicating.
 * - Dry run = the exact same code inside a transaction that is rolled back, so the preview counts are real.
 * - Customers dedupe by phone (any of mobile/home/work) or email, both inside the file and against customers
 *   already in the app (existing customers are linked and only blank fields are filled).
 * - Rollback deletes everything one batch created (payments, invoices, estimates, notes, jobs, customers).
 * - Never sends anything: imported jobs have automatic reminders off.
 */
import { randomBytes } from "node:crypto";
import { normalizePhone } from "@serviceprolink/shared";
import { jobAssigneeIds } from "../assignees";
import { id as newId, many, one, run, type DB } from "../../db";
import type { HcpAddress, HcpCustomer, HcpCustomerRef, HcpDataset, HcpEmployeeRef, HcpEstimate, HcpInvoice, HcpJob, HcpLine } from "./types";

const LIST_CAP = 100;

export type JobStatusMap = { status: "scheduled" | "en_route" | "in_progress" | "complete"; skip?: "canceled"; unknown?: boolean };

/**
 * Completion date stored for an imported job. Housecall Pro job exports often have no completed date and no
 * scheduled end, so a finished job is dated from the appointment or when it was created — never left null for
 * reporting to treat the import clock (`updated_at`) as the day the work was done.
 */
export function importedCompletedAt(job: Pick<HcpJob, "completedAt" | "scheduledEnd" | "scheduledStart" | "createdAt">, status: string): string | null {
  if (status !== "complete") return null;
  return job.completedAt ?? job.scheduledEnd ?? job.scheduledStart ?? job.createdAt ?? null;
}

/** HCP job statuses (API: needs scheduling/unscheduled, scheduled, in progress, complete rated/unrated, user/pro canceled; CSV: Unscheduled, Scheduled, In progress, Completed/Done, Canceled). */
export function mapJobStatus(raw: string | null, completedAt?: string | null): JobStatusMap {
  const text = (raw ?? "").toLowerCase().replace(/_/g, " ").trim();
  if (/cancel/.test(text)) return { status: "complete", skip: "canceled" };
  if (/complete|done|finish|paid/.test(text)) return { status: "complete" };
  if (/on my way|en route|enroute/.test(text)) return { status: "en_route" };
  if (/in progress|started|working/.test(text)) return { status: "in_progress" };
  if (/unscheduled|needs scheduling|scheduled/.test(text)) return { status: "scheduled" };
  if (!text) return { status: completedAt ? "complete" : "scheduled" };
  return { status: completedAt ? "complete" : "scheduled", unknown: true };
}

/** App estimate statuses: unscheduled, scheduled, awaiting_approval, customer_approved, declined, lost. */
export function mapEstimateStatus(estimate: Pick<HcpEstimate, "status" | "outcome" | "options" | "scheduledStart">): { status: string; unknown?: boolean } {
  const outcome = (estimate.outcome ?? "").toLowerCase();
  const text = (estimate.status ?? "").toLowerCase().replace(/_/g, " ").trim();
  const approvals = estimate.options.map((option) => (option.approval ?? "").toLowerCase());
  if (/won|approved|accepted/.test(outcome) || approvals.some((item) => /approved|accepted/.test(item)) || /approved|accepted|won/.test(text)) return { status: "customer_approved" };
  // Expired/canceled estimates are "lost" (never approved), even though HCP's Outcome column says "lost" for them too.
  if (/expired|cancel/.test(text) && !/won|approved|accepted/.test(outcome)) return { status: "lost" };
  if (/lost|declined|rejected/.test(outcome) || (approvals.length && approvals.every((item) => /declined|rejected/.test(item))) || /declined|rejected|lost/.test(text)) return { status: "declined" };
  if (/sent|awaiting|pending|complete|done|finish|open/.test(text)) return { status: "awaiting_approval" };
  if (/in progress|on my way/.test(text)) return { status: "scheduled" };
  if (/unscheduled|needs scheduling/.test(text)) return { status: "unscheduled" };
  if (/scheduled/.test(text)) return { status: "scheduled" };
  return { status: estimate.scheduledStart ? "scheduled" : "unscheduled", unknown: Boolean(text) };
}

export type ImportOptions = {
  companyId: string;
  dataset: HcpDataset;
  dryRun: boolean;
  actorId: string | null;
  now: Date;
  /** Manual tech mapping: HCP employee name (or email) -> app user id. */
  techMap?: Record<string, string>;
  includeCanceled?: boolean;
};


export type PaymentsExportSummary = {
  paymentRows: number;
  invoices: number;
  matchedToJob: number;
  matchedBy: Record<string, number>;
  notMatchedToJob: number;
  customersMatchedByName: number;
  customersCreated: number;
  gross: number;
  refunds: number;
  refundCount: number;
  net: number;
  fees: number;
  tips: number;
  openInvoices: number;
  /** Payments-export invoices that could not be tied to one job (customer only). */
  unmatched: { invoice: string; customer: string; paid: number; status: string; reason: string }[];
};

type Counter = { create: number; update: number; skipped: number };
export type ImportReport = {
  batchId: string | null;
  dryRun: boolean;
  source: "csv" | "api";
  label: string;
  companyId: string;
  files: HcpDataset["files"];
  counts: {
    customers: Counter & { matchedExisting: number; duplicatesInFile: number; createdFromRecords: number };
    jobs: Counter & { canceled: number; deleted: number };
    estimates: Counter;
    invoices: Counter;
    payments: number;
    notes: number;
    leadSources: number;
  };
  duplicates: { name: string; matched: string; by: string; existing: boolean }[];
  /** Customers that share a phone/email but have clearly different names: kept as separate customers, listed for review. */
  phoneConflicts: { name: string; sharesContactWith: string; by: string; existing: boolean }[];
  /** Housecall Pro Payments export: how the invoices/payments were read and matched. */
  paymentsExport: PaymentsExportSummary | null;
  techs: { matched: { hcp: string; user: string; by: string }[]; unmatched: { hcp: string; records: number }[] };
  statuses: { kind: "job" | "estimate"; hcp: string; app: string; count: number }[];
  unmapped: HcpDataset["unmapped"];
  warnings: string[];
  errors: { entity: string; ref: string; message: string }[];
  attachments: HcpDataset["attachments"];
  totals: { invoiced: number; paid: number; open: number };
};

type LinkRow = { app_id: string; created_by_batch: number; batch_id: string };
type UserRow = { id: string; name: string; email: string };
type CustomerRow = { id: string; first_name: string; last_name: string; phone: string | null; alt_phone: string | null; email: string | null };

class Run {
  report: ImportReport;
  private byPhone = new Map<string, string[]>();
  private byEmail = new Map<string, string[]>();
  private byName = new Map<string, string[]>();
  /** Customers already produced by an earlier row of this same import (created or matched). */
  private seenInFile = new Set<string>();
  private customerNames = new Map<string, string>();
  private users: UserRow[];
  private techMatched = new Map<string, { user: UserRow; by: string }>();
  private techUnmatched = new Map<string, number>();
  private statusCounts = new Map<string, number>();
  private jobByEstimate = new Map<string, string>();
  private leadSources = new Set<string>();
  /** Jobs from this import's files, by HCP job number, for matching Payments-export invoices to jobs. */
  private jobInfo = new Map<string, { customerId: string; customerName: string; amount: number | null; due: number | null; zip: string | null; status: string | null }>();
  private paymentsJobsClaimed = new Map<string, string>();
  private officeId: string | null;
  private stamp: string;
  private system: string;
  private prefix: string;
  private label: string;

  constructor(
    private db: DB,
    private opts: ImportOptions,
    private batchId: string,
  ) {
    this.stamp = opts.now.toISOString();
    this.system = opts.dataset.system;
    this.prefix = opts.dataset.system === "hcp" ? "HCP" : "IMP";
    this.label = opts.dataset.label;
    this.report = {
      batchId: opts.dryRun ? null : batchId,
      dryRun: opts.dryRun,
      source: opts.dataset.source,
      label: opts.dataset.label,
      companyId: opts.companyId,
      files: opts.dataset.files,
      counts: {
        customers: { create: 0, update: 0, skipped: 0, matchedExisting: 0, duplicatesInFile: 0, createdFromRecords: 0 },
        jobs: { create: 0, update: 0, skipped: 0, canceled: 0, deleted: 0 },
        estimates: { create: 0, update: 0, skipped: 0 },
        invoices: { create: 0, update: 0, skipped: 0 },
        payments: 0,
        notes: 0,
        leadSources: 0,
      },
      duplicates: [],
      phoneConflicts: [],
      paymentsExport: null,
      techs: { matched: [], unmatched: [] },
      statuses: [],
      unmapped: opts.dataset.unmapped,
      warnings: [...opts.dataset.warnings],
      errors: [...opts.dataset.errors],
      attachments: { ...opts.dataset.attachments },
      totals: { invoiced: 0, paid: 0, open: 0 },
    };
    for (const row of many<CustomerRow>(db, `SELECT id, first_name, last_name, phone, alt_phone, email FROM customers WHERE company_id = ?`, opts.companyId)) this.index(row);
    this.users = many<UserRow>(db, `SELECT id, name, email FROM users WHERE company_id = ? AND active = 1 AND deleted_at IS NULL`, opts.companyId);
    for (const row of many<{ name: string }>(db, `SELECT name FROM lead_sources WHERE company_id = ?`, opts.companyId)) this.leadSources.add(row.name.toLowerCase());
    this.officeId =
      one<{ default_office_id: string | null }>(db, `SELECT default_office_id FROM companies WHERE id = ?`, opts.companyId)?.default_office_id ??
      one<{ id: string }>(db, `SELECT id FROM offices WHERE company_id = ? ORDER BY name LIMIT 1`, opts.companyId)?.id ??
      null;
  }

  /* ------------------------------------------------------------ helpers */

  private index(row: CustomerRow) {
    for (const phone of [row.phone, row.alt_phone]) {
      const normalized = normalizePhone(phone);
      if (normalized) this.addIndex(this.byPhone, normalized, row.id);
    }
    if (row.email) this.addIndex(this.byEmail, row.email.toLowerCase(), row.id);
    const name = `${row.first_name} ${row.last_name}`.trim().toLowerCase();
    if (name) this.byName.set(name, [...(this.byName.get(name) ?? []), row.id]);
    this.customerNames.set(row.id, `${row.first_name} ${row.last_name}`.trim());
  }

  private addIndex(map: Map<string, string[]>, key: string, id: string) {
    const list = map.get(key) ?? [];
    if (!list.includes(id)) list.push(id);
    map.set(key, list);
  }

  /** Remember every phone/email a record carried, so later rows with the same contact dedupe to the same customer. */
  private alias(appId: string, phones: (string | null)[], email: string | null) {
    for (const phone of phones) {
      const normalized = normalizePhone(phone);
      if (normalized) this.addIndex(this.byPhone, normalized, appId);
    }
    if (email) this.addIndex(this.byEmail, email.toLowerCase(), appId);
  }

  private link(entity: string, key: string): LinkRow | undefined {
    return one<LinkRow>(this.db, `SELECT app_id, created_by_batch, batch_id FROM import_links WHERE company_id = ? AND source_system = ? AND entity = ? AND external_key = ?`, this.opts.companyId, this.system, entity, key);
  }

  private setLink(entity: string, key: string, table: string, appId: string, created: boolean) {
    run(
      this.db,
      `INSERT INTO import_links (company_id, source_system, entity, external_key, app_table, app_id, batch_id, created_by_batch, last_batch_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(company_id, source_system, entity, external_key) DO UPDATE SET app_id = excluded.app_id, last_batch_id = excluded.last_batch_id, updated_at = excluded.updated_at`,
      this.opts.companyId,
      this.system,
      entity,
      key,
      table,
      appId,
      this.batchId,
      created ? 1 : 0,
      this.batchId,
      this.stamp,
      this.stamp,
    );
  }

  private exists(table: string, appId: string): boolean {
    return Boolean(one(this.db, `SELECT 1 AS x FROM ${table} WHERE id = ? AND company_id = ?`, appId, this.opts.companyId));
  }

  private status(kind: "job" | "estimate", hcp: string | null, app: string) {
    const key = `${kind}\u0000${hcp || "(blank)"}\u0000${app}`;
    this.statusCounts.set(key, (this.statusCounts.get(key) ?? 0) + 1);
  }

  private guarded(entity: string, ref: string, fn: () => void) {
    this.db.exec("SAVEPOINT hcp_record");
    try {
      fn();
      this.db.exec("RELEASE hcp_record");
    } catch (error) {
      this.db.exec("ROLLBACK TO hcp_record");
      this.db.exec("RELEASE hcp_record");
      this.report.errors.push({ entity, ref, message: error instanceof Error ? error.message : String(error) });
    }
  }

  private ensureLeadSource(name: string | null) {
    if (!name || this.leadSources.has(name.toLowerCase())) return;
    run(this.db, `INSERT INTO lead_sources (id, company_id, name) VALUES (?, ?, ?)`, newId("lsrc"), this.opts.companyId, name);
    this.leadSources.add(name.toLowerCase());
    this.report.counts.leadSources += 1;
  }

  private matchTech(employee: HcpEmployeeRef): UserRow | null {
    const label = employee.name || employee.email || "";
    if (!label) return null;
    const cached = this.techMatched.get(label);
    if (cached) return cached.user;
    const manual = this.opts.techMap?.[label] ?? (employee.email ? this.opts.techMap?.[employee.email] : undefined);
    let found: { user: UserRow; by: string } | null = null;
    if (manual) {
      const user = this.users.find((item) => item.id === manual);
      if (user) found = { user, by: "manual" };
    }
    if (!found && employee.email) {
      const user = this.users.find((item) => item.email.toLowerCase() === employee.email);
      if (user) found = { user, by: "email" };
    }
    if (!found && employee.name) {
      const name = employee.name.toLowerCase().replace(/\s+/g, " ").trim();
      const exact = this.users.filter((item) => item.name.toLowerCase().replace(/\s+/g, " ").trim() === name);
      if (exact.length === 1) found = { user: exact[0], by: "name" };
      else if (!exact.length && !name.includes(" ")) {
        const first = this.users.filter((item) => item.name.toLowerCase().split(" ")[0] === name);
        if (first.length === 1) found = { user: first[0], by: "first name" };
      }
    }
    if (found) {
      this.techMatched.set(label, found);
      return found.user;
    }
    this.techUnmatched.set(label, (this.techUnmatched.get(label) ?? 0) + 1);
    return null;
  }

  private firstTech(employees: HcpEmployeeRef[]): string | null {
    let first: string | null = null;
    for (const employee of employees) {
      const user = this.matchTech(employee);
      if (user && !first) first = user.id;
    }
    return first;
  }

  private uniqueNumber(table: "jobs" | "estimates" | "invoices", base: string, selfId: string | null): string {
    let candidate = base;
    for (let n = 2; ; n += 1) {
      const row = one<{ id: string }>(this.db, `SELECT id FROM ${table} WHERE company_id = ? AND number = ?`, this.opts.companyId, candidate);
      if (!row || row.id === selfId) return candidate;
      candidate = `${base}-${n}`;
    }
  }

  /* ---------------------------------------------------------- customers */

  /**
   * Phone/email match, but only to a customer whose name is plausibly the same. A contact hit on a clearly
   * different name is recorded as a conflict (kept separate) instead of silently merging the two customers.
   */
  private findExisting(phones: string[], email: string | null, name: string, recordConflicts = true): { id: string; by: string } | null {
    const conflicts: { id: string; by: string }[] = [];
    const consider = (ids: string[] | undefined, by: string) => {
      for (const id of ids ?? []) {
        if (namesSimilar(name, this.customerNames.get(id) ?? "")) return { id, by };
        if (!conflicts.some((item) => item.id === id)) conflicts.push({ id, by });
      }
      return null;
    };
    for (const phone of phones) {
      const normalized = normalizePhone(phone);
      const hit = consider(normalized ? this.byPhone.get(normalized) : undefined, "phone");
      if (hit) return hit;
    }
    const hit = consider(email ? this.byEmail.get(email.toLowerCase()) : undefined, "email");
    if (hit) return hit;
    if (recordConflicts)
      for (const conflict of conflicts) {
        const other = this.customerNames.get(conflict.id) ?? conflict.id;
        if (this.report.phoneConflicts.some((item) => item.name === name && item.sharesContactWith === other)) continue;
        if (this.report.phoneConflicts.length < LIST_CAP * 5) this.report.phoneConflicts.push({ name, sharesContactWith: other, by: conflict.by, existing: !this.seenInFile.has(conflict.id) });
      }
    return null;
  }

  private writeCustomer(appId: string | null, c: HcpCustomer, mode: "create" | "overwrite" | "fill"): string {
    const phones = [
      { value: normalizePhone(c.mobile), type: "mobile" },
      { value: normalizePhone(c.home), type: "landline" },
      { value: normalizePhone(c.work), type: "landline" },
    ].filter((item) => item.value);
    const primary = phones[0];
    const alt = phones.find((item) => item.value !== primary?.value);
    const fields: Record<string, string | null> = {
      first_name: c.firstName || "Unknown",
      last_name: c.lastName || "",
      phone: primary?.value ?? null,
      phone_type: primary?.type ?? "mobile",
      alt_phone: alt?.value ?? null,
      email: c.email,
      address1: addressLine(c.address),
      city: c.address?.city || null,
      state: c.address?.state || null,
      postal_code: c.address?.zip || null,
      company_name: c.company,
      tags: c.tags.length ? c.tags.join(", ") : null,
      notes: [c.notes, ...c.extraAddresses.map((item) => `Other address: ${[addressLine(item), item.city, item.state, item.zip].filter(Boolean).join(", ")}`)].filter(Boolean).join("\n") || null,
      lead_source: c.leadSource,
    };
    this.ensureLeadSource(c.leadSource);
    if (mode === "create" || !appId) {
      const customerId = newId("cus");
      run(
        this.db,
        `INSERT INTO customers (id, company_id, first_name, last_name, phone, phone_type, alt_phone, email, address1, city, state, postal_code, company_name, tags, notes, lead_source, sms_opted_out, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        customerId,
        this.opts.companyId,
        fields.first_name,
        fields.last_name,
        fields.phone,
        fields.phone_type,
        fields.alt_phone,
        fields.email,
        fields.address1,
        fields.city,
        fields.state,
        fields.postal_code,
        fields.company_name,
        fields.tags,
        fields.notes,
        fields.lead_source,
        this.stamp,
      );
      this.index({ id: customerId, first_name: fields.first_name as string, last_name: fields.last_name as string, phone: fields.phone, alt_phone: fields.alt_phone, email: fields.email });
      return customerId;
    }
    const columns = Object.keys(fields).filter((key) => fields[key] !== null && fields[key] !== "");
    if (columns.length) {
      // "fill" never overwrites what the app already has (a customer that existed before the import).
      const set = columns.map((key) => (mode === "fill" ? `${key} = CASE WHEN ${key} IS NULL OR ${key} = '' THEN ? ELSE ${key} END` : `${key} = ?`)).join(", ");
      run(this.db, `UPDATE customers SET ${set}, updated_at = ? WHERE id = ? AND company_id = ?`, ...columns.map((key) => fields[key]), this.stamp, appId, this.opts.companyId);
    }
    return appId;
  }

  importCustomer(c: HcpCustomer) {
    const contactKey = normalizePhone(c.mobile) ?? normalizePhone(c.home) ?? normalizePhone(c.work) ?? c.email ?? `${c.firstName} ${c.lastName}`.trim().toLowerCase();
    const key = c.hcpId ? `id:${c.hcpId}` : `contact:${contactKey}`;
    const linked = this.link("customer", key);
    if (linked && this.exists("customers", linked.app_id)) {
      this.writeCustomer(linked.app_id, c, linked.created_by_batch ? "overwrite" : "fill");
      this.alias(linked.app_id, [c.mobile, c.home, c.work], c.email);
      this.seenInFile.add(linked.app_id);
      this.setLink("customer", key, "customers", linked.app_id, Boolean(linked.created_by_batch));
      this.report.counts.customers.update += 1;
      return;
    }
    const name0 = `${c.firstName} ${c.lastName}`.trim();
    const match = this.findExisting([c.mobile, c.home, c.work].filter(Boolean) as string[], c.email, name0);
    const name = `${c.firstName} ${c.lastName}`.trim();
    if (match) {
      const inFile = this.seenInFile.has(match.id);
      this.writeCustomer(match.id, c, "fill");
      this.alias(match.id, [c.mobile, c.home, c.work], c.email);
      this.seenInFile.add(match.id);
      this.setLink("customer", key, "customers", match.id, false);
      if (inFile) this.report.counts.customers.duplicatesInFile += 1;
      else this.report.counts.customers.matchedExisting += 1;
      if (this.report.duplicates.length < LIST_CAP) this.report.duplicates.push({ name, matched: this.customerNames.get(match.id) ?? match.id, by: match.by, existing: !inFile });
      return;
    }
    const created = this.writeCustomer(null, c, "create");
    this.alias(created, [c.mobile, c.home, c.work], c.email);
    this.seenInFile.add(created);
    this.setLink("customer", key, "customers", created, true);
    this.report.counts.customers.create += 1;
  }

  /** Jobs/estimates/invoices -> customer: HCP id link, then phone/email, then a unique exact name, else create. */
  resolveCustomer(ref: HcpCustomerRef | null, address: HcpAddress | null): string {
    if (!ref) throw new Error("No customer on this record.");
    if (ref.hcpId) {
      const linked = this.link("customer", `id:${ref.hcpId}`);
      if (linked && this.exists("customers", linked.app_id)) return linked.app_id;
    }
    const match = this.findExisting(ref.phones, ref.email, `${ref.firstName} ${ref.lastName}`.trim());
    if (match) {
      this.alias(match.id, ref.phones, ref.email);
      return match.id;
    }
    const name = `${ref.firstName} ${ref.lastName}`.trim().toLowerCase();
    const byName = this.byName.get(name) ?? [];
    if (name && name !== "unknown" && byName.length === 1) {
      this.alias(byName[0], ref.phones, ref.email);
      return byName[0];
    }
    if (byName.length > 1) this.report.warnings.push(`"${ref.firstName} ${ref.lastName}" matches ${byName.length} customers by name with no phone/email to tell them apart; created a separate customer.`);
    const customer: HcpCustomer = {
      hcpId: ref.hcpId,
      firstName: ref.firstName,
      lastName: ref.lastName,
      company: ref.company,
      mobile: ref.phones[0] ?? null,
      home: ref.phones[1] ?? null,
      work: ref.phones[2] ?? null,
      email: ref.email,
      tags: ref.tags,
      notes: null,
      leadSource: ref.leadSource,
      address: ref.address ?? address,
      extraAddresses: [],
    };
    const created = this.writeCustomer(null, customer, "create");
    this.alias(created, ref.phones, ref.email);
    const key = ref.hcpId ? `id:${ref.hcpId}` : `contact:${normalizePhone(ref.phones[0]) ?? ref.email ?? name}`;
    this.setLink("customer", key, "customers", created, true);
    this.report.counts.customers.createdFromRecords += 1;
    return created;
  }

  /* --------------------------------------------------------------- jobs */

  private jobKeys(job: { number: string | null; hcpId: string | null }): string[] {
    return [job.number ? `num:${job.number}` : null, job.hcpId ? `id:${job.hcpId}` : null].filter(Boolean) as string[];
  }

  findJob(number: string | null, hcpId: string | null): string | null {
    for (const key of this.jobKeys({ number, hcpId })) {
      const linked = this.link("job", key);
      if (linked && this.exists("jobs", linked.app_id)) return linked.app_id;
    }
    return null;
  }

  importJob(job: HcpJob) {
    const keys = this.jobKeys(job);
    if (!keys.length) throw new Error("Job has no number or id.");
    if (job.deleted) {
      this.report.counts.jobs.deleted += 1;
      return;
    }
    const mapped = mapJobStatus(job.status, job.completedAt);
    if (mapped.skip && !this.opts.includeCanceled) {
      this.report.counts.jobs.canceled += 1;
      this.status("job", job.status, "skipped (canceled)");
      return;
    }
    if (mapped.unknown) this.report.warnings.push(`Job ${job.number ?? job.hcpId}: unknown status "${job.status}" imported as ${mapped.status}.`);
    this.status("job", job.status, mapped.status);
    const existingId = this.findJob(job.number, job.hcpId);
    const customerId = this.resolveCustomer(job.customer, job.address);
    if (job.number)
      this.jobInfo.set(job.number, {
        customerId,
        customerName: `${job.customer.firstName} ${job.customer.lastName}`.trim(),
        amount: job.total,
        due: job.dueAmount ?? null,
        zip: job.address?.zip ?? null,
        status: job.status,
      });
    const assignee = this.firstTech(job.employees);
    const address = job.address ?? job.customer.address;
    const title = (job.name || firstLine(job.description) || job.jobType || `Imported job ${job.number ?? ""}`).slice(0, 140);
    const workType = /repair|touch.?up|warranty/i.test(`${job.jobType ?? ""} ${title}`) ? "repair" : "install";
    const number = this.uniqueNumber("jobs", `${this.prefix}-${job.number ?? (job.hcpId ?? "").slice(-6)}`, existingId);
    const values = [
      customerId,
      title,
      mapped.status,
      workType,
      job.description,
      job.total,
      addressLine(address),
      address?.city || null,
      address?.state || null,
      address?.zip || null,
      job.scheduledStart,
      job.scheduledEnd,
      importedCompletedAt(job, mapped.status),
      assignee,
      job.leadSource,
      job.jobType,
    ];
    this.ensureLeadSource(job.leadSource);
    let jobId: string;
    if (existingId) {
      jobId = existingId;
      run(
        this.db,
        `UPDATE jobs SET number = ?, customer_id = ?, title = ?, status = ?, work_type = ?, sales_notes = ?, monetary_value = ?, address1 = ?, city = ?, state = ?, postal_code = ?,
           scheduled_start = ?, scheduled_end = ?, completed_at = ?, assignee_user_id = COALESCE(?, assignee_user_id), lead_source = ?, service_type = ?, auto_messages_off = 1, updated_at = ?
         WHERE id = ? AND company_id = ?`,
        number,
        ...values,
        this.stamp,
        jobId,
        this.opts.companyId,
      );
      this.report.counts.jobs.update += 1;
    } else {
      jobId = newId("job");
      run(
        this.db,
        `INSERT INTO jobs (id, company_id, number, office_id, customer_id, title, status, work_type, sales_notes, monetary_value, address1, city, state, postal_code,
           scheduled_start, scheduled_end, completed_at, assignee_user_id, lead_source, service_type, source, auto_messages_off, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'hcp_import', 1, ?, ?)`,
        jobId,
        this.opts.companyId,
        number,
        this.officeId,
        ...values,
        job.createdAt ?? this.stamp,
        this.stamp,
      );
      this.report.counts.jobs.create += 1;
    }
    for (const key of keys) this.setLink("job", key, "jobs", jobId, !existingId);
    this.seedPushState(jobId);
    if (job.originalEstimateId) this.jobByEstimate.set(job.originalEstimateId, jobId);

    // Notes: one import summary (techs, tags, line items, attachments) + each HCP note.
    const techNames = job.employees.map((item) => item.name || item.email).filter(Boolean);
    const summary = [
      `Imported from ${this.label} job #${job.number ?? job.hcpId}${job.status ? ` (status there: ${job.status})` : ""}.`,
      techNames.length ? `Assigned there: ${techNames.join(", ")}.` : "",
      job.tags.length ? `Job tags: ${job.tags.join(", ")}.` : "",
      job.lines.length ? `Line items:\n${job.lines.map((line) => `- ${line.qty !== 1 ? `${line.qty} x ` : ""}${line.name}: $${line.total.toFixed(2)}`).join("\n")}` : "",
      job.total !== null ? `Job total there: $${job.total.toFixed(2)}.` : "",
      job.attachments ? `${job.attachments} photo/attachment(s) in ${this.label} were not copied${job.attachmentNames.length ? `: ${job.attachmentNames.slice(0, 10).join(", ")}` : ""}.` : "",
    ]
      .filter(Boolean)
      .join("\n");
    this.upsertNote(`${keys[0]}:summary`, jobId, summary);
    job.notes.forEach((body, index) => this.upsertNote(`${keys[0]}:note:${index}`, jobId, `${this.system === "hcp" ? "HCP" : "Imported"} note: ${body}`));
    this.report.attachments.count += job.attachments;
  }

  private upsertNote(key: string, jobId: string, body: string) {
    const linked = this.link("note", key);
    if (linked && one(this.db, `SELECT 1 AS x FROM notes WHERE id = ?`, linked.app_id)) {
      run(this.db, `UPDATE notes SET body = ? WHERE id = ?`, body, linked.app_id);
      this.setLink("note", key, "notes", linked.app_id, true);
      return;
    }
    const noteId = newId("note");
    run(this.db, `INSERT INTO notes (id, company_id, job_id, author_id, body, synced_to_ghl, created_at) VALUES (?, ?, ?, NULL, ?, 1, ?)`, noteId, this.opts.companyId, jobId, body, this.stamp);
    this.setLink("note", key, "notes", noteId, true);
    this.report.counts.notes += 1;
  }

  /* ---------------------------------------------------------- estimates */

  importEstimate(estimate: HcpEstimate) {
    const key = estimate.number ? `num:${estimate.number}` : estimate.hcpId ? `id:${estimate.hcpId}` : null;
    if (!key) throw new Error("Estimate has no number or id.");
    const mapped = mapEstimateStatus(estimate);
    if (mapped.unknown) this.report.warnings.push(`Estimate ${estimate.number ?? estimate.hcpId}: unknown status "${estimate.status}" imported as ${mapped.status}.`);
    this.status("estimate", [estimate.status, estimate.outcome].filter(Boolean).join(" / ") || null, mapped.status);
    const linked = this.link("estimate", key);
    const existingId = linked && this.exists("estimates", linked.app_id) ? linked.app_id : null;
    const customerId = this.resolveCustomer(estimate.customer, estimate.address);
    const assignee = this.firstTech(estimate.employees);
    const jobId = estimate.hcpId ? this.jobByEstimate.get(estimate.hcpId) ?? null : null;
    const number = this.uniqueNumber("estimates", `${this.prefix}-${estimate.number ?? (estimate.hcpId ?? "").slice(-6)}`, existingId);
    const notes = [
      `Imported from ${this.label} estimate #${estimate.number ?? estimate.hcpId}.`,
      estimate.employees.length ? `Assigned there: ${estimate.employees.map((item) => item.name).join(", ")}.` : "",
      estimate.tags.length ? `Tags: ${estimate.tags.join(", ")}.` : "",
      ...estimate.notes,
    ]
      .filter(Boolean)
      .join("\n");
    this.ensureLeadSource(estimate.leadSource);
    let estimateId: string;
    if (existingId) {
      estimateId = existingId;
      run(
        this.db,
        `UPDATE estimates SET number = ?, customer_id = ?, status = ?, assignee_user_id = COALESCE(?, assignee_user_id), scheduled_start = ?, summary = ?, lead_source = ?, private_notes = ?,
           tax_rate = ?, discount_amount = ?, job_id = COALESCE(?, job_id), updated_at = ? WHERE id = ? AND company_id = ?`,
        number,
        customerId,
        mapped.status,
        assignee,
        estimate.scheduledStart,
        estimate.description,
        estimate.leadSource,
        notes,
        estimate.taxRate ?? 0,
        Math.abs(estimate.discount ?? 0),
        jobId,
        this.stamp,
        estimateId,
        this.opts.companyId,
      );
      for (const option of many<{ id: string }>(this.db, `SELECT id FROM estimate_options WHERE estimate_id = ?`, estimateId)) run(this.db, `DELETE FROM estimate_lines WHERE option_id = ?`, option.id);
      run(this.db, `DELETE FROM estimate_options WHERE estimate_id = ?`, estimateId);
      this.report.counts.estimates.update += 1;
    } else {
      estimateId = newId("est");
      run(
        this.db,
        `INSERT INTO estimates (id, company_id, number, customer_id, status, assignee_user_id, scheduled_start, customer_can_approve, layout, summary, lead_source, private_notes,
           tax_rate, discount_amount, public_token, job_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'one', 'simple', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        estimateId,
        this.opts.companyId,
        number,
        customerId,
        mapped.status,
        assignee,
        estimate.scheduledStart,
        estimate.description,
        estimate.leadSource,
        notes,
        estimate.taxRate ?? 0,
        Math.abs(estimate.discount ?? 0),
        randomBytes(16).toString("hex"),
        jobId,
        estimate.createdAt ?? this.stamp,
        this.stamp,
      );
      this.report.counts.estimates.create += 1;
    }
    estimate.options.forEach((option, index) => {
      const optionId = newId("opt");
      run(this.db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, ?, ?, ?)`, optionId, estimateId, index + 1, option.name, option.approval ? `${this.label}: ${option.approval}` : null);
      const lines: HcpLine[] = option.lines.length ? option.lines : option.total !== null ? [{ name: `Estimate total (imported from ${this.label})`, qty: 1, unitPrice: option.total, total: option.total, kind: "service" }] : [];
      lines.forEach((line, position) => {
        run(
          this.db,
          `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, description) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          newId("eln"),
          optionId,
          position + 1,
          line.kind,
          line.name.slice(0, 200),
          line.qty,
          line.unitPrice,
          line.description ?? null,
        );
      });
    });
    this.setLink("estimate", key, "estimates", estimateId, !existingId);
  }

  /**
   * Team alerts: runPushWatch treats an open job it has never seen (no push_job_state row) as a new assignment and
   * alerts its people. Record the job's current people and start, exactly as the watcher writes them, so imported
   * jobs raise no "New job" alert. A later real reassignment or reschedule in the app still alerts as usual.
   */
  private seedPushState(jobId: string) {
    const job = one<{ assignee_user_id: string | null; crew_id: string | null; scheduled_start: string | null }>(this.db, "SELECT assignee_user_id, crew_id, scheduled_start FROM jobs WHERE id = ?", jobId);
    if (!job) return;
    const ids = new Set<string>();
    if (job.assignee_user_id) ids.add(job.assignee_user_id);
    for (const personId of jobAssigneeIds(this.db, jobId)) ids.add(personId);
    if (job.crew_id) for (const row of many<{ user_id: string }>(this.db, "SELECT m.user_id FROM crew_members m JOIN users u ON u.id = m.user_id WHERE m.crew_id = ? AND u.active = 1", job.crew_id)) ids.add(row.user_id);
    run(
      this.db,
      "INSERT INTO push_job_state (job_id, company_id, recipients, start) VALUES (?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET recipients = excluded.recipients, start = excluded.start",
      jobId,
      this.opts.companyId,
      JSON.stringify([...ids].sort()),
      job.scheduled_start,
    );
  }

  /* ----------------------------------------------------------- invoices */

  importInvoice(invoice: HcpInvoice) {
    if (invoice.paymentsExport) {
      this.importPaymentsExportInvoice(invoice);
      return;
    }
    const key = invoice.number ? `num:${invoice.number}` : invoice.hcpId ? `id:${invoice.hcpId}` : null;
    if (!key) throw new Error("Invoice has no number or id.");
    const linked = this.link("invoice", key);
    const existingId = linked && this.exists("invoices", linked.app_id) ? linked.app_id : null;
    const jobId = this.findJob(invoice.jobNumber, invoice.jobHcpId);
    const job = jobId ? one<{ customer_id: string; title: string }>(this.db, `SELECT customer_id, title FROM jobs WHERE id = ?`, jobId) : undefined;
    const customerId = job?.customer_id ?? this.resolveCustomer(invoice.customer, null);

    // Lines: HCP items; reconcile to the HCP subtotal so the app shows the same money HCP did.
    const lines = invoice.lines.map((line) => ({ name: line.name, description: line.description ?? null, qty: line.qty, unit: null, unitPrice: line.unitPrice, total: line.total }));
    const lineSum = round2(lines.reduce((sum, line) => sum + line.total, 0));
    const gross = invoice.subtotal ?? (invoice.total !== null ? round2(invoice.total - invoice.tax + invoice.discount) : lineSum);
    if (!lines.length && gross) lines.push({ name: `Invoice total (imported from ${this.label})`, description: invoice.unparsedLines.join("; ") || null, qty: 1, unit: null, unitPrice: gross, total: gross });
    else if (Math.abs(gross - lineSum) > 0.01) {
      lines.push({ name: `Other charges (from ${this.label})`, description: invoice.unparsedLines.join("; ") || null, qty: 1, unit: null, unitPrice: round2(gross - lineSum), total: round2(gross - lineSum) });
      this.report.warnings.push(`Invoice ${invoice.number}: line items added up to $${lineSum.toFixed(2)} but the subtotal there is $${gross.toFixed(2)}; the difference is shown as "Other charges".`);
    }
    if (invoice.discount > 0) lines.push({ name: "Discount", description: null, qty: 1, unit: null, unitPrice: -invoice.discount, total: -invoice.discount });
    const subtotal = round2(gross - invoice.discount);
    const total = invoice.total ?? round2(subtotal + invoice.tax);
    const number = this.uniqueNumber("invoices", `${this.prefix}-${invoice.number ?? (invoice.hcpId ?? "").slice(-6)}`, existingId);
    const title = job?.title ?? `Imported invoice ${invoice.number ?? ""}`;
    let invoiceId: string;
    if (existingId) {
      invoiceId = existingId;
      run(
        this.db,
        `UPDATE invoices SET number = ?, job_id = ?, customer_id = ?, title = ?, lines_json = ?, subtotal = ?, tax = ?, total = ?, due_date = ?, sent_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
        number,
        jobId,
        customerId,
        title,
        JSON.stringify(lines),
        subtotal,
        invoice.tax,
        total,
        invoice.dueDate?.slice(0, 10) ?? null,
        invoice.sentAt,
        this.stamp,
        invoiceId,
        this.opts.companyId,
      );
      run(this.db, `DELETE FROM payments WHERE invoice_id = ? AND provider = 'hcp_import'`, invoiceId);
      this.report.counts.invoices.update += 1;
    } else {
      invoiceId = newId("inv");
      run(
        this.db,
        `INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, sent_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        invoiceId,
        this.opts.companyId,
        number,
        jobId,
        customerId,
        title,
        JSON.stringify(lines),
        subtotal,
        invoice.tax,
        total,
        invoice.dueDate?.slice(0, 10) ?? null,
        randomBytes(16).toString("hex"),
        invoice.sentAt,
        invoice.createdAt ?? this.stamp,
        this.stamp,
      );
      this.report.counts.invoices.create += 1;
    }
    this.setLink("invoice", key, "invoices", invoiceId, !existingId);

    // Payments (paid/unpaid comes from these; the app derives invoice status from succeeded payments).
    const payments = [...invoice.payments];
    const parsedPaid = round2(payments.filter((item) => item.status === "succeeded").reduce((sum, item) => sum + item.amount, 0));
    const paidKnown =
      invoice.paidAmount ??
      (invoice.dueAmount !== null ? round2(total - invoice.dueAmount) : /^paid$/i.test(invoice.paymentStatus ?? "") ? total : null);
    if (paidKnown !== null && paidKnown - parsedPaid > 0.01) {
      payments.push({ amount: round2(paidKnown - parsedPaid), method: "other", paidAt: null, note: `Paid in ${this.label} (payment details not in the file)`, status: "succeeded" });
    } else if (paidKnown !== null && parsedPaid - paidKnown > 0.01) {
      this.report.warnings.push(`Invoice ${invoice.number}: payment history adds to $${parsedPaid.toFixed(2)} but the source shows $${paidKnown.toFixed(2)} paid.`);
    }
    for (const payment of payments) {
      if (!payment.amount) continue;
      run(
        this.db,
        `INSERT INTO payments (id, company_id, invoice_id, estimate_id, job_id, purpose, method, provider, provider_ref, amount, application_fee, status, note, payer_name, recorded_by, created_at)
         VALUES (?, ?, ?, NULL, ?, 'invoice', ?, 'hcp_import', NULL, ?, 0, ?, ?, NULL, ?, ?)`,
        newId("pay"),
        this.opts.companyId,
        invoiceId,
        jobId,
        payment.method,
        payment.amount,
        payment.status,
        [`Imported from ${this.label}`, payment.note].filter(Boolean).join(": "),
        this.opts.actorId,
        payment.paidAt ?? invoice.createdAt ?? this.stamp,
      );
      this.report.counts.payments += 1;
    }
    const paid = round2(payments.filter((item) => item.status === "succeeded").reduce((sum, item) => sum + item.amount, 0));
    this.report.totals.invoiced = round2(this.report.totals.invoiced + total);
    this.report.totals.paid = round2(this.report.totals.paid + Math.min(paid, total));
    this.report.totals.open = round2(this.report.totals.open + Math.max(0, total - paid));
  }


  /* -------------------------------------- Housecall Pro Payments export */

  private paymentsSummary(): PaymentsExportSummary {
    if (!this.report.paymentsExport)
      this.report.paymentsExport = { paymentRows: 0, invoices: 0, matchedToJob: 0, matchedBy: {}, notMatchedToJob: 0, customersMatchedByName: 0, customersCreated: 0, gross: 0, refunds: 0, refundCount: 0, net: 0, fees: 0, tips: 0, openInvoices: 0, unmatched: [] };
    return this.report.paymentsExport;
  }

  private static normName(value: string) {
    return value.toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").trim();
  }

  /**
   * The Payments export has the customer name, amounts and invoice status but no job #, and its invoice numbers are
   * not job numbers. Pick the customer's job whose money fits: job total = paid, job total = paid + balance due,
   * a 50% deposit (balance due = paid), or the customer's only job. Anything ambiguous stays linked to the customer only.
   */
  private matchPaymentsExportJob(invoice: HcpInvoice, customerName: string, net: number, gross: number): { number: string; by: string } | { reason: string } {
    const target = Run.normName(customerName);
    const candidates = [...this.jobInfo.entries()].filter(([, info]) => Run.normName(info.customerName) === target);
    if (!candidates.length) return { reason: "no job in the jobs export for this customer name" };
    const close = (a: number | null | undefined, b: number, tol = 0.01) => a !== null && a !== undefined && Math.abs(a - b) <= tol;
    const open = (invoice.status ?? "") !== "paid";
    const rules: [string, (info: { amount: number | null; due: number | null }) => boolean][] = [
      ["job total = payments", (info) => (info.amount ?? 0) > 0 && (close(info.amount, gross) || close(info.amount, net))],
      ["balance due = payments", (info) => (info.due ?? 0) > 0 && (close(info.due, net, 0.02) || close(info.due, gross, 0.02))],
      ["job total = payments + balance due", (info) => (info.due ?? 0) > 0 && (info.amount ?? 0) > 0 && (close(info.amount, net + (info.due ?? 0), 0.02) || close(info.amount, gross + (info.due ?? 0), 0.02))],
      ["50% deposit", (info) => (info.amount ?? 0) > 0 && gross > 0 && close((info.amount ?? 0) / 2, gross, 1)],
    ];
    if (open) {
      // For an open invoice the balance due is the strongest signal, so try it before totals.
      rules.unshift(rules.splice(1, 2)[0]);
    }
    let ambiguous: string | null = null;
    for (const [by, test] of rules) {
      const hits = candidates.filter(([, info]) => test(info));
      if (hits.length === 1) return { number: hits[0][0], by };
      if (hits.length > 1) {
        const zip = invoice.serviceZip ? hits.filter(([, info]) => info.zip && info.zip.slice(0, 5) === invoice.serviceZip!.slice(0, 5)) : [];
        if (zip.length === 1) return { number: zip[0][0], by: `${by} + ZIP` };
        ambiguous = `${hits.length} jobs fit (${by})`;
      }
    }
    if (candidates.length === 1) return { number: candidates[0][0], by: "customer's only job" };
    return { reason: ambiguous ?? `customer has ${candidates.length} jobs and none fits the payments` };
  }

  private importPaymentsExportInvoice(invoice: HcpInvoice) {
    const summary = this.paymentsSummary();
    const key = invoice.number ? `paynum:${invoice.number}` : null;
    if (!key) throw new Error("Invoice has no number or id.");
    const linked = this.link("invoice", key);
    const existingId = linked && this.exists("invoices", linked.app_id) ? linked.app_id : null;
    const customerName = invoice.customer ? `${invoice.customer.firstName} ${invoice.customer.lastName}`.trim() : "";
    const gross = round2(invoice.payments.filter((item) => item.amount > 0).reduce((sum, item) => sum + item.amount, 0));
    const net = round2(invoice.payments.reduce((sum, item) => sum + item.amount, 0));
    summary.paymentRows += invoice.payments.length;
    summary.invoices += 1;
    summary.gross = round2(summary.gross + gross);
    for (const item of invoice.payments) {
      if (item.amount < 0) {
        summary.refunds = round2(summary.refunds + item.amount);
        summary.refundCount += 1;
      }
      summary.fees = round2(summary.fees + (item.fee ?? 0));
      summary.tips = round2(summary.tips + (item.tip ?? 0));
    }
    summary.net = round2(summary.gross + summary.refunds);
    if ((invoice.status ?? "") !== "paid") summary.openInvoices += 1;

    const match = this.matchPaymentsExportJob(invoice, customerName, net, gross);
    let jobNumber: string | null = null;
    let matchedBy = "";
    if ("number" in match) {
      const claimedBy = this.paymentsJobsClaimed.get(match.number);
      if (claimedBy && claimedBy !== invoice.number) {
        summary.unmatched.push({ invoice: invoice.number ?? "", customer: customerName, paid: net, status: invoice.status ?? "", reason: `job #${match.number} already matched to invoice #${claimedBy}` });
      } else {
        jobNumber = match.number;
        matchedBy = match.by;
        this.paymentsJobsClaimed.set(match.number, invoice.number ?? "");
      }
    } else {
      summary.unmatched.push({ invoice: invoice.number ?? "", customer: customerName, paid: net, status: invoice.status ?? "", reason: match.reason });
    }
    const jobId = jobNumber ? this.findJob(jobNumber, null) : null;
    const job = jobId ? one<{ customer_id: string; title: string; monetary_value: number | null }>(this.db, "SELECT customer_id, title, monetary_value FROM jobs WHERE id = ?", jobId) : undefined;

    let customerId: string;
    if (job?.customer_id) customerId = job.customer_id;
    else {
      const nameKey = customerName.toLowerCase();
      const byName = this.byName.get(nameKey) ?? [];
      const before = this.report.counts.customers.createdFromRecords;
      customerId = this.resolveCustomer(invoice.customer, null);
      if (this.report.counts.customers.createdFromRecords > before) summary.customersCreated += 1;
      else summary.customersMatchedByName += 1;
      void byName;
    }

    // Invoice total: the matched job's total when known; otherwise what was paid (paid invoices) and unknown balance for open ones.
    const jobAmount = jobNumber ? this.jobInfo.get(jobNumber)?.amount ?? job?.monetary_value ?? null : null;
    const jobDue = jobNumber ? this.jobInfo.get(jobNumber)?.due ?? null : null;
    let total: number;
    if (jobAmount !== null && jobAmount > 0) total = round2(jobAmount);
    else total = Math.max(net, 0);
    if (net - total > 0.01 && total >= 0) total = net;
    const lines = [{ name: `Invoice total (imported from ${this.label} payments export)`, description: jobNumber ? `Matched to ${this.label} job #${jobNumber} (${matchedBy})` : `Payments export; job not matched`, qty: 1, unit: null, unitPrice: total, total }];
    const number = this.uniqueNumber("invoices", `${this.prefix}-INV-${invoice.number ?? ""}`, existingId);
    const title = job?.title ?? `Imported invoice ${invoice.number ?? ""}`;
    let invoiceId: string;
    if (existingId) {
      invoiceId = existingId;
      run(
        this.db,
        "UPDATE invoices SET number = ?, job_id = ?, customer_id = ?, title = ?, lines_json = ?, subtotal = ?, tax = ?, total = ?, updated_at = ? WHERE id = ? AND company_id = ?",
        number, jobId, customerId, title, JSON.stringify(lines), total, invoice.tax, total, this.stamp, invoiceId, this.opts.companyId,
      );
      run(this.db, "DELETE FROM payments WHERE invoice_id = ? AND provider = 'hcp_import'", invoiceId);
      this.report.counts.invoices.update += 1;
    } else {
      invoiceId = newId("inv");
      run(
        this.db,
        "INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)",
        invoiceId, this.opts.companyId, number, jobId, customerId, title, JSON.stringify(lines), total, invoice.tax, total, randomBytes(16).toString("hex"), invoice.createdAt ?? this.stamp, this.stamp,
      );
      this.report.counts.invoices.create += 1;
    }
    this.setLink("invoice", key, "invoices", invoiceId, !existingId);
    if (jobId) {
      summary.matchedToJob += 1;
      summary.matchedBy[matchedBy] = (summary.matchedBy[matchedBy] ?? 0) + 1;
    } else summary.notMatchedToJob += 1;

    for (const payment of invoice.payments) {
      if (!payment.amount) continue;
      run(
        this.db,
        "INSERT INTO payments (id, company_id, invoice_id, estimate_id, job_id, purpose, method, provider, provider_ref, amount, application_fee, status, note, payer_name, recorded_by, created_at, processing_fee, tip_amount) VALUES (?, ?, ?, NULL, ?, ?, ?, 'hcp_import', NULL, ?, 0, 'succeeded', ?, ?, NULL, ?, ?, ?)",
        newId("pay"),
        this.opts.companyId,
        invoiceId,
        jobId,
        payment.amount < 0 ? "refund" : "invoice",
        payment.method,
        payment.amount,
        ["Imported from " + this.label + " payments export", payment.note].filter(Boolean).join(": "),
        customerName || null,
        payment.paidAt ?? invoice.createdAt ?? this.stamp,
        payment.fee ?? 0,
        payment.tip ?? 0,
      );
      this.report.counts.payments += 1;
    }
    this.report.totals.invoiced = round2(this.report.totals.invoiced + total);
    this.report.totals.paid = round2(this.report.totals.paid + net);
    const balance = (invoice.status ?? "") === "paid" ? 0 : jobDue !== null && jobDue > 0 ? jobDue : Math.max(0, total - net);
    this.report.totals.open = round2(this.report.totals.open + balance);
  }

  /* ----------------------------------------------------------- run all */

  all() {
    const data = this.opts.dataset;
    data.customers.forEach((item, index) => this.guarded("customer", `${item.firstName} ${item.lastName}`.trim() || `customer ${index + 1}`, () => this.importCustomer(item)));
    data.jobs.forEach((item, index) => this.guarded("job", item.number ? `job #${item.number}` : `job ${index + 1}`, () => this.importJob(item)));
    data.estimates.forEach((item, index) => this.guarded("estimate", item.number ? `estimate #${item.number}` : `estimate ${index + 1}`, () => this.importEstimate(item)));
    data.invoices.forEach((item, index) => this.guarded("invoice", item.number ? `invoice #${item.number}` : `invoice ${index + 1}`, () => this.importInvoice(item)));
    this.report.techs.matched = [...this.techMatched.entries()].map(([hcp, item]) => ({ hcp, user: item.user.name, by: item.by }));
    this.report.techs.unmatched = [...this.techUnmatched.entries()].map(([hcp, records]) => ({ hcp, records })).sort((a, b) => b.records - a.records);
    this.report.statuses = [...this.statusCounts.entries()].map(([key, count]) => {
      const [kind, hcp, app] = key.split("\u0000");
      return { kind: kind as "job" | "estimate", hcp, app, count };
    });
    if (this.report.attachments.count) {
      this.report.attachments.note = `${this.report.attachments.count} photo/attachment(s) exist in ${this.label} but are not copied: exports don't include files and the HCP API only lists them. Each affected job has a note saying so.`;
    } else if (!this.report.attachments.note) {
      this.report.attachments.note =
        data.source === "csv" ? "Photos/attachments aren't included in CSV exports, so none can be imported this way." : "No attachments were listed by the API.";
    }
    this.report.warnings = this.report.warnings.slice(0, LIST_CAP * 2);
    this.report.errors = this.report.errors.slice(0, LIST_CAP * 2);
  }
}


/* ------------------------------------------------- customer name comparison */

const NICKNAMES: Record<string, string> = {
  mike: "michael", mikey: "michael", rick: "richard", ricky: "richard", rich: "richard", dick: "richard", bill: "william", billy: "william", will: "william",
  bob: "robert", bobby: "robert", rob: "robert", jim: "james", jimmy: "james", joe: "joseph", joey: "joseph", tom: "thomas", tommy: "thomas",
  dave: "david", steve: "steven", stevie: "steven", chris: "christopher", tony: "anthony", dan: "daniel", danny: "daniel", matt: "matthew",
  nick: "nicholas", jon: "jonathan", johnny: "john", jack: "john", jim2: "james", pat: "patrick", andy: "andrew", drew: "andrew", alex: "alexander",
  sam: "samuel", ben: "benjamin", tim: "timothy", timmy: "timothy", ken: "kenneth", kenny: "kenneth", larry: "lawrence", jerry: "gerald",
  greg: "gregory", jeff: "jeffrey", ed: "edward", eddie: "edward", ted: "theodore", fred: "frederick", charlie: "charles", chuck: "charles",
  kate: "katherine", katie: "katherine", kathy: "katherine", cathy: "catherine", liz: "elizabeth", beth: "elizabeth", sue: "susan", susie: "susan",
  jen: "jennifer", jenny: "jennifer", becky: "rebecca", peggy: "margaret", maggie: "margaret", deb: "deborah", debbie: "deborah", vicky: "victoria",
  pam: "pamela", cindy: "cynthia", sandy: "sandra", tonya: "antoinette", abe: "abraham", gabe: "gabriel", nate: "nathan", zach: "zachary",
  doug: "douglas", ron: "ronald", ronnie: "ronald", don: "donald", donnie: "donald", phil: "philip", ray: "raymond", russ: "russell", gene: "eugene",
};

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Is the shorter word the longer one with up to maxDropped letters left out ("hendrix" / "hendricks")? */
function droppedLettersApart(a: string, b: string, maxDropped: number): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 5 || long.length - short.length > maxDropped || short.length === long.length) return false;
  let i = 0;
  for (const ch of long) if (i < short.length && short[i] === ch) i += 1;
  return i === short.length;
}

function tokenSimilar(a: string, b: string): boolean {
  if (a === b) return true;
  if ((NICKNAMES[a] ?? a) === (NICKNAMES[b] ?? b)) return true;
  if (a.length === 1 || b.length === 1) return a[0] === b[0];
  const allowed = Math.min(a.length, b.length) >= 5 ? 2 : 1;
  if (editDistance(a, b) <= allowed || droppedLettersApart(a, b, 2)) return true;
  // Same start, different ending spelling ("hendricks" / "hendrix").
  let prefix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix += 1;
  return prefix >= 5 && prefix >= Math.min(a.length, b.length) - 2;
}

/**
 * Are two customer names plausibly the same person/company? Used so two clearly different names that share a
 * phone number or email (spouses, a landlord and a tenant, an office line) are not merged into one customer.
 * Same name, spelling variants, nicknames, a missing last name, or a name saved as a phone number count as similar.
 */
export function namesSimilar(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (!ta.length || !tb.length) return true;
  if (ta.join("") === tb.join("")) return true;
  // A "name" that is really a phone number or digits tells us nothing.
  if (ta.every((t) => /^\d+$/.test(t)) || tb.every((t) => /^\d+$/.test(t))) return true;
  if (ta.join("").length >= 4 && tb.join("").length >= 4 && editDistance(ta.join(""), tb.join("")) <= 2) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  // Every part of the shorter name appears (exactly or closely) in the longer one: "Lydia" / "Lydia Broussard".
  if (short.every((token) => long.some((other) => tokenSimilar(token, other)))) return true;
  // First and last names both close: "Philip Gilman" / "Phillip Gillman".
  if (ta.length >= 2 && tb.length >= 2 && tokenSimilar(ta[0], tb[0]) && tokenSimilar(ta[ta.length - 1], tb[tb.length - 1])) return true;
  return false;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function firstLine(value: string | null): string {
  return (value ?? "").split(/\r?\n/)[0].trim();
}

function addressLine(address: HcpAddress | null): string | null {
  if (!address?.street) return null;
  return address.street2 ? `${address.street}, ${address.street2}` : address.street;
}

/** Dry run (rolled back) or real import (committed as one batch). */
export function runHcpImport(db: DB, opts: ImportOptions): ImportReport {
  const batchId = newId("imp");
  db.exec("BEGIN");
  try {
    if (!opts.dryRun) {
      run(db, `INSERT INTO import_batches (id, company_id, source, status, created_by, created_at) VALUES (?, ?, ?, 'running', ?, ?)`, batchId, opts.companyId, `${opts.dataset.system}_${opts.dataset.source}`, opts.actorId, opts.now.toISOString());
    }
    const job = new Run(db, opts, batchId);
    job.all();
    if (opts.dryRun) {
      db.exec("ROLLBACK");
    } else {
      run(db, `UPDATE import_batches SET status = 'imported', summary_json = ? WHERE id = ? AND company_id = ?`, JSON.stringify(summaryOf(job.report)), batchId, opts.companyId);
      db.exec("COMMIT");
    }
    return job.report;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* already closed */
    }
    throw error;
  }
}

/** History rows keep counts only (no customer names). */
function summaryOf(report: ImportReport) {
  return { source: report.source, label: report.label, files: report.files.map((file) => ({ kind: file.kind, rows: file.rows })), counts: report.counts, errors: report.errors.length, warnings: report.warnings.length, unmatchedTechs: report.techs.unmatched.length, totals: report.totals };
}

const ROLLBACK_ORDER: { entity: string; table: string }[] = [
  { entity: "invoice", table: "invoices" },
  { entity: "estimate", table: "estimates" },
  { entity: "note", table: "notes" },
  { entity: "job", table: "jobs" },
  { entity: "customer", table: "customers" },
];

/** Deletes everything one batch created. Rows that other app data now depends on are kept and listed. */
export function rollbackHcpBatch(db: DB, companyId: string, batchId: string, now: Date) {
  const batch = one<{ id: string; status: string }>(db, `SELECT id, status FROM import_batches WHERE id = ? AND company_id = ?`, batchId, companyId);
  if (!batch) return { ok: false as const, message: "That import batch doesn't exist for this company." };
  if (batch.status === "rolled_back") return { ok: false as const, message: "That batch was already rolled back." };
  const deleted: Record<string, number> = {};
  const kept: { table: string; id: string; reason: string }[] = [];
  db.exec("BEGIN");
  try {
    for (const step of ROLLBACK_ORDER) {
      const ids = [...new Set(many<{ app_id: string }>(db, `SELECT app_id FROM import_links WHERE company_id = ? AND batch_id = ? AND entity = ? AND created_by_batch = 1`, companyId, batchId, step.entity).map((row) => row.app_id))];
      for (const appId of ids) {
        db.exec("SAVEPOINT hcp_rb");
        try {
          if (step.table === "invoices") run(db, `DELETE FROM payments WHERE invoice_id = ? AND company_id = ? AND provider = 'hcp_import'`, appId, companyId);
          if (step.table === "jobs") run(db, `DELETE FROM push_job_state WHERE job_id = ? AND company_id = ?`, appId, companyId);
          if (step.table === "estimates") {
            for (const option of many<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ?`, appId)) run(db, `DELETE FROM estimate_lines WHERE option_id = ? AND company_id = ?`, option.id, companyId);
            run(db, `DELETE FROM estimate_options WHERE estimate_id = ? AND company_id = ?`, appId, companyId);
          }
          run(db, `DELETE FROM ${step.table} WHERE id = ? AND company_id = ?`, appId, companyId);
          db.exec("RELEASE hcp_rb");
          deleted[step.table] = (deleted[step.table] ?? 0) + 1;
        } catch (error) {
          db.exec("ROLLBACK TO hcp_rb");
          db.exec("RELEASE hcp_rb");
          kept.push({ table: step.table, id: appId, reason: error instanceof Error && /FOREIGN KEY/i.test(error.message) ? "Used by other records added since the import" : error instanceof Error ? error.message : "error" });
        }
      }
    }
    const keptIds = new Set(kept.map((item) => item.id));
    for (const link of many<{ entity: string; external_key: string; app_id: string }>(db, `SELECT entity, external_key, app_id FROM import_links WHERE company_id = ? AND batch_id = ?`, companyId, batchId)) {
      if (!keptIds.has(link.app_id)) run(db, `DELETE FROM import_links WHERE company_id = ? AND batch_id = ? AND entity = ? AND external_key = ?`, companyId, batchId, link.entity, link.external_key);
    }
    run(db, `UPDATE import_batches SET status = 'rolled_back', rolled_back_at = ?, rollback_json = ? WHERE id = ? AND company_id = ?`, now.toISOString(), JSON.stringify({ deleted, kept: kept.length }), batchId, companyId);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* closed */
    }
    throw error;
  }
  return { ok: true as const, deleted, kept };
}

export function listImportBatches(db: DB, companyId: string) {
  return many<{ id: string; source: string; status: string; created_by: string | null; summary_json: string | null; created_at: string; rolled_back_at: string | null; rollback_json: string | null; created_by_name: string | null }>(
    db,
    `SELECT b.*, u.name AS created_by_name FROM import_batches b LEFT JOIN users u ON u.id = b.created_by WHERE b.company_id = ? ORDER BY b.created_at DESC LIMIT 50`,
    companyId,
  ).map((row) => ({
    id: row.id,
    source: row.source,
    status: row.status,
    createdBy: row.created_by_name,
    createdAt: row.created_at,
    rolledBackAt: row.rolled_back_at,
    summary: row.summary_json ? JSON.parse(row.summary_json) : null,
    rollback: row.rollback_json ? JSON.parse(row.rollback_json) : null,
  }));
}
