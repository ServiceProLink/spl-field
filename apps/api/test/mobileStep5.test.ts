import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

// Step 5 (Dec 6, 2026): what the phone's price book, company settings, estimate pricing and options screens rely on.
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;

test("dispatcher edits the price book and company settings; crew can't; switches turn it off", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const made = await ctx.app.request("/price-book/items", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ name: "Phone test item", unit: "sq ft", unitPrice: 3.5 }) });
  assert.equal(made.status, 201);
  const item = (await body<{ item: { id: string; unitPrice: number } }>(made)).item;
  const edited = await ctx.app.request(`/price-book/items/${item.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ unitPrice: 4.25 }) });
  assert.equal(edited.status, 200);
  assert.equal((await body<{ item: { unitPrice: number } }>(edited)).item.unitPrice, 4.25);
  assert.equal((await ctx.app.request("/price-book/items", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ name: "Nope", unitPrice: 1 }) })).status, 403);

  const saved = await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ estimateDepositPercent: 50 }) });
  assert.equal(saved.status, 200);
  assert.equal((await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(adam.token), body: JSON.stringify({ estimateDepositPercent: 40 }) })).status, 403);

  const team = await body<{ members: { id: string; permissions: Record<string, boolean> }[] }>(await ctx.app.request("/team", { headers: auth(owner.token) }));
  const d = team.members.find((m) => m.id === dawn.user.id)!;
  await ctx.app.request(`/team/${d.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ permissions: { ...d.permissions, manage_price_book: false, update_company: false } }) });
  assert.equal((await ctx.app.request(`/price-book/items/${item.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ unitPrice: 9 }) })).status, 403);
  assert.equal((await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ estimateDepositPercent: 30 }) })).status, 403);
});

test("estimate on the phone: military discount capped at $500, 50% deposit, deposit payment, options add/rename/remove", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  type Est = { id: string; total: number; discount: number; deposit: number; options: { id: string; name: string; totals: { total: number; discount: number; deposit: number } }[] };
  const est = (await body<{ estimate: Est }>(await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Pat", lastName: "Phonetest", summary: "Garage floor" }) }))).estimate;
  assert.equal((await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ discountTypes: [{ name: "Military / First responder", kind: "percent", value: 10, cap: 500, enabled: true }] }) })).status, 200);
  const company = (await body<{ company: { discountTypes: { id: string; name: string; value: number; cap: number | null }[] } }>(await ctx.app.request("/settings/company", { headers: auth(dawn.token) }))).company;
  const military = company.discountTypes.find((t) => /military/i.test(t.name))!;
  assert.ok(military, "military discount type exists");
  const patch = (b: unknown) => ctx.app.request(`/estimates/${est.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify(b) });
  assert.equal((await patch({ lines: [{ name: "Full-broadcast flake system", qty: 1000, unitPrice: 8 }] })).status, 200);
  const disc = (await body<{ estimate: Est }>(await patch({ applyDiscountTypeId: military.id, depositPercent: 50 }))).estimate;
  const opt = disc.options[0]!;
  assert.equal(opt.totals.discount, 500, "10% of $8,000 stops at $500");
  assert.equal(opt.totals.total, 7500);
  assert.equal(opt.totals.deposit, 3750, "50% of the discounted total");
  const paid = await ctx.app.request(`/estimates/${est.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "cash", amount: 100 }) });
  assert.equal(paid.status, 201);
  const added = (await body<{ estimate: Est }>(await patch({ addOption: true }))).estimate;
  assert.equal(added.options.length, 2);
  const second = added.options[1]!;
  const renamed = (await body<{ estimate: Est }>(await patch({ renameOption: { id: second.id, name: "Better: metallic" } }))).estimate;
  assert.equal(renamed.options[1]!.name, "Better: metallic");
  const removed = (await body<{ estimate: Est }>(await patch({ removeOptionId: second.id }))).estimate;
  assert.equal(removed.options.length, 1);
});
