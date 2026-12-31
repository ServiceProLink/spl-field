import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { one, run } from "../src/db";
import { DAWN_EMAIL, IDS, LOCAL_DEMO_PASSWORD } from "../src/seed";
import { auth, createContext, login } from "./helpers";

test("the seeded outbound number is the Fortress business number", async () => {
  const ctx = createContext();
  const row = one<{ sms_from_number: string }>(ctx.db, `SELECT sms_from_number FROM ghl_connections WHERE company_id = ?`, IDS.company);
  assert.equal(row?.sms_from_number, "+18508601181");
  assert.equal(FORTRESS_GHL.smsFromDisplay, "(850) 860-1181");
  assert.equal(FORTRESS_GHL.smsFromNumber.includes("5499585"), false);
  const dawn = one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.dawn);
  assert.equal(dawn?.email, DAWN_EMAIL);
});

test("first login must set a new password before the rest of the app", async () => {
  const ctx = createContext();
  run(ctx.db, `UPDATE users SET must_change_password = 1 WHERE id = ?`, IDS.dawn);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  assert.equal(dawn.user.mustChangePassword, true);
  const blocked = await ctx.app.request("/jobs", { headers: auth(dawn.token) });
  assert.equal(blocked.status, 403);
  const me = await ctx.app.request("/auth/me", { headers: auth(dawn.token) });
  assert.equal(me.status, 200);
  const changed = await ctx.app.request("/auth/password", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ currentPassword: LOCAL_DEMO_PASSWORD, newPassword: "floor-crew-2026" }),
  });
  assert.equal(changed.status, 200);
  assert.equal((await ctx.app.request("/jobs", { headers: auth(dawn.token) })).status, 401);
  const fresh = (await changed.json()) as { token: string };
  const jobs = await ctx.app.request("/jobs", { headers: auth(fresh.token) });
  assert.equal(jobs.status, 200);
  const flag = one<{ must_change_password: number }>(ctx.db, `SELECT must_change_password FROM users WHERE id = ?`, IDS.dawn);
  assert.equal(flag?.must_change_password, 0);
});
