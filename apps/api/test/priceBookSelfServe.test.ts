import assert from "node:assert/strict";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Item = { id: string; name: string; kind: string; category: string; unit: string; unitPrice: number; unitCost?: number; options: string[]; archived: boolean };
type Book = { items: Item[]; canSeeCosts: boolean; canManage: boolean };

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function book(ctx: ReturnType<typeof createContext>, token: string, archived = true) {
  return json<Book>(await ctx.app.request(`/price-book${archived ? "?archived=1" : ""}`, { headers: auth(token) }));
}

function post(ctx: ReturnType<typeof createContext>, token: string, path: string, body: unknown) {
  return ctx.app.request(path, { method: "POST", headers: auth(token), body: JSON.stringify(body) });
}

const FILE = [
  "item,description,unit,price,cost,category,type,color",
  "Test metallic epoxy,Made-up metallic system,sq ft,9.25,3.10,Metallic,service,Pearl; Bronze",
  "Test pigment pack,Made-up pigment,each,45,18,Metallic,material,",
  "Test stair nosing,Made-up stairs,linear ft,12,4.5,Stairs,service,",
].join("\n");

test("self-serve: an owner imports price AND cost with category/type, previews first, and exports it back", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");

  const before = (await book(ctx, owner.token)).items.length;
  const preview = await json<{ dryRun: boolean; created: number; updated: number }>(await post(ctx, owner.token, "/price-book/import", { filename: "book.csv", csv: FILE, dryRun: true }));
  assert.equal(preview.dryRun, true);
  assert.equal(preview.created, 3);
  assert.equal((await book(ctx, owner.token)).items.length, before, "preview wrote nothing");

  const done = await json<{ imported: number; created: number; updated: number; costsUpdated: number; costIgnored: boolean }>(await post(ctx, owner.token, "/price-book/import", { filename: "book.csv", csv: FILE }));
  assert.deepEqual([done.imported, done.created, done.updated, done.costsUpdated, done.costIgnored], [3, 3, 0, 3, false]);
  const after = await book(ctx, owner.token);
  const metallic = after.items.find((row) => row.name === "Test metallic epoxy")!;
  assert.equal(metallic.unitCost, 3.1);
  assert.equal(metallic.unitPrice, 9.25);
  assert.equal(metallic.category, "metallic");
  assert.equal(metallic.kind, "service");
  assert.deepEqual(metallic.options, ["Pearl", "Bronze"]);
  const pigment = after.items.find((row) => row.name === "Test pigment pack")!;
  assert.equal(pigment.kind, "material");
  assert.equal(pigment.unitCost, 18);

  // Re-importing updates in place (no duplicates).
  const again = await json<{ created: number; updated: number }>(await post(ctx, owner.token, "/price-book/import", { filename: "book.csv", csv: FILE.replace("9.25", "9.75") }));
  assert.deepEqual([again.created, again.updated], [0, 3]);
  const finalBook = await book(ctx, owner.token);
  assert.equal(finalBook.items.filter((row) => row.name === "Test metallic epoxy").length, 1);
  assert.equal(finalBook.items.find((row) => row.name === "Test metallic epoxy")?.unitPrice, 9.75);

  // A cost-only file updates costs and leaves prices alone.
  await post(ctx, owner.token, "/price-book/import", { filename: "costs.csv", csv: "item,cost\nTest metallic epoxy,3.40\n" });
  const costOnly = (await book(ctx, owner.token)).items.find((row) => row.name === "Test metallic epoxy")!;
  assert.equal(costOnly.unitCost, 3.4);
  assert.equal(costOnly.unitPrice, 9.75);

  // Export is import-compatible and has the cost column for the owner.
  const exported = await ctx.app.request("/price-book/export.csv", { headers: auth(owner.token) });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-type") ?? "", /text\/csv/);
  const csv = await exported.text();
  assert.match(csv.split("\n")[0]!, /^item,description,unit,price,cost,category,type,color,unit size,coverage,coverage unit,cost per coverage unit,source,notes$/);
  assert.ok(csv.includes("Test metallic epoxy"));
  assert.ok(csv.includes("Pearl; Bronze"));
  const roundTrip = await json<{ created: number; updated: number }>(await post(ctx, owner.token, "/price-book/import", { filename: "price-book.csv", csv }));
  assert.equal(roundTrip.created, 0, "an exported file imports back with no duplicates");
});

test("self-serve: export guards spreadsheet formulas and bad files are refused", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  await post(ctx, owner.token, "/price-book/items", { name: "=HYPERLINK(\"http://x\")", unitPrice: 1 });
  const csv = await (await ctx.app.request("/price-book/export.csv", { headers: auth(owner.token) })).text();
  assert.ok(csv.includes("\"'=HYPERLINK"), "formula-looking names are neutralized in the export");
  assert.equal((await post(ctx, owner.token, "/price-book/import", { csv: "item,description\nX,Y\n" })).status, 400);
  assert.equal((await post(ctx, owner.token, "/price-book/import", { csv: "item,price\nX,abc\n" })).status, 400);
  assert.equal((await post(ctx, owner.token, "/price-book/import", { csv: "item,price\nX,-5\n" })).status, 400);
  assert.equal((await post(ctx, owner.token, "/price-book/import", { csv: "" })).status, 400);
});

test("self-serve: a dispatcher without see_margins can import prices but never reads or writes cost", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const seeded = (await book(ctx, dawn.token)).items.find((row) => row.kind === "service")!;
  const costOf = (name: string) => (ctx.db.prepare(`SELECT unit_cost FROM price_book_items WHERE name = ? AND company_id = (SELECT company_id FROM users WHERE id = ?)`).get(name, dawn.user.id) as { unit_cost: number }).unit_cost;
  const seededCost = costOf(seeded.name);
  assert.ok(seededCost > 0);

  const file = `item,price,cost\n${seeded.name},12.5,99\nTest dispatcher item,5,77\n`;
  const result = await json<{ updated: number; created: number; costsUpdated: number; costIgnored: boolean }>(await post(ctx, dawn.token, "/price-book/import", { filename: "b.csv", csv: file }));
  assert.equal(result.costIgnored, true);
  assert.equal(result.costsUpdated, 0);
  assert.deepEqual([result.updated, result.created], [1, 1]);
  assert.equal(costOf(seeded.name), seededCost, "existing cost untouched");
  assert.equal(costOf("Test dispatcher item"), 0, "new items get no cost from a role that can't see costs");
  const dawnBook = await book(ctx, dawn.token);
  assert.equal(JSON.stringify(dawnBook).includes("unitCost"), false);
  assert.equal(dawnBook.items.find((row) => row.name === seeded.name)?.unitPrice, 12.5);

  const exported = await (await ctx.app.request("/price-book/export.csv", { headers: auth(dawn.token) })).text();
  assert.equal(exported.split("\n")[0], "item,description,unit,price,category,type,color,unit size,coverage,coverage unit");
  assert.equal(exported.includes("99"), false);
});

test("self-serve: crew can't import, export, bulk-edit or delete price book items", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, "lukekeenum@gmail.com");
  const target = (await book(ctx, dawn.token)).items[0]!;
  assert.equal((await post(ctx, crew.token, "/price-book/import", { filename: "a.csv", csv: FILE })).status, 403);
  assert.equal((await ctx.app.request("/price-book/export.csv", { headers: auth(crew.token) })).status, 403);
  assert.equal((await post(ctx, crew.token, "/price-book/bulk", { ids: [target.id], action: "archive" })).status, 403);
  assert.equal((await ctx.app.request(`/price-book/items/${target.id}`, { method: "DELETE", headers: auth(crew.token) })).status, 403);
  assert.equal((await ctx.app.request(`/price-book/items/${target.id}`, { method: "PATCH", headers: auth(crew.token), body: JSON.stringify({ unitPrice: 1 }) })).status, 403);
  const crewBook = await book(ctx, crew.token);
  assert.equal(crewBook.canManage, false);
  assert.equal(JSON.stringify(crewBook).includes("unitCost"), false);
});

test("self-serve: bulk archive/restore, delete to Recently deleted, and restore", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  await post(ctx, owner.token, "/price-book/import", { filename: "a.csv", csv: FILE });
  const items = (await book(ctx, owner.token)).items.filter((row) => row.name.startsWith("Test "));
  const ids = items.map((row) => row.id);
  const archived = await json<{ changed: number }>(await post(ctx, owner.token, "/price-book/bulk", { ids, action: "archive" }));
  assert.equal(archived.changed, 3);
  assert.equal((await book(ctx, owner.token, false)).items.some((row) => row.name.startsWith("Test ")), false);
  assert.equal((await book(ctx, owner.token)).items.filter((row) => row.name.startsWith("Test ") && row.archived).length, 3);
  await post(ctx, owner.token, "/price-book/bulk", { ids, action: "restore" });
  assert.equal((await book(ctx, owner.token, false)).items.filter((row) => row.name.startsWith("Test ")).length, 3);
  assert.equal((await post(ctx, owner.token, "/price-book/bulk", { ids, action: "explode" })).status, 400);
  assert.equal((await post(ctx, owner.token, "/price-book/bulk", { ids: [], action: "archive" })).status, 400);

  const deleted = await ctx.app.request(`/price-book/items/${ids[0]}`, { method: "DELETE", headers: auth(owner.token) });
  assert.equal(deleted.status, 200);
  assert.equal((await book(ctx, owner.token)).items.some((row) => row.id === ids[0]), false);
  const trash = await json<{ items: { id: string; kind: string }[] }>(await ctx.app.request("/trash", { headers: auth(owner.token) }));
  const entry = trash.items.find((row) => row.kind === "price_book_item");
  assert.ok(entry, "deleted item is in Recently deleted");
  assert.equal((await ctx.app.request(`/trash/${entry!.id}/restore`, { method: "POST", headers: auth(owner.token) })).status, 200);
  assert.equal((await book(ctx, owner.token)).items.some((row) => row.id === ids[0]), true);
});

test("cross-company isolation: price book list, edit, delete, bulk, reorder, import, export and estimate lines", async () => {
  const ctx = createContext();
  const a = await login(ctx.app, "owner@samplecoatings.example");
  const b = await login(ctx.app, "owner@demofloors.example");
  await post(ctx, a.token, "/price-book/import", { filename: "a.csv", csv: FILE });
  const aItem = (await book(ctx, a.token)).items.find((row) => row.name === "Test metallic epoxy")!;
  const aId = aItem.id;

  // B never sees A's rows, in the list or in the export.
  const bBook = await book(ctx, b.token);
  assert.equal(bBook.items.some((row) => row.name.startsWith("Test ")), false);
  const bCsv = await (await ctx.app.request("/price-book/export.csv", { headers: auth(b.token) })).text();
  assert.equal(bCsv.includes("Test metallic epoxy"), false);

  // B can't change A's rows in any way.
  assert.equal((await ctx.app.request(`/price-book/items/${aId}`, { method: "PATCH", headers: auth(b.token), body: JSON.stringify({ unitPrice: 1, unitCost: 1, archived: true }) })).status, 404);
  assert.equal((await ctx.app.request(`/price-book/items/${aId}`, { method: "DELETE", headers: auth(b.token) })).status, 404);
  assert.equal((await post(ctx, b.token, "/price-book/bulk", { ids: [aId], action: "archive" })).status, 404);
  assert.equal((await post(ctx, b.token, "/price-book/reorder", { ids: [aId] })).status, 404);

  // B importing the same item names makes B's own rows and leaves A's untouched.
  const bImport = await json<{ created: number; updated: number }>(await post(ctx, b.token, "/price-book/import", { filename: "b.csv", csv: FILE.replaceAll("9.25", "1.11").replaceAll("3.10", "0.55") }));
  assert.deepEqual([bImport.created, bImport.updated], [3, 0]);
  const aAfter = (await book(ctx, a.token)).items.find((row) => row.id === aId)!;
  assert.equal(aAfter.unitPrice, 9.25);
  assert.equal(aAfter.unitCost, 3.1);
  assert.equal(aAfter.archived, false);
  const rows = ctx.db.prepare(`SELECT company_id, COUNT(*) AS n FROM price_book_items WHERE name = 'Test metallic epoxy' GROUP BY company_id`).all() as { company_id: string; n: number }[];
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.n === 1));

  // An estimate line can't pick up another company's price book item (cost/unit come only from the caller's own book).
  const bEstimate = ctx.db.prepare(`SELECT e.id, o.id AS option_id FROM estimates e JOIN estimate_options o ON o.estimate_id = e.id WHERE e.company_id = (SELECT company_id FROM users WHERE email = 'owner@demofloors.example' LIMIT 1) LIMIT 1`).get() as { id: string; option_id: string } | undefined;
  assert.ok(bEstimate, "demo company B has an estimate to edit");
  {
    const saved = await json<{ estimate: { options: { lines: { name: string; unitCost: number; unit: string | null }[] }[] } }>(
      await ctx.app.request(`/estimates/${bEstimate.id}`, {
        method: "PATCH",
        headers: auth(b.token),
        body: JSON.stringify({ optionId: bEstimate.option_id, lines: [{ kind: "service", itemId: aId, name: "Borrowed", qty: 10, unitPrice: 5 }] }),
      }),
    );
    const line = saved.estimate.options[0]!.lines.find((row) => row.name === "Borrowed")!;
    assert.equal(line.unitCost, 0, "other company's cost is never copied");
  }
});

test("estimates pull the caller's own book, and cost from the book never reaches the customer page", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const created = await json<{ item: Item }>(await post(ctx, owner.token, "/price-book/items", { kind: "service", category: "metallic", name: "Test priced coat", unit: "sq ft", unitPrice: 8, unitCost: 3.33 }));
  const est = await json<{ estimate: { options: { id: string; lines: { name: string }[] }[] } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }));
  const option = est.estimate.options[0]!;
  const saved = await json<{ estimate: { cost: number; options: { lines: { name: string; unitCost: number }[] }[] } }>(
    await ctx.app.request("/estimates/est_casey", {
      method: "PATCH",
      headers: auth(owner.token),
      body: JSON.stringify({ optionId: option.id, lines: [{ kind: "service", itemId: created.item.id, name: "Test priced coat", qty: 100, unitPrice: 9 }] }),
    }),
  );
  assert.equal(saved.estimate.options[0]!.lines[0]!.unitCost, 3.33, "internal cost came from the company's own book");
  const publicBody = await (await ctx.app.request("/public/estimates/pubcaseysample")).text();
  assert.equal(publicBody.includes("3.33"), false);
  assert.equal(/unitCost|unit_cost|"cost"|"profit"/.test(publicBody), false);
  const page = await (await ctx.app.request("/public/estimates/pubcaseysample/page")).text();
  assert.equal(page.includes("3.33"), false);
});
