import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const json = async <T>(response: Response) => (await response.json()) as T;
const DAY = 86_400_000;

async function signup(ctx: Ctx, name: string, email: string) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: name, ownerName: `${name} Owner`, email, password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
  });
  assert.equal(response.status, 201);
  return json<{ token: string; companyId: string }>(response);
}

async function loginPw(ctx: Ctx, email: string, password: string) {
  const response = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  assert.equal(response.status, 200);
  return json<{ token: string }>(response);
}

async function admin(ctx: Ctx) {
  run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE id = ?`, IDS.rick);
  return login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email);
}

const post = (ctx: Ctx, token: string, path: string, body: unknown = {}) => ctx.app.request(path, { method: "POST", headers: auth(token), body: JSON.stringify(body) });
const sub = (ctx: Ctx, companyId: string) => one<{ plan: string; status: string; trial_ends_at: string | null; free_until: string | null; free_note: string | null; free_granted_by: string | null }>(ctx.db, `SELECT plan, status, trial_ends_at, free_until, free_note, free_granted_by FROM subscriptions WHERE company_id = ?`, companyId)!;
const access = async (ctx: Ctx, token: string) => (await json<{ access: { mode: string; code: string | null } }>(await ctx.app.request("/auth/me", { headers: auth(token) }))).access;

test("only SPL admins can grant free access; owners can't give it to themselves", async () => {
  const ctx = createContext();
  const owner = await signup(ctx, "Self Serve Floors", "owner@selfserve.example");
  for (const path of [`/platform/companies/${owner.companyId}/grant-free`, `/platform/companies/${owner.companyId}/plan`]) {
    assert.equal((await post(ctx, owner.token, path, { plan: "partner", note: "me" })).status, 404, path);
  }
  assert.equal((await post(ctx, owner.token, "/billing/subscribe", { plan: "partner" })).status, 400);
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  assert.equal((await post(ctx, dawn.token, `/platform/companies/${owner.companyId}/grant-free`, {})).status, 404, "a non-admin from another company can't either");
  assert.equal(sub(ctx, owner.companyId).plan, "standard");
});

test("free access: no trial lockout, no grace lock, no seat charge; audit shows who and why", async () => {
  const ctx = createContext();
  const owner = await signup(ctx, "Friend Floors", "owner@friend.example");
  const other = await signup(ctx, "Bystander Floors", "owner@bystander.example");
  const otherBefore = JSON.stringify(sub(ctx, other.companyId));
  const rick = await admin(ctx);
  const granted = await json<{ companies: { id: string; freeAccess: { note: string; until: string | null; grantedBy: string } | null; monthlyCents: number }[]; audit: { action: string; actorName: string; note: string; companyId: string }[] }>(
    await post(ctx, rick.token, `/platform/companies/${owner.companyId}/grant-free`, { note: "Founding partner" }),
  );
  const row = granted.companies.find((item) => item.id === owner.companyId)!;
  assert.equal(row.freeAccess?.note, "Founding partner");
  assert.equal(row.freeAccess?.until, null);
  assert.ok(row.freeAccess?.grantedBy);
  assert.equal(row.monthlyCents, 0);
  assert.deepEqual([granted.audit[0].action, granted.audit[0].note, granted.audit[0].companyId], ["grant-free", "Founding partner", owner.companyId]);
  assert.equal(granted.audit[0].actorName, one<{ name: string }>(ctx.db, `SELECT name FROM users WHERE id = ?`, IDS.rick)!.name);
  assert.equal(sub(ctx, owner.companyId).free_granted_by, IDS.rick);
  assert.equal(JSON.stringify(sub(ctx, other.companyId)), otherBefore, "other companies untouched");

  // 20 users, far past the old trial: still free and fully usable.
  for (let n = 0; n < 20; n += 1) await post(ctx, owner.token, "/team/invite", { name: `Tech ${n}`, email: `t${n}@friend.example`, role: "crew_member" });
  ctx.now.value = new Date(ctx.now.value.getTime() + 60 * DAY);
  const relogin = await loginPw(ctx, "owner@friend.example", "correct horse battery");
  const billing = await json<{ subscription: { plan: string }; quote: { totalCents: number; seats: number } }>(await ctx.app.request("/billing", { headers: auth(relogin.token) }));
  assert.deepEqual([billing.subscription.plan, billing.quote.seats, billing.quote.totalCents], ["partner", 21, 0]);
  assert.equal((await access(ctx, relogin.token)).mode, "full");
  // Simulated failed payment doesn't touch a free company.
  await post(ctx, relogin.token, "/billing/simulate-failed-payment");
  assert.equal((await access(ctx, relogin.token)).mode, "full");
  assert.equal((await post(ctx, relogin.token, "/lead-sources", { name: "Still works" })).status < 400, true);
  // The free company's owner sees nothing on the platform page.
  assert.equal((await ctx.app.request("/platform/companies", { headers: auth(relogin.token) })).status, 404);
});

test("revoking free access starts a fresh 14-day trial of the paid plan", async () => {
  const ctx = createContext();
  const owner = await signup(ctx, "Revoked Floors", "owner@revoked.example");
  const rick = await admin(ctx);
  await post(ctx, rick.token, `/platform/companies/${owner.companyId}/grant-free`, { note: "Pilot" });
  ctx.now.value = new Date(ctx.now.value.getTime() + 30 * DAY);
  rick.token = (await admin(ctx)).token;
  const revoked = await post(ctx, rick.token, `/platform/companies/${owner.companyId}/revoke-free`);
  assert.equal(revoked.status, 200);
  const row = sub(ctx, owner.companyId);
  assert.deepEqual([row.plan, row.status, row.free_note], ["standard", "trialing", null]);
  assert.equal(new Date(row.trial_ends_at!).getTime(), ctx.now.value.getTime() + 14 * DAY);
  const token = (await loginPw(ctx, "owner@revoked.example", "correct horse battery")).token;
  assert.equal((await access(ctx, token)).mode, "full");
  assert.equal((await post(ctx, rick.token, `/platform/companies/${owner.companyId}/revoke-free`)).status, 409, "already revoked");
  ctx.now.value = new Date(ctx.now.value.getTime() + 15 * DAY);
  const token2 = (await loginPw(ctx, "owner@revoked.example", "correct horse battery")).token;
  assert.equal((await access(ctx, token2)).code, "TRIAL_ENDED");
  const actions = many<{ action: string }>(ctx.db, `SELECT action FROM platform_audit WHERE company_id = ? ORDER BY rowid`, owner.companyId).map((item) => item.action);
  assert.deepEqual(actions.filter((item) => item.includes("free")), ["platform_grant-free", "platform_revoke-free"]);
});

test("free access with an end date expires into a 14-day trial; bad dates and closed companies are refused", async () => {
  const ctx = createContext();
  const owner = await signup(ctx, "Until Floors", "owner@until.example");
  const rick = await admin(ctx);
  assert.equal((await post(ctx, rick.token, `/platform/companies/${owner.companyId}/grant-free`, { until: "2001-01-01" })).status, 400);
  assert.equal((await post(ctx, rick.token, `/platform/companies/${owner.companyId}/grant-free`, { until: "not a date" })).status, 400);
  // A bare date ends at 11:59:59 PM in the company's time zone (CDT in June = UTC-5).
  assert.equal((await post(ctx, rick.token, `/platform/companies/${owner.companyId}/grant-free`, { until: "2027-06-30" })).status, 200);
  assert.equal(sub(ctx, owner.companyId).free_until, "2027-07-01T04:59:59.000Z");
  const until = new Date(ctx.now.value.getTime() + 3 * DAY).toISOString();
  assert.equal((await post(ctx, rick.token, `/platform/companies/${owner.companyId}/grant-free`, { until, note: "3-day pass" })).status, 200);
  assert.equal(sub(ctx, owner.companyId).free_until, until);
  ctx.now.value = new Date(ctx.now.value.getTime() + 4 * DAY);
  rick.token = (await admin(ctx)).token;
  // Even before any sweep, access already counts the trial from the end date.
  const token = (await loginPw(ctx, "owner@until.example", "correct horse battery")).token;
  assert.equal((await access(ctx, token)).mode, "full");
  const list = await json<{ companies: { id: string; plan: string; subscriptionStatus: string; freeAccess: unknown }[]; audit: { action: string }[] }>(await ctx.app.request("/platform/companies", { headers: auth(rick.token) }));
  const row = list.companies.find((item) => item.id === owner.companyId)!;
  assert.deepEqual([row.plan, row.subscriptionStatus, row.freeAccess], ["standard", "trialing", null]);
  assert.equal(sub(ctx, owner.companyId).trial_ends_at, new Date(new Date(until).getTime() + 14 * DAY).toISOString());
  assert.ok(list.audit.some((item) => item.action === "free_access_expired"));
  // Closed company: can't be granted.
  run(ctx.db, `UPDATE companies SET status = 'closed' WHERE id = ?`, owner.companyId);
  assert.equal((await post(ctx, rick.token, `/platform/companies/${owner.companyId}/grant-free`, {})).status, 409);
  assert.equal((await post(ctx, rick.token, `/platform/companies/co_nope/grant-free`, {})).status, 404);
});
