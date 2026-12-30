import assert from "node:assert/strict";
import test from "node:test";
import { many as manyRaw, one as oneRaw, run } from "../src/db";
import type { DB, SqlValue } from "../src/db";

const plain = <T>(row: T): T => (row && typeof row === "object" ? ({ ...row } as T) : row);
const many = <T>(db: DB, sql: string, ...params: SqlValue[]): T[] => manyRaw<T>(db, sql, ...params).map(plain);
const one = <T>(db: DB, sql: string, ...params: SqlValue[]): T | undefined => { const row = oneRaw<T>(db, sql, ...params); return row ? plain(row) : row; };
import { DAWN_EMAIL, IDS } from "../src/seed";
import { ensureNotifications } from "../src/seedOffice";
import { reminderDue, runAppointmentReminders } from "../src/services/appointmentReminders";
import { LEGACY_OMW_TEXT } from "../src/services/office";
import { auth, createAssignedJob, createContext, login } from "./helpers";

const CHICAGO = "America/Chicago";

function deps(ctx: ReturnType<typeof createContext>) {
  return { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" };
}

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${text}`);
  return JSON.parse(text) as T;
}

/** Estimate visit Wed Nov 4, 2026 9:00–10:00 AM Central, assigned to Adam (crew lead / estimator). */
async function scheduledEstimate(ctx: ReturnType<typeof createContext>, token: string, extra?: Record<string, unknown>) {
  const created = await json<{ estimate: { id: string; customer: { id: string } } }>(
    await ctx.app.request("/estimates", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        firstName: "Morgan",
        lastName: "Hale",
        phone: "(850) 555-0123",
        email: "morgan@example.com",
        address1: "42 Bayview Ln",
        city: "Pensacola",
        state: "FL",
        postalCode: "32507",
        summary: "Garage",
        scheduledStart: "2026-11-04T15:00:00.000Z",
        scheduledEnd: "2026-11-04T16:00:00.000Z",
        assigneeUserId: IDS.adam,
        ...extra,
      }),
    }),
  );
  // Office-created customers have no GoHighLevel contact yet; give the test one so the text path runs.
  run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_morgan' WHERE id = ?`, created.estimate.customer.id);
  return created.estimate;
}

test("timing rule: day before from the send time until 8 PM; morning-of only until the job starts", () => {
  const start = new Date("2026-11-04T14:00:00.000Z"); // 8:00 AM CST
  const base = { start, timeZone: CHICAGO, quietStartHour: 7, quietEndHour: 20 };
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-02T23:00:00.000Z"), daysBefore: 1, sendLocalTime: "17:00" }), "not_today");
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-03T22:59:00.000Z"), daysBefore: 1, sendLocalTime: "17:00" }), "waiting");
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-03T23:00:00.000Z"), daysBefore: 1, sendLocalTime: "17:00" }), "due");
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-04T02:30:00.000Z"), daysBefore: 1, sendLocalTime: "17:00" }), "missed"); // 8:30 PM
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-04T12:59:00.000Z"), daysBefore: 0, sendLocalTime: "07:00" }), "waiting");
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-04T13:00:00.000Z"), daysBefore: 0, sendLocalTime: "07:00" }), "due");
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-04T14:00:00.000Z"), daysBefore: 0, sendLocalTime: "07:00" }), "missed");
  // A send time set before quiet hours end waits for 7 AM.
  assert.equal(reminderDue({ ...base, now: new Date("2026-11-04T12:00:00.000Z"), daysBefore: 0, sendLocalTime: "06:00" }), "waiting");
});

test("estimate day-before reminder texts once at 5 PM with company, date, window, address and phone", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = await scheduledEstimate(ctx, dawn.token);
  ctx.ghl.messages.length = 0;

  ctx.now.value = new Date("2026-11-03T22:59:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 0);
  ctx.now.value = new Date("2026-11-03T23:00:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 1);
  assert.equal(
    ctx.ghl.messages.at(-1)?.message,
    "Hi Morgan, reminder from Fortress Floor Coatings: your estimate is tomorrow, Wednesday, Nov 4, between 9:00 AM and 10:00 AM, at 42 Bayview Ln, Pensacola, FL 32507. Questions? Call (850) 860-1181.\n\nFortress Floor Coatings: Reply STOP to opt out, HELP for help. Msg & data rates may apply.",
  );
  assert.equal(ctx.ghl.messages.at(-1)?.contactId, "contact_morgan");
  assert.doesNotMatch(ctx.ghl.messages.at(-1)?.message ?? "", /\$/);
  ctx.now.value = new Date("2026-11-03T23:30:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 0, "no duplicate");
  const rows = many<{ status: string; channel: string }>(ctx.db, `SELECT status, channel FROM appointment_reminders WHERE ref_id = ?`, estimate.id);
  assert.deepEqual(rows, [{ status: "sent", channel: "text" }], "email reminders start off");
  const outbox = many<{ channel: string; status: string }>(ctx.db, `SELECT channel, status FROM outbox_messages WHERE estimate_id = ?`, estimate.id);
  assert.deepEqual(outbox, [{ channel: "text", status: "sent" }]);

  // Office overview lists it as sent; nothing planned for it any more.
  const overview = await json<{ recent: { label: string; status: string }[]; upcoming: { refId: string }[]; settings: { key: string; sendLocalTime: string }[] }>(
    await ctx.app.request("/settings/reminders", { headers: auth(dawn.token) }),
  );
  assert.equal(overview.recent[0]?.label, "Estimate, day before");
  assert.equal(overview.upcoming.some((item) => item.refId === estimate.id), false);
  assert.deepEqual(overview.settings.map((item) => `${item.key}@${item.sendLocalTime}`), ["estimate_reminder@17:00", "job_reminder@17:00", "job_day_of@07:00"]);
  // Rescheduling to another day makes a new reminder for the new day.
  run(ctx.db, `UPDATE estimates SET scheduled_start = '2026-11-06T15:00:00.000Z', scheduled_end = NULL WHERE id = ?`, estimate.id);
  ctx.now.value = new Date("2026-11-05T23:05:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 1);
  assert.match(ctx.ghl.messages.at(-1)?.message ?? "", /tomorrow, Friday, Nov 6, at 9:00 AM, at 42 Bayview Ln/);
});

test("job: day-before at 5 PM and morning-of at 7 AM, each once; nothing after the job starts", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  const { jobId } = await createAssignedJob(ctx); // Wed Nov 4, 8 AM–12 PM CST
  ctx.ghl.messages.length = 0;
  ctx.now.value = new Date("2026-11-03T23:01:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 1);
  assert.match(ctx.ghl.messages.at(-1)?.message ?? "", /your job is tomorrow, Wednesday, Nov 4, between 8:00 AM and 12:00 PM, at 18 Palmetto Drive/);
  ctx.now.value = new Date("2026-11-04T12:59:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 0);
  ctx.now.value = new Date("2026-11-04T13:00:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 1);
  assert.equal(
    ctx.ghl.messages.at(-1)?.message,
    "Hi Sam, reminder from Fortress Floor Coatings: your job is today, Wednesday, Nov 4, between 8:00 AM and 12:00 PM, at 18 Palmetto Drive, Gulf Breeze, FL 32563. Questions? Call (850) 860-1181.\n\nReply STOP to opt out",
  );
  ctx.now.value = new Date("2026-11-04T13:10:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 0);
  assert.equal(ctx.ghl.messages.length, 2);
  const keys = many<{ template_key: string }>(ctx.db, `SELECT template_key FROM messages WHERE job_id = ? AND automated = 1 ORDER BY created_at`, jobId).map((row) => row.template_key);
  assert.deepEqual(keys.filter((key) => key !== "job_scheduled"), ["job_reminder", "job_day_of"]);
});

test("send times are settings; bad times are refused; turning a reminder off stops it", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const bad = await ctx.app.request("/settings/notifications/estimate_reminder/text", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ config: { sendLocalTime: "25:00" } }) });
  assert.equal(bad.status, 400);
  const ok = await ctx.app.request("/settings/notifications/estimate_reminder/text", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ config: { sendLocalTime: "18:30" } }) });
  assert.equal(ok.status, 200);
  const saved = JSON.parse(one<{ config_json: string }>(ctx.db, `SELECT config_json FROM notification_settings WHERE company_id = ? AND key = 'estimate_reminder' AND channel = 'text'`, IDS.company)!.config_json);
  assert.deepEqual(saved, { daysBefore: 1, sendLocalTime: "18:30" }, "other config keys are kept");
  await scheduledEstimate(ctx, dawn.token);
  ctx.ghl.messages.length = 0;
  ctx.now.value = new Date("2026-11-04T00:29:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 0);
  ctx.now.value = new Date("2026-11-04T00:30:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 1);

  const ctx2 = createContext();
  ensureNotifications(ctx2.db, IDS.company);
  const dawn2 = await login(ctx2.app, DAWN_EMAIL);
  await ctx2.app.request("/settings/notifications/estimate_reminder/text", { method: "PATCH", headers: auth(dawn2.token), body: JSON.stringify({ enabled: false }) });
  await scheduledEstimate(ctx2, dawn2.token);
  ctx2.ghl.messages.length = 0;
  ctx2.now.value = new Date("2026-11-03T23:00:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx2), IDS.company)).sent, 0);
  assert.equal(ctx2.ghl.messages.length, 0);
});

test("missed windows, opt-outs and email reminders are logged, never texted", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = await scheduledEstimate(ctx, dawn.token);
  ctx.ghl.messages.length = 0;
  // 8:30 PM the night before (after the text window): logged as skipped, not texted.
  ctx.now.value = new Date("2026-11-04T02:30:00.000Z");
  const missed = await runAppointmentReminders(deps(ctx), IDS.company);
  assert.equal(missed.sent, 0);
  assert.equal(ctx.ghl.messages.length, 0);
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM appointment_reminders WHERE ref_id = ?`, estimate.id)?.status, "skipped");

  const ctx2 = createContext();
  ensureNotifications(ctx2.db, IDS.company);
  const dawn2 = await login(ctx2.app, DAWN_EMAIL);
  const e2 = await scheduledEstimate(ctx2, dawn2.token);
  run(ctx2.db, `UPDATE customers SET sms_opted_out = 1 WHERE id = ?`, e2.customer.id);
  await ctx2.app.request("/settings/notifications/estimate_reminder/email", { method: "PATCH", headers: auth(dawn2.token), body: JSON.stringify({ enabled: true }) });
  ctx2.ghl.messages.length = 0;
  ctx2.now.value = new Date("2026-11-03T23:00:00.000Z");
  await runAppointmentReminders(deps(ctx2), IDS.company);
  assert.equal(ctx2.ghl.messages.length, 0);
  const rows = many<{ channel: string; status: string }>(ctx2.db, `SELECT channel, status FROM appointment_reminders WHERE ref_id = ? ORDER BY channel`, e2.id);
  // Outbound is off in tests (GHL_ALLOW_OUTBOUND unset), so the email is recorded in the Outbox as blocked.
  assert.deepEqual(rows, [{ channel: "email", status: "blocked" }, { channel: "text", status: "blocked" }]);
  const email = one<{ subject: string; to_address: string }>(ctx2.db, `SELECT subject, to_address FROM outbox_messages WHERE estimate_id = ? AND channel = 'email'`, e2.id)!;
  assert.deepEqual(email, { subject: "Reminder: your estimate with Fortress Floor Coatings is tomorrow", to_address: "morgan@example.com" });
});

test("On my way: estimator confirms, customer gets their first name, time is logged; others are refused", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = await scheduledEstimate(ctx, dawn.token);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const justin = await login(ctx.app, "concrete0079@gmail.com");
  ctx.now.value = new Date("2026-11-04T14:40:00.000Z");

  const preview = await json<{ onMyWay: { body: string; lastSentAt: string | null; to: string } }>(await ctx.app.request(`/estimates/${estimate.id}/on-my-way`, { headers: auth(adam.token) }));
  const adamFirst = (one<{ name: string }>(ctx.db, `SELECT name FROM users WHERE id = ?`, IDS.adam)!.name).split(" ")[0];
  assert.equal(
    preview.onMyWay.body,
    `Hi Morgan, ${adamFirst} from Fortress Floor Coatings is on the way for your estimate at 42 Bayview Ln, Pensacola, FL 32507. Questions? Call (850) 860-1181.\n\nReply STOP to opt out`,
  );
  assert.equal(preview.onMyWay.lastSentAt, null);
  ctx.ghl.messages.length = 0;
  const unconfirmed = await ctx.app.request(`/estimates/${estimate.id}/on-my-way`, { method: "POST", headers: auth(adam.token), body: "{}" });
  assert.equal(unconfirmed.status, 400);
  assert.equal(ctx.ghl.messages.length, 0);
  const notAssigned = await ctx.app.request(`/estimates/${estimate.id}/on-my-way`, { method: "POST", headers: auth(justin.token), body: JSON.stringify({ confirm: true }) });
  assert.equal(notAssigned.status, 403);
  const sent = await ctx.app.request(`/estimates/${estimate.id}/on-my-way`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ confirm: true }) });
  assert.equal(sent.status, 201);
  assert.equal(ctx.ghl.messages.length, 1);
  assert.equal(
    ctx.ghl.messages[0]?.message,
    `Hi Morgan, ${adamFirst} from Fortress Floor Coatings is on the way for your estimate at 42 Bayview Ln, Pensacola, FL 32507. Questions? Call (850) 860-1181.\n\nFortress Floor Coatings: Reply STOP to opt out, HELP for help. Msg & data rates may apply.`,
  );
  const row = one<{ on_my_way_at: string; on_my_way_by: string; status: string }>(ctx.db, `SELECT on_my_way_at, on_my_way_by, status FROM estimates WHERE id = ?`, estimate.id)!;
  assert.deepEqual(row, { on_my_way_at: "2026-11-04T14:40:00.000Z", on_my_way_by: IDS.adam, status: "on_my_way" });
  // The day-before reminder isn't sent for a visit that's already under way.
  ctx.now.value = new Date("2026-11-04T15:30:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 0);
});

test("On my way on a job: crew member's first name, marks en route, logs the time; opted-out customers are blocked", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  const { jobId } = await createAssignedJob(ctx);
  run(ctx.db, `INSERT INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, IDS.justin);
  const justin = await login(ctx.app, "concrete0079@gmail.com");
  const justinFirst = (one<{ name: string }>(ctx.db, `SELECT name FROM users WHERE id = ?`, IDS.justin)!.name).split(" ")[0];
  ctx.now.value = new Date("2026-11-04T13:45:00.000Z");
  ctx.ghl.messages.length = 0;
  const sent = await json<{ message: { status: string; body: string }; onMyWay: { lastSentAt: string; lastSentBy: string } }>(
    await ctx.app.request(`/jobs/${jobId}/on-my-way`, { method: "POST", headers: auth(justin.token), body: JSON.stringify({ confirm: true }) }),
  );
  assert.equal(sent.message.status, "sent");
  assert.equal(
    ctx.ghl.messages.at(-1)?.message,
    `Hi Sam, ${justinFirst} from Fortress Floor Coatings is on the way for your job at 18 Palmetto Drive, Gulf Breeze, FL 32563. Questions? Call (850) 860-1181.\n\nReply STOP to opt out`,
  );
  assert.equal(sent.onMyWay.lastSentAt, "2026-11-04T13:45:00.000Z");
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM jobs WHERE id = ?`, jobId)?.status, "en_route");
  // The morning-of reminder doesn't go once the crew is en route.
  ctx.now.value = new Date("2026-11-04T13:50:00.000Z");
  assert.equal((await runAppointmentReminders(deps(ctx), IDS.company)).sent, 0);

  run(ctx.db, `UPDATE customers SET sms_opted_out = 1 WHERE ghl_contact_id = 'contact_sam'`);
  const blocked = await ctx.app.request(`/jobs/${jobId}/on-my-way`, { method: "POST", headers: auth(justin.token), body: JSON.stringify({ confirm: true }) });
  assert.equal(blocked.status, 409);
  assert.equal(ctx.ghl.messages.length, 1);
});

test("older unedited On my way and reminder wording is upgraded; edited wording is kept", () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  run(ctx.db, `UPDATE notification_settings SET body = ? WHERE company_id = ? AND key IN ('job_omw', 'estimate_omw')`, LEGACY_OMW_TEXT, IDS.company);
  run(ctx.db, `UPDATE notification_settings SET body = 'Our own words' WHERE company_id = ? AND key = 'job_reminder' AND channel = 'text'`, IDS.company);
  ensureNotifications(ctx.db, IDS.company);
  const body = (key: string) => one<{ body: string }>(ctx.db, `SELECT body FROM notification_settings WHERE company_id = ? AND key = ? AND channel = 'text'`, IDS.company, key)!.body;
  assert.match(body("job_omw"), /is on the way for your job/);
  assert.match(body("estimate_omw"), /is on the way for your estimate/);
  assert.equal(body("job_reminder"), "Our own words");
});

test("On my way: the sender can edit the text; edited, empty, too long and unedited bodies", async () => {
  const ctx = createContext();
  ensureNotifications(ctx.db, IDS.company);
  const { jobId } = await createAssignedJob(ctx);
  run(ctx.db, `INSERT INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, IDS.justin);
  const justin = await login(ctx.app, "concrete0079@gmail.com");
  ctx.now.value = new Date("2026-11-04T13:45:00.000Z");
  const preview = await json<{ onMyWay: { body: string; draft: string; footer: string; maxLength: number } }>(await ctx.app.request(`/jobs/${jobId}/on-my-way`, { headers: auth(justin.token) }));
  assert.equal(preview.onMyWay.body, `${preview.onMyWay.draft}\n\n${preview.onMyWay.footer}`, "draft is the suggested text without the opt-out line");
  ctx.ghl.messages.length = 0;
  const post = (body: unknown) => ctx.app.request(`/jobs/${jobId}/on-my-way`, { method: "POST", headers: auth(justin.token), body: JSON.stringify(body) });

  // Empty, whitespace-only, opt-out-line-only and too long are refused; nothing goes out.
  for (const body of ["", "   \n ", preview.onMyWay.footer, "x".repeat(preview.onMyWay.maxLength + 1)]) {
    assert.equal((await post({ confirm: true, body })).status, 400, JSON.stringify(body).slice(0, 30));
  }
  assert.equal((await post({ confirm: true, body: 42 })).status, 400);
  assert.equal(ctx.ghl.messages.length, 0);

  // Edited text: trimmed, sent to the job's customer only (a "to" in the request is ignored), opt-out line added once.
  const edited = "  Hi Sam, Justin here. Running about 15 minutes late, see you soon!  ";
  const sent = await post({ confirm: true, body: edited, to: "+15555550123" });
  assert.equal(sent.status, 201);
  assert.equal(ctx.ghl.messages.length, 1);
  assert.equal(ctx.ghl.messages[0]?.message, `${edited.trim()}\n\n${preview.onMyWay.footer}`);
  assert.ok(!JSON.stringify(ctx.ghl.messages[0]).includes("+15555550123"));

  // Unedited default (the phone sends the draft back as-is) matches the suggested text exactly.
  const ctx2 = createContext();
  ensureNotifications(ctx2.db, IDS.company);
  const second = await createAssignedJob(ctx2);
  run(ctx2.db, `INSERT INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, IDS.justin);
  const justin2 = await login(ctx2.app, "concrete0079@gmail.com");
  ctx2.now.value = new Date("2026-11-04T13:45:00.000Z");
  const p2 = await json<{ onMyWay: { body: string; draft: string } }>(await ctx2.app.request(`/jobs/${second.jobId}/on-my-way`, { headers: auth(justin2.token) }));
  ctx2.ghl.messages.length = 0;
  assert.equal((await ctx2.app.request(`/jobs/${second.jobId}/on-my-way`, { method: "POST", headers: auth(justin2.token), body: JSON.stringify({ confirm: true, body: p2.onMyWay.draft }) })).status, 201);
  assert.equal(ctx2.ghl.messages[0]?.message, p2.onMyWay.body);
});
