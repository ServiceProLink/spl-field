import assert from "node:assert/strict";
import test from "node:test";
import { many, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;

function outboxCount(db: ReturnType<typeof createContext>["db"], companyId?: string) {
  const rows = companyId
    ? many<{ n: number }>(db, `SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?`, companyId)
    : many<{ n: number }>(db, `SELECT COUNT(*) AS n FROM outbox_messages`);
  return rows[0]?.n ?? 0;
}

test("marketing is office-only and never sends campaigns or review texts", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const beforeOutbox = outboxCount(ctx.db);
  const beforeGhl = ctx.ghl.messages.length;

  const field = await ctx.app.request("/marketing", { headers: auth(adam.token) });
  assert.equal(field.status, 403);
  const fieldBody = await body<{ error: { code: string } }>(field);
  assert.equal(fieldBody.error.code, "FORBIDDEN");

  const overviewRes = await ctx.app.request("/marketing", { headers: auth(dawn.token) });
  assert.equal(overviewRes.status, 200);
  const overview = await body<{
    reviews: { reviewUrl: string; fortressReviewUrl: string; pendingCount: number };
    campaigns: { draftCount: number };
    website: { bookingUrl: string; status: string };
    booking: { providerStatus: string };
  }>(overviewRes);
  assert.equal(overview.reviews.reviewUrl, "https://reviewfortress.com");
  assert.equal(overview.reviews.fortressReviewUrl, "https://reviewfortress.com");
  assert.equal(overview.website.bookingUrl, "http://web.test/booking");
  assert.ok(overview.booking.providerStatus);

  const createdRes = await ctx.app.request("/marketing/campaigns", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ name: "Spring garage special", channel: "text", body: "This is a draft only.", audience: "past customers" }),
  });
  assert.equal(createdRes.status, 201);
  const created = await body<{ campaign: { id: string; status: string; sendable: boolean; channel: string } }>(createdRes);
  assert.equal(created.campaign.status, "draft");
  assert.equal(created.campaign.sendable, false);
  assert.equal(created.campaign.channel, "text");

  const submitted = await body<{ campaign: { status: string }; sent: boolean; notice: string }>(
    await ctx.app.request(`/marketing/campaigns/${created.campaign.id}/submit-for-approval`, { method: "POST", headers: auth(dawn.token) }),
  );
  assert.equal(submitted.campaign.status, "awaiting_approval");
  assert.equal(submitted.sent, false);
  assert.match(submitted.notice, /needs approval/i);

  const sendRes = await ctx.app.request(`/marketing/campaigns/${created.campaign.id}/send`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(sendRes.status, 403);
  const sendBody = await body<{ error: { code: string; message: string } }>(sendRes);
  assert.equal(sendBody.error.code, "SEND_DISABLED");
  assert.match(sendBody.error.message, /nothing was sent/i);

  const fieldSend = await ctx.app.request(`/marketing/campaigns/${created.campaign.id}/send`, { method: "POST", headers: auth(adam.token) });
  assert.equal(fieldSend.status, 403);

  assert.equal(outboxCount(ctx.db), beforeOutbox);
  assert.equal(ctx.ghl.messages.length, beforeGhl);

  const job = many<{ id: string; company_id: string }>(ctx.db, `SELECT id, company_id FROM jobs LIMIT 1`)[0];
  assert.ok(job);
  run(ctx.db, `UPDATE jobs SET status = 'complete', completed_at = ? WHERE id = ?`, "2026-10-20T18:00:00.000Z", job.id);

  const reviews = await body<{ reviewUrl: string; jobs: { jobId: string }[]; notice: string }>(
    await ctx.app.request("/marketing/reviews", { headers: auth(dawn.token) }),
  );
  assert.ok(reviews.jobs.some((item) => item.jobId === job.id));
  assert.match(reviews.notice, /does not send/i);

  const preview = await body<{ body: string; sent: boolean; reviewUrl: string }>(
    await ctx.app.request(`/marketing/reviews/${job.id}/preview`, { headers: auth(dawn.token) }),
  );
  assert.equal(preview.sent, false);
  assert.match(preview.body, /reviewfortress\.com/);
  assert.equal(preview.reviewUrl, "https://reviewfortress.com");
  assert.equal(outboxCount(ctx.db), beforeOutbox);
  assert.equal(ctx.ghl.messages.length, beforeGhl);

  const savedUrl = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ reviewUrl: "https://example.com/reviews" }),
  });
  assert.equal(savedUrl.status, 200);
  const customPreview = await body<{ reviewUrl: string; body: string }>(
    await ctx.app.request(`/marketing/reviews/${job.id}/preview`, { headers: auth(dawn.token) }),
  );
  assert.equal(customPreview.reviewUrl, "https://example.com/reviews");
  assert.match(customPreview.body, /example\.com\/reviews/);

  run(ctx.db, `UPDATE companies SET name = ?, slug = ?, review_url = NULL WHERE id = ?`, "Demo Floor Coatings", "demo", job.company_id);
  const other = await body<{ reviews: { reviewUrl: string } }>(await ctx.app.request("/marketing", { headers: auth(dawn.token) }));
  assert.equal(other.reviews.reviewUrl, "");


  const badUrl = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ reviewUrl: "http://insecure.example" }),
  });
  assert.equal(badUrl.status, 400);

  const site = await body<{ url: string | null; bookingUrl: string; status: string }>(
    await ctx.app.request("/marketing/website", { headers: auth(dawn.token) }),
  );
  assert.equal(site.bookingUrl, "http://web.test/booking");

  const auto = await ctx.app.request("/marketing/reviews/settings", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ autoRequest: true }),
  });
  // Seed may or may not already have AI settings. Either toggle succeeds or the screen reports it's not set up — never queues a send.
  assert.ok(auto.status === 200 || auto.status === 409, `unexpected auto-request status ${auto.status}`);
  assert.equal(outboxCount(ctx.db), beforeOutbox);
  assert.equal(ctx.ghl.messages.length, beforeGhl);
});

test("campaign composer validates and stays on drafts", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const missing = await ctx.app.request("/marketing/campaigns", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ name: "Empty body", channel: "email" }),
  });
  assert.equal(missing.status, 400);

  const created = await body<{ campaign: { id: string; status: string } }>(
    await ctx.app.request("/marketing/campaigns", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ name: "Email draft", channel: "email", subject: "A note", body: "Hello from the office." }),
    }),
  );
  await ctx.app.request(`/marketing/campaigns/${created.campaign.id}/submit-for-approval`, { method: "POST", headers: auth(dawn.token) });
  const edited = await body<{ campaign: { status: string; body: string } }>(
    await ctx.app.request(`/marketing/campaigns/${created.campaign.id}`, {
      method: "PATCH",
      headers: auth(dawn.token),
      body: JSON.stringify({ body: "Updated copy, still a draft." }),
    }),
  );
  assert.equal(edited.campaign.status, "draft");
  assert.equal(edited.campaign.body, "Updated copy, still a draft.");
  assert.equal(outboxCount(ctx.db), 0);
});
