import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { many, one, run, type DB } from "./db";
import { IDS } from "./seed";
import { ensureLeadSetup, rememberSource } from "./services/leads";

/**
 * GB-9 demo data (fake only): pay rates, three weeks of time clock entries, pending change requests,
 * lead sources on every lead/estimate/job, service types, and six months of fake leads and estimates
 * so the reports have history. Idempotent: fixed ids and ON CONFLICT DO NOTHING.
 */

const TZ = "America/Chicago";

const RATES: [string, number | null, "hourly" | "salary"][] = [
  ["usr_rick", null, "salary"],
  ["usr_sergio", null, "salary"],
  ["usr_leo", null, "salary"],
  ["usr_adam", 28, "hourly"],
  ["usr_justin", 22, "hourly"],
  ["usr_dillon", 21, "hourly"],
  ["usr_daydrian", 19, "hourly"],
  ["usr_thomas", 20, "hourly"],
  ["usr_keith", 20, "hourly"],
  ["usr_dawn", 21, "hourly"],
  ["usr_julia", 20, "hourly"],
  ["usr_kyle", 20, "hourly"],
];

const DEMO_SOURCES = ["Website", "Google Local Services", "Angi", "Facebook", "Referral", "Repeat customer", "Yard sign", "Home show", "Phone call", "Email", "Office"];

// Board/demo job -> [lead source, service type]
const JOB_TAGS: Record<string, [string, string]> = {
  job_sample_garage: ["Website", "Garage floor"],
  job_sample_patio: ["Angi", "Patio / porch"],
  job_board_1: ["Angi", "Garage floor"],
  job_board_2: ["Google Local Services", "Garage floor"],
  job_board_3: ["Website", "Patio / porch"],
  job_board_4: ["Facebook", "Commercial / shop"],
  job_board_5: ["Angi", "Garage floor"],
  job_board_6: ["Website", "Pool deck"],
  job_board_7: ["Google Local Services", "Garage floor"],
  job_board_8: ["Facebook", "Repair"],
  job_demo_1: ["Website", "Garage floor"],
  job_demo_2: ["Referral", "Patio / porch"],
  job_demo_3: ["Yard sign", "Patio / porch"],
  job_demo_4: ["Google Local Services", "Garage floor"],
  job_demo_5: ["Repeat customer", "Commercial / shop"],
  job_demo_6: ["Facebook", "Pool deck"],
  job_demo_7: ["Angi", "Garage floor"],
  job_demo_8: ["Referral", "Commercial / shop"],
  job_hist_1: ["Website", "Garage floor"],
  job_hist_2: ["Angi", "Patio / porch"],
  job_hist_3: ["Referral", "Commercial / shop"],
  job_hist_4: ["Google Local Services", "Garage floor"],
  job_hist_5: ["Yard sign", "Patio / porch"],
  job_hist_6: ["Facebook", "Garage floor"],
  job_hist_7: ["Home show", "Pool deck"],
  job_hist_8: ["Website", "Garage floor"],
};

const ESTIMATORS = ["usr_rick", "usr_adam", "usr_dawn"];
const CUSTOMERS = ["cus_demo_1", "cus_demo_2", "cus_demo_3", "cus_demo_4", "cus_riley", "cus_morgan", "cus_avery", "cus_quinn", "cus_reese", "cus_parker"];

function localAt(dayKey: string, hour: number, minute = 0): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return zonedTimeToUtc({ year: y, month: m, day: d, hour, minute, second: 0 }, TZ).toISOString();
}

function addDays(dayKey: string, days: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function weekdayOf(dayKey: string): number {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function seedDemoTimeReports(db: DB, now: Date): void {
  const company = IDS.company;
  const stamp = now.toISOString();

  /* the techs who clock time on the board jobs are on the Gulf Breeze crew, so they see those jobs on the time clock */
  for (const userId of ["usr_justin", "usr_dillon", "usr_daydrian"]) run(db, `INSERT OR IGNORE INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, userId);

  /* pay rates (owner-only in the app) */
  for (const [userId, rate, payType] of RATES) run(db, `UPDATE users SET hourly_rate = ?, pay_type = ? WHERE id = ? AND company_id = ?`, rate, payType, userId, company);

  /* lead sources: one clean list, old sample names folded in */
  ensureLeadSetup(db, company);
  for (const name of DEMO_SOURCES) rememberSource(db, company, name);
  const renames: [string, string][] = [
    ["Google LSA", "Google Local Services"],
    ["Website form (demo)", "Website"],
    ["Website chat (demo)", "Website"],
    ["Facebook DM (demo)", "Facebook"],
    ["Missed call (demo)", "Phone call"],
    ["Email inquiry (demo)", "Email"],
  ];
  for (const [from, to] of renames) {
    run(db, `UPDATE leads SET source = ? WHERE company_id = ? AND source = ?`, to, company, from);
    run(db, `UPDATE estimates SET lead_source = ? WHERE company_id = ? AND lead_source = ?`, to, company, from);
    run(db, `UPDATE jobs SET lead_source = ? WHERE company_id = ? AND lead_source = ?`, to, company, from);
    run(db, `DELETE FROM lead_sources WHERE company_id = ? AND name = ?`, company, from);
  }
  run(db, `UPDATE lead_sources SET archived = 1 WHERE company_id = ? AND name IN ('GoHighLevel', 'Webhook')`, company);
  DEMO_SOURCES.forEach((name, index) => run(db, `UPDATE lead_sources SET position = ? WHERE company_id = ? AND name = ?`, index + 1, company, name));

  for (const [jobId, [source, type]] of Object.entries(JOB_TAGS)) {
    run(db, `UPDATE jobs SET lead_source = COALESCE(lead_source, ?), service_type = COALESCE(service_type, ?) WHERE id = ? AND company_id = ?`, source, type, jobId, company);
  }
  // Estimates with no real source get the job's (or Website).
  run(db, `UPDATE estimates SET lead_source = 'Website' WHERE company_id = ? AND (lead_source IS NULL OR lead_source = '')`, company);
  // Board estimates that are won should point at a job for the conversion numbers.
  run(db, `UPDATE estimates SET job_id = 'job_board_8' WHERE id = 'est_board_8' AND job_id IS NULL`);
  run(db, `UPDATE estimates SET job_id = 'job_board_7', status = 'customer_approved' WHERE id = 'est_board_7' AND job_id IS NULL`);
  run(db, `UPDATE estimates SET status = 'awaiting_approval' WHERE id IN ('est_board_5', 'est_board_6') AND company_id = ?`, company);
  // Sent a few days ago so the follow-up drafts (HCP gap 6) show up in the demo Follow-ups queue.
  run(db, `UPDATE estimates SET sent_at = COALESCE(sent_at, ?) WHERE id IN ('est_board_5', 'est_board_6') AND company_id = ?`, new Date(now.getTime() - 3.5 * 86_400_000).toISOString(), company);

  /* spread this month's sample leads/estimates/jobs over the last few weeks (they were all "today") */
  const spread = (table: string, ids: string[], step: number) =>
    ids.forEach((rowId, index) => {
      const at = new Date(now.getTime() - (index + 1) * step * 86_400_000).toISOString();
      run(db, `UPDATE ${table} SET created_at = ? WHERE id = ? AND company_id = ? AND created_at >= ?`, at, rowId, company, new Date(now.getTime() - 3_600_000 * 6).toISOString());
    });
  spread("leads", many<{ id: string }>(db, `SELECT id FROM leads WHERE company_id = ? AND number LIKE 'LD-11%' ORDER BY number`, company).map((row) => row.id), 2);
  spread("estimates", many<{ id: string }>(db, `SELECT id FROM estimates WHERE company_id = ? AND number LIKE 'EST-11%' ORDER BY number`, company).map((row) => row.id), 2);
  spread("jobs", ["job_board_7", "job_board_6", "job_board_5", "job_board_8", "job_board_1", "job_board_2", "job_board_3", "job_board_4"], 2);

  /* six months of fake leads + estimates: every history job has a won estimate and a lead */
  const hist = many<{ id: string; number: string; customer_id: string; created_at: string; monetary_value: number; lead_source: string | null }>(
    db,
    `SELECT id, number, customer_id, created_at, monetary_value, lead_source FROM jobs WHERE company_id = ? AND id LIKE 'job_hist_%' ORDER BY id`,
    company,
  );
  let n = 0;
  const addLead = (key: string, source: string, status: string, createdAt: string, customerId: string) => {
    run(
      db,
      `INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, email, source, notes, status, value, archived, created_at, updated_at, last_activity_at)
       VALUES (?, ?, ?, ?, ?, 'Sample', NULL, NULL, ?, 'Sample lead (demo history). Not a real person.', ?, 0, 0, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      `lead_hist_${key}`,
      company,
      `LD-08${String(n).padStart(2, "0")}`,
      customerId,
      ["Alex", "Blake", "Cameron", "Dakota", "Emerson", "Finley", "Harper", "Jesse", "Kendall", "Logan", "Marley", "Noel", "Peyton", "Rowan", "Sawyer", "Tatum"][n % 16],
      source,
      status,
      createdAt,
      createdAt,
      createdAt,
    );
  };
  const addEstimate = (key: string, number: string, customerId: string, assignee: string, source: string, createdAt: string, status: string, stage: string, jobId: string | null, total: number) => {
    const estimateId = `est_hist_${key}`;
    run(
      db,
      `INSERT INTO estimates (id, company_id, number, customer_id, status, assignee_user_id, expiration_date, customer_can_approve, layout, summary, lead_source, pipeline_stage,
         tax_rate, discount_amount, deposit_amount, public_token, job_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '2027-12-31', 'one', 'simple', 'Sample estimate (demo history). Not a real customer.', ?, ?, 0, 0, 0, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      estimateId,
      company,
      number,
      customerId,
      status,
      assignee,
      source,
      stage,
      `pubhist${key}`,
      jobId,
      createdAt,
      createdAt,
    );
    run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, 1, 'Option #1', 'Sample coating') ON CONFLICT(id) DO NOTHING`, `opt_${estimateId}`, estimateId);
    run(db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES (?, ?, 1, 'service', 'Garage floor coating', 1, ?, 0) ON CONFLICT(id) DO NOTHING`, `line_${estimateId}`, `opt_${estimateId}`, total);
  };
  hist.forEach((job, index) => {
    const source = job.lead_source ?? "Website";
    const estAt = new Date(Date.parse(job.created_at) - 8 * 86_400_000).toISOString();
    const leadAt = new Date(Date.parse(estAt) - 2 * 86_400_000).toISOString();
    n += 1;
    addLead(`w${index}`, source, "Won", leadAt, job.customer_id);
    addEstimate(`w${index}`, `EST-09${String(index + 1).padStart(2, "0")}`, job.customer_id, ESTIMATORS[index % 3], source, estAt, "customer_approved", "Won Job", job.id, Number(job.monetary_value));
  });
  // Estimates that didn't close, and leads that never became estimates.
  const LOST: [number, string, string, string][] = [
    // days ago, source, estimator, stage
    [150, "Angi", "usr_adam", "Lost"],
    [138, "Facebook", "usr_dawn", "Lost"],
    [126, "Website", "usr_rick", "Lost"],
    [110, "Angi", "usr_adam", "Lost"],
    [96, "Google Local Services", "usr_rick", "Lost"],
    [84, "Facebook", "usr_adam", "Lost"],
    [70, "Angi", "usr_dawn", "Lost"],
    [58, "Website", "usr_adam", "Lost"],
    [44, "Home show", "usr_rick", "Lost"],
    [30, "Facebook", "usr_dawn", "Sent"],
    [21, "Angi", "usr_adam", "Awaiting approval"],
    [12, "Google Local Services", "usr_rick", "Sent"],
  ];
  LOST.forEach(([daysAgo, source, estimator, stage], index) => {
    const at = new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
    n += 1;
    addLead(`l${index}`, source, stage === "Lost" ? "Lost" : "Third Contact", new Date(Date.parse(at) - 86_400_000).toISOString(), CUSTOMERS[index % CUSTOMERS.length]);
    addEstimate(`l${index}`, `EST-08${String(index + 1).padStart(2, "0")}`, CUSTOMERS[index % CUSTOMERS.length], estimator, source, at, stage === "Lost" ? "scheduled" : "awaiting_approval", stage, null, 1800 + index * 350);
  });
  const COLD: [number, string][] = [
    [160, "Facebook"], [145, "Angi"], [132, "Facebook"], [118, "Angi"], [104, "Facebook"], [91, "Yard sign"], [77, "Angi"],
    [66, "Facebook"], [52, "Angi"], [40, "Website"], [27, "Facebook"], [15, "Angi"], [9, "Facebook"], [4, "Google Local Services"],
  ];
  COLD.forEach(([daysAgo, source], index) => {
    n += 1;
    addLead(`c${index}`, source, daysAgo > 20 ? "Lost" : "First Contact", new Date(now.getTime() - daysAgo * 86_400_000).toISOString(), CUSTOMERS[(index + 3) % CUSTOMERS.length]);
  });

  /* time clock: last 3 weeks + this week, Central time, 7:00–3:30 with a 30 min lunch */
  if (one(db, `SELECT id FROM time_shifts WHERE id = 'shf_demo_0001'`)) return;
  const today = dateKeyInZone(now, TZ);
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const completedOn = (jobId: string) => {
    const row = one<{ completed_at: string | null }>(db, `SELECT completed_at FROM jobs WHERE id = ?`, jobId);
    return row?.completed_at ? dateKeyInZone(new Date(row.completed_at), TZ) : null;
  };
  let seq = 0;
  const shift = (userId: string, day: string, jobId: string | null, opts: { start?: [number, number]; end?: [number, number] | null; lunch?: number; status: "open" | "closed" | "approved"; gps?: boolean; origin?: string; note?: string }) => {
    seq += 1;
    const shiftId = `shf_demo_${String(seq).padStart(4, "0")}`;
    const [sh, sm] = opts.start ?? [7, 0];
    const clockIn = localAt(day, sh, sm);
    const clockOut = opts.end === null ? null : localAt(day, (opts.end ?? [15, 30])[0], (opts.end ?? [15, 30])[1]);
    if (Date.parse(clockIn) > now.getTime() || (clockOut && Date.parse(clockOut) > now.getTime() && opts.status !== "open")) return;
    // One entry per person per day in the sample data.
    if (one(db, `SELECT id FROM time_shifts WHERE user_id = ? AND clock_in >= ? AND clock_in < ?`, userId, localAt(day, 0), localAt(addDays(day, 1), 0))) return;
    const rate = RATES.find(([id]) => id === userId)?.[1] ?? null;
    const approver = userId === "usr_dawn" ? "usr_rick" : "usr_dawn";
    const lat = 30.357 + (seq % 7) * 0.004;
    const lng = -87.164 - (seq % 5) * 0.006;
    run(
      db,
      `INSERT INTO time_shifts (id, company_id, user_id, job_id, clock_in, clock_out, in_lat, in_lng, in_accuracy, out_lat, out_lng, out_accuracy, note, origin, status, hourly_rate, approved_by, approved_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      shiftId,
      company,
      userId,
      jobId,
      clockIn,
      clockOut,
      opts.gps === false ? null : lat,
      opts.gps === false ? null : lng,
      opts.gps === false ? null : 12,
      clockOut && opts.gps !== false ? lat + 0.0003 : null,
      clockOut && opts.gps !== false ? lng - 0.0002 : null,
      clockOut && opts.gps !== false ? 15 : null,
      opts.note ?? null,
      opts.origin ?? "clock",
      opts.status,
      opts.status === "approved" ? rate : null,
      opts.status === "approved" ? approver : null,
      opts.status === "approved" ? clockOut : null,
      clockIn,
      clockOut ?? clockIn,
    );
    const lunch = opts.lunch ?? 30;
    const breakStart = localAt(day, 11, 30);
    const breakEnd = new Date(Date.parse(breakStart) + lunch * 60_000).toISOString();
    if (lunch > 0 && Date.parse(breakEnd) < now.getTime() && (!clockOut || clockOut > breakEnd)) {
      run(db, `INSERT INTO time_breaks (id, shift_id, started_at, ended_at, paid) VALUES (?, ?, ?, ?, 0) ON CONFLICT(id) DO NOTHING`, `brk_${shiftId}`, shiftId, breakStart, breakEnd);
    }
    run(db, `INSERT INTO time_audit (id, company_id, shift_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, 'clock_in', 'Sample time entry (demo)', ?)`, `tau_${shiftId}`, company, shiftId, userId, clockIn);
    if (opts.status === "approved") run(db, `INSERT INTO time_audit (id, company_id, shift_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, 'approved', NULL, ?)`, `taua_${shiftId}`, company, shiftId, approver, clockOut);
    return shiftId;
  };

  // Completed jobs: the crew's approved hours become the job's labor cost.
  const jobDays: [string, string[]][] = [
    ["job_board_7", ["usr_adam", "usr_justin"]],
    ["job_board_6", ["usr_adam", "usr_justin", "usr_daydrian"]],
    ["job_board_5", ["usr_justin", "usr_dillon"]],
  ];
  for (const [jobId, crew] of jobDays) {
    const done = completedOn(jobId);
    if (!done) continue;
    for (const day of [addDays(done, -1), done]) for (const userId of crew) shift(userId, day, jobId, { status: "approved" });
  }
  // Earlier weeks: shop time and office time, approved.
  for (let week = 1; week <= 3; week += 1) {
    const start = addDays(monday, -7 * week);
    for (let d = 0; d < 5; d += 1) {
      const day = addDays(start, d);
      shift("usr_dillon", day, null, { status: "approved", note: "Shop and prep" });
      shift("usr_dawn", day, null, { start: [8, 0], end: [16, 30], status: "approved", gps: false });
      if (d % 2 === 0) shift("usr_thomas", day, null, { start: [7, 30], end: [12, 0], lunch: 0, status: "approved", note: "Warehouse" });
    }
  }
  // This week: finished days wait for approval; today is live.
  for (let d = 0; d < 5; d += 1) {
    const day = addDays(monday, d);
    if (day > today) break;
    const isToday = day === today;
    const crewJob = d % 2 === 0 ? "job_board_4" : "job_board_2";
    if (isToday) {
      shift("usr_justin", day, "job_board_4", { start: [7, 2], end: null, status: "open" });
      shift("usr_adam", day, "job_board_2", { start: [6, 55], end: null, status: "open" });
      continue;
    }
    shift("usr_adam", day, crewJob, { start: [6, 55], status: "closed" });
    shift("usr_justin", day, crewJob, { start: [7, 2], end: [15, 41], status: "closed" });
    if (d !== 3) shift("usr_dillon", day, "job_board_4", { start: [7, 10], status: "closed" });
    else shift("usr_dillon", day, "job_board_4", { start: [7, 5], end: [22, 50], status: "closed", note: "Forgot to clock out" });
    shift("usr_daydrian", day, d < 2 ? null : "job_board_4", { start: [7, 15], end: [15, 0], status: "closed" });
    shift("usr_dawn", day, null, { start: [8, 0], end: [16, 30], status: "closed", gps: false });
  }

  // Change requests waiting on a manager.
  const forgot = one<{ id: string; clock_in: string }>(db, `SELECT id, clock_in FROM time_shifts WHERE user_id = 'usr_dillon' AND note = 'Forgot to clock out' LIMIT 1`);
  if (forgot) {
    const day = dateKeyInZone(new Date(forgot.clock_in), TZ);
    run(
      db,
      `INSERT INTO time_edit_requests (id, company_id, shift_id, user_id, requested_by, kind, proposed_clock_out, reason, status, created_at)
       VALUES ('ter_demo_1', ?, ?, 'usr_dillon', 'usr_dillon', 'change', ?, 'Forgot to clock out. I left the job at 3:30.', 'pending', ?) ON CONFLICT(id) DO NOTHING`,
      company,
      forgot.id,
      localAt(day, 15, 30),
      stamp,
    );
  }
  const lastFriday = addDays(monday, -3);
  run(
    db,
    `INSERT INTO time_edit_requests (id, company_id, shift_id, user_id, requested_by, kind, proposed_clock_in, proposed_clock_out, proposed_job_id, proposed_break_minutes, reason, status, created_at)
     VALUES ('ter_demo_2', ?, NULL, 'usr_keith', 'usr_keith', 'add', ?, ?, NULL, 0, 'Phone died. I picked up material at the supplier 7–11.', 'pending', ?) ON CONFLICT(id) DO NOTHING`,
    company,
    localAt(lastFriday, 7, 0),
    localAt(lastFriday, 11, 0),
    stamp,
  );
}
