/**
 * Photos for every role (Dec 7, 2026): job photos (Before / Prep / During / After / Issue, caption, issue note), estimate photos
 * (Site / Measurement / Issue) that carry onto the job, field techs limited to their own jobs and estimates, the office issue list
 * (no customer message), and issue photos never shown to the customer.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { many, one } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const ADAM = "lukekeenum@gmail.com"; // field tech on the Gulf Breeze crew
const JUSTIN = "concrete0079@gmail.com"; // field tech, not on any crew
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
type Ctx = ReturnType<typeof createContext>;

async function req(ctx: Ctx, token: string | null, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: token ? auth(token) : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text, res };
}
const photo = (extra: Record<string, unknown> = {}) => ({ contentType: "image/png", dataBase64: PNG, ...extra });

function adamJob(ctx: Ctx): string {
  const row = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = ? AND crew_id = ? ORDER BY created_at LIMIT 1`, IDS.company, IDS.crew);
  assert.ok(row, "seed has a job on Adam's crew");
  return row!.id;
}
function strangerJob(ctx: Ctx): string {
  const row = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = ? AND (crew_id IS NULL OR crew_id <> ?) LIMIT 1`, IDS.company, IDS.crew);
  assert.ok(row, "seed has a job that isn't on Adam's crew");
  return row!.id;
}

test("every role can add job photos in every category; issue photos need a note; captions are kept", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, ADAM);
  const jobId = adamJob(ctx);
  const outbox = many(ctx.db, `SELECT id FROM outbox_messages`).length;
  for (const [who, token] of [["owner", owner.token], ["office", dawn.token], ["field", adam.token]] as const) {
    for (const category of ["before", "during", "after"]) {
      const r = await req(ctx, token, "POST", `/jobs/${jobId}/photos`, photo({ category, caption: `${who} ${category}` }));
      assert.equal(r.status, 201, `${who} ${category}: ${r.text}`);
      assert.equal(r.data.photo.category, category);
    }
    const noNote = await req(ctx, token, "POST", `/jobs/${jobId}/photos`, photo({ category: "issue" }));
    assert.equal(noNote.status, 400, "issue without a note");
    assert.equal(noNote.data.error.code, "NOTE_REQUIRED");
    const issue = await req(ctx, token, "POST", `/jobs/${jobId}/photos`, photo({ category: "issue", caption: `${who}: peeling at the door` }));
    assert.equal(issue.status, 201, issue.text);
  }
  const detail = await req(ctx, adam.token, "GET", `/jobs/${jobId}`);
  const photos = detail.data.job?.photos ?? detail.data.photos;
  assert.ok(photos.length >= 12);
  assert.ok(photos.some((p: any) => p.category === "issue" && p.caption === "field: peeling at the door" && p.takenByName));
  assert.ok(photos.some((p: any) => p.category === "after" && p.caption === "owner after"));
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, outbox, "photos never text or email the customer");
  const bad = await req(ctx, adam.token, "POST", `/jobs/${jobId}/photos`, { contentType: "application/pdf", dataBase64: PNG, category: "before" });
  assert.equal(bad.status, 400);
});

test("field techs only add and see photos on their own jobs", async () => {
  const ctx = createContext();
  const adam = await login(ctx.app, ADAM);
  const justin = await login(ctx.app, JUSTIN);
  const mine = adamJob(ctx);
  const other = strangerJob(ctx);
  assert.equal((await req(ctx, adam.token, "POST", `/jobs/${other}/photos`, photo({ category: "before" }))).status, 404);
  assert.equal((await req(ctx, justin.token, "POST", `/jobs/${mine}/photos`, photo({ category: "before" }))).status, 404);
  const added = await req(ctx, adam.token, "POST", `/jobs/${mine}/photos`, photo({ category: "before" }));
  assert.equal(added.status, 201);
  assert.equal((await req(ctx, justin.token, "GET", `/photos/${added.data.photo.id}/content`)).status, 404);
  const content = await req(ctx, adam.token, "GET", `/photos/${added.data.photo.id}/content`);
  assert.equal(content.status, 200);
  assert.equal(content.res.headers.get("content-type"), "image/png");
});

test("issue photos land in the office's issue list (not for field techs), can be handled, and never go to the customer", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, ADAM);
  const jobId = adamJob(ctx);
  assert.equal((await req(ctx, dawn.token, "GET", "/photo-issues")).data.count, 0);
  const normal = await req(ctx, adam.token, "POST", `/jobs/${jobId}/photos`, photo({ category: "after", caption: "Finished" }));
  const issue = await req(ctx, adam.token, "POST", `/jobs/${jobId}/photos`, photo({ category: "issue", caption: "Moisture coming up near the drain" }));
  assert.equal(issue.status, 201);
  for (const token of [owner.token, dawn.token]) {
    const list = await req(ctx, token, "GET", "/photo-issues");
    assert.equal(list.status, 200);
    assert.equal(list.data.count, 1);
    assert.equal(list.data.issues[0].kind, "job");
    assert.equal(list.data.issues[0].targetId, jobId);
    assert.equal(list.data.issues[0].note, "Moisture coming up near the drain");
    assert.ok(list.data.issues[0].number);
  }
  assert.equal((await req(ctx, adam.token, "GET", "/photo-issues")).status, 403);
  assert.equal((await req(ctx, adam.token, "POST", `/photo-issues/job/${issue.data.photo.id}/resolve`)).status, 403);
  // The customer's shared page and share-photo link never include issue photos.
  const { renderSharePage, sharePhoto } = await import("../src/publicPage");
  const { ensureShareLink } = await import("../src/services/stageSync");
  const link = ensureShareLink(ctx.db, IDS.company, jobId, ctx.now.value, "https://example.test");
  const token = link.split("/").pop()!.split("?")[0];
  const page = renderSharePage(ctx.db, token) as { status: number; html: string };
  assert.ok(page.html.includes(normal.data.photo.id));
  assert.ok(!page.html.includes(issue.data.photo.id), "issue photo is internal");
  assert.equal(sharePhoto(ctx.db, token, issue.data.photo.id), null);
  assert.ok(sharePhoto(ctx.db, token, normal.data.photo.id));
  const handled = await req(ctx, dawn.token, "POST", `/photo-issues/job/${issue.data.photo.id}/resolve`);
  assert.equal(handled.status, 200);
  assert.equal(handled.data.count, 0);
});

test("estimate photos: the estimator or anyone on the estimate adds them; they carry onto the job when it is copied", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, ADAM);
  const justin = await login(ctx.app, JUSTIN);
  const customer = many<{ id: string }>(ctx.db, `SELECT id FROM customers WHERE company_id = ? LIMIT 1`, IDS.company)[0];
  const created = await req(ctx, dawn.token, "POST", "/estimates", { customerId: customer.id, firstName: "Sam", assigneeUserId: IDS.adam });
  assert.equal(created.status, 201, created.text);
  const estimateId = created.data.estimate.id;
  const outbox = many(ctx.db, `SELECT id FROM outbox_messages`).length;
  // Office, and the assigned estimator, can add. A field tech who isn't on it can't even see it.
  assert.equal((await req(ctx, dawn.token, "POST", `/estimates/${estimateId}/photos`, photo({ category: "site", caption: "Garage front" }))).status, 201);
  assert.equal((await req(ctx, adam.token, "POST", `/estimates/${estimateId}/photos`, photo({ category: "measurement", caption: "Tape on the back wall" }))).status, 201);
  assert.equal((await req(ctx, adam.token, "POST", `/estimates/${estimateId}/photos`, photo({ category: "issue" }))).status, 400);
  const issue = await req(ctx, adam.token, "POST", `/estimates/${estimateId}/photos`, photo({ category: "issue", caption: "Old coating peeling, needs grinding" }));
  assert.equal(issue.status, 201, issue.text);
  assert.equal((await req(ctx, justin.token, "POST", `/estimates/${estimateId}/photos`, photo({ category: "site" }))).status, 404);
  assert.equal((await req(ctx, justin.token, "GET", `/estimates/${estimateId}/photos`)).status, 404);
  assert.equal((await req(ctx, justin.token, "GET", `/estimate-photos/${issue.data.photo.id}/content`)).status, 404);
  const list = await req(ctx, adam.token, "GET", `/estimates/${estimateId}/photos`);
  assert.equal(list.data.photos.length, 3);
  assert.deepEqual(list.data.photos.map((p: any) => p.category), ["site", "measurement", "issue"]);
  assert.equal((await req(ctx, adam.token, "GET", `/estimate-photos/${list.data.photos[0].id}/content`)).status, 200);
  assert.equal((await req(ctx, dawn.token, "GET", "/photo-issues")).data.issues.some((i: any) => i.kind === "estimate" && i.note.includes("peeling")), true);

  // Won: the office copies the estimate to a job and the photos come along.
  const copied = await req(ctx, dawn.token, "POST", `/estimates/${estimateId}/copy`);
  assert.ok(copied.status < 300, copied.text);
  const jobId = copied.data.jobId ?? copied.data.job?.id;
  assert.ok(jobId, copied.text);
  const carried = many<any>(ctx.db, `SELECT category, caption, origin_category, origin_estimate_id, storage_path FROM photos WHERE job_id = ? ORDER BY created_at`, jobId);
  assert.equal(carried.length, 3);
  assert.deepEqual(carried.map((p) => p.origin_category), ["site", "measurement", "issue"]);
  assert.deepEqual(carried.map((p) => p.category), ["before", "before", "issue"]);
  assert.ok(carried.every((p) => p.origin_estimate_id === estimateId && existsSync(p.storage_path)));
  assert.ok(carried.some((p) => p.caption === "Tape on the back wall"));
  const issues = (await req(ctx, dawn.token, "GET", "/photo-issues")).data;
  assert.equal(issues.count, 1, "the issue shows once, on the job");
  assert.equal(issues.issues[0].kind, "job");
  // Copying again doesn't duplicate, and a photo added after the job exists goes on the job too.
  await req(ctx, dawn.token, "POST", `/estimates/${estimateId}/copy`);
  assert.equal(many(ctx.db, `SELECT id FROM photos WHERE job_id = ?`, jobId).length, 3);
  assert.equal((await req(ctx, dawn.token, "POST", `/estimates/${estimateId}/photos`, photo({ category: "site", caption: "Late one" }))).status, 201);
  assert.equal(many(ctx.db, `SELECT id FROM photos WHERE job_id = ?`, jobId).length, 4);
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, outbox, "nothing was sent to the customer");
});
