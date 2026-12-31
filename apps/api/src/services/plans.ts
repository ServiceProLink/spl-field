/**
 * HCP parity (Dec 9 2026): service plans (maintenance agreements). Plan templates in the price book, sold to a
 * customer, with visits spread over the term (each visit becomes a "schedule this" task for the office) and
 * recurring billing. Auto-billing a saved card only happens in demo mode; with real Stripe the plan shows as
 * "due for billing" so the office sends a pay link (no off-session charges until Michael approves going live).
 */
import { addDaysKey, canDispatch, dateKeyInZone } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { requireDispatch } from "./access";
import { ApiError } from "./errors";
import { featureOn, requireFeature } from "./features";
import { insertPayment, paymentMode, roundMoney } from "./payments";
import { companyZone } from "./pushPrefs";
import type { AppDeps, SessionUser } from "./types";

const FREQUENCIES = ["month", "quarter", "year", "once"] as const;
type BillingFrequency = (typeof FREQUENCIES)[number];
const FREQ_LABEL: Record<BillingFrequency, string> = { month: "monthly", quarter: "quarterly", year: "yearly", once: "one payment" };

type TemplateRow = { id: string; company_id: string; name: string; description: string; visits_per_year: number; billing_frequency: string; price: number; discount_percent: number | null; duration_months: number | null; add_ons_json: string; archived: number; created_at: string; updated_at: string };
type PlanRow = { id: string; company_id: string; customer_id: string; template_id: string; name: string; address: string | null; status: string; price: number; billing_frequency: string; discount_percent: number | null; start_date: string; end_date: string | null; next_bill_date: string | null; card_id: string | null; auto_bill: number; sold_by: string | null; created_at: string; canceled_at: string | null };

function str(value: unknown, max = 400): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function freq(value: unknown, fallback: BillingFrequency = "year"): BillingFrequency {
  return (FREQUENCIES as readonly string[]).includes(String(value)) ? (String(value) as BillingFrequency) : fallback;
}

function presentTemplate(row: TemplateRow) {
  return {
    id: row.id, name: row.name, description: row.description, visitsPerYear: row.visits_per_year,
    billingFrequency: row.billing_frequency, billingLabel: FREQ_LABEL[freq(row.billing_frequency)], price: row.price,
    discountPercent: row.discount_percent, durationMonths: row.duration_months, archived: !!row.archived,
  };
}

export function listPlanTemplates(db: DB, user: SessionUser) {
  requireFeature(db, user.companyId, "service_plans");
  return { templates: many<TemplateRow>(db, `SELECT * FROM service_plan_templates WHERE company_id = ? AND archived = 0 ORDER BY name`, user.companyId).map(presentTemplate) };
}

export function savePlanTemplate(deps: AppDeps, user: SessionUser, templateId: string | null, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "service_plans");
  if (user.role !== "owner" && user.role !== "dispatcher") throw new ApiError(403, "FORBIDDEN", "Only the office can edit service plans.");
  const existing = templateId ? one<TemplateRow>(deps.db, `SELECT * FROM service_plan_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId) : null;
  if (templateId && !existing) throw new ApiError(404, "NOT_FOUND", "Plan not found.");
  if (input.archived === true && existing) {
    run(deps.db, `UPDATE service_plan_templates SET archived = 1, updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), existing.id, user.companyId);
    return { template: presentTemplate({ ...existing, archived: 1 }) };
  }
  const name = str(input.name, 120) ?? existing?.name;
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Give the plan a name, like \"Annual garage floor checkup\".");
  const visits = Number(input.visitsPerYear ?? existing?.visits_per_year ?? 1);
  if (!Number.isInteger(visits) || visits < 0 || visits > 12) throw new ApiError(400, "BAD_VISITS", "Visits per year must be 0 to 12.");
  const price = Number(input.price ?? existing?.price ?? 0);
  if (!Number.isFinite(price) || price < 0 || price > 100_000) throw new ApiError(400, "BAD_PRICE", "Enter a plan price.");
  const discount = input.discountPercent === undefined ? existing?.discount_percent ?? null : input.discountPercent === null || input.discountPercent === "" ? null : Number(input.discountPercent);
  if (discount !== null && (!Number.isFinite(discount) || discount < 0 || discount > 100)) throw new ApiError(400, "BAD_DISCOUNT", "Member discount must be 0–100%.");
  const duration = input.durationMonths === undefined ? existing?.duration_months ?? 12 : input.durationMonths === null || input.durationMonths === "" ? null : Number(input.durationMonths);
  if (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 120)) throw new ApiError(400, "BAD_DURATION", "Term must be 1–120 months, or blank for ongoing.");
  const now = deps.now().toISOString();
  const billing = freq(input.billingFrequency, freq(existing?.billing_frequency));
  const description = str(input.description, 2000) ?? existing?.description ?? "";
  if (existing) {
    run(deps.db, `UPDATE service_plan_templates SET name = ?, description = ?, visits_per_year = ?, billing_frequency = ?, price = ?, discount_percent = ?, duration_months = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
      name, description, visits, billing, roundMoney(price), discount, duration, now, existing.id, user.companyId);
  }
  const rowId = existing?.id ?? id("plant");
  if (!existing) {
    run(deps.db, `INSERT INTO service_plan_templates (id, company_id, name, description, visits_per_year, billing_frequency, price, discount_percent, duration_months, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rowId, user.companyId, name, description, visits, billing, roundMoney(price), discount, duration, now, now);
  }
  return { template: presentTemplate(one<TemplateRow>(deps.db, `SELECT * FROM service_plan_templates WHERE id = ?`, rowId)!) };
}

function addMonthsKey(key: string, months: number): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

function periodMonths(f: BillingFrequency): number {
  return f === "month" ? 1 : f === "quarter" ? 3 : f === "year" ? 12 : 0;
}

function presentPlan(db: DB, row: PlanRow) {
  const customer = one<{ first_name: string; last_name: string }>(db, `SELECT first_name, last_name FROM customers WHERE id = ?`, row.customer_id);
  const visits = many<{ id: string; due_month: string; job_id: string | null; task_id: string | null; status: string }>(db, `SELECT id, due_month, job_id, task_id, status FROM plan_visits WHERE plan_id = ? ORDER BY due_month`, row.id);
  const charges = many<{ id: string; amount: number; status: string; note: string | null; created_at: string }>(db, `SELECT id, amount, status, note, created_at FROM plan_charges WHERE plan_id = ? ORDER BY created_at DESC LIMIT 24`, row.id);
  const card = row.card_id ? one<{ brand: string; last4: string }>(db, `SELECT brand, last4 FROM customer_cards WHERE id = ? AND removed_at IS NULL`, row.card_id) : null;
  return {
    id: row.id, name: row.name, status: row.status, customerId: row.customer_id,
    customerName: customer ? `${customer.first_name} ${customer.last_name}`.trim() : "",
    address: row.address, price: row.price, billingFrequency: row.billing_frequency, billingLabel: FREQ_LABEL[freq(row.billing_frequency)],
    discountPercent: row.discount_percent, startDate: row.start_date, endDate: row.end_date, nextBillDate: row.next_bill_date,
    autoBill: !!row.auto_bill, card: card ? `${card.brand} ending ${card.last4}` : null,
    visits: visits.map((v) => ({ id: v.id, dueMonth: v.due_month, jobId: v.job_id, taskId: v.task_id, status: v.status })),
    charges: charges.map((c) => ({ id: c.id, amount: c.amount, status: c.status, note: c.note, createdAt: c.created_at })),
    dueForBilling: charges.some((c) => c.status === "due"),
  };
}

export function listPlans(db: DB, user: SessionUser, query: { customerId?: string | null; status?: string | null }) {
  requireFeature(db, user.companyId, "service_plans");
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can see service plans.");
  const where = ["company_id = ?"];
  const params: string[] = [user.companyId];
  if (query.customerId) {
    where.push("customer_id = ?");
    params.push(query.customerId);
  }
  if (query.status === "active" || query.status === "canceled" || query.status === "ended") {
    where.push("status = ?");
    params.push(query.status);
  }
  const plans = many<PlanRow>(db, `SELECT * FROM customer_plans WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT 300`, ...params).map((row) => presentPlan(db, row));
  return { plans, dueForBilling: plans.filter((p) => p.dueForBilling).length, active: plans.filter((p) => p.status === "active").length };
}

/** POST /customers/:id/plans { templateId, startDate?, cardId?, autoBill?, address? } */
export function sellPlan(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "service_plans");
  requireDispatch(user);
  const customer = one<{ id: string; first_name: string; last_name: string; address1: string | null; city: string | null }>(deps.db, `SELECT id, first_name, last_name, address1, city FROM customers WHERE id = ? AND company_id = ?`, customerId, user.companyId);
  if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  const template = one<TemplateRow>(deps.db, `SELECT * FROM service_plan_templates WHERE id = ? AND company_id = ? AND archived = 0`, String(input.templateId ?? ""), user.companyId);
  if (!template) throw new ApiError(404, "NOT_FOUND", "Pick a service plan.");
  const tz = companyZone(deps.db, user.companyId);
  const today = dateKeyInZone(deps.now(), tz);
  const start = typeof input.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.startDate) ? input.startDate : today;
  let cardId: string | null = null;
  if (input.cardId) {
    requireFeature(deps.db, user.companyId, "card_on_file");
    const card = one<{ id: string }>(deps.db, `SELECT id FROM customer_cards WHERE id = ? AND company_id = ? AND customer_id = ? AND removed_at IS NULL`, String(input.cardId), user.companyId, customer.id);
    if (!card) throw new ApiError(404, "NOT_FOUND", "Saved card not found.");
    cardId = card.id;
  }
  const autoBill = input.autoBill === true && !!cardId;
  const billing = freq(template.billing_frequency);
  const end = template.duration_months ? addDaysKey(addMonthsKey(start, template.duration_months), -1) : null;
  const planId = id("plan");
  const now = deps.now().toISOString();
  const address = str(input.address, 300) ?? ([customer.address1, customer.city].filter(Boolean).join(", ") || null);
  tx(deps.db, () => {
    run(deps.db, `INSERT INTO customer_plans (id, company_id, customer_id, template_id, name, address, status, price, billing_frequency, discount_percent, start_date, end_date, next_bill_date, card_id, auto_bill, sold_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      planId, user.companyId, customer.id, template.id, template.name, address, template.price, billing, template.discount_percent, start, end, start, cardId, autoBill ? 1 : 0, user.id, now);
    const months = template.duration_months ?? 12;
    const visits = template.visits_per_year * Math.max(1, Math.round(months / 12));
    const name = `${customer.first_name} ${customer.last_name}`.trim();
    for (let i = 0; i < visits; i += 1) {
      const due = addMonthsKey(start, Math.floor((i * months) / Math.max(1, visits)));
      const visitId = id("pvis");
      const taskId = id("task");
      run(deps.db, `INSERT INTO tasks (id, company_id, title, description, assignee_user_id, due_date, customer_id, plan_id, source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'plan', ?, ?, ?)`,
        taskId, user.companyId, `Schedule ${template.name} visit ${i + 1} of ${visits} for ${name}`, address ? `Service address: ${address}` : null, user.id, due, customer.id, planId, user.id, now, now);
      run(deps.db, `INSERT INTO plan_visits (id, plan_id, company_id, due_month, task_id, status) VALUES (?, ?, ?, ?, ?, 'due')`, visitId, planId, user.companyId, due.slice(0, 7), taskId);
    }
  });
  if (start <= today) runPlanBilling(deps, user.companyId);
  return { plan: presentPlan(deps.db, one<PlanRow>(deps.db, `SELECT * FROM customer_plans WHERE id = ?`, planId)!) };
}

export function cancelPlan(deps: AppDeps, user: SessionUser, planId: string) {
  requireFeature(deps.db, user.companyId, "service_plans");
  requireDispatch(user);
  const plan = one<PlanRow>(deps.db, `SELECT * FROM customer_plans WHERE id = ? AND company_id = ?`, planId, user.companyId);
  if (!plan) throw new ApiError(404, "NOT_FOUND", "Plan not found.");
  const now = deps.now().toISOString();
  tx(deps.db, () => {
    run(deps.db, `UPDATE customer_plans SET status = 'canceled', canceled_at = ?, next_bill_date = NULL WHERE id = ? AND company_id = ?`, now, plan.id, user.companyId);
    run(deps.db, `UPDATE tasks SET deleted_at = ? WHERE plan_id = ? AND completed_at IS NULL AND deleted_at IS NULL AND company_id = ?`, now, plan.id, user.companyId);
    run(deps.db, `UPDATE plan_visits SET status = 'canceled' WHERE plan_id = ? AND status = 'due' AND company_id = ?`, plan.id, user.companyId);
    run(deps.db, `UPDATE plan_charges SET status = 'void' WHERE plan_id = ? AND status = 'due' AND company_id = ?`, plan.id, user.companyId);
  });
  return { plan: presentPlan(deps.db, one<PlanRow>(deps.db, `SELECT * FROM customer_plans WHERE id = ?`, plan.id)!) };
}

/** Office marks a "due" plan charge as paid (cash/check/pay link) or voids it. */
export function settlePlanCharge(deps: AppDeps, user: SessionUser, chargeId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "service_plans");
  requireDispatch(user);
  const charge = one<{ id: string; plan_id: string; amount: number; status: string }>(deps.db, `SELECT id, plan_id, amount, status FROM plan_charges WHERE id = ? AND company_id = ?`, chargeId, user.companyId);
  if (!charge) throw new ApiError(404, "NOT_FOUND", "Charge not found.");
  if (charge.status !== "due") throw new ApiError(409, "NOT_DUE", "This charge is already settled.");
  const action = input.action === "void" ? "void" : "paid";
  let paymentId: string | null = null;
  if (action === "paid") {
    const method = ["cash", "check", "card", "other"].includes(String(input.method)) ? String(input.method) : "other";
    paymentId = insertPayment(deps.db, { company_id: user.companyId, invoice_id: null, estimate_id: null, job_id: null, purpose: "plan", method, provider: "manual", provider_ref: null, amount: charge.amount, application_fee: 0, processing_fee: 0, fee_rate: null, status: "succeeded", note: `Service plan payment (recorded by office)`, payer_name: null, recorded_by: user.id, created_at: deps.now().toISOString() });
  }
  run(deps.db, `UPDATE plan_charges SET status = ?, payment_id = ? WHERE id = ? AND company_id = ?`, action, paymentId, charge.id, user.companyId);
  return { plan: presentPlan(deps.db, one<PlanRow>(deps.db, `SELECT * FROM customer_plans WHERE id = ?`, charge.plan_id)!) };
}

/**
 * Timer: bill every active plan whose next bill date has come. Demo mode with auto-bill + saved card records a
 * DEMO payment (no money moves). Otherwise the charge is left "due" for the office.
 */
export function runPlanBilling(deps: AppDeps, companyId: string): number {
  if (!featureOn(deps.db, companyId, "service_plans")) return 0;
  const today = dateKeyInZone(deps.now(), companyZone(deps.db, companyId));
  let count = 0;
  for (const plan of many<PlanRow>(deps.db, `SELECT * FROM customer_plans WHERE company_id = ? AND status = 'active' AND next_bill_date IS NOT NULL AND next_bill_date <= ?`, companyId, today)) {
    const f = freq(plan.billing_frequency);
    const now = deps.now().toISOString();
    tx(deps.db, () => {
      let status = "due";
      let paymentId: string | null = null;
      let note = "Due. Send the customer a pay link or record cash/check.";
      const card = plan.card_id ? one<{ id: string; brand: string; last4: string }>(deps.db, `SELECT id, brand, last4 FROM customer_cards WHERE id = ? AND removed_at IS NULL`, plan.card_id) : null;
      if (plan.auto_bill && card && paymentMode() === "demo" && featureOn(deps.db, companyId, "card_on_file")) {
        const declined = card.last4 === "0002";
        status = declined ? "due" : "paid";
        note = declined ? `DEMO auto-bill declined on ${card.brand} ending ${card.last4}. Follow up with the customer.` : `DEMO auto-bill on ${card.brand} ending ${card.last4}. No money moved.`;
        paymentId = insertPayment(deps.db, { company_id: companyId, invoice_id: null, estimate_id: null, job_id: null, purpose: "plan", method: "card", provider: "demo", provider_ref: null, amount: plan.price, application_fee: 0, processing_fee: 0, fee_rate: null, status: declined ? "failed" : "succeeded", note, payer_name: null, recorded_by: null, created_at: now });
        run(deps.db, `UPDATE payments SET card_id = ? WHERE id = ? AND company_id = ?`, card.id, paymentId, companyId);
      }
      run(deps.db, `INSERT INTO plan_charges (id, plan_id, company_id, amount, status, payment_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id("pchg"), plan.id, companyId, plan.price, status, status === "paid" ? paymentId : null, note, now);
      const months = periodMonths(f);
      let next: string | null = months ? addMonthsKey(plan.next_bill_date!, months) : null;
      if (next && plan.end_date && next > plan.end_date) next = null;
      run(deps.db, `UPDATE customer_plans SET next_bill_date = ? WHERE id = ? AND company_id = ?`, next, plan.id, companyId);
    });
    count += 1;
  }
  // Plans past their end date are marked ended.
  run(deps.db, `UPDATE customer_plans SET status = 'ended' WHERE company_id = ? AND status = 'active' AND end_date IS NOT NULL AND end_date < ?`, companyId, today);
  return count;
}
