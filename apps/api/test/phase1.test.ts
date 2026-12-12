import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL, JOB_COMPLETE_TEXT, renderTemplate } from "@serviceprolink/shared";
import { one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { runScheduledMessaging } from "../src/services/reminders";
import { ensureNotifications } from "../src/seedOffice";
import { auth, createAssignedJob, createContext, fillChecklist, login, messageRows, postWebhook, scheduledPayload } from "./helpers";

const APPROVED =
  "Your new floor is finished! Allow 24 hours for light foot traffic, 24 hours for lightweight items and 48-72 hours for full use. Thanks for choosing Fortress Floor Coatings.";

test("webhook creates one job and a second delivery does not duplicate it", async () => {
  const ctx = createContext();
  const first = await postWebhook(ctx.app, scheduledPayload());
  assert.equal(first.status, 200);
  const created = (await first.json()) as { created: boolean; jobId: string; sms: string };
  assert.equal(created.created, true);
  assert.equal(created.sms, "sent");
  const count = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs WHERE ghl_opportunity_id = ?`, "opp_sam");
  assert.equal(count?.n, 1);
  const items = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM job_checklist_items WHERE job_id = ?`, created.jobId);
  assert.equal(items?.n, 10);

  const payload = scheduledPayload();
  const second = await postWebhook(ctx.app, payload);
  const again = (await second.json()) as { duplicate?: boolean };
  assert.equal(again.duplicate, true);

  const changed = await postWebhook(ctx.app, { ...payload, nonce: "office-saved-again" });
  const updated = (await changed.json()) as { created: boolean };
  assert.equal(updated.created, false);
  const still = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs WHERE ghl_opportunity_id = ?`, "opp_sam");
  assert.equal(still?.n, 1);
});

test("wrong secret and non-create stage do not create jobs", async () => {
  const ctx = createContext();
  const denied = await postWebhook(ctx.app, scheduledPayload(), "nope");
  assert.equal(denied.status, 401);
  const ignored = await postWebhook(ctx.app, scheduledPayload({ pipelineStageId: "some-other-stage", opportunity: { id: "opp_other", contactId: "c2", name: "Other" } }));
  assert.equal(ignored.status, 200);
  const body = (await ignored.json()) as { action: string };
  assert.equal(body.action, "ignored");
  const count = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs WHERE ghl_opportunity_id = 'opp_other'`);
  assert.equal(count?.n, 0);
});

test("starting and completing sync both records and send the approved text, not a review", async () => {
  assert.equal(renderTemplate(JOB_COMPLETE_TEXT, { company_name: "Fortress Floor Coatings" }), APPROVED);
  const ctx = createContext();
  const { jobId, dawnToken } = await createAssignedJob(ctx);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const started = await ctx.app.request(`/jobs/${jobId}/start`, { method: "POST", headers: auth(adam.token) });
  assert.equal(started.status, 200);
  const startBody = (await started.json()) as { sync: { stageSynced: boolean }; job: { status: string } };
  assert.equal(startBody.job.status, "in_progress");
  assert.equal(startBody.sync.stageSynced, true);
  assert.equal(ctx.ghl.opportunityWrites.at(-1)?.pipelineStageId, "stage_in_progress_test");
  assert.equal(ctx.ghl.opportunityWrites.at(-1)?.customFields.fieldAppJobId?.toString().startsWith("FT-"), true);
  assert.deepEqual(ctx.ghl.contactWrites.at(-1)?.customFields, ctx.ghl.opportunityWrites.at(-1)?.customFields);

  const blocked = await ctx.app.request(`/jobs/${jobId}/complete`, { method: "POST", headers: auth(adam.token), body: "{}" });
  assert.equal(blocked.status, 400);

  await fillChecklist(ctx.app, adam.token, jobId);
  const done = await ctx.app.request(`/jobs/${jobId}/complete`, { method: "POST", headers: auth(adam.token), body: "{}" });
  assert.equal(done.status, 200);
  const finished = ctx.ghl.opportunityWrites.at(-1);
  assert.equal(finished?.pipelineStageId, FORTRESS_GHL.jobCompletedStageId);
  assert.equal(finished?.customFields.jobStatus, "complete");
  assert.ok(finished?.customFields.jobPhotosLink);
  assert.equal(ctx.ghl.contactWrites.at(-1)?.customFields.jobCompletedAt != null, true);
  assert.deepEqual(ctx.ghl.tags.at(-1)?.tags, ["job-complete"]);
  const texts = ctx.ghl.messages.map((message) => message.message);
  assert.equal(texts.at(-1), `${APPROVED}\n\nReply STOP to opt out`);
  assert.equal(ctx.ghl.messages.every((message) => message.fromNumber === FORTRESS_GHL.smsFromNumber), true);
  assert.equal(texts.some((message) => /review/i.test(message)), false);
  assert.equal(ctx.ghl.calls.some((call) => /invoice|pipeline/i.test(call.op) && call.op !== "updateOpportunity" && call.op !== "getPipelines"), false);

  const justin = await login(ctx.app, "concrete0079@gmail.com");
  const hidden = await ctx.app.request(`/jobs/${jobId}`, { headers: auth(justin.token) });
  assert.equal(hidden.status, 404);
  const visible = await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) });
  const mine = (await visible.json()) as { jobs: { id: string }[] };
  assert.equal(mine.jobs.some((job) => job.id === jobId), true);
  const office = await ctx.app.request("/jobs", { headers: auth(dawnToken) });
  const all = (await office.json()) as { jobs: { id: string }[] };
  assert.equal(all.jobs.some((job) => job.id === jobId), true);
});

test("an unconfigured In Progress stage does not invent one", async () => {
  const ctx = createContext({ inProgressStageId: "" });
  const { jobId } = await createAssignedJob(ctx);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const started = await ctx.app.request(`/jobs/${jobId}/start`, { method: "POST", headers: auth(adam.token), body: "{}" });
  assert.equal(started.status, 200);
  const body = (await started.json()) as { sync: { stageSynced: boolean; warning?: string }; job: { status: string } };
  assert.equal(body.job.status, "in_progress");
  assert.equal(body.sync.stageSynced, false);
  assert.match(body.sync.warning ?? "", /not configured/i);
  assert.equal(ctx.ghl.opportunityWrites.at(-1)?.pipelineStageId, undefined);
  assert.equal(JSON.stringify(ctx.ghl.calls).includes("createStage"), false);
});

test("automated texts wait until 7 AM Chicago and day-before job reminders go at 5 PM", async () => {
  const ctx = createContext();
  ctx.now.value = new Date("2026-10-23T03:30:00.000Z");
  const created = await postWebhook(ctx.app, scheduledPayload({
    opportunity: { id: "opp_night", name: "Night job", contactId: "contact_night", pipelineId: FORTRESS_GHL.pipelineId, pipelineStageId: FORTRESS_GHL.jobScheduledStageId },
    contact: { id: "contact_night", firstName: "Night", lastName: "Owl", phone: "8505550199", address1: "1 Late St", city: "Gulf Breeze", state: "FL", postalCode: "32563" },
    appointment: { id: "appt_night", startTime: "2026-12-01T15:00:00.000Z", endTime: "2026-12-01T18:00:00.000Z" },
  }));
  const body = (await created.json()) as { jobId: string; sms: string };
  assert.equal(body.sms, "queued");
  assert.equal(ctx.ghl.messages.length, 0);
  ctx.now.value = new Date("2026-10-23T12:00:00.000Z");
  const released = await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" });
  assert.equal(released.released, 1);
  assert.match(ctx.ghl.messages[0]?.message ?? "", /Night/);
  assert.equal(ctx.ghl.messages[0]?.fromNumber, FORTRESS_GHL.smsFromNumber);

  ensureNotifications(ctx.db, IDS.company);
  const { jobId } = await createAssignedJob(ctx);
  ctx.ghl.messages.length = 0;
  // Day-before job reminder now goes at 5 PM Central (Nov 3, 2026 is CST, UTC-6).
  ctx.now.value = new Date("2026-11-03T22:59:00.000Z");
  const early = await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" });
  assert.equal(early.remindersSent, 0);
  ctx.now.value = new Date("2026-11-03T23:00:00.000Z");
  const due = await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" });
  assert.equal(due.remindersSent, 1);
  assert.equal(
    ctx.ghl.messages.at(-1)?.message,
    "Hi Sam, reminder from Fortress Floor Coatings: your job is tomorrow, Wednesday, Nov 4, between 8:00 AM and 12:00 PM, at 18 Palmetto Drive, Gulf Breeze, FL 32563. Questions? Call (850) 860-1181.\n\nReply STOP to opt out",
  );
  const again = await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" });
  assert.equal(again.remindersSent, 0);
  assert.equal(messageRows(ctx.db, jobId).filter((row) => row.template_key === "job_reminder" && row.status === "sent").length, 1);
  assert.equal(messageRows(ctx.db, jobId).filter((row) => row.template_key === "day_before").length, 0, "the old 9 AM day_before text no longer goes out");
});

test("crew members can text and opted-out customers cannot", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  run(ctx.db, `INSERT INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, IDS.justin);
  const justin = await login(ctx.app, "concrete0079@gmail.com");
  assert.equal(justin.user.crewIds.includes(IDS.crew), true);
  const sent = await ctx.app.request(`/jobs/${jobId}/messages`, {
    method: "POST",
    headers: auth(justin.token),
    body: JSON.stringify({ templateKey: "on_my_way", eta: "10:40 AM" }),
  });
  assert.equal(sent.status, 201);
  const payload = (await sent.json()) as { message: { body: string; quietHoursWarning: boolean } };
  assert.match(payload.message.body, /Adam Keenum/);
  assert.match(payload.message.body, /10:40 AM/);
  assert.equal(ctx.ghl.messages.at(-1)?.fromNumber, FORTRESS_GHL.smsFromNumber);

  run(ctx.db, `UPDATE customers SET sms_opted_out = 1 WHERE ghl_contact_id = 'contact_sam'`);
  const blocked = await ctx.app.request(`/jobs/${jobId}/messages`, {
    method: "POST",
    headers: auth(justin.token),
    body: JSON.stringify({ body: "One more note" }),
  });
  assert.equal(blocked.status, 409);
  const error = (await blocked.json()) as { message: { error?: string } };
  assert.match(error.message.error ?? "", /opted out/i);
});

test("a completed job flagged from a backward stage is not reopened", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  await ctx.app.request(`/jobs/${jobId}/start`, { method: "POST", headers: auth(adam.token) });
  await fillChecklist(ctx.app, adam.token, jobId);
  await ctx.app.request(`/jobs/${jobId}/complete`, { method: "POST", headers: auth(adam.token), body: "{}" });
  const backward = await postWebhook(ctx.app, scheduledPayload({ deliveryNote: "back" }));
  assert.equal(backward.status, 200);
  const status = one<{ status: string; needs_attention_reason: string }>(ctx.db, `SELECT status, needs_attention_reason FROM jobs WHERE id = ?`, jobId);
  assert.equal(status?.status, "needs_attention");
  assert.match(status?.needs_attention_reason ?? "", /backward/i);
});

test("companies cannot read each other's jobs", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const hash = one<{ password_hash: string }>(ctx.db, `SELECT password_hash FROM users WHERE id = ?`, IDS.dawn);
  run(ctx.db, `INSERT INTO companies (id, name, slug, timezone, created_at) VALUES ('co_other', 'Other Co', 'other', 'America/Chicago', '2026-10-22T00:00:00.000Z')`);
  run(
    ctx.db,
    `INSERT INTO users (id, company_id, name, email, role, password_hash, active, created_at) VALUES ('usr_other', 'co_other', 'Other Owner', 'other@example.com', 'owner', ?, 1, '2026-10-22T00:00:00.000Z')`,
    hash?.password_hash ?? "",
  );
  run(
    ctx.db,
    `INSERT INTO customers (id, company_id, first_name, last_name, sms_opted_out, updated_at) VALUES ('cus_other', 'co_other', 'Ada', 'Other', 0, '2026-10-22T00:00:00.000Z')`,
  );
  run(
    ctx.db,
    `INSERT INTO jobs (id, company_id, number, customer_id, title, status, work_type, source, created_at, updated_at) VALUES ('job_other', 'co_other', 'FT-9', 'cus_other', 'Other job', 'scheduled', 'install', 'manual', '2026-10-22T00:00:00.000Z', '2026-10-22T00:00:00.000Z')`,
  );
  const other = await login(ctx.app, "other@example.com");
  const peek = await ctx.app.request(`/jobs/${jobId}`, { headers: auth(other.token) });
  assert.equal(peek.status, 404);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const reverse = await ctx.app.request("/jobs/job_other", { headers: auth(dawn.token) });
  assert.equal(reverse.status, 404);
});

test("deactivated users lose access immediately", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const off = await ctx.app.request(`/users/${IDS.adam}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ active: false }),
  });
  assert.equal(off.status, 200);
  const again = await ctx.app.request("/auth/me", { headers: auth(adam.token) });
  assert.equal(again.status, 401);
  const relog = await ctx.app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "lukekeenum@gmail.com", password: "pilot-demo" }),
  });
  assert.equal(relog.status, 401);
});
