import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { applyDemoData } from "../src/demo";
import { seedOfficeLayer } from "../src/seedOffice";
import { processingFee, STRIPE_STANDARD_FEES } from "../src/services/estimatePricing";
import { auth, createContext, login } from "./helpers";

const FEES = { passFees: true, ...STRIPE_STANDARD_FEES };
const COST = /unitCost|unit_cost|"cost":|unit cost|profit/i; // terms text legitimately says "extra cost"

function demoContext() {
  const ctx = createContext();
  const saved = process.env.DEMO_MODE;
  process.env.DEMO_MODE = "1";
  try {
    seedOfficeLayer(ctx.db, ctx.now.value);
    applyDemoData(ctx.db, ctx.now.value);
  } finally {
    if (saved === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = saved;
  }
  return ctx;
}

async function post(ctx: ReturnType<typeof createContext>, path: string, body: unknown) {
  const response = await ctx.app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

test("processing fee: card 2.9% + $0.30, ACH 0.8% capped at $5.00, cash and check free (half-up to cents, no gross-up)", () => {
  assert.equal(processingFee("card", 1404, FEES), 41.02);
  assert.equal(processingFee("ach", 1404, FEES), 5);
  assert.equal(processingFee("card", 2808, FEES), 81.73);
  assert.equal(processingFee("ach", 2808, FEES), 5);
  assert.equal(processingFee("ach", 500, FEES), 4);
  assert.equal(processingFee("ach", 625, FEES), 5, "exactly at the cap");
  assert.equal(processingFee("card", 1000, FEES), 29.3, "$1,000 card is 2.9% + $0.30");
  assert.equal(processingFee("ach", 1000, FEES), 5, "$1,000 ACH hits the $5.00 cap");
  assert.equal(processingFee("ach", 400, FEES), 3.2, "$400 ACH is 0.8%");
  assert.equal(processingFee("card", 100, FEES), 3.2);
  assert.equal(processingFee("card", 0.5, FEES), 0.31, "0.0145 + 0.30 rounds half-up");
  assert.equal(processingFee("cash", 1404, FEES), 0);
  assert.equal(processingFee("check", 1404, FEES), 0);
  assert.equal(processingFee("card", 1404, { ...FEES, passFees: false }), 0, "off = company absorbs the fee");
  assert.equal(processingFee("ach", 10000, { ...FEES, achFeeCap: 0 }), 80, "no cap");
});

test("demo EST-1205: server figures the fee from the method (client fee ignored), records amount and fee apart, deposit applies the amount only", async () => {
  const ctx = demoContext();
  const before = (await (await ctx.app.request("/public/estimates/pubdemo1205")).json()) as { payments: Record<string, unknown> & { fees: { passFees: boolean; card: { text: string }; ach: { text: string } } }; estimate: Record<string, unknown> };
  assert.equal(before.payments.acceptCard, true);
  assert.equal(before.payments.acceptAch, true);
  assert.equal(before.payments.acceptCash, true);
  assert.equal(before.payments.acceptCheck, true);
  assert.equal(before.payments.fees.passFees, true);
  assert.equal(before.payments.fees.card.text, "2.9% + $0.30");
  assert.equal(before.payments.fees.ach.text, "0.8% (max $5.00)");
  assert.equal(COST.test(JSON.stringify(before)), false, "public JSON has no cost or profit");

  assert.equal((await post(ctx, "/public/estimates/pubdemo1205/approve", { optionId: "opt_demo_1205_a" })).status, 200);
  // Cash and check aren't charged online.
  const cash = await post(ctx, "/public/estimates/pubdemo1205/deposit/demo-pay", { method: "cash" });
  assert.equal(cash.status, 400);
  // A fee sent by the browser is ignored.
  const paid = await post(ctx, "/public/estimates/pubdemo1205/deposit/demo-pay", { method: "card", cardNumber: "4242 4242 4242 4242", processingFee: 0.01, fee: 0, total: 1404.01 });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.deepEqual([paid.body.amount, paid.body.processingFee, paid.body.total], [1404, 41.02, 1445.02]);
  const deposit = (paid.body.estimate as { deposit: { amount: number; paid: number; balance: number; status: string } }).deposit;
  assert.deepEqual(deposit, { amount: 1404, paid: 1404, balance: 0, status: "paid" });
  const row = one<{ amount: number; processing_fee: number; fee_rate: string; method: string }>(ctx.db, `SELECT amount, processing_fee, fee_rate, method FROM payments WHERE estimate_id = 'est_demo_1205'`);
  assert.deepEqual({ ...row }, { amount: 1404, processing_fee: 41.02, fee_rate: "2.9% + $0.30", method: "card" });
  assert.equal(COST.test(JSON.stringify(paid.body)), false);

  // Changing the rates later doesn't rewrite the recorded payment.
  run(ctx.db, `UPDATE companies SET card_fee_percent = 3.5 WHERE id = (SELECT company_id FROM estimates WHERE id = 'est_demo_1205')`);
  assert.equal(one<{ processing_fee: number }>(ctx.db, `SELECT processing_fee FROM payments WHERE estimate_id = 'est_demo_1205'`)?.processing_fee, 41.02);
});

test("demo EST-1205: ACH deposit pays $1,404.00 + $5.00 = $1,409.00; checkout quotes the same server fee", async () => {
  const ctx = demoContext();
  await post(ctx, "/public/estimates/pubdemo1205/approve", { optionId: "opt_demo_1205_a" });
  const quote = await post(ctx, "/public/estimates/pubdemo1205/deposit/checkout", { method: "ach", processingFee: 0 });
  assert.deepEqual([quote.body.amount, quote.body.processingFee, quote.body.total], [1404, 5, 1409]);
  const paid = await post(ctx, "/public/estimates/pubdemo1205/deposit/demo-pay", { method: "ach" });
  assert.deepEqual([paid.body.amount, paid.body.processingFee, paid.body.total], [1404, 5, 1409]);
  assert.equal((paid.body.estimate as { deposit: { paid: number } }).deposit.paid, 1404);
});

test("estimate Payment section lists methods and fee rates (no fee dollars); Settings > Payments edits them; company without pass-through shows no fee", async () => {
  const ctx = demoContext();
  const page = await (await ctx.app.request("/public/estimates/pubdemo1205/page")).text();
  assert.match(page, /We accept credit card, ACH bank transfer, cash or check\./);
  assert.match(page, /A processing fee applies to credit card and ACH payments: credit card 2\.9% \+ \$0\.30; ACH 0\.8% \(max \$5\.00\) of the amount paid\./);
  assert.match(page, /Cash and check have no fee\./);
  assert.doesNotMatch(page, /\$41\.02|\$1,445\.02/);
  const pdf = Buffer.from(await (await ctx.app.request("/public/estimates/pubdemo1205/document.pdf")).arrayBuffer()).toString("latin1");
  assert.match(pdf, /Cash and check have no fee\./);
  assert.doesNotMatch(pdf, /41\.02/);

  // Sample company: pass-through off by default; owner turns it on and edits rates.
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const off = (await (await ctx.app.request("/settings/payments", { headers: auth(owner.token) })).json()) as { settings: { passProcessingFees: boolean; acceptCash: boolean } };
  assert.equal(off.settings.passProcessingFees, false);
  const bad = await ctx.app.request("/settings/payments", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ cardFeePercent: 50 }) });
  assert.equal(bad.status, 400);
  const saved = await ctx.app.request("/settings/payments", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ acceptCash: true, acceptCheck: true, passProcessingFees: true, cardFeePercent: "2.9", cardFeeFixed: "0.30", achFeePercent: "0.8", achFeeCap: "5" }),
  });
  assert.equal(saved.status, 200);
  const settings = ((await saved.json()) as { settings: Record<string, unknown> }).settings;
  assert.deepEqual(
    [settings.acceptCash, settings.acceptCheck, settings.passProcessingFees, settings.cardFeePercent, settings.cardFeeFixed, settings.achFeePercent, settings.achFeeCap],
    [true, true, true, 2.9, 0.3, 0.8, 5],
  );
  const pub = (await (await ctx.app.request("/public/estimates/pubcaseysample")).json()) as { payments: { fees: { passFees: boolean; card: { text: string } } } };
  assert.equal(pub.payments.fees.passFees, true);
  assert.equal(pub.payments.fees.card.text, "2.9% + $0.30");
});
