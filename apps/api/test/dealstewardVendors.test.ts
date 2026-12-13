import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { auth, createContext } from "./helpers";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

test("vendors are brokerage-wide, personal favorites stay with the agent, and an inspector shows on the inspection", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const maya = await session(ctx, "maya");

  const listed = await (await ctx.app.request("/dealsteward/vendors", { headers: auth(jordan) })).json() as { vendors: { id: string; email: string; phone: string; scope: string; company: string }[] };
  const inspector = listed.vendors.find((vendor) => vendor.id === "vnd_ds_inspect");
  assert.equal(inspector?.scope, "brokerage");
  assert.match(inspector?.email ?? "", /@example\.com$/);
  assert.match(inspector?.phone ?? "", /555/);
  assert.equal(listed.vendors.some((vendor) => vendor.company === "Pine Sample Inspections"), true);

  const personal = await ctx.app.request("/dealsteward/vendors", {
    method: "POST",
    headers: { ...auth(jordan), "content-type": "application/json" },
    body: JSON.stringify({ company: "Jordan Sample Handyman", contactName: "Sam Sample", phone: "(904) 555-0101", email: "sam.sample@example.com", category: "handyman" }),
  });
  assert.equal(personal.status, 201);
  const favorite = ((await personal.json()) as { vendor: { id: string; scope: string } }).vendor;
  assert.equal(favorite.scope, "personal");

  const priyaList = await (await ctx.app.request("/dealsteward/vendors", { headers: auth(priya) })).json() as { vendors: { id: string }[] };
  assert.equal(priyaList.vendors.some((vendor) => vendor.id === favorite.id), false);
  assert.equal(priyaList.vendors.some((vendor) => vendor.id === "vnd_ds_inspect"), true);
  assert.equal((await ctx.app.request("/dealsteward/vendors/vnd_ds_inspect", { method: "PATCH", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ notes: "changed" }) })).status, 403);

  const mayaList = await (await ctx.app.request("/dealsteward/vendors", { headers: auth(maya) })).json() as { vendors: { id: string }[] };
  assert.equal(mayaList.vendors.some((vendor) => vendor.id === favorite.id), false);

  const onDeal = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/vendors", { headers: auth(jordan) })).json() as { vendors: { company: string }[] };
  assert.equal(onDeal.vendors.some((vendor) => vendor.company === "Pine Sample Inspections"), true);
  const calendar = await (await ctx.app.request("/dealsteward/calendar?from=2020-01-01&to=2030-01-01", { headers: auth(jordan) })).json() as { items: { id: string; eventType: string; vendor?: { company: string; phone: string } }[] };
  const inspection = calendar.items.find((item) => item.id === "devt_ds_inspect");
  assert.equal(inspection?.vendor?.company, "Pine Sample Inspections");
  assert.match(inspection?.vendor?.phone ?? "", /555/);
});
