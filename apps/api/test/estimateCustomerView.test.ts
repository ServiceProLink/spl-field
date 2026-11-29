import assert from "node:assert/strict";
import test from "node:test";
import { createContext, auth, login } from "./helpers";

const COST_KEYS = /^(unitCost|unit_cost|cost|profit|privateNotes|activity|leadSource|jobId)$/;
const COST_TEXT = /unit cost|total cost|profit\b|\$2\.10|\$840(?:\.00)?/i;

function assertNoInternalCosts(value: unknown, path = "root"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoInternalCosts(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      assert.equal(COST_KEYS.test(key), false, `customer payload leaked ${key} at ${path}`);
      assertNoInternalCosts(child, `${path}.${key}`);
    }
  }
}

test("the public estimate JSON, page, PDF, and send bodies never include unit cost or profit", async () => {
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");

  const internal = await ctx.app.request("/estimates/est_casey", { headers: auth(sample.token) });
  const owner = (await internal.json()) as { estimate: { cost: number; profit: number; privateNotes: string | null; options: { lines: { unitCost: number; qty: number; unitPrice: number }[] }[] } };
  assert.equal(internal.status, 200);
  assert.equal(owner.estimate.options[0]?.lines[0]?.unitCost, 2.1);
  assert.equal(owner.estimate.cost, 840);
  assert.equal(owner.estimate.profit, 1760);

  const publicJson = await ctx.app.request("/public/estimates/pubcaseysample");
  const body = (await publicJson.json()) as { estimate: Record<string, unknown> };
  assert.equal(publicJson.status, 200);
  assertNoInternalCosts(body);
  const encoded = JSON.stringify(body);
  assert.equal(COST_TEXT.test(encoded), false, encoded);
  assert.equal(encoded.includes("unitCost"), false);
  assert.equal(encoded.includes("privateNotes"), false);

  const page = await ctx.app.request("/public/estimates/pubcaseysample/page");
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /\$2,600\.00/);
  assert.equal(COST_TEXT.test(html), false, html);
  assert.equal(/unit cost|total cost|profit/i.test(html), false);

  const pdf = await ctx.app.request("/public/estimates/pubcaseysample/document.pdf");
  const pdfText = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
  assert.equal(pdf.status, 200);
  assert.match(pdfText, /2,600\.00/);
  assert.equal(COST_TEXT.test(pdfText), false);
  assert.equal(/unit cost|total cost|profit/i.test(pdfText), false);

  const sent = await ctx.app.request("/estimates/est_casey/send", {
    method: "POST",
    headers: auth(sample.token),
    body: JSON.stringify({ email: true, text: true }),
  });
  const sendBody = (await sent.json()) as { outbound: string; messages: { body: string; html: string | null }[] };
  assert.equal(sent.status, 200);
  assert.equal(sendBody.outbound, "blocked");
  for (const message of sendBody.messages) {
    assert.equal(COST_TEXT.test(message.body), false, message.body);
    if (message.html) assert.equal(COST_TEXT.test(message.html), false, message.html);
    // The email carries the terms link; the text has none (customers reach the terms through the estimate itself).
    if (/Reply STOP/.test(message.body)) assert.doesNotMatch(message.body, /terms/i, message.body);
    else assert.match(message.body, /\/public\/companies\/sample-coatings\/terms/);
  }
  const outbox = await ctx.app.request("/outbox", { headers: auth(sample.token) });
  const preview = (await outbox.json()) as { messages: { channel: string; html: string | null; body: string }[] };
  const email = preview.messages.find((item) => item.channel === "email");
  assert.match(email?.html ?? "", /Terms and Conditions/);
  assert.match(email?.html ?? "", /<img /);
  assert.equal(COST_TEXT.test(email?.html ?? ""), false);

  if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
  else process.env.GHL_ALLOW_OUTBOUND = previous;
});

test("an edited unit price is saved and shown on the customer estimate, without unit cost", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  const detail = await ctx.app.request("/estimates/est_casey", { headers: auth(sample.token) });
  const current = (await detail.json()) as { estimate: { options: { id: string; lines: { kind: string; name: string; qty: number; unitPrice: number; unitCost: number }[] }[] } };
  const option = current.estimate.options[0];
  const lines = option.lines.map((line, index) => (index === 0 ? { ...line, unitPrice: 7.25 } : line));
  const saved = await ctx.app.request("/estimates/est_casey", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ optionId: option.id, lines }),
  });
  const body = (await saved.json()) as { estimate: { total: number; options: { lines: { unitPrice: number; unitCost: number }[] }[] } };
  assert.equal(saved.status, 200);
  assert.equal(body.estimate.options[0]?.lines[0]?.unitPrice, 7.25);
  assert.equal(body.estimate.options[0]?.lines[0]?.unitCost, 2.1);
  assert.equal(body.estimate.total, 2900);

  const page = await ctx.app.request("/public/estimates/pubcaseysample/page");
  const html = await page.text();
  assert.match(html, /Price per sq ft/);
  assert.match(html, /\$7\.25/);
  assert.match(html, /\$2,900\.00/);
  assert.equal(/unit cost|total cost|profit|\$2\.10/i.test(html), false);
});
