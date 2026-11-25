import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

test("crew status moves the job card, and a manual stage stays put", async () => {
  const ctx = createContext();
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");

  const enRoute = await ctx.app.request("/jobs/job_sample_garage/en-route", { method: "POST", headers: auth(adam.token) });
  assert.equal(enRoute.status, 200);
  const moving = (await enRoute.json()) as { job: { status: string; pipelineStage: string | null } };
  assert.equal(moving.job.status, "en_route");
  assert.equal(moving.job.pipelineStage, "On my way");

  const started = await ctx.app.request("/jobs/job_sample_garage/start", { method: "POST", headers: auth(adam.token) });
  assert.equal(started.status, 200);
  const working = (await started.json()) as { job: { status: string; pipelineStage: string | null } };
  assert.equal(working.job.status, "in_progress");
  assert.equal(working.job.pipelineStage, "In Progress");

  const held = await ctx.app.request("/jobs/job_board_8/en-route", { method: "POST", headers: auth(dawn.token) });
  assert.equal(held.status, 200);
  const parked = (await held.json()) as { job: { status: string; pipelineStage: string | null } };
  assert.equal(parked.job.status, "en_route");
  assert.equal(parked.job.pipelineStage, "On Hold");

  const stillHeld = await ctx.app.request("/jobs/job_board_8/start", { method: "POST", headers: auth(dawn.token) });
  const heldBody = (await stillHeld.json()) as { job: { status: string; pipelineStage: string | null } };
  assert.equal(stillHeld.status, 200);
  assert.equal(heldBody.job.status, "in_progress");
  assert.equal(heldBody.job.pipelineStage, "On Hold");

  const invoiced = await ctx.app.request("/jobs/job_board_6/complete", { method: "POST", headers: auth(dawn.token), body: "{}" });
  assert.equal(invoiced.status, 200);
  const invoiceBody = (await invoiced.json()) as { job: { status: string; pipelineStage: string | null } };
  assert.equal(invoiceBody.job.status, "complete");
  assert.equal(invoiceBody.job.pipelineStage, "Invoice Sent");
});

test("dragging a job changes its stage and leaves crew status alone", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const before = await ctx.app.request("/jobs/job_board_2", { headers: auth(dawn.token) });
  const original = (await before.json()) as { job: { status: string; pipelineStage: string | null } };
  assert.equal(original.job.status, "scheduled");
  assert.equal(original.job.pipelineStage, "Scheduled");

  const moved = await ctx.app.request("/jobs/job_board_2/stage", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ pipelineStage: "Completed" }),
  });
  assert.equal(moved.status, 200);
  const body = (await moved.json()) as { job: { status: string; pipelineStage: string | null } };
  assert.equal(body.job.pipelineStage, "Completed");
  assert.equal(body.job.status, "scheduled");

  const rejected = await ctx.app.request("/jobs/job_board_2/stage", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ pipelineStage: "Not a stage" }),
  });
  assert.equal(rejected.status, 400);
  const error = (await rejected.json()) as { error: { code: string } };
  assert.equal(error.error.code, "BAD_STAGE");
  const after = await ctx.app.request("/jobs/job_board_2", { headers: auth(dawn.token) });
  const stayed = (await after.json()) as { job: { pipelineStage: string | null; status: string } };
  assert.equal(stayed.job.pipelineStage, "Completed");
  assert.equal(stayed.job.status, "scheduled");

  const crew = await login(ctx.app, "lukekeenum@gmail.com");
  const forbidden = await ctx.app.request("/jobs/job_board_2/stage", {
    method: "PATCH",
    headers: auth(crew.token),
    body: JSON.stringify({ pipelineStage: "Paid" }),
  });
  assert.equal(forbidden.status, 403);
});

test("lead and estimate moves reject unknown stage names", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");

  const lead = await ctx.app.request("/leads/lead_riley", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ status: "Second Contact" }),
  });
  assert.equal(lead.status, 200);
  const leadBody = (await lead.json()) as { lead: { status: string } };
  assert.equal(leadBody.lead.status, "Second Contact");

  const badLead = await ctx.app.request("/leads/lead_riley", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ status: "Whatever" }),
  });
  assert.equal(badLead.status, 400);

  const estimate = await ctx.app.request("/estimates/est_board_1", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ pipelineStage: "Sent" }),
  });
  assert.equal(estimate.status, 200);
  const estimateBody = (await estimate.json()) as { estimate: { pipelineStage: string | null } };
  assert.equal(estimateBody.estimate.pipelineStage, "Sent");

  const badEstimate = await ctx.app.request("/estimates/est_board_1", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ pipelineStage: "Not a stage" }),
  });
  assert.equal(badEstimate.status, 400);
  const still = await ctx.app.request("/estimates/est_board_1", { headers: auth(dawn.token) });
  const stillBody = (await still.json()) as { estimate: { pipelineStage: string | null } };
  assert.equal(stillBody.estimate.pipelineStage, "Sent");
});
