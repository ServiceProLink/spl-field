import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async <T>(response: Response) => (await response.json()) as T;

async function enable(ctx: Ctx, token: string, features: Record<string, boolean>) {
  assert.equal((await send(ctx, "PATCH", "/settings/features", token, { features })).status, 200);
}

test("walk-around and homeowner self-measure save onto a lead and estimate", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const lead = await json<{ lead: { id: string } }>(await send(ctx, "POST", "/leads", dawn.token, { firstName: "Pat", lastName: "Measure", phone: "8505550100" }));
  const share = await json<{ share: { token: string; url: string } }>(await send(ctx, "POST", "/measure-shares", dawn.token, { leadId: lead.lead.id }));
  assert.match(share.share.url, /\/m\//);
  const open = await json<{ company: { name: string } }>(await ctx.app.request(`/public/measure/${share.share.token}`));
  assert.ok(open.company.name);
  const submitted = await ctx.app.request(`/public/measure/${share.share.token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      areas: [{
        label: "Garage",
        kind: "garage",
        source: "manual",
        geometry: { type: "local", units: "m", points: [{ x: 0, y: 0 }, { x: 6.1, y: 0 }, { x: 6.1, y: 7.3 }, { x: 0, y: 7.3 }] },
      }],
    }),
  });
  assert.equal(submitted.status, 201);
  const saved = await json<{ totalSqFt: number }>(submitted);
  assert.ok(saved.totalSqFt > 400);
  const areas = await json<{ areas: { source: string; sqFt: number }[] }>(await send(ctx, "GET", `/leads/${lead.lead.id}/measurements`, dawn.token));
  assert.equal(areas.areas.length, 1);
  assert.ok(areas.areas[0]!.sqFt > 400);

  const estimate = await json<{ estimate: { id: string } }>(await send(ctx, "POST", "/estimates", dawn.token, { firstName: "Walk", lastName: "Around", address1: "1 Main" }));
  const put = await send(ctx, "PUT", `/estimates/${estimate.estimate.id}/measurements`, dawn.token, {
    areas: [{
      label: "Walk-around garage",
      kind: "garage",
      source: "ar",
      geometry: { type: "local", units: "m", points: [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 6 }, { x: 0, y: 6 }] },
      accuracy: { method: "walk_around" },
      capturedWith: "Walk-around perimeter",
    }],
  });
  assert.equal(put.status, 200);
  const measured = await json<{ totalSqFt: number; totalLinearFt: number }>(put);
  assert.ok(measured.totalSqFt > 300);
  assert.ok(measured.totalLinearFt > 70);
  void owner;
});

test("instant quote widget returns ranges, Wisetack when configured, and a qualified lead", async () => {
  const ctx = createContext();
  const quote = await json<{ quote: { tiers: { name: string }[]; low: number; high: number }; financing: { enabled: boolean; url?: string } }>(
    await ctx.app.request("/public/visualizer/fortress/quote?squareFeet=480&space=garage&system=flake"),
  );
  assert.ok(quote.quote.tiers.length >= 1);
  assert.ok(quote.quote.high >= quote.quote.low);
  const lead = await ctx.app.request("/public/visualizer/fortress/quote-leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Casey Quote", phone: "8505550199", email: "casey.quote@example.com", squareFeet: 480, space: "garage", floorSystem: "flake", blendName: "Domino", tier: "better" }),
  });
  assert.equal(lead.status, 201);
  const body = await json<{ leadId: string }>(lead);
  assert.ok(body.leadId);
});

test("change orders stay hidden until the owner turns the feature on, then sign and update the job total", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const job = await json<{ job: { id: string } }>(await send(ctx, "POST", "/jobs", dawn.token, { firstName: "Change", lastName: "Order", title: "Garage coat", address1: "2 Main" }));
  assert.equal((await send(ctx, "GET", `/jobs/${job.job.id}/change-orders`, dawn.token)).status, 403);
  await enable(ctx, owner.token, { changeOrders: true });
  const created = await json<{ changeOrder: { id: string; publicToken: string; total: number } }>(
    await send(ctx, "POST", `/jobs/${job.job.id}/change-orders`, dawn.token, { title: "Cove base", lines: [{ name: "Cove base", qty: 40, unitPrice: 8, action: "add" }] }),
  );
  assert.equal(created.changeOrder.total, 320);
  const signed = await ctx.app.request(`/public/change-orders/${created.changeOrder.publicToken}/sign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ signerName: "Pat Customer", signatureData: "data:image/png;base64,aaaabbbb" }),
  });
  assert.equal(signed.status, 200);
  const detail = await json<{ job: { monetaryValue: number | null } }>(await send(ctx, "GET", `/jobs/${job.job.id}`, dawn.token));
  assert.ok((detail.job.monetaryValue ?? 0) >= 320);
  const pdf = await ctx.app.request(`/public/change-orders/${created.changeOrder.publicToken}/document.pdf`);
  assert.equal(pdf.status, 200);
});

test("QuickBooks stays hidden until the company toggle is on", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const hidden = await send(ctx, "POST", "/accounting/quickbooks/connect", owner.token);
  assert.equal(hidden.status, 403);
  await enable(ctx, owner.token, { quickbooksSync: true });
  const shown = await send(ctx, "GET", "/accounting", owner.token);
  assert.equal(shown.status, 200);
  const connected = await send(ctx, "POST", "/accounting/quickbooks/connect", owner.token);
  assert.equal(connected.status, 200);
  const synced = await send(ctx, "POST", "/accounting/quickbooks/sync", owner.token);
  assert.equal(synced.status, 200);
  const listed = await json<{ syncRuns: unknown[] }>(await send(ctx, "GET", "/accounting", owner.token));
  assert.ok(listed.syncRuns.length >= 1);
});
