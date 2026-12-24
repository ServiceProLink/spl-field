import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_WISETACK_PREQUAL_URL } from "@serviceprolink/shared";
import { one } from "../src/db";
import { auth, createContext, login } from "./helpers";

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

const FORTRESS = "dmenke2222@gmail.com";
const SAMPLE = "owner@samplecoatings.example";

test("Fortress is seeded with the Wisetack prequalification link and other companies stay blank", async () => {
  const ctx = createContext();
  const fortress = one<{ financing_enabled: number; financing_url: string | null; financing_min_amount: number; financing_provider: string }>(
    ctx.db,
    `SELECT financing_enabled, financing_url, financing_min_amount, financing_provider FROM companies WHERE id = 'co_fortress'`,
  )!;
  assert.equal(fortress.financing_enabled, 1);
  assert.equal(fortress.financing_url, FORTRESS_WISETACK_PREQUAL_URL);
  assert.equal(fortress.financing_min_amount, 500);
  assert.equal(fortress.financing_provider, "wisetack");

  const sample = one<{ financing_url: string | null }>(ctx.db, `SELECT financing_url FROM companies WHERE id = 'co_sample'`)!;
  assert.equal(sample.financing_url, null);

  const dawn = await login(ctx.app, FORTRESS);
  const settings = await json<{ company: { financingEnabled: boolean; financingUrl: string | null; financingMinAmount: number } }>(
    await ctx.app.request("/settings/company", { headers: auth(dawn.token) }),
  );
  assert.equal(settings.company.financingEnabled, true);
  assert.equal(settings.company.financingUrl, FORTRESS_WISETACK_PREQUAL_URL);
  assert.equal(settings.company.financingMinAmount, 500);
});

test("company financing settings persist and stay isolated between contractors", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, SAMPLE);
  const dawn = await login(ctx.app, FORTRESS);

  const saved = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({
      financingEnabled: true,
      financingProvider: "wisetack",
      financingUrl: "https://wisetack.example/sample-prequalify",
      financingMinAmount: 750,
      financingNote: "Ask the office if you have questions.",
    }),
  });
  assert.equal(saved.status, 200);
  const sampleSettings = await json<{ company: { financingUrl: string | null; financingMinAmount: number; financingNote: string | null } }>(saved);
  assert.equal(sampleSettings.company.financingUrl, "https://wisetack.example/sample-prequalify");
  assert.equal(sampleSettings.company.financingMinAmount, 750);
  assert.equal(sampleSettings.company.financingNote, "Ask the office if you have questions.");

  const fortressSettings = await json<{ company: { financingUrl: string | null; financingMinAmount: number } }>(
    await ctx.app.request("/settings/company", { headers: auth(dawn.token) }),
  );
  assert.equal(fortressSettings.company.financingUrl, FORTRESS_WISETACK_PREQUAL_URL);
  assert.equal(fortressSettings.company.financingMinAmount, 500);

  const bad = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ financingUrl: "http://insecure.example/apply" }),
  });
  assert.equal(bad.status, 400);
});

test("a company without a financing URL shows no financing on the estimate, page, email, or text", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, SAMPLE);
  const created = await json<{ estimate: { id: string; publicToken: string; options: { id: string }[] } }>(
    await ctx.app.request("/estimates", {
      method: "POST",
      headers: auth(owner.token),
      body: JSON.stringify({ firstName: "Casey", lastName: "NoFinance", summary: "Garage" }),
    }),
  );
  await ctx.app.request(`/estimates/${created.estimate.id}`, {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({
      optionId: created.estimate.options[0]!.id,
      lines: [{ kind: "service", name: "Garage flake", qty: 1, unitPrice: 2400, unit: "each" }],
    }),
  });
  const office = await json<{ estimate: { financing: { enabled: boolean }; financingAvailable: boolean; publicToken: string } }>(
    await ctx.app.request(`/estimates/${created.estimate.id}`, { headers: auth(owner.token) }),
  );
  assert.equal(office.estimate.financingAvailable, false);
  assert.equal(office.estimate.financing.enabled, false);

  const publicView = await json<{ estimate: { financing: { enabled: boolean; url: string | null } } }>(
    await ctx.app.request(`/public/estimates/${office.estimate.publicToken}`),
  );
  assert.equal(publicView.estimate.financing.enabled, false);
  assert.equal(publicView.estimate.financing.url, null);

  const html = await (await ctx.app.request(`/public/estimates/${office.estimate.publicToken}/page`)).text();
  assert.equal(html.includes("Monthly Payments Available"), false);
  assert.equal(html.includes("Check Financing Options"), false);

  const preview = await json<{ email: { html: string; body: string }; text: { body: string } }>(
    await ctx.app.request(`/estimates/${created.estimate.id}/send-preview`, { headers: auth(owner.token) }),
  );
  assert.equal(preview.email.html.includes("Monthly Payments Available"), false);
  assert.equal(preview.text.body.includes("Monthly payments available"), false);
});

test("financing defaults on at $500, stays off under the minimum, and can be toggled off", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, FORTRESS);

  async function makeEstimate(amount: number) {
    const created = await json<{ estimate: { id: string; publicToken: string; options: { id: string }[] } }>(
      await ctx.app.request("/estimates", {
        method: "POST",
        headers: auth(dawn.token),
        body: JSON.stringify({ firstName: "Pat", lastName: "Finance", summary: "Garage" }),
      }),
    );
    await ctx.app.request(`/estimates/${created.estimate.id}`, {
      method: "PATCH",
      headers: auth(dawn.token),
      body: JSON.stringify({
        optionId: created.estimate.options[0]!.id,
        lines: [{ kind: "service", name: "Garage flake", qty: 1, unitPrice: amount, unit: "each" }],
      }),
    });
    return created.estimate;
  }

  const under = await makeEstimate(499);
  const underOffice = await json<{ estimate: { includeFinancing: boolean; financing: { enabled: boolean }; publicToken: string } }>(
    await ctx.app.request(`/estimates/${under.id}`, { headers: auth(dawn.token) }),
  );
  assert.equal(underOffice.estimate.includeFinancing, false);
  assert.equal(underOffice.estimate.financing.enabled, false);
  const underHtml = await (await ctx.app.request(`/public/estimates/${underOffice.estimate.publicToken}/page`)).text();
  assert.equal(underHtml.includes("Monthly Payments Available"), false);

  const over = await makeEstimate(500);
  const overOffice = await json<{ estimate: { includeFinancing: boolean; financing: { enabled: boolean; url: string | null; heading: string; cta: string }; publicToken: string } }>(
    await ctx.app.request(`/estimates/${over.id}`, { headers: auth(dawn.token) }),
  );
  assert.equal(overOffice.estimate.includeFinancing, true);
  assert.equal(overOffice.estimate.financing.enabled, true);
  assert.equal(overOffice.estimate.financing.url, FORTRESS_WISETACK_PREQUAL_URL);
  assert.equal(overOffice.estimate.financing.heading, "Monthly Payments Available");
  assert.equal(overOffice.estimate.financing.cta, "Check Financing Options");

  const publicView = await json<{ estimate: { financing: { enabled: boolean; url: string | null } } }>(
    await ctx.app.request(`/public/estimates/${overOffice.estimate.publicToken}`),
  );
  assert.equal(publicView.estimate.financing.enabled, true);
  assert.equal(publicView.estimate.financing.url, FORTRESS_WISETACK_PREQUAL_URL);

  const html = await (await ctx.app.request(`/public/estimates/${overOffice.estimate.publicToken}/page`)).text();
  assert.match(html, /Monthly Payments Available/);
  assert.match(html, /Check Financing Options/);
  assert.match(html, /no impact to your credit score/);
  assert.match(html, /All financing is subject to credit approval/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, new RegExp(FORTRESS_WISETACK_PREQUAL_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(/franchise/i.test(html), false);

  const preview = await json<{ email: { html: string; body: string }; text: { body: string } }>(
    await ctx.app.request(`/estimates/${over.id}/send-preview`, { headers: auth(dawn.token) }),
  );
  assert.match(preview.email.html, /Monthly Payments Available/);
  assert.match(preview.email.html, /Check Financing Options/);
  assert.match(preview.email.body, /Monthly payments available/);
  assert.match(preview.text.body, /Monthly payments available/);
  assert.ok(preview.text.body.length < 420, `text stays short (${preview.text.body.length})`);

  const pdf = Buffer.from(await (await ctx.app.request(`/public/estimates/${overOffice.estimate.publicToken}/document.pdf`)).arrayBuffer()).toString("latin1");
  assert.match(pdf, /MONTHLY PAYMENTS AVAILABLE/);
  assert.match(pdf, /wisetack\.us/);
  assert.match(pdf, /\/URI/);

  const toggled = await ctx.app.request(`/estimates/${over.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ includeFinancing: false }),
  });
  assert.equal(toggled.status, 200);
  const after = await json<{ estimate: { includeFinancing: boolean; financing: { enabled: boolean } } }>(toggled);
  assert.equal(after.estimate.includeFinancing, false);
  assert.equal(after.estimate.financing.enabled, false);
  const hidden = await (await ctx.app.request(`/public/estimates/${overOffice.estimate.publicToken}/page`)).text();
  assert.equal(hidden.includes("Monthly Payments Available"), false);
  const hiddenPreview = await json<{ email: { html: string }; text: { body: string } }>(
    await ctx.app.request(`/estimates/${over.id}/send-preview`, { headers: auth(dawn.token) }),
  );
  assert.equal(hiddenPreview.email.html.includes("Monthly Payments Available"), false);
  assert.equal(hiddenPreview.text.body.includes("Monthly payments available"), false);
});

test("Fortress seed does not overwrite a customized financing URL", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, FORTRESS);
  const saved = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ financingUrl: "https://wisetack.example/custom-fortress" }),
  });
  assert.equal(saved.status, 200);
  const { migrate } = await import("../src/db");
  migrate(ctx.db);
  const row = one<{ financing_url: string | null }>(ctx.db, `SELECT financing_url FROM companies WHERE id = 'co_fortress'`)!;
  assert.equal(row.financing_url, "https://wisetack.example/custom-fortress");
});
