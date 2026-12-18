/** Normalized Housecall Pro records (from CSV exports or the read-only public API). Money is dollars. */
export type HcpKind = "customers" | "jobs" | "estimates" | "invoices";

export type HcpAddress = { street: string; street2: string; city: string; state: string; zip: string; notes?: string };

export type HcpCustomer = {
  hcpId: string | null;
  firstName: string;
  lastName: string;
  company: string | null;
  mobile: string | null;
  home: string | null;
  work: string | null;
  email: string | null;
  tags: string[];
  notes: string | null;
  leadSource: string | null;
  address: HcpAddress | null;
  extraAddresses: HcpAddress[];
};

/** How a job/estimate/invoice points at its customer: an HCP id when the source has one, else contact details. */
export type HcpCustomerRef = {
  hcpId: string | null;
  firstName: string;
  lastName: string;
  company: string | null;
  phones: string[];
  email: string | null;
  tags: string[];
  leadSource: string | null;
  address: HcpAddress | null;
};

export type HcpEmployeeRef = { id: string | null; name: string; email: string | null };

export type HcpLine = { name: string; qty: number; unitPrice: number; total: number; kind: "service" | "material"; description?: string | null };

export type HcpJob = {
  hcpId: string | null;
  number: string | null;
  customer: HcpCustomerRef;
  name: string | null;
  description: string | null;
  jobType: string | null;
  status: string | null;
  tags: string[];
  leadSource: string | null;
  employees: HcpEmployeeRef[];
  createdAt: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  completedAt: string | null;
  notes: string[];
  lines: HcpLine[];
  total: number | null;
  /** "Due amount" on a jobs export (balance still owed), when the column is present. */
  dueAmount?: number | null;
  address: HcpAddress | null;
  deleted: boolean;
  originalEstimateId: string | null;
  attachments: number;
  attachmentNames: string[];
};

export type HcpEstimateOption = { hcpId: string | null; name: string; approval: string | null; lines: HcpLine[]; total: number | null };

export type HcpEstimate = {
  hcpId: string | null;
  number: string | null;
  customer: HcpCustomerRef;
  status: string | null;
  outcome: string | null;
  description: string | null;
  tags: string[];
  leadSource: string | null;
  employees: HcpEmployeeRef[];
  createdAt: string | null;
  scheduledStart: string | null;
  notes: string[];
  taxRate: number | null;
  discount: number | null;
  options: HcpEstimateOption[];
  address: HcpAddress | null;
};

export type HcpPayment = {
  amount: number;
  method: "card" | "ach" | "cash" | "check" | "other";
  paidAt: string | null;
  note: string | null;
  status: "succeeded" | "refunded";
  /** Processor fee on this payment (Payments export "Fee Amount"). */
  fee?: number | null;
  /** Tip on this payment (Payments export "Tip Amount"). */
  tip?: number | null;
};

export type HcpInvoice = {
  hcpId: string | null;
  number: string | null;
  jobHcpId: string | null;
  jobNumber: string | null;
  customer: HcpCustomerRef | null;
  lines: HcpLine[];
  unparsedLines: string[];
  subtotal: number | null;
  discount: number;
  tax: number;
  taxRate: number | null;
  total: number | null;
  paidAmount: number | null;
  dueAmount: number | null;
  paymentStatus: string | null;
  payments: HcpPayment[];
  dueDate: string | null;
  sentAt: string | null;
  createdAt: string | null;
  status: string | null;
  /** True when built from Housecall Pro's "Payments Export" (one row per payment/refund, no invoice total or job #). */
  paymentsExport?: boolean;
  /** Service address ZIP on the Payments export, used to help match the invoice to a job. */
  serviceZip?: string | null;
};

export type HcpEmployee = { id: string; name: string; email: string | null; role: string | null };

export type HcpDataset = {
  source: "csv" | "api";
  /** "hcp" = Housecall Pro export/API; "csv" = any other tool's CSV mapped on the column-mapping screen. */
  system: "hcp" | "csv";
  /** Shown in notes and reports, e.g. "Housecall Pro" or "Jobber (CSV)". */
  label: string;
  files: { name: string; kind: HcpKind; rows: number }[];
  customers: HcpCustomer[];
  jobs: HcpJob[];
  estimates: HcpEstimate[];
  invoices: HcpInvoice[];
  employees: HcpEmployee[];
  unmapped: Partial<Record<HcpKind, string[]>>;
  warnings: string[];
  errors: { entity: string; ref: string; message: string }[];
  /** Photos/attachments seen but not copied (count + file names when the source lists them). */
  attachments: { count: number; copied: number; note: string };
};

export function emptyDataset(source: "csv" | "api", system: "hcp" | "csv" = "hcp", label = "Housecall Pro"): HcpDataset {
  return {
    source,
    system,
    label,
    files: [],
    customers: [],
    jobs: [],
    estimates: [],
    invoices: [],
    employees: [],
    unmapped: {},
    warnings: [],
    errors: [],
    attachments: { count: 0, copied: 0, note: "" },
  };
}
