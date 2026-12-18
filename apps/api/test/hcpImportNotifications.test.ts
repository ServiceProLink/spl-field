import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { IDS } from "../src/seed";
import { ensureNotifications } from "../src/seedOffice";
import { runAppointmentReminders } from "../src/services/appointmentReminders";
import { readHcpCsv } from "../src/services/hcp/csv";
import { rollbackHcpBatch, runHcpImport } from "../src/services/hcp/importer";
import { runPushWatch } from "../src/services/push";
import { createContext } from "./helpers";

const deps = (ctx: ReturnType<typeof createContext>) =>
  ({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" }) as never;

const JOBS = [
  "Job #,Customer name,Job description,Job status,Address,Job created date,Job scheduled start date,Assigned employees,Job amount,Due amount",
  '"=""9001""",Nora Import,Garage,Scheduled,"1 Oak St, Pace, FL 32571",2026-11-01T10:00:00-06:00,2026-11-06T08:00:00-06:00,Adam Keenum,$1000.00,$1000.00',
  '"=""9002""",Omar Import,Patio,In progress,"2 Oak St, Pace, FL 32571",2026-11-01T10:00:00-06:00,2026-11-05T08:00:00-06:00,Adam Keenum,$2000.00,$2000.00',
].join("\n");

const ESTIMATES = [
  "Estimate #,Customer name,Options count,Employees,Estimate status,Created date,Scheduled date,Outcome,Open value,Won value,Lost value,Estimate lead source,Estimate tags",
  '"=""9101""",Morgan Import,1,Adam Keenum,Scheduled,2026-11-01T10:00:00-06:00,2026-11-04T09:00:00-05:00,open,$900.00,$0.00,$0.00,,',
].join("\n");

test("imported open assigned jobs raise no 'New job' team alerts; later reassignment in the app still alerts; rollback clears the alert state", async () => {
  const ctx = createContext();
  await runPushWatch(deps(ctx), IDS.company); // watcher already active for this company (snapshot taken)
  const logBefore = one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM push_log WHERE company_id = ?", IDS.company)!.n;
  const report = runHcpImport(ctx.db, { companyId: IDS.company, dataset: readHcpCsv([{ name: "jobs.csv", text: JOBS }], "America/Chicago"), dryRun: false, actorId: null, now: ctx.now.value });
  assert.equal(report.counts.jobs.create, 2);
  const imported = many<{ id: string; number: string; status: string; assignee_user_id: string | null }>(ctx.db, "SELECT id, number, status, assignee_user_id FROM jobs WHERE company_id = ? AND number IN ('HCP-9001', 'HCP-9002') ORDER BY number", IDS.company);
  assert.deepEqual(imported.map((job) => [job.number, job.status, job.assignee_user_id]), [["HCP-9001", "scheduled", IDS.adam], ["HCP-9002", "in_progress", IDS.adam]]);
  for (const job of imported) {
    const state = one<{ recipients: string }>(ctx.db, "SELECT recipients FROM push_job_state WHERE job_id = ?", job.id);
    assert.equal(state?.recipients, JSON.stringify([IDS.adam]), "import records the current assignee like the watcher does");
  }
  await runPushWatch(deps(ctx), IDS.company);
  await runPushWatch(deps(ctx), IDS.company);
  const ids = imported.map((job) => job.id);
  const alerts = many<{ kind: string; ref_id: string }>(ctx.db, "SELECT kind, ref_id FROM push_log WHERE company_id = ?", IDS.company).filter((row) => ids.some((id) => row.ref_id.startsWith(id)));
  assert.deepEqual(alerts, [], "no alerts for imported jobs");
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM push_log WHERE company_id = ? AND kind = 'job_assigned'", IDS.company)!.n, 0);
  void logBefore;

  // A person reassigns the imported job in the app: the new assignee is alerted as usual.
  run(ctx.db, "UPDATE jobs SET assignee_user_id = ? WHERE id = ?", IDS.rick, ids[0]);
  run(ctx.db, "DELETE FROM job_assignees WHERE job_id = ?", ids[0]);
  await runPushWatch(deps(ctx), IDS.company);
  const reassigned = many<{ user_id: string; kind: string }>(ctx.db, "SELECT user_id, kind FROM push_log WHERE company_id = ? AND ref_id LIKE ?", IDS.company, ids[0] + "@%");
  assert.deepEqual(reassigned.map((row) => [row.user_id, row.kind]), [[IDS.rick, "job_assigned"]]);

  const undo = rollbackHcpBatch(ctx.db, IDS.company, report.batchId!, ctx.now.value);
  assert.ok(undo.ok);
  for (const id of ids) assert.equal(one(ctx.db, "SELECT job_id FROM push_job_state WHERE job_id = ?", id), undefined);
});

test("imported future-scheduled estimates get no automatic estimate reminders; estimates made in the app still do", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  run(ctx.db, "UPDATE notification_settings SET enabled = 1 WHERE company_id = ? AND key = 'estimate_reminder' AND channel = 'text'", IDS.company);
  const report = runHcpImport(ctx.db, { companyId: IDS.company, dataset: readHcpCsv([{ name: "estimates.csv", text: ESTIMATES }], "America/Chicago"), dryRun: false, actorId: null, now: new Date("2026-11-01T18:00:00Z") });
  assert.equal(report.counts.estimates.create, 1);
  const imported = one<{ id: string; status: string; scheduled_start: string; customer_id: string }>(ctx.db, "SELECT id, status, scheduled_start, customer_id FROM estimates WHERE company_id = ? AND number = 'HCP-9101'", IDS.company)!;
  assert.equal(imported.status, "scheduled");
  run(ctx.db, "UPDATE customers SET ghl_contact_id = 'contact_import', phone = '+18505550199' WHERE id = ?", imported.customer_id);

  // Control: an estimate created in the app for the same visit time must still get its reminder.
  run(
    ctx.db,
    "INSERT INTO estimates (id, company_id, number, customer_id, status, scheduled_start, customer_can_approve, layout, public_token, created_at, updated_at) VALUES ('est_control', ?, 'EST-CTRL', ?, 'scheduled', ?, 'one', 'simple', 'tok_control', ?, ?)",
    IDS.company,
    imported.customer_id,
    imported.scheduled_start,
    "2026-11-01T18:00:00Z",
    "2026-11-01T18:00:00Z",
  );

  ctx.ghl.messages.length = 0;
  const outboxBefore = one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbox_messages WHERE estimate_id = ?", imported.id)!.n;
  ctx.now.value = new Date("2026-11-03T23:00:00.000Z"); // 5 PM Central, day before
  await runAppointmentReminders(deps(ctx), IDS.company);
  ctx.now.value = new Date("2026-11-03T23:30:00.000Z");
  await runAppointmentReminders(deps(ctx), IDS.company);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM appointment_reminders WHERE ref_id = ?", imported.id)!.n, 0, "no reminder claimed for the imported estimate");
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbox_messages WHERE estimate_id = ?", imported.id)!.n, outboxBefore);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM appointment_reminders WHERE ref_id = 'est_control'")!.n, 1, "control estimate in the app still reminded");
  assert.equal(ctx.ghl.messages.length, 1, "only the control estimate was texted");
});

const SOON_JOBS = [
  "Job #,Customer name,Job description,Job status,Address,Job created date,Job scheduled start date,Assigned employees,Job amount,Due amount",
  '"=""9301""",Soon Import,Garage,Scheduled,"1 Oak St, Pace, FL 32571",2026-11-01T10:00:00-06:00,SOON,Adam Keenum,$1000.00,$1000.00',
].join("\n");
const APPROVED_ESTIMATES = [
  "Estimate #,Customer name,Options count,Employees,Estimate status,Created date,Scheduled date,Outcome,Open value,Won value,Lost value,Estimate lead source,Estimate tags",
  '"=""9401""",Ann Import,1,,Approved,2026-11-01T10:00:00-06:00,,won,$0.00,$900.00,$0.00,,',
].join("\n");

test("imported jobs starting within the hour, imported approved estimates and imported recent payments raise no team alerts; app records still alert", async () => {
  const ctx = createContext();
  await runPushWatch(deps(ctx), IDS.company); // watcher already active
  ctx.now.value = new Date(ctx.now.value.getTime() + 24 * 3600_000);
  const since = one<{ since: string }>(ctx.db, "SELECT since FROM push_watch WHERE company_id = ?", IDS.company)!.since;
  const soon = new Date(ctx.now.value.getTime() + 30 * 60_000).toISOString();
  const recent = ctx.now.value.toISOString();
  assert.ok(recent > since);
  const payments = [
    "Invoice #,Customer Name,Invoice Status,Payment Amount,Payment Succeeded Date,Tax Amount,Tip Amount,Payment Method,Fee Amount,Fee Type,Invoice Source,Payment Initiated Date,Surcharge,Surcharge Tax,Service Address Zip",
    "9501,Soon Import,paid,500.0," + recent + ",0.0,0.0,ACH,5.0,Ach Percent Fee,Job," + recent + ",0.0,0.0,32571",
  ].join("\n");
  const report = runHcpImport(ctx.db, {
    companyId: IDS.company,
    dataset: readHcpCsv(
      [
        { name: "jobs.csv", text: SOON_JOBS.replace("SOON", soon) },
        { name: "estimates.csv", text: APPROVED_ESTIMATES },
        { name: "payments.csv", text: payments },
      ],
      "America/Chicago",
    ),
    dryRun: false,
    actorId: null,
    now: ctx.now.value,
  });
  assert.deepEqual(report.errors, []);
  const job = one<{ id: string; scheduled_start: string }>(ctx.db, "SELECT id, scheduled_start FROM jobs WHERE company_id = ? AND number = 'HCP-9301'", IDS.company)!;
  assert.equal(job.scheduled_start, soon);
  const estimate = one<{ id: string; status: string; customer_id: string }>(ctx.db, "SELECT id, status, customer_id FROM estimates WHERE company_id = ? AND number = 'HCP-9401'", IDS.company)!;
  assert.equal(estimate.status, "customer_approved");
  const importedPayment = one<{ id: string; invoice_id: string }>(ctx.db, "SELECT id, invoice_id FROM payments WHERE company_id = ? AND provider = 'hcp_import'", IDS.company)!;

  // Controls created in the app: a job starting soon, an approved estimate, and a new payment on the imported invoice.
  run(ctx.db, "UPDATE jobs SET scheduled_start = ? WHERE id = 'job_sample_garage'", soon);
  run(
    ctx.db,
    "INSERT INTO estimates (id, company_id, number, customer_id, status, customer_can_approve, layout, public_token, created_at, updated_at) VALUES ('est_appr_ctrl', ?, 'EST-APPR', ?, 'customer_approved', 'one', 'simple', 'tok_appr_ctrl', ?, ?)",
    IDS.company,
    estimate.customer_id,
    ctx.now.value.toISOString(),
    new Date(ctx.now.value.getTime() + 1000).toISOString(),
  );
  run(
    ctx.db,
    "INSERT INTO payments (id, company_id, invoice_id, purpose, method, provider, amount, application_fee, status, created_at) VALUES ('pay_ctrl', ?, ?, 'invoice', 'cash', 'manual', 250, 0, 'succeeded', ?)",
    IDS.company,
    importedPayment.invoice_id,
    ctx.now.value.toISOString(),
  );

  ctx.now.value = new Date(ctx.now.value.getTime() + 5000);
  await runPushWatch(deps(ctx), IDS.company);
  const log = many<{ kind: string; ref_id: string }>(ctx.db, "SELECT kind, ref_id FROM push_log WHERE company_id = ?", IDS.company);
  const has = (kind: string, ref: string) => log.some((row) => row.kind === kind && row.ref_id.startsWith(ref));
  assert.equal(has("job_soon", job.id), false, "no starts-soon alert for the imported job");
  assert.equal(has("estimate_approved", estimate.id), false, "no approved alert for the imported estimate");
  assert.equal(has("payment_received", importedPayment.id), false, "no payment alert for the imported payment");
  assert.equal(has("job_soon", "job_sample_garage"), true, "app job starting soon still alerts");
  assert.equal(has("estimate_approved", "est_appr_ctrl"), true, "estimate approved in the app still alerts");
  assert.equal(has("payment_received", "pay_ctrl"), true, "new payment recorded in the app on an imported invoice still alerts");
});
