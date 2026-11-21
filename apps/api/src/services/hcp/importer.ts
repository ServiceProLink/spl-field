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
import { id as newId, many, one, run, type DB } from "../../db";
import type { HcpAddress, HcpCustomer, HcpCustomerRef, HcpDataset, HcpEmployeeRef, HcpEstimate, HcpInvoice, HcpJob, HcpLine } from "./types";

const LIST_CAP = 100;

export type JobStatusMap = { status: "scheduled" | "en_route" | "in_progress" | "complete"; skip?: "canceled"; unknown?: boolean };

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
  if (/lost|declined|rejected/.test(outcome) || (approvals.length && approvals.every((item) => /declined|rejected/.test(item))) || /declined|rejected|lost/.test(text)) return { status: "declined" };
  if (/expired|cancel/.test(text)) return { status: "lost" };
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
  private byPhone = new Map<string, string>();
  private byEmail = new Map<string, string>();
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
      if (normalized && !this.byPhone.has(normalized)) this.byPhone.set(normalized, row.id);
    }
    if (row.email && !this.byEmail.has(row.email.toLowerCase())) this.byEmail.set(row.email.toLowerCase(), row.id);
    const name = `${row.first_name} ${row.last_name}`.trim().toLowerCase();
    if (name) this.byName.set(name, [...(this.byName.get(name) ?? []), row.id]);
    this.customerNames.set(row.id, `${row.first_name} ${row.last_name}`.trim());
  }

  /** Remember every phone/email a record carried, so later rows with the same contact dedupe to the same customer. */
  private alias(appId: string, phones: (string | null)[], email: string | null) {
    for (const phone of phones) {
      const normalized = normalizePhone(phone);
      if (normalized && !this.byPhone.has(normalized)) this.byPhone.set(normalized, appId);
    }
    if (email && !this.byEmail.has(email.toLowerCase())) this.byEmail.set(email.toLowerCase(), appId);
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

  private findExisting(phones: string[], email: string | null): { id: string; by: string } | null {
    for (const phone of phones) {
      const normalized = normalizePhone(phone);
      const hit = normalized ? this.byPhone.get(normalized) : undefined;
      if (hit) return { id: hit, by: "phone" };
    }
    const hit = email ? this.byEmail.get(email.toLowerCase()) : undefined;
    return hit ? { id: hit, by: "email" } : null;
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
    const match = this.findExisting([c.mobile, c.home, c.work].filter(Boolean) as string[], c.email);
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
    const match = this.findExisting(ref.phones, ref.email);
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
      mapped.status === "complete" ? job.completedAt ?? job.scheduledEnd ?? null : null,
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

  /* ----------------------------------------------------------- invoices */

  importInvoice(invoice: HcpInvoice) {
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
      run(db, `UPDATE import_batches SET status = 'imported', summary_json = ? WHERE id = ?`, JSON.stringify(summaryOf(job.report)), batchId);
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
          if (step.table === "estimates") {
            for (const option of many<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ?`, appId)) run(db, `DELETE FROM estimate_lines WHERE option_id = ?`, option.id);
            run(db, `DELETE FROM estimate_options WHERE estimate_id = ?`, appId);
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
    run(db, `UPDATE import_batches SET status = 'rolled_back', rolled_back_at = ?, rollback_json = ? WHERE id = ?`, now.toISOString(), JSON.stringify({ deleted, kept: kept.length }), batchId);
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
