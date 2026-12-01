import assert from "node:assert/strict";
import test from "node:test";
import { ARMORCOAT_MATERIALS, CRACK_ASSUMPTION, FIX_KIT_LINEAR_FT, FLAKE_SYSTEM_COST_PER_SQFT, CRACK_COST_PER_LINEAR_FT, GRIND_SHINE_COST_PER_SQFT, VAPOR_BARRIER_COST_PER_SQFT } from "../src/armorcoatPriceBook";
import { ARMORCOAT_FLAKE_COLORS } from "@serviceprolink/shared";
import { DEMO_PRICE_BOOK } from "../src/demo";
import { seedPriceBook } from "../src/services/priceBook";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Item = { id: string; name: string; kind: string; category: string; unit: string; unitPrice: number; unitCost?: number; unitSize: string | null; coverage: number | null; coverageUnit: string | null; costPerCoverage?: number | null; sourceUrl?: string | null; sourceNote?: string | null };
type Book = { items: Item[]; canSeeCosts: boolean };

async function loadBook(ctx: ReturnType<typeof createContext>, token: string) {
  return (await (await ctx.app.request("/price-book", { headers: auth(token) })).json()) as Book;
}

function reseed(ctx: ReturnType<typeof createContext>, userId: string) {
  const company = (ctx.db.prepare(`SELECT company_id AS c FROM users WHERE id = ?`).get(userId) as { c: string }).c;
  ctx.db.prepare(`DELETE FROM price_book_items WHERE company_id = ?`).run(company);
  seedPriceBook(ctx.db, company, DEMO_PRICE_BOOK);
}

test("armorcoat: the formula-derived service costs match the owner's sheet and the TDS assumptions", () => {
  assert.equal(FLAKE_SYSTEM_COST_PER_SQFT, 2.3791);
  assert.equal(FIX_KIT_LINEAR_FT, 1540);
  assert.deepEqual([CRACK_ASSUMPTION.widthIn, CRACK_ASSUMPTION.depthIn], [0.25, 0.5]);
  assert.equal(CRACK_COST_PER_LINEAR_FT, 0.4888);
  assert.equal(GRIND_SHINE_COST_PER_SQFT, 0.5306);
  assert.equal(VAPOR_BARRIER_COST_PER_SQFT, 0.4667);
  assert.equal(DEMO_PRICE_BOOK.filter((row) => row.kind === "material").length, ARMORCOAT_MATERIALS.length);
});

test("armorcoat: the owner sees unit cost, coverage and cost per sq ft; items without a data sheet show no coverage", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  reseed(ctx, owner.user.id);
  const items = (await loadBook(ctx, owner.token)).items;
  const get = (name: string) => items.find((row) => row.name.startsWith(name))!;

  const foundation = get("Foundation A");
  assert.deepEqual([foundation.unitCost, foundation.coverage, foundation.coverageUnit, foundation.costPerCoverage], [850, 3000, "sq ft", 0.2833]);
  assert.equal(get("Final A polyaspartic").unitCost, 558.3);
  assert.equal(get("Flake, 40").costPerCoverage, 0.53);
  assert.equal(get("Acetone").costPerCoverage, 0.0213);
  const fix = get("Fix A");
  assert.deepEqual([fix.unitCost, fix.coverage, fix.coverageUnit, fix.costPerCoverage], [376.35, 1540, "linear ft", 0.2444]);
  assert.match(fix.sourceNote ?? "", /0.25 in. wide x 0.5 in. deep/);
  const guard = get("Polishing Guard");
  assert.equal(guard.unitCost, 300);
  assert.equal(guard.coverage, null);
  assert.equal(guard.costPerCoverage, null);
  const vb = get("Moisture Vapor Block, 5 gal");
  assert.deepEqual([vb.unitCost, vb.coverage, vb.coverageUnit, vb.costPerCoverage], [350, 750, "sq ft", 0.4667]);
  assert.match(vb.sourceUrl ?? "", /Armidex-Tech-Sheet/);
  assert.equal(get("Moisture Vapor Block").unitCost, 0.4667);
  assert.equal(get("Moisture Vapor Block").unitPrice, 1.5, "2026 list: Moisture barrier $1.50/sqft");
  assert.equal(get("Moisture Vapor Block").kind, "service");
  assert.match(get("Moisture Vapor Block").sourceNote ?? "", /2nd day/i);
  assert.match(vb.sourceNote ?? "", /SBIINT0037/);
  assert.match(vb.sourceNote ?? "", /ArmorCoat Vapor Barrier/);
  assert.equal(get("Grind-and-Shine kit, 15 gal").costPerCoverage, 0.5306);
  assert.match(get("Foundation A").sourceUrl ?? "", /^https:\/\/armorcoatordering\.com\//);

  const flake = get("Full-broadcast flake system");
  assert.equal(flake.unitPrice, 6.5, "2026 list: garage/patio $6.50/sqft");
  assert.equal(flake.unitCost, 2.3791);
  const crack = get("Crack repair");
  assert.equal(crack.unit, "each");
  assert.equal(crack.unitPrice, 150, "2026 list: Cracks $150 per crack");
  assert.equal(crack.unitCost, 0, "per-crack material cost needs a length");
  const crackLf = items.find((row) => row.name === "Crack repair, per linear ft")!;
  assert.equal(crackLf.unit, "linear ft");
  assert.equal(crackLf.unitPrice, 0);
  assert.equal(crackLf.unitCost, 0.4888);
  const gs = get("Grind and Shine");
  assert.equal(gs.kind, "service");
  assert.equal(gs.name, "Grind and Shine");
  assert.equal(gs.unitPrice, 5.25, "2026 list");
  assert.equal(gs.unitCost, 0.5306);
  assert.equal(gs.category, "grind_and_shine");
  const stain = get("Grind and Shine with stain");
  assert.equal(stain.unitPrice, 5.5);
  assert.equal(stain.unitCost, 0.5306, "tint coverage not published, cost = G&S only");
  assert.match(stain.sourceNote ?? "", /not included/);
});

test("armorcoat: a dispatcher without see_margins sees sizes and coverage but never cost, cost per sq ft or sources", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  reseed(ctx, dawn.user.id);
  const dawnBook = await loadBook(ctx, dawn.token);
  const text = JSON.stringify(dawnBook);
  for (const key of ["unitCost", "costPerCoverage", "sourceUrl", "sourceNote"]) assert.equal(text.includes(key), false, key);
  assert.equal(dawnBook.items.find((row) => row.name.startsWith("Foundation A"))?.coverage, 3000);
  const patch = await ctx.app.request(`/price-book/items/${dawnBook.items[0]!.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ sourceUrl: "https://example.com", sourceNote: "x" }) });
  assert.equal(patch.status, 200);
  const row = ctx.db.prepare(`SELECT source_url FROM price_book_items WHERE id = ?`).get(dawnBook.items[0]!.id) as { source_url: string | null };
  assert.notEqual(row.source_url, "https://example.com");
});

test("armorcoat: import and export round-trip the new columns, and bad coverage is rejected", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  reseed(ctx, owner.user.id);
  const exported = await (await ctx.app.request("/price-book/export.csv", { headers: auth(owner.token) })).text();
  assert.ok(exported.includes("376.35"));
  assert.ok(exported.includes("linear ft"));
  const dry = await (await ctx.app.request("/price-book/import", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ csv: exported, dryRun: true }) })).json() as { created: number; updated: number };
  assert.equal(dry.created, 0, "re-importing an export creates nothing new");
  assert.equal(dry.updated, DEMO_PRICE_BOOK.length);

  const csv = "item,price,cost,unit size,coverage,coverage unit,source,notes\nTest new primer,0,100,1 gal,250,sq ft,https://example.com/tds,Test note\n";
  const res = await ctx.app.request("/price-book/import", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ csv }) });
  assert.equal(res.status, 200);
  const created = (await loadBook(ctx, owner.token)).items.find((row) => row.name === "Test new primer")!;
  assert.deepEqual([created.unitSize, created.coverage, created.costPerCoverage, created.sourceUrl], ["1 gal", 250, 0.4, "https://example.com/tds"]);

  // updating price only must leave a linear-ft coverage unit alone
  await ctx.app.request("/price-book/import", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ csv: "item,price\n\"Fix B, 5 gal\",500\n" }) });
  const bad = await ctx.app.request("/price-book/import", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ csv: "item,price,coverage\nX,1,abc\n" }) });
  assert.equal(bad.status, 400);
  const fixB = (await loadBook(ctx, owner.token)).items.find((row) => row.name === "Fix B, 5 gal")!;
  assert.equal(fixB.coverageUnit, "linear ft");
  assert.equal(fixB.coverage, 1540);
  assert.equal(fixB.unitPrice, 500);
});

test("demo flake service offers every ArmorCoat stock color from the ordering site", () => {
  const flake = DEMO_PRICE_BOOK.find((item) => item.kind === "service" && item.category === "flake");
  assert.ok(flake);
  assert.deepEqual(flake.options, [...ARMORCOAT_FLAKE_COLORS]);
  assert.equal(flake.options?.length, 32);
  assert.ok((flake.options as string[] | undefined)?.includes("Nightfall"));
  assert.ok((flake.options as string[] | undefined)?.includes("Madras Without White"));
  assert.ok(!(flake.options as string[] | undefined)?.includes("Gravel"));
  assert.ok(!(flake.options as string[] | undefined)?.includes("Saddle Tan"));
});
