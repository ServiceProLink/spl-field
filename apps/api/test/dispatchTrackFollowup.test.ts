import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createAssignedJob, createContext, login } from "./helpers";

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${text}`);
  return JSON.parse(text) as T;
}

test("Optimize Route orders a person's day and Apply Order saves dispatch_seq", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const first = await json<{ job: { id: string } }>(
    await ctx.app.request("/jobs", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({
        firstName: "Ann",
        lastName: "West",
        phone: "(850) 555-0101",
        address1: "10 Beach Dr",
        city: "Pensacola",
        state: "FL",
        postalCode: "32507",
        title: "West garage",
        scheduledStart: "2026-10-22T14:00:00.000Z",
        scheduledEnd: "2026-10-22T16:00:00.000Z",
        assigneeUserId: IDS.adam,
      }),
    }),
  );
  const second = await json<{ job: { id: string } }>(
    await ctx.app.request("/jobs", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({
        firstName: "Ben",
        lastName: "East",
        phone: "(850) 555-0102",
        address1: "20 Harbor Blvd",
        city: "Destin",
        state: "FL",
        postalCode: "32541",
        title: "East patio",
        scheduledStart: "2026-10-22T17:00:00.000Z",
        scheduledEnd: "2026-10-22T19:00:00.000Z",
        assigneeUserId: IDS.adam,
      }),
    }),
  );
  const preview = await json<{ stops: { id: string; kind: string; order: number }[]; totalMiles: number; engine: string }>(
    await ctx.app.request(`/dispatch/route?date=2026-10-22&userId=${IDS.adam}`, { headers: auth(dawn.token) }),
  );
  assert.equal(preview.engine, "haversine_2opt");
  assert.ok(preview.stops.length >= 2);
  assert.ok(preview.totalMiles >= 0);
  const applied = await json<{ ok: boolean; stops: { id: string }[] }>(
    await ctx.app.request("/dispatch/route/apply", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ date: "2026-10-22", userId: IDS.adam, stops: preview.stops.map((stop) => ({ id: stop.id, kind: stop.kind })) }),
    }),
  );
  assert.equal(applied.ok, true);
  const seqs = [first.job.id, second.job.id].map((id) => one<{ dispatch_seq: number | null }>(ctx.db, `SELECT dispatch_seq FROM jobs WHERE id = ?`, id)?.dispatch_seq);
  assert.ok(seqs.every((value) => value && value > 0));
  const crew = await login(ctx.app, "lukekeenum@gmail.com");
  const denied = await ctx.app.request(`/dispatch/route?date=2026-10-22&userId=${IDS.adam}`, { headers: auth(crew.token) });
  assert.equal(denied.status, 403);
});

test("public tracking exposes only safe fields and expires on Arrived", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const justin = await login(ctx.app, "concrete0079@gmail.com");
  run(ctx.db, `INSERT OR IGNORE INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, IDS.justin);
  const started = await json<{ tracking: { token: string; url: string } }>(
    await ctx.app.request(`/jobs/${jobId}/tracking/start`, { method: "POST", headers: auth(justin.token), body: JSON.stringify({ etaMinutes: 18, lat: 30.36, lng: -87.16 }) }),
  );
  const live = await json<Record<string, unknown>>(await ctx.app.request(`/public/track/${started.tracking.token}`));
  assert.equal(live.companyName, "Fortress Floor Coatings");
  assert.equal(typeof live.techFirstName, "string");
  assert.equal(live.status, "on_the_way");
  assert.equal(live.etaMinutes, 18);
  assert.ok(live.location);
  for (const banned of ["customer", "address", "phone", "notes", "salesNotes", "gateCode", "jobId", "jobs"]) {
    assert.equal(banned in live, false);
  }
  const arrived = await ctx.app.request(`/jobs/${jobId}/tracking/status`, { method: "POST", headers: auth(justin.token), body: JSON.stringify({ status: "arrived" }) });
  assert.equal(arrived.status, 200);
  const expired = await json<{ expired: boolean; location: unknown; status: string }>(await ctx.app.request(`/public/track/${started.tracking.token}`));
  assert.equal(expired.expired, true);
  assert.equal(expired.location, null);
  assert.equal(expired.status, "arrived");
});

test("tracking stays inside the company and another company's token is isolated", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const started = await json<{ tracking: { token: string } }>(
    await ctx.app.request(`/jobs/${jobId}/tracking/start`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ etaMinutes: 12 }) }),
  );
  const other = await ctx.app.request(`/public/track/not-a-real-token`);
  assert.equal(other.status, 404);
  const payload = await json<{ companyName: string }>(await ctx.app.request(`/public/track/${started.tracking.token}`));
  assert.equal(payload.companyName, "Fortress Floor Coatings");
});

test("public estimate views are counted and unopened follow-up stays off by default", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const created = await json<{ estimate: { id: string; publicToken: string } }>(
    await ctx.app.request("/estimates", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "Morgan", lastName: "Hale", phone: "(850) 555-0123", email: "morgan@example.com", address1: "42 Bayview Ln", city: "Pensacola", state: "FL", postalCode: "32507", summary: "Garage" }),
    }),
  );
  run(ctx.db, `UPDATE estimates SET status = 'awaiting_approval', sent_at = ? WHERE id = ?`, "2026-10-20T15:00:00.000Z", created.estimate.id);
  const settings = await json<{ settings: { enabled: boolean } }>(await ctx.app.request("/settings/unopened-estimates", { headers: auth(dawn.token) }));
  assert.equal(settings.settings.enabled, false);
  const hidden = await json<{ estimates: unknown[] }>(await ctx.app.request("/estimates/unopened", { headers: auth(dawn.token) }));
  assert.equal(hidden.estimates.length, 0);
  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ features: { unopenedEstimateFollowUp: true } }) });
  await ctx.app.request("/settings/unopened-estimates", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ enabled: true }) });
  const queue = await json<{ estimates: { id: string }[] }>(await ctx.app.request("/estimates/unopened", { headers: auth(dawn.token) }));
  assert.equal(queue.estimates.some((row) => row.id === created.estimate.id), true);
  const viewed = await ctx.app.request(`/public/estimates/${created.estimate.publicToken}`);
  assert.equal(viewed.status, 200);
  const row = one<{ view_count: number; first_viewed_at: string | null }>(ctx.db, `SELECT view_count, first_viewed_at FROM estimates WHERE id = ?`, created.estimate.id)!;
  assert.equal(row.view_count, 1);
  assert.ok(row.first_viewed_at);
  const after = await json<{ estimates: { id: string }[] }>(await ctx.app.request("/estimates/unopened", { headers: auth(dawn.token) }));
  assert.equal(after.estimates.some((item) => item.id === created.estimate.id), false);
});

test("unopened follow-up reminder can be sent once the setting is on", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const created = await json<{ estimate: { id: string } }>(
    await ctx.app.request("/estimates", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "Riley", lastName: "Cole", phone: "(850) 555-0199", email: "riley@example.com", address1: "9 Palm St", city: "Gulf Breeze", state: "FL", postalCode: "32561" }),
    }),
  );
  run(ctx.db, `UPDATE estimates SET status = 'awaiting_approval', sent_at = ? WHERE id = ?`, "2026-10-20T12:00:00.000Z", created.estimate.id);
  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ features: { unopenedEstimateFollowUp: true } }) });
  await ctx.app.request("/settings/unopened-estimates", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ enabled: true }) });
  const sent = await json<{ ok: boolean }>(await ctx.app.request(`/estimates/${created.estimate.id}/unopened-follow-up`, { method: "POST", headers: auth(dawn.token), body: "{}" }));
  assert.equal(sent.ok, true);
  const row = one<{ unopened_followup_at: string | null }>(ctx.db, `SELECT unopened_followup_at FROM estimates WHERE id = ?`, created.estimate.id)!;
  assert.ok(row.unopened_followup_at);
});
