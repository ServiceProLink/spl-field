import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async (response: Response) => JSON.parse(await response.text());

test("lead converts to an estimate or a job in one tap and the lead moves to Won", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const lead = (await json(await send(ctx, "POST", "/leads", dawn.token, { firstName: "Convert", lastName: "Me", phone: "850-555-0100", address1: "9 Lead Lane", city: "Pensacola", state: "FL", postalCode: "32501" }))).lead;
  assert.ok(lead?.id, "lead created");
  const toEstimate = await send(ctx, "POST", `/leads/${lead.id}/convert`, dawn.token, { target: "estimate" });
  assert.equal(toEstimate.status, 201);
  const result = await json(toEstimate);
  assert.ok(result.estimateId);
  const estimate = (await json(await send(ctx, "GET", `/estimates/${result.estimateId}`, dawn.token))).estimate;
  assert.equal(estimate.customer.address1, "9 Lead Lane");
  assert.equal(estimate.customer.state, "FL");
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM leads WHERE id = ?`, lead.id)!.status, "Won");

  const lead2 = (await json(await send(ctx, "POST", "/leads", dawn.token, { firstName: "Job", lastName: "Lead", address1: "1 Job St", city: "Pensacola" }))).lead;
  const toJob = await json(await send(ctx, "POST", `/leads/${lead2.id}/convert`, dawn.token, { target: "job" }));
  assert.ok(toJob.jobId);
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM leads WHERE id = ?`, lead2.id)!.status, "Won");
  const bad = await send(ctx, "POST", `/leads/${lead2.id}/convert`, dawn.token, { target: "nope" });
  assert.equal(bad.status, 400);
});

async function customerApproves(ctx: Ctx, token: string) {
  const estimate = (await json(await send(ctx, "POST", "/estimates", token, { firstName: "Auto", lastName: "Job", address1: "3 Auto Ave", city: "Pensacola" }))).estimate;
  await send(ctx, "PATCH", `/estimates/${estimate.id}`, token, { optionId: estimate.options[0].id, lines: [{ kind: "service", name: "Flake", qty: 100, unitPrice: 5 }] });
  const detail = (await json(await send(ctx, "GET", `/estimates/${estimate.id}`, token))).estimate;
  return detail as { id: string; publicToken: string; options: { id: string }[] };
}

test("auto-create job is off by default; when on, customer approval creates the job", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const settings = (await json(await send(ctx, "GET", "/settings/company", dawn.token))).company;
  assert.equal(Boolean(settings.autoJobOnApproval), false);

  const off = await customerApproves(ctx, dawn.token);
  const approveOff = await ctx.app.request(`/public/estimates/${off.publicToken}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: off.options[0].id }) });
  assert.equal(approveOff.status, 200);
  assert.equal(one<{ job_id: string | null }>(ctx.db, `SELECT job_id FROM estimates WHERE id = ?`, off.id)!.job_id, null);

  assert.equal((await send(ctx, "PATCH", "/settings/company", dawn.token, { autoJobOnApproval: true })).status, 200);
  assert.equal(Boolean((await json(await send(ctx, "GET", "/settings/company", dawn.token))).company.autoJobOnApproval), true);
  const on = await customerApproves(ctx, dawn.token);
  const approveOn = await ctx.app.request(`/public/estimates/${on.publicToken}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: on.options[0].id }) });
  assert.equal(approveOn.status, 200);
  assert.ok(one<{ job_id: string | null }>(ctx.db, `SELECT job_id FROM estimates WHERE id = ?`, on.id)!.job_id, "job created automatically");
});

test("scheduled-message preview shows the Scheduled text and is office only", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const job = (await json(await send(ctx, "POST", "/jobs", dawn.token, { firstName: "Sched", lastName: "Test", phone: "850-555-0111", address1: "4 Sched St" }))).job;
  const preview = await send(ctx, "GET", `/jobs/${job.id}/scheduled-message`, dawn.token);
  assert.equal(preview.status, 200);
  const body = await json(preview);
  assert.match(body.body, /scheduled to arrive/);
  assert.ok(body.blocked, "unscheduled job is blocked from notifying");
  const crew = await login(ctx.app, "lukekeenum@gmail.com");
  assert.equal((await send(ctx, "GET", `/jobs/${job.id}/scheduled-message`, crew.token)).status, 403);
});
