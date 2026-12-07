import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;

test("company settings save business hours and service area", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const before = await body<{ company: { businessHours: Record<string, { open: string; close: string; closed: boolean }>; serviceArea: string[] } }>(
    await ctx.app.request("/settings/company", { headers: auth(dawn.token) }),
  );
  assert.equal(before.company.businessHours.mon.closed, false);
  assert.deepEqual(before.company.serviceArea, []);

  const hours = { ...before.company.businessHours, sat: { open: "08:00", close: "12:00", closed: false }, sun: { open: "07:00", close: "17:00", closed: true } };
  const saved = await body<{ company: { businessHours: typeof hours; serviceArea: string[] } }>(
    await ctx.app.request("/settings/company", {
      method: "PATCH",
      headers: auth(dawn.token),
      body: JSON.stringify({ businessHours: hours, serviceArea: "Pensacola, 32507\nGulf Breeze, pensacola" }),
    }),
  );
  assert.equal(saved.company.businessHours.sat.open, "08:00");
  assert.equal(saved.company.businessHours.sat.closed, false);
  assert.equal(saved.company.businessHours.sun.closed, true);
  assert.deepEqual(saved.company.serviceArea, ["Pensacola", "32507", "Gulf Breeze"]);

  const again = await body<{ company: { serviceArea: string[] } }>(await ctx.app.request("/settings/company", { headers: auth(dawn.token) }));
  assert.deepEqual(again.company.serviceArea, ["Pensacola", "32507", "Gulf Breeze"]);
});
