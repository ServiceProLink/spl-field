import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { many, migrate, one, openDatabase, run, type DB } from "../src/db";
import { IDS } from "../src/seed";
import { handleBillingWebhook, setBillingFetch } from "../src/services/stripeBilling";
import type { AppDeps } from "../src/services/types";
import { createContext } from "./helpers";

const SECRET = "whsec_atomic_test";
const COMPANY = "co_atomic_billing";

function setup() {
  const ctx = createContext();
  const saved = Object.fromEntries(["SPL_BILLING_PROVIDER", "SPL_BILLING_STRIPE_KEY", "SPL_BILLING_WEBHOOK_SECRET"].map((k) => [k, process.env[k]]));
  process.env.SPL_BILLING_PROVIDER = "stripe_test";
  process.env.SPL_BILLING_STRIPE_KEY = "sk_test_atomic";
  process.env.SPL_BILLING_WEBHOOK_SECRET = SECRET;
  const now = ctx.now.value.toISOString();
  run(ctx.db, "INSERT INTO companies (id, name, slug, timezone, status, created_at) VALUES (?, 'Atomic Billing', 'atomic-billing', 'America/Chicago', 'active', ?)", COMPANY, now);
  run(ctx.db, "INSERT INTO subscriptions (company_id, plan, status, provider, provider_customer_id, updated_at) VALUES (?, 'standard', 'active', 'stripe_test', 'cus_atomic', ?)", COMPANY, now);
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value } as unknown as AppDeps;
  const send = (eventId: string, type: string, object: Record<string, unknown>, db: DB = ctx.db) => {
    const payload = JSON.stringify({ id: eventId, type, livemode: false, data: { object } });
    const t = Math.floor(ctx.now.value.getTime() / 1000);
    const sig = createHmac("sha256", SECRET).update(t + "." + payload).digest("hex");
    return handleBillingWebhook({ ...deps, db }, payload, "t=" + t + ",v1=" + sig);
  };
  const count = (kind: string, db: DB = ctx.db) => one<{ n: number }>(db, "SELECT count(*) AS n FROM billing_events WHERE kind = ?", kind)!.n;
  const done = () => {
    setBillingFetch(null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  };
  return { ctx, send, count, done, now };
}

test("concurrent duplicate billing webhooks process an invoice event only once", async () => {
  const s = setup();
  try {
    const results = await Promise.all(Array.from({ length: 5 }, () => s.send("evt_same", "invoice.payment_failed", { customer: "cus_atomic", amount_due: 8000 })));
    assert.equal(results.filter((r) => r.duplicate).length, 4);
    assert.equal(s.count("payment_failed"), 1);
    assert.equal(s.count("webhook"), 1);
    assert.throws(() => run(s.ctx.db, "INSERT INTO billing_events (id, company_id, kind, detail, created_at) VALUES ('dup', ?, 'webhook', 'evt_same', ?)", COMPANY, s.now));
  } finally { s.done(); }
});

test("concurrent checkout deliveries fetch and apply the subscription only once", async () => {
  const s = setup();
  let fetches = 0;
  try {
    setBillingFetch(async () => {
      fetches++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { ok: true, json: async () => ({ id: "sub_atomic", customer: "cus_atomic", status: "active", metadata: { spl_company_id: COMPANY } }) };
    });
    const results = await Promise.all([1, 2, 3].map(() => s.send("evt_checkout", "checkout.session.completed", { mode: "subscription", subscription: "sub_atomic", metadata: { spl_company_id: COMPANY } })));
    assert.equal(fetches, 1);
    assert.equal(results.filter((r) => r.duplicate).length, 2);
    assert.equal(s.count("stripe_active"), 1);
  } finally { s.done(); }
});

test("separate database connections cannot process or claim the same card-setup event concurrently", async () => {
  const s = setup();
  const dir = mkdtempSync(path.join(tmpdir(), "spl-billing-"));
  let a: DB | undefined;
  let b: DB | undefined;
  try {
    const file = path.join(dir, "billing.db");
    s.ctx.db.exec("VACUUM INTO '" + file.replace(/'/g, "''") + "'");
    a = openDatabase(file);
    b = openDatabase(file);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    setBillingFetch(async () => {
      entered();
      await gate;
      return { ok: true, json: async () => ({ status: "requires_payment_method" }) };
    });
    const object = { mode: "setup", setup_intent: "seti_atomic", customer: "cus_atomic" };
    const first = s.send("evt_card", "checkout.session.completed", object, a);
    await started;
    await assert.rejects(s.send("evt_card", "checkout.session.completed", object, b), /still being processed/);
    release();
    assert.equal((await first).duplicate, undefined);
    assert.equal((await s.send("evt_card", "checkout.session.completed", object, b)).duplicate, true);
    assert.equal(s.count("webhook", b), 1);
  } finally {
    a?.close();
    b?.close();
    rmSync(dir, { recursive: true, force: true });
    s.done();
  }
});

test("events without a company are logged and deduplicated", async () => {
  const s = setup();
  try {
    const first = await s.send("evt_unknown", "invoice.paid", { customer: "cus_unknown", amount_due: 100 });
    assert.deepEqual(first, { received: true, companyId: false });
    const row = one<{ company_id: string | null; event_type: string; status: string }>(s.ctx.db, "SELECT company_id, event_type, status FROM billing_webhook_receipts WHERE event_id = 'evt_unknown'");
    assert.deepEqual({ ...row! }, { company_id: null, event_type: "invoice.paid", status: "processed" });
    assert.equal((await s.send("evt_unknown", "invoice.paid", { customer: "cus_unknown", amount_due: 100 })).duplicate, true);
    assert.equal(s.count("invoice_paid"), 0);

    await s.send("evt_partner", "customer.subscription.updated", { id: "sub_partner", customer: "cus_partner", status: "active", metadata: { spl_company_id: IDS.company + "_missing" } });
    assert.ok(one(s.ctx.db, "SELECT 1 FROM billing_webhook_receipts WHERE event_id = 'evt_partner'"));
  } finally { s.done(); }
});

test("failed processing rolls back and lets Stripe retry the event", async () => {
  const s = setup();
  try {
    s.ctx.db.exec("CREATE TRIGGER fail_billing_test BEFORE INSERT ON billing_events WHEN NEW.kind = 'invoice_paid' BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    run(s.ctx.db, "UPDATE subscriptions SET status = 'past_due' WHERE company_id = ?", COMPANY);
    await assert.rejects(s.send("evt_retry", "invoice.paid", { customer: "cus_atomic", amount_due: 8000 }), /test failure/);
    assert.equal(one<{ status: string }>(s.ctx.db, "SELECT status FROM subscriptions WHERE company_id = ?", COMPANY)!.status, "past_due");
    assert.equal(one(s.ctx.db, "SELECT 1 FROM billing_webhook_receipts WHERE event_id = 'evt_retry'"), undefined);
    s.ctx.db.exec("DROP TRIGGER fail_billing_test");
    assert.equal((await s.send("evt_retry", "invoice.paid", { customer: "cus_atomic", amount_due: 8000 })).duplicate, undefined);
    assert.equal(s.count("invoice_paid"), 1);

    setBillingFetch(async () => ({ ok: false, json: async () => ({ message: "temporary" }) }));
    const card = { mode: "setup", setup_intent: "seti_retry", customer: "cus_atomic" };
    await assert.rejects(s.send("evt_card_retry", "checkout.session.completed", card));
    setBillingFetch(async () => ({ ok: true, json: async () => ({ status: "requires_payment_method" }) }));
    assert.equal((await s.send("evt_card_retry", "checkout.session.completed", card)).duplicate, undefined);
  } finally { s.done(); }
});

test("migration archives duplicate webhook records and preserves other billing history", async () => {
  const s = setup();
  try {
    const db = s.ctx.db;
    db.exec("DROP INDEX billing_events_webhook_event_unique; DELETE FROM billing_webhook_receipts;");
    const insert = (rowId: string, kind: string, detail: string | null) =>
      run(db, "INSERT INTO billing_events (id, company_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)", rowId, COMPANY, kind, detail, s.now);
    insert("first", "webhook", "evt_legacy");
    insert("second", "webhook", "evt_legacy");
    insert("third", "webhook", "evt_legacy");
    insert("other", "webhook", "evt_other");
    insert("note1", "invoice_paid", "same detail");
    insert("note2", "invoice_paid", "same detail");
    insert("null1", "webhook", null);
    insert("null2", "webhook", null);

    migrate(db);
    migrate(db);
    assert.deepEqual(many<{ id: string }>(db, "SELECT id FROM billing_events ORDER BY rowid").map((r) => r.id), ["first", "other", "note1", "note2", "null1", "null2"]);
    assert.deepEqual(many<{ id: string }>(db, "SELECT id FROM billing_events_duplicate_archive ORDER BY id").map((r) => r.id), ["second", "third"]);
    assert.equal((await s.send("evt_legacy", "invoice.payment_failed", { customer: "cus_atomic" })).duplicate, true);
    assert.equal(s.count("payment_failed"), 0);
  } finally { s.done(); }
});
