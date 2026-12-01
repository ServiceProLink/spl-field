import assert from "node:assert/strict";
import test from "node:test";
import { applyDemoData } from "../src/demo";
import { IDS } from "../src/seed";
import { seedOfficeLayer } from "../src/seedOffice";
import { priceOption, type PricingRule } from "../src/services/estimatePricing";
import { many, one, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

const FORTRESS: PricingRule = { taxRate: 0, discountName: "Military / First responder discount", discountAmount: 0, discountPercent: 10, discountCap: 500, depositAmount: 0, depositPercent: 50 };

test("10% military / first responder discount up to $500, then a 50% deposit of the discounted option total", () => {
  assert.deepEqual(
    (({ discount, total, deposit }) => ({ discount, total, deposit }))(priceOption(FORTRESS, 3120)),
    { discount: 312, total: 2808, deposit: 1404 },
  );
  assert.deepEqual((({ discount, total, deposit }) => ({ discount, total, deposit }))(priceOption(FORTRESS, 3840)), { discount: 384, total: 3456, deposit: 1728 });
  // The cap: 10% of $8,000 is $800, so the discount stops at $500.
  assert.equal(priceOption(FORTRESS, 8000).discount, 500);
  assert.equal(priceOption(FORTRESS, 8000).deposit, 3750);
  // No cap set: the full percent applies. Flat (older) estimates keep their stored amounts.
  assert.equal(priceOption({ ...FORTRESS, discountCap: null }, 8000).discount, 800);
  assert.deepEqual((({ discount, deposit }) => ({ discount, deposit }))(priceOption({ ...FORTRESS, discountPercent: null, discountAmount: 150, depositPercent: null, depositAmount: 742.5 }, 3120)), { discount: 150, deposit: 742.5 });
  // Tax is figured after the discount, and the deposit after tax.
  const taxed = priceOption({ ...FORTRESS, taxRate: 7.5 }, 3120);
  assert.equal(taxed.tax, 210.6);
  assert.equal(taxed.total, 3018.6);
  assert.equal(taxed.deposit, 1509.3);
});

test("Settings: deposit percent and the discount are editable; a new estimate picks them up; a later Settings change doesn't rewrite it", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  // The sample company's seed doesn't advance its estimate counter; move it past EST-1001 so new numbers are free.
  run(ctx.db, `INSERT INTO counters (company_id, name, value) SELECT company_id, 'estimate', 1100 FROM estimates WHERE id = 'est_casey' ON CONFLICT(company_id, name) DO UPDATE SET value = 1100`);
  const bad = await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ estimateDepositPercent: 150 }) });
  assert.equal(bad.status, 400);
  const saved = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ estimateDepositPercent: "50", estimateDiscount: { enabled: true, label: "Military / First responder discount", percent: "10", cap: "500" } }),
  });
  assert.equal(saved.status, 200);
  const company = ((await saved.json()) as { company: { estimateDepositPercent: number; estimateDiscount: { enabled: boolean; label: string; percent: number; cap: number } } }).company;
  assert.equal(company.estimateDepositPercent, 50);
  assert.deepEqual(company.estimateDiscount, { enabled: true, label: "Military / First responder discount", percent: 10, cap: 500 });

  const created = (await (await ctx.app.request("/estimates", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ firstName: "Sample", lastName: "Pricing" }) })).json()) as { estimate: { id: string; publicToken: string; depositPercent: number; options: { id: string }[] } };
  assert.equal(created.estimate.depositPercent, 50, "new estimate starts with the Settings deposit percent");
  const id = created.estimate.id;
  const optionId = created.estimate.options[0]!.id;
  const lines = [{ kind: "service", name: "Full-broadcast flake system", qty: 480, unit: "sq ft", unitPrice: 6.5, unitCost: 2.1 }];
  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ optionId, lines, applyCompanyDiscount: true }) })).status, 200);

  const check = async () => {
    const pub = (await (await ctx.app.request(`/public/estimates/${created.estimate.publicToken}`)).json()) as { estimate: { options: { totals: { subtotal: number; discount: number; total: number; deposit: number } }[]; deposit: { amount: number } } };
    const totals = pub.estimate.options[0]!.totals;
    assert.deepEqual({ subtotal: totals.subtotal, discount: totals.discount, total: totals.total, deposit: totals.deposit }, { subtotal: 3120, discount: 312, total: 2808, deposit: 1404 });
    assert.equal(pub.estimate.deposit.amount, 1404);
    const page = await (await ctx.app.request(`/public/estimates/${created.estimate.publicToken}/page`)).text();
    assert.match(page, /Military \/ First responder discount \(10%\)<\/td><td>-\$312\.00/);
    assert.match(page, /Deposit due at approval \(50%\)<\/td><td>\$1,404\.00/);
    assert.match(page, /Balance after deposit<\/td><td>\$1,404\.00/);
  };
  await check();

  // Settings change later: this estimate keeps the numbers the customer already has.
  await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ estimateDepositPercent: 25, estimateDiscount: { percent: 20, cap: 100 } }) });
  await check();
  const next = (await (await ctx.app.request("/estimates", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ firstName: "Sample", lastName: "Later" }) })).json()) as { estimate: { depositPercent: number } };
  assert.equal(next.estimate.depositPercent, 25);

  // Removing the discount on the estimate, and the office-side numbers follow.
  await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ applyCompanyDiscount: false }) });
  const office = (await (await ctx.app.request(`/estimates/${id}`, { headers: auth(owner.token) })).json()) as { estimate: { discountAmount: number; total: number; depositAmount: number } };
  assert.deepEqual({ discount: office.estimate.discountAmount, total: office.estimate.total, deposit: office.estimate.depositAmount }, { discount: 0, total: 3120, deposit: 1560 });

  // Turned off in Settings: the office can't apply it.
  await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ estimateDiscount: { enabled: false } }) });
  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ applyCompanyDiscount: true }) })).status, 400);
});

test("demo EST-1205: both options use 10% up to $500 and a 50% deposit; no placeholder brackets on the page or PDF", async () => {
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
  const pub = (await (await ctx.app.request("/public/estimates/pubdemo1205")).json()) as { company: { estimateDepositPercent: number; estimateDiscount: { enabled: boolean; percent: number; cap: number } }; estimate: { options: { name: string; totals: { subtotal: number; discount: number; total: number; deposit: number } }[]; deposit: { amount: number } } };
  assert.deepEqual(pub.estimate.options.map((option) => [option.totals.subtotal, option.totals.discount, option.totals.total, option.totals.deposit]), [
    [3120, 312, 2808, 1404],
    [3840, 384, 3456, 1728],
  ]);
  assert.equal(pub.estimate.deposit.amount, 1404);
  assert.equal(pub.company.estimateDepositPercent, 50);
  assert.deepEqual([pub.company.estimateDiscount.enabled, pub.company.estimateDiscount.percent, pub.company.estimateDiscount.cap], [true, 10, 500]);
  const page = await (await ctx.app.request("/public/estimates/pubdemo1205/page")).text();
  assert.doesNotMatch(page, /\[Placeholder|Veteran/);
  assert.match(page, /Deposit due at approval<\/td><td>50% of the option you choose/);
  assert.doesNotMatch(page, /repair cracks/);
  const pdf = Buffer.from(await (await ctx.app.request("/public/estimates/pubdemo1205/document.pdf")).arrayBuffer()).toString("latin1");
  assert.match(pdf, /Deposit due at approval \\\(50%\\\)/);
  assert.doesNotMatch(pdf, /Placeholder/);
});

test("Settings: discount types can be added, edited and turned off; the older single-discount payload still works", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const saved = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({
      discountTypes: [
        { name: "Military / First responder", kind: "percent", value: 10, cap: 500, enabled: true },
        { name: "Referral", kind: "amount", value: 100, enabled: true },
        { name: "Seasonal", kind: "percent", value: 15, cap: null, enabled: false },
      ],
    }),
  });
  assert.equal(saved.status, 200);
  const company = (await saved.json()) as {
    company: {
      discountTypes: { name: string; kind: string; value: number; cap: number | null; enabled: boolean }[];
      estimateDiscount: { enabled: boolean; label: string; percent: number | null; cap: number | null };
    };
  };
  assert.equal(company.company.discountTypes.length, 3);
  assert.deepEqual(
    company.company.discountTypes.map((type) => [type.name, type.kind, type.value, type.cap, type.enabled]),
    [
      ["Military / First responder", "percent", 10, 500, true],
      ["Referral", "amount", 100, null, true],
      ["Seasonal", "percent", 15, null, false],
    ],
  );
  assert.deepEqual(company.company.estimateDiscount, { enabled: true, label: "Military / First responder", percent: 10, cap: 500 });

  const bad = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ discountTypes: [{ name: "Too much", kind: "percent", value: 150, enabled: true }] }),
  });
  assert.equal(bad.status, 400);
  const negative = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ discountTypes: [{ name: "Bad", kind: "amount", value: -5, enabled: true }] }),
  });
  assert.equal(negative.status, 400);
  const unnamed = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ discountTypes: [{ name: "  ", kind: "percent", value: 10, enabled: true }] }),
  });
  assert.equal(unnamed.status, 400);
});

test("Existing single-discount Settings migrate into a type without loss", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const companyId = one<{ company_id: string }>(ctx.db, `SELECT company_id FROM estimates WHERE id = 'est_casey'`)!.company_id;
  run(ctx.db, `DELETE FROM company_discount_types WHERE company_id = ?`, companyId);
  run(
    ctx.db,
    `UPDATE companies SET estimate_discount_enabled = 1, estimate_discount_label = 'Military / First responder discount', estimate_discount_percent = 10, estimate_discount_cap = 500 WHERE id = ?`,
    companyId,
  );
  const got = (await (await ctx.app.request("/settings/company", { headers: auth(owner.token) })).json()) as {
    company: { discountTypes: { name: string; kind: string; value: number; cap: number | null; enabled: boolean }[]; estimateDiscount: { enabled: boolean; label: string; percent: number; cap: number } };
  };
  assert.equal(got.company.discountTypes.length, 1);
  assert.deepEqual(got.company.discountTypes[0], { ...got.company.discountTypes[0], name: "Military / First responder discount", kind: "percent", value: 10, cap: 500, enabled: true });
  assert.deepEqual(got.company.estimateDiscount, { enabled: true, label: "Military / First responder discount", percent: 10, cap: 500 });
});

test("Office can set a percent, a dollar amount, or a custom label on an estimate; Settings changes don't rewrite it", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  run(ctx.db, `INSERT INTO counters (company_id, name, value) SELECT company_id, 'estimate', 1200 FROM estimates WHERE id = 'est_casey' ON CONFLICT(company_id, name) DO UPDATE SET value = 1200`);
  await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({
      estimateDepositPercent: 50,
      discountTypes: [
        { name: "Military / First responder", kind: "percent", value: 10, cap: 500, enabled: true },
        { name: "Referral", kind: "amount", value: 150, enabled: true },
      ],
    }),
  });
  const created = (await (await ctx.app.request("/estimates", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ firstName: "Discount", lastName: "Edit" }) })).json()) as {
    estimate: { id: string; publicToken: string; options: { id: string }[] };
  };
  const id = created.estimate.id;
  const optionId = created.estimate.options[0]!.id;
  const lines = [{ kind: "service", name: "Full-broadcast flake system", qty: 480, unit: "sq ft", unitPrice: 6.5, unitCost: 2.1 }];
  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ optionId, lines }) })).status, 200);

  const percent = await ctx.app.request(`/estimates/${id}`, {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ discount: { label: "Military / First responder", kind: "percent", value: 10, cap: 500 } }),
  });
  assert.equal(percent.status, 200);
  const afterPercent = (await percent.json()) as { estimate: { discountName: string; discountPercent: number; discountCap: number; discountAmount: number; discountKind: string; total: number; depositAmount: number } };
  assert.deepEqual(
    { name: afterPercent.estimate.discountName, percent: afterPercent.estimate.discountPercent, cap: afterPercent.estimate.discountCap, amount: afterPercent.estimate.discountAmount, kind: afterPercent.estimate.discountKind, total: afterPercent.estimate.total, deposit: afterPercent.estimate.depositAmount },
    { name: "Military / First responder", percent: 10, cap: 500, amount: 312, kind: "percent", total: 2808, deposit: 1404 },
  );

  const dollar = await ctx.app.request(`/estimates/${id}`, {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ discount: { label: "Referral", kind: "amount", value: 150 } }),
  });
  assert.equal(dollar.status, 200);
  const afterDollar = (await dollar.json()) as { estimate: { discountName: string; discountPercent: number | null; discountAmount: number; discountKind: string; total: number } };
  assert.deepEqual(
    { name: afterDollar.estimate.discountName, percent: afterDollar.estimate.discountPercent, amount: afterDollar.estimate.discountAmount, kind: afterDollar.estimate.discountKind, total: afterDollar.estimate.total },
    { name: "Referral", percent: null, amount: 150, kind: "amount", total: 2970 },
  );

  const custom = await ctx.app.request(`/estimates/${id}`, {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ discount: { label: "Neighbor discount", kind: "percent", value: 5 } }),
  });
  assert.equal(custom.status, 200);
  const afterCustom = (await custom.json()) as { estimate: { discountName: string; discountPercent: number; discountAmount: number } };
  assert.equal(afterCustom.estimate.discountName, "Neighbor discount");
  assert.equal(afterCustom.estimate.discountPercent, 5);
  assert.equal(afterCustom.estimate.discountAmount, 156);

  const pub = (await (await ctx.app.request(`/public/estimates/${created.estimate.publicToken}`)).json()) as {
    estimate: { options: { totals: { discount: number; total: number } }[] };
  };
  const page = await (await ctx.app.request(`/public/estimates/${created.estimate.publicToken}/page`)).text();
  assert.match(page, /Neighbor discount \(5%\)<\/td><td>-\$156\.00/);
  assert.equal(pub.estimate.options[0]!.totals.discount, 156);
  assert.equal("discountTypes" in ((await (await ctx.app.request(`/public/estimates/${created.estimate.publicToken}`)).json()) as { company: Record<string, unknown> }).company, false);

  // A later Settings change must not rewrite this estimate.
  await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ discountTypes: [{ name: "Military / First responder", kind: "percent", value: 20, cap: 100, enabled: true }] }),
  });
  const still = (await (await ctx.app.request(`/estimates/${id}`, { headers: auth(owner.token) })).json()) as { estimate: { discountName: string; discountPercent: number; discountAmount: number } };
  assert.deepEqual({ name: still.estimate.discountName, percent: still.estimate.discountPercent, amount: still.estimate.discountAmount }, { name: "Neighbor discount", percent: 5, amount: 156 });

  const types = (await (await ctx.app.request("/settings/company", { headers: auth(owner.token) })).json()) as { company: { discountTypes: { id: string; name: string }[] } };
  const militaryId = types.company.discountTypes[0]!.id;
  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ applyDiscountTypeId: militaryId }) })).status, 200);
  const applied = (await (await ctx.app.request(`/estimates/${id}`, { headers: auth(owner.token) })).json()) as { estimate: { discountName: string; discountPercent: number; discountCap: number; discountAmount: number } };
  assert.deepEqual({ name: applied.estimate.discountName, percent: applied.estimate.discountPercent, cap: applied.estimate.discountCap, amount: applied.estimate.discountAmount }, { name: "Military / First responder", percent: 20, cap: 100, amount: 100 });

  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ discount: null }) })).status, 200);
  const cleared = (await (await ctx.app.request(`/estimates/${id}`, { headers: auth(owner.token) })).json()) as { estimate: { discountAmount: number; discountPercent: number | null } };
  assert.equal(cleared.estimate.discountAmount, 0);
  assert.equal(cleared.estimate.discountPercent, null);
});

test("Discount validation and approved estimates stay locked", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  run(ctx.db, `INSERT INTO counters (company_id, name, value) SELECT company_id, 'estimate', 1300 FROM estimates WHERE id = 'est_casey' ON CONFLICT(company_id, name) DO UPDATE SET value = 1300`);
  const created = (await (await ctx.app.request("/estimates", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ firstName: "Lock", lastName: "Discount" }) })).json()) as {
    estimate: { id: string; options: { id: string }[] };
  };
  const id = created.estimate.id;
  const optionId = created.estimate.options[0]!.id;
  const lines = [{ kind: "service", name: "Full-broadcast flake system", qty: 480, unit: "sq ft", unitPrice: 6.5 }];
  await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ optionId, lines }) });

  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ discount: { label: "Over", kind: "percent", value: 150 } }) })).status, 400);
  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ discount: { label: "Neg", kind: "amount", value: -10 } }) })).status, 400);
  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ discount: { label: "Huge", kind: "amount", value: 4000 } }) })).status, 400);

  assert.equal((await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ discount: { label: "Referral", kind: "amount", value: 150 } }) })).status, 200);
  run(ctx.db, `UPDATE estimates SET status = 'customer_approved' WHERE id = ?`, id);
  const locked = await ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ discount: { label: "Changed", kind: "amount", value: 50 } }) });
  assert.equal(locked.status, 409);
  const still = (await (await ctx.app.request(`/estimates/${id}`, { headers: auth(owner.token) })).json()) as { estimate: { discountName: string; discountAmount: number } };
  assert.equal(still.estimate.discountName, "Referral");
  assert.equal(still.estimate.discountAmount, 150);
});

test("demo company Settings lists the Military / First responder type at 10% capped at $500", async () => {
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
  const types = many<{ name: string; kind: string; value: number; cap: number | null; enabled: number }>(
    ctx.db,
    `SELECT name, kind, value, cap, enabled FROM company_discount_types WHERE company_id = ? ORDER BY position`,
    IDS.company,
  );
  const military = types.find((type) => type.name === "Military / First responder");
  assert.ok(military);
  assert.deepEqual({ kind: military!.kind, value: military!.value, cap: military!.cap, enabled: military!.enabled }, { kind: "percent", value: 10, cap: 500, enabled: 1 });
});
