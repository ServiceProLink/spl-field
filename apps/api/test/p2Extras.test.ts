import assert from "node:assert/strict";
import test from "node:test";
import { many, one } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

// HCP P2 gaps 11 (templates), 12 (add-on estimate), 13 (photos on customer copy), 16 (job tags), 17 (more addresses).
const CREW_LEAD = "lukekeenum@gmail.com";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) => ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async (response: Response) => JSON.parse(await response.text());
const pub = (ctx: Ctx, path: string, body?: unknown) => ctx.app.request(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function newEstimate(ctx: Ctx, token: string, name: string, lines = [{ kind: "service", name: "Flake floor", qty: 500, unitPrice: 5, unitCost: 2 }]) {
  const estimate = (await json(await send(ctx, "POST", "/estimates", token, { firstName: name, lastName: "Extras", address1: "5 Test St", city: "Pensacola", state: "FL", postalCode: "32501" }))).estimate;
  const saved = await json(await send(ctx, "PATCH", `/estimates/${estimate.id}`, token, { optionId: estimate.options[0].id, lines }));
  return (saved.estimate ?? estimate) as { id: string; number: string; publicToken?: string; customer: { id: string }; options: { id: string }[] };
}

test("11 estimate templates: save, list, apply to a new estimate, delete; office only", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const source = await newEstimate(ctx, dawn.token, "Source");
  assert.equal((await send(ctx, "POST", `/estimates/${source.id}/save-template`, crew.token, { name: "x" })).status, 403);
  assert.equal((await send(ctx, "POST", `/estimates/${source.id}/save-template`, dawn.token, { name: "" })).status, 400);
  const saved = await json(await send(ctx, "POST", `/estimates/${source.id}/save-template`, dawn.token, { name: "Garage flake" }));
  assert.equal(saved.template.name, "Garage flake");
  assert.equal(saved.template.lineCount, 1);
  const list = await json(await send(ctx, "GET", "/estimate-templates", dawn.token));
  assert.equal(list.templates.length, 1);
  const target = await newEstimate(ctx, dawn.token, "Target", [{ kind: "service", name: "Something else", qty: 1, unitPrice: 1, unitCost: 0 }]);
  const applied = await send(ctx, "POST", `/estimates/${target.id}/apply-template`, dawn.token, { templateId: saved.template.id });
  assert.equal(applied.status, 200);
  const lines = many<{ name: string; qty: number; unit_price: number }>(ctx.db, `SELECT l.name, l.qty, l.unit_price FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = ?`, target.id);
  assert.deepEqual(lines.map((l) => [l.name, l.qty, l.unit_price]), [["Flake floor", 500, 5]]);
  assert.equal((await send(ctx, "POST", `/estimates/${target.id}/apply-template`, dawn.token, { templateId: "nope" })).status, 404);
  assert.equal((await send(ctx, "DELETE", "/estimate-templates/missing", dawn.token)).status, 404);
  const gone = await json(await send(ctx, "DELETE", `/estimate-templates/${saved.template.id}`, dawn.token));
  assert.equal(gone.templates.length, 0);
});

test("12 add-on estimate: approved lines are added to the existing job; no second job; undo never deletes the job", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const base = await newEstimate(ctx, dawn.token, "Base");
  const won = await json(await send(ctx, "POST", `/estimates/${base.id}/won`, dawn.token));
  const jobId = won.jobId as string;
  const linesBefore = Number(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM job_lines WHERE job_id = ?`, jobId)!.n);
  const jobsBefore = Number(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs`)!.n);
  const made = await json(await send(ctx, "POST", `/jobs/${jobId}/addon-estimate`, dawn.token, {}));
  assert.ok(made.estimateId);
  const addon = (await json(await send(ctx, "GET", `/estimates/${made.estimateId}`, dawn.token))).estimate;
  assert.equal(addon.customer.id, base.customer.id, "same customer");
  await send(ctx, "PATCH", `/estimates/${addon.id}`, dawn.token, { optionId: addon.options[0].id, lines: [{ kind: "service", name: "Extra baseboard", qty: 10, unitPrice: 12, unitCost: 3 }] });
  // Office marks it won: lines go on the job.
  const wonAddon = await json(await send(ctx, "POST", `/estimates/${addon.id}/won`, dawn.token));
  assert.equal(wonAddon.jobId, jobId);
  assert.equal(wonAddon.created, false);
  assert.equal(Number(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs`)!.n), jobsBefore, "no new job");
  const names = many<{ name: string }>(ctx.db, `SELECT name FROM job_lines WHERE job_id = ? ORDER BY position`, jobId).map((r) => r.name);
  assert.equal(names.length, linesBefore + 1);
  assert.equal(names.at(-1), "Extra baseboard");
  // Marking won again does not add the lines twice.
  await send(ctx, "POST", `/estimates/${addon.id}/won`, dawn.token);
  assert.equal(many(ctx.db, `SELECT id FROM job_lines WHERE job_id = ?`, jobId).length, linesBefore + 1);
  // Undo moves the estimate back but the job stays.
  await send(ctx, "POST", `/estimates/${addon.id}/undo-won`, dawn.token);
  assert.ok(one(ctx.db, `SELECT id FROM jobs WHERE id = ?`, jobId), "job still there");
});

test("12 add-on estimate approved by the customer online appends to the job", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const base = await newEstimate(ctx, dawn.token, "Online");
  const jobId = (await json(await send(ctx, "POST", `/estimates/${base.id}/won`, dawn.token))).jobId as string;
  const made = await json(await send(ctx, "POST", `/jobs/${jobId}/addon-estimate`, dawn.token, { summary: "Garage door threshold" }));
  const addon = (await json(await send(ctx, "GET", `/estimates/${made.estimateId}`, dawn.token))).estimate;
  await send(ctx, "PATCH", `/estimates/${addon.id}`, dawn.token, { optionId: addon.options[0].id, lines: [{ kind: "service", name: "Threshold", qty: 1, unitPrice: 150, unitCost: 20 }] });
  await send(ctx, "POST", `/estimates/${addon.id}/send`, dawn.token, { email: false, text: false });
  const token = (await json(await send(ctx, "GET", `/estimates/${addon.id}`, dawn.token))).estimate.publicToken as string;
  const before = many(ctx.db, `SELECT id FROM job_lines WHERE job_id = ?`, jobId).length;
  const ok = await pub(ctx, `/public/estimates/${token}/approve`, { optionId: addon.options[0].id });
  assert.equal(ok.status, 200);
  assert.equal(many(ctx.db, `SELECT id FROM job_lines WHERE job_id = ?`, jobId).length, before + 1);
  assert.equal(one<{ job_id: string }>(ctx.db, `SELECT job_id FROM estimates WHERE id = ?`, addon.id)!.job_id, jobId);
});

test("13 photos on the customer copy: only ticked, non-issue estimate photos are public", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const est = await newEstimate(ctx, dawn.token, "Photos");
  const a = (await json(await send(ctx, "POST", `/estimates/${est.id}/photos`, dawn.token, { contentType: "image/png", dataBase64: PNG, category: "site", caption: "Front" }))).photo;
  const b = (await json(await send(ctx, "POST", `/estimates/${est.id}/photos`, dawn.token, { contentType: "image/png", dataBase64: PNG, category: "measurement" }))).photo;
  await send(ctx, "POST", `/estimates/${est.id}/send`, dawn.token, { email: false, text: false });
  const token = (await json(await send(ctx, "GET", `/estimates/${est.id}`, dawn.token))).estimate.publicToken as string;
  assert.deepEqual((await json(await pub(ctx, `/public/estimates/${token}`))).estimate.photos, []);
  assert.equal((await pub(ctx, `/public/estimates/${token}/photos/${a.id}`)).status, 404, "not shown yet");
  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "PATCH", `/photos/${a.id}/customer-visible`, crew.token, { visible: true })).status, 403);
  assert.equal((await send(ctx, "PATCH", `/photos/${a.id}/customer-visible`, dawn.token, { visible: true })).status, 200);
  const view = await json(await pub(ctx, `/public/estimates/${token}`));
  assert.deepEqual(view.estimate.photos.map((p: { id: string }) => p.id), [a.id]);
  assert.equal((await pub(ctx, `/public/estimates/${token}/photos/${a.id}`)).status, 200);
  assert.equal((await pub(ctx, `/public/estimates/${token}/photos/${b.id}`)).status, 404, "unticked stays private");
  const list = await json(await send(ctx, "GET", `/estimates/${est.id}/photos`, dawn.token));
  assert.equal(list.photos.find((p: { id: string }) => p.id === a.id).showCustomer, true);
  assert.equal((await send(ctx, "PATCH", `/photos/${a.id}/customer-visible`, dawn.token, { visible: false })).status, 200);
  assert.equal((await pub(ctx, `/public/estimates/${token}/photos/${a.id}`)).status, 404);
});

test("16 job tags: set, list, filter, search", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const jobs = (await json(await send(ctx, "GET", "/jobs", dawn.token))).jobs as { id: string; tags: string[] }[];
  assert.deepEqual(jobs[0]!.tags, []);
  const set = await json(await send(ctx, "PUT", `/jobs/${jobs[0]!.id}/tags`, dawn.token, { tags: ["Warranty", " rush ", "warranty", ""] }));
  assert.deepEqual(set.tags, ["Warranty", "rush"], "trimmed, blanks dropped, case-insensitive duplicates dropped");
  await send(ctx, "PUT", `/jobs/${jobs[1]!.id}/tags`, dawn.token, { tags: "Rush, Commercial" });
  assert.deepEqual(((await json(await send(ctx, "GET", "/job-tags", dawn.token))).tags as string[]).map((t) => t.toLowerCase()), ["commercial", "rush", "warranty"]);
  const filtered = (await json(await send(ctx, "GET", "/jobs?tag=rush", dawn.token))).jobs as { id: string }[];
  assert.deepEqual(filtered.map((j) => j.id).sort(), [jobs[0]!.id, jobs[1]!.id].sort());
  assert.equal(((await json(await send(ctx, "GET", "/jobs?q=commercial", dawn.token))).jobs as unknown[]).length >= 1, true);
  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "PUT", `/jobs/${jobs[0]!.id}/tags`, crew.token, { tags: ["x"] })).status, 403);
});

test("17 more service addresses per customer: add, list, set as billing, use on a job, delete", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const est = await newEstimate(ctx, dawn.token, "Addr");
  const customerId = est.customer.id;
  let list = await json(await send(ctx, "GET", `/customers/${customerId}/addresses`, dawn.token));
  assert.deepEqual(list.addresses.map((a: { id: string }) => a.id), ["main"]);
  assert.equal((await send(ctx, "POST", `/customers/${customerId}/addresses`, dawn.token, { label: "Rental" })).status, 400);
  list = await json(await send(ctx, "POST", `/customers/${customerId}/addresses`, dawn.token, { label: "Rental", address1: "9 Beach Rd", city: "Gulf Breeze", state: "FL", postalCode: "32561", billing: true }));
  assert.equal(list.addresses.length, 2);
  assert.equal(list.addresses.filter((a: { billing: boolean }) => a.billing).length, 1);
  assert.equal(list.addresses[1].billing, true);
  const rental = list.addresses[1];
  const jobId = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = (SELECT company_id FROM users WHERE id = ?) LIMIT 1`, dawn.user.id)!.id;
  ctx.db.prepare(`UPDATE jobs SET customer_id = ? WHERE id = ?`).run(customerId, jobId);
  assert.equal((await send(ctx, "POST", `/jobs/${jobId}/use-address`, dawn.token, { addressId: rental.id })).status, 200);
  assert.equal(one<{ address1: string }>(ctx.db, `SELECT address1 FROM jobs WHERE id = ?`, jobId)!.address1, "9 Beach Rd");
  list = await json(await send(ctx, "DELETE", `/customers/${customerId}/addresses/${rental.id}`, dawn.token));
  assert.equal(list.addresses.length, 1);
  assert.equal(list.addresses[0].billing, true, "main is billing again");
  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "POST", `/customers/${customerId}/addresses`, crew.token, { address1: "1 X" })).status, 403);
});
