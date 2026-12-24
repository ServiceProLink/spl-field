import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function fortressJob(ctx: ReturnType<typeof createContext>) {
  const row = one<{ id: string; customer_id: string }>(ctx.db, `SELECT id, customer_id FROM jobs WHERE company_id = ? AND crew_id = ? ORDER BY created_at LIMIT 1`, IDS.company, IDS.crew);
  assert.ok(row);
  return row!;
}

test("crews can tag Before, Prep, and After photos; missing shots warn without blocking Finish", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const job = fortressJob(ctx);

  const before = await json<{ photo: { id: string; category: string } }>(
    await ctx.app.request(`/jobs/${job.id}/photos`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "before" }) }),
  );
  assert.equal(before.photo.category, "before");
  const prep = await json<{ photo: { id: string; category: string } }>(
    await ctx.app.request(`/jobs/${job.id}/photos`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "prep" }) }),
  );
  assert.equal(prep.photo.category, "prep");

  const tagged = await json<{ category: string; job: { photoChecklist: { warning: string | null; hasBefore: boolean; hasAfter: boolean } } }>(
    await ctx.app.request(`/photos/${prep.photo.id}`, { method: "PATCH", headers: auth(adam.token), body: JSON.stringify({ category: "after" }) }),
  );
  assert.equal(tagged.category, "after");
  assert.equal(tagged.job.photoChecklist.hasBefore, true);
  assert.equal(tagged.job.photoChecklist.hasAfter, true);
  assert.equal(tagged.job.photoChecklist.warning, null);

  const detail = await json<{ job: { photoChecklist: { warning: string | null } } }>(await ctx.app.request(`/jobs/${job.id}`, { headers: auth(dawn.token) }));
  assert.equal(detail.job.photoChecklist.warning, null);

  run(ctx.db, `UPDATE jobs SET status = 'in_progress' WHERE id = ?`, job.id);
  run(ctx.db, `UPDATE job_checklist_items SET completed = 1, reading_value = COALESCE(reading_value, '3') WHERE job_id = ?`, job.id);
  const finished = await ctx.app.request(`/jobs/${job.id}/complete`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ override: true, notifyCustomer: false }) });
  assert.equal(finished.status, 200);
  const done = await json<{ photoWarning: string | null; job: { status: string }; marketing: { posts: { google: { body: string } | null } } }>(finished);
  assert.equal(done.job.status, "complete");
  assert.ok(done.marketing.posts.google?.body);
});

test("missing Before or After is a warning and Finish still succeeds", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = fortressJob(ctx);
  run(ctx.db, `UPDATE jobs SET status = 'in_progress' WHERE id = ?`, job.id);
  const finished = await ctx.app.request(`/jobs/${job.id}/complete`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ override: true, notifyCustomer: false }) });
  assert.equal(finished.status, 200);
  const done = await json<{ photoWarning: string | null; job: { status: string } }>(finished);
  assert.equal(done.job.status, "complete");
  assert.match(done.photoWarning ?? "", /Before/);
  assert.match(done.photoWarning ?? "", /After/);
  assert.match(done.photoWarning ?? "", /still close the job/);
});

test("Build Before/After Graphic stays inside the company and drafts contractor copy", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = fortressJob(ctx);
  run(ctx.db, `UPDATE jobs SET city = 'Gulf Breeze', area_type = 'garage', color = 'Domino', status = 'complete', completed_at = ? WHERE id = ?`, ctx.now.value.toISOString(), job.id);

  const before = await json<{ photo: { id: string } }>(
    await ctx.app.request(`/jobs/${job.id}/photos`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "before" }) }),
  );
  const after = await json<{ photo: { id: string } }>(
    await ctx.app.request(`/jobs/${job.id}/photos`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "after" }) }),
  );
  const built = await ctx.app.request(`/jobs/${job.id}/marketing/collage`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ beforePhotoId: before.photo.id, afterPhotoId: after.photo.id }),
  });
  assert.equal(built.status, 201);
  const collage = await json<{ collage: { id: string; contentType: string } }>(built);
  assert.equal(collage.collage.contentType, "image/png");
  const image = await ctx.app.request(`/jobs/${job.id}/marketing/collage/${collage.collage.id}/content?access_token=${dawn.token}`);
  assert.equal(image.status, 200);
  const bytes = Buffer.from(await image.arrayBuffer());
  assert.equal(bytes[0], 0x89);
  assert.ok(bytes.length > 100);

  const drafts = await json<{ posts: { google: { body: string }; facebook: { body: string } } }>(
    await ctx.app.request(`/jobs/${job.id}/marketing/posts`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({}) }),
  );
  assert.match(drafts.posts.google.body, /Gulf Breeze/);
  assert.match(drafts.posts.google.body, /garage floor/);
  assert.match(drafts.posts.google.body, /Domino/);
  assert.doesNotMatch(drafts.posts.google.body, /franchise/i);
  assert.doesNotMatch(drafts.posts.facebook.body, /24 hours|48 hours|expansion joint/i);
  assert.doesNotMatch(drafts.posts.facebook.body, /thrilled|look no further|transform your/i);

  const other = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Other Coatings", ownerName: "Other Owner", email: "other-mkt@example.com", password: "correct horse battery", phone: "(850) 555-0101", city: "Mobile", state: "AL", postalCode: "36602", timezone: "America/Chicago", acceptTerms: true }),
  });
  assert.equal(other.status, 201);
  const otherToken = (await json<{ token: string }>(other)).token;
  assert.equal((await ctx.app.request(`/jobs/${job.id}/marketing`, { headers: auth(otherToken) })).status, 404);
  assert.equal((await ctx.app.request(`/jobs/${job.id}/marketing/collage/${collage.collage.id}/content?access_token=${otherToken}`)).status, 404);
  assert.equal((await ctx.app.request(`/photos/${before.photo.id}`, { method: "PATCH", headers: auth(otherToken), body: JSON.stringify({ category: "after" }) })).status, 404);
});

test("Send Review Request uses the company Google Review URL and never asks twice", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = fortressJob(ctx);
  run(ctx.db, `UPDATE jobs SET status = 'complete', completed_at = ?, review_requested_at = NULL WHERE id = ?`, ctx.now.value.toISOString(), job.id);
  run(ctx.db, `UPDATE customers SET phone = ?, sms_opted_out = 0 WHERE id = ?`, "(850) 555-0144", job.customer_id);

  const saved = await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ reviewUrl: "https://g.page/r/fortress-review" }) });
  assert.equal(saved.status, 200);

  const preview = await json<{ preview: { reviewUrl: string; alreadyRequested: boolean; sms: { body: string } } }>(
    await ctx.app.request(`/jobs/${job.id}/review-request`, { headers: auth(dawn.token) }),
  );
  assert.equal(preview.preview.reviewUrl, "https://g.page/r/fortress-review");
  assert.equal(preview.preview.alreadyRequested, false);
  assert.match(preview.preview.sms.body, /g\.page\/r\/fortress-review/);

  const first = await json<{ alreadyRequested: boolean; preview: { alreadyRequested: boolean } }>(
    await ctx.app.request(`/jobs/${job.id}/review-request`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({}) }),
  );
  assert.equal(first.alreadyRequested, false);
  assert.equal(first.preview.alreadyRequested, true);
  const stamp = one<{ review_requested_at: string | null }>(ctx.db, `SELECT review_requested_at FROM jobs WHERE id = ?`, job.id)?.review_requested_at;
  assert.ok(stamp);

  const second = await json<{ alreadyRequested: boolean; sent: boolean; notice: string }>(
    await ctx.app.request(`/jobs/${job.id}/review-request`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({}) }),
  );
  assert.equal(second.alreadyRequested, true);
  assert.equal(second.sent, false);
  assert.match(second.notice, /already went out/i);
  const messages = many<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE job_id = ? AND dedupe_key = ?`, job.id, `review_request:${job.id}`);
  assert.equal(messages[0]?.n, 1);
});

test("review request includes a clean after photo link when consent and an After shot are present", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = fortressJob(ctx);
  run(ctx.db, `UPDATE jobs SET status = 'complete', completed_at = ?, review_requested_at = NULL, photo_marketing_consent = 1 WHERE id = ?`, ctx.now.value.toISOString(), job.id);
  run(ctx.db, `UPDATE customers SET phone = ?, email = ?, sms_opted_out = 0 WHERE id = ?`, "(850) 555-0144", "morgan.sample@example.com", job.customer_id);
  await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ reviewUrl: "https://g.page/r/fortress-review", estimatePhotoRelease: true }) });
  const after = await json<{ photo: { id: string } }>(
    await ctx.app.request(`/jobs/${job.id}/photos`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "after" }) }),
  );
  assert.ok(after.photo.id);

  const preview = await json<{ preview: { sms: { body: string }; email: { body: string; html: string }; afterPhoto: { downloadUrl: string; viewUrl: string; photoId: string } | null } }>(
    await ctx.app.request(`/jobs/${job.id}/review-request`, { headers: auth(dawn.token) }),
  );
  assert.ok(preview.preview.afterPhoto);
  assert.equal(preview.preview.afterPhoto?.photoId, after.photo.id);
  assert.match(preview.preview.sms.body, /Save the photo:/);
  assert.match(preview.preview.sms.body, /attach it to your Google review/);
  assert.match(preview.preview.email.html, /<img /);
  assert.match(preview.preview.email.html, /Save the finished floor photo/);
  assert.doesNotMatch(preview.preview.sms.body, /before-after|collage/i);

  const token = preview.preview.afterPhoto!.downloadUrl.split("/public/after-photos/")[1]?.split("?")[0];
  assert.ok(token);
  const file = await ctx.app.request(`/public/after-photos/${token}?download=1`);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition") ?? "", /attachment/);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes[0], 0x89);

  const marketing = await json<{ afterPhoto: { id: string } | null; posts: { google: { photo: { kind: string } | null } | null } }>(
    await ctx.app.request(`/jobs/${job.id}/marketing/posts`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({}) }),
  );
  assert.equal(marketing.afterPhoto?.id, after.photo.id);
  assert.equal(marketing.posts.google?.photo?.kind, "clean_after");

  await ctx.app.request(`/jobs/${job.id}/marketing/consent`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ consent: false }) });
  const hidden = await json<{ preview: { afterPhoto: unknown; sms: { body: string } } }>(
    await ctx.app.request(`/jobs/${job.id}/review-request`, { headers: auth(dawn.token) }),
  );
  assert.equal(hidden.preview.afterPhoto, null);
  assert.doesNotMatch(hidden.preview.sms.body, /Save the photo:/);
  assert.equal((await ctx.app.request(`/public/after-photos/${token}`)).status, 404);
});
