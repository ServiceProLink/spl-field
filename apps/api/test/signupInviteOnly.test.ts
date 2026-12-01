import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

test("signup is invite-only on live: public signup refused, plans say closed, SPL admin can still create a company", async () => {
  const saved = { SIGNUP_OPEN: process.env.SIGNUP_OPEN, DEMO_MODE: process.env.DEMO_MODE };
  try {
    delete process.env.DEMO_MODE;
    process.env.SIGNUP_OPEN = "0";
    const ctx = createContext();
    const body = { companyName: "Closed Test Co", ownerName: "Owner Person", email: "closed@example.com", password: "long-enough-pass", acceptTerms: true };
    const refused = await ctx.app.request("/public/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(refused.status, 403);
    const err = (await refused.json()) as { error: { code: string; message: string } };
    assert.equal(err.error.code, "SIGNUP_CLOSED");
    assert.match(err.error.message, /invite-only.*support@serviceprolink\.io/);
    const plans = (await (await ctx.app.request("/public/plans")).json()) as { signupOpen: boolean };
    assert.equal(plans.signupOpen, false);
    assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) n FROM companies WHERE name = 'Closed Test Co'`)!.n, 0);

    const email = one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email;
    const plain = await login(ctx.app, email);
    assert.equal((await ctx.app.request("/platform/companies", { method: "POST", headers: auth(plain.token), body: JSON.stringify(body) })).status, 404, "non-admins can't use the admin path");
    run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE id = ?`, IDS.rick);
    const made = await ctx.app.request("/platform/companies", { method: "POST", headers: auth(plain.token), body: JSON.stringify(body) });
    assert.equal(made.status, 201);
    const owner = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "closed@example.com", password: "long-enough-pass" }) });
    assert.equal(owner.status, 200, "the admin-made owner can sign in");

    process.env.SIGNUP_OPEN = "1";
    assert.equal(((await (await ctx.app.request("/public/plans")).json()) as { signupOpen: boolean }).signupOpen, true);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
