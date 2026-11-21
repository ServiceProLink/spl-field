import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { many, one, run } from "../src/db";
import { IDS } from "../src/seed";
import { setHcpFetch } from "../src/services/hcp/api";
import { applyMapping, detectKind, inspectCsv, parseCsv, parseLineItems, parseMoney, parsePaymentHistory, readHcpCsv } from "../src/services/hcp/csv";
import { mapEstimateStatus, mapJobStatus, rollbackHcpBatch, runHcpImport } from "../src/services/hcp/importer";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const SAMPLES = new URL("../../../samples/", import.meta.url);
const sample = (name: string) => readFileSync(new URL(name, SAMPLES), "utf8");
const HCP_FILES = ["hcp/customers.csv", "hcp/jobs.csv", "hcp/estimates.csv", "hcp/job-invoice-report.csv"].map((name) => ({ name: name.split("/")[1], text: sample(name) }));
const NOW = new Date("2026-11-20T18:00:00Z");
const json = async <T>(response: Response) => (await response.json()) as T;
const post = (ctx: Ctx, token: string, path: string, body: unknown = {}) => ctx.app.request(path, { method: "POST", headers: auth(token), body: JSON.stringify(body) });

/** Fake staff names so the fake sample CSVs can match techs (the test seed has no demo names). */
function fakeStaff(ctx: Ctx) {
  run(ctx.db, `UPDATE users SET name = 'Sam Crewlead' WHERE id = 'usr_adam'`);
  run(ctx.db, `UPDATE users SET name = 'Jamie Tech' WHERE id = 'usr_justin'`);
  run(ctx.db, `UPDATE users SET name = 'Drew Tech' WHERE id = 'usr_dillon'`);
}

function counts(ctx: Ctx, companyId: string = IDS.company) {
  const n = (sql: string) => one<{ n: number }>(ctx.db, sql, companyId)!.n;
  return {
    customers: n(`SELECT count(*) AS n FROM customers WHERE company_id = ?`),
    jobs: n(`SELECT count(*) AS n FROM jobs WHERE company_id = ?`),
    estimates: n(`SELECT count(*) AS n FROM estimates WHERE company_id = ?`),
    invoices: n(`SELECT count(*) AS n FROM invoices WHERE company_id = ?`),
    payments: n(`SELECT count(*) AS n FROM payments WHERE company_id = ?`),
    notes: n(`SELECT count(*) AS n FROM notes WHERE company_id = ?`),
  };
}

test("CSV reading: quoted line breaks, header variations, money, line items, payment history", () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","line 1\nline 2"\n'), [["a", "b"], ["x, y", "line 1\nline 2"]]);
  assert.equal(detectKind(["Job #", "Customer name"]), "jobs");
  assert.equal(detectKind(["Invoice Number", "HCP ID", "Line Items"]), "invoices");
  assert.equal(detectKind(["Estimate #", "Outcome"]), "estimates");
  assert.equal(detectKind(["First Name", "Last Name", "Address_1 Street Line 1"]), "customers");
  assert.equal(parseMoney("$2,450.00"), 2450);
  assert.equal(parseMoney("($30.00)"), -30);
  const items = parseLineItems("Garage coating - full flake $2,200.00\n2 x Stem wall $125.00\nno price here");
  assert.deepEqual(items.lines.map((line) => [line.name, line.qty, line.total]), [["Garage coating - full flake", 1, 2200], ["Stem wall", 2, 125]]);
  assert.deepEqual(items.unparsed, ["no price here"]);
  const pays = parsePaymentHistory("11/05/2026 3:45 PM Credit Card $1,000.00\n11/06/2026 Check #1042 $1,450.00", "America/Chicago");
  assert.deepEqual(pays.payments.map((p) => [p.method, p.amount]), [["card", 1000], ["check", 1450]]);
  assert.equal(pays.payments[0].paidAt, "2026-11-05T21:45:00.000Z");

  const data = readHcpCsv(HCP_FILES, "America/Chicago");
  assert.equal(data.customers.length, 5);
  const blake = data.customers.find((c) => c.hcpId === "c1002")!;
  assert.equal(blake.notes, "Owns 3 rentals.\nCall office line first.");
  assert.equal(blake.address?.street2, "Unit B", "service address, not the billing slot");
  assert.equal(blake.extraAddresses.length, 1);
  // Jobs export + invoice report describing the same job merge into one job.
  assert.equal(data.jobs.filter((job) => job.number === "1601").length, 1);
  assert.equal(data.estimates.find((e) => e.number === "2502")!.options.length, 2, "one row per option groups back together");
});

test("status mapping covers HCP's API and export vocabularies", () => {
  assert.equal(mapJobStatus("complete unrated").status, "complete");
  assert.equal(mapJobStatus("Done").status, "complete");
  assert.equal(mapJobStatus("needs scheduling").status, "scheduled");
  assert.equal(mapJobStatus("in progress").status, "in_progress");
  assert.equal(mapJobStatus("pro canceled").skip, "canceled");
  assert.equal(mapJobStatus("weird", null).unknown, true);
  const option = (approval: string | null) => [{ hcpId: null, name: "A", approval, lines: [], total: 1 }];
  assert.equal(mapEstimateStatus({ status: "complete unrated", outcome: null, options: option("approved"), scheduledStart: null }).status, "customer_approved");
  assert.equal(mapEstimateStatus({ status: "Completed", outcome: "Lost", options: option(null), scheduledStart: null }).status, "declined");
  assert.equal(mapEstimateStatus({ status: "needs scheduling", outcome: null, options: option(null), scheduledStart: null }).status, "unscheduled");
});

test("dry run writes nothing; real import is idempotent; rollback removes exactly the batch", () => {
  const ctx = createContext();
  fakeStaff(ctx);
  const before = counts(ctx);
  const data = () => readHcpCsv(HCP_FILES, "America/Chicago");
  const dry = runHcpImport(ctx.db, { companyId: IDS.company, dataset: data(), dryRun: true, actorId: IDS.rick, now: NOW });
  assert.deepEqual(counts(ctx), before, "dry run leaves the database untouched");
  assert.equal(dry.batchId, null);
  assert.equal(dry.counts.customers.duplicatesInFile, 1, "Avery exported twice merges by phone");
  assert.equal(dry.counts.customers.matchedExisting, 1, "Avery already in the app (same email) is linked, not duplicated");
  assert.equal(dry.counts.jobs.create, 5);
  assert.equal(dry.counts.jobs.canceled, 1);
  assert.equal(dry.counts.invoices.create, 3);
  assert.deepEqual(dry.techs.unmatched, [{ hcp: "Pat Outsider", records: 2 }]);
  assert.ok(dry.techs.matched.some((t) => t.hcp === "Drew Tech" && t.user === "Drew Tech"));
  assert.deepEqual(dry.unmapped.jobs, ["Paid amount", "Due amount"]);
  assert.equal(dry.totals.invoiced, 3660.63);
  assert.equal(dry.totals.open, 1010.63);
  assert.ok(dry.attachments.note.includes("not copied"));

  const first = runHcpImport(ctx.db, { companyId: IDS.company, dataset: data(), dryRun: false, actorId: IDS.rick, now: NOW });
  assert.deepEqual(first.counts, dry.counts, "preview counts are what the import does");
  const afterFirst = counts(ctx);
  assert.equal(afterFirst.jobs - before.jobs, 5);
  const job = one<{ status: string; assignee_user_id: string; auto_messages_off: number; scheduled_start: string; number: string }>(ctx.db, `SELECT status, assignee_user_id, auto_messages_off, scheduled_start, number FROM jobs WHERE company_id = ? AND number = 'HCP-1602'`, IDS.company)!;
  assert.equal(job.status, "scheduled");
  assert.equal(job.assignee_user_id, "usr_dillon");
  assert.equal(job.auto_messages_off, 1, "imported jobs never fire automatic reminders");
  assert.equal(job.scheduled_start, "2026-11-24T15:00:00.000Z", "9:00 AM Central");
  const invoice = one<{ id: string; total: number; tax: number }>(ctx.db, `SELECT id, total, tax FROM invoices WHERE company_id = ? AND number = 'HCP-1606'`, IDS.company)!;
  assert.equal(invoice.total, 270);
  assert.equal(one<{ s: number }>(ctx.db, `SELECT sum(amount) AS s FROM payments WHERE invoice_id = ?`, invoice.id)!.s, 200);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM estimate_options o JOIN estimates e ON e.id = o.estimate_id WHERE e.number = 'HCP-2502'`)!.n, 2);

  const second = runHcpImport(ctx.db, { companyId: IDS.company, dataset: data(), dryRun: false, actorId: IDS.rick, now: NOW });
  assert.deepEqual(counts(ctx), afterFirst, "re-running the same files creates nothing new");
  assert.equal(second.counts.jobs.create, 0);
  assert.equal(second.counts.jobs.update, 5);

  const existingAvery = one<{ first_name: string; phone: string }>(ctx.db, `SELECT first_name, phone FROM customers WHERE email = 'avery.sample@example.com' AND company_id = ?`, IDS.company)!;
  assert.equal(existingAvery.phone, "+18505550112", "an existing customer's phone is never overwritten");

  const undo = rollbackHcpBatch(ctx.db, IDS.company, first.batchId!, NOW);
  assert.ok(undo.ok);
  assert.deepEqual(counts(ctx), before, "rollback deletes everything the batch created, keeps the pre-existing customer");
  assert.equal(rollbackHcpBatch(ctx.db, IDS.company, first.batchId!, NOW).ok, false, "can't roll back twice");
});

test("rollback keeps records the office has since used", () => {
  const ctx = createContext();
  const batch = runHcpImport(ctx.db, { companyId: IDS.company, dataset: readHcpCsv(HCP_FILES, "America/Chicago"), dryRun: false, actorId: IDS.rick, now: NOW });
  const jobId = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = ? AND number = 'HCP-1605'`, IDS.company)!.id;
  run(ctx.db, `INSERT INTO job_events (id, company_id, job_id, type, created_at) VALUES ('jev_test', ?, ?, 'status', ?)`, IDS.company, jobId, NOW.toISOString());
  const undo = rollbackHcpBatch(ctx.db, IDS.company, batch.batchId!, NOW);
  assert.ok(undo.ok && undo.kept.some((item) => item.id === jobId));
  assert.ok(one(ctx.db, `SELECT id FROM jobs WHERE id = ?`, jobId), "used job kept");
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM jobs WHERE company_id = ? AND source = 'hcp_import'`, IDS.company)!.n, 1);
});

test("HCP API path: GET only, Token auth, pagination, cents, invoice gross = amount + taxes, deleted jobs skipped", async () => {
  const ctx = createContext();
  const calls: { url: string; method: string; auth: string }[] = [];
  let throttled = false;
  const pages: Record<string, unknown> = {
    "/customers?page=1": { page: 1, total_pages: 2, customers: [{ id: "cus_f1", first_name: "Paige", last_name: "Apitest", mobile_number: "8505550171", email: "paige.apitest@example.com", tags: ["API"], lead_source: "Google", addresses: [{ street: "1 Api Way", city: "Pace", state: "FL", zip: "32571", type: "service" }] }] },
    "/customers?page=2": { page: 2, total_pages: 2, customers: [{ id: "cus_f2", first_name: "Rory", last_name: "Apitest", mobile_number: "8505550172", addresses: [] }] },
    "/jobs?page=1": {
      page: 1,
      total_pages: 1,
      jobs: [
        { id: "job_f1", invoice_number: "9001", description: "Garage coating", customer: { id: "cus_f1", first_name: "Paige", last_name: "Apitest" }, work_status: "complete rated", schedule: { scheduled_start: "2026-11-02T14:00:00Z", scheduled_end: "2026-11-02T20:00:00Z" }, work_timestamps: { completed_at: "2026-11-02T19:30:00Z" }, total_amount: 250000, assigned_employees: [{ id: "pro_1", first_name: "Unknown", last_name: "Pro", email: "pro@example.com" }], notes: [{ id: "n1", content: "Fake note" }], attachments: [{ file_name: "after.jpg" }], original_estimate_id: "est_f1" },
        { id: "job_f2", invoice_number: "9002", customer: { id: "cus_f2", first_name: "Rory", last_name: "Apitest" }, work_status: "pro canceled", deleted_at: "2026-11-03T00:00:00Z", total_amount: 99900 },
      ],
    },
    "/estimates?page=1": { page: 1, total_pages: 1, estimates: [{ id: "est_f1", estimate_number: "7001", work_status: "complete unrated", customer: { id: "cus_f1", first_name: "Paige", last_name: "Apitest" }, options: [{ id: "opt_f1", name: "Full flake", total_amount: 250000, approval_status: "approved" }] }] },
    "/estimates/est_f1/options/opt_f1/line_items": { data: [{ name: "Flake system", unit_price: 250000, quantity: 1, kind: "labor" }] },
    "/invoices?page=1": { page: 1, total_pages: 1, invoices: [{ id: "inv_f1", invoice_number: "9001", job_id: "job_f1", amount: 250000, subtotal: 250000, due_amount: 0, taxes: [{ name: "Tax", rate: 750, amount: 18750 }], items: [{ name: "Flake system", unit_price: 250000, qty_in_hundredths: 100, amount: 250000 }], payments: [{ payment_method: "credit card", amount: 268750, status: "succeeded", paid_at: "2026-11-02T20:00:00Z" }] }] },
    "/employees?page=1": { page: 1, total_pages: 1, employees: [] },
  };
  setHcpFetch(async (url, init) => {
    const parsed = new URL(url);
    calls.push({ url, method: init.method, auth: init.headers.Authorization });
    if (parsed.pathname === "/jobs" && !throttled) {
      throttled = true;
      return { status: 429, ok: false, json: async () => ({}), text: async () => "" };
    }
    const key = parsed.searchParams.get("page") ? `${parsed.pathname}?page=${parsed.searchParams.get("page")}` : parsed.pathname;
    const body = pages[key];
    return body ? { status: 200, ok: true, json: async () => body, text: async () => "" } : { status: 404, ok: false, json: async () => ({}), text: async () => "" };
  }, async () => undefined);
  try {
    const owner = await login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email);
    assert.equal((await post(ctx, owner.token, "/import/hcp/key", { apiKey: "fake-hcp-key-0123456789" })).status, 200);
    const stored = one<{ key_ciphertext: string; key_hint: string }>(ctx.db, `SELECT key_ciphertext, key_hint FROM import_credentials WHERE company_id = ?`, IDS.company)!;
    assert.ok(!stored.key_ciphertext.includes("fake-hcp-key"), "key stored encrypted");
    assert.equal(stored.key_hint, "••••6789");
    const overview = await json<{ apiKey: Record<string, unknown> }>(await ctx.app.request("/import", { headers: auth(owner.token) }));
    assert.ok(!JSON.stringify(overview).includes("fake-hcp-key"), "the key is never sent back");

    const preview = await json<{ report: { counts: { customers: { create: number }; jobs: { create: number; deleted: number } }; techs: { unmatched: { hcp: string }[] } } }>(await post(ctx, owner.token, "/import/preview", { source: "api" }));
    assert.equal(preview.report.counts.customers.create, 2);
    assert.equal(preview.report.counts.jobs.create, 1);
    assert.equal(preview.report.counts.jobs.deleted, 1);
    assert.deepEqual(preview.report.techs.unmatched.map((t) => t.hcp), ["Unknown Pro"]);
    const runResult = await post(ctx, owner.token, "/import/run", { source: "api" });
    assert.equal(runResult.status, 200);
    const invoice = one<{ total: number; tax: number; job_id: string }>(ctx.db, `SELECT total, tax, job_id FROM invoices WHERE company_id = ? AND number = 'HCP-9001'`, IDS.company)!;
    assert.equal(invoice.total, 2687.5, "cents -> dollars, and gross = amount + taxes");
    assert.equal(invoice.tax, 187.5);
    const estimate = one<{ status: string; job_id: string }>(ctx.db, `SELECT status, job_id FROM estimates WHERE company_id = ? AND number = 'HCP-7001'`, IDS.company)!;
    assert.equal(estimate.status, "customer_approved");
    assert.equal(estimate.job_id, invoice.job_id, "estimate linked to the job it was won with");
    assert.ok(calls.length > 0);
    assert.ok(calls.every((call) => call.method === "GET"), "Housecall Pro is only ever read");
    assert.ok(calls.every((call) => call.auth === "Token fake-hcp-key-0123456789" && call.url.startsWith("https://api.housecallpro.com/")));
    assert.ok(calls.every((call) => !call.url.includes("/v1/")));
  } finally {
    setHcpFetch(null);
  }
});

test("any company's owner can import self-serve, only into their own company; staff can't", async () => {
  const ctx = createContext();
  const signup = await json<{ token: string; companyId: string }>(
    await ctx.app.request("/public/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ companyName: "Newclient Coatings", ownerName: "New Owner", email: "owner@newclient.example", password: "correct horse battery", phone: "(251) 555-0150", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
    }),
  );
  const fortressBefore = counts(ctx);
  // Optional onboarding step, not required for "done".
  const status = await json<{ steps: { key: string; optional: boolean }[] }>(await ctx.app.request("/onboarding/status", { headers: auth(signup.token) }));
  assert.ok(status.steps.some((step) => step.key === "import" && step.optional));
  // Owner tries to aim at Fortress: ignored, lands in their own company.
  const result = await json<{ target: { companyId: string }; report: { counts: { customers: { create: number } } } }>(await post(ctx, signup.token, "/import/run", { source: "csv", files: HCP_FILES, companyId: IDS.company }));
  assert.equal(result.target.companyId, signup.companyId);
  assert.deepEqual(counts(ctx), fortressBefore, "Fortress untouched");
  assert.ok(counts(ctx, signup.companyId).jobs >= 5);
  const after = await json<{ steps: { key: string; done: boolean }[] }>(await ctx.app.request("/onboarding/status", { headers: auth(signup.token) }));
  assert.ok(after.steps.find((step) => step.key === "import")!.done);
  // Another company can't roll back this company's batch.
  const fortressOwner = await login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email);
  const batch = one<{ id: string }>(ctx.db, `SELECT id FROM import_batches WHERE company_id = ?`, signup.companyId)!;
  assert.equal((await post(ctx, fortressOwner.token, `/import/batches/${batch.id}/rollback`, {})).status, 400);
  // Staff (dispatcher) can't import.
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  assert.equal((await ctx.app.request("/import", { headers: auth(dawn.token) })).status, 403);
  assert.equal((await post(ctx, dawn.token, "/import/preview", { source: "csv", files: HCP_FILES })).status, 403);
  // A platform admin may pick the target company.
  run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE id = ?`, IDS.rick);
  const admin = await json<{ target: { companyId: string } }>(await post(ctx, fortressOwner.token, "/import/preview", { source: "csv", files: HCP_FILES, companyId: signup.companyId }));
  assert.equal(admin.target.companyId, signup.companyId);
});

test("generic CSV path: column suggestions, mapping, import from another tool", async () => {
  const ctx = createContext();
  fakeStaff(ctx);
  const clients = inspectCsv(sample("generic/clients.csv"));
  assert.equal(clients.suggestions.customers.fullName, "Client Name");
  assert.equal(clients.suggestions.customers.email, "E-mail");
  assert.equal(clients.suggestions.customers.city, "Town");
  assert.equal(clients.suggestions.customers.externalId, "Client ID");
  const orders = inspectCsv(sample("generic/work-orders.csv"));
  assert.equal(orders.suggestions.jobs.number, "Work Order");
  assert.equal(orders.suggestions.jobs.techs, "Crew");
  assert.equal(orders.suggestions.jobs.total, "Total ($)");
  const invoices = inspectCsv(sample("generic/invoices.csv"));
  assert.equal(invoices.suggestions.invoices.number, "Invoice #");
  assert.deepEqual([clients.detected, orders.detected, invoices.detected], ["customers", "jobs", "invoices"], "best-guess file type");
  assert.equal(invoices.suggestions.invoices.jobNumber, "Work Order");
  assert.equal(invoices.suggestions.invoices.due, "Balance");
  assert.match(applyMapping("A,B\n1,2", "customers", { fullName: "A" }), /^Customer,Unmapped: B/);

  const owner = await login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email);
  const files = [
    { name: "clients.csv", text: sample("generic/clients.csv"), kind: "customers", mapping: clients.suggestions.customers },
    { name: "work-orders.csv", text: sample("generic/work-orders.csv"), kind: "jobs", mapping: orders.suggestions.jobs },
    { name: "invoices.csv", text: sample("generic/invoices.csv"), kind: "invoices", mapping: invoices.suggestions.invoices },
  ];
  const result = await json<{ report: { label: string; counts: { customers: { create: number; duplicatesInFile: number }; jobs: { create: number }; invoices: { create: number } }; errors: unknown[] } }>(
    await post(ctx, owner.token, "/import/run", { source: "generic", sourceName: "Jobber", files }),
  );
  assert.equal(result.report.label, "Jobber (CSV)");
  assert.deepEqual(result.report.errors, []);
  assert.equal(result.report.counts.customers.create, 2);
  assert.equal(result.report.counts.customers.duplicatesInFile, 1);
  assert.equal(result.report.counts.jobs.create, 2, "invoice rows don't invent extra jobs");
  assert.equal(result.report.counts.invoices.create, 1);
  const job = one<{ id: string; status: string; assignee_user_id: string; monetary_value: number }>(ctx.db, `SELECT id, status, assignee_user_id, monetary_value FROM jobs WHERE company_id = ? AND number = 'IMP-WO-77'`, IDS.company)!;
  assert.equal(job.status, "complete");
  assert.equal(job.assignee_user_id, "usr_adam");
  assert.equal(job.monetary_value, 9500);
  const invoice = one<{ id: string; job_id: string; total: number }>(ctx.db, `SELECT id, job_id, total FROM invoices WHERE company_id = ? AND number = 'IMP-INV-500'`, IDS.company)!;
  assert.equal(invoice.job_id, job.id, "invoice links to its work order");
  assert.equal(one<{ s: number }>(ctx.db, `SELECT sum(amount) AS s FROM payments WHERE invoice_id = ?`, invoice.id)!.s, 5000);
  // Generic and HCP imports keep separate keys: an HCP job #1601 never collides with a generic one.
  assert.ok(many(ctx.db, `SELECT source_system FROM import_links WHERE company_id = ? GROUP BY source_system`, IDS.company).every((row) => (row as { source_system: string }).source_system === "csv"));
});
