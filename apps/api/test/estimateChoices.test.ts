import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

test("existing single-option estimates still approve and keep their deposit", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  await ctx.app.request("/estimates/est_casey/send", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ email: false, text: false }) });
  const before = await json<{ estimate: { publicToken: string; total: number; options: { id: string }[]; packageMode: string } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }));
  assert.equal(before.estimate.packageMode, "single");
  const approved = await ctx.app.request(`/public/estimates/${before.estimate.publicToken}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ optionId: before.estimate.options[0]!.id }),
  });
  assert.equal(approved.status, 200);
  const after = await json<{ estimate: { status: string; total: number; approval: { approvedTotal: number | null } } }>(approved);
  assert.equal(after.estimate.status, "customer_approved");
  assert.equal(after.estimate.total, before.estimate.total);
});

test("Good / Better / Best, add-ons, flake color, and financing lock into the signed total and deposit", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const pay = await ctx.app.request("/settings/payments", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ financingEnabled: true, financingApr: 9.99, financingTermMonths: 60, financingApplyUrl: "https://wisetack.example/apply" }),
  });
  assert.equal(pay.status, 200);

  const casey = await json<{ estimate: { customer: { id: string } } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }));
  const created = await json<{ estimate: { id: string; publicToken: string; options: { id: string; lines: { id: string }[] }[] } }>(
    await ctx.app.request("/estimates", {
      method: "POST",
      headers: auth(owner.token),
      body: JSON.stringify({ customerId: casey.estimate.customer.id, firstName: "Casey", lastName: "Sample", summary: "Garage flake packages" }),
    }),
  );
  const estimateId = created.estimate.id;
  const optionId = created.estimate.options[0]!.id;
  await ctx.app.request(`/estimates/${estimateId}`, {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({
      optionId,
      depositPercent: 50,
      lines: [
        { kind: "service", name: "Full-broadcast flake system", qty: 400, unitPrice: 6.5, unit: "sq ft" },
        { kind: "service", name: "Garage apron", qty: 1, unitPrice: 450, unit: "each", optional: true },
      ],
    }),
  });
  const tiered = await json<{ estimate: { packageMode: string; options: { id: string; name: string; recommended: boolean; lines: { id: string; name: string; optional: boolean }[] }[] } }>(
    await ctx.app.request(`/estimates/${estimateId}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enableTiers: true, offerFlakePicker: true }) }),
  );
  assert.equal(tiered.estimate.packageMode, "tiers");
  assert.equal(tiered.estimate.options.length, 3);
  assert.equal(tiered.estimate.options[1]?.name, "Better");
  assert.equal(tiered.estimate.options[1]?.recommended, true);

  await ctx.app.request(`/estimates/${estimateId}/send`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ email: false, text: false }) });
  const detail = await json<{ estimate: { publicToken: string } }>(await ctx.app.request(`/estimates/${estimateId}`, { headers: auth(owner.token) }));
  const publicView = await json<{ estimate: { financing: { enabled: boolean; applyUrl: string | null; disclosure: string }; options: { id: string; name: string; totals: { total: number; monthly: number | null }; lines: { id: string; optional: boolean; name: string }[] }[] } }>(
    await ctx.app.request(`/public/estimates/${detail.estimate.publicToken}`),
  );
  assert.equal(publicView.estimate.financing.enabled, true);
  assert.equal(publicView.estimate.financing.applyUrl, "https://wisetack.example/apply");
  assert.match(publicView.estimate.financing.disclosure, /subject to credit approval/);
  assert.equal(publicView.estimate.options[0]?.totals.monthly ?? null, null);
  const better = publicView.estimate.options.find((option) => option.name === "Better")!;
  const apron = better.lines.find((line) => line.name === "Garage apron")!;
  assert.equal(apron.optional, true);

  const missingFlake = await ctx.app.request(`/public/estimates/${detail.estimate.publicToken}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ optionId: better.id, addonIds: [apron.id] }),
  });
  assert.equal(missingFlake.status, 400);

  const approved = await ctx.app.request(`/public/estimates/${detail.estimate.publicToken}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ optionId: better.id, addonIds: [apron.id], flakeColor: "Domino" }),
  });
  assert.equal(approved.status, 200);
  const signed = await json<{ estimate: { status: string; total: number; selectedFlakeColor: string; selectedAddonIds: string[]; deposit: { amount: number }; approval: { flakeColor: string; approvedTotal: number } } }>(approved);
  assert.equal(signed.estimate.status, "customer_approved");
  assert.equal(signed.estimate.selectedFlakeColor, "Domino");
  assert.deepEqual(signed.estimate.selectedAddonIds, [apron.id]);
  // 400 * 6.50 + 450 = 3050; 50% deposit = 1525
  assert.equal(signed.estimate.total, 3050);
  assert.equal(signed.estimate.deposit.amount, 1525);
  assert.equal(signed.estimate.approval.approvedTotal, 3050);

  const office = await json<{ estimate: { total: number; selectedFlakeColor: string } }>(await ctx.app.request(`/estimates/${estimateId}`, { headers: auth(owner.token) }));
  assert.equal(office.estimate.total, 3050);
  assert.equal(office.estimate.selectedFlakeColor, "Domino");
});
