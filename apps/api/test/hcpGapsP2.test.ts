import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { runScheduledMessaging } from "../src/services/reminders";
import { auth, createContext, login } from "./helpers";

// HCP P2 gaps (Dec 8, 2026): show-customer link + QR, review drafts with delay, notify toggle on finish, several options approved.
const DAWN = "dmenke2222@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;
function deps(ctx: ReturnType<typeof createContext>) {
  return { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" };
}
function companyOf(ctx: ReturnType<typeof createContext>, userId: string) {
  return one<{ company_id: string }>(ctx.db, `SELECT company_id FROM users WHERE id = ?`, userId)!.company_id;
}

test("gap 10/22: customer link + QR only for our own links", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const estimate = one<{ id: string }>(ctx.db, `SELECT id FROM estimates WHERE company_id = ? AND public_token IS NOT NULL LIMIT 1`, companyOf(ctx, dawn.user.id))!;
  const link = await body<{ url: string; qrSvg: string }>(await ctx.app.request(`/estimates/${estimate.id}/customer-link`, { headers: auth(dawn.token) }));
  assert.match(link.url, /\/e\//);
  assert.ok(link.qrSvg.startsWith("<svg"), "svg QR");
  const ok = await ctx.app.request(`/qr?u=${encodeURIComponent(link.url)}`, { headers: auth(dawn.token) });
  assert.equal(ok.status, 200);
  const bad = await ctx.app.request(`/qr?u=${encodeURIComponent("https://evil.example/x")}`, { headers: auth(dawn.token) });
  assert.equal(bad.status, 400);
});

test("gap 19: review-request drafts (no AI flag), wait for the delay, office approves; gap 20: notify off skips the finish text", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const companyId = companyOf(ctx, dawn.user.id);
  const settings = await body<{ settings: { reviewRequests: boolean; reviewDelayHours: number } }>(await ctx.app.request("/approval-drafts/settings", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ reviewRequests: true, reviewDelayHours: 2 }) }));
  assert.equal(settings.settings.reviewRequests, true);
  assert.equal(settings.settings.reviewDelayHours, 2);
  const job = one<{ id: string; customer_id: string }>(ctx.db, `SELECT id, customer_id FROM jobs WHERE company_id = ? AND status <> 'complete' LIMIT 1`, companyId)!;
  run(ctx.db, `UPDATE customers SET phone = '8505550166', phone_type = 'mobile', sms_opted_out = 0 WHERE id = ?`, job.customer_id);
  run(ctx.db, `UPDATE jobs SET status = 'in_progress', started_at = ? WHERE id = ?`, ctx.now.value.toISOString(), job.id);
  const outboxBefore = many(ctx.db, `SELECT id FROM outbox_messages`).length;
  const done = await body<{ sms: { status: string } }>(await ctx.app.request(`/jobs/${job.id}/complete`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ override: true, notifyCustomer: false }) }));
  assert.equal(done.sms.status, "skipped", "notify off");
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, outboxBefore, "no finish text, no review sent");
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM approval_drafts WHERE kind = 'review_request' AND ref_id = ?`, job.id)!.n, 0, "waits for the delay");
  ctx.now.value = new Date(ctx.now.value.getTime() + 2.5 * 3_600_000);
  await runScheduledMessaging(deps(ctx) as never);
  await runScheduledMessaging(deps(ctx) as never);
  const drafts = await body<{ drafts: { id: string; kind: string; refId: string; channel: string }[] }>(await ctx.app.request("/approval-drafts", { headers: auth(dawn.token) }));
  const mine = drafts.drafts.filter((d) => d.kind === "review_request" && d.refId === job.id);
  assert.equal(mine.length, 1, "one draft per job");
  assert.equal(mine[0].channel, "text");
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, outboxBefore, "queueing sends nothing");
  const approved = await body<{ delivery: string }>(await ctx.app.request(`/approval-drafts/${mine[0].id}/approve`, { method: "POST", headers: auth(dawn.token), body: "{}" }));
  assert.equal(approved.delivery, "blocked");
  assert.equal(ctx.ghl.messages.filter((item) => /floor turned out|review/i.test(item.message)).length, 0, "approved review draft stays blocked while outbound is off");
});

test("gap 21: customer can approve several options; job gets only the approved options", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const companyId = companyOf(ctx, dawn.user.id);
  const estimate = one<{ id: string; public_token: string }>(ctx.db, `SELECT id, public_token FROM estimates WHERE company_id = ? AND job_id IS NULL AND status NOT IN ('customer_approved', 'pro_approved') AND public_token IS NOT NULL LIMIT 1`, companyId)!;
  const first = one<{ id: string }>(ctx.db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, estimate.id)!;
  run(ctx.db, `DELETE FROM estimate_options WHERE estimate_id = ? AND id <> ?`, estimate.id, first.id);
  run(ctx.db, `DELETE FROM estimate_lines WHERE option_id = ?`, first.id);
  const addOption = (optionId: string, position: number, name: string) => {
    if (optionId !== first.id) run(ctx.db, `INSERT INTO estimate_options (id, estimate_id, position, name) VALUES (?, ?, ?, ?)`, optionId, estimate.id, position, name);
    run(ctx.db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price) VALUES (?, ?, 1, 'service', ?, 1, 100)`, `line_${optionId}`, optionId, `${name} line`);
  };
  addOption(first.id, 1, "Garage");
  addOption("opt_t_patio", 2, "Patio");
  addOption("opt_t_porch", 3, "Porch");
  const patched = await body<{ estimate: { customerCanApprove: string } }>(await ctx.app.request(`/estimates/${estimate.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ customerCanApprove: "multiple" }) }));
  assert.equal(patched.estimate.customerCanApprove, "multiple");
  const bad = await ctx.app.request(`/public/estimates/${estimate.public_token}/approve`, { method: "POST", body: JSON.stringify({ optionIds: [first.id, "opt_nope"] }) });
  assert.equal(bad.status, 400);
  const ok = await ctx.app.request(`/public/estimates/${estimate.public_token}/approve`, { method: "POST", body: JSON.stringify({ optionIds: [first.id, "opt_t_porch"] }) });
  assert.equal(ok.status, 200);
  const copied = await body<{ jobId?: string; job?: { id: string } }>(await ctx.app.request(`/estimates/${estimate.id}/copy`, { method: "POST", headers: auth(dawn.token) }));
  const jobId = copied.jobId ?? copied.job?.id ?? one<{ job_id: string }>(ctx.db, `SELECT job_id FROM estimates WHERE id = ?`, estimate.id)!.job_id;
  const names = many<{ name: string }>(ctx.db, `SELECT name FROM job_lines WHERE job_id = ? ORDER BY position`, jobId).map((row) => row.name);
  assert.deepEqual(names, ["Garage line", "Porch line"]);
  // "one" ignores a list and takes the single option.
  const patchedOne = await body<{ estimate: { customerCanApprove: string } }>(await ctx.app.request(`/estimates/${estimate.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ customerCanApprove: "anything" }) }));
  assert.equal(patchedOne.estimate.customerCanApprove, "one");
});
