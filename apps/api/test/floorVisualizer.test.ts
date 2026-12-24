import assert from "node:assert/strict";
import test from "node:test";
import { many, one } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { visualizerLiveEnabled } from "../src/services/floorVisualizerImage";
import { auth, createContext, login } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const CREW_LEAD = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async (response: Response) => JSON.parse(await response.text());

async function newEstimate(ctx: Ctx, token: string) {
  const estimate = (await json(await send(ctx, "POST", "/estimates", token, { firstName: "Pat", lastName: "Visualizer", address1: "9 Floor St", city: "Pensacola" }))).estimate;
  return estimate as { id: string; publicToken: string };
}

test("visualizer stays in mock mode during tests even if OPENAI_API_KEY is set", () => {
  const saved = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-test-not-used";
  try {
    assert.equal(visualizerLiveEnabled(), false);
  } finally {
    if (saved === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved;
  }
});

test("lists preset flake blends and lets the office add a company swatch", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const listed = await json(await send(ctx, "GET", "/visualizer/swatches", dawn.token));
  assert.equal(listed.mode, "mock");
  assert.ok(listed.swatches.some((item: { name: string }) => item.name === "Fortress"));
  assert.ok(listed.swatches.some((item: { name: string }) => item.name === "Domino"));
  assert.equal(listed.swatches.some((item: { name: string }) => item.name === "Saddle Tan" || item.name === "Coastal Blue" || item.name === "Granite"), false);
  const created = await json(await send(ctx, "POST", "/visualizer/swatches", dawn.token, { name: "Shop Blend", colors: ["#112233", "#AABBCC", "#445566"] }));
  assert.equal(created.swatch.name, "Shop Blend");
  assert.equal(created.swatch.preset, false);
  const again = await json(await send(ctx, "GET", "/visualizer/swatches", dawn.token));
  assert.ok(again.swatches.some((item: { id: string }) => item.id === created.swatch.id));
});

test("generate, before/after images, attach to estimate, and customer link", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = await newEstimate(ctx, dawn.token);
  const generated = await send(ctx, "POST", "/visualizer/generate", dawn.token, {
    estimateId: estimate.id,
    surfaceType: "garage",
    swatchId: "stock_fortress",
    contentType: "image/png",
    dataBase64: PNG,
  });
  const body = await json(generated);
  assert.equal(generated.status, 201, JSON.stringify(body));
  assert.equal(body.visualization.mode, "mock");
  assert.equal(body.visualization.attached, false);
  assert.equal(body.visualization.caption, "Illustrative preview");
  const vizId = body.visualization.id as string;

  const before = await ctx.app.request(`/visualizer/${vizId}/before/content`, { headers: auth(dawn.token) });
  const after = await ctx.app.request(`/visualizer/${vizId}/after/content`, { headers: auth(dawn.token) });
  assert.equal(before.status, 200);
  assert.equal(after.status, 200);
  assert.ok((await after.arrayBuffer()).byteLength > 20);

  const hidden = await ctx.app.request(`/public/estimates/${estimate.publicToken}/visualizations/${vizId}/after`);
  assert.equal(hidden.status, 404, "unattached previews stay off the customer link");

  const attached = await json(await send(ctx, "POST", `/visualizer/${vizId}/attach`, dawn.token, { estimateId: estimate.id }));
  assert.equal(attached.visualization.attached, true);

  const pub = await json(await ctx.app.request(`/public/estimates/${estimate.publicToken}`));
  assert.equal(pub.estimate.visualizations.length, 1);
  assert.equal(pub.estimate.visualizations[0].caption, "Illustrative preview");
  const page = await (await ctx.app.request(`/public/estimates/${estimate.publicToken}/page`)).text();
  assert.match(page, /Illustrative preview/);
  assert.match(page, /Your floor preview/);
  assert.doesNotMatch(page, /franchise/i);
  assert.doesNotMatch(page, /joints? (are|were) filled/i);

  const shown = await ctx.app.request(`/public/estimates/${estimate.publicToken}/visualizations/${vizId}/before`);
  assert.equal(shown.status, 200);
});

test("rejects oversized, non-image, and other-company access", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const estimate = await newEstimate(ctx, dawn.token);
  const huge = Buffer.alloc(8_000_001, 0xff).toString("base64");
  const tooBig = await send(ctx, "POST", "/visualizer/generate", dawn.token, { estimateId: estimate.id, surfaceType: "patio", swatchId: "stock_domino", dataBase64: huge });
  assert.equal(tooBig.status, 413);
  const bad = await send(ctx, "POST", "/visualizer/generate", dawn.token, { estimateId: estimate.id, surfaceType: "patio", swatchId: "stock_domino", dataBase64: Buffer.from("not-an-image").toString("base64") });
  assert.equal(bad.status, 400);

  const generated = await json(await send(ctx, "POST", "/visualizer/generate", dawn.token, { estimateId: estimate.id, surfaceType: "porch", swatchId: "stock_nightfall", dataBase64: PNG }));
  const signup = await json(
    await ctx.app.request("/public/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ companyName: "Other Floors", ownerName: "Other Owner", email: "owner@otherfloors.example", password: "correct horse battery", phone: "(850) 555-0100", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
    }),
  );
  assert.equal((await send(ctx, "GET", `/visualizer/${generated.visualization.id}`, signup.token)).status, 404);
  assert.equal((await ctx.app.request(`/visualizer/${generated.visualization.id}/after/content`, { headers: auth(signup.token) })).status, 404);
  assert.equal((await send(ctx, "POST", `/visualizer/${generated.visualization.id}/attach`, signup.token, { estimateId: estimate.id })).status, 404);
  assert.equal(one<{ attached: number }>(ctx.db, `SELECT attached FROM floor_visualizations WHERE id = ?`, generated.visualization.id)!.attached, 0);
  assert.equal(many(ctx.db, `SELECT id FROM floor_visualizations WHERE company_id = ?`, IDS.company).length, 1);
});

test("crew can generate on an assigned estimate path only when they can open it; office swatch writes stay office-only", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const estimate = await newEstimate(ctx, dawn.token);
  const blocked = await send(ctx, "POST", "/visualizer/generate", crew.token, { estimateId: estimate.id, surfaceType: "garage", swatchId: "stock_smoke", dataBase64: PNG });
  assert.equal(blocked.status, 404);
  const swatch = await send(ctx, "POST", "/visualizer/swatches", crew.token, { name: "Crew Blend", colors: ["#111111", "#EEEEEE"] });
  assert.equal(swatch.status, 403);
});
