import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { id, one, run } from "../src/db";
import { phoneOptedOut } from "../src/smsOptOut";
import { IDS } from "../src/seed";
import { inviteStaff, syncPlatformAdmins } from "../src/services/platform";
import { loadUser } from "../src/services/access";
import { handleInboundSmsKeywords } from "../src/services/smsCompliance";
import { receiveLeadMessage } from "../src/services/ai/rep";
import { estimateDeposit, handleStripeWebhook } from "../src/services/payments";
import { hashPassword } from "../src/password";
import { unsubscribeUrl } from "../src/services/consentRecords";
import type { AppDeps } from "../src/services/types";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { auth, createContext, login, postWebhook } from "./helpers";

function setup() {
  const ctx = createContext();
  const now = ctx.now.value.toISOString();
  const deps: AppDeps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" };
  for (const [company, slug, plan] of [["co_spl_test", "serviceprolink", "partner"], ["co_other", "other", "standard"]]) {
    run(ctx.db, "INSERT INTO companies (id, name, slug, timezone, status, created_at) VALUES (?, ?, ?, 'America/Chicago', 'active', ?)", company!, company!, slug!, now);
    run(ctx.db, "INSERT INTO subscriptions (company_id, plan, status, updated_at) VALUES (?, ?, 'active', ?)", company!, plan!, now);
  }
  const customer = (company: string, phone: string | null) => {
    const cid = id("cus");
    run(ctx.db, "INSERT INTO customers (id, company_id, first_name, last_name, phone, sms_opted_out, sms_consent, updated_at) VALUES (?, ?, 'Pat', 'Test', ?, 0, 1, ?)", cid, company, phone, now);
    return cid;
  };
  const opted = (cid: string) => one<{ sms_opted_out: number }>(ctx.db, "SELECT sms_opted_out FROM customers WHERE id = ?", cid)!.sms_opted_out;
  const estimate = (company: string) => {
    const eid = id("est");
    run(ctx.db, "INSERT INTO estimates (id, company_id, number, customer_id, status, public_token, created_at, updated_at) VALUES (?, ?, ?, ?, 'sent', ?, ?, ?)", eid, company, eid, customer(company, null), eid, now, now);
    return eid;
  };
  const user = (company: string, email: string) => {
    const uid = id("usr");
    run(ctx.db, "INSERT INTO users (id, company_id, name, email, role, password_hash, active, created_at) SELECT ?, ?, 'Test User', ?, 'owner', password_hash, 1, ? FROM users WHERE id = ?", uid, company, email, now, IDS.rick);
    return uid;
  };
  const admin = (uid: string) => one<{ platform_admin: number }>(ctx.db, "SELECT platform_admin FROM users WHERE id = ?", uid)!.platform_admin;
  return { ctx, deps, now, customer, opted, estimate, user, admin };
}

test("PLATFORM_ADMIN_EMAILS grants platform admin only inside SPL's own company", () => {
  const s = setup();
  const saved = process.env.PLATFORM_ADMIN_EMAILS;
  process.env.PLATFORM_ADMIN_EMAILS = " Root@example.com ";
  try {
    const legitimate = s.user("co_spl_test", "root@example.com");
    const invited = inviteStaff(s.deps, loadUser(s.ctx.db, IDS.rick)!, { name: "Impersonator", email: "root@example.com", role: "owner" }).userId;
    const previouslyGranted = s.user("co_other", "root@example.com");
    run(s.ctx.db, "UPDATE users SET platform_admin = 1 WHERE id = ?", previouslyGranted);
    run(s.ctx.db, "UPDATE users SET platform_admin = 1 WHERE id = ?", IDS.dawn);

    syncPlatformAdmins(s.ctx.db);
    assert.equal(s.admin(legitimate), 1);
    assert.equal(s.admin(invited), 0);
    assert.equal(s.admin(previouslyGranted), 0, "a grant made by the old email-only sync is removed");
    assert.equal(s.admin(IDS.dawn), 1, "manually granted admins remain");

    run(s.ctx.db, "UPDATE subscriptions SET plan = 'standard' WHERE company_id = 'co_spl_test'");
    syncPlatformAdmins(s.ctx.db);
    assert.equal(s.admin(legitimate), 1, "changing the plan does not lock out existing SPL admins");

    run(s.ctx.db, "UPDATE users SET platform_admin = 0 WHERE company_id = 'co_spl_test'");
    syncPlatformAdmins(s.ctx.db);
    assert.equal(s.admin(legitimate), 0, "a standard company with that name does not become the SPL company");
  } finally {
    if (saved === undefined) delete process.env.PLATFORM_ADMIN_EMAILS; else process.env.PLATFORM_ADMIN_EMAILS = saved;
  }
});

test("START restores texts for every duplicate customer in the same company only", async () => {
  const s = setup();
  const a = s.customer(IDS.company, "8505550311");
  const b = s.customer(IDS.company, "(850) 555-0311");
  const other = s.customer("co_other", "8505550311");
  run(s.ctx.db, "UPDATE customers SET updates_enabled = 0 WHERE id = ?", b);
  await handleInboundSmsKeywords(s.deps, IDS.company, { customerId: a, body: "STOP" });
  await handleInboundSmsKeywords(s.deps, "co_other", { customerId: other, body: "STOP" });
  assert.equal(s.opted(b), 1);
  await handleInboundSmsKeywords(s.deps, IDS.company, { customerId: a, body: "START" });
  assert.equal(s.opted(a), 0);
  assert.equal(s.opted(b), 0);
  assert.equal(one<{ updates_enabled: number }>(s.ctx.db, "SELECT updates_enabled FROM customers WHERE id = ?", b)!.updates_enabled, 0);
  assert.equal(s.opted(other), 1);
});

test("office staff are told when only the customer's START can clear an opt-out", async () => {
  const s = setup();
  const stopped = s.customer(IDS.company, "8505550312");
  const manual = s.customer(IDS.company, "8505550313");
  await handleInboundSmsKeywords(s.deps, IDS.company, { customerId: stopped, body: "STOP" });
  const { token } = await login(s.ctx.app, loadUser(s.ctx.db, IDS.rick)!.email!);
  const patch = (cid: string, body: unknown) => s.ctx.app.request("/customers/" + cid, { method: "PATCH", headers: auth(token), body: JSON.stringify(body) });
  const rejected = await patch(stopped, { smsOptedOut: false, firstName: "Changed" });
  assert.equal(rejected.status, 409);
  assert.equal(s.opted(stopped), 1);
  assert.equal(one<{ first_name: string }>(s.ctx.db, "SELECT first_name FROM customers WHERE id = ?", stopped)!.first_name, "Pat");
  assert.deepEqual(await (await patch(manual, { smsOptedOut: true })).json(), { ok: true, smsOptedOut: true });
  assert.deepEqual(await (await patch(manual, { smsOptedOut: false })).json(), { ok: true, smsOptedOut: false });
});

test("AI rep saves STOP for every conversation state and every matching customer", async () => {
  const s = setup();
  const states = ["active", "booked", "pending_confirmation", "taken_over", "handed_off", "closed"];
  for (const [index, status] of states.entries()) {
    const phone = "85055504" + String(index).padStart(2, "0");
    const first = s.customer(IDS.company, phone);
    const duplicate = s.customer(IDS.company, phone);
    const other = s.customer("co_other", phone);
    const conv = "ai_" + status;
    run(s.ctx.db, "INSERT INTO ai_conversations (id, company_id, customer_id, channel, status, created_at, updated_at) VALUES (?, ?, ?, 'text', ?, ?, ?)", conv, IDS.company, first, status, s.now, s.now);
    await receiveLeadMessage(s.deps, IDS.company, conv, "STOP");
    assert.equal(phoneOptedOut(s.ctx.db, IDS.company, phone), true, status);
    assert.equal(s.opted(first), 1, status);
    assert.equal(s.opted(duplicate), 1, status);
    assert.equal(s.opted(other), 0, status);
  }
  run(s.ctx.db, "INSERT INTO leads (id, company_id, number, first_name, phone, status, created_at, updated_at, last_activity_at) VALUES ('lead_ai', ?, 'L-AI', 'Lee', '8505550499', 'new', ?, ?, ?)", IDS.company, s.now, s.now, s.now);
  run(s.ctx.db, "INSERT INTO ai_conversations (id, company_id, lead_id, channel, status, created_at, updated_at) VALUES ('ai_lead', ?, 'lead_ai', 'text', 'active', ?, ?)", IDS.company, s.now, s.now);
  await receiveLeadMessage(s.deps, IDS.company, "ai_lead", "STOP");
  assert.equal(s.opted(s.customer(IDS.company, "+18505550499")), 1);
});

test("Stripe payments and refunds cannot affect another company's records", async () => {
  const s = setup();
  const saved = { mode: process.env.PAYMENTS_PROVIDER, hook: process.env.STRIPE_WEBHOOK_SECRET, key: process.env.STRIPE_SECRET_KEY };
  process.env.PAYMENTS_PROVIDER = "stripe";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_review_test";
  process.env.STRIPE_SECRET_KEY = "sk_test_review_only";
  const warnings = console.warn;
  console.warn = () => {};
  try {
    for (const [company, account] of [[IDS.company, "acct_own"], ["co_other", "acct_other"]]) {
      run(s.ctx.db, "INSERT INTO payment_accounts (company_id, provider, account_id, charges_enabled, updated_at) VALUES (?, 'stripe', ?, 1, ?) ON CONFLICT(company_id) DO UPDATE SET provider = 'stripe', account_id = excluded.account_id, charges_enabled = 1", company!, account!, s.now);
    }
    const send = (type: string, account: string, object: unknown) => {
      const payload = JSON.stringify({ type, account, data: { object } });
      const ts = Math.floor(s.ctx.now.value.getTime() / 1000);
      const sig = createHmac("sha256", "whsec_review_test").update(String(ts) + "." + payload).digest("hex");
      return handleStripeWebhook(s.deps, payload, "t=" + ts + ",v1=" + sig);
    };
    const own = s.estimate(IDS.company);
    const foreign = s.estimate("co_other");
    const checkout = (sid: string, eid: string) => ({ id: sid, payment_intent: "pi_" + sid, amount_total: 5000, payment_status: "paid", metadata: { spl_company_id: IDS.company, spl_estimate_id: eid, spl_purpose: "deposit", spl_method: "card" } });

    const bad = await send("checkout.session.completed", "acct_own", checkout("cs_bad", foreign));
    assert.equal(bad.recorded, false);
    assert.equal(one<{ n: number }>(s.ctx.db, "SELECT count(*) AS n FROM payments WHERE provider_ref = 'cs_bad'")!.n, 0);

    const good = await send("checkout.session.completed", "acct_own", checkout("cs_good", own));
    assert.equal(good.recorded, true);
    assert.equal(estimateDeposit(s.ctx.db, own, 50).paid, 50);

    // A historical cross-company row must not count toward the other company's deposit.
    run(s.ctx.db, "UPDATE payments SET estimate_id = ? WHERE provider_ref = 'cs_good'", foreign);
    assert.equal(estimateDeposit(s.ctx.db, foreign, 50).paid, 0);
    run(s.ctx.db, "UPDATE payments SET estimate_id = ? WHERE provider_ref = 'cs_good'", own);

    await send("refund.created", "acct_own", { id: "re_review", amount: 5000, status: "succeeded", payment_intent: "pi_cs_good" });
    const refund = () => one<{ status: string }>(s.ctx.db, "SELECT status FROM payments WHERE provider_ref = 're_review'")?.status;
    assert.equal(refund(), "succeeded");
    await send("refund.updated", "acct_other", { id: "re_review", amount: 5000, status: "failed", payment_intent: "pi_cs_good" });
    assert.equal(refund(), "succeeded");
    await send("refund.updated", "acct_own", { id: "re_review", amount: 5000, status: "failed", payment_intent: "pi_cs_good" });
    assert.equal(refund(), "failed");
  } finally {
    console.warn = warnings;
    for (const [key, value] of [["PAYMENTS_PROVIDER", saved.mode], ["STRIPE_WEBHOOK_SECRET", saved.hook], ["STRIPE_SECRET_KEY", saved.key]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("password changes and company switches stop after ten wrong passwords", async () => {
  const s = setup();
  const saved = process.env.DEMO_MODE;
  delete process.env.DEMO_MODE;
  try {
    const email = "switch-review@example.com";
    const first = s.user(IDS.company, email);
    s.user("co_other", email);
    const password = "review-password-123";
    run(s.ctx.db, "UPDATE users SET password_hash = ? WHERE lower(email) = ?", hashPassword(password), email);
    const signed = await s.ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, companyId: IDS.company }) });
    assert.equal(signed.status, 200, await signed.clone().text());
    const { token } = await signed.json() as { token: string };
    const post = (path: string, body: unknown) => s.ctx.app.request(path, { method: "POST", headers: auth(token), body: JSON.stringify(body) });

    for (let i = 0; i < 10; i++) {
      assert.equal((await post("/auth/switch", { companyId: "co_other", password: "wrong" })).status, 401);
    }
    assert.equal((await post("/auth/switch", { companyId: "co_other", password })).status, 429);

    for (let i = 0; i < 10; i++) {
      assert.equal((await post("/auth/password", { currentPassword: "wrong", newPassword: "another-password-123" })).status, 401);
    }
    assert.equal((await post("/auth/password", { currentPassword: password, newPassword: "another-password-123" })).status, 429);

    s.ctx.now.value = new Date(s.ctx.now.value.getTime() + 16 * 60_000);
    assert.equal((await post("/auth/switch", { companyId: "co_other", password })).status, 200);
  } finally {
    if (saved !== undefined) process.env.DEMO_MODE = saved;
  }
});

test("email unsubscribe applies to duplicate customers in the same company", async () => {
  const s = setup();
  const a = s.customer(IDS.company, null);
  const b = s.customer(IDS.company, null);
  const other = s.customer("co_other", null);
  run(s.ctx.db, "UPDATE customers SET email = 'same@example.com' WHERE id IN (?, ?)", a, other);
  run(s.ctx.db, "UPDATE customers SET email = 'SAME@example.com' WHERE id = ?", b);
  const url = unsubscribeUrl(s.deps, IDS.company, "same@example.com", a);
  const token = url.split("/unsubscribe/")[1]!;
  const res = await s.ctx.app.request("/public/unsubscribe/" + token, { method: "POST" });
  assert.equal(res.status, 200, await res.clone().text());
  const flag = (cid: string) => one<{ email_opted_out: number }>(s.ctx.db, "SELECT email_opted_out FROM customers WHERE id = ?", cid)!.email_opted_out;
  assert.equal(flag(a), 1);
  assert.equal(flag(b), 1);
  assert.equal(flag(other), 0);
});

test("START restores numbers opted out through the AI rep", async () => {
  const s = setup();
  const customer = s.customer(IDS.company, "8505550611");
  run(s.ctx.db, "INSERT INTO leads (id, company_id, number, first_name, phone, status, created_at, updated_at, last_activity_at) VALUES ('lead_restart', ?, 'L-RS', 'Lee', '8505550612', 'new', ?, ?, ?)", IDS.company, s.now, s.now, s.now);
  run(s.ctx.db, "INSERT INTO ai_conversations (id, company_id, lead_id, customer_id, channel, status, created_at, updated_at) VALUES ('ai_restart', ?, 'lead_restart', ?, 'text', 'handed_off', ?, ?)", IDS.company, customer, s.now, s.now);
  await receiveLeadMessage(s.deps, IDS.company, "ai_restart", "STOP", "8505550611");
  assert.equal(phoneOptedOut(s.ctx.db, IDS.company, "8505550612"), true);

  const saved = process.env.FEATURE_PHASE2;
  process.env.FEATURE_PHASE2 = "1";
  try {
    const res = await postWebhook(s.ctx.app, {
      type: "InboundMessage", locationId: FORTRESS_GHL.locationId,
      message: { body: "START", direction: "inbound" }, phone: "8505550612",
    });
    assert.equal(res.status, 200, await res.clone().text());
  } finally {
    if (saved === undefined) delete process.env.FEATURE_PHASE2; else process.env.FEATURE_PHASE2 = saved;
  }
  assert.equal(s.opted(customer), 0);
  assert.equal(phoneOptedOut(s.ctx.db, IDS.company, "8505550611"), false);
  assert.equal(phoneOptedOut(s.ctx.db, IDS.company, "8505550612"), false);

  // A START without a contact id from a known customer also clears that customer when the AI rep receives it.
  run(s.ctx.db, "UPDATE leads SET phone = '8505550611' WHERE id = 'lead_restart'");
  await handleInboundSmsKeywords(s.deps, IDS.company, { customerId: customer, body: "STOP" });
  assert.equal(s.opted(customer), 1);
  const previous = process.env.FEATURE_PHASE2;
  process.env.FEATURE_PHASE2 = "1";
  try {
    const res = await postWebhook(s.ctx.app, {
      type: "InboundMessage", locationId: FORTRESS_GHL.locationId,
      message: { body: "START", direction: "inbound" }, phone: "8505550611",
    });
    assert.equal(((await res.json()) as { action?: string }).action, "inbound_ai_rep");
  } finally {
    if (previous === undefined) delete process.env.FEATURE_PHASE2; else process.env.FEATURE_PHASE2 = previous;
  }
  assert.equal(s.opted(customer), 0);
  assert.equal(phoneOptedOut(s.ctx.db, IDS.company, "8505550611"), false);
});
