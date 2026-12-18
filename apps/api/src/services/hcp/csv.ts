/**
 * Housecall Pro CSV exports -> normalized records.
 *
 * Column names come from Housecall Pro's own help center and real export files:
 *  - Customers export (Customers > Actions > Export): First Name, Last Name, Mobile Number, Email, Company,
 *    Job Title, Work Number, Home Number, Tags, Notes, ID, plus numbered address slots
 *    "Address_1 Street Line 1 / Street Line 2 / City / State / Postal Code / Billing? / Notes" (slot count varies).
 *  - Jobs list export (Jobs > Edit columns > Actions > Export, help article 8241575): Job #, Customer name,
 *    Customer email / mobile number / home number / work number / tags / lead source, Address, Street, Street 2,
 *    City, State, Zip code, Company, Job name, Job description, Job type, Job status, Job tags, Job lead source,
 *    Assigned employees, Job created date, Job scheduled start date, Job scheduled end date, Job completed date,
 *    Notes, Job amount, Paid amount, Due amount, Tax amount, Discount amount...
 *  - Estimates list export (same article): Customer columns, Estimate status, Estimate lead source, Estimate tags,
 *    Description, Job type, Employees, Notes, Created date, Scheduled date, Completed date, Outcome, Options count,
 *    Open value, Won value, Lost value, Discount amount, Sub-total, Tax rate, Tax amount.
 *  - Exported job/invoice report (help article 2999685): Invoice Number, HCP ID, Created At, Date, End Time,
 *    Customer, First Name, Last Name, Email, Company, Mobile Phone, Home Phone, Customer Tags, Address, Street,
 *    Street Line 2, City, State, Zip, Description, Line Items, Amount, Labor, Materials, Subtotal, Payment History,
 *    Credit Card Fee, Paid Amount, Due, Discount, Tax, Taxable Amount, Tax rate, Job Tags, Notes, Employee,
 *    Job Status, Finished, Payment, Invoice Sent, Window, Attachments, Segments, Tip Amount...
 *
 * Exports carry whatever columns/filters were on screen, so every lookup goes through alias lists and anything
 * we don't use is reported as "unmapped" instead of failing.
 */
import { zonedTimeToUtc } from "@serviceprolink/shared";
import type { HcpAddress, HcpCustomer, HcpCustomerRef, HcpDataset, HcpEstimate, HcpInvoice, HcpJob, HcpKind, HcpLine, HcpPayment } from "./types";
import { emptyDataset } from "./types";

/* --------------------------------------------------------------- parsing */

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks (HCP notes often do). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

/** "Job #" -> "job number", "Address_1 Street Line 1" -> "address 1 street line 1", "Billing?" -> "billing". */
export function normalizeHeader(header: string): string {
  return header
    .replace(/#/g, " number ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

type Row = Map<string, string>;

/**
 * Housecall Pro wraps numbers as Excel text formulas so spreadsheets keep them as text: the cell arrives as ="3".
 * Unwrap ="3" / ='3' (and the quote-escaped =""3"") so job, estimate and invoice numbers are plain "3".
 */
export function stripExcelText(value: string): string {
  const text = value.trim();
  const match = text.match(/^=\s*"([\s\S]*)"$/) ?? text.match(/^=\s*'([\s\S]*)'$/);
  if (!match) return value;
  return match[1].replace(/""/g, '"').trim();
}

function toRows(text: string): { headers: string[]; rows: Row[] } {
  const table = parseCsv(text);
  if (!table.length) return { headers: [], rows: [] };
  const raw = table[0].map((cell) => cell.trim());
  const headers = raw.map(normalizeHeader);
  const rows = table.slice(1).map((cells) => {
    const map: Row = new Map();
    headers.forEach((header, index) => {
      if (!header) return;
      const value = stripExcelText((cells[index] ?? "").trim());
      if (!map.has(header) || (!map.get(header) && value)) map.set(header, value);
    });
    return map;
  });
  return { headers: raw, rows };
}

/* ----------------------------------------------------------- aliasing */

const A = {
  hcpId: ["hcp id", "id", "customer id"],
  firstName: ["first name", "customer first name"],
  lastName: ["last name", "customer last name"],
  displayName: ["customer", "customer name", "display name", "name", "billed to"],
  company: ["company", "company name"],
  jobTitle: ["job title"],
  mobile: ["mobile number", "mobile phone", "customer mobile number", "mobile", "cell", "cell phone", "phone", "phone number"],
  home: ["home number", "home phone", "customer home number"],
  work: ["work number", "work phone", "customer work number"],
  email: ["email", "email address", "customer email"],
  customerTags: ["customer tags", "tags"],
  customerNotes: ["notes", "customer notes"],
  customerLeadSource: ["customer lead source", "lead source", "source"],
  street: ["street", "street line 1", "address line 1", "address 1", "service address"],
  street2: ["street 2", "street line 2", "address line 2", "address 2"],
  city: ["city"],
  state: ["state", "province"],
  zip: ["zip", "zip code", "postal code", "zipcode"],
  fullAddress: ["address", "full address"],
  jobNumber: ["job number", "job", "invoice number", "invoice"],
  jobHcpId: ["hcp id", "job id"],
  jobName: ["job name"],
  description: ["job description", "description"],
  jobType: ["job type"],
  jobStatus: ["job status", "status", "work status"],
  jobTags: ["job tags"],
  jobLeadSource: ["job lead source", "job source", "lead source"],
  employees: ["assigned employees", "employee", "employees", "assigned employee", "assigned to", "technician", "technicians"],
  created: ["job created date", "created at", "created date", "created on", "created"],
  start: ["job scheduled start date", "scheduled start", "scheduled date", "date", "start"],
  end: ["job scheduled end date", "scheduled end", "end time", "end"],
  completed: ["job completed date", "completed date", "finished", "completed at", "completed"],
  jobNotes: ["notes", "job notes", "private notes"],
  total: ["job amount", "job total amount", "total amount", "amount", "total", "job revenue"],
  subtotal: ["subtotal", "sub total"],
  tax: ["tax amount", "tax"],
  taxRate: ["tax rate"],
  discount: ["discount amount", "discount"],
  paid: ["paid amount", "amount paid"],
  due: ["due amount", "due", "amount due", "balance"],
  lineItems: ["line items", "line item", "services"],
  estNumber: ["estimate number", "estimate", "estimate id number"],
  estHcpId: ["estimate id", "hcp id"],
  estStatus: ["estimate status", "status"],
  outcome: ["outcome", "estimate outcome"],
  estTags: ["estimate tags"],
  estLeadSource: ["estimate lead source", "lead source"],
  estEmployees: ["employees", "assigned employees", "employee"],
  estScheduled: ["scheduled date", "scheduled start", "date"],
  estCreated: ["created date", "created at", "created"],
  estValue: ["won value", "open value", "lost value", "sub total", "subtotal", "total", "amount", "estimate total"],
  optionName: ["option name", "option"],
  invNumber: ["invoice number", "invoice", "invoice id number"],
  paymentHistory: ["payment history", "payments"],
  paymentStatus: ["payment", "payment status"],
  invoiceSent: ["invoice sent", "invoice last sent date", "sent at"],
  invoiceDue: ["invoice due date", "due date"],
  attachments: ["attachments"],
} satisfies Record<string, string[]>;

type Field = keyof typeof A;

function pick(row: Row, field: Field, used: Set<string>): string {
  for (const alias of A[field]) {
    const value = row.get(alias);
    if (value !== undefined) {
      used.add(alias);
      if (value !== "") return value;
    }
  }
  return "";
}

/** Values HCP might use for "empty". */
function clean(value: string): string {
  return /^(n\/a|none|null|-|--)$/i.test(value.trim()) ? "" : value.trim();
}

export function parseMoney(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = value.trim();
  if (!text) return null;
  const negative = /^\(.*\)$/.test(text) || /^-/.test(text) || /-\$/.test(text);
  const digits = text.replace(/[^0-9.]/g, "");
  if (!digits || digits === ".") return null;
  const amount = Number(digits);
  if (!Number.isFinite(amount)) return null;
  return Math.round((negative ? -amount : amount) * 100) / 100;
}

/** Dates: ISO with zone stays as-is; naive ISO and US "M/D/YYYY h:mm AM" are read in the company's time zone. */
export function parseDate(value: string, timeZone: string): string | null {
  const text = clean(value);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return zoned(+m[1], +m[2], +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, timeZone);
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:,?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?)?/i);
  if (m) {
    let year = +m[3];
    if (year < 100) year += 2000;
    let hour = m[4] ? +m[4] : 0;
    const ampm = m[6]?.toLowerCase().replace(/\./g, "");
    if (ampm === "pm" && hour < 12) hour += 12;
    if (ampm === "am" && hour === 12) hour = 0;
    return zoned(year, +m[1], +m[2], hour, m[5] ? +m[5] : 0, timeZone);
  }
  const fallback = new Date(text);
  return Number.isNaN(fallback.getTime()) ? null : fallback.toISOString();
}

function zoned(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return zonedTimeToUtc({ year, month, day, hour, minute, second: 0 }, timeZone).toISOString();
}

export function splitList(value: string): string[] {
  return clean(value)
    .split(/\s*(?:[,;|\n]|\s&\s|\sand\s)\s*/i)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * HCP's "Line Items" cell lists each item with its price. The exact separator is not documented, so this accepts
 * one item per line / ";" / "|" and prices like "$1,250.00", "2 x Name $50", "Name (qty 2) - $100".
 */
export function parseLineItems(value: string): { lines: HcpLine[]; unparsed: string[] } {
  const lines: HcpLine[] = [];
  const unparsed: string[] = [];
  for (const piece of clean(value).split(/\r?\n|;|\|/).map((item) => item.trim()).filter(Boolean)) {
    const price = piece.match(/(-)?\$\s*(-)?([\d,]+(?:\.\d{1,2})?)\s*\)?\s*$/);
    if (!price || price.index === undefined) {
      unparsed.push(piece);
      continue;
    }
    const total = parseMoney(`${price[1] || price[2] ? "-" : ""}${price[3]}`) ?? 0;
    let name = piece.slice(0, price.index).replace(/[\s:\-–(@x]+$/i, "").trim();
    let qty = 1;
    const lead = name.match(/^(\d+(?:\.\d+)?)\s*x\s+(.*)$/i);
    const trail = name.match(/^(.*?)\s*\(?\b(?:qty|quantity)[:\s]*(\d+(?:\.\d+)?)\)?$/i);
    if (lead) {
      qty = Number(lead[1]);
      name = lead[2];
    } else if (trail) {
      qty = Number(trail[2]);
      name = trail[1];
    }
    name = name.replace(/[\s:\-–(]+$/, "").trim() || "Line item";
    qty = qty > 0 ? qty : 1;
    lines.push({ name, qty, unitPrice: Math.round((total / qty) * 100) / 100, total, kind: /material/i.test(name) ? "material" : "service" });
  }
  return { lines, unparsed };
}

/** "Payment History" holds time, date, method, notes and amount for each payment (partials included). */
export function parsePaymentHistory(value: string, timeZone: string): { payments: HcpPayment[]; unparsed: string[] } {
  const payments: HcpPayment[] = [];
  const unparsed: string[] = [];
  for (const piece of clean(value).split(/\r?\n|;|\|/).map((item) => item.trim()).filter(Boolean)) {
    const amountMatch = piece.match(/(-)?\$\s*([\d,]+(?:\.\d{1,2})?)/);
    if (!amountMatch) {
      unparsed.push(piece);
      continue;
    }
    const amount = parseMoney(`${amountMatch[1] ?? ""}${amountMatch[2]}`) ?? 0;
    const dateMatch = piece.match(/\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}\/\d{1,2}\/\d{2,4}(?:,?\s+\d{1,2}:\d{2}\s*[ap]\.?m\.?)?/i);
    payments.push({
      amount,
      method: paymentMethod(piece),
      paidAt: dateMatch ? parseDate(dateMatch[0], timeZone) : null,
      note: piece.replace(amountMatch[0], "").replace(dateMatch?.[0] ?? "", "").replace(/\s+/g, " ").replace(/^[\s,\-–:]+|[\s,\-–:]+$/g, "") || null,
      status: /refund|fail/i.test(piece) ? "refunded" : "succeeded",
    });
  }
  return { payments, unparsed };
}

export function paymentMethod(value: string | null | undefined): "card" | "ach" | "cash" | "check" | "other" {
  const text = (value ?? "").toLowerCase();
  if (/cash/.test(text)) return "cash";
  if (/check|cheque/.test(text)) return "check";
  if (/ach|bank|e-?check/.test(text)) return "ach";
  if (/card|credit|debit|visa|master|amex|discover|tap|stripe/.test(text)) return "card";
  return "other";
}

function percent(value: string): number | null {
  const match = clean(value).match(/(\d+(?:\.\d+)?)\s*%/);
  if (match) return Number(match[1]);
  const plain = Number(clean(value));
  return Number.isFinite(plain) && clean(value) !== "" ? plain : null;
}

/* ----------------------------------------------------------- detection */

export function isPaymentsExport(normalizedHeaders: Set<string>): boolean {
  return normalizedHeaders.has("payment amount") && normalizedHeaders.has("invoice number") && ["invoice status", "payment succeeded date", "payment method", "payment initiated date"].some((name) => normalizedHeaders.has(name));
}

export function detectKind(headers: string[]): HcpKind | null {
  const set = new Set(headers.map(normalizeHeader));
  const has = (...names: string[]) => names.some((name) => set.has(name));
  if (has("line items", "payment history") && has("invoice number", "invoice")) return "invoices";
  // Housecall Pro "Payments Export" (payments and refunds): Invoice #, Customer Name, Invoice Status, Payment Amount,
  // Payment Succeeded Date, Payment Method, Fee Amount... It has a "Customer Name" column, so it must be caught
  // before the customers check below or it would be read as a customer list.
  if (isPaymentsExport(set)) return "invoices";
  if ([...set].some((name) => name.startsWith("estimate")) || has("outcome", "options count", "won value", "open value")) return "estimates";
  if (has("job number", "job status", "assigned employees", "job scheduled start date", "job amount", "job name")) return "jobs";
  if (has("first name", "last name", "email", "mobile number", "customer name") || [...set].some((name) => /^address \d+ /.test(name))) return "customers";
  return null;
}

/* ----------------------------------------------------------- mappers */

function nameParts(first: string, last: string, display: string): { firstName: string; lastName: string } {
  if (first || last) return { firstName: first || display || "Unknown", lastName: last };
  const parts = display.trim().split(/\s+/);
  if (parts.length <= 1) return { firstName: parts[0] || "Unknown", lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

function flatAddress(row: Row, used: Set<string>): HcpAddress | null {
  let street = clean(pick(row, "street", used));
  const street2 = clean(pick(row, "street2", used));
  let city = clean(pick(row, "city", used));
  let state = clean(pick(row, "state", used));
  let zip = clean(pick(row, "zip", used));
  const full = clean(pick(row, "fullAddress", used));
  if (!street && full) {
    // "123 Main St, Pace, FL 32571"
    const parts = full.split(",").map((item) => item.trim());
    street = parts[0] ?? "";
    if (!city && parts.length >= 3) city = parts[parts.length - 2];
    const tail = parts[parts.length - 1]?.match(/^([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
    if (tail) {
      state = state || tail[1];
      zip = zip || tail[2];
    }
  }
  if (!street && !city && !zip) return null;
  return { street, street2, city, state, zip };
}

/** Customers export address slots: Address_1 ..., Address_2 ... (any count). Prefer a non-billing slot. */
function slotAddresses(row: Row, used: Set<string>): { service: HcpAddress | null; extra: HcpAddress[] } {
  const slots = new Map<number, Record<string, string>>();
  for (const [key, value] of row) {
    const match = key.match(/^address (\d+) (street line 1|street line 2|street|city|state|postal code|zip code|zip|billing|notes)$/);
    if (!match) continue;
    used.add(key);
    const slot = slots.get(+match[1]) ?? {};
    slot[match[2]] = value;
    slots.set(+match[1], slot);
  }
  const list = [...slots.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, slot]) => ({
      address: {
        street: clean(slot["street line 1"] ?? slot.street ?? ""),
        street2: clean(slot["street line 2"] ?? ""),
        city: clean(slot.city ?? ""),
        state: clean(slot.state ?? ""),
        zip: clean(slot["postal code"] ?? slot["zip code"] ?? slot.zip ?? ""),
        notes: clean(slot.notes ?? ""),
      } as HcpAddress,
      billing: /^(true|yes|y|1)$/i.test(clean(slot.billing ?? "")),
    }))
    .filter((item) => item.address.street || item.address.city || item.address.zip);
  const service = list.find((item) => !item.billing) ?? list[0];
  return { service: service?.address ?? null, extra: list.filter((item) => item !== service).map((item) => item.address) };
}

function customerRef(row: Row, used: Set<string>, address: HcpAddress | null): HcpCustomerRef {
  const display = clean(pick(row, "displayName", used));
  const { firstName, lastName } = nameParts(clean(pick(row, "firstName", used)), clean(pick(row, "lastName", used)), display);
  return {
    hcpId: null,
    firstName,
    lastName,
    company: clean(pick(row, "company", used)) || null,
    phones: [pick(row, "mobile", used), pick(row, "home", used), pick(row, "work", used)].map(clean).filter(Boolean),
    email: clean(pick(row, "email", used)).toLowerCase() || null,
    tags: splitList(pick(row, "customerTags", used)),
    leadSource: (row.has("customer lead source") && used.add("customer lead source") && clean(row.get("customer lead source") ?? "")) || null,
    address,
  };
}

function rowNotesUnmapped(headers: string[], used: Set<string>): string[] {
  return headers.filter((header) => header && !used.has(normalizeHeader(header)));
}

export type CsvFile = {
  name?: string;
  text: string;
  kind?: HcpKind | null;
  /** HCP's job/invoice report has one row per job, so each invoice row also describes its job. Generic invoice files don't. */
  invoiceRowsAreJobs?: boolean;
};

/** Reads any mix of HCP CSV exports into one dataset (kinds auto-detected from the header row). */
export function readHcpCsv(files: CsvFile[], timeZone: string, system: "hcp" | "csv" = "hcp", label = "Housecall Pro"): HcpDataset {
  const data = emptyDataset("csv", system, label);
  for (const file of files) {
    const { headers, rows } = toRows(file.text);
    const kind = file.kind || detectKind(headers);
    const paymentsExport = kind === "invoices" && isPaymentsExport(new Set(headers.map(normalizeHeader)));
    const label = file.name || "file";
    if (!kind) {
      data.errors.push({ entity: "file", ref: label, message: "Couldn't tell what this file holds. Expected a Customers, Jobs, Estimates or job/invoice export (or pick the type and map the columns)." });
      continue;
    }
    data.files.push({ name: label, kind, rows: rows.length });
    const used = new Set<string>();
    rows.forEach((row, index) => {
      const ref = `${label} row ${index + 2}`;
      try {
        if (kind === "customers") data.customers.push(csvCustomer(row, used));
        else if (kind === "jobs") data.jobs.push(csvJob(row, used, timeZone));
        else if (kind === "estimates") mergeEstimate(data.estimates, csvEstimate(row, used, timeZone));
        else if (paymentsExport) {
          /* handled below, grouped by invoice */
        } else {
          const { invoice, job } = csvInvoice(row, used, timeZone, data.warnings, ref);
          if (file.invoiceRowsAreJobs === false) {
            // Generic invoice file: link to a job only through an explicit Job # column.
            invoice.jobHcpId = null;
            invoice.jobNumber = row.get("job number") ? job.number : null;
          } else data.jobs.push(job);
          data.invoices.push(invoice);
        }
      } catch (error) {
        data.errors.push({ entity: kind, ref, message: error instanceof Error ? error.message : String(error) });
      }
    });
    if (paymentsExport) {
      readPaymentsExport(rows, timeZone, data, label);
      for (const header of headers) if (PAYMENTS_EXPORT_COLUMNS.includes(normalizeHeader(header))) used.add(normalizeHeader(header));
    }
    const unmapped = rowNotesUnmapped(headers, used);
    data.unmapped[kind] = [...new Set([...(data.unmapped[kind] ?? []), ...unmapped])];
  }
  // A jobs export and an invoice report can both describe the same job: keep one, merged.
  data.jobs = mergeJobs(data.jobs);
  return data;
}

function csvCustomer(row: Row, used: Set<string>): HcpCustomer {
  const slots = slotAddresses(row, used);
  const address = slots.service ?? flatAddress(row, used);
  const display = clean(pick(row, "displayName", used));
  const { firstName, lastName } = nameParts(clean(pick(row, "firstName", used)), clean(pick(row, "lastName", used)), display);
  pick(row, "jobTitle", used);
  const notes = [clean(pick(row, "customerNotes", used)), ...(address?.notes ? [`Address note: ${address.notes}`] : [])].filter(Boolean).join("\n");
  return {
    hcpId: clean(pick(row, "hcpId", used)) || null,
    firstName,
    lastName,
    company: clean(pick(row, "company", used)) || null,
    mobile: clean(pick(row, "mobile", used)) || null,
    home: clean(pick(row, "home", used)) || null,
    work: clean(pick(row, "work", used)) || null,
    email: clean(pick(row, "email", used)).toLowerCase() || null,
    tags: splitList(pick(row, "customerTags", used)),
    notes: notes || null,
    leadSource: clean(pick(row, "customerLeadSource", used)) || null,
    address,
    extraAddresses: slots.extra,
  };
}

function csvJob(row: Row, used: Set<string>, timeZone: string): HcpJob {
  const address = flatAddress(row, used);
  const number = clean(pick(row, "jobNumber", used));
  const lineCell = pick(row, "lineItems", used);
  const parsed = parseLineItems(lineCell);
  ["hcp id", "job id"].forEach((name) => row.has(name) && used.add(name));
  return {
    hcpId: clean(row.get("hcp id") || row.get("job id") || "") || null,
    number: number || null,
    customer: customerRef(row, used, address),
    name: clean(pick(row, "jobName", used)) || null,
    description: clean(pick(row, "description", used)) || null,
    jobType: clean(pick(row, "jobType", used)) || null,
    status: clean(pick(row, "jobStatus", used)) || null,
    tags: splitList(pick(row, "jobTags", used)),
    leadSource: jobLeadSource(row, used),
    employees: splitList(pick(row, "employees", used)).map((name) => ({ id: null, name, email: null })),
    createdAt: parseDate(pick(row, "created", used), timeZone),
    scheduledStart: parseDate(pick(row, "start", used), timeZone),
    scheduledEnd: parseDate(pick(row, "end", used), timeZone),
    completedAt: parseDate(pick(row, "completed", used), timeZone),
    notes: splitNotes(pick(row, "jobNotes", used)),
    lines: parsed.lines,
    total: parseMoney(pick(row, "total", used)),
    dueAmount: parseMoney(pick(row, "due", used)),
    address,
    deleted: false,
    originalEstimateId: null,
    attachments: Number(clean(pick(row, "attachments", used))) || 0,
    attachmentNames: [],
  };
}

function jobLeadSource(row: Row, used: Set<string>): string | null {
  for (const name of ["job lead source", "job source"]) {
    if (row.has(name)) used.add(name);
    const value = clean(row.get(name) ?? "");
    if (value) return value;
  }
  // A bare "Lead source" column on a jobs export is the job's when there is no separate customer column.
  if (!row.has("customer lead source") && row.has("lead source")) {
    used.add("lead source");
    return clean(row.get("lead source") ?? "") || null;
  }
  return null;
}

function splitNotes(value: string): string[] {
  const text = clean(value);
  return text ? [text] : [];
}

function csvEstimate(row: Row, used: Set<string>, timeZone: string): HcpEstimate {
  const address = flatAddress(row, used);
  const parsed = parseLineItems(pick(row, "lineItems", used));
  const outcome = clean(pick(row, "outcome", used));
  // Pick the value column that matches the outcome (Won value for won, Lost value for lost, else Open value).
  const valueFor = (name: string) => parseMoney(row.get(name) ?? "");
  ["won value", "open value", "lost value"].forEach((name) => row.has(name) && used.add(name));
  const won = valueFor("won value");
  const lost = valueFor("lost value");
  const open = valueFor("open value");
  const fallback = parseMoney(pick(row, "estValue", used));
  const total = /won|approved/i.test(outcome) ? won ?? fallback : /lost|declined/i.test(outcome) ? lost ?? fallback : open ?? won ?? lost ?? fallback;
  const optionName = clean(pick(row, "optionName", used)) || "Option 1";
  pick(row, "subtotal", used);
  return {
    hcpId: clean(row.get("estimate id") || row.get("hcp id") || "") || null,
    number: clean(pick(row, "estNumber", used)) || null,
    customer: customerRef(row, used, address),
    status: clean(pick(row, "estStatus", used)) || null,
    outcome: outcome || null,
    description: clean(pick(row, "description", used)) || null,
    tags: splitList(pick(row, "estTags", used)),
    leadSource: clean(pick(row, "estLeadSource", used)) || null,
    employees: splitList(pick(row, "estEmployees", used)).map((name) => ({ id: null, name, email: null })),
    createdAt: parseDate(pick(row, "estCreated", used), timeZone),
    scheduledStart: parseDate(pick(row, "estScheduled", used), timeZone),
    notes: splitNotes(pick(row, "jobNotes", used)),
    taxRate: percent(pick(row, "taxRate", used)),
    discount: parseMoney(pick(row, "discount", used)),
    options: [{ hcpId: null, name: optionName, approval: /won|approved/i.test(outcome) ? "approved" : /lost|declined/i.test(outcome) ? "declined" : null, lines: parsed.lines, total }],
    address,
  };
}

/** An estimates export with one row per option gets grouped back into one estimate. */
function mergeEstimate(list: HcpEstimate[], next: HcpEstimate) {
  const key = next.hcpId || next.number;
  const existing = key ? list.find((item) => (item.hcpId || item.number) === key) : undefined;
  if (!existing) {
    list.push(next);
    return;
  }
  const option = next.options[0];
  if (existing.options.some((item) => item.name === option.name)) option.name = `Option ${existing.options.length + 1}`;
  existing.options.push(option);
}

function csvInvoice(row: Row, used: Set<string>, timeZone: string, warnings: string[], ref: string): { invoice: HcpInvoice; job: HcpJob } {
  const job = csvJob(row, used, timeZone);
  const number = clean(pick(row, "invNumber", used)) || job.number;
  const parsedLines = parseLineItems(row.get("line items") ?? "");
  const history = parsePaymentHistory(pick(row, "paymentHistory", used), timeZone);
  if (parsedLines.unparsed.length) warnings.push(`${ref}: ${parsedLines.unparsed.length} line item text(s) had no price and were kept as a note.`);
  if (history.unparsed.length) warnings.push(`${ref}: ${history.unparsed.length} payment history entr(ies) had no amount.`);
  const subtotal = parseMoney(pick(row, "subtotal", used));
  const tax = parseMoney(pick(row, "tax", used)) ?? 0;
  const discount = Math.abs(parseMoney(pick(row, "discount", used)) ?? 0);
  // "Amount" on this report is the invoice total; Subtotal is before tax and discounts.
  const amount = parseMoney(row.get("amount") ?? "");
  ["labor", "materials", "credit card fee", "taxable amount", "window", "segments", "hc job", "tip amount", "online booking source", "travel duration", "on job duration", "total duration"].forEach((name) => row.has(name) && used.add(name));
  const total = amount ?? (subtotal !== null ? Math.round((subtotal - discount + tax) * 100) / 100 : job.total);
  const paidAmount = parseMoney(pick(row, "paid", used));
  const dueAmount = parseMoney(pick(row, "due", used));
  const paymentStatus = clean(pick(row, "paymentStatus", used));
  const sent = clean(pick(row, "invoiceSent", used)).split(/\r?\n|;|,(?=\s*\d)/)[0] ?? "";
  const invoice: HcpInvoice = {
    hcpId: job.hcpId ? `inv:${job.hcpId}` : null,
    number: number || null,
    jobHcpId: job.hcpId,
    jobNumber: job.number,
    customer: job.customer,
    lines: parsedLines.lines,
    unparsedLines: parsedLines.unparsed,
    subtotal,
    discount,
    tax,
    taxRate: percent(pick(row, "taxRate", used)),
    total,
    paidAmount,
    dueAmount,
    paymentStatus: paymentStatus || null,
    payments: history.payments,
    dueDate: parseDate(pick(row, "invoiceDue", used), timeZone),
    sentAt: parseDate(sent, timeZone),
    createdAt: job.createdAt,
    status: null,
  };
  if (job.total === null) job.total = total;
  if (!job.lines.length) job.lines = parsedLines.lines;
  return { invoice, job };
}


/* ------------------------------------------- Housecall Pro Payments export */

const PAYMENTS_EXPORT_COLUMNS = [
  "invoice number",
  "customer name",
  "invoice status",
  "payment amount",
  "payment succeeded date",
  "tax amount",
  "tip amount",
  "payment method",
  "fee amount",
  "fee type",
  "invoice source",
  "payment initiated date",
  "surcharge",
  "surcharge tax",
  "service address zip",
];

function paymentsExportMethod(value: string): HcpPayment["method"] {
  const text = value.toLowerCase();
  // "Cash / Check / Other" doesn't say which one, so keep it as "other" instead of guessing cash.
  if (/cash\s*\/\s*check/.test(text)) return "other";
  if (/financ/.test(text)) return "other";
  return paymentMethod(value);
}

/**
 * Payments export: one row per payment or refund. Rows are grouped into one invoice per Invoice #.
 * The file has no invoice total and no job #, so the total stays unknown here and the importer matches the
 * invoice to a job (by customer, amounts and balance) to fill it in.
 */
function readPaymentsExport(rows: Row[], timeZone: string, data: HcpDataset, label: string) {
  const byInvoice = new Map<string, HcpInvoice>();
  rows.forEach((row, index) => {
    const ref = `${label} row ${index + 2}`;
    try {
      const number = clean(row.get("invoice number") ?? "");
      if (!number) throw new Error("Payment row has no invoice number.");
      const amount = parseMoney(row.get("payment amount") ?? "");
      const name = clean(row.get("customer name") ?? "");
      const { firstName, lastName } = nameParts("", "", name);
      const zip = clean(row.get("service address zip") ?? "");
      const status = clean(row.get("invoice status") ?? "").toLowerCase();
      const methodText = clean(row.get("payment method") ?? "");
      const fee = parseMoney(row.get("fee amount") ?? "");
      const tip = parseMoney(row.get("tip amount") ?? "");
      const tax = parseMoney(row.get("tax amount") ?? "") ?? 0;
      const surcharge = parseMoney(row.get("surcharge") ?? "") ?? 0;
      const feeType = clean(row.get("fee type") ?? "");
      const succeeded = parseDate(row.get("payment succeeded date") ?? "", timeZone);
      const initiated = parseDate(row.get("payment initiated date") ?? "", timeZone);
      let invoice = byInvoice.get(number);
      if (!invoice) {
        invoice = {
          hcpId: null,
          number,
          jobHcpId: null,
          jobNumber: null,
          customer: { hcpId: null, firstName, lastName, company: null, phones: [], email: null, tags: [], leadSource: null, address: null },
          lines: [],
          unparsedLines: [],
          subtotal: null,
          discount: 0,
          tax: 0,
          taxRate: null,
          total: null,
          paidAmount: null,
          dueAmount: null,
          paymentStatus: status || null,
          payments: [],
          dueDate: null,
          sentAt: null,
          createdAt: null,
          status: status || null,
          paymentsExport: true,
          serviceZip: zip || null,
        };
        byInvoice.set(number, invoice);
      }
      if (status && invoice.status && status !== invoice.status) data.warnings.push(`Invoice ${number}: payment rows disagree on the invoice status ("${invoice.status}" vs "${status}").`);
      invoice.tax = Math.round((invoice.tax + tax) * 100) / 100;
      const refund = amount !== null && amount < 0;
      const noteBits = [
        refund ? "Refund" : "",
        methodText ? `Method there: ${methodText}` : "",
        feeType ? `Fee type: ${feeType}` : "",
        surcharge ? `Surcharge: $${surcharge.toFixed(2)}` : "",
        initiated && succeeded && initiated !== succeeded ? `Initiated ${initiated.slice(0, 10)}` : "",
      ].filter(Boolean);
      if (amount === null) data.warnings.push(`${ref}: payment on invoice ${number} has no amount; skipped.`);
      else
        invoice.payments.push({
          amount,
          method: paymentsExportMethod(methodText),
          paidAt: succeeded ?? initiated,
          note: noteBits.join("; ") || null,
          // Refunds are stored the way the app records them: a succeeded payment with a negative amount.
          status: "succeeded",
          fee: fee ?? null,
          tip: tip ?? null,
        });
      const when = initiated ?? succeeded;
      if (when && (!invoice.createdAt || when < invoice.createdAt)) invoice.createdAt = when;
    } catch (error) {
      data.errors.push({ entity: "invoices", ref, message: error instanceof Error ? error.message : String(error) });
    }
  });
  for (const invoice of byInvoice.values()) {
    invoice.paidAmount = Math.round(invoice.payments.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
    data.invoices.push(invoice);
  }
}

function mergeJobs(jobs: HcpJob[]): HcpJob[] {
  const byKey = new Map<string, HcpJob>();
  const out: HcpJob[] = [];
  for (const job of jobs) {
    const key = job.number ? `n:${job.number}` : job.hcpId ? `h:${job.hcpId}` : null;
    const existing = key ? byKey.get(key) : undefined;
    if (!existing) {
      if (key) byKey.set(key, job);
      out.push(job);
      continue;
    }
    for (const field of Object.keys(job) as (keyof HcpJob)[]) {
      const current = existing[field];
      const incoming = job[field];
      const empty = current === null || current === "" || (Array.isArray(current) && current.length === 0) || current === 0;
      if (empty && incoming !== null && incoming !== undefined) (existing as Record<string, unknown>)[field] = incoming;
    }
  }
  return out;
}

/* ------------------------------------------------- generic column mapping */

/**
 * Any other tool's CSV (Jobber, ServiceTitan, a spreadsheet...). The user maps their columns to these fields on the
 * mapping screen; we rewrite the header row to the canonical names the reader above already understands.
 * `header` must be the first alias the reader checks for that field.
 */
export type GenericField = { key: string; label: string; header: string; hint?: string; required?: boolean };

const CUSTOMER_REF: GenericField[] = [
  { key: "customerName", label: "Customer name", header: "Customer name", hint: "Full name, or map first/last below" },
  { key: "customerFirst", label: "Customer first name", header: "First Name" },
  { key: "customerLast", label: "Customer last name", header: "Last Name" },
  { key: "customerPhone", label: "Customer phone", header: "Customer mobile number" },
  { key: "customerEmail", label: "Customer email", header: "Customer email" },
  { key: "street", label: "Street", header: "Street" },
  { key: "street2", label: "Street line 2", header: "Street 2" },
  { key: "city", label: "City", header: "City" },
  { key: "state", label: "State", header: "State" },
  { key: "zip", label: "ZIP", header: "Zip" },
  { key: "fullAddress", label: "Full address (one column)", header: "Address" },
];

export const GENERIC_FIELDS: Record<HcpKind, GenericField[]> = {
  customers: [
    { key: "externalId", label: "Customer ID (from your old system)", header: "ID", hint: "Makes re-runs update instead of duplicating" },
    { key: "fullName", label: "Full name", header: "Customer" },
    { key: "firstName", label: "First name", header: "First Name" },
    { key: "lastName", label: "Last name", header: "Last Name" },
    { key: "company", label: "Company", header: "Company" },
    { key: "phone", label: "Mobile / main phone", header: "Mobile Number" },
    { key: "homePhone", label: "Home phone", header: "Home Number" },
    { key: "workPhone", label: "Work phone", header: "Work Number" },
    { key: "email", label: "Email", header: "Email" },
    { key: "street", label: "Street", header: "Street" },
    { key: "street2", label: "Street line 2", header: "Street 2" },
    { key: "city", label: "City", header: "City" },
    { key: "state", label: "State", header: "State" },
    { key: "zip", label: "ZIP", header: "Zip" },
    { key: "fullAddress", label: "Full address (one column)", header: "Address" },
    { key: "tags", label: "Tags", header: "Tags", hint: "Comma separated" },
    { key: "notes", label: "Notes", header: "Notes" },
    { key: "leadSource", label: "Lead source", header: "Lead Source" },
  ],
  jobs: [
    { key: "number", label: "Job number", header: "Job #", required: true },
    ...CUSTOMER_REF,
    { key: "title", label: "Job title", header: "Job name" },
    { key: "description", label: "Description", header: "Job description" },
    { key: "jobType", label: "Job / service type", header: "Job type" },
    { key: "status", label: "Status", header: "Job status", hint: "Scheduled, In progress, Completed, Canceled..." },
    { key: "techs", label: "Assigned techs", header: "Assigned employees", hint: "Names or emails, comma separated" },
    { key: "created", label: "Created date", header: "Job created date" },
    { key: "start", label: "Scheduled start", header: "Job scheduled start date" },
    { key: "end", label: "Scheduled end", header: "Job scheduled end date" },
    { key: "completed", label: "Completed date", header: "Job completed date" },
    { key: "total", label: "Job total", header: "Job amount" },
    { key: "lineItems", label: "Line items (text with $ prices)", header: "Line items" },
    { key: "notes", label: "Notes", header: "Notes" },
    { key: "tags", label: "Job tags", header: "Job tags" },
    { key: "leadSource", label: "Lead source", header: "Job lead source" },
  ],
  estimates: [
    { key: "number", label: "Estimate / quote number", header: "Estimate #", required: true },
    ...CUSTOMER_REF,
    { key: "status", label: "Status", header: "Estimate status", hint: "Draft, Sent, Approved, Declined..." },
    { key: "outcome", label: "Outcome (won / lost)", header: "Outcome" },
    { key: "optionName", label: "Option name (one row per option)", header: "Option name" },
    { key: "lineItems", label: "Line items (text with $ prices)", header: "Line items" },
    { key: "total", label: "Total", header: "Total" },
    { key: "techs", label: "Salesperson / assigned", header: "Employees" },
    { key: "created", label: "Created date", header: "Created date" },
    { key: "scheduled", label: "Scheduled date", header: "Scheduled date" },
    { key: "notes", label: "Notes", header: "Notes" },
    { key: "taxRate", label: "Tax rate %", header: "Tax rate" },
    { key: "discount", label: "Discount $", header: "Discount amount" },
    { key: "leadSource", label: "Lead source", header: "Estimate lead source" },
  ],
  invoices: [
    { key: "number", label: "Invoice number", header: "Invoice Number", required: true },
    { key: "jobNumber", label: "Job number (links the invoice to a job)", header: "Job #" },
    { key: "customerName", label: "Customer name", header: "Customer" },
    { key: "customerFirst", label: "Customer first name", header: "First Name" },
    { key: "customerLast", label: "Customer last name", header: "Last Name" },
    { key: "customerPhone", label: "Customer phone", header: "Mobile Phone" },
    { key: "customerEmail", label: "Customer email", header: "Email" },
    { key: "created", label: "Invoice date", header: "Created At" },
    { key: "dueDate", label: "Due date", header: "Invoice due date" },
    { key: "lineItems", label: "Line items (text with $ prices)", header: "Line Items" },
    { key: "subtotal", label: "Subtotal (before tax/discount)", header: "Subtotal" },
    { key: "discount", label: "Discount $", header: "Discount" },
    { key: "tax", label: "Tax $", header: "Tax" },
    { key: "total", label: "Total", header: "Amount" },
    { key: "paid", label: "Amount paid", header: "Paid Amount" },
    { key: "due", label: "Balance due", header: "Due" },
    { key: "paymentStatus", label: "Paid / unpaid status", header: "Payment" },
    { key: "paymentHistory", label: "Payments (date, method, $ amount)", header: "Payment History" },
  ],
};

/** Extra names other tools commonly use; suggestions only, the user confirms every mapping. */
const GENERIC_SYNONYMS: Record<string, string[]> = {
  fullName: ["client", "client name", "display name", "customer", "customer name", "name", "contact", "contact name", "full name"],
  customerName: ["client", "client name", "customer", "customer name", "name", "contact name", "billed to"],
  firstName: ["first name", "first", "given name"],
  customerFirst: ["first name", "client first name", "customer first name"],
  lastName: ["last name", "last", "surname", "family name"],
  customerLast: ["last name", "client last name", "customer last name"],
  phone: ["phone", "phone number", "mobile", "mobile phone", "mobile number", "cell", "cell phone", "main phone", "main phone number", "primary phone", "telephone"],
  customerPhone: ["phone", "client phone", "customer phone", "phone number", "mobile", "mobile phone", "customer mobile number"],
  email: ["email", "e mail", "email address", "primary email", "main email"],
  customerEmail: ["email", "client email", "customer email", "email address"],
  externalId: ["id", "client id", "customer id", "account number", "client number"],
  company: ["company", "company name", "business", "business name"],
  street: ["street", "street 1", "street address", "address 1", "address line 1", "service street", "property street", "billing street"],
  street2: ["street 2", "address 2", "address line 2", "unit", "apt", "suite"],
  city: ["city", "town", "service city", "property city", "billing city"],
  state: ["state", "province", "region", "state province", "service state", "property state"],
  zip: ["zip", "zip code", "postal code", "postcode", "zip postal code", "service zip", "property zip"],
  fullAddress: ["address", "full address", "service address", "property address", "billing address"],
  tags: ["tags", "labels", "client tags", "customer tags"],
  notes: ["notes", "note", "comments", "internal notes", "private notes", "description notes"],
  leadSource: ["lead source", "source", "referral source", "how did you hear", "marketing source"],
  number: ["job number", "job", "number", "quote number", "quote", "estimate number", "estimate", "invoice number", "invoice", "work order", "work order number", "id"],
  jobNumber: ["job number", "job", "work order", "work order number", "job id"],
  title: ["title", "job title", "job name", "name", "service"],
  description: ["description", "job description", "details", "instructions"],
  jobType: ["job type", "service type", "type", "category"],
  status: ["status", "job status", "quote status", "estimate status", "invoice status", "stage"],
  outcome: ["outcome", "result", "won lost"],
  techs: ["assigned to", "assigned", "assigned employees", "team", "technician", "technicians", "crew", "salesperson", "sales rep", "employees", "visit assigned to"],
  created: ["created", "created date", "created at", "date created", "issued", "issued date", "issue date", "invoice date", "date"],
  start: ["start", "start date", "scheduled start", "scheduled date", "visit date", "appointment", "date"],
  scheduled: ["scheduled", "scheduled date", "visit date", "appointment"],
  end: ["end", "end date", "scheduled end"],
  completed: ["completed", "completed date", "completed at", "closed date", "finished"],
  total: ["total", "total amount", "amount", "job total", "quote total", "invoice total", "grand total", "total"],
  subtotal: ["subtotal", "sub total", "pre tax total"],
  tax: ["tax", "tax amount", "sales tax"],
  taxRate: ["tax rate", "tax percent"],
  discount: ["discount", "discount amount"],
  paid: ["paid", "amount paid", "paid amount", "payments", "total paid"],
  due: ["balance", "balance due", "due", "amount due", "outstanding"],
  paymentStatus: ["payment status", "paid status", "status"],
  paymentHistory: ["payment history", "payments detail"],
  lineItems: ["line items", "items", "services", "products services", "line item"],
  optionName: ["option", "option name"],
  dueDate: ["due date", "payment due", "due"],
  homePhone: ["home phone", "home number", "landline"],
  workPhone: ["work phone", "work number", "office phone", "business phone"],
};

export function suggestMapping(headers: string[], kind: HcpKind): Record<string, string | null> {
  const normalized = headers.map((header) => ({ header, norm: normalizeHeader(header) }));
  const taken = new Set<string>();
  const out: Record<string, string | null> = {};
  for (const field of GENERIC_FIELDS[kind]) {
    const names = [normalizeHeader(field.header), ...(GENERIC_SYNONYMS[field.key] ?? [])];
    const hit = names.map((name) => normalized.find((item) => item.norm === name && !taken.has(item.header))).find(Boolean);
    out[field.key] = hit ? hit.header : null;
    if (hit) taken.add(hit.header);
  }
  return out;
}

export function inspectCsv(text: string) {
  const table = parseCsv(text);
  const headers = (table[0] ?? []).map((cell) => cell.trim());
  // HCP exports are recognised by their exact headers; anything else gets a best guess the user can change.
  const words = headers.map(normalizeHeader).join(" | ");
  const guess: HcpKind = /invoice/.test(words) ? "invoices" : /quote|estimate/.test(words) ? "estimates" : /\bjob\b|work order|visit|appointment/.test(words) ? "jobs" : "customers";
  const detected = detectKind(headers) ?? guess;
  return {
    headers,
    rows: Math.max(0, table.length - 1),
    sample: table.slice(1, 4),
    detected,
    suggestions: Object.fromEntries((Object.keys(GENERIC_FIELDS) as HcpKind[]).map((kind) => [kind, suggestMapping(headers, kind)])) as Record<HcpKind, Record<string, string | null>>,
    fields: GENERIC_FIELDS,
  };
}

function quote(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Rewrites a CSV so mapped columns carry canonical names; everything else is kept as "Unmapped: <name>". */
export function applyMapping(text: string, kind: HcpKind, mapping: Record<string, string | null | undefined>): string {
  const table = parseCsv(text);
  if (!table.length) return "";
  const headers = table[0].map((cell) => cell.trim());
  const fields = GENERIC_FIELDS[kind];
  const columns: { header: string; source: number }[] = [];
  const used = new Set<number>();
  for (const field of fields) {
    const source = mapping[field.key];
    if (!source) continue;
    const index = headers.indexOf(source);
    if (index < 0) continue;
    columns.push({ header: field.header, source: index });
    used.add(index);
  }
  headers.forEach((header, index) => {
    if (!used.has(index) && header) columns.push({ header: `Unmapped: ${header}`, source: index });
  });
  return [columns.map((column) => quote(column.header)), ...table.slice(1).map((row) => columns.map((column) => quote(row[column.source] ?? "")))].map((row) => row.join(",")).join("\n");
}
