/** Shapes the phone reads from the existing office API (GET /estimates, /customers, /price-book). Costs are never read here. */
export type Customer = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  smsOptedOut?: boolean;
  jobCount?: number;
  companyName?: string | null;
};

export type EstimateLine = { id?: string; kind?: string; name: string; qty: number; unitPrice: number; unit?: string | null; itemId?: string | null; description?: string | null; color?: string | null; notes?: string | null; total?: number };

export type EstimateOption = { id: string; position: number; name: string; lines: EstimateLine[]; subtotal: number; totals?: { total: number; tax: number; discount: number; deposit?: number } };

export type Estimate = {
  id: string;
  number: string;
  status: string;
  summary: string | null;
  scheduledStart: string | null;
  createdAt?: string;
  jobId: string | null;
  pipelineStage: string | null;
  canUndoWon?: boolean;
  /** YYYY-MM-DD (or ISO). Null = never expires. */
  expirationDate?: string | null;
  customer: Customer | null;
  assignee: { id: string; name: string } | null;
  options: EstimateOption[];
  customerCanApprove?: string;
  subtotal: number;
  tax: number;
  discountAmount?: number;
  depositAmount?: number | null;
  total: number;
  // Step 5: pricing extras (all optional so older servers still parse).
  discountName?: string | null;
  discountPercent?: number | null;
  discountCap?: number | null;
  discountKind?: "percent" | "amount" | null;
  taxRate?: number;
  discountFlatAmount?: number | null;
  depositPercent?: number | null;
  chosenOptionId?: string | null;
  /** Only for people who see costs (the API strips these for everyone else). */
  cost?: number;
  profit?: number;
  payments?: { deposit: { amount: number; paid: number; balance: number; status: string }; history: { id: string; methodLabel?: string; amount: number; createdAt?: string; note?: string | null; receiptSentAt?: string | null }[] };
};

export type PriceItem = { id: string; kind: string; name: string; description: string | null; unit: string | null; unitPrice: number; categoryLabel?: string };

export type SendPreview = {
  email: { enabled: boolean; to: string | null; subject: string; body: string };
  text: { enabled: boolean; body: string };
  textTo: string | null;
  outbound: "open" | "blocked";
};

export function customerName(customer: Pick<Customer, "firstName" | "lastName"> | null | undefined): string {
  return customer ? `${customer.firstName} ${customer.lastName}`.trim() || "No name" : "No customer";
}

export function addressLine(customer: Pick<Customer, "address1" | "city" | "state" | "postalCode"> | null | undefined): string {
  if (!customer || (!customer.address1 && !customer.city)) return "";
  const cityState = [customer.city, customer.state].filter(Boolean).join(", ");
  return [customer.address1, [cityState, customer.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}
