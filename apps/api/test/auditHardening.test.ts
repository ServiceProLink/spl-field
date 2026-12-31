import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { id, one, run } from "../src/db";
import { handleInboundSmsKeywords } from "../src/services/smsCompliance";
import { signBody } from "../src/services/leads";
import { IDS } from "../src/seed";
import { createContext } from "./helpers";

function stripeSig(payload: string, secret: string, ts: number): string {
  const sig = createHmac("sha256", secret).update(`${ts}.${payload}`).digest("hex");
  return `t=${ts},v1=${sig}`;
}

test("STOP keyword opts out all duplicate customer records with the same phone in that company only", async () => {
  const ctx = createContext();
  const now = ctx.now.value.toISOString();

  // Create a second company with a customer sharing the exact same phone number.
  run(
    ctx.db,
    `INSERT INTO companies (id, name, slug, timezone, status, created_at) VALUES (?, ?, ?, 'America/Chicago', 'active', ?)`,
    "co_other",
    "Other Coatings",
    "other-coatings",
    now,
  );
  const dupA1 = id("cust");
  const dupA2 = id("cust");
  const otherB = id("cust");
  run(
    ctx.db,
    `INSERT INTO customers (id, company_id, first_name, last_name, phone, sms_opted_out, sms_consent, updated_at) VALUES (?, ?, 'Pat', 'One', '(850) 555-0199', 0, 1, ?)`,
    dupA1,
    IDS.company,
    now,
  );
  run(
    ctx.db,
    `INSERT INTO customers (id, company_id, first_name, last_name, phone, sms_opted_out, sms_consent, updated_at) VALUES (?, ?, 'Pat', 'Duplicate', '+1 850-555-0199', 0, 1, ?)`,
    dupA2,
    IDS.company,
    now,
  );
  run(
    ctx.db,
    `INSERT INTO customers (id, company_id, first_name, last_name, phone, sms_opted_out, sms_consent, updated_at) VALUES (?, ?, 'Pat', 'OtherCo', '8505550199', 0, 1, ?)`,
    otherB,
    "co_other",
    now,
  );

  const result = await handleInboundSmsKeywords(
    {
      db: ctx.db,
      ghl: ctx.ghl,
      now: () => ctx.now.value,
      uploadDir: ctx.uploadDir,
      authSecret: "test-secret",
      publicApiUrl: "http://api.test",
      publicWebUrl: "http://web.test",
    },
    IDS.company,
    { customerId: dupA1, phone: "(850) 555-0199", body: "STOP" },
  );

  assert.equal(result.stop, true);
  const rowA1 = one<{ sms_opted_out: number; sms_consent: number }>(ctx.db, `SELECT sms_opted_out, sms_consent FROM customers WHERE id = ?`, dupA1);
  const rowA2 = one<{ sms_opted_out: number; sms_consent: number }>(ctx.db, `SELECT sms_opted_out, sms_consent FROM customers WHERE id = ?`, dupA2);
  const rowB = one<{ sms_opted_out: number; sms_consent: number }>(ctx.db, `SELECT sms_opted_out, sms_consent FROM customers WHERE id = ?`, otherB);

  assert.equal(rowA1?.sms_opted_out, 1);
  assert.equal(rowA1?.sms_consent, 0);
  assert.equal(rowA2?.sms_opted_out, 1, "duplicate customer record in the same company must also be opted out");
  assert.equal(rowA2?.sms_consent, 0);
  assert.equal(rowB?.sms_opted_out, 0, "another company's customer with the same phone must remain untouched");
});

test("lead webhook endpoints reject unknown or closed companies without creating setup rows", async () => {
  const ctx = createContext();
  const bogus = "co_does_not_exist_999";

  for (const path of [`/webhooks/leads/${bogus}`, `/webhooks/ghl-leads/${bogus}`, `/intake/email/${bogus}`]) {
    const res = await ctx.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ firstName: "Bot" }),
    });
    assert.equal(res.status, 404, `${path} should return 404 for unknown company`);
  }

  const connectorsCreated = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM lead_connectors WHERE company_id = ?`, bogus)?.n ?? 0;
  const sourcesCreated = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM lead_sources WHERE company_id = ?`, bogus)?.n ?? 0;
  assert.equal(connectorsCreated, 0, "unknown company must not create lead_connectors rows");
  assert.equal(sourcesCreated, 0, "unknown company must not create lead_sources rows");

  // Closed company returns 410
  run(ctx.db, `UPDATE companies SET status = 'closed' WHERE id = ?`, IDS.company);
  const closedRes = await ctx.app.request(`/webhooks/leads/${IDS.company}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Late" }),
  });
  assert.equal(closedRes.status, 410);
});

test("lead and GHL-lead webhooks return 400 BAD_JSON on malformed JSON instead of 500", async () => {
  const ctx = createContext();
  const now = ctx.now.value.toISOString();
  const secret = "wh_test_secret_123";
  run(
    ctx.db,
    `INSERT INTO lead_connectors (company_id, kind, enabled, secret) VALUES (?, 'webhook', 1, ?)
     ON CONFLICT(company_id, kind) DO UPDATE SET enabled = 1, secret = excluded.secret`,
    IDS.company,
    secret,
  );
  run(
    ctx.db,
    `INSERT INTO lead_connectors (company_id, kind, enabled, secret) VALUES (?, 'gohighlevel', 1, ?)
     ON CONFLICT(company_id, kind) DO UPDATE SET enabled = 1, secret = excluded.secret`,
    IDS.company,
    secret,
  );

  const badRaw = "{not valid json";
  const res1 = await ctx.app.request(`/webhooks/leads/${IDS.company}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-signature": signBody(secret, badRaw) },
    body: badRaw,
  });
  assert.equal(res1.status, 400);
  const body1 = (await res1.json()) as { error?: { code?: string } };
  assert.equal(body1.error?.code, "BAD_JSON");

  const res2 = await ctx.app.request(`/webhooks/ghl-leads/${IDS.company}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-secret": secret },
    body: badRaw,
  });
  assert.equal(res2.status, 400);
  const body2 = (await res2.json()) as { error?: { code?: string } };
  assert.equal(body2.error?.code, "BAD_JSON");
});

test("Stripe async_payment_succeeded after a prior failed attempt settles the invoice and marks the job Paid", async () => {
  const prevMode = process.env.PAYMENTS_PROVIDER;
  const prevSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const prevKey = process.env.STRIPE_SECRET_KEY;
  process.env.PAYMENTS_PROVIDER = "stripe";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_audit_test";
  process.env.STRIPE_SECRET_KEY = "sk_test_audit_only";

  try {
    const ctx = createContext();
    const now = ctx.now.value.toISOString();
    const accountId = "acct_test_audit_1";
    run(
      ctx.db,
      `INSERT INTO payment_accounts (company_id, provider, account_id, charges_enabled, updated_at) VALUES (?, 'stripe', ?, 1, ?)
       ON CONFLICT(company_id) DO UPDATE SET provider = 'stripe', account_id = excluded.account_id, charges_enabled = 1`,
      IDS.company,
      accountId,
      now,
    );

    const custId = id("cust");
    const jobId = id("job");
    const invId = id("inv");
    run(ctx.db, `INSERT INTO customers (id, company_id, first_name, last_name, phone, email, updated_at) VALUES (?, ?, 'Alex', 'Pay', '8505550100', 'alex@example.com', ?)`, custId, IDS.company, now);
    run(
      ctx.db,
      `INSERT INTO jobs (id, company_id, office_id, customer_id, number, title, status, pipeline_stage, work_type, source, created_at, updated_at) VALUES (?, ?, ?, ?, 'JOB-9901', 'Garage Coating', 'complete', 'Invoice Sent', 'Garage', 'Office', ?, ?)`,
      jobId,
      IDS.company,
      one<{ id: string }>(ctx.db, `SELECT id FROM offices WHERE company_id = ? LIMIT 1`, IDS.company)!.id,
      custId,
      now,
      now,
    );
    run(
      ctx.db,
      `INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, sent_at, created_at, updated_at) VALUES (?, ?, 'INV-9901', ?, NULL, ?, 'Garage Coating', '[]', 1000, 0, 1000, '2026-11-01', 'tok_inv_9901', ?, ?, ?)`,
      invId,
      IDS.company,
      jobId,
      custId,
      now,
      now,
      now,
    );

    const ts = Math.floor(ctx.now.value.getTime() / 1000);
    const sessionObj = {
      id: "cs_test_ach_retry_1",
      payment_intent: "pi_test_ach_retry_1",
      amount_total: 100000,
      payment_status: "paid",
      metadata: { spl_company_id: IDS.company, spl_invoice_id: invId, spl_purpose: "invoice", spl_method: "ach" },
      customer_details: { name: "Alex Pay" },
    };

    const failPayload = JSON.stringify({ type: "checkout.session.async_payment_failed", account: accountId, data: { object: { ...sessionObj, payment_status: "unpaid" } } });
    const failRes = await ctx.app.request("/webhooks/stripe", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": stripeSig(failPayload, "whsec_audit_test", ts) },
      body: failPayload,
    });
    assert.equal(failRes.status, 200);
    assert.equal(one<{ pipeline_stage: string }>(ctx.db, `SELECT pipeline_stage FROM jobs WHERE id = ?`, jobId)?.pipeline_stage, "Invoice Sent");

    const okPayload = JSON.stringify({ type: "checkout.session.async_payment_succeeded", account: accountId, data: { object: sessionObj } });
    const okRes = await ctx.app.request("/webhooks/stripe", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": stripeSig(okPayload, "whsec_audit_test", ts) },
      body: okPayload,
    });
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as { recorded?: boolean };
    assert.equal(okBody.recorded, true);

    const payment = one<{ status: string }>(ctx.db, `SELECT status FROM payments WHERE provider_ref = ? AND company_id = ?`, sessionObj.id, IDS.company);
    assert.equal(payment?.status, "succeeded");
    const jobAfter = one<{ pipeline_stage: string }>(ctx.db, `SELECT pipeline_stage FROM jobs WHERE id = ?`, jobId);
    assert.equal(jobAfter?.pipeline_stage, "Paid", "job must transition to Paid once async payment succeeds");
  } finally {
    if (prevMode === undefined) delete process.env.PAYMENTS_PROVIDER;
    else process.env.PAYMENTS_PROVIDER = prevMode;
    if (prevSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevSecret;
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
  }
});
