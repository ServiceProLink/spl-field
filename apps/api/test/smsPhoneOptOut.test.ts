import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { id, migrate, one, run } from "../src/db";
import { phoneOptedOut } from "../src/smsOptOut";
import { applyConsentCapture, logOptOut } from "../src/services/consentRecords";
import { handleInboundSmsKeywords } from "../src/services/smsCompliance";
import { recordCustomerSend } from "../src/services/office";
import { releaseQueuedMessages, sendJobMessage } from "../src/services/messages";
import { sendLeadSmsAlert } from "../src/services/leadSmsAlerts";
import { findCustomerByContact } from "../src/services/webFormLeads";
import { matchInboundCustomer } from "../src/services/conversations";
import type { AppDeps, JobRow } from "../src/services/types";
import { IDS } from "../src/seed";
import { createAssignedJob, createContext, postWebhook } from "./helpers";

const PHONE = "8505550371";

function setup() {
  const ctx = createContext();
  const saved = { out: process.env.GHL_ALLOW_OUTBOUND, demo: process.env.DEMO_MODE };
  process.env.GHL_ALLOW_OUTBOUND = "1";
  delete process.env.DEMO_MODE;
  const now = ctx.now.value.toISOString();
  run(ctx.db, "INSERT INTO companies (id, name, slug, timezone, status, created_at, ghl_direct_send) VALUES ('co_other', 'Other', 'other', 'America/Chicago', 'active', ?, 1)", now);
  run(ctx.db, "UPDATE companies SET ghl_direct_send = 1 WHERE id = ?", IDS.company);
  const deps: AppDeps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" };
  const add = (phone: string | null, companyId: string = IDS.company, email: string | null = null) => {
    const customerId = id("cus");
    run(ctx.db, "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, sms_opted_out, sms_consent, phone_type, updated_at) VALUES (?, ?, ?, 'Pat', 'Test', ?, ?, 0, 1, 'mobile', ?)",
      customerId, companyId, "ghl_" + customerId, phone, email, now);
    return customerId;
  };
  const flags = (customerId: string) => ({ ...one<{ sms_opted_out: number; sms_consent: number }>(ctx.db, "SELECT sms_opted_out, sms_consent FROM customers WHERE id = ?", customerId)! });
  const keyword = (body: string, companyId: string = IDS.company, phone = "+1 (850) 555-0371") => handleInboundSmsKeywords(deps, companyId, { phone, body });
  const clearFlags = (customerId: string) => run(ctx.db, "UPDATE customers SET sms_opted_out = 0, sms_consent = 1 WHERE id = ?", customerId);
  const text = (customerId: string | null, to: string, companyId: string = IDS.company) =>
    recordCustomerSend(deps, { companyId, estimateId: null, customerId, channel: "text", to, subject: null, body: "Hello", html: null, attachmentName: null, actorId: null });
  const smsCount = () => ctx.ghl.calls.filter((call) => call.op === "sendSms").length;
  const done = () => {
    if (saved.out === undefined) delete process.env.GHL_ALLOW_OUTBOUND; else process.env.GHL_ALLOW_OUTBOUND = saved.out;
    if (saved.demo !== undefined) process.env.DEMO_MODE = saved.demo;
  };
  return { ctx, deps, now, add, flags, keyword, clearFlags, text, smsCount, done };
}

test("STOP before a customer exists blocks every formatted version only in that company", async () => {
  const s = setup();
  try {
    await s.keyword("STOP");
    const log = one<{ customer_id: string | null }>(s.ctx.db, "SELECT customer_id FROM opt_out_log WHERE company_id = ? AND action = 'opt_out'", IDS.company);
    assert.equal(log?.customer_id, null);
    for (const phone of [PHONE, "+18505550371", "(850) 555-0371", "850.555.0371"]) {
      assert.equal(phoneOptedOut(s.ctx.db, IDS.company, phone), true, phone);
      const blocked = await s.text(null, phone);
      assert.equal(blocked.status, "blocked");
    }
    const other = s.add("(850) 555-0371", "co_other");
    assert.equal(s.flags(other).sms_opted_out, 0);
    assert.equal((await s.text(other, PHONE, "co_other")).status, "sent");
    assert.equal(s.smsCount(), 1);
  } finally { s.done(); }
});

test("customers created, matched, or given a previously opted-out phone are marked opted out", async () => {
  const s = setup();
  try {
    await s.keyword("STOP");
    const created = s.add("850-555-0371");
    assert.deepEqual(s.flags(created), { sms_opted_out: 1, sms_consent: 0 });

    const changed = s.add("8505550372", IDS.company, "changed@example.com");
    assert.equal(s.flags(changed).sms_opted_out, 0);
    run(s.ctx.db, "UPDATE customers SET phone = ? WHERE id = ?", "+18505550371", changed);
    assert.deepEqual(s.flags(changed), { sms_opted_out: 1, sms_consent: 0 });

    run(s.ctx.db, "UPDATE customers SET email = 'created@example.com' WHERE id = ?", created);
    s.clearFlags(created);
    assert.ok(findCustomerByContact(s.ctx.db, IDS.company, "created@example.com", null));
    assert.equal(s.flags(created).sms_opted_out, 1);

    s.clearFlags(created);
    assert.equal(matchInboundCustomer(s.ctx.db, IDS.company, { contactId: "ghl_" + created })?.sms_opted_out, 1);
    assert.equal(s.flags(created).sms_opted_out, 1);

    applyConsentCapture(s.ctx.db, IDS.company, { sms: true }, { source: "web_form", customerId: created, phone: PHONE }, s.now);
    assert.deepEqual(s.flags(created), { sms_opted_out: 1, sms_consent: 0 });
  } finally { s.done(); }
});

test("outbound customer, job, queued and lead-alert texts independently check the opt-out log", async () => {
  const s = setup();
  try {
    const { jobId } = await createAssignedJob(s.ctx);
    const job = one<JobRow>(s.ctx.db, "SELECT * FROM jobs WHERE id = ?", jobId)!;
    run(s.ctx.db, "UPDATE customers SET phone = ?, sms_opted_out = 0 WHERE id = ?", PHONE, job.customer_id);
    run(s.ctx.db, "UPDATE ghl_connections SET timezone = 'UTC', quiet_start_hour = 0, quiet_end_hour = 24 WHERE company_id = ?", IDS.company);

    // Queue a job text while sending is allowed.
    await sendJobMessage(s.deps, { user: null, job, body: "Queued text", automated: false });
    const latest = one<{ id: string }>(s.ctx.db, "SELECT id FROM messages WHERE job_id = ? ORDER BY rowid DESC LIMIT 1", jobId)!;
    run(s.ctx.db, "UPDATE messages SET status = 'queued', scheduled_for = ? WHERE id = ?", new Date(s.ctx.now.value.getTime() - 1000).toISOString(), latest.id);

    // Simulate a historical log whose flag never reached the customer.
    logOptOut(s.ctx.db, IDS.company, { phone: "+18505550371", channel: "sms", action: "opt_out", reason: "stop_keyword" }, s.now);
    s.clearFlags(job.customer_id);
    const before = s.smsCount();

    assert.equal((await s.text(job.customer_id, PHONE)).status, "blocked");
    assert.equal(s.flags(job.customer_id).sms_opted_out, 1);

    s.clearFlags(job.customer_id);
    assert.equal((await sendJobMessage(s.deps, { user: null, job, body: "Job text", automated: false })).status, "blocked");

    s.clearFlags(job.customer_id);
    await releaseQueuedMessages(s.deps, IDS.company);
    assert.equal(one<{ status: string }>(s.ctx.db, "SELECT status FROM messages WHERE id = ?", latest.id)?.status, "blocked");

    // A different customer record must not receive a text sent to the opted-out destination.
    const different = s.add("8505550399");
    assert.equal((await s.text(different, "(850) 555-0371")).status, "blocked");

    run(s.ctx.db, "UPDATE companies SET lead_sms_alert_enabled = 1, lead_sms_alert_phone = '+18505550371' WHERE id = ?", IDS.company);
    assert.equal(await sendLeadSmsAlert(s.deps, IDS.company, "New lead"), false);
    assert.equal(s.smsCount(), before);

  } finally { s.done(); }
});

test("HELP and email unsubscribes do not change SMS state; START allows texts again", async () => {
  const s = setup();
  try {
    logOptOut(s.ctx.db, IDS.company, { phone: PHONE, email: "x@example.com", channel: "email", action: "opt_out" }, s.now);
    assert.equal(phoneOptedOut(s.ctx.db, IDS.company, PHONE), false);

    await s.keyword("STOP");
    await s.keyword("HELP");
    assert.equal(phoneOptedOut(s.ctx.db, IDS.company, PHONE), true);
    const customer = s.add(PHONE);
    assert.equal(s.flags(customer).sms_opted_out, 1);

    await s.keyword("START");
    assert.equal(phoneOptedOut(s.ctx.db, IDS.company, PHONE), false);
    assert.deepEqual(s.flags(customer), { sms_opted_out: 0, sms_consent: 1 });
    assert.equal((await s.text(customer, PHONE)).status, "sent");
    assert.equal(s.flags(s.add("+1 850 555 0371")).sms_opted_out, 0);

    await s.keyword("STOP");
    assert.equal((await s.text(customer, PHONE)).status, "blocked");
  } finally { s.done(); }
});

test("migration backfills customers affected by earlier phone-level STOP records", async () => {
  const s = setup();
  try {
    const customer = s.add(PHONE);
    s.ctx.db.exec("DROP TRIGGER customers_prior_sms_opt_out_insert");
    logOptOut(s.ctx.db, IDS.company, { phone: "850-555-0371", channel: "sms", action: "opt_out" }, s.now);
    migrate(s.ctx.db);
    assert.deepEqual(s.flags(customer), { sms_opted_out: 1, sms_consent: 0 });
    migrate(s.ctx.db);
    assert.deepEqual(s.flags(customer), { sms_opted_out: 1, sms_consent: 0 });
  } finally { s.done(); }
});

test("inbound webhooks retain the sender phone when no customer had that phone", async () => {
  const s = setup();
  try {
    const noContact = await postWebhook(s.ctx.app, {
      type: "InboundMessage",
      locationId: FORTRESS_GHL.locationId,
      message: { body: "STOP", direction: "inbound" },
      phone: "(850) 555-0371",
    });
    assert.equal(noContact.status, 200);
    assert.equal(phoneOptedOut(s.ctx.db, IDS.company, PHONE), true);

    const newContact = await postWebhook(s.ctx.app, {
      type: "InboundMessage",
      locationId: FORTRESS_GHL.locationId,
      contactId: "unknown_stop_contact",
      message: { body: "STOP", direction: "inbound" },
      contact: { id: "unknown_stop_contact", phone: "8505550373" },
    });
    assert.equal(newContact.status, 200);
    assert.equal(phoneOptedOut(s.ctx.db, IDS.company, "8505550373"), true);
    assert.equal(s.flags(s.add("+18505550373")).sms_opted_out, 1);
  } finally { s.done(); }
});
