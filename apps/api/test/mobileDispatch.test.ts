import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

// Step 3 (Dec 6, 2026): dispatching and role editing from the phone use the same endpoints and rules as the web.
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com"; // dispatcher
const ADAM = "lukekeenum@gmail.com"; // crew lead
const JUSTIN = "concrete0079@gmail.com"; // crew member

type Ctx = ReturnType<typeof createContext>;
type Member = { id: string; role: string; permissions: Record<string, boolean> };
async function team(ctx: Ctx, token: string) {
  return ((await (await ctx.app.request("/team", { headers: auth(token) })).json()) as { members: Member[] }).members;
}
const patchTeam = (ctx: Ctx, token: string, id: string, body: Record<string, unknown>) =>
  ctx.app.request(`/team/${id}`, { method: "PATCH", headers: auth(token), body: JSON.stringify(body) });
type Cal = { people: { id: string; name: string }[]; jobs: { id: string; assigneeUserId: string | null; crewId: string | null; scheduledStart: string | null; scheduledEnd: string | null }[]; estimates: { id: string; scheduledStart: string | null }[] };
const calendar = async (ctx: Ctx, token: string) => (await (await ctx.app.request("/calendar", { headers: auth(token) })).json()) as Cal;

test("dispatcher reassigns and reschedules a job and an estimate from the phone; installers can't", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const cal = await calendar(ctx, dawn.token);
  const job = cal.jobs.find((item) => item.scheduledStart)!;
  const person = cal.people.find((item) => item.id !== job.assigneeUserId)!;
  const startsAt = new Date(Date.parse(job.scheduledStart!) + 86_400_000).toISOString();
  const endsAt = new Date(Date.parse(startsAt) + 4 * 3_600_000).toISOString();
  const moved = await ctx.app.request("/calendar/move", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ kind: "job", id: job.id, assigneeUserId: person.id, startsAt, endsAt }) });
  assert.equal(moved.status, 200);
  assert.ok(Array.isArray(((await moved.json()) as { conflicts: unknown[] }).conflicts));
  const after = (await calendar(ctx, dawn.token)).jobs.find((item) => item.id === job.id)!;
  assert.equal(after.assigneeUserId, person.id);
  assert.equal(after.scheduledStart, startsAt);
  assert.ok("crewId" in after, "calendar carries the crew for the phone's dispatch view");

  const estimate = cal.estimates[0]!;
  const est = await ctx.app.request("/calendar/move", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ kind: "estimate", id: estimate.id, assigneeUserId: person.id, startsAt, endsAt }) });
  assert.equal(est.status, 200);

  const crews = ((await (await ctx.app.request("/crews", { headers: auth(dawn.token) })).json()) as { crews: { id: string }[] }).crews;
  assert.ok(crews.length > 0);
  const crewed = await ctx.app.request(`/jobs/${job.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ crewId: crews[0]!.id }) });
  assert.equal(crewed.status, 200);

  assert.equal((await ctx.app.request("/calendar/move", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ kind: "job", id: job.id, startsAt, endsAt }) })).status, 403);
  assert.equal((await ctx.app.request(`/jobs/${job.id}`, { method: "PATCH", headers: auth(adam.token), body: JSON.stringify({ crewId: null }) })).status, 403);
});

test("office staff with 'Add and edit jobs' off can't reassign or reschedule", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const me = (await team(ctx, owner.token)).find((item) => item.id === dawn.user.id)!;
  assert.equal((await patchTeam(ctx, owner.token, dawn.user.id, { permissions: { ...me.permissions, add_edit_jobs: false } })).status, 200);
  const job = (await calendar(ctx, dawn.token)).jobs.find((item) => item.scheduledStart)!;
  assert.equal((await ctx.app.request("/calendar/move", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ kind: "job", id: job.id, startsAt: job.scheduledStart, endsAt: job.scheduledEnd ?? new Date(Date.parse(job.scheduledStart!) + 3_600_000).toISOString() }) })).status, 403);
});

test("On my way: preview first, nothing sends without confirm; follows the contact and chat switches", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const jobId = ((await (await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) })).json()) as { jobs: { id: string; status: string }[] }).jobs.find((job) => job.status === "scheduled")!.id;
  const preview = ((await (await ctx.app.request(`/jobs/${jobId}/on-my-way`, { headers: auth(adam.token) })).json()) as { onMyWay: { body: string; to: string | null } }).onMyWay;
  assert.ok(preview.body.length > 10);
  assert.ok(preview.to);
  assert.equal((await ctx.app.request(`/jobs/${jobId}/on-my-way`, { method: "POST", headers: auth(adam.token), body: "{}" })).status, 400, "confirm required");

  const me = (await team(ctx, owner.token)).find((item) => item.id === adam.user.id)!;
  await patchTeam(ctx, owner.token, adam.user.id, { permissions: { ...me.permissions, see_contact: false, chat_customers: false } });
  const hidden = ((await (await ctx.app.request(`/jobs/${jobId}/on-my-way`, { headers: auth(adam.token) })).json()) as { onMyWay: { to: string | null } }).onMyWay;
  assert.equal(hidden.to, null);
  assert.equal((await ctx.app.request(`/jobs/${jobId}/on-my-way`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ confirm: true }) })).status, 403);
  // Marking en route without a text still works.
  assert.equal((await ctx.app.request(`/jobs/${jobId}/en-route`, { method: "POST", headers: auth(adam.token) })).status, 200);
});

test("role editing from the phone: office with company settings can switch crew <-> office; owner-only rules hold", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const justin = await login(ctx.app, JUSTIN);
  const adam = await login(ctx.app, ADAM);

  // Dawn promotes a crew member to office staff and back.
  assert.equal((await patchTeam(ctx, dawn.token, justin.user.id, { role: "dispatcher" })).status, 200);
  assert.equal((await team(ctx, owner.token)).find((item) => item.id === justin.user.id)!.role, "dispatcher");
  assert.equal((await patchTeam(ctx, dawn.token, justin.user.id, { role: "crew_member" })).status, 200);
  // Only an owner makes owners or grants cost/profit.
  assert.equal((await patchTeam(ctx, dawn.token, justin.user.id, { role: "owner" })).status, 403);
  const j = (await team(ctx, owner.token)).find((item) => item.id === justin.user.id)!;
  assert.equal((await patchTeam(ctx, dawn.token, justin.user.id, { permissions: { ...j.permissions, see_margins: true } })).status, 403);
  // Saving only switches keeps a crew lead a crew lead.
  const a = (await team(ctx, owner.token)).find((item) => item.id === adam.user.id)!;
  assert.equal((await patchTeam(ctx, dawn.token, adam.user.id, { role: "crew_lead", permissions: { ...a.permissions, see_contact: false } })).status, 200);
  assert.equal((await team(ctx, owner.token)).find((item) => item.id === adam.user.id)!.role, "crew_lead");
  // The owner can't lose access: Dawn can't touch the owner, and the last owner can't be demoted.
  assert.equal((await patchTeam(ctx, dawn.token, owner.user.id, { role: "dispatcher" })).status, 403);
  // Office staff without "Update company settings" can't change roles at all; installers never can.
  const d = (await team(ctx, owner.token)).find((item) => item.id === dawn.user.id)!;
  await patchTeam(ctx, owner.token, dawn.user.id, { permissions: { ...d.permissions, update_company: false } });
  assert.equal((await patchTeam(ctx, dawn.token, justin.user.id, { role: "dispatcher" })).status, 403);
  assert.equal((await patchTeam(ctx, adam.token, justin.user.id, { role: "dispatcher" })).status, 403);
});

test("the last owner can't be demoted", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  for (const other of (await team(ctx, owner.token)).filter((item) => item.role === "owner" && item.id !== owner.user.id)) {
    assert.equal((await patchTeam(ctx, owner.token, other.id, { role: "dispatcher" })).status, 200);
  }
  assert.equal((await patchTeam(ctx, owner.token, owner.user.id, { role: "dispatcher" })).status, 409);
});
