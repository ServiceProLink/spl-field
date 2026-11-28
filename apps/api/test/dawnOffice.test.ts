import assert from "node:assert/strict";
import test from "node:test";
import { SAMPLE_PRICE_BOOK_CSV } from "../src/services/priceBookImport";
import { auth, createContext, login } from "./helpers";

test("address suggestions include the sample Jubilee street without a maps key", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const response = await ctx.app.request("/geocode/suggest?q=Jubilee", { headers: auth(dawn.token) });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { suggestions: { address1: string; city: string; state: string; postalCode: string }[] };
  const match = body.suggestions.find((item) => item.address1.includes("Jubilee"));
  assert.ok(match);
  assert.equal(match?.city, "Gulf Breeze");
  assert.equal(match?.state, "FL");
  assert.equal(match?.postalCode, "32563");
});

test("a CSV price book import is pickable, including an optional color", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const imported = await ctx.app.request("/price-book/import", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ filename: "sample.csv", csv: SAMPLE_PRICE_BOOK_CSV }),
  });
  assert.equal(imported.status, 200);
  const body = (await imported.json()) as { imported: number; book: { services: { name: string; unitPrice: number; options: string[]; description: string | null }[] } };
  assert.equal(body.imported, 4);
  const flake = body.book.services.find((item) => item.name === "Sample garage flake");
  assert.equal(flake?.unitPrice, 6.5);
  assert.deepEqual(flake?.options, ["Domino"]);
  assert.match(flake?.description ?? "", /Made-up/);
});

test("estimate lines keep a color and description, and copy to job creates the job with those lines", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Riley", lastName: "Sample", address1: "120 Shoreline Dr", city: "Gulf Breeze", state: "FL", postalCode: "32563" }),
  });
  assert.equal(created.status, 201);
  const estimate = (await created.json()) as { estimate: { id: string; options: { id: string }[] } };
  const optionId = estimate.estimate.options[0].id;
  const saved = await ctx.app.request(`/estimates/${estimate.estimate.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({
      optionId,
      lines: [{ kind: "service", name: "Sample garage flake", description: "Broadcast flake", color: "Domino", qty: 400, unitPrice: 6.5, unit: "sq ft" }],
    }),
  });
  assert.equal(saved.status, 200);
  const lined = (await saved.json()) as { estimate: { options: { lines: { description: string | null; color: string | null }[] }[] } };
  assert.equal(lined.estimate.options[0].lines[0].color, "Domino");
  assert.equal(lined.estimate.options[0].lines[0].description, "Broadcast flake");

  const scheduled = await ctx.app.request(`/estimates/${estimate.estimate.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ status: "scheduled", scheduledStart: "2026-12-02T15:00:00.000Z", scheduledEnd: "2026-12-02T16:00:00.000Z" }),
  });
  assert.equal(scheduled.status, 200);
  const visit = (await scheduled.json()) as { estimate: { status: string; scheduledStart: string | null } };
  assert.equal(visit.estimate.status, "scheduled");
  assert.equal(visit.estimate.scheduledStart, "2026-12-02T15:00:00.000Z");

  const copied = await ctx.app.request(`/estimates/${estimate.estimate.id}/copy`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(copied.status, 200);
  const jobBody = (await copied.json()) as { jobId: string };
  assert.ok(jobBody.jobId);
  const job = await ctx.app.request(`/jobs/${jobBody.jobId}`, { headers: auth(dawn.token) });
  const detail = (await job.json()) as { job: { postalCode: string | null; lines: { name: string; color: string | null; description: string | null }[] } };
  assert.equal(detail.job.postalCode, "32563");
  assert.equal(detail.job.lines[0].name, "Sample garage flake");
  assert.equal(detail.job.lines[0].color, "Domino");
});

test("a calendar return visit books an existing customer without a second customer row", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const before = await ctx.app.request("/customers?q=Riley", { headers: auth(dawn.token) });
  const customers = (await before.json()) as { customers: { id: string; firstName: string }[] };
  const riley = customers.customers.find((item) => item.firstName === "Riley");
  assert.ok(riley);
  const countBefore = customers.customers.length;
  const booked = await ctx.app.request("/jobs", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({
      customerId: riley?.id,
      title: "Return visit · Riley Sample",
      workType: "repair",
      scheduledStart: "2026-12-03T15:00:00.000Z",
      scheduledEnd: "2026-12-03T16:00:00.000Z",
    }),
  });
  assert.equal(booked.status, 201);
  const job = (await booked.json()) as { job: { id: string; title: string; customer: { id: string }; scheduledStart: string | null } };
  assert.equal(job.job.customer.id, riley?.id);
  assert.equal(job.job.scheduledStart, "2026-12-03T15:00:00.000Z");
  const after = await ctx.app.request("/customers?q=Riley", { headers: auth(dawn.token) });
  const again = (await after.json()) as { customers: unknown[] };
  assert.equal(again.customers.length, countBefore);

  const lines = await ctx.app.request(`/jobs/${job.job.id}/lines`, {
    method: "PUT",
    headers: auth(dawn.token),
    body: JSON.stringify({ lines: [{ name: "Sample touch-up", description: "Made-up fix", color: "Tan", qty: 1, unitPrice: 180, unit: "each" }] }),
  });
  assert.equal(lines.status, 200);
  const saved = (await lines.json()) as { lines: { name: string; color: string | null; description: string | null }[] };
  assert.equal(saved.lines[0].name, "Sample touch-up");
  assert.equal(saved.lines[0].color, "Tan");
  assert.equal(saved.lines[0].description, "Made-up fix");
});
