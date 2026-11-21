/**
 * Housecall Pro public API, READ-ONLY.
 *
 * Base https://api.housecallpro.com (no /v1), header "Authorization: Token <key>" (not Bearer). Money is integer
 * cents. Lists use {page, page_size, total_pages, total_items, <entity>[]}. Sources: docs.housecallpro.com
 * (Get Customers / Get Jobs / Get Estimates / Get Invoices / Get Employees) and hcpapi.com's live-account notes.
 *
 * This client can only send GET. There is no code path here that creates, edits or deletes anything in HCP.
 */
import type { HcpAddress, HcpCustomer, HcpCustomerRef, HcpDataset, HcpEmployeeRef, HcpEstimate, HcpInvoice, HcpJob, HcpLine, HcpPayment } from "./types";
import { emptyDataset } from "./types";
import { paymentMethod } from "./csv";

export const HCP_API_BASE = "https://api.housecallpro.com";

type Fetch = (url: string, init: { method: "GET"; headers: Record<string, string> }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown>; text(): Promise<string> }>;

let fetchImpl: Fetch = (url, init) => fetch(url, init) as never;
let sleepImpl = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tests swap in a fake HCP. */
export function setHcpFetch(next: Fetch | null, sleep?: (ms: number) => Promise<unknown>) {
  fetchImpl = next ?? ((url, init) => fetch(url, init) as never);
  if (sleep) sleepImpl = sleep as never;
}

export class HcpApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;

export class HcpReadOnlyClient {
  requests = 0;
  constructor(private apiKey: string) {}

  /** The only network method. GET, always. */
  async get(path: string, query: Record<string, string | number | string[]> = {}): Promise<Json> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (Array.isArray(value)) value.forEach((item) => params.append(key, item));
      else params.set(key, String(value));
    }
    const url = `${HCP_API_BASE}${path}${params.size ? `?${params}` : ""}`;
    for (let attempt = 0; ; attempt += 1) {
      this.requests += 1;
      const response = await fetchImpl(url, { method: "GET", headers: { Authorization: `Token ${this.apiKey}`, Accept: "application/json" } });
      // HCP rate limits are undocumented and sustained-volume; 429s succeed on retry.
      if (response.status === 429 && attempt < 4) {
        await sleepImpl(1000 * 2 ** attempt);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        const text = await response.text().catch(() => "");
        throw new HcpApiError(response.status, /permission/i.test(text) ? "This Housecall Pro key can't read that (key scope)." : "Housecall Pro refused the key. Check it was copied right, and that your plan includes the API (MAX plan).");
      }
      if (!response.ok) throw new HcpApiError(response.status, `Housecall Pro answered ${response.status} for ${path}.`);
      return (await response.json()) as Json;
    }
  }

  /** Walks every page of a bare-namespace list ({page,total_pages,<key>[]}) or an /api list ({data[]}). */
  async list(path: string, key: string, query: Record<string, string | number | string[]> = {}, maxPages = 1000): Promise<Json[]> {
    const out: Json[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const body = await this.get(path, { ...query, page, page_size: 100 });
      const items = (Array.isArray(body[key]) ? body[key] : Array.isArray(body.data) ? body.data : []) as Json[];
      out.push(...items);
      const totalPages = Number(body.total_pages ?? 0);
      if (!items.length || (totalPages && page >= totalPages) || (!totalPages && items.length < 100)) break;
    }
    return out;
  }
}

/** Read-only probe: does this key work, and what company is it for? Uses GET /company only. */
export async function testHcpKey(apiKey: string): Promise<{ ok: boolean; companyName: string | null; message: string }> {
  try {
    const company = await new HcpReadOnlyClient(apiKey).get("/company");
    const name = typeof company.name === "string" ? company.name : null;
    return { ok: true, companyName: name, message: "Key works (read-only check). This plan includes API access." };
  } catch (error) {
    return { ok: false, companyName: null, message: error instanceof Error ? error.message : "Couldn't reach Housecall Pro." };
  }
}

/* --------------------------------------------------------------- mapping */

const s = (value: unknown): string => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const cents = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) / 100 : null);
const arr = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);
const strs = (value: unknown): string[] => (Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : s((item as Json)?.name))).filter(Boolean) : []);

function address(value: unknown): HcpAddress | null {
  if (!value || typeof value !== "object") return null;
  const a = value as Json;
  const out = { street: s(a.street), street2: s(a.street_line_2), city: s(a.city), state: s(a.state), zip: s(a.zip) };
  return out.street || out.city || out.zip ? out : null;
}

function ref(value: unknown): HcpCustomerRef | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Json;
  return {
    hcpId: s(c.id) || null,
    firstName: s(c.first_name) || s(c.company) || "Unknown",
    lastName: s(c.last_name),
    company: s(c.company) || null,
    phones: [c.mobile_number, c.home_number, c.work_number].map(s).filter(Boolean),
    email: s(c.email).toLowerCase() || null,
    tags: strs(c.tags),
    leadSource: s(c.lead_source) || null,
    address: address(arr(c.addresses)[0]),
  };
}

function employees(value: unknown): HcpEmployeeRef[] {
  return arr(value).map((e) => ({ id: s(e.id) || null, name: `${s(e.first_name)} ${s(e.last_name)}`.trim(), email: s(e.email).toLowerCase() || null }));
}

function lines(value: unknown): HcpLine[] {
  return arr(value).map((item) => {
    const qty = typeof item.qty_in_hundredths === "number" ? item.qty_in_hundredths / 100 : typeof item.quantity === "number" ? item.quantity : 1;
    const unitPrice = cents(item.unit_price) ?? 0;
    const total = cents(item.amount) ?? cents(item.total_amount) ?? Math.round(qty * unitPrice * 100) / 100;
    return { name: s(item.name) || "Line item", description: s(item.description) || null, qty: qty || 1, unitPrice, total, kind: /material/i.test(s(item.kind) || s(item.type)) ? "material" : "service" };
  });
}

export function apiCustomer(c: Json): HcpCustomer {
  const addresses = arr(c.addresses).map((item) => ({ address: address(item), billing: s(item.type) === "billing" })).filter((item) => item.address);
  const service = addresses.find((item) => !item.billing) ?? addresses[0];
  return {
    hcpId: s(c.id) || null,
    firstName: s(c.first_name) || s(c.company) || "Unknown",
    lastName: s(c.last_name),
    company: s(c.company) || null,
    mobile: s(c.mobile_number) || null,
    home: s(c.home_number) || null,
    work: s(c.work_number) || null,
    email: s(c.email).toLowerCase() || null,
    tags: strs(c.tags),
    notes: s(c.notes) || null,
    leadSource: s(c.lead_source) || null,
    address: service?.address ?? null,
    extraAddresses: addresses.filter((item) => item !== service).map((item) => item.address as HcpAddress),
  };
}

export function apiJob(j: Json): HcpJob {
  const schedule = (j.schedule ?? {}) as Json;
  const stamps = (j.work_timestamps ?? {}) as Json;
  const fields = (j.job_fields ?? {}) as Json;
  const attachments = arr(j.attachments);
  return {
    hcpId: s(j.id) || null,
    number: s(j.invoice_number) || null,
    customer: ref(j.customer) ?? { hcpId: s(j.customer_id) || null, firstName: "Unknown", lastName: "", company: null, phones: [], email: null, tags: [], leadSource: null, address: null },
    name: null,
    description: s(j.description) || null,
    jobType: s((fields.job_type as Json)?.name) || null,
    status: s(j.work_status) || null,
    tags: strs(j.tags),
    leadSource: s(j.lead_source) || null,
    employees: employees(j.assigned_employees),
    createdAt: s(j.created_at) || null,
    scheduledStart: s(schedule.scheduled_start) || null,
    scheduledEnd: s(schedule.scheduled_end) || null,
    completedAt: s(stamps.completed_at) || null,
    notes: arr(j.notes).map((note) => s(note.content)).filter(Boolean),
    lines: lines(j.line_items),
    total: cents(j.total_amount),
    address: address(j.address),
    deleted: Boolean(j.deleted_at),
    originalEstimateId: s(j.original_estimate_id) || null,
    attachments: attachments.length,
    attachmentNames: attachments.map((item) => s(item.file_name) || s(item.filename) || s(item.name)).filter(Boolean),
  };
}

export function apiEstimate(e: Json, optionLines: Map<string, HcpLine[]>): HcpEstimate {
  const schedule = (e.schedule ?? {}) as Json;
  const options = arr(e.options).map((option, index) => {
    const approval = s(option.approval_status) || null;
    return { hcpId: s(option.id) || null, name: s(option.name) || `Option ${index + 1}`, approval, lines: optionLines.get(s(option.id)) ?? [], total: cents(option.total_amount) };
  });
  const approved = options.find((option) => /approved|accepted/i.test(option.approval ?? ""));
  const declined = options.length > 0 && options.every((option) => /declined|rejected/i.test(option.approval ?? ""));
  return {
    hcpId: s(e.id) || null,
    number: s(e.estimate_number) || null,
    customer: ref(e.customer) ?? { hcpId: null, firstName: "Unknown", lastName: "", company: null, phones: [], email: null, tags: [], leadSource: null, address: null },
    status: s(e.work_status) || null,
    outcome: approved ? "won" : declined ? "lost" : null,
    description: null,
    tags: strs(e.tags),
    leadSource: s(e.lead_source) || null,
    employees: employees(e.assigned_employees),
    createdAt: s(e.created_at) || null,
    scheduledStart: s(schedule.scheduled_start) || null,
    notes: arr(e.notes).map((note) => s(note.content)).filter(Boolean),
    taxRate: null,
    discount: null,
    options: options.length ? options : [{ hcpId: null, name: "Option 1", approval: null, lines: [], total: null }],
    address: address(e.address),
  };
}

export function apiInvoice(i: Json, jobCustomer: Map<string, HcpCustomerRef>): HcpInvoice {
  const taxes = arr(i.taxes);
  const tax = taxes.reduce((sum, item) => sum + (cents(item.amount) ?? 0), 0);
  // HCP invoices have no total_amount: "amount" is post-discount pre-tax; gross = amount + taxes.
  const amount = cents(i.amount);
  const discount = arr(i.discounts).reduce((sum, item) => sum + Math.abs(cents(item.amount) ?? 0), 0);
  const payments: HcpPayment[] = arr(i.payments).map((p) => ({
    amount: cents(p.amount) ?? 0,
    method: paymentMethod(s(p.payment_method)),
    paidAt: s(p.paid_at) || null,
    note: s(p.note) || null,
    status: /refund|fail|void/i.test(s(p.status)) ? "refunded" : "succeeded",
  }));
  const total = amount !== null ? Math.round((amount + tax) * 100) / 100 : null;
  const due = cents(i.due_amount);
  return {
    hcpId: s(i.id) || null,
    number: s(i.invoice_number) || null,
    jobHcpId: s(i.job_id) || null,
    jobNumber: null,
    customer: jobCustomer.get(s(i.job_id)) ?? null,
    lines: lines(i.items),
    unparsedLines: [],
    subtotal: cents(i.subtotal),
    discount,
    tax: Math.round(tax * 100) / 100,
    taxRate: taxes[0] && typeof taxes[0].rate === "number" ? (taxes[0].rate as number) / 100 : null,
    total,
    paidAmount: total !== null && due !== null ? Math.round((total - due) * 100) / 100 : null,
    dueAmount: due,
    paymentStatus: s(i.status) || null,
    payments,
    dueDate: s(i.due_at) || null,
    sentAt: s(i.sent_at) || null,
    createdAt: s(i.invoice_date) || s(i.service_date) || null,
    status: s(i.status) || null,
  };
}

/** Pulls customers, jobs, estimates (+ option line items), invoices and employees with GETs only. */
export async function readHcpApi(apiKey: string, options: { estimateLineItems?: boolean } = {}): Promise<HcpDataset> {
  const client = new HcpReadOnlyClient(apiKey);
  const data = emptyDataset("api");
  const [customers, jobs, estimates, invoices, staff] = [
    await client.list("/customers", "customers"),
    await client.list("/jobs", "jobs", { "expand[]": ["attachments"] }),
    await client.list("/estimates", "estimates"),
    await client.list("/invoices", "invoices"),
    await client.list("/employees", "employees"),
  ];
  data.customers = customers.map(apiCustomer);
  data.jobs = jobs.map(apiJob);
  data.employees = staff.map((e) => ({ id: s(e.id), name: `${s(e.first_name)} ${s(e.last_name)}`.trim(), email: s(e.email).toLowerCase() || null, role: s(e.role) || null }));
  const optionLines = new Map<string, HcpLine[]>();
  if (options.estimateLineItems !== false) {
    for (const estimate of estimates) {
      for (const option of arr(estimate.options)) {
        try {
          const body = await client.get(`/estimates/${encodeURIComponent(s(estimate.id))}/options/${encodeURIComponent(s(option.id))}/line_items`);
          optionLines.set(s(option.id), lines(Array.isArray(body.data) ? body.data : body.line_items));
        } catch (error) {
          data.warnings.push(`Estimate ${s(estimate.estimate_number)} option ${s(option.name)}: line items not readable (${error instanceof Error ? error.message : "error"}). Total kept.`);
        }
      }
    }
  }
  data.estimates = estimates.map((e) => apiEstimate(e, optionLines));
  const jobCustomer = new Map(data.jobs.filter((job) => job.hcpId).map((job) => [job.hcpId as string, job.customer]));
  const jobNumber = new Map(data.jobs.filter((job) => job.hcpId).map((job) => [job.hcpId as string, job.number]));
  data.invoices = invoices.map((i) => {
    const invoice = apiInvoice(i, jobCustomer);
    invoice.jobNumber = invoice.jobHcpId ? jobNumber.get(invoice.jobHcpId) ?? null : null;
    return invoice;
  });
  data.files.push(
    { name: "API GET /customers", kind: "customers", rows: customers.length },
    { name: "API GET /jobs", kind: "jobs", rows: jobs.length },
    { name: "API GET /estimates", kind: "estimates", rows: estimates.length },
    { name: "API GET /invoices", kind: "invoices", rows: invoices.length },
  );
  data.warnings.push(`Read from Housecall Pro with ${client.requests} GET requests (nothing was changed in Housecall Pro).`);
  return data;
}
