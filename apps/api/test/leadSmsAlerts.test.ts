/**
 * Optional text (SMS) copy of the office lead alerts (Dec 12 2026): off by default for every company, validated phone,
 * goes out through the company's own GoHighLevel only when outbound is live, best effort, company isolated.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const ADAM = "lukekeenum@gmail.com"; // Fortress installer (crew)

async function call(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function postForm(ctx: Ctx, companyId: string, token: string, fields: Record<string, string>) {
  const res = await ctx.app.request("/webhooks/web-form/" + companyId + "?token=" + encodeURIComponent(token), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fields) });
  return { status: res.status, data: (await res.json()) as any };
}
let seq = 0;
async function postEmail(ctx: Ctx, companyId: string, token: string, email: Record<string, unknown>) {
  const res = await ctx.app.request("/webhooks/inbound-email/" + companyId + "?token=" + encodeURIComponent(token), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message_id: "<sms" + (seq += 1) + "@mail.test>", ...email }) });
  return { status: res.status, data: (await res.json()) as any };
}

const ALERT_A = "(850) 860-1181";
const ALERT_A_E164 = "+18508601181";
const ALERT_B = "(904) 555-0123";

async function setup(options: { live?: boolean } = {}) {
  const saved = { out: process.env.GHL_ALLOW_OUTBOUND, demo: process.env.DEMO_MODE };
  delete process.env.DEMO_MODE;
  if (options.live === false) delete process.env.GHL_ALLOW_OUTBOUND;
  else process.env.GHL_ALLOW_OUTBOUND = "1";
  const ctx = createContext();
  const restore = () => {
    if (saved.out === undefined) delete process.env.GHL_ALLOW_OUTBOUND; else process.env.GHL_ALLOW_OUTBOUND = saved.out;
    if (saved.demo !== undefined) process.env.DEMO_MODE = saved.demo;
  };
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, ADAM);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const A = { token: dawn.token, companyId: IDS.company };
  const B = { token: sb.token as string, companyId: sb.companyId as string };
  run(ctx.db, "UPDATE companies SET ghl_direct_send = 1 WHERE id IN (?, ?)", A.companyId, B.companyId);
  const formA = (await call(ctx, A.token, "GET", "/settings/web-form")).data.webForm;
  const formB = (await call(ctx, B.token, "GET", "/settings/web-form")).data.webForm;
  const inA = (await call(ctx, A.token, "PATCH", "/settings/inbound-email", { enabled: true })).data.inboundEmail;
  const inB = (await call(ctx, B.token, "PATCH", "/settings/inbound-email", { enabled: true })).data.inboundEmail;
  return { ctx, A, B, adam, formA, formB, inA, inB, restore };
}
const turnOn = (ctx: Ctx, who: { token: string }, phone: string) => call(ctx, who.token, "PATCH", "/settings/lead-alerts", { enabled: true, phone });
const textsTo = (ctx: Ctx, e164: string) => {
  const contacts = [...ctx.ghl.contacts.values()].filter((contact) => contact.phone === e164).map((contact) => contact.id);
  return ctx.ghl.messages.filter((message) => contacts.includes(message.contactId));
};

test("default OFF for every company, including Fortress: web-form and email leads send no text", async () => {
  const { ctx, A, formA, inA, restore } = await setup();
  try {
    const rows = many<{ id: string; lead_sms_alert_enabled: number; lead_sms_alert_phone: string | null }>(ctx.db, "SELECT id, lead_sms_alert_enabled, lead_sms_alert_phone FROM companies");
    assert.ok(rows.length >= 2);
    for (const row of rows) { assert.equal(row.lead_sms_alert_enabled, 0, row.id); assert.equal(row.lead_sms_alert_phone, null, row.id); }
    const settings = (await call(ctx, A.token, "GET", "/settings/lead-alerts")).data.leadAlerts;
    assert.equal(settings.enabled, false);
    assert.equal(settings.phone, "");
    const form = await postForm(ctx, A.companyId, formA.token, { name: "Pat Smith", phone: "8505550144", email: "pat@example.com", notes: "garage floor" });
    assert.ok([200, 201].includes(form.status), String(form.status));
    const mail = await postEmail(ctx, A.companyId, inA.token, { from: "Lee Jones <lee@example.com>", subject: "Quote please", text: "Need a quote for my garage floor." });
    assert.ok([200, 201].includes(mail.status), String(mail.status));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(ctx.ghl.messages.length, 0, "no text goes out unless a company turns it on");
    assert.equal(ctx.ghl.calls.filter((entry) => entry.op === "sendSms" || entry.op === "findOrCreateContact").length, 0);
  } finally { restore(); }
});

test("settings: office only, enabling needs a valid phone, phone saved as E.164, disable keeps number, clearing while on is refused", async () => {
  const { ctx, A, adam, restore } = await setup();
  try {
    assert.equal((await call(ctx, adam.token, "GET", "/settings/lead-alerts")).status, 403, "crew can't see it");
    assert.equal((await call(ctx, adam.token, "PATCH", "/settings/lead-alerts", { enabled: true, phone: ALERT_A })).status, 403);
    assert.equal((await ctx.app.request("/settings/lead-alerts")).status, 401, "signed out is refused");
    const noPhone = await call(ctx, A.token, "PATCH", "/settings/lead-alerts", { enabled: true });
    assert.equal(noPhone.status, 400);
    assert.equal(noPhone.data.error?.code ?? noPhone.data.code, "PHONE_REQUIRED");
    const bad = await call(ctx, A.token, "PATCH", "/settings/lead-alerts", { enabled: true, phone: "123" });
    assert.equal(bad.status, 400);
    assert.equal((await call(ctx, A.token, "PATCH", "/settings/lead-alerts", { phone: "not a phone" })).status, 400);
    assert.equal((await call(ctx, A.token, "PATCH", "/settings/lead-alerts", { enabled: "yes", phone: ALERT_A })).status, 400);
    assert.equal(one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM companies WHERE lead_sms_alert_enabled = 1")!.n, 0, "nothing turned on by the failed tries");
    const on = await turnOn(ctx, A, ALERT_A);
    assert.equal(on.status, 200);
    assert.equal(on.data.leadAlerts.enabled, true);
    assert.equal(on.data.leadAlerts.phoneE164, ALERT_A_E164);
    assert.equal(on.data.leadAlerts.phone, ALERT_A);
    assert.equal(one<{ p: string }>(ctx.db, "SELECT lead_sms_alert_phone AS p FROM companies WHERE id = ?", A.companyId)!.p, ALERT_A_E164);
    assert.equal((await call(ctx, A.token, "PATCH", "/settings/lead-alerts", { phone: "" })).status, 400, "can't clear the number while texts are on");
    const off = await call(ctx, A.token, "PATCH", "/settings/lead-alerts", { enabled: false });
    assert.equal(off.data.leadAlerts.enabled, false);
    assert.equal(off.data.leadAlerts.phoneE164, ALERT_A_E164, "the number is kept");
    const cleared = await call(ctx, A.token, "PATCH", "/settings/lead-alerts", { phone: "" });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.leadAlerts.phone, "");
  } finally { restore(); }
});

test("enabled but outbound is not live: nothing is texted", async () => {
  const { ctx, A, formA, restore } = await setup({ live: false });
  try {
    const on = await turnOn(ctx, A, ALERT_A);
    assert.equal(on.data.leadAlerts.textingLive, false);
    await postForm(ctx, A.companyId, formA.token, { name: "Pat Smith", phone: "8505550144" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(ctx.ghl.messages.length, 0, "same GHL_ALLOW_OUTBOUND gate as every other text");
  } finally { restore(); }
});

test("enabled: a new website form lead texts the alert number once, reusing one alert contact and touching no customer", async () => {
  const { ctx, A, formA, restore } = await setup();
  try {
    const on = await turnOn(ctx, A, ALERT_A);
    assert.equal(on.data.leadAlerts.textingLive, true);
    const customersBefore = one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM customers WHERE company_id = ? AND ghl_contact_id IS NOT NULL", A.companyId)!.n;
    const first = await postForm(ctx, A.companyId, formA.token, { name: "Pat Smith", phone: "8505550144", notes: "garage floor" });
    assert.ok([200, 201].includes(first.status), String(first.status));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const sent = textsTo(ctx, ALERT_A_E164);
    assert.equal(sent.length, 1);
    assert.match(sent[0].message, /^New lead: Pat Smith \(/);
    assert.match(sent[0].message, /Missing: /);
    assert.ok(sent[0].fromNumber.length > 0, "uses the company's own from-number");
    assert.equal(ctx.ghl.messages.length, 1, "no text to the customer");
    // A second lead reuses the remembered alert contact (no second lookup).
    await postForm(ctx, A.companyId, formA.token, { name: "Quinn Lee", phone: "8505550155" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(textsTo(ctx, ALERT_A_E164).length, 2);
    assert.equal(ctx.ghl.calls.filter((entry) => entry.op === "findOrCreateContact").length, 1);
    assert.equal(one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM customers WHERE company_id = ? AND ghl_contact_id IS NOT NULL", A.companyId)!.n, customersBefore, "no customer was linked to the office contact");
    // Changing the number forgets the old contact.
    await turnOn(ctx, A, "(850) 555-0188");
    assert.equal(one<{ c: string | null }>(ctx.db, "SELECT lead_sms_alert_contact_id AS c FROM companies WHERE id = ?", A.companyId)!.c, null);
  } finally { restore(); }
});

test("enabled: an open lead turning Ready (green) texts once", async () => {
  const { ctx, A, formA, restore } = await setup();
  try {
    await turnOn(ctx, A, ALERT_A);
    const first = await postForm(ctx, A.companyId, formA.token, { name: "Gia Green", phone: "8505550162" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(first.data.completeness === "green", false);
    assert.equal(textsTo(ctx, ALERT_A_E164).length, 1);
    const second = await postForm(ctx, A.companyId, formA.token, { name: "Gia Green", phone: "8505550162", address: "1 Bay St", city: "Milton", project_type: "Garage floor" });
    assert.equal(second.data.deduped, true);
    assert.equal(second.data.completeness, "green");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const sent = textsTo(ctx, ALERT_A_E164);
    assert.equal(sent.length, 2);
    assert.match(sent[1].message, /^Lead ready: Gia Green/);
  } finally { restore(); }
});

test("enabled: inbound email lead, lead turning green by email, and an existing customer's email each text", async () => {
  const { ctx, A, inA, restore } = await setup();
  try {
    await turnOn(ctx, A, ALERT_A);
    const lead = await postEmail(ctx, A.companyId, inA.token, { from: "Lee Jones <lee@example.com>", subject: "Garage floor quote", text: "Hi, I need a quote for my garage floor." });
    assert.ok([200, 201].includes(lead.status), String(lead.status));
    assert.equal(lead.data.action, "lead_created");
    assert.equal(textsTo(ctx, ALERT_A_E164).length, 1);
    assert.match(textsTo(ctx, ALERT_A_E164)[0].message, /^New lead: /);
    const reply = await postEmail(ctx, A.companyId, inA.token, { from: "Lee Jones <lee@example.com>", subject: "Re: Garage floor quote", text: "Lee Jones, my number is 850-555-0177 and the address is 12 Palm Ave, Gulf Breeze FL 32561. It is a garage floor." });
    assert.ok([200, 201].includes(reply.status), String(reply.status));
    assert.equal(reply.data.flipped_to_green, true, JSON.stringify(reply.data));
    {
      assert.match(textsTo(ctx, ALERT_A_E164).at(-1)!.message, /^Lead ready: /);
    }
    const before = textsTo(ctx, ALERT_A_E164).length;
    run(ctx.db, "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, sms_opted_out, phone_type, updated_at) VALUES ('cus_sms_existing', ?, NULL, 'Sam', 'Existing', '+18505550190', 'sam@example.com', 0, 'mobile', '2026-12-12T00:00:00.000Z')", A.companyId);
    const existing = await postEmail(ctx, A.companyId, inA.token, { from: "Sam Existing <sam@example.com>", subject: "Question about my invoice date", text: "When are you coming Tuesday?" });
    assert.ok([200, 201].includes(existing.status), String(existing.status));
    assert.equal(existing.data.action, "customer_note");
    const sent = textsTo(ctx, ALERT_A_E164);
    assert.equal(sent.length, before + 1);
    assert.match(sent.at(-1)!.message, /^Email from existing customer Sam Existing/);
  } finally { restore(); }
});

test("a text failure never breaks ingestion: web form and inbound email still answer 200 and the lead is saved", async () => {
  const { ctx, A, formA, inA, restore } = await setup();
  try {
    await turnOn(ctx, A, ALERT_A);
    ctx.ghl.failNext = { op: "sendSms", error: new Error("GoHighLevel is down") };
    const form = await postForm(ctx, A.companyId, formA.token, { name: "Pat Smith", phone: "8505550144" });
    assert.ok([200, 201].includes(form.status), String(form.status));
    assert.equal(one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM leads WHERE id = ?", form.data.lead_id)!.n, 1);
    ctx.ghl.failNext = { op: "findOrCreateContact", error: new Error("lookup failed") };
    run(ctx.db, "UPDATE companies SET lead_sms_alert_contact_id = NULL WHERE id = ?", A.companyId);
    const mail = await postEmail(ctx, A.companyId, inA.token, { from: "Lee Jones <lee@example.com>", subject: "Garage floor quote", text: "I need a quote for my garage floor." });
    assert.ok([200, 201].includes(mail.status), String(mail.status));
    assert.equal(mail.data.action, "lead_created");
    // Push alerts still went out to the office alongside the failed text.
    assert.ok(many(ctx.db, "SELECT id FROM push_log WHERE kind = 'new_lead'").length >= 1);
  } finally { restore(); }
});

test("company isolation: each company texts only its own number, a company that is off sends nothing", async () => {
  const { ctx, A, B, formA, formB, inB, restore } = await setup();
  try {
    await turnOn(ctx, B, ALERT_B);
    assert.equal(one<{ e: number }>(ctx.db, "SELECT lead_sms_alert_enabled AS e FROM companies WHERE id = ?", A.companyId)!.e, 0, "B turning it on leaves A off");
    assert.equal((await call(ctx, A.token, "GET", "/settings/lead-alerts")).data.leadAlerts.enabled, false);
    await postForm(ctx, A.companyId, formA.token, { name: "Pat Smith", phone: "8505550144" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(ctx.ghl.messages.length, 0, "A is off, so a lead for A texts nobody");
    await postForm(ctx, B.companyId, formB.token, { name: "Bo Bayou", phone: "9045550144" });
    await postEmail(ctx, B.companyId, inB.token, { from: "Cy Cyp <cy@example.com>", subject: "Floor quote", text: "I need a quote for my garage floor." });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(textsTo(ctx, "+19045550123").length, 2);
    assert.equal(ctx.ghl.messages.length, 2, "only B's number got texts");
    // A turns on with its own number: A's leads go to A's number, never B's.
    await turnOn(ctx, A, ALERT_A);
    await postForm(ctx, A.companyId, formA.token, { name: "Quinn Lee", phone: "8505550155" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(textsTo(ctx, ALERT_A_E164).length, 1);
    assert.equal(textsTo(ctx, "+19045550123").length, 2);
    assert.notEqual(
      one<{ c: string }>(ctx.db, "SELECT lead_sms_alert_contact_id AS c FROM companies WHERE id = ?", A.companyId)!.c,
      one<{ c: string }>(ctx.db, "SELECT lead_sms_alert_contact_id AS c FROM companies WHERE id = ?", B.companyId)!.c,
    );
  } finally { restore(); }
});
