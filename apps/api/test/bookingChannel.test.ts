import assert from "node:assert/strict";
import test from "node:test";
import { GOOGLE_AI_MODE_UNAVAILABLE_REASON } from "@serviceprolink/shared";
import { one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type ChannelBody = {
  channel: {
    preferenceEnabled: boolean;
    providerStatus: string;
    connected: boolean;
    canActivate: boolean;
    activationBlockedReason: string;
  };
  effect: string;
  canEdit: boolean;
  notice?: string;
};

test("Google AI Mode preference defaults off and stays unavailable", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const response = await ctx.app.request("/settings/booking-channels", { headers: auth(dawn.token) });
  assert.equal(response.status, 200);
  const body = (await response.json()) as ChannelBody;
  assert.equal(body.channel.preferenceEnabled, false);
  assert.equal(body.channel.providerStatus, "unavailable");
  assert.equal(body.channel.connected, false);
  assert.equal(body.channel.canActivate, false);
  assert.equal(body.channel.activationBlockedReason, GOOGLE_AI_MODE_UNAVAILABLE_REASON);
  assert.equal(body.effect, "off");
  assert.equal(body.canEdit, true);
  const row = one<{ google_ai_mode_enabled: number }>(ctx.db, `SELECT google_ai_mode_enabled FROM booking_channel_preferences WHERE company_id = ?`, IDS.company);
  assert.equal(row?.google_ai_mode_enabled, 0);
});

test("saving the preference on does not connect Google, and off persists", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const turnedOn = await ctx.app.request("/settings/booking-channels", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ preferenceEnabled: true, connected: true, providerStatus: "connected", canActivate: true }),
  });
  assert.equal(turnedOn.status, 200);
  const onBody = (await turnedOn.json()) as ChannelBody;
  assert.equal(onBody.channel.preferenceEnabled, true);
  assert.equal(onBody.channel.connected, false);
  assert.equal(onBody.channel.providerStatus, "unavailable");
  assert.equal(onBody.channel.canActivate, false);
  assert.equal(onBody.effect, "preference_only");
  assert.match(onBody.notice ?? "", /not connected/);

  const again = await ctx.app.request("/settings/booking-channels", { headers: auth(dawn.token) });
  const stored = (await again.json()) as ChannelBody;
  assert.equal(stored.channel.preferenceEnabled, true);
  assert.equal(stored.channel.connected, false);

  const turnedOff = await ctx.app.request("/settings/booking-channels", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ preferenceEnabled: false }),
  });
  assert.equal(turnedOff.status, 200);
  const offBody = (await turnedOff.json()) as ChannelBody;
  assert.equal(offBody.channel.preferenceEnabled, false);
  assert.equal(offBody.effect, "off");
  const row = one<{ google_ai_mode_enabled: number }>(ctx.db, `SELECT google_ai_mode_enabled FROM booking_channel_preferences WHERE company_id = ?`, IDS.company);
  assert.equal(row?.google_ai_mode_enabled, 0);
});

test("crew cannot change the preference and companies stay separate", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const denied = await ctx.app.request("/settings/booking-channels", {
    method: "PATCH",
    headers: auth(adam.token),
    body: JSON.stringify({ preferenceEnabled: true }),
  });
  assert.equal(denied.status, 403);
  const still = one<{ google_ai_mode_enabled: number }>(ctx.db, `SELECT google_ai_mode_enabled FROM booking_channel_preferences WHERE company_id = ?`, IDS.company);
  assert.equal(still?.google_ai_mode_enabled, 0);

  await ctx.app.request("/settings/booking-channels", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ preferenceEnabled: true }),
  });
  const hash = one<{ password_hash: string }>(ctx.db, `SELECT password_hash FROM users WHERE id = ?`, IDS.dawn);
  run(ctx.db, `INSERT INTO companies (id, name, slug, timezone, created_at) VALUES ('co_other', 'Other Co', 'other', 'America/Chicago', '2026-10-22T00:00:00.000Z')`);
  run(
    ctx.db,
    `INSERT INTO users (id, company_id, name, email, role, password_hash, active, must_change_password, created_at) VALUES ('usr_other', 'co_other', 'Other Owner', 'other@example.com', 'owner', ?, 1, 0, '2026-10-22T00:00:00.000Z')`,
    hash?.password_hash ?? "",
  );
  const other = await login(ctx.app, "other@example.com");
  const otherView = await ctx.app.request("/settings/booking-channels", { headers: auth(other.token) });
  const otherBody = (await otherView.json()) as ChannelBody;
  assert.equal(otherBody.channel.preferenceEnabled, false);
  assert.equal(otherBody.channel.connected, false);
  const fortress = one<{ google_ai_mode_enabled: number }>(ctx.db, `SELECT google_ai_mode_enabled FROM booking_channel_preferences WHERE company_id = ?`, IDS.company);
  const outsider = one<{ google_ai_mode_enabled: number }>(ctx.db, `SELECT google_ai_mode_enabled FROM booking_channel_preferences WHERE company_id = 'co_other'`);
  assert.equal(fortress?.google_ai_mode_enabled, 1);
  assert.equal(outsider?.google_ai_mode_enabled, 0);

  await ctx.app.request("/settings/booking-channels", {
    method: "PATCH",
    headers: auth(other.token),
    body: JSON.stringify({ preferenceEnabled: true }),
  });
  const fortressAfter = one<{ google_ai_mode_enabled: number }>(ctx.db, `SELECT google_ai_mode_enabled FROM booking_channel_preferences WHERE company_id = ?`, IDS.company);
  assert.equal(fortressAfter?.google_ai_mode_enabled, 1);
});

test("Google events are refused whether the preference is off or on", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  for (const enabled of [false, true]) {
    await ctx.app.request("/settings/booking-channels", {
      method: "PATCH",
      headers: auth(dawn.token),
      body: JSON.stringify({ preferenceEnabled: enabled }),
    });
    const incoming = await ctx.app.request("/webhooks/google-ai-mode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: "google_ai_mode",
        customer: { firstName: "Pat", phone: "+18505550199" },
        requestedWindow: "Tuesday 9:00",
        service: "garage coating",
      }),
    });
    assert.equal(incoming.status, 422);
    const body = (await incoming.json()) as { accepted: boolean; error: { code: string } };
    assert.equal(body.accepted, false);
    assert.equal(body.error.code, "CHANNEL_UNAVAILABLE");
  }
  const estimates = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM estimate_requests`);
  const jobs = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs WHERE source = 'estimate' OR source = 'google' OR source = 'google_ai_mode'`);
  assert.equal(estimates?.n, 0);
  assert.equal(jobs?.n, 0);
  assert.equal(ctx.ghl.messages.length, 0);
  assert.equal(ctx.ghl.opportunityWrites.length, 0);
});

test("office estimate approval does not schedule an installation or call GoHighLevel", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const forged = await ctx.app.request("/estimate-requests", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Pat", source: "google_ai_mode", requestedWindow: "Tuesday 9:00" }),
  });
  assert.equal(forged.status, 422);

  const crewCreate = await ctx.app.request("/estimate-requests", {
    method: "POST",
    headers: auth(adam.token),
    body: JSON.stringify({ firstName: "Pat", source: "office" }),
  });
  assert.equal(crewCreate.status, 403);

  const created = await ctx.app.request("/estimate-requests", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({
      firstName: "Riley",
      lastName: "Nguyen",
      phone: "(850) 555-0199",
      areaType: "garage",
      notes: "Wants a quote for a two-car garage.",
      requestedWindow: "Tuesday at 9:00",
      scheduledStart: "2026-11-10T15:00:00.000Z",
    }),
  });
  assert.equal(created.status, 201);
  const estimate = (await created.json()) as { estimate: { id: string; source: string; status: string } };
  assert.equal(estimate.estimate.source, "office");
  assert.equal(estimate.estimate.status, "pending");

  const approved = await ctx.app.request(`/estimate-requests/${estimate.estimate.id}/approve`, {
    method: "POST",
    headers: auth(dawn.token),
  });
  assert.equal(approved.status, 200);
  const approval = (await approved.json()) as {
    notice: string;
    job: { source: string; scheduledStart: string | null; scheduledEnd: string | null; title: string };
  };
  assert.match(approval.notice, /not on the calendar/);
  assert.equal(approval.job.source, "estimate");
  assert.equal(approval.job.scheduledStart, null);
  assert.equal(approval.job.scheduledEnd, null);
  assert.match(approval.job.title, /^Estimate:/);
  assert.equal(ctx.ghl.messages.length, 0);
  assert.equal(ctx.ghl.opportunityWrites.length, 0);
  assert.equal(ctx.ghl.appointments.length, 0);

  const hidden = await ctx.app.request(`/jobs`, { headers: auth(adam.token) });
  const crewJobs = (await hidden.json()) as { jobs: { title: string }[] };
  assert.equal(crewJobs.jobs.some((job) => job.title.startsWith("Estimate:")), false);

  const second = await ctx.app.request("/estimate-requests", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Casey", areaType: "patio" }),
  });
  const declinedId = ((await second.json()) as { estimate: { id: string } }).estimate.id;
  const before = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs`)?.n;
  const declined = await ctx.app.request(`/estimate-requests/${declinedId}/decline`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(declined.status, 200);
  const after = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM jobs`)?.n;
  assert.equal(after, before);

  const hash = one<{ password_hash: string }>(ctx.db, `SELECT password_hash FROM users WHERE id = ?`, IDS.dawn);
  run(ctx.db, `INSERT INTO companies (id, name, slug, timezone, created_at) VALUES ('co_other', 'Other Co', 'other', 'America/Chicago', '2026-10-22T00:00:00.000Z')`);
  run(
    ctx.db,
    `INSERT INTO users (id, company_id, name, email, role, password_hash, active, must_change_password, created_at) VALUES ('usr_other', 'co_other', 'Other Owner', 'other@example.com', 'owner', ?, 1, 0, '2026-10-22T00:00:00.000Z')`,
    hash?.password_hash ?? "",
  );
  const other = await login(ctx.app, "other@example.com");
  const peek = await ctx.app.request("/estimate-requests", { headers: auth(other.token) });
  const otherList = (await peek.json()) as { estimates: unknown[] };
  assert.equal(otherList.estimates.length, 0);
  const steal = await ctx.app.request(`/estimate-requests/${declinedId}/approve`, { method: "POST", headers: auth(other.token) });
  assert.equal(steal.status, 404);
});

test("GoHighLevel settings stay independent of the booking preference", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  await ctx.app.request("/settings/booking-channels", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ preferenceEnabled: true }),
  });
  const ghl = await ctx.app.request("/settings", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ inProgressStageId: "stage_from_office", preferenceEnabled: false, connected: true }),
  });
  assert.equal(ghl.status, 200);
  const preference = one<{ google_ai_mode_enabled: number }>(ctx.db, `SELECT google_ai_mode_enabled FROM booking_channel_preferences WHERE company_id = ?`, IDS.company);
  const stage = one<{ in_progress_stage_id: string }>(ctx.db, `SELECT in_progress_stage_id FROM ghl_connections WHERE company_id = ?`, IDS.company);
  assert.equal(preference?.google_ai_mode_enabled, 1);
  assert.equal(stage?.in_progress_stage_id, "stage_from_office");
});
