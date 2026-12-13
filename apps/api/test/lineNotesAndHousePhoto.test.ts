import assert from "node:assert/strict";
import test from "node:test";
import { housePhotoAt, resetStreetViewDenial } from "../src/services/housePhoto";
import { renderEstimateDocument, type DocEstimate } from "../src/services/estimateDocument";

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]);
const imageResponse = () => new Response(new Uint8Array(jpeg), { status: 200, headers: { "content-type": "image/jpeg" } });

test("house photo: Street View when Google allows it", async () => {
  const before = { k: process.env.GOOGLE_PLACES_API_KEY, f: process.env.STREET_VIEW_ENABLED };
  process.env.GOOGLE_PLACES_API_KEY = "test-only-placeholder";
  delete process.env.STREET_VIEW_ENABLED;
  resetStreetViewDenial();
  try {
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      urls.push(href);
      if (href.includes("/streetview/metadata")) return new Response(JSON.stringify({ status: "OK" }));
      return imageResponse();
    }) as typeof fetch;
    const photo = await housePhotoAt(30.42, -87.21, fetchImpl);
    assert.equal(photo?.source, "streetview");
    const imageAt = urls.findIndex((u) => u.includes("/maps/api/streetview?"));
    const metaAt = urls.findIndex((u) => u.includes("/streetview/metadata"));
    assert.ok(metaAt >= 0 && imageAt > metaAt, "metadata is free and always runs before the static image");
  } finally {
    if (before.k === undefined) delete process.env.GOOGLE_PLACES_API_KEY; else process.env.GOOGLE_PLACES_API_KEY = before.k;
    if (before.f !== undefined) process.env.STREET_VIEW_ENABLED = before.f;
    resetStreetViewDenial();
  }
});

test("house photo: falls back to satellite when Street View is not enabled, and stops asking Google", async () => {
  const before = process.env.GOOGLE_PLACES_API_KEY;
  process.env.GOOGLE_PLACES_API_KEY = "test-only-placeholder";
  resetStreetViewDenial();
  try {
    let metadataCalls = 0;
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      if (href.includes("/streetview/metadata")) { metadataCalls += 1; return new Response(JSON.stringify({ status: "REQUEST_DENIED" })); }
      return imageResponse();
    }) as typeof fetch;
    const first = await housePhotoAt(30.42, -87.21, fetchImpl);
    const second = await housePhotoAt(30.43, -87.22, fetchImpl);
    assert.equal(first?.source, "satellite");
    assert.equal(second?.source, "satellite");
    assert.equal(metadataCalls, 1);
  } finally {
    if (before === undefined) delete process.env.GOOGLE_PLACES_API_KEY; else process.env.GOOGLE_PLACES_API_KEY = before;
    resetStreetViewDenial();
  }
});

test("house photo: no key means satellite only", async () => {
  const before = { a: process.env.GOOGLE_PLACES_API_KEY, b: process.env.GOOGLE_MAPS_API_KEY, c: process.env.GOOGLE_STREET_VIEW_API_KEY };
  delete process.env.GOOGLE_PLACES_API_KEY; delete process.env.GOOGLE_MAPS_API_KEY; delete process.env.GOOGLE_STREET_VIEW_API_KEY;
  resetStreetViewDenial();
  try {
    const seen: string[] = [];
    const photo = await housePhotoAt(30.42, -87.21, (async (url: string | URL) => { seen.push(String(url)); return imageResponse(); }) as typeof fetch);
    assert.equal(photo?.source, "satellite");
    assert.ok(seen.every((u) => !u.includes("googleapis.com")));
  } finally {
    if (before.a !== undefined) process.env.GOOGLE_PLACES_API_KEY = before.a;
    if (before.b !== undefined) process.env.GOOGLE_MAPS_API_KEY = before.b;
    if (before.c !== undefined) process.env.GOOGLE_STREET_VIEW_API_KEY = before.c;
  }
});

test("customer estimate shows line color and notes", () => {
  const estimate = {
    number: "E-1", status: "sent", expirationDate: null, summary: null, taxRate: 0, discountName: null, discountAmount: 0,
    customer: { firstName: "A", lastName: "B", address1: "1 Main", city: "Pensacola", state: "FL", postalCode: "32501" },
    options: [{ id: "o1", position: 1, name: "Option", description: null, subtotal: 100, lines: [{ id: "l1", name: "Garage floor", description: null, color: "Domino", notes: "Add extra clear coat at the door", unit: "sq ft", qty: 100, unitPrice: 1, total: 100 }] }],
    deposit: { amount: 0, paid: 0, balance: 0, status: "none" }, approval: null, decline: null,
  } as unknown as DocEstimate;
  const html = renderEstimateDocument({ name: "Fortress" } as never, estimate, { approveUrl: "x", termsUrl: "y", pdfUrl: "z", termsHref: "y" } as never, {});
  assert.match(html, /Color: <strong>Domino<\/strong>/);
  assert.match(html, /Notes: Add extra clear coat at the door/);
});

// ---- API round trip ----
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

test("line notes and color survive save, reload, the won-job copy and a job line edit", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const send = (method: string, path: string, body?: unknown) => ctx.app.request(path, { method, headers: auth(dawn.token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const created = JSON.parse(await (await send("POST", "/estimates", { firstName: "Notes", lastName: "Test", address1: "5 Test St", city: "Pensacola" })).text()).estimate;
  const saved = await send("PATCH", `/estimates/${created.id}`, { optionId: created.options[0].id, lines: [{ kind: "service", name: "Flake floor", color: "Domino", notes: "Keep the toolbox corner clear", qty: 500, unitPrice: 5 }] });
  assert.equal(saved.status, 200);
  const reloaded = JSON.parse(await (await send("GET", `/estimates/${created.id}`)).text()).estimate;
  assert.equal(reloaded.options[0].lines[0].notes, "Keep the toolbox corner clear");
  assert.equal(reloaded.options[0].lines[0].color, "Domino");

  const won = JSON.parse(await (await send("POST", `/estimates/${created.id}/won`)).text());
  const job = JSON.parse(await (await send("GET", `/jobs/${won.jobId}`)).text());
  const jobLines = (job.job ?? job).lines as { id: string; name: string; color?: string; notes?: string; qty: number; unitPrice: number }[];
  assert.equal(jobLines[0].notes, "Keep the toolbox corner clear");
  assert.equal(jobLines[0].color, "Domino");

  const edited = await send("PUT", `/jobs/${won.jobId}/lines`, { lines: [{ ...jobLines[0], qty: 520, unitPrice: 5.5, color: "Tidal Wave", notes: "Gate code 1234 at the side door" }] });
  assert.equal(edited.status, 200);
  const after = JSON.parse(await edited.text()).lines as { qty: number; unitPrice: number; color: string; notes: string }[];
  assert.equal(after[0].qty, 520);
  assert.equal(after[0].unitPrice, 5.5);
  assert.equal(after[0].color, "Tidal Wave");
  assert.equal(after[0].notes, "Gate code 1234 at the side door");
});

test("house photo route needs a signed-in user and an address", async () => {
  const ctx = createContext();
  assert.equal((await ctx.app.request("/geocode/house-photo?q=1+Main+St")).status, 401);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const empty = await ctx.app.request("/geocode/house-photo?q=", { headers: auth(dawn.token) });
  assert.ok(empty.status === 200 || empty.status === 400);
  if (empty.status === 200) assert.equal(JSON.parse(await empty.text()).found, false);
});

test("a property's Street View image is fetched once, and a miss never requests the static image", async () => {
  const { cachedHousePhoto } = await import("../src/services/housePhoto");
  const before = process.env.GOOGLE_PLACES_API_KEY;
  process.env.GOOGLE_PLACES_API_KEY = "test-only-placeholder";
  delete process.env.STREET_VIEW_ENABLED;
  resetStreetViewDenial();
  const ctx = createContext();
  try {
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      urls.push(href);
      if (href.includes("/streetview/metadata")) return new Response(JSON.stringify({ status: "OK", location: { lat: 30.42, lng: -87.22 } }));
      return imageResponse();
    }) as typeof fetch;
    const address = "18 Seagrape Lane, Jacksonville, FL 32250";
    const first = await cachedHousePhoto(ctx.db, address, 30.2864, -81.3934, fetchImpl);
    const second = await cachedHousePhoto(ctx.db, address, 30.2864, -81.3934, fetchImpl);
    assert.equal(first?.source, "streetview");
    assert.equal(second?.source, "streetview");
    assert.equal(urls.filter((href) => href.includes("streetview")).length, 2, "metadata plus one static image");
    urls.length = 0;
    const missFetch = (async (url: string | URL) => {
      const href = String(url);
      urls.push(href);
      if (href.includes("/streetview/metadata")) return new Response(JSON.stringify({ status: "ZERO_RESULTS" }));
      return imageResponse();
    }) as typeof fetch;
    const missed = await cachedHousePhoto(ctx.db, "77 Listing Street, Jacksonville, FL", 30.32, -81.65, missFetch);
    await cachedHousePhoto(ctx.db, "77 Listing Street, Jacksonville, FL", 30.32, -81.65, missFetch);
    assert.equal(missed?.source, "satellite");
    assert.equal(urls.filter((href) => href.includes("/maps/api/streetview?")).length, 0);
    assert.equal(urls.filter((href) => href.includes("/streetview/metadata")).length, 1);
  } finally {
    if (before === undefined) delete process.env.GOOGLE_PLACES_API_KEY; else process.env.GOOGLE_PLACES_API_KEY = before;
    resetStreetViewDenial();
  }
});
