import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../src/db";
import { bearing, satelliteBox } from "../src/services/housePhoto";
import { placeKey, rememberPlacePoint, resolveHousePoint } from "../src/services/housePoint";
import { createContext } from "./helpers";

// "Wrong home" fix (Dec 8, 2026): the photo points at the picked place / pin, not a street-range guess.
test("placeKey: same house, different spelling; different house or ZIP, different key", () => {
  assert.equal(placeKey("3128 Bay St., Pensacola, FL 32503"), placeKey("3128 bay street, Pensacola FL 32503"));
  assert.notEqual(placeKey("3128 Bay St, Pensacola, FL 32503"), placeKey("3130 Bay St, Pensacola, FL 32503"));
  assert.notEqual(placeKey("3128 Bay St, Pensacola, FL 32503"), placeKey("3128 Bay St, Milton, FL 32570"));
  assert.equal(placeKey("Bay St, Pensacola"), null, "no house number: not a house");
});

test("resolveHousePoint: estimate pin, then the picked place's point; editing the address drops the old point", async () => {
  const ctx = createContext();
  const company = (ctx.db.prepare(`SELECT id FROM companies LIMIT 1`).get() as { id: string }).id;
  const estimate = (ctx.db.prepare(`SELECT id FROM estimates WHERE company_id = ? LIMIT 1`).get(company) as { id: string }).id;
  const address = "100 Sample Key Dr, Pensacola, FL 32507";
  rememberPlacePoint(ctx.db, "100 Sample Key Drive, Pensacola, FL 32507", 30.3501, -87.2702);
  const placed = await resolveHousePoint(ctx.db, { address, companyId: company });
  assert.deepEqual([placed?.source, placed?.lat, placed?.lng], ["place", 30.3501, -87.2702]);
  run(ctx.db, `UPDATE estimates SET pin_lat = 30.35, pin_lng = -87.27, pin_status = 'moved' WHERE id = ?`, estimate);
  assert.equal((await resolveHousePoint(ctx.db, { address, companyId: company, estimateId: estimate }))?.source, "pin");
  const edited = await resolveHousePoint(ctx.db, { address: "102 Sample Key Dr, Pensacola, FL 32507", companyId: company });
  assert.notEqual(edited?.source, "place", "a different house number never reuses the old point");
});

test("street view faces the house; satellite box is tight and centered", () => {
  assert.ok(Math.abs(bearing({ lat: 30, lng: -87 }, { lat: 30.001, lng: -87 }) - 0) < 1, "north");
  assert.ok(Math.abs(bearing({ lat: 30, lng: -87 }, { lat: 30, lng: -86.999 }) - 90) < 1, "east");
  const [w, s, e, n] = satelliteBox(30.35, -87.27).split(",").map(Number) as [number, number, number, number];
  assert.ok(Math.abs((w + e) / 2 + 87.27) < 1e-9 && Math.abs((s + n) / 2 - 30.35) < 1e-9, "centered on the house");
  assert.ok((n - s) * 111_000 < 70, "about 67 m tall");
});

test("Google text search for an address runs once, then the miss is reused", async () => {
  const before = process.env.GOOGLE_PLACES_API_KEY;
  process.env.GOOGLE_PLACES_API_KEY = "test-only-placeholder";
  try {
    const ctx = createContext();
    const company = (ctx.db.prepare(`SELECT id FROM companies LIMIT 1`).get() as { id: string }).id;
    const address = "9 Nowhere Lane, Jacksonville, FL 32250";
    let searches = 0;
    const fetchImpl = (async (url: string | URL) => {
      if (String(url).includes("searchText")) searches += 1;
      return new Response(JSON.stringify({ places: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    await resolveHousePoint(ctx.db, { address, companyId: company }, fetchImpl);
    await resolveHousePoint(ctx.db, { address, companyId: company }, fetchImpl);
    assert.equal(searches, 1);
    const saved = ctx.db.prepare(`SELECT source FROM geocodes WHERE query = ?`).get(placeKey(address)!) as { source: string };
    assert.equal(saved.source, "google:none");
  } finally {
    if (before === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = before;
  }
});
