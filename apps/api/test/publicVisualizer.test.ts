import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { IDS } from "../src/seed";
import { publicFloorCoatPrompt } from "../src/services/publicVisualizer";
import { auth, createContext, login } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const json = async (response: Response) => JSON.parse(await response.text()) as Record<string, any>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function signup(ctx: Ctx, name: string, email: string) {
  const created = (await json(
    await ctx.app.request("/public/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ companyName: name, ownerName: "Other Owner", email, password: "correct horse battery", phone: "(850) 555-0100", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
    }),
  )) as { token: string; companyId: string };
  const slug = one<{ slug: string }>(ctx.db, `SELECT slug FROM companies WHERE id = ?`, created.companyId)!.slug;
  return { ...created, slug };
}

test("public slug lookup returns only that company's branding and catalog", async () => {
  const ctx = createContext();
  const page = await json(await ctx.app.request("/public/visualizer/fortress"));
  assert.equal(page.company.slug, "fortress");
  assert.equal(page.company.name, "Fortress Floor Coatings");
  assert.ok(page.blends.some((item: { name: string }) => item.name === "Fortress"));
  assert.equal(page.stockedHeading, "Fortress Stocked Flakes");
  assert.equal(page.blends.some((item: { name: string }) => item.name === "Saddle Tan" || item.name === "Gravel/Gray" || item.name === "Granite"), false);
  assert.equal(page.rooms.length, 6);
  assert.equal(page.rooms[0].id, "garage-2");
  assert.equal(page.rooms.some((item: { id: string }) => item.id === "pool-deck"), true);
  assert.equal(page.rooms.some((item: { id: string }) => item.id === "garage-3d" || item.id === "commercial-bay"), false);
  assert.equal("id" in page.company, false);
  const missing = await ctx.app.request("/public/visualizer/not-a-company");
  assert.equal(missing.status, 404);
});

test("turning publicFloorVisualizer off hides the public page and lead intake", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  assert.equal((await send(ctx, "PATCH", "/settings/features", owner.token, { features: { publicFloorVisualizer: false } })).status, 200);
  assert.equal((await ctx.app.request("/public/visualizer/fortress")).status, 404);
  const lead = await ctx.app.request("/public/visualizer/fortress/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Pat Home", phone: "8505550199", email: "pat@example.com", blendId: "stock_fortress", floorSystem: "flake" }),
  });
  assert.equal(lead.status, 404);
});

test("custom subdomain resolves to the company and stays isolated", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const other = await signup(ctx, "Bayou Floors", "owner@bayoufloors.example");
  assert.equal((await send(ctx, "PATCH", "/settings/visualizer", owner.token, { customHost: "visualizer.fortress.example" })).status, 200);
  const resolved = await json(await ctx.app.request("/public/visualizer/resolve?host=visualizer.fortress.example"));
  assert.equal(resolved.slug, "fortress");
  assert.equal((await send(ctx, "PATCH", "/settings/visualizer", other.token, { customHost: "visualizer.fortress.example" })).status, 409);
  const otherPage = await json(await ctx.app.request(`/public/visualizer/${other.slug}`));
  assert.notEqual(otherPage.company.slug, "fortress");
  assert.equal(otherPage.company.name.includes("Fortress"), false);

  const created = await json(await send(ctx, "POST", "/visualizer/swatches", owner.token, { name: "Fortress Patio Quartz", colors: ["#112233", "#AABBCC"], system: "quartz" }));
  const fortressPage = await json(await ctx.app.request("/public/visualizer/fortress"));
  assert.equal(fortressPage.blends.some((item: { id: string; name: string; system: string }) => item.id === created.swatch.id && item.system === "quartz"), true);
  assert.equal(otherPage.blends.some((item: { name: string }) => item.name === "Fortress Patio Quartz"), false);
  const otherAgain = await json(await ctx.app.request(`/public/visualizer/${other.slug}`));
  assert.equal(otherAgain.blends.some((item: { name: string }) => item.name === "Fortress Patio Quartz"), false);
});

test("custom blend validation and public lead land in the right company", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const other = await signup(ctx, "Gulf Visual Floors", "owner@gulfvisual.example");
  const bad = await ctx.app.request("/public/visualizer/fortress/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Casey Home", phone: "8505550111", email: "casey@example.com", customBlend: { chipSize: "1/2\"", chips: [] } }),
  });
  assert.equal(bad.status, 400);

  const created = await ctx.app.request("/public/visualizer/fortress/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Casey Home",
      phone: "8505550111",
      email: "casey@example.com",
      city: "Pensacola",
      squareFeet: 420,
      roomId: "garage-2",
      floorSystem: "flake",
      customBlend: { chipSize: '1/8"', chips: [{ name: "F1050 Black", hex: "#3C3C3C", percent: 40 }, { name: "F1820 White", hex: "#F0EFE8", percent: 60 }] },
      previewBase64: PNG,
      sharePhoto: false,
    }),
  });
  const body = await json(created);
  assert.equal(created.status, 201, JSON.stringify(body));
  assert.equal(body.design.blendName.includes("Custom"), true);

  const lead = one<{ id: string; company_id: string; source: string; email: string }>(ctx.db, `SELECT id, company_id, source, email FROM leads WHERE email = ?`, "casey@example.com")!;
  assert.equal(lead.company_id, IDS.company);
  assert.equal(lead.source, "Public Floor Visualizer");
  const listed = await json(await send(ctx, "GET", `/leads/${lead.id}`, dawn.token));
  assert.equal(listed.lead.source, "Public Floor Visualizer");
  const design = await json(await send(ctx, "GET", `/leads/${lead.id}/visualizer-design`, dawn.token));
  assert.equal(design.design.roomLabel, "2-Car Garage");
  assert.equal((await send(ctx, "GET", `/leads/${lead.id}/visualizer-design`, other.token)).status, 404);

  const otherLead = await ctx.app.request(`/public/visualizer/${other.slug}/leads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Other Home", phone: "8505550222", email: "otherhome@example.com", blendId: "stock_domino", floorSystem: "flake", roomId: "patio" }),
  });
  assert.equal(otherLead.status, 201);
  const otherRow = one<{ company_id: string }>(ctx.db, `SELECT company_id FROM leads WHERE email = ?`, "otherhome@example.com")!;
  assert.notEqual(otherRow.company_id, IDS.company);
  assert.equal((await send(ctx, "GET", `/leads/${lead.id}`, other.token)).status, 404);
});

test("custom visualizer origins can read config, submit leads, and load the company logo", async () => {
  const ctx = createContext({ corsOrigins: ["https://serviceprolink-web.fly.dev"] });
  const origin = "https://visualizer.fortress-flooring.com";

  const config = await ctx.app.request("/public/visualizer/fortress", { headers: { origin } });
  assert.equal(config.status, 200);
  assert.equal(config.headers.get("access-control-allow-origin"), "*");

  const resolve = await ctx.app.request("/public/visualizer/resolve?host=visualizer.fortress-flooring.com", { headers: { origin } });
  assert.equal(resolve.headers.get("access-control-allow-origin"), "*");

  const preflight = await ctx.app.request("/public/visualizer/fortress", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "content-type" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-methods") || "", /GET/);

  const leadPreflight = await ctx.app.request("/public/visualizer/fortress/leads", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
  });
  assert.equal(leadPreflight.status, 204);
  assert.equal(leadPreflight.headers.get("access-control-allow-origin"), "*");
  assert.match(leadPreflight.headers.get("access-control-allow-methods") || "", /POST/);

  const lead = await ctx.app.request("/public/visualizer/fortress/leads", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "Pat Home", phone: "8505550199", email: "pat-cors@example.com", blendId: "stock_fortress", floorSystem: "flake" }),
  });
  assert.equal(lead.status, 201);
  assert.equal(lead.headers.get("access-control-allow-origin"), "*");

  const previewPreflight = await ctx.app.request("/public/visualizer/fortress/preview", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
  });
  assert.equal(previewPreflight.status, 204);
  assert.equal(previewPreflight.headers.get("access-control-allow-origin"), "*");

  const logo = await ctx.app.request("/public/companies/fortress/logo", { headers: { origin } });
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get("access-control-allow-origin"), "*");
  const logoPreflight = await ctx.app.request("/public/companies/fortress/logo", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET" },
  });
  assert.equal(logoPreflight.status, 204);
  assert.equal(logoPreflight.headers.get("access-control-allow-origin"), "*");

  const signedIn = await ctx.app.request("/health", { headers: { origin } });
  assert.notEqual(signedIn.headers.get("access-control-allow-origin"), origin);
  assert.notEqual(signedIn.headers.get("access-control-allow-origin"), "*");
  const allowed = await ctx.app.request("/health", { headers: { origin: "https://serviceprolink-web.fly.dev" } });
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://serviceprolink-web.fly.dev");
  const deal = await ctx.app.request("/health", { headers: { origin: "https://dealsteward.ai" } });
  assert.equal(deal.headers.get("access-control-allow-origin"), "https://dealsteward.ai");
});

test("public preview falls back to the local mock coating", async () => {
  const ctx = createContext();
  const preview = await ctx.app.request("/public/visualizer/fortress/preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: PNG, blendId: "stock_nightfall", floorSystem: "flake" }),
  });
  const body = await json(preview);
  assert.equal(preview.status, 200, JSON.stringify(body));
  assert.equal(body.mode, "mock");
  assert.ok(String(body.dataBase64).length > 20);
});

test("public preview accepts omitted or null customBlend with a standard blend", async () => {
  const ctx = createContext();
  for (const customBlend of [undefined, null]) {
    const preview = await ctx.app.request("/public/visualizer/fortress/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dataBase64: PNG,
        blendId: "stock_domino",
        floorSystem: "flake",
        ...(customBlend === undefined ? {} : { customBlend }),
      }),
    });
    const body = await json(preview);
    assert.equal(preview.status, 200, JSON.stringify(body));
    assert.notEqual(body.error?.code, "BAD_BLEND");
    assert.equal(body.blendName, "Domino");
    assert.ok(String(body.dataBase64).length > 20);
  }
});

test("public preview rejects oversized and non-image uploads", async () => {
  const ctx = createContext();
  const huge = Buffer.alloc(8_000_001, 0xff).toString("base64");
  const tooBig = await ctx.app.request("/public/visualizer/fortress/preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: huge, blendId: "stock_domino", floorSystem: "flake" }),
  });
  assert.equal(tooBig.status, 413);
  const bad = await ctx.app.request("/public/visualizer/fortress/preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: Buffer.from("not-an-image").toString("base64"), blendId: "stock_domino", floorSystem: "flake" }),
  });
  assert.equal(bad.status, 400);
});

test("custom blends accept 12 Torginol chips and 1/32 inch flake", async () => {
  const ctx = createContext();
  const page = await json(await ctx.app.request("/public/visualizer/fortress"));
  assert.deepEqual(page.chipSizes, ['1/4"', '1/8"', '1/16"', '1/32"']);
  const chips = Array.from({ length: 12 }, (_, index) => ({
    name: `F1050 Black ${index + 1}`.slice(0, 40),
    hex: "#3C3C3C",
    percent: 1,
  }));
  const created = await ctx.app.request("/public/visualizer/fortress/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Twelve Chip",
      phone: "8505550333",
      email: "twelvechip@example.com",
      customBlend: { chipSize: '1/32"', chips },
      previewBase64: PNG,
    }),
  });
  const body = await json(created);
  assert.equal(created.status, 201, JSON.stringify(body));
  const tooMany = await ctx.app.request("/public/visualizer/fortress/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Thirteen Chip",
      phone: "8505550334",
      email: "thirteenchip@example.com",
      customBlend: { chipSize: '1/4"', chips: [...chips, { name: "Extra", hex: "#F0EFE8", percent: 1 }] },
    }),
  });
  assert.equal(tooMany.status, 400);
});

test("public catalog lists Torginol tiers and the coat prompt stays on the floor slab", async () => {
  const ctx = createContext();
  const page = await json(await ctx.app.request("/public/visualizer/fortress"));
  const flake = page.blends.filter((item: { system: string }) => item.system === "flake");
  assert.equal(flake.some((item: { name: string }) => item.name === "Granite" || item.name === "Saddle Tan"), false);
  assert.equal(flake.filter((item: { name: string }) => item.name === "Domino").length, 1);
  assert.equal(flake.find((item: { name: string }) => item.name === "Fortress")?.tier, "stocked");
  assert.equal(flake.find((item: { name: string }) => item.name === "Cabin Fever")?.tier, "premium");
  assert.equal(flake.find((item: { name: string }) => item.name === "Gravel")?.tier, "catalog");
  assert.ok(flake.every((item: { image?: string }) => typeof item.image === "string" && item.image.startsWith("/flake/")));
  const prompt = publicFloorCoatPrompt({ name: "Domino", colors: ["#1a1a1a"] });
  assert.match(prompt, /concrete floor slab/i);
  assert.match(prompt, /Never paint walls, garage doors, baseboards/i);
  assert.match(prompt, /1\/4 inch Torginol/i);
  assert.match(prompt, /control joints/i);
});
