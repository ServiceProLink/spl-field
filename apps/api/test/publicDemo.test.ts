import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createHash } from "node:crypto";
import { auth, createContext, login } from "./helpers";
import { many, one, run, type DB } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import {
  PUBLIC_DEMO_COMPANY_ID,
  PUBLIC_DEMO_OWNER_ID,
  ensurePublicDemoCompany,
  publicDemoBlockedReason,
  publicDemoGhlClient,
  resetPublicDemoCompany,
  schedulePublicDemoReset,
} from "../src/publicDemo";
import { ghlDelivery } from "../src/services/compliance";
import { ghlFor } from "../src/services/ghlConnect";
import { notifyUsers, setPushTestTransport } from "../src/services/push";
import { sendLeadSmsAlert } from "../src/services/leadSmsAlerts";
import { recordCustomerSend } from "../src/services/office";
import { capReached, dailyCap } from "../src/services/ai/assist";
import { resetPublicDemoModelCalls, runAsPublicDemo, takePublicDemoModelCall } from "../src/services/ai/publicDemoGuard";
import { msUntilNextDemoReset } from "../src/demoNightlyReset";
import type { GhlClient } from "../src/ghl/types";

const DEMO = PUBLIC_DEMO_COMPANY_ID;
const savedEnv = { ...process.env };
afterEach(() => {
  for (const key of ["GHL_ALLOW_OUTBOUND", "PUBLIC_DEMO_AI_DAILY_CAP", "PUBLIC_DEMO_AI_MODEL_CALLS_PER_DAY", "PUSH_MODE", "PUBLIC_DEMO"]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  setPushTestTransport(null);
  resetPublicDemoModelCalls();
});

async function enterDemo(app: ReturnType<typeof createContext>["app"]) {
  const response = await app.request("/auth/public-demo", { method: "POST" });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { token: string; user: { id: string; role: string }; publicDemo: { signupUrl: string; resetsNightly: boolean } };
  return body;
}

/** Hash of every row that does NOT belong to the public demo, across every table (the isolation fingerprint). */
function othersFingerprint(db: DB): { hash: string; rows: number } {
  const hash = createHash("sha256");
  let rows = 0;
  const tables = many<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  for (const { name } of tables) {
    const cols = many<{ name: string }>(db, 'PRAGMA table_info("' + name + '")').map((c) => c.name);
    let where = "";
    if (name === "companies") where = " WHERE id <> '" + DEMO + "'";
    else if (cols.includes("company_id")) where = " WHERE company_id IS NULL OR company_id <> '" + DEMO + "'";
    else if (cols.includes("job_id") && cols.includes("user_id")) where = " WHERE user_id NOT IN (SELECT id FROM users WHERE company_id = '" + DEMO + "') AND job_id NOT IN (SELECT id FROM jobs WHERE company_id = '" + DEMO + "')";
    else if (cols.includes("job_id")) where = " WHERE job_id NOT IN (SELECT id FROM jobs WHERE company_id = '" + DEMO + "')";
    else if (cols.includes("user_id")) where = " WHERE user_id NOT IN (SELECT id FROM users WHERE company_id = '" + DEMO + "')";
    const data = many<Record<string, unknown>>(db, 'SELECT * FROM "' + name + '"' + where + " ORDER BY rowid");
    rows += data.length;
    hash.update(name + JSON.stringify(data));
  }
  return { hash: hash.digest("hex"), rows };
}

function demoCount(db: DB, table: string): number {
  return one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM "' + table + '" WHERE company_id = ?', DEMO)!.n;
}

test("public demo: /auth/public-demo signs in with no email, phone or password, as owner of the made-up demo company", async () => {
  const { app, db } = createContext();
  assert.equal(one(db, "SELECT id FROM companies WHERE id = ?", DEMO), undefined, "not seeded until first use (or startup)");
  const entered = await enterDemo(app);
  assert.equal(entered.user.id, PUBLIC_DEMO_OWNER_ID);
  assert.equal(entered.user.role, "owner");
  assert.equal(entered.publicDemo.signupUrl, "https://serviceprolink.io/get-started");
  const me = (await (await app.request("/auth/me", { headers: auth(entered.token) })).json()) as { company: { id: string; name: string }; publicDemo: { resetsNightly: boolean; textingAndEmailOff: boolean } | null; access: { mode: string } };
  assert.equal(me.company.id, DEMO);
  assert.equal(me.company.name, "Bayshore Concrete Coatings (Demo)");
  assert.doesNotMatch(me.company.name, /fortress/i);
  assert.equal(me.publicDemo?.resetsNightly, true);
  assert.equal(me.publicDemo?.textingAndEmailOff, true);
  assert.equal(me.access.mode, "full", "free plan: never a trial wall");

  // A normal account's /auth/me has no demo bar.
  const dawn = await login(app, DAWN_EMAIL);
  const fortressMe = (await (await app.request("/auth/me", { headers: auth(dawn.token) })).json()) as { publicDemo: unknown };
  assert.equal(fortressMe.publicDemo, null);

  // The demo users can't sign in with a password (random hash, never shown).
  const pw = await app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@bayshore-demo.example", password: "pilot-demo" }) });
  assert.equal(pw.status, 401);
});

test("public demo: seeded with leads (red/yellow/green), customers, jobs, estimates with lines + 24h / 48–72h care note, price book, crew and drafts", async () => {
  const { app, db } = createContext();
  const { token } = await enterDemo(app);
  const leads = (await (await app.request("/leads", { headers: auth(token) })).json()) as { leads: { completeness?: string; status: string }[] };
  const colors = new Set(leads.leads.map((lead) => lead.completeness));
  assert.ok(leads.leads.length >= 8);
  for (const color of ["red", "yellow", "green"]) assert.ok(colors.has(color), "has a " + color + " lead");
  assert.ok(demoCount(db, "customers") >= 8);
  const statuses = many<{ status: string }>(db, "SELECT DISTINCT status FROM jobs WHERE company_id = ?", DEMO).map((row) => row.status);
  for (const status of ["scheduled", "in_progress", "complete"]) assert.ok(statuses.includes(status), "job " + status);
  assert.ok(demoCount(db, "estimates") >= 4);
  assert.ok(one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id JOIN estimates e ON e.id = o.estimate_id WHERE e.company_id = ? AND l.unit_price > 0", DEMO)!.n >= 8);
  const care = one<{ estimate_care_note: string }>(db, "SELECT estimate_care_note FROM companies WHERE id = ?", DEMO)!.estimate_care_note;
  assert.match(care, /Light foot traffic: 24 hours/);
  assert.match(care, /48–72 hours/);
  assert.doesNotMatch(care, /12 hours/);
  assert.ok(demoCount(db, "price_book_items") >= 8);
  assert.ok(demoCount(db, "crews") >= 2);
  assert.ok(demoCount(db, "users") >= 5);
  assert.ok(one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM approval_drafts WHERE company_id = ? AND status = 'pending'", DEMO)!.n >= 3);
  assert.ok(demoCount(db, "invoices") >= 2);
  // Nothing made up points at a real-looking contact channel: phones are 555 numbers, emails are example domains.
  for (const row of many<{ phone: string | null; email: string | null }>(db, "SELECT phone, email FROM customers WHERE company_id = ? UNION ALL SELECT phone, email FROM users WHERE company_id = ? UNION ALL SELECT phone, email FROM leads WHERE company_id = ?", DEMO, DEMO, DEMO)) {
    if (row.phone) assert.match(row.phone, /^\+1813555\d{4}$/);
    if (row.email) assert.match(row.email, /@([a-z-]+\.)?example(\.com)?$/);
  }
  // Every estimate the customer opens in the demo shows the care note via the normal estimate page.
  const est = (await (await app.request("/estimates/est_pd_hernandez", { headers: auth(token) })).json()) as Record<string, unknown>;
  assert.ok(JSON.stringify(est).includes("Full flake garage floor system"));
});

test("public demo: tenant isolation – the demo can't read or change Fortress (co_fortress), and Fortress can't see the demo", async () => {
  const { app, db } = createContext();
  const dawn = await login(app, DAWN_EMAIL);
  // A Fortress customer and lead to aim at.
  const created = await app.request("/customers", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Real", lastName: "Fortress", phone: "(850) 555-0199", address1: "1 Fortress Way", city: "Pensacola", state: "FL", postalCode: "32501" }) });
  assert.ok(created.status === 201 || created.status === 200, "fortress customer created " + created.status);
  const fortressCustomer = one<{ id: string }>(db, "SELECT id FROM customers WHERE company_id = 'co_fortress' ORDER BY rowid DESC LIMIT 1")!;
  const fortressJob = one<{ id: string }>(db, "SELECT id FROM jobs WHERE company_id = 'co_fortress' LIMIT 1");
  const before = othersFingerprint(db);

  const { token } = await enterDemo(app);
  const afterSeed = othersFingerprint(db);
  assert.equal(afterSeed.hash, before.hash, "seeding the demo touched no other company");

  const customers = (await (await app.request("/customers", { headers: auth(token) })).json()) as { customers: { id: string; firstName?: string }[] };
  assert.ok(customers.customers.length > 0);
  assert.ok(customers.customers.every((c) => c.id.startsWith("cus_pd_")), "only demo customers listed");
  assert.equal(customers.customers.some((c) => c.id === fortressCustomer.id), false);
  const leadList = (await (await app.request("/leads", { headers: auth(token) })).json()) as { leads: { id: string }[] };
  assert.ok(leadList.leads.every((lead) => lead.id.startsWith("lead_pd_")));

  for (const path of ["/customers/" + fortressCustomer.id, ...(fortressJob ? ["/jobs/" + fortressJob.id] : [])]) {
    const res = await app.request(path, { headers: auth(token) });
    assert.ok([403, 404].includes(res.status), path + " -> " + res.status);
  }
  const patch = await app.request("/customers/" + fortressCustomer.id, { method: "PATCH", headers: auth(token), body: JSON.stringify({ firstName: "Hacked" }) });
  assert.ok([403, 404].includes(patch.status), "patch fortress customer -> " + patch.status);
  const text = await app.request("/customers/" + fortressCustomer.id + "/conversation/messages", { method: "POST", headers: auth(token), body: JSON.stringify({ body: "hi" }) });
  assert.ok([403, 404].includes(text.status), "text fortress customer -> " + text.status);
  assert.equal(one<{ first_name: string }>(db, "SELECT first_name FROM customers WHERE id = ?", fortressCustomer.id)!.first_name, "Real");

  // Creating things in the demo lands in the demo only.
  const mine = await app.request("/customers", { method: "POST", headers: auth(token), body: JSON.stringify({ firstName: "Visitor", lastName: "Test", phone: "(813) 555-0177" }) });
  assert.ok(mine.status === 201 || mine.status === 200);
  assert.ok(one(db, "SELECT id FROM customers WHERE company_id = ? AND first_name = 'Visitor'", DEMO));
  assert.equal(othersFingerprint(db).hash, before.hash, "demo activity touched no other company");

  // And Fortress staff never see demo records.
  const fortressList = (await (await app.request("/customers", { headers: auth(dawn.token) })).json()) as { customers: { id: string }[] };
  assert.equal(fortressList.customers.some((c) => c.id.startsWith("cus_pd_")), false);
  const demoCustomer = await app.request("/customers/cus_pd_walker", { headers: auth(dawn.token) });
  assert.ok([403, 404].includes(demoCustomer.status));
});

test("public demo: no outbound – texts, emails, GoHighLevel, push, lead text alerts, Stripe pay links and inbound webhooks are all blocked", async () => {
  const ctx = createContext();
  const { app, db, ghl } = ctx;
  const { token } = await enterDemo(app);
  // Worst case: outbound turned on for the install AND someone flips the demo's direct-send switch in the database.
  process.env.GHL_ALLOW_OUTBOUND = "1";
  run(db, "UPDATE companies SET ghl_direct_send = 1, lead_sms_alert_enabled = 1, lead_sms_alert_phone = '+18135550100' WHERE id = ?", DEMO);
  run(db, "UPDATE companies SET ghl_direct_send = 1 WHERE id = 'co_fortress'");
  assert.equal(ghlDelivery(db, DEMO), "blocked");
  assert.equal(ghlDelivery(db, "co_fortress"), "direct", "the gate is demo-only; Fortress is unchanged");

  // GoHighLevel: the demo never gets a real client, even if the install's client is live.
  const liveCalls: string[] = [];
  const liveFake = new Proxy({ mode: "live" }, { get: (target, prop) => (prop === "mode" ? "live" : async () => { liveCalls.push(String(prop)); return {}; }) }) as unknown as GhlClient;
  const liveDeps = { db, ghl: liveFake, now: () => new Date(), uploadDir: ctx.uploadDir, authSecret: "x", publicApiUrl: "http://api.test" };
  const client = ghlFor(liveDeps, DEMO);
  assert.equal(client.mode, "mock");
  await client.sendSms({ locationId: "", contactId: "c", message: "hi", fromNumber: "" });
  await client.sendEmail({ locationId: "", contactId: "c", subject: "s", html: "<p>h</p>", message: "h" });
  await client.findOrCreateContact({ locationId: "", firstName: "a", lastName: "b", email: "a@example.com", phone: null, address1: null, city: null, state: null, postalCode: null });
  assert.deepEqual(liveCalls, []);
  assert.equal(publicDemoGhlClient().mode, "mock");

  // Text from the conversation screen: saved as a simulated message, the install's GHL client is never called.
  const callsBefore = ghl.calls.length;
  const sent = await app.request("/customers/cus_pd_walker/conversation/messages", { method: "POST", headers: auth(token), body: JSON.stringify({ body: "Hi Brian, confirming tomorrow at 10." }) });
  assert.equal(sent.status, 201);
  assert.equal(ghl.calls.length, callsBefore, "no GoHighLevel call for a demo text");
  const msg = one<{ ghl_message_id: string | null }>(db, "SELECT ghl_message_id FROM messages WHERE company_id = ? AND body LIKE 'Hi Brian, confirming%'", DEMO)!;
  assert.match(msg.ghl_message_id ?? "", /^demo_/);

  // Estimate / invoice style customer sends: Outbox preview only.
  for (const channel of ["text", "email"] as const) {
    const result = await recordCustomerSend(liveDeps, { companyId: DEMO, estimateId: "est_pd_hernandez", channel, to: channel === "text" ? "+18135550111" : "maria.hernandez@example.com", subject: channel === "email" ? "Your estimate" : null, body: "Your estimate is ready", html: null, attachmentName: null, actorId: PUBLIC_DEMO_OWNER_ID });
    assert.ok(result);
  }
  assert.deepEqual(liveCalls, [], "recordCustomerSend never reached GoHighLevel");
  const outbox = many<{ status: string }>(db, "SELECT status FROM outbox_messages WHERE company_id = ?", DEMO);
  assert.ok(outbox.length >= 2);
  assert.ok(outbox.every((row) => row.status !== "sent"), "outbox rows stay previews: " + outbox.map((r) => r.status).join(","));
  const estimateSend = await app.request("/estimates/est_pd_walker/send", { method: "POST", headers: auth(token), body: JSON.stringify({ channels: ["text", "email"] }) });
  assert.ok(estimateSend.status < 500, "estimate send answers cleanly: " + estimateSend.status);
  assert.equal(ghl.calls.length, callsBefore);

  // Push: logged in the bell, never handed to Expo.
  process.env.PUSH_MODE = "expo";
  let expoCalls = 0;
  setPushTestTransport(async () => { expoCalls += 1; return new Response(JSON.stringify({ data: [{ status: "ok" }] }), { status: 200 }); });
  run(db, "INSERT INTO push_tokens (token, company_id, user_id, platform, created_at, updated_at) VALUES ('ExponentPushToken[demo-test]', ?, ?, 'ios', ?, ?)", DEMO, PUBLIC_DEMO_OWNER_ID, new Date().toISOString(), new Date().toISOString());
  await notifyUsers(liveDeps, { companyId: DEMO, userIds: [PUBLIC_DEMO_OWNER_ID], kind: "new_lead" as never, refId: "lead_pd_1", title: "New lead", body: "Chris Dalton" });
  assert.equal(expoCalls, 0);
  const pushRow = one<{ status: string; detail: string }>(db, "SELECT status, detail FROM push_log WHERE company_id = ? ORDER BY rowid DESC LIMIT 1", DEMO);
  assert.ok(pushRow, "the alert is still in the in-app bell");
  assert.equal(pushRow.status, "logged");
  assert.match(pushRow.detail, /Public demo/);

  // Lead text alerts: never for the demo.
  assert.equal(await sendLeadSmsAlert(liveDeps, DEMO, "New lead"), false);
  assert.deepEqual(liveCalls, []);

  // Customer pay link for a demo invoice never reaches Stripe.
  const invoiceToken = one<{ public_token: string }>(db, "SELECT public_token FROM invoices WHERE company_id = ? AND id = 'inv_pd_miller'", DEMO)!.public_token;
  const checkout = await app.request("/public/invoices/" + invoiceToken + "/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.ok([404, 409].includes(checkout.status), "checkout -> " + checkout.status);

  // Inbound webhooks addressed to the demo company are refused before any handler runs, even with the demo's own token.
  run(db, "UPDATE companies SET web_form_token = 'demo-form-token', inbound_email_token = 'demo-mail-token', inbound_email_enabled = 1 WHERE id = ?", DEMO);
  for (const [path, tok] of [["/webhooks/web-form/" + DEMO, "demo-form-token"], ["/webhooks/inbound-email/" + DEMO, "demo-mail-token"]]) {
    const res = await app.request(path + "?token=" + tok, { method: "POST", headers: { "content-type": "application/json", "x-form-token": tok, "x-inbound-token": tok }, body: JSON.stringify({ name: "Spam Bot", email: "spam@example.com", phone: "8135550199", from: "spam@example.com", subject: "hi", text: "quote please" }) });
    assert.equal(res.status, 401, path + " with the real token");
  }
  for (const path of ["/webhooks/web-form/" + DEMO, "/webhooks/inbound-email/" + DEMO, "/webhooks/leads/" + DEMO, "/webhooks/ghl-leads/" + DEMO, "/intake/email/" + DEMO]) {
    const res = await app.request(path + "?token=anything", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Spam", email: "spam@example.com" }) });
    assert.equal(res.status, 401, path);
  }
  assert.equal(one(db, "SELECT id FROM leads WHERE company_id = ? AND email = 'spam@example.com'", DEMO), undefined);
});

test("public demo: account, billing, integration, invite, import and payment changes are locked; normal work still works", async () => {
  const { app, db } = createContext();
  const { token } = await enterDemo(app);
  const locked: [string, string, unknown][] = [
    ["POST", "/auth/password", { currentPassword: "x", newPassword: "something-new-123" }],
    ["POST", "/team/invite", { email: "someone@gmail.com", name: "Real Person", role: "dispatcher" }],
    ["POST", "/billing/checkout", {}],
    ["POST", "/billing/portal", {}],
    ["PUT", "/settings/ghl-connection", { locationId: "x", token: "y" }],
    ["POST", "/settings/payments/connect", {}],
    ["POST", "/accounting/quickbooks/connect", {}],
    ["PATCH", "/settings/company", { name: "Fortress Floor Coatings" }],
    ["PATCH", "/settings/lead-alerts", { enabled: true, phone: "8505550100" }],
    ["PATCH", "/settings/inbound-email", { enabled: true }],
    ["POST", "/import/csv/inspect", {}],
    ["POST", "/company/close", {}],
    ["POST", "/account/delete", {}],
    ["POST", "/push/register", { token: "ExponentPushToken[x]" }],
    ["POST", "/platform/companies", {}],
  ];
  for (const [method, path, body] of locked) {
    const res = await app.request(path, { method, headers: auth(token), body: JSON.stringify(body) });
    assert.equal(res.status, 403, method + " " + path + " -> " + res.status);
    const json = (await res.json()) as { error: { code: string; message: string } };
    assert.equal(json.error.code, "PUBLIC_DEMO_LOCKED");
    assert.ok(json.error.message.length > 10);
  }
  assert.equal(one<{ name: string }>(db, "SELECT name FROM companies WHERE id = ?", DEMO)!.name, "Bayshore Concrete Coatings (Demo)");
  assert.equal(many(db, "SELECT id FROM users WHERE company_id = ? AND email = 'someone@gmail.com'", DEMO).length, 0);
  // Reading settings and doing normal work is fine.
  const lead = await app.request("/leads", { method: "POST", headers: auth(token), body: JSON.stringify({ firstName: "Try", lastName: "Out", phone: "(813) 555-0188", source: "Website" }) });
  assert.equal(lead.status, 201);
  // Pure rule checks.
  assert.equal(publicDemoBlockedReason("GET", "/billing"), null);
  assert.ok(publicDemoBlockedReason("POST", "/billing/subscribe"));
  assert.equal(publicDemoBlockedReason("POST", "/leads"), null);
});

test("public demo: daily AI helper cap is small and shared, with a friendly message; Fortress's cap is unchanged", async () => {
  process.env.PUBLIC_DEMO_AI_DAILY_CAP = "3";
  const { app, db } = createContext();
  const { token } = await enterDemo(app);
  assert.equal(dailyCap(DEMO), 3);
  assert.equal(dailyCap("co_fortress"), 50);
  for (let i = 0; i < 3; i += 1) {
    const res = await app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question: "How many open estimates do we have?" }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { capped?: boolean };
    assert.notEqual(body.capped, true, "question " + (i + 1) + " answered");
  }
  assert.equal(capReached(db, DEMO, new Date("2026-10-22T15:00:00.000Z")), true);
  const capped = await app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question: "And how many jobs?" }) });
  const cappedBody = (await capped.json()) as { capped?: boolean; answer: string };
  assert.equal(cappedBody.capped, true);
  assert.match(cappedBody.answer, /public demo has used today's 3 AI helper requests/);
  const suggest = await app.request("/customers/cus_pd_walker/conversation/suggest", { method: "POST", headers: auth(token), body: "{}" });
  assert.equal(suggest.status, 429);
  assert.match(((await suggest.json()) as { error: { message: string } }).error.message, /public demo/);
  // Fortress is untouched by the demo's cap.
  assert.equal(capReached(db, "co_fortress", new Date("2026-10-22T15:00:00.000Z")), false);
  const dawn = await login(app, DAWN_EMAIL);
  const fortressAsk = (await (await app.request("/ask", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ question: "How many open estimates do we have?" }) })).json()) as { capped?: boolean };
  assert.notEqual(fortressAsk.capped, true);
});

test("public demo: live model calls inside a demo request draw on a global daily budget; outside the demo nothing changes", async () => {
  process.env.PUBLIC_DEMO_AI_MODEL_CALLS_PER_DAY = "2";
  resetPublicDemoModelCalls();
  assert.equal(takePublicDemoModelCall(), true, "outside the demo: always allowed");
  const results = await runAsPublicDemo(async () => [takePublicDemoModelCall(), takePublicDemoModelCall(), takePublicDemoModelCall()]);
  assert.deepEqual(results, [true, true, false]);
  assert.equal(takePublicDemoModelCall(), true, "Fortress / everyone else unaffected");
});

test("resetPublicDemoCompany deletes and re-seeds ONLY co_public_demo, leaving every other company's rows byte-for-byte the same", async () => {
  const { app, db } = createContext();
  const dawn = await login(app, DAWN_EMAIL);
  await app.request("/customers", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Keep", lastName: "Me", phone: "(850) 555-0123" }) });
  await app.request("/leads", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Keep", lastName: "Lead", phone: "(850) 555-0124", source: "Website" }) });
  const before = othersFingerprint(db);
  assert.ok(before.rows > 50);

  const { token } = await enterDemo(app);
  const fresh = { customers: demoCount(db, "customers"), leads: demoCount(db, "leads"), jobs: demoCount(db, "jobs"), estimates: demoCount(db, "estimates"), lines: demoCount(db, "estimate_lines"), users: demoCount(db, "users") };
  // Visitors make a mess.
  await app.request("/customers", { method: "POST", headers: auth(token), body: JSON.stringify({ firstName: "Messy", lastName: "Visitor", phone: "(813) 555-0166" }) });
  await app.request("/leads", { method: "POST", headers: auth(token), body: JSON.stringify({ firstName: "Junk", lastName: "Lead", phone: "(813) 555-0167", source: "Website" }) });
  await app.request("/customers/cus_pd_walker", { method: "PATCH", headers: auth(token), body: JSON.stringify({ firstName: "Renamed" }) });
  run(db, "INSERT INTO job_assignees (id, job_id, user_id, position) VALUES ('ja_extra', 'job_pd_patel', 'usr_pd_luis', 2)");
  assert.ok(demoCount(db, "customers") > fresh.customers);

  const result = resetPublicDemoCompany(db);
  assert.equal(result.companyId, DEMO);
  assert.ok(result.deletedRows > 50);
  assert.equal(othersFingerprint(db).hash, before.hash, "no other company's rows changed");
  assert.deepEqual({ customers: demoCount(db, "customers"), leads: demoCount(db, "leads"), jobs: demoCount(db, "jobs"), estimates: demoCount(db, "estimates"), lines: demoCount(db, "estimate_lines"), users: demoCount(db, "users") }, fresh);
  assert.equal(one(db, "SELECT id FROM customers WHERE company_id = ? AND first_name = 'Messy'", DEMO), undefined);
  assert.equal(one<{ first_name: string }>(db, "SELECT first_name FROM customers WHERE id = 'cus_pd_walker'")!.first_name, "Brian");
  assert.equal(one(db, "SELECT id FROM job_assignees WHERE id = 'ja_extra'"), undefined);
  assert.equal(many(db, "PRAGMA foreign_key_check").length, 0);
  // Fortress data is still there.
  assert.ok(one(db, "SELECT id FROM customers WHERE company_id = 'co_fortress' AND first_name = 'Keep'"));
  assert.ok(one(db, "SELECT id FROM leads WHERE company_id = 'co_fortress' AND first_name = 'Keep'"));

  // The old demo token still works after the reset (same demo user id).
  const me = await app.request("/auth/me", { headers: auth(token) });
  assert.equal(me.status, 200);
  // Running it again is stable.
  resetPublicDemoCompany(db);
  assert.equal(othersFingerprint(db).hash, before.hash);
  assert.equal(demoCount(db, "customers"), fresh.customers);
  // ensure* never re-seeds an existing demo.
  assert.equal(ensurePublicDemoCompany(db), false);
});

test("public demo: nightly reset is scheduled for 4:00 AM Central, and PUBLIC_DEMO=0 turns the demo off", async () => {
  const wait = msUntilNextDemoReset(new Date("2026-12-12T16:00:00.000Z"), 4, "America/Chicago");
  // 10:00 AM CST -> next 4:00 AM CST is 18 hours away.
  assert.equal(wait, 18 * 3_600_000);
  const lines: string[] = [];
  const handle = schedulePublicDemoReset(createContext().db, (line) => lines.push(line));
  handle.stop();
  assert.match(lines[0] ?? "", /4:00 AM Central/);
  process.env.PUBLIC_DEMO = "0";
  const { app } = createContext();
  const res = await app.request("/auth/public-demo", { method: "POST" });
  assert.equal(res.status, 404);
});
