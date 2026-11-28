import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { paymentMode, verifyStripeSignature } from "../src/services/payments";
import { auth, createContext, login } from "./helpers";

const COST_KEYS = /^(unitCost|unit_cost|cost|profit|privateNotes|applicationFee|recordedBy|note|providerRef)$/;

function assertCustomerSafe(value: unknown, path = "root"): void {
  if (Array.isArray(value)) return value.forEach((item, index) => assertCustomerSafe(item, `${path}[${index}]`));
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      assert.equal(COST_KEYS.test(key), false, `customer payload leaked ${key} at ${path}`);
      assertCustomerSafe(child, `${path}.${key}`);
    }
  }
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

type Item = { id: string; name: string; unitPrice: number; unitCost?: number; unit: string; category: string; options: string[]; archived: boolean; position: number; kind: string };
type Book = { items: Item[]; services: Item[]; materials: Item[]; canSeeCosts: boolean; canManage: boolean };

test("price book: per-company add, edit, archive, reorder; unit cost owner-only", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const other = await login(ctx.app, "owner@demofloors.example");
  const dawn = await login(ctx.app, DAWN_EMAIL);

  const initial = await json<Book>(await ctx.app.request("/price-book", { headers: auth(owner.token) }));
  assert.equal(initial.canSeeCosts, true);
  assert.ok(initial.services.length >= 4, "starter items seeded");
  assert.equal(typeof initial.services[0]?.unitCost, "number");

  const created = await ctx.app.request("/price-book/items", {
    method: "POST",
    headers: auth(owner.token),
    body: JSON.stringify({ kind: "material", category: "metallic", name: "Pearl metallic pigment", unit: "each", unitPrice: 55, unitCost: 21, options: ["Pearl", "Bronze", "Pearl"] }),
  });
  assert.equal(created.status, 201);
  const item = (await json<{ item: Item }>(created)).item;
  assert.deepEqual(item.options, ["Pearl", "Bronze"]);
  assert.equal(item.unitCost, 21);

  const edited = await json<{ item: Item }>(await ctx.app.request(`/price-book/items/${item.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ unitPrice: 59.5, unit: "hour" }) }));
  assert.equal(edited.item.unitPrice, 59.5);
  assert.equal(edited.item.unit, "hour");

  // Another contractor never sees this company's items.
  const otherBook = await json<Book>(await ctx.app.request("/price-book", { headers: auth(other.token) }));
  assert.equal(otherBook.items.some((row) => row.name === "Pearl metallic pigment"), false);
  const crossEdit = await ctx.app.request(`/price-book/items/${item.id}`, { method: "PATCH", headers: auth(other.token), body: JSON.stringify({ unitPrice: 1 }) });
  assert.equal(crossEdit.status, 404);

  // Reorder materials.
  const book = await json<Book>(await ctx.app.request("/price-book", { headers: auth(owner.token) }));
  const ids = book.materials.map((row) => row.id).reverse();
  const reordered = await json<Book>(await ctx.app.request("/price-book/reorder", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ ids }) }));
  assert.deepEqual(reordered.materials.map((row) => row.id), ids);

  // Archive hides it from pickers but keeps it in ?archived=1.
  await ctx.app.request(`/price-book/items/${item.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ archived: true }) });
  const after = await json<Book>(await ctx.app.request("/price-book", { headers: auth(owner.token) }));
  assert.equal(after.materials.some((row) => row.id === item.id), false);
  const withArchived = await json<Book>(await ctx.app.request("/price-book?archived=1", { headers: auth(owner.token) }));
  assert.equal(withArchived.items.find((row) => row.id === item.id)?.archived, true);

  // Dispatcher can edit prices but never sees or changes unit cost.
  const dispatcherBook = await json<Book>(await ctx.app.request("/price-book", { headers: auth(dawn.token) }));
  assert.equal(dispatcherBook.canSeeCosts, false);
  assert.equal(dispatcherBook.canManage, true);
  assert.equal(JSON.stringify(dispatcherBook).includes("unitCost"), false);
  const target = dispatcherBook.services[0]!;
  await ctx.app.request(`/price-book/items/${target.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ unitPrice: 7.25, unitCost: 0 }) });
  const costRow = ctx.db.prepare(`SELECT unit_price, unit_cost FROM price_book_items WHERE id = ?`).get(target.id) as { unit_price: number; unit_cost: number };
  assert.equal(costRow.unit_price, 7.25);
  assert.ok(costRow.unit_cost > 0, "dispatcher did not wipe the internal cost");

  // Crew can't edit.
  const crew = await login(ctx.app, "lukekeenum@gmail.com");
  const denied = await ctx.app.request("/price-book/items", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ name: "Nope" }) });
  assert.equal(denied.status, 403);
});

test("custom material on an estimate keeps its cost internal; deposit is collected after approval (DEMO provider)", async () => {
  delete process.env.GHL_ALLOW_OUTBOUND;
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const created = await json<{ item: Item }>(
    await ctx.app.request("/price-book/items", {
      method: "POST",
      headers: auth(owner.token),
      body: JSON.stringify({ kind: "material", category: "cove_base", name: "Custom cove strip", unit: "linear ft", unitPrice: 14, unitCost: 4.4 }),
    }),
  );
  const estimate = await json<{ estimate: { options: { id: string; lines: { name: string; qty: number; unitPrice: number; unitCost: number }[] }[] } }>(
    await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }),
  );
  const option = estimate.estimate.options[0]!;
  const lines = [...option.lines, { kind: "material", itemId: created.item.id, name: "Custom cove strip", qty: 40, unitPrice: 15 }];
  const saved = await json<{ estimate: { total: number; cost: number; options: { lines: { name: string; unit: string | null; unitCost: number; unitPrice: number }[] }[] } }>(
    await ctx.app.request("/estimates/est_casey", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ optionId: option.id, lines, depositAmount: 500 }) }),
  );
  const cove = saved.estimate.options[0]!.lines.find((line) => line.name === "Custom cove strip")!;
  assert.equal(cove.unit, "linear ft");
  assert.equal(cove.unitPrice, 15, "line price stays editable on the estimate");
  assert.equal(cove.unitCost, 4.4, "cost comes from the price book");

  const publicBefore = await json<{ estimate: { deposit: { amount: number; status: string }; options: { lines: { unit: string | null }[] }[] } }>(await ctx.app.request("/public/estimates/pubcaseysample"));
  assertCustomerSafe(publicBefore);
  assert.equal(publicBefore.estimate.deposit.amount, 500);
  assert.equal(publicBefore.estimate.deposit.status, "unpaid");
  const page = await (await ctx.app.request("/public/estimates/pubcaseysample/page")).text();
  assert.match(page, /Deposit due at approval/);
  assert.equal(/unit cost|profit|\$4\.40/i.test(page), false);

  // Deposit can't be paid before approval.
  const early = await ctx.app.request("/public/estimates/pubcaseysample/deposit/checkout", { method: "POST", body: "{}" });
  assert.equal(early.status, 409);
  const approved = await ctx.app.request("/public/estimates/pubcaseysample/approve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ optionId: option.id, signerName: "Casey Sample", agreedToTerms: true }),
  });
  assert.equal(approved.status, 200);

  // Online payments are off until the contractor connects (DEMO) Stripe.
  const notConnected = await ctx.app.request("/public/estimates/pubcaseysample/deposit/checkout", { method: "POST", body: "{}" });
  assert.equal(notConnected.status, 409);
  const connected = await json<{ settings: { connected: boolean; chargesEnabled: boolean; demo: boolean; applicationFeePercent: number } }>(
    await ctx.app.request("/settings/payments/connect", { method: "POST", headers: auth(owner.token) }),
  );
  assert.equal(connected.settings.demo, true);
  assert.equal(connected.settings.chargesEnabled, true);
  assert.equal(connected.settings.applicationFeePercent, 0);

  const checkout = await json<{ mode: string; amount: number }>(await ctx.app.request("/public/estimates/pubcaseysample/deposit/checkout", { method: "POST", body: "{}" }));
  assert.equal(checkout.mode, "demo");
  assert.equal(checkout.amount, 500);

  const badCard = await ctx.app.request("/public/estimates/pubcaseysample/deposit/demo-pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardNumber: "4111 1111 1111 1111" }) });
  assert.equal(badCard.status, 400, "real-looking cards are refused in the demo");
  const declined = await ctx.app.request("/public/estimates/pubcaseysample/deposit/demo-pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardNumber: "4000 0000 0000 0002" }) });
  assert.equal(declined.status, 402);
  const paid = await ctx.app.request("/public/estimates/pubcaseysample/deposit/demo-pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardNumber: "4242 4242 4242 4242", name: "Casey Sample" }) });
  assert.equal(paid.status, 200);
  const paidBody = await json<{ ok: boolean; estimate: { deposit: { status: string; paid: number } } }>(paid);
  assertCustomerSafe(paidBody);
  assert.equal(paidBody.estimate.deposit.status, "paid");
  assert.equal(paidBody.estimate.deposit.paid, 500);

  const internal = await json<{ estimate: { payments: { deposit: { status: string }; history: { status: string; amount: number }[] } } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }));
  assert.equal(internal.estimate.payments.deposit.status, "paid");
  assert.deepEqual(internal.estimate.payments.history.map((row) => row.status), ["failed", "succeeded"]);
});

test("invoice: pay link goes to the outbox only, public pay page is customer-safe, partial then paid", async () => {
  delete process.env.GHL_ALLOW_OUTBOUND;
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  await ctx.app.request("/settings/payments/connect", { method: "POST", headers: auth(owner.token) });
  await ctx.app.request("/estimates/est_casey", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ depositAmount: 600 }) });
  const option = (await json<{ estimate: { options: { id: string }[] } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }))).estimate.options[0]!;
  await ctx.app.request("/public/estimates/pubcaseysample/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: option.id, signerName: "Casey Sample", agreedToTerms: true }) });
  await ctx.app.request("/public/estimates/pubcaseysample/deposit/demo-pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardNumber: "4242424242424242" }) });
  const copy = await json<{ jobId: string }>(await ctx.app.request("/estimates/est_casey/copy", { method: "POST", headers: auth(owner.token) }));

  const created = await ctx.app.request(`/jobs/${copy.jobId}/invoice`, { method: "POST", headers: auth(owner.token) });
  assert.equal(created.status, 201);
  const invoice = (await json<{ invoice: { id: string; total: number; paid: number; balance: number; status: string; publicToken: string; lines: Record<string, unknown>[] } }>(created)).invoice;
  assert.equal(invoice.total, 2600);
  assert.equal(invoice.paid, 600, "the deposit is credited");
  assert.equal(invoice.status, "partial");
  assert.equal(invoice.lines.some((line) => "unitCost" in line), false);

  const smsBefore = (ctx.ghl as unknown as { messages: unknown[] }).messages.length;
  const sent = await json<{ messages: { status: string; body: string }[]; payUrl: string }>(
    await ctx.app.request(`/invoices/${invoice.id}/send`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ email: true, text: true }) }),
  );
  assert.equal(sent.messages.length, 2);
  assert.ok(sent.messages.every((message) => message.status === "blocked"), "outbound off: outbox only");
  assert.ok(sent.messages.every((message) => message.body.includes(`/pay/${invoice.publicToken}`)));
  assert.equal((ctx.ghl as unknown as { messages: unknown[] }).messages.length, smsBefore, "no SMS reached GHL");
  const outbox = ctx.db.prepare(`SELECT body, html FROM outbox_messages WHERE invoice_id = ?`).all(invoice.id) as { body: string; html: string | null }[];
  assert.equal(outbox.length, 2);
  for (const row of outbox) assert.equal(/unit cost|profit|\$2\.10/i.test(`${row.body} ${row.html ?? ""}`), false);

  const publicView = await json<{ company: { name: string; logoDataUrl: string | null }; invoice: { balance: number; status: string } }>(await ctx.app.request(`/public/invoices/${invoice.publicToken}`));
  assertCustomerSafe(publicView);
  assert.equal(publicView.company.name, "Sample Coatings Co");
  assert.ok(publicView.company.logoDataUrl);
  assert.equal(publicView.invoice.balance, 2000);

  const partial = await json<{ invoice: { status: string; balance: number } }>(
    await ctx.app.request(`/public/invoices/${invoice.publicToken}/demo-pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardNumber: "4242424242424242", amount: 500 }) }),
  );
  assert.equal(partial.invoice.status, "partial");
  assert.equal(partial.invoice.balance, 1500);

  const tooMuch = await ctx.app.request(`/invoices/${invoice.id}/payments`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ method: "check", amount: 5000 }) });
  assert.equal(tooMuch.status, 400);
  const settled = await json<{ invoice: { status: string; balance: number; payments: { methodLabel: string; note: string | null }[] } }>(
    await ctx.app.request(`/invoices/${invoice.id}/payments`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ method: "check", amount: 1500, checkNumber: "1042" }) }),
  );
  assert.equal(settled.invoice.status, "paid");
  assert.equal(settled.invoice.balance, 0);
  assert.equal(settled.invoice.payments.at(-1)?.note, "Check #1042");
  const stage = ctx.db.prepare(`SELECT pipeline_stage FROM jobs WHERE id = ?`).get(copy.jobId) as { pipeline_stage: string };
  assert.equal(stage.pipeline_stage, "Paid");

  const again = await ctx.app.request(`/public/invoices/${invoice.publicToken}/checkout`, { method: "POST", body: "{}" });
  assert.equal(again.status, 409, "already paid");
});

test("payment mode: DEMO_MODE forces demo, production without Stripe keys is off, webhook refused outside Stripe mode", async () => {
  const saved = { ...process.env };
  try {
    process.env.DEMO_MODE = "1";
    process.env.PAYMENTS_PROVIDER = "stripe";
    process.env.STRIPE_SECRET_KEY = "sk_test_placeholder";
    assert.equal(paymentMode(), "demo");
    delete process.env.DEMO_MODE;
    process.env.NODE_ENV = "production";
    delete process.env.STRIPE_SECRET_KEY;
    assert.equal(paymentMode(), "off");
    process.env.PAYMENTS_PROVIDER = "demo";
    assert.equal(paymentMode(), "off", "the fake card form never runs in production");
  } finally {
    for (const key of ["DEMO_MODE", "PAYMENTS_PROVIDER", "STRIPE_SECRET_KEY", "NODE_ENV"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
  const ctx = createContext();
  const hook = await ctx.app.request("/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "t=1,v1=abc" } });
  assert.equal(hook.status, 404);

  const secret = "whsec_test";
  const payload = JSON.stringify({ id: "evt_1" });
  const t = 1_800_000_000;
  const sig = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  assert.equal(verifyStripeSignature(payload, `t=${t},v1=${sig}`, secret, t + 10), true);
  assert.equal(verifyStripeSignature(payload, `t=${t},v1=${sig}`, secret, t + 1000), false);
  assert.equal(verifyStripeSignature(payload, `t=${t},v1=${"0".repeat(64)}`, secret, t), false);
});
