import assert from "node:assert/strict";
import test from "node:test";
import { many, one } from "../src/db";
import { IDS } from "../src/seed";
import { detectKind, readHcpCsv, stripExcelText } from "../src/services/hcp/csv";
import { mapEstimateStatus, namesSimilar, rollbackHcpBatch, runHcpImport } from "../src/services/hcp/importer";
import { createContext } from "./helpers";

const NOW = new Date("2026-12-18T12:00:00Z");

const CUSTOMERS = [
  "First Name,Last Name,Display Name,Mobile Number,Home Number,Email,Company,ID,Address_1 Street Line 1,Address_1 City,Address_1 State,Address_1 Postal Code",
  "Alice,Anders,Alice Anders,(850) 555-0101,,,Anders Homes,c1,1 Oak St,Pace,FL,32571",
  "Bob,Baker,Bob Baker,(850) 555-0102,,,Baker LLC,c2,2 Oak St,Pace,FL,32571",
  "Alice Anders,Spouse,Alice Anders Spouse,(850) 555-0101,,,,c3,1 Oak St,Pace,FL,32571",
  "Zed,Zimmer,Zed Zimmer,(850) 555-0102,,,,c4,9 Pine St,Pace,FL,32571",
  "Bobby,Baker,Bobby Baker,(850) 555-0102,,,,c5,2 Oak St,Pace,FL,32571",
].join("\n");

const JOBS = [
  "Job #,Customer name,Job description,Job status,Address,Job created date,Job scheduled start date,Assigned employees,Job amount,Due amount",
  '"=""101""",Alice Anders,Garage,Completed,"1 Oak St, Pace, FL 32571",2026-01-02T10:00:00-06:00,2026-01-05T08:00:00-06:00,,$1000.00,$0.00',
  '"=""102""",Bob Baker,Patio,Completed,"2 Oak St, Pace, FL 32571",2026-01-03T10:00:00-06:00,2026-01-06T08:00:00-06:00,,"$2000.00",$1000.00',
  '"=""103""",Cara Cole,Driveway,Completed,"3 Oak St, Pace, FL 32571",2026-01-04T10:00:00-06:00,2026-01-07T08:00:00-06:00,,$3000.00,$0.00',
  '"=""104""",Cara Cole,Pool deck,Scheduled,"3 Oak St, Pace, FL 32571",2026-01-05T10:00:00-06:00,2026-02-07T08:00:00-06:00,,$700.00,$700.00',
].join("\n");

const ESTIMATES = [
  "Estimate #,Customer name,Options count,Employees,Estimate status,Created date,Scheduled date,Outcome,Open value,Won value,Lost value,Estimate lead source,Estimate tags",
  '"=""201""",Alice Anders,1,,Expired,2026-01-02T10:00:00-06:00,,lost,$0.00,$0.00,$900.00,,',
  '"=""202""",Bob Baker,1,,Declined,2026-01-02T10:00:00-06:00,,lost,$0.00,$0.00,$800.00,,',
  '"=""203""",Cara Cole,1,,Expired,2026-01-02T10:00:00-06:00,,won,$0.00,$700.00,$0.00,,',
].join("\n");

const PAYMENTS = [
  "Invoice #,Customer Name,Invoice Status,Payment Amount,Payment Succeeded Date,Tax Amount,Tip Amount,Payment Method,Fee Amount,Fee Type,Invoice Source,Payment Initiated Date,Surcharge,Surcharge Tax,Service Address Zip",
  "501,Alice Anders,paid,1000.0,2026-01-06T12:00:00-06:00,0.0,25.0,Credit card,30.0,Cc Percent Fee,Job,2026-01-06T12:00:00-06:00,0.0,0.0,32571",
  "502,Bob Baker,open,1000.0,2026-01-07T12:00:00-06:00,0.0,0.0,ACH,10.0,Ach Percent Fee,Job,2026-01-05T12:00:00-06:00,0.0,0.0,32571",
  "503,Cara Cole,paid,400.0,2026-01-08T12:00:00-06:00,0.0,0.0,Cash / Check / Other,0.0,,Job,2026-01-08T12:00:00-06:00,0.0,0.0,32571",
  "503,Cara Cole,paid,-100.0,2026-01-09T12:00:00-06:00,0.0,0.0,Cash / Check / Other,0.0,,Job,2026-01-09T12:00:00-06:00,0.0,0.0,32571",
].join("\n");

const files = () => [
  { name: "customers.csv", text: CUSTOMERS },
  { name: "jobs.csv", text: JOBS },
  { name: "estimates.csv", text: ESTIMATES },
  { name: "payments.csv", text: PAYMENTS },
];

test("Excel text-formula wrappers are stripped from CSV cells", () => {
  assert.equal(stripExcelText('="3"'), "3");
  assert.equal(stripExcelText('="128"'), "128");
  assert.equal(stripExcelText("plain"), "plain");
  assert.equal(stripExcelText("=SUM(A1)"), "=SUM(A1)");
  const data = readHcpCsv(files(), "America/Chicago");
  assert.deepEqual(data.jobs.map((job) => job.number).sort(), ["101", "102", "103", "104"]);
  assert.deepEqual(data.estimates.map((estimate) => estimate.number).sort(), ["201", "202", "203"]);
});

test("Housecall Pro Payments export is detected as invoices, never as customers", () => {
  assert.equal(detectKind(PAYMENTS.split("\n")[0].split(",")), "invoices");
  assert.equal(detectKind(["First Name", "Last Name", "Display Name", "Mobile Number", "Email"]), "customers");
  const data = readHcpCsv([{ name: "payments.csv", text: PAYMENTS }], "America/Chicago");
  assert.deepEqual(data.files, [{ name: "payments.csv", kind: "invoices", rows: 4 }]);
  assert.equal(data.customers.length, 0);
  assert.equal(data.jobs.length, 0, "payments rows don't create jobs");
  assert.equal(data.invoices.length, 3, "rows grouped by invoice number");
  const inv503 = data.invoices.find((invoice) => invoice.number === "503")!;
  assert.equal(inv503.payments.length, 2);
  assert.equal(inv503.payments[1].amount, -100);
  assert.equal(inv503.paidAmount, 300);
  const inv501 = data.invoices.find((invoice) => invoice.number === "501")!;
  assert.equal(inv501.payments[0].method, "card");
  assert.equal(inv501.payments[0].fee, 30);
  assert.equal(inv501.payments[0].tip, 25);
  assert.deepEqual(data.unmapped.invoices ?? [], []);
});

test("expired estimates map to lost; declined stay declined", () => {
  const base = { options: [], scheduledStart: null };
  assert.equal(mapEstimateStatus({ ...base, status: "Expired", outcome: "lost" }).status, "lost");
  assert.equal(mapEstimateStatus({ ...base, status: "Expired", outcome: "won" }).status, "customer_approved");
  assert.equal(mapEstimateStatus({ ...base, status: "Declined", outcome: "lost" }).status, "declined");
  assert.equal(mapEstimateStatus({ ...base, status: "Pro declined", outcome: "lost" }).status, "declined");
});

test("name similarity: spelling variants and nicknames vs clearly different people", () => {
  assert.equal(namesSimilar("Steve Hendricks", "Steve Hendrix"), true);
  assert.equal(namesSimilar("Michael Menke", "Mike Menke"), true);
  assert.equal(namesSimilar("Lydia", "Lydia Broussard"), true);
  assert.equal(namesSimilar("Philip Gilman", "Phillip Gillman"), true);
  assert.equal(namesSimilar("Betty Williams", "Dawn Menke"), false);
  assert.equal(namesSimilar("Ian Mojica", "Ian Gonzalez"), false);
  assert.equal(namesSimilar("KFP of Madison Inc", "John Call"), false);
});

test("payments export import: invoices + payments matched to jobs; different-name phone shares kept separate; dry run writes nothing", () => {
  const ctx = createContext();
  const count = (table: string) => one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM " + table + " WHERE company_id = ?", IDS.company)!.n;
  const before = { customers: count("customers"), invoices: count("invoices"), payments: count("payments") };
  const dry = runHcpImport(ctx.db, { companyId: IDS.company, dataset: readHcpCsv(files(), "America/Chicago"), dryRun: true, actorId: null, now: NOW });
  assert.deepEqual({ customers: count("customers"), invoices: count("invoices"), payments: count("payments") }, before);
  assert.equal(dry.counts.invoices.create, 3);
  assert.equal(dry.counts.payments, 4);

  const report = runHcpImport(ctx.db, { companyId: IDS.company, dataset: readHcpCsv(files(), "America/Chicago"), dryRun: false, actorId: null, now: NOW });
  assert.deepEqual(report.errors, []);
  // Phone sharing: Alice Anders / Alice Anders Spouse share a phone but Anders is part of the same name -> merged.
  // Bob Baker / Bobby Baker: nickname -> merged. Bob Baker / Zed Zimmer: different -> kept separate and listed.
  const conflicts = report.phoneConflicts.map((item) => [item.name, item.sharesContactWith].sort().join(" / "));
  assert.ok(conflicts.includes("Bob Baker / Zed Zimmer"), JSON.stringify(report.phoneConflicts));
  assert.ok(!conflicts.some((item) => item.includes("Bobby")), JSON.stringify(report.phoneConflicts));
  assert.ok(one(ctx.db, "SELECT id FROM customers WHERE company_id = ? AND first_name = 'Zed'", IDS.company), "Zed kept as separate customer");

  const jobs = many<{ number: string }>(ctx.db, "SELECT number FROM jobs WHERE company_id = ? AND number LIKE 'HCP-%' ORDER BY number", IDS.company).map((row) => row.number);
  assert.deepEqual(jobs, ["HCP-101", "HCP-102", "HCP-103", "HCP-104"]);
  const estimates = many<{ number: string; status: string }>(ctx.db, "SELECT number, status FROM estimates WHERE company_id = ? AND number LIKE 'HCP-%' ORDER BY number", IDS.company);
  assert.deepEqual(estimates.map((row) => [row.number, row.status]), [["HCP-201", "lost"], ["HCP-202", "declined"], ["HCP-203", "customer_approved"]]);

  const summary = report.paymentsExport!;
  assert.equal(summary.invoices, 3);
  assert.equal(summary.paymentRows, 4);
  assert.equal(summary.gross, 2400);
  assert.equal(summary.refunds, -100);
  assert.equal(summary.net, 2300);
  assert.equal(summary.fees, 40);
  assert.equal(summary.tips, 25);

  const inv = (number: string) =>
    one<{ id: string; total: number; job_number: string | null; customer: string }>(
      ctx.db,
      "SELECT i.id, i.total, j.number AS job_number, c.first_name || ' ' || c.last_name AS customer FROM invoices i LEFT JOIN jobs j ON j.id = i.job_id JOIN customers c ON c.id = i.customer_id WHERE i.company_id = ? AND i.number = ?",
      IDS.company,
      number,
    )!;
  const i501 = inv("HCP-INV-501");
  assert.equal(i501.job_number, "HCP-101");
  assert.equal(i501.total, 1000);
  const i502 = inv("HCP-INV-502");
  assert.equal(i502.job_number, "HCP-102", "open invoice matched by balance due = deposit paid");
  assert.equal(i502.total, 2000);
  const i503 = inv("HCP-INV-503");
  assert.equal(i503.job_number, null, "two jobs and no amount fits: left on the customer only");
  assert.equal(i503.customer.trim(), "Cara Cole");
  assert.equal(summary.matchedToJob, 2);
  assert.equal(summary.notMatchedToJob, 1);

  const pays = many<{ amount: number; purpose: string; method: string; processing_fee: number; tip_amount: number }>(ctx.db, "SELECT amount, purpose, method, processing_fee, tip_amount FROM payments WHERE invoice_id = ? ORDER BY amount", i503.id);
  assert.deepEqual(pays.map((p) => [p.amount, p.purpose, p.method]), [[-100, "refund", "other"], [400, "invoice", "other"]]);
  const p501 = one<{ processing_fee: number; tip_amount: number }>(ctx.db, "SELECT processing_fee, tip_amount FROM payments WHERE invoice_id = ?", i501.id)!;
  assert.equal(p501.processing_fee, 30);
  assert.equal(p501.tip_amount, 25);

  const again = runHcpImport(ctx.db, { companyId: IDS.company, dataset: readHcpCsv(files(), "America/Chicago"), dryRun: false, actorId: null, now: NOW });
  assert.equal(again.counts.invoices.create, 0, "re-run updates, doesn't duplicate");
  assert.equal(count("payments"), before.payments + 4);
  const undo = rollbackHcpBatch(ctx.db, IDS.company, report.batchId!, NOW);
  assert.ok(undo.ok);
});
