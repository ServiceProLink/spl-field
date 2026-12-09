import assert from "node:assert/strict";
import test from "node:test";
import { id, one, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

// Dec 9, 2026: a job created from the schedule with price-book items (Gayle Burton FT-1231 case).
// The job keeps its line items and total, the invoice copies those lines (not the customer name at $0),
// and Job costs shows expected materials from the price book's unit cost.
const DAWN = "dmenke2222@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;

test("schedule job with price-book lines: job total, invoice lines, expected costs", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  let flake = one<{ id: string; name: string; unit: string; unit_price: number; unit_cost: number }>(
    ctx.db,
    `SELECT id, name, unit, unit_price, unit_cost FROM price_book_items WHERE name LIKE '%flake system%' AND kind = 'service' LIMIT 1`,
  );
  if (!flake) {
    const company = one<{ company_id: string }>(ctx.db, `SELECT company_id FROM users WHERE email = ?`, DAWN)!;
    run(ctx.db, `INSERT INTO price_book_items (id, company_id, kind, category, name, unit, unit_price, unit_cost, position, archived, created_at, updated_at) VALUES (?, ?, 'service', 'flake', 'Full-broadcast flake system', 'sq ft', 6.5, 2.3791, 1, 0, ?, ?)`,
      id("pbi"), company.company_id, new Date().toISOString(), new Date().toISOString());
    flake = one(ctx.db, `SELECT id, name, unit, unit_price, unit_cost FROM price_book_items WHERE name = 'Full-broadcast flake system' LIMIT 1`);
  }
  assert.ok(flake, "price book has the flake system");

  const created = await ctx.app.request("/jobs", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Gayle", lastName: "Burton", scheduledStart: "2026-12-10T16:00:00.000Z", scheduledEnd: "2026-12-10T18:00:00.000Z" }),
  });
  assert.equal(created.status, 201);
  const job = (await body<{ job: { id: string; title: string } }>(created)).job;

  const saved = await ctx.app.request(`/jobs/${job.id}/lines`, {
    method: "PUT",
    headers: auth(dawn.token),
    body: JSON.stringify({ lines: [{ itemId: flake!.id, name: flake!.name, kind: "service", unit: flake!.unit, qty: 50, unitPrice: flake!.unit_price }] }),
  });
  assert.equal(saved.status, 200);
  const lines = (await body<{ lines: { name: string; qty: number; unitPrice: number }[] }>(saved)).lines;
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.qty, 50);
  const expectedTotal = Math.round(50 * flake!.unit_price * 100) / 100;
  const jobRow = one<{ monetary_value: number | null }>(ctx.db, `SELECT monetary_value FROM jobs WHERE id = ?`, job.id);
  assert.equal(jobRow?.monetary_value, expectedTotal, "job value follows its line items");

  const invoice = (await body<{ invoice: { total: number; lines: { name: string; qty: number; unit: string | null; unitPrice: number }[] } }>(
    await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }),
  )).invoice;
  assert.equal(invoice.lines.length, 1);
  assert.equal(invoice.lines[0]!.name, flake!.name, "invoice line is the price-book item, not the customer name");
  assert.notEqual(invoice.lines[0]!.name, "Gayle Burton");
  assert.equal(invoice.lines[0]!.qty, 50);
  assert.equal(invoice.lines[0]!.unit, flake!.unit);
  assert.equal(invoice.total, expectedTotal);

  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  const profit = await body<{ expected: { expectedMaterials: number; revenue: number; materials: { amount: number }[] } }>(await ctx.app.request(`/jobs/${job.id}/profit`, { headers: auth(owner.token) }));
  assert.equal(profit.expected.revenue, expectedTotal);
  assert.equal(profit.expected.expectedMaterials, Math.round(50 * flake!.unit_cost * 100) / 100);
});
