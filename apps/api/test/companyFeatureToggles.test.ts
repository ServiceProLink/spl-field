import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async <T>(response: Response) => (await response.json()) as T;

test("optional field tools default on, unopened follow-up defaults off, crew cannot edit", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const page = await json<{ canEdit: boolean; features: Record<string, boolean> }>(await send(ctx, "GET", "/settings/features", owner.token));
  assert.equal(page.canEdit, true);
  for (const key of ["goodBetterBest", "flakeColorPicker", "financingCalculator", "aiFloorVisualizer", "satelliteArMeasuring", "voiceToEstimate", "beforeAfterMarketing", "routeDispatchTracker", "publicFloorVisualizer"]) {
    assert.equal(page.features[key], true, key);
  }
  assert.equal(page.features.unopenedEstimateFollowUp, false);
  const office = await json<{ canEdit: boolean }>(await send(ctx, "GET", "/settings/features", dawn.token));
  assert.equal(office.canEdit, false);
  assert.equal((await send(ctx, "PATCH", "/settings/features", adam.token, { features: { goodBetterBest: false } })).status, 403);
});

test("turning optional tools off hides API access and keeps saved estimate choices", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const created = await json<{ estimate: { id: string; publicToken: string } }>(
    await send(ctx, "POST", "/estimates", dawn.token, { firstName: "Casey", lastName: "Toggle", address1: "1 Main St", city: "Pensacola" }),
  );
  assert.equal((await send(ctx, "PATCH", `/estimates/${created.estimate.id}`, dawn.token, { enableTiers: true })).status, 200);
  assert.equal((await send(ctx, "PATCH", `/estimates/${created.estimate.id}`, dawn.token, { offerFlakePicker: true })).status, 200);

  assert.equal((await send(ctx, "PATCH", "/settings/features", owner.token, {
    features: {
      goodBetterBest: false,
      flakeColorPicker: false,
      financingCalculator: false,
      aiFloorVisualizer: false,
      satelliteArMeasuring: false,
      voiceToEstimate: false,
      beforeAfterMarketing: false,
      routeDispatchTracker: false,
    },
  })).status, 200);

  const office = await json<{ estimate: { packageMode: string; offerFlakePicker: boolean; financing: { enabled: boolean } } }>(
    await send(ctx, "GET", `/estimates/${created.estimate.id}`, dawn.token),
  );
  assert.equal(office.estimate.packageMode, "single");
  assert.equal(office.estimate.offerFlakePicker, false);
  assert.equal(office.estimate.financing.enabled, false);

  const publicView = await json<{ estimate: { packageMode: string; offerFlakePicker: boolean; financing: { enabled: boolean }; visualizations: unknown[] } }>(
    await ctx.app.request(`/public/estimates/${created.estimate.publicToken}`),
  );
  assert.equal(publicView.estimate.packageMode, "single");
  assert.equal(publicView.estimate.offerFlakePicker, false);
  assert.equal(publicView.estimate.financing.enabled, false);
  assert.equal(publicView.estimate.visualizations.length, 0);

  assert.equal((await send(ctx, "GET", "/visualizer/swatches", dawn.token)).status, 403);
  assert.equal((await send(ctx, "GET", `/estimates/${created.estimate.id}/measurements`, dawn.token)).status, 403);
  assert.equal((await send(ctx, "GET", "/estimates/walk-and-talk", dawn.token)).status, 403);
  assert.equal((await send(ctx, "GET", `/dispatch/route?date=2026-10-22`, dawn.token)).status, 403);

  const stored = one<{ package_mode: string; offer_flake_picker: number }>(ctx.db, `SELECT package_mode, offer_flake_picker FROM estimates WHERE id = ?`, created.estimate.id)!;
  assert.equal(stored.package_mode, "tiers");
  assert.equal(stored.offer_flake_picker, 1);

  assert.equal((await send(ctx, "PATCH", "/settings/features", owner.token, {
    features: { goodBetterBest: true, flakeColorPicker: true, financingCalculator: true },
  })).status, 200);
  const restored = await json<{ estimate: { packageMode: string; offerFlakePicker: boolean } }>(
    await send(ctx, "GET", `/estimates/${created.estimate.id}`, dawn.token),
  );
  assert.equal(restored.estimate.packageMode, "tiers");
  assert.equal(restored.estimate.offerFlakePicker, true);
});
