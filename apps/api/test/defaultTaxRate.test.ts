import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;

test("company default tax rate is copied onto new estimates and can be cleared", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const before = await body<{ company: { defaultTaxRate: number | null } }>(await ctx.app.request("/settings/company", { headers: auth(dawn.token) }));
  assert.equal(before.company.defaultTaxRate, null);

  const saved = await body<{ company: { defaultTaxRate: number | null } }>(
    await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ defaultTaxRate: 7.5 }) }),
  );
  assert.equal(saved.company.defaultTaxRate, 7.5);

  const created = await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Tax", lastName: "Sample" }) });
  assert.equal(created.status, 201);
  const estimate = (await body<{ estimate: { id: string; taxRate: number } }>(created)).estimate;
  assert.equal(estimate.taxRate, 7.5);

  const bad = await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ defaultTaxRate: 40 }) });
  assert.equal(bad.status, 400);

  const cleared = await body<{ company: { defaultTaxRate: number | null } }>(
    await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ defaultTaxRate: null }) }),
  );
  assert.equal(cleared.company.defaultTaxRate, null);
  const next = (await body<{ estimate: { taxRate: number } }>(await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "No", lastName: "Tax" }) }))).estimate;
  assert.equal(next.taxRate, 0);
});
