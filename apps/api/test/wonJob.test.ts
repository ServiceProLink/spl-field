import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

// "Mark as won job": one server action behind the estimate page, the customer page and the pipeline (button or drag).
const CREW_LEAD = "lukekeenum@gmail.com";
type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async (response: Response) => JSON.parse(await response.text());

async function newEstimate(ctx: Ctx, token: string, name: string) {
  const estimate = (await json(await send(ctx, "POST", "/estimates", token, { firstName: name, lastName: "Won", address1: "5 Test St", city: "Pensacola" }))).estimate;
  await send(ctx, "PATCH", `/estimates/${estimate.id}`, token, { optionId: estimate.options[0].id, lines: [{ kind: "service", name: "Flake floor", qty: 500, unitPrice: 5, unitCost: 2 }] });
  return estimate as { id: string; number: string; customer: { id: string } };
}

const pipelineCard = async (ctx: Ctx, token: string, estimateId: string) => {
  const board = await json(await send(ctx, "GET", "/pipeline", token));
  return { board, estimate: board.estimates.find((item: { id: string }) => item.id === estimateId) };
};

test("pipeline stages: Won Job replaces Created on Job, old rows are migrated", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const board = await json(await send(ctx, "GET", "/pipeline", dawn.token));
  assert.ok(board.stages.estimates.includes("Won Job"));
  assert.ok(!board.stages.estimates.includes("Created on Job"));
  assert.equal(one(ctx.db, `SELECT id FROM estimates WHERE pipeline_stage = 'Created on Job'`), undefined);
});

test("mark as won job: approves, creates one job, moves both boards; idempotent; crew blocked; undo moves it back", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const estimate = await newEstimate(ctx, dawn.token, "Button");
  const jobsBefore = Number(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs`)!.n);

  assert.equal((await send(ctx, "POST", `/estimates/${estimate.id}/won`, crew.token)).status, 403, "field techs can't mark won");
  const won = await json(await send(ctx, "POST", `/estimates/${estimate.id}/won`, dawn.token));
  assert.equal(won.created, true);
  assert.ok(won.jobId && won.jobNumber);
  assert.equal(won.estimate.status, "pro_approved");
  assert.equal(won.estimate.pipelineStage, "Won Job");
  assert.equal(won.estimate.jobId, won.jobId);
  const { board, estimate: card } = await pipelineCard(ctx, dawn.token, estimate.id);
  assert.equal(card.pipelineStage, "Won Job");
  assert.ok(board.jobs.some((job: { id: string }) => job.id === won.jobId), "the new job shows on the Jobs board");
  // Same click again doesn't make a second job.
  const again = await json(await send(ctx, "POST", `/estimates/${estimate.id}/won`, dawn.token));
  assert.equal(again.jobId, won.jobId);
  assert.equal(again.created, false);
  assert.equal(Number(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs`)!.n), jobsBefore + 1);
  // Reporting counts it as won.
  assert.ok(one(ctx.db, `SELECT id FROM estimate_activity WHERE estimate_id = ? AND type = 'won'`, estimate.id));

  assert.equal((await send(ctx, "POST", `/estimates/${estimate.id}/won/undo`, crew.token)).status, 403);
  const undone = await json(await send(ctx, "POST", `/estimates/${estimate.id}/won/undo`, dawn.token));
  assert.equal(undone.removedJob, won.jobNumber);
  assert.equal(undone.estimate.jobId, null);
  assert.equal(undone.estimate.pipelineStage, null);
  assert.notEqual(undone.estimate.status, "pro_approved");
  assert.equal(one(ctx.db, `SELECT id FROM jobs WHERE id = ?`, won.jobId), undefined, "the job made by Mark as won is in Recently deleted");
  assert.equal((await send(ctx, "POST", `/estimates/${estimate.id}/won/undo`, dawn.token)).status, 409, "nothing left to undo");
});

test("dragging into Won Job on the pipeline runs the same action; customer page lists estimates for the office only, no costs", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const estimate = await newEstimate(ctx, dawn.token, "Drag");
  assert.equal((await send(ctx, "PATCH", `/estimates/${estimate.id}`, crew.token, { pipelineStage: "Won Job" })).status, 403);
  const dropped = await json(await send(ctx, "PATCH", `/estimates/${estimate.id}`, dawn.token, { pipelineStage: "Won Job" }));
  assert.ok(dropped.jobId);
  assert.equal(dropped.estimate.status, "pro_approved");
  assert.equal(one<{ job_id: string }>(ctx.db, `SELECT job_id FROM estimates WHERE id = ?`, estimate.id)!.job_id, dropped.jobId);

  const customer = await json(await send(ctx, "GET", `/customers/${estimate.customer.id}`, dawn.token));
  const listed = customer.estimates.find((item: { id: string }) => item.id === estimate.id);
  assert.equal(listed.pipelineStage, "Won Job");
  assert.equal(listed.jobId, dropped.jobId);
  const keys = JSON.stringify(customer.estimates);
  assert.ok(!/cost|profit|margin/i.test(keys), "no cost or profit on the customer page estimates");

  // A started job can't be undone from here.
  ctx.db.prepare(`UPDATE jobs SET status = 'in_progress', started_at = ? WHERE id = ?`).run(ctx.now.value.toISOString(), dropped.jobId);
  const blocked = await send(ctx, "POST", `/estimates/${estimate.id}/won/undo`, dawn.token);
  assert.equal(blocked.status, 409);
  assert.ok(one(ctx.db, `SELECT id FROM jobs WHERE id = ?`, dropped.jobId));
});

test("a customer-approved estimate keeps its customer approval when the office marks it won", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = await newEstimate(ctx, dawn.token, "Approved");
  ctx.db.prepare(`UPDATE estimates SET status = 'customer_approved' WHERE id = ?`).run(estimate.id);
  const won = await json(await send(ctx, "POST", `/estimates/${estimate.id}/won`, dawn.token));
  assert.equal(won.estimate.status, "customer_approved");
  const undone = await json(await send(ctx, "POST", `/estimates/${estimate.id}/won/undo`, dawn.token));
  assert.equal(undone.estimate.status, "customer_approved");
});


test("mark as won job creates a lead in the pipeline Won column, and undo removes it", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = await newEstimate(ctx, dawn.token, "Button");
  const won = await json(await send(ctx, "POST", `/estimates/${estimate.id}/won`, dawn.token));
  const { board } = await pipelineCard(ctx, dawn.token, estimate.id);
  const lead = board.leads.find((item: { firstName: string; lastName: string }) => item.firstName === "Button" && item.lastName === "Won");
  assert.ok(lead, "a new lead should appear on the pipeline");
  assert.equal(lead.status, "Won");
  assert.equal(lead.archived, false);
  assert.ok(lead.value > 0);
  await json(await send(ctx, "POST", `/estimates/${estimate.id}/won/undo`, dawn.token));
  const after = (await pipelineCard(ctx, dawn.token, estimate.id)).board;
  assert.equal(after.leads.find((item: { id: string }) => item.id === lead.id), undefined, "the lead created by Mark as won is removed on undo");
});

test("mark as won job moves an existing lead for the same customer into Won, and undo moves it back", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = (await json(await send(ctx, "POST", "/estimates", dawn.token, { firstName: "Casey", lastName: "Leadmove", phone: "8505550199", address1: "9 Pine St", city: "Pensacola" }))).estimate;
  await send(ctx, "PATCH", `/estimates/${estimate.id}`, dawn.token, { optionId: estimate.options[0].id, lines: [{ kind: "service", name: "Flake floor", qty: 400, unitPrice: 6, unitCost: 2 }] });
  // Existing pipeline card in First Contact, same phone as the new estimate's customer.
  ctx.db.prepare(
    `INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, status, value, archived, created_at, updated_at, last_activity_at)
     VALUES ('lead_pre_won', 'co_fortress', 'LD-1999', ?, 'Casey', 'Leadmove', '+18505550199', 'First Contact', 0, 0, ?, ?, ?)`,
  ).run(estimate.customer.id, ctx.now.value.toISOString(), ctx.now.value.toISOString(), ctx.now.value.toISOString());
  const won = await json(await send(ctx, "POST", `/estimates/${estimate.id}/won`, dawn.token));
  assert.equal(won.created, true);
  const { board } = await pipelineCard(ctx, dawn.token, estimate.id);
  const lead = board.leads.find((item: { id: string }) => item.id === "lead_pre_won");
  assert.ok(lead);
  assert.equal(lead.status, "Won");
  assert.equal(lead.archived, false);
  await json(await send(ctx, "POST", `/estimates/${estimate.id}/won/undo`, dawn.token));
  const after = (await pipelineCard(ctx, dawn.token, estimate.id)).board;
  const restored = after.leads.find((item: { id: string }) => item.id === "lead_pre_won");
  assert.ok(restored);
  assert.equal(restored.status, "First Contact");
});
