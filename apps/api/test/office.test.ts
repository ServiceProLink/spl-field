import assert from "node:assert/strict";
import test from "node:test";
import { createContext, auth, login } from "./helpers";

test("demo companies stay isolated and each keeps its own branding", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  const demo = await login(ctx.app, "owner@demofloors.example");
  const sampleCompany = await ctx.app.request("/settings/company", { headers: auth(sample.token) });
  const demoCompany = await ctx.app.request("/settings/company", { headers: auth(demo.token) });
  const sampleBody = (await sampleCompany.json()) as { company: { name: string; slug: string; terms: string } };
  const demoBody = (await demoCompany.json()) as { company: { name: string; slug: string; terms: string } };
  assert.equal(sampleBody.company.name, "Sample Coatings Co");
  assert.equal(demoBody.company.name, "Demo Floors LLC");
  assert.equal(sampleBody.company.terms.includes("Sample Coatings Co"), true);
  assert.equal(demoBody.company.terms.includes("Demo Floors LLC"), true);
  assert.equal(sampleBody.company.terms.includes("Demo Floors LLC"), false);

  const sampleEstimates = await ctx.app.request("/estimates", { headers: auth(sample.token) });
  const listed = (await sampleEstimates.json()) as { estimates: { id: string; number: string }[] };
  assert.equal(listed.estimates.some((item) => item.id === "est_alex"), false);
  assert.equal(listed.estimates.some((item) => item.id === "est_casey"), true);

  const crossed = await ctx.app.request("/estimates/est_alex", { headers: auth(sample.token) });
  assert.equal(crossed.status, 404);

  const terms = await ctx.app.request("/public/companies/sample-coatings/terms");
  const html = await terms.text();
  assert.equal(html.includes("Sample Coatings Co"), true);
  assert.equal(html.includes("Demo Floors LLC"), false);
  assert.equal(ctx.ghl.messages.length, 0);
});

test("sending an estimate records the terms link and does not call GoHighLevel while outbound is off", async () => {
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  const before = ctx.ghl.calls.filter((call) => call.op === "sendSms").length;
  const response = await ctx.app.request("/estimates/est_casey/send", {
    method: "POST",
    headers: auth(sample.token),
    body: JSON.stringify({ email: true, text: true }),
  });
  const body = (await response.json()) as { outbound: string; messages: { status: string; body: string }[]; estimate: { activity: { detail: string }[] } };
  assert.equal(response.status, 200);
  assert.equal(body.outbound, "blocked");
  assert.equal(body.messages.length, 2);
  for (const message of body.messages) {
    assert.equal(message.status, "blocked");
    // The email carries the terms link; the text has none (customers reach the terms through the estimate itself).
    if (/Reply STOP/.test(message.body)) assert.doesNotMatch(message.body, /terms/i, message.body);
    else assert.match(message.body, /\/public\/companies\/sample-coatings\/terms/);
    // The customer link opens the web approval page (estimate + Approve button), not the bare API document.
    assert.match(message.body, /\/e\/pubcaseysample/);
  }
  assert.equal(body.estimate.activity.some((item) => item.detail.includes("/public/companies/sample-coatings/terms")), true);
  assert.equal(ctx.ghl.calls.filter((call) => call.op === "sendSms").length, before);
  assert.equal(ctx.ghl.messages.length, 0);
  const outbox = await ctx.app.request("/outbox", { headers: auth(sample.token) });
  const preview = (await outbox.json()) as { messages: { channel: string; html: string | null; status: string; body: string }[] };
  const email = preview.messages.find((item) => item.channel === "email");
  assert.equal(email?.status, "blocked");
  assert.match(email?.html ?? "", /Sample Coatings Co/);
  assert.match(email?.html ?? "", /Terms and Conditions/);
  const other = await ctx.app.request("/outbox", { headers: auth((await login(ctx.app, "owner@demofloors.example")).token) });
  const otherBox = (await other.json()) as { messages: unknown[] };
  assert.equal(otherBox.messages.length, 0);
  if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
  else process.env.GHL_ALLOW_OUTBOUND = previous;
});

test("a field tech cannot change another company's branding", async () => {
  const ctx = createContext();
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const response = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(adam.token),
    body: JSON.stringify({ name: "Taken Over" }),
  });
  assert.equal(response.status, 403);
  const company = await ctx.app.request("/settings/company", { headers: auth((await login(ctx.app, "dmenke2222@gmail.com")).token) });
  const body = (await company.json()) as { company: { name: string } };
  assert.equal(body.company.name.includes("Taken Over"), false);
});
