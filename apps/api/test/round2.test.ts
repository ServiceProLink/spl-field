import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { foldMaterialLines } from "../src/services/materialLines";
import { runPushWatch } from "../src/services/push";
import { runDeliveryAlerts, runLateFees } from "../src/services/round2";
import { auth, createContext, login } from "./helpers";

// HCP gaps round 2 (Dec 9 2026 afternoon).
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const body = async <T>(r: Response) => (await r.json()) as T;
async function send(ctx: Ctx, method: string, path: string, token: string, payload?: unknown) {
  return ctx.app.request(path, { method, headers: auth(token), body: payload === undefined ? undefined : JSON.stringify(payload) });
}
async function ok<T>(r: Response, status = 200): Promise<T> {
  const text = await r.clone().text();
  assert.equal(r.status, status, text);
  return JSON.parse(text) as T;
}
function depsOf(ctx: Ctx) {
  return { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" } as unknown as Parameters<typeof runLateFees>[0];
}
async function setFeatures(ctx: Ctx, token: string, features: Record<string, boolean>) {
  await ok(await send(ctx, "PATCH", "/settings/features", token, { features }));
}

test("custom job fields: owner defines, tech fills, required field blocks Finish, switch off hides", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  assert.equal((await send(ctx, "POST", "/job-fields", adam.token, { label: "Gate", type: "text" })).status, 403);
  assert.equal((await send(ctx, "POST", "/job-fields", owner.token, { label: "HOA", type: "select", options: ["Yes"] })).status, 400);
  const defs = await ok<{ fields: { id: string; label: string; type: string }[] }>(await send(ctx, "POST", "/job-fields", owner.token, { label: "Gate type", type: "select", options: ["Swing", "Slide", "None"], required: true }), 201);
  await ok(await send(ctx, "POST", "/job-fields", owner.token, { label: "Square feet", type: "number" }), 201);
  const gate = defs.fields[0]!;
  const job = one<{ id: string }>(ctx.db, `SELECT j.id FROM jobs j JOIN job_assignees a ON a.job_id = j.id JOIN users u ON u.id = a.user_id WHERE u.email = ? AND j.status != 'complete' LIMIT 1`, ADAM)
    ?? one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = 'co_fortress' AND status != 'complete' LIMIT 1`)!;
  const values = await ok<{ fields: { id: string; value: string | null }[] }>(await send(ctx, "GET", `/jobs/${job.id}/fields`, owner.token));
  assert.equal(values.fields.length, 2);
  run(ctx.db, `UPDATE jobs SET status = 'in_progress' WHERE id = ?`, job.id);
  const blocked = await send(ctx, "POST", `/jobs/${job.id}/complete`, owner.token, {});
  assert.equal(blocked.status, 400);
  assert.match(await blocked.text(), /Gate type/);
  assert.equal((await send(ctx, "PUT", `/jobs/${job.id}/fields`, owner.token, { values: { [gate.id]: "Garage" } })).status, 400, "not a listed choice");
  const saved = await ok<{ fields: { id: string; value: string | null }[] }>(await send(ctx, "PUT", `/jobs/${job.id}/fields`, owner.token, { values: { [gate.id]: "Slide" } }));
  assert.equal(saved.fields.find((f) => f.id === gate.id)?.value, "Slide");
  run(ctx.db, `DELETE FROM job_checklist_items WHERE job_id = ?`, job.id);
  assert.notEqual((await send(ctx, "POST", `/jobs/${job.id}/complete`, owner.token, {})).status, 400);
  await setFeatures(ctx, owner.token, { job_fields: false });
  assert.equal((await send(ctx, "GET", "/job-fields", owner.token)).status, 403);
  assert.deepEqual((await ok<{ fields: unknown[] }>(await send(ctx, "GET", `/jobs/${job.id}/fields`, owner.token))).fields, []);
});

test("batch invoice: several jobs on one invoice, jobs then count as invoiced", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const customer = one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs j WHERE company_id = 'co_fortress' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = j.id) GROUP BY customer_id HAVING COUNT(*) >= 2 LIMIT 1`);
  let customerId = customer?.customer_id;
  if (!customerId) {
    const j = one<{ id: string; customer_id: string }>(ctx.db, `SELECT id, customer_id FROM jobs WHERE company_id = 'co_fortress' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id) LIMIT 1`)!;
    customerId = j.customer_id;
    const dup = await ok<{ job: { id: string } }>(await send(ctx, "POST", `/jobs/${j.id}/duplicate`, owner.token, {}), 201);
    assert.ok(dup);
  }
  run(ctx.db, `UPDATE jobs SET monetary_value = 500 WHERE customer_id = ? AND (monetary_value IS NULL OR monetary_value = 0)`, customerId);
  const list = await ok<{ jobs: { id: string; total: number }[] }>(await send(ctx, "GET", `/customers/${customerId}/uninvoiced-jobs`, owner.token));
  assert.ok(list.jobs.length >= 2, "two jobs to batch");
  const pick = list.jobs.slice(0, 2);
  assert.equal((await send(ctx, "POST", `/customers/${customerId}/batch-invoice`, owner.token, { jobIds: [pick[0]!.id] })).status, 400);
  const created = await ok<{ invoice: { id: string; total: number; lines: { description: string | null }[] } }>(await send(ctx, "POST", `/customers/${customerId}/batch-invoice`, owner.token, { jobIds: pick.map((j) => j.id) }), 201);
  assert.ok(Math.abs(created.invoice.total - (pick[0]!.total + pick[1]!.total)) < 0.01);
  assert.ok(created.invoice.lines.some((l) => /Job /.test(l.description ?? "")));
  const after = await ok<{ jobs: { id: string }[] }>(await send(ctx, "GET", `/customers/${customerId}/uninvoiced-jobs`, owner.token));
  assert.ok(!after.jobs.some((j) => j.id === pick[1]!.id));
  if (after.jobs[0]) {
    run(ctx.db, `UPDATE jobs SET status = 'canceled' WHERE id = ?`, after.jobs[0].id);
    const noCanceled = await ok<{ jobs: { id: string }[] }>(await send(ctx, "GET", `/customers/${customerId}/uninvoiced-jobs`, owner.token));
    assert.ok(!noCanceled.jobs.some((j) => j.id === after.jobs[0]!.id), "canceled jobs aren't offered for batch invoicing (QA R20)");
  }
  const forSecond = await ok<{ invoice: { id: string } | null }>(await send(ctx, "GET", `/jobs/${pick[1]!.id}/invoice`, owner.token));
  assert.equal(forSecond.invoice?.id, created.invoice.id, "the second job finds the batch invoice");
  assert.equal((await send(ctx, "POST", `/customers/${customerId}/batch-invoice`, owner.token, { jobIds: pick.map((j) => j.id) })).status, 409);
});

test("late fees: settings, automatic fee after grace, once only, waive, manual add", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const job = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = 'co_fortress' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id) LIMIT 1`)!;
  run(ctx.db, `UPDATE jobs SET monetary_value = 1000 WHERE id = ?`, job.id);
  const inv = (await ok<{ invoice: { id: string; total: number } }>(await send(ctx, "POST", `/jobs/${job.id}/invoice`, owner.token), 201)).invoice;
  assert.equal(runLateFees(depsOf(ctx), "co_fortress"), 0, "off by default");
  assert.equal((await send(ctx, "PUT", "/settings/late-fees", dawn.token, { kind: "flat", amount: 25 })).status, 403);
  await ok(await send(ctx, "PUT", "/settings/late-fees", owner.token, { kind: "percent", amount: 5, graceDays: 3, repeat: "once" }));
  await setFeatures(ctx, owner.token, { late_fees: true });
  run(ctx.db, `UPDATE invoices SET sent_at = '2026-09-01T12:00:00.000Z', due_date = '2026-10-01' WHERE id = ?`, inv.id);
  const before = one<{ total: number }>(ctx.db, `SELECT total FROM invoices WHERE id = ?`, inv.id)!.total;
  assert.ok(runLateFees(depsOf(ctx), "co_fortress") >= 1);
  const fee = one<{ total: number; lines_json: string }>(ctx.db, `SELECT total, lines_json FROM invoices WHERE id = ?`, inv.id)!;
  assert.ok(Math.abs(fee.total - (before + before * 0.05)) < 0.02, `${before} -> ${fee.total}`);
  assert.match(fee.lines_json, /Late fee/);
  runLateFees(depsOf(ctx), "co_fortress");
  assert.equal(one<{ total: number }>(ctx.db, `SELECT total FROM invoices WHERE id = ?`, inv.id)!.total, fee.total, "once only");
  const waived = await ok<{ invoice: { total: number } }>(await send(ctx, "POST", `/invoices/${inv.id}/late-fee/waive`, owner.token));
  assert.equal(waived.invoice.total, before);
  runLateFees(depsOf(ctx), "co_fortress");
  assert.equal(one<{ total: number }>(ctx.db, `SELECT total FROM invoices WHERE id = ?`, inv.id)!.total, before, "a waived fee isn't added back");
  const manual = await ok<{ invoice: { total: number } }>(await send(ctx, "POST", `/invoices/${inv.id}/late-fee`, owner.token));
  assert.ok(manual.invoice.total > before);
});

test("late fees: a waived fee isn't added back on the timer with 'Every 30 days' either (QA R20)", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const job = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = 'co_fortress' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id) LIMIT 1`)!;
  run(ctx.db, `UPDATE jobs SET monetary_value = 1000 WHERE id = ?`, job.id);
  const inv = (await ok<{ invoice: { id: string; total: number } }>(await send(ctx, "POST", `/jobs/${job.id}/invoice`, owner.token), 201)).invoice;
  await setFeatures(ctx, owner.token, { late_fees: true });
  await ok(await send(ctx, "PUT", "/settings/late-fees", owner.token, { kind: "flat", amount: 25, graceDays: 0, repeat: "monthly", maxFees: 3 }));
  run(ctx.db, `UPDATE invoices SET sent_at = '2026-09-01T12:00:00.000Z', due_date = '2026-10-01' WHERE id = ?`, inv.id);
  const before = one<{ total: number }>(ctx.db, `SELECT total FROM invoices WHERE id = ?`, inv.id)!.total;
  assert.equal(runLateFees(depsOf(ctx), "co_fortress") >= 1, true);
  assert.equal(one<{ total: number }>(ctx.db, `SELECT total FROM invoices WHERE id = ?`, inv.id)!.total, before + 25);
  await ok(await send(ctx, "POST", `/invoices/${inv.id}/late-fee/waive`, owner.token));
  runLateFees(depsOf(ctx), "co_fortress");
  assert.equal(one<{ total: number }>(ctx.db, `SELECT total FROM invoices WHERE id = ?`, inv.id)!.total, before, "waived monthly fee came back");
});

test("merge customers: duplicates found, everything moves, old record goes to Recently deleted", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const keep = one<{ id: string; first_name: string; last_name: string; phone: string | null }>(ctx.db, `SELECT id, first_name, last_name, phone FROM customers WHERE company_id = 'co_fortress' AND phone IS NOT NULL LIMIT 1`)!;
  const created = await ok<{ customer: { id: string } }>(await send(ctx, "POST", "/customers", owner.token, { firstName: keep.first_name, lastName: keep.last_name, phone: "8505550199", email: "dup@example.com" }), 201);
  const dupId = created.customer.id;
  const job = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = 'co_fortress' LIMIT 1`)!;
  run(ctx.db, `UPDATE jobs SET customer_id = ? WHERE id = ?`, dupId, job.id);
  const dups = await ok<{ duplicates: { id: string; reasons: string[] }[] }>(await send(ctx, "GET", `/customers/${dupId}/duplicates`, owner.token));
  assert.ok(dups.duplicates.some((d) => d.id === keep.id && d.reasons.includes("same name")));
  assert.equal((await send(ctx, "POST", `/customers/${dupId}/merge`, adam.token, { intoId: keep.id })).status, 403);
  const merged = await ok<{ moved: Record<string, number> }>(await send(ctx, "POST", `/customers/${dupId}/merge`, owner.token, { intoId: keep.id }));
  assert.ok((merged.moved.jobs ?? 0) >= 1);
  assert.equal(one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs WHERE id = ?`, job.id)!.customer_id, keep.id);
  assert.equal(one(ctx.db, `SELECT id FROM customers WHERE id = ?`, dupId), undefined);
  assert.ok(one(ctx.db, `SELECT id FROM trash WHERE record_id = ?`, dupId));
  const contacts = await ok<{ contacts: { phone: string | null }[] }>(await send(ctx, "GET", `/customers/${keep.id}/contacts`, owner.token));
  assert.ok(contacts.contacts.some((c) => (c.phone ?? "").replace(/\D/g, "").endsWith("8505550199")), "the old number is kept as a contact");
  await ok(await send(ctx, "PATCH", `/customers/${keep.id}/extras`, owner.token, { companyName: "Gulf HOA", billing: { address1: "PO Box 12", city: "Pensacola", state: "FL", postalCode: "32501" } }));
  const extra = await ok<{ companyName: string; billing: { address1: string }; contacts: unknown[] }>(await send(ctx, "POST", `/customers/${keep.id}/contacts`, owner.token, { name: "Pat (wife)", phone: "8505550100" }), 201);
  assert.equal(extra.companyName, "Gulf HOA");
  assert.equal(extra.billing.address1, "PO Box 12");
});

test("estimate checklists and checklist PDFs (signed 15-minute links)", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const est = one<{ id: string }>(ctx.db, `SELECT id FROM estimates WHERE company_id = 'co_fortress' LIMIT 1`)!;
  const tpl = one<{ id: string }>(ctx.db, `SELECT id FROM checklist_templates WHERE company_id = 'co_fortress' LIMIT 1`)!;
  const list = await ok<{ items: { id: string; type: string; done: boolean }[] }>(await send(ctx, "POST", `/estimates/${est.id}/checklist`, owner.token, { templateId: tpl.id }));
  assert.ok(list.items.length > 0);
  const again = await send(ctx, "POST", `/estimates/${est.id}/checklist`, owner.token, { templateId: tpl.id });
  assert.equal(again.status, 409, "adding the same checklist twice doesn't duplicate items (QA R20)");
  const still = await ok<{ items: unknown[] }>(await send(ctx, "GET", `/estimates/${est.id}/checklist`, owner.token));
  assert.equal(still.items.length, list.items.length);
  const first = list.items[0]!;
  const answered = await ok<{ items: { id: string; done: boolean }[] }>(await send(ctx, "PATCH", `/estimate-checklist-items/${first.id}`, owner.token, first.type === "check" ? { done: true } : { value: first.type === "pass_fail" ? "pass" : "ok" }));
  assert.equal(answered.items.find((i) => i.id === first.id)?.done, true);
  const link = await ok<{ url: string }>(await send(ctx, "POST", `/estimates/${est.id}/checklist-pdf`, owner.token));
  const path = new URL(link.url).pathname;
  const pdf = await ctx.app.request(path);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.ok(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString() === "%PDF-");
  assert.equal((await ctx.app.request(path.replace(/.(\.pdf)$/, "x$1"))).status, 404, "tampered link");
  const job = one<{ id: string }>(ctx.db, `SELECT job_id AS id FROM job_checklist_items LIMIT 1`)!;
  const jobLink = await ok<{ url: string }>(await send(ctx, "POST", `/jobs/${job.id}/checklist-pdf`, owner.token));
  assert.equal((await ctx.app.request(new URL(jobLink.url).pathname)).status, 200);
});

test("hide material lines folds materials into one line for the customer; totals unchanged", async () => {
  const folded = foldMaterialLines([
    { name: "Install", qty: 1, unitPrice: 1000, total: 1000, kind: "service" },
    { name: "Flake", qty: 2, unitPrice: 50, total: 100, kind: "material" },
    { name: "Topcoat", qty: 1, unitPrice: 75, total: 75, kind: "material" },
  ]);
  assert.equal(folded.length, 2);
  assert.equal(folded[1]!.name, "Materials");
  assert.equal(folded[1]!.total, 175);
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const est = one<{ public_token: string; id: string }>(ctx.db, `SELECT e.public_token, e.id FROM estimates e JOIN estimate_options o ON o.estimate_id = e.id JOIN estimate_lines l ON l.option_id = o.id WHERE e.company_id = 'co_fortress' AND l.kind = 'material' LIMIT 1`);
  if (!est) return;
  const before = await body<{ estimate: { total: number; options: { lines: { name: string; kind: string }[] }[] } }>(await ctx.app.request(`/public/estimates/${est.public_token}`));
  await setFeatures(ctx, owner.token, { hide_material_lines: true });
  const after = await body<{ estimate: { total: number; options: { lines: { name: string; kind: string }[] }[] } }>(await ctx.app.request(`/public/estimates/${est.public_token}`));
  assert.equal(after.estimate.total, before.estimate.total);
  const materials = after.estimate.options.flatMap((o) => o.lines.filter((l) => l.kind === "material"));
  assert.ok(materials.every((l) => l.name === "Materials"));
  const office = await body<{ estimate: { options: { lines: { kind: string; name: string }[] }[] } }>(await send(ctx, "GET", `/estimates/${est.id}`, owner.token));
  assert.ok(office.estimate.options.flatMap((o) => o.lines).some((l) => l.kind === "material" && l.name !== "Materials"), "office still sees each material");
});

test("photo markup, team schedule for techs, leaderboard, language, delivery alerts", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const job = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = 'co_fortress' LIMIT 1`)!;
  let photo = one<{ id: string }>(ctx.db, `SELECT id FROM photos WHERE company_id = 'co_fortress' LIMIT 1`);
  if (!photo) {
    run(ctx.db, `INSERT INTO photos (id, company_id, job_id, category, storage_path, content_type, created_at) VALUES ('ph_t', 'co_fortress', ?, 'before', '/tmp/x.jpg', 'image/jpeg', '2026-10-22T15:00:00Z')`, job.id);
    photo = { id: "ph_t" };
  }
  const saved = await ok<{ strokes: { color: string; points: number[][] }[] }>(await send(ctx, "PUT", `/photo-markup/job/${photo.id}`, owner.token, { strokes: [{ color: "#ff3b30", width: 5, points: [[0.1, 0.1], [0.5, 2]] }, { color: "bogus", points: [] }] }));
  assert.equal(saved.strokes.length, 1);
  assert.deepEqual(saved.strokes[0]!.points[1], [0.5, 1], "points clamp to the photo");
  const lookup = await ok<{ markups: Record<string, unknown[]> }>(await send(ctx, "POST", `/photo-markup/job/lookup`, owner.token, { ids: [photo.id] }));
  assert.equal(lookup.markups[photo.id]?.length, 1);
  // Team schedule: techs need the switch.
  assert.equal((await send(ctx, "GET", "/schedule/team", adam.token)).status, 403);
  await setFeatures(ctx, owner.token, { techs_full_schedule: true, tech_leaderboard: true });
  const sched = await ok<{ jobs: Record<string, unknown>[] }>(await send(ctx, "GET", "/schedule/team?from=2026-10-20&days=7", adam.token));
  assert.ok(sched.jobs.every((j) => !("monetaryValue" in j) && !("phone" in j)));
  // Leaderboard: techs see ranks, no money.
  const board = await ok<{ canSeeMoney: boolean; people: Record<string, unknown>[] }>(await send(ctx, "GET", "/reports/leaderboard?period=this_year", adam.token));
  assert.equal(board.canSeeMoney, false);
  assert.ok(board.people.every((p) => !("revenue" in p)));
  const ownerBoard = await ok<{ canSeeMoney: boolean }>(await send(ctx, "GET", "/reports/leaderboard?period=this_year", owner.token));
  assert.equal(ownerBoard.canSeeMoney, true);
  // Language.
  await ok(await send(ctx, "PUT", "/me/language", adam.token, { language: "es" }));
  assert.equal((await body<{ language: string }>(await send(ctx, "GET", "/auth/me", adam.token))).language, "es");
  await setFeatures(ctx, owner.token, { spanish: false });
  assert.equal((await body<{ language: string }>(await send(ctx, "GET", "/auth/me", adam.token))).language, "en", "switch off = English");
  // Delivery alert once per failed message.
  const msg = one<{ id: string }>(ctx.db, `SELECT id FROM messages WHERE company_id = 'co_fortress' LIMIT 1`);
  if (msg) {
    run(ctx.db, `UPDATE messages SET status = 'failed', created_at = ? WHERE id = ?`, ctx.now.value.toISOString(), msg.id);
    assert.equal(await runDeliveryAlerts(depsOf(ctx), "co_fortress"), 1);
    assert.equal(await runDeliveryAlerts(depsOf(ctx), "co_fortress"), 0);
  }
});

test("a refund doesn't push 'Payment received $-10.00' to the office (QA R20)", async () => {
  const ctx = createContext();
  const deps = depsOf(ctx);
  await runPushWatch(deps, "co_fortress");
  const later = new Date(Date.now() + 60_000).toISOString();
  run(ctx.db, `INSERT INTO payments (id, company_id, invoice_id, purpose, method, provider, amount, status, created_at) VALUES ('pay_qa_refund', 'co_fortress', NULL, 'refund', 'card', 'demo', -10, 'succeeded', ?)`, later);
  run(ctx.db, `INSERT INTO payments (id, company_id, invoice_id, purpose, method, provider, amount, status, created_at) VALUES ('pay_qa_paid', 'co_fortress', NULL, 'invoice', 'card', 'demo', 25, 'succeeded', ?)`, later);
  await runPushWatch(deps, "co_fortress");
  const titles = (one<{ t: string }>(ctx.db, `SELECT group_concat(title, '|') AS t FROM push_log WHERE kind = 'payment_received'`)?.t ?? "");
  assert.ok(!/-10/.test(titles), titles);
  assert.ok(/25\.00/.test(titles), "a real payment still alerts");
});
