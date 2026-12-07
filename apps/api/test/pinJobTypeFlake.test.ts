import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../src/db";
import { auth, createContext, login } from "./helpers";

type Est = { id: string; publicToken: string; pin: { lat: number; lng: number; status: string } | null; jobTypes: string[]; jobTypeOther: string | null; jobTypeLabel: string; options: { id: string; lines: { color: string | null }[] }[] };

async function make(extra: Record<string, unknown> = {}) {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "ZZ", lastName: "Test (delete)", phone: "850-555-0199", address1: "3128 Bay St", city: "Gulf Breeze", state: "FL", postalCode: "32563", ...extra }),
  });
  assert.equal(created.status, 201);
  return { ctx, dawn, estimate: ((await created.json()) as { estimate: Est }).estimate };
}
const patch = (ctx: Awaited<ReturnType<typeof make>>["ctx"], token: string, id: string, body: unknown) => ctx.app.request(`/estimates/${id}`, { method: "PATCH", headers: auth(token), body: JSON.stringify(body) });

test("satellite pin: empty until confirmed, saved per estimate, moved vs confirmed, bad pins rejected, can be cleared", async () => {
  const { ctx, dawn, estimate } = await make();
  assert.equal(estimate.pin, null);
  const get0 = (await (await ctx.app.request(`/estimates/${estimate.id}/pin`, { headers: auth(dawn.token) })).json()) as { pin: unknown };
  assert.equal(get0.pin, null);
  const confirmed = await ctx.app.request(`/estimates/${estimate.id}/pin`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ lat: 30.374573, lng: -87.09337 }) });
  assert.equal(confirmed.status, 200);
  const c1 = (await confirmed.json()) as { pin: { lat: number; lng: number; status: string } };
  assert.equal(c1.pin.status, "confirmed");
  const moved = (await (await ctx.app.request(`/estimates/${estimate.id}/pin`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ lat: 30.3751, lng: -87.0938, moved: true }) })).json()) as { pin: { status: string; lat: number } };
  assert.equal(moved.pin.status, "moved");
  assert.equal(moved.pin.lat, 30.3751);
  // The estimate itself carries the pin; the customer page and PDF never do.
  const full = (await (await ctx.app.request(`/estimates/${estimate.id}`, { headers: auth(dawn.token) })).json()) as { estimate: Est };
  assert.equal(full.estimate.pin?.status, "moved");
  const pub = JSON.stringify(await (await ctx.app.request(`/public/estimates/${full.estimate.publicToken}`)).json());
  assert.ok(!/pin|30\.3751/.test(pub));
  for (const bad of [{ lat: 0, lng: 0 }, { lat: "x", lng: -87 }, { lat: 30.4, lng: 10 }, {}]) {
    const r = await ctx.app.request(`/estimates/${estimate.id}/pin`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify(bad) });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  const cleared = (await (await ctx.app.request(`/estimates/${estimate.id}/pin`, { method: "DELETE", headers: auth(dawn.token) })).json()) as { pin: unknown };
  assert.equal(cleared.pin, null);
  // Needs sign-in.
  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/pin`)).status, 401);
});

test("job types: pick several at set-up, Misc / Other keeps its text, shown on the customer page, PDF and JSON, never lost on edit", async () => {
  const { ctx, dawn, estimate } = await make({ jobTypes: ["garage", "patio", "bogus"] });
  assert.deepEqual(estimate.jobTypes, ["garage", "patio"]);
  assert.equal(estimate.jobTypeLabel, "Garage, Patio");
  const optionId = estimate.options[0].id;
  const edited = await patch(ctx, dawn.token, estimate.id, { optionId, jobTypes: ["garage", "pool_deck", "misc"], jobTypeOther: "  Basement floor ", lines: [{ kind: "service", name: "Full-broadcast flake system", qty: 480, unit: "sq ft", unitPrice: 6.5, unitCost: 2.38 }] });
  assert.equal(edited.status, 200);
  const e1 = ((await edited.json()) as { estimate: Est }).estimate;
  assert.deepEqual(e1.jobTypes, ["garage", "pool_deck", "misc"]);
  assert.equal(e1.jobTypeOther, "Basement floor");
  assert.equal(e1.jobTypeLabel, "Garage, Pool deck, Misc / Other: Basement floor");
  // An edit that doesn't mention job types keeps them.
  const again = ((await (await patch(ctx, dawn.token, estimate.id, { summary: "Two bays and a pool deck." })).json()) as { estimate: Est }).estimate;
  assert.equal(again.jobTypeLabel, "Garage, Pool deck, Misc / Other: Basement floor");
  // Customer JSON, page and PDF show it; no cost or profit.
  const token = e1.publicToken;
  const pub = (await (await ctx.app.request(`/public/estimates/${token}`)).json()) as { estimate: { jobTypeLabel: string } };
  assert.equal(pub.estimate.jobTypeLabel, "Garage, Pool deck, Misc / Other: Basement floor");
  const html = await (await ctx.app.request(`/public/estimates/${token}/page`)).text();
  assert.match(html, /Project type/);
  assert.match(html, /Garage, Pool deck, Misc \/ Other: Basement floor/);
  assert.ok(!/2\.38|profit/i.test(html));
  const pdf = Buffer.from(await (await ctx.app.request(`/public/estimates/${token}/document.pdf`)).arrayBuffer()).toString("latin1");
  assert.match(pdf, /PROJECT TYPE/);
  assert.match(pdf, /Garage, Pool deck, Misc/);
  // Dropping Misc clears the Other text; clearing all types empties the label.
  const dropped = ((await (await patch(ctx, dawn.token, estimate.id, { jobTypes: ["garage"] })).json()) as { estimate: Est }).estimate;
  assert.equal(dropped.jobTypeOther, null);
  const none = ((await (await patch(ctx, dawn.token, estimate.id, { jobTypes: [] })).json()) as { estimate: Est }).estimate;
  assert.equal(none.jobTypeLabel, "");
  const htmlNone = await (await ctx.app.request(`/public/estimates/${token}/page`)).text();
  assert.ok(!/Project type/.test(htmlNone));
  // Other text without Misc is ignored; a non-list is rejected.
  const stray = ((await (await patch(ctx, dawn.token, estimate.id, { jobTypeOther: "ignored" })).json()) as { estimate: Est }).estimate;
  assert.equal(stray.jobTypeOther, null);
  assert.equal((await patch(ctx, dawn.token, estimate.id, { jobTypes: 5 })).status, 400);
});

test("Other (special flake): the custom color name is saved on the line (longer than 40 chars) and shows on the customer page and PDF", async () => {
  const { ctx, dawn, estimate } = await make();
  const optionId = estimate.options[0].id;
  const color = "Other (special flake): Midnight Gold with silver accents (customer supplied)";
  assert.ok(color.length > 40 && color.length <= 100);
  const saved = await patch(ctx, dawn.token, estimate.id, { optionId, lines: [{ kind: "service", name: "Full-broadcast flake system", color, qty: 480, unit: "sq ft", unitPrice: 6.5, unitCost: 2.38 }] });
  assert.equal(saved.status, 200);
  const e = ((await saved.json()) as { estimate: Est }).estimate;
  assert.equal(e.options[0].lines[0].color, color);
  const html = await (await ctx.app.request(`/public/estimates/${e.publicToken}/page`)).text();
  assert.match(html, /Other \(special flake\): Midnight Gold with silver accents/);
  const pdf = Buffer.from(await (await ctx.app.request(`/public/estimates/${e.publicToken}/document.pdf`)).arrayBuffer()).toString("latin1");
  assert.match(pdf, /Midnight Gold/);
});

test("migrate clears unverified Photon address lookups once and keeps verified ones afterward", () => {
  const ctx = createContext();
  const db = ctx.db;
  db.prepare(`INSERT OR REPLACE INTO geocodes (query, lat, lng, source, created_at) VALUES ('locate:3128 bay st, gulf breeze, fl 32563', 30.377, -87.094, 'photon:address', 'x')`).run();
  db.prepare(`DELETE FROM geocodes WHERE query = 'locate:__street_match_v2'`).run();
  migrate(db);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM geocodes WHERE query = 'locate:3128 bay st, gulf breeze, fl 32563'`).get() as { n: number }).n, 0);
  db.prepare(`INSERT OR REPLACE INTO geocodes (query, lat, lng, source, created_at) VALUES ('locate:1 verified st, gulf breeze, fl', 30.3, -87.1, 'photon:address', 'x')`).run();
  migrate(db);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM geocodes WHERE query = 'locate:1 verified st, gulf breeze, fl'`).get() as { n: number }).n, 1);
});
