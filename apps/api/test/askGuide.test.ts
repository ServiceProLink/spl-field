import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ALL_ON, HELP_ARTICLES, lineText, notInApp, searchHelp, visibleLines, type CapabilitySnapshot } from "../src/services/ai/helpGuide";
import { detectSecret } from "../src/services/ai/askSafety";
import { auth, createContext, login } from "./helpers";

/**
 * Keeps Ask's feature guide honest. helpGuide.ts and helpGuideFeatures.ts are the knowledge base.
 * When you add or rename a screen, button, menu item or setting, update the guide and this test tells you what's stale.
 * (askKnowledge.test.ts already checks that every link is a real page, every "quoted label" exists in the web or phone app,
 * and every staff screen has an article.)
 */

const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";
const WEB = path.resolve(import.meta.dirname, "../../web/src");
const read = (file: string) => readFileSync(path.join(WEB, file), "utf8");

type AskOut = { question: string; answer: string; toolsUsed: { name: string }[]; actions: { kind: string; href?: string }[]; blocks: { type: string; steps?: string[]; notes?: string[]; items?: { label: string; value: string }[] }[] };

const everyLine = () => HELP_ARTICLES.flatMap((article) => [...article.steps, ...(article.notes ?? [])].map(lineText)).join("\n");
const quoted = (text: string) => new Set([...text.matchAll(/"([^"]{2,80})"/g)].map((match) => match[1]));

test("every menu item and settings page is named in the guide, so a new screen can't go undocumented", () => {
  const shell = read("components/shell.tsx");
  const nav = read("components/settings-nav.tsx");
  const menu = [
    ...[...shell.matchAll(/\{ href: "[^"]+", label: "([^"]+)"/g)].map((match) => match[1]),
    ...[...nav.matchAll(/href="[^"]+"(?: path=\{path\})?>([A-Z][^<{]+)/g)].map((match) => match[1].trim()),
  ];
  assert.ok(menu.length > 25, "found the menu labels");
  const named = quoted(everyLine());
  // Admin-only, demo-only or not a feature the guide teaches. Add to this list only on purpose.
  const exempt = new Set(["SPL admin", "Demo feedback (testers)", "Job", "Estimate", "Customer", "Lead", "Event"]);
  const missing = menu.filter((label) => !exempt.has(label) && !named.has(label));
  assert.deepEqual(missing, [], "menu items with no mention in Ask's guide (add them to an article)");
});

test("guide names the real feature switches, so a flag change forces a guide update", () => {
  // The web shows "Measure from satellite" in the demo build or when /auth/me reports features.satellite (satelliteMeasureOn()).
  const page = read("app/estimates/[id]/page.tsx");
  assert.match(page, /useState\(process\.env\.NEXT_PUBLIC_DEMO_MODE === "1"\)/);
  assert.match(page, /me\.features\?\.satellite\) setSatellite\(true\)/);
  assert.match(page, /\{satellite && companyFeatureOn\(companyFeatures, "satelliteArMeasuring"\) \? <Button[^>]*onClick=\{\(\) => setMeasuring\(true\)\}/);
  const flagged = HELP_ARTICLES.filter((article) => article.requires?.length);
  for (const article of flagged) assert.ok(article.whenOn && article.whenOn.length > 20, `${article.id} says what it does once it's on`);
  // Stripe walkthroughs only exist behind the payments flag.
  assert.deepEqual(HELP_ARTICLES.find((article) => article.id === "payments-stripe")?.requires, ["payments"]);
  assert.deepEqual(HELP_ARTICLES.find((article) => article.id === "satellite-measure")?.requires, ["satellite"]);
  // Step-level gating hides the Stripe-only lines when payments are off.
  const off: CapabilitySnapshot = { ...ALL_ON, payments: "off", existingStripe: false };
  const invoice = HELP_ARTICLES.find((article) => article.id === "invoices")!;
  assert.ok(visibleLines(invoice.steps, ALL_ON).some((step) => /Send Pay now link/.test(step)));
  assert.ok(!visibleLines(invoice.steps, off).some((step) => /Send Pay now link/.test(step)));
});

test("the guide has a walkthrough for every feature a new client needs", () => {
  const ids = new Set(HELP_ARTICLES.map((article) => article.id));
  for (const id of [
    "getting-started", "setup-checklist", "company-profile", "estimate-defaults", "terms-conditions", "customer-add", "price-book", "price-book-add",
    "estimate-create", "estimate-project-type", "satellite-measure", "estimate-discount-deposit", "estimate-send", "estimate-won", "job-create",
    "job-balance-link", "invoices", "payments-stripe", "payments-methods-fees", "ghl-texting", "reminders", "users-roles", "crews", "crew-app", "account-delete", "app-tour",
  ]) assert.ok(ids.has(id), `missing article ${id}`);
  for (const article of HELP_ARTICLES) for (const next of article.next ?? []) assert.ok(ids.has(next), `${article.id}: next ${next} is not an article`);
  assert.equal(new Set(HELP_ARTICLES.map((article) => article.id)).size, HELP_ARTICLES.length, "article ids are unique");
});

test("secret detector: keys, passwords and card numbers are caught, ordinary questions are not", () => {
  for (const text of ["here is my key sk_live_51Habcdefghijkl", "whsec_abcdef123456", "my password is Hunter22!", "card 4242 4242 4242 4242 exp 12/30", "4000-0000-0000-0002", "the secret key is abcdefghijklmnopqrstuvwxyz123456", "Bearer abcdefghijklmnopqrstuvwxyz0123"]) assert.ok(detectSecret(text), text);
  for (const text of ["How do I set up Stripe?", "How do I change my password?", "estimate EST-1101 total 1234567", "Call (850) 860-1181 about 3128 Bay St", "I paid $1,446.25 on 12/04/2026"]) assert.equal(detectSecret(text), null, text);
});

test("Ask walks a new client through every feature, with real labels, only what's on", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const ask = async (question: string, token = owner.token) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question }) })).json()) as AskOut;
  const steps = (out: AskOut) => out.blocks.find((block) => block.type === "steps")?.steps ?? [];
  const before = ctx.db.prepare(`SELECT count(*) AS n FROM outbox_messages`).get() as { n: number };

  const cases: [string, RegExp][] = [
    ["How do I set up Stripe?", /Settings > "Payments"/],
    ["How do I add my crew?", /Invite your team/],
    ["How do I send an estimate?", /Review & send/],
    ["How do I send the final bill?", /Job complete: send balance link/],
    ["How do I get started?", /Setup checklist/],
    ["How do I add flake colors to an estimate?", /Other \(special flake\)/],
    ["How do I set my deposit and military discount?", /Deposit due at approval/],
    ["How do I register for A2P texting?", /A2P/],
    ["How do I delete my account?", /Delete my account/],
  ];
  for (const [question, expect] of cases) {
    const out = await ask(question);
    assert.ok(out.toolsUsed.some((tool) => tool.name === "app_help"), question);
    assert.match(steps(out).join("\n") + out.answer, expect, question);
  }

  // Test env: payments run in demo mode, satellite is off.
  const sat = await ask("Can I measure from satellite?");
  assert.match(sat.answer, /not turned on yet/i);
  assert.equal(steps(sat).length, 0, "no steps for a flagged-off feature");
  assert.doesNotMatch(sat.answer, /Confirm pin/);

  const tour = await ask("What can the app do?");
  const tourSteps = steps(tour).join("\n");
  assert.match(tourSteps, /Estimates:/);
  assert.match(tourSteps, /Payments:/);
  assert.match(tour.answer, /Not turned on yet: measuring from satellite/);

  const status = await ask("What's left to set up?");
  assert.ok(status.toolsUsed.some((tool) => tool.name === "setup_status"));
  assert.ok(status.blocks.some((block) => block.type === "stats" && block.items?.some((item) => item.label === "Price book")));

  const outbox = ctx.db.prepare(`SELECT count(*) AS n FROM outbox_messages`).get() as { n: number };
  assert.equal(outbox.n, before.n, "Ask sends nothing");
});

test("flagged-off features: payments off and satellite on change what Ask says", async () => {
  const saved = { p: process.env.PAYMENTS_PROVIDER, s: process.env.SATELLITE_MEASURE };
  try {
    process.env.PAYMENTS_PROVIDER = "off";
    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    const ask = async (question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ question }) })).json()) as AskOut;
    const stripe = await ask("How do I set up Stripe?");
    assert.match(stripe.answer, /not turned on yet/i);
    assert.equal(stripe.blocks.filter((block) => block.type === "steps").length, 0);
    const bill = await ask("How do I send the final bill?");
    const billSteps = (bill.blocks.find((block) => block.type === "steps")?.steps ?? []).join("\n");
    assert.doesNotMatch(billSteps, /Confirm and send/, "no pay-link step while payments are off");
    assert.match(billSteps, /Record cash or check/);
    const tour = await ask("what can the app do");
    assert.match(tour.answer, /online payments \(Stripe\)/);
    const status = await ask("what's left to set up?");
    assert.ok(!status.blocks.some((block) => block.items?.some((item) => item.label === "Set up payments")), "payments step hidden while off");

    process.env.SATELLITE_MEASURE = "1";
    const sat = await ask("Can I measure from satellite?");
    assert.doesNotMatch(sat.answer, /not turned on yet/i);
    assert.match((sat.blocks.find((block) => block.type === "steps")?.steps ?? []).join("\n"), /Measure from satellite/);
  } finally {
    for (const [key, value] of [["PAYMENTS_PROVIDER", saved.p], ["SATELLITE_MEASURE", saved.s]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("Ask never takes secrets: refuses, logs nothing, sends nothing", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const post = async (question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ question }) })).json()) as AskOut;
  for (const text of ["Here is my Stripe key sk_live_51HabcdefghijklMNOP, connect it", "my password is Hunter22!!", "charge card 4242 4242 4242 4242"]) {
    const out = await post(text);
    assert.match(out.answer, /don't type/i);
    assert.deepEqual(out.toolsUsed, []);
    assert.doesNotMatch(JSON.stringify(out), /sk_live|Hunter22|4242/);
  }
  const log = ctx.db.prepare(`SELECT question FROM ask_log`).all() as { question: string }[];
  assert.ok(log.length >= 3);
  assert.ok(!log.some((row) => /sk_live|Hunter22|4242/.test(row.question)), "secrets never reach the Ask log");
  assert.ok(log.every((row) => !/sk_live|Hunter22|4242/.test(row.question)));
});

test("help-only Ask (ASK_HELP=1 with Phase 2 off, the live setup): guide and setup status only, no company data", async () => {
  const saved = { f: process.env.FEATURE_PHASE2, h: process.env.ASK_HELP };
  try {
    process.env.FEATURE_PHASE2 = "0";
    delete process.env.ASK_HELP;
    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    const get = (path: string) => ctx.app.request(path, { headers: auth(owner.token) });
    assert.equal((await get("/ask")).status, 404, "Ask stays hidden until ASK_HELP=1");
    process.env.ASK_HELP = "1";
    const info = (await (await get("/ask")).json()) as { available: boolean; mode: string; suggestions: string[] };
    assert.deepEqual([info.available, info.mode], [true, "help"]);
    assert.ok(info.suggestions.every((item) => /^How do I|^What can/.test(item)), "only how-to suggestions");
    const me = (await (await get("/auth/me")).json()) as { features: { ai: boolean; ask: boolean } };
    assert.deepEqual([me.features.ai, me.features.ask], [false, true]);
    const post = async (question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ question }) })).json()) as AskOut;
    const how = await post("How do I add my crew?");
    assert.deepEqual(how.toolsUsed.map((tool) => tool.name), ["app_help"]);
    const data = await post("Which jobs are open? Look up Morgan Sample and show profit and unpaid invoices");
    assert.ok(data.toolsUsed.every((tool) => ["app_help", "setup_status"].includes(tool.name)), "no company data tools in help-only mode");
    // Phase 2 screens remain hidden.
    assert.equal((await get("/profit")).status, 404);
    // Feature that is Phase 2: not turned on yet.
    const profit = await post("How do I see job profit?");
    assert.match(profit.answer, /not turned on yet/i);
    assert.equal(profit.blocks.length, 0);
  } finally {
    for (const [key, value] of [["FEATURE_PHASE2", saved.f], ["ASK_HELP", saved.h]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("crew see only crew-safe how-to; owner-only articles are refused politely", async () => {
  const ctx = createContext();
  const crew = await login(ctx.app, CREW_LEAD);
  const post = async (question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ question }) })).json()) as AskOut;
  const stripe = await post("How do I set up Stripe?");
  assert.match(stripe.answer, /only available to the owner/);
  assert.equal(stripe.blocks.length, 0);
});

test("search sends new-client questions to the right walkthrough", () => {
  const top = (question: string) => searchHelp(question)[0]?.article.id;
  const expected: [string, string][] = [
    ["How do I set up Stripe?", "payments-stripe"],
    ["How do I connect my existing Stripe account?", "payments-stripe"],
    ["How do I get started?", "getting-started"],
    ["How do I add my crew?", "users-roles"],
    ["How do I send an estimate?", "estimate-send"],
    ["How do I send the final bill?", "job-balance-link"],
    ["Can I measure from satellite?", "satellite-measure"],
    ["How do I set my usual deposit and military discount?", "estimate-defaults"],
    ["How do I change the deposit on this estimate?", "estimate-discount-deposit"],
    ["What is the Other special flake option?", "estimate-project-type"],
    ["How do I register for A2P texting?", "ghl-texting"],
    ["How do I add the card processing fee?", "payments-methods-fees"],
    ["How do I change the appointment reminder times?", "reminders"],
    ["How do I delete my account?", "account-delete"],
    ["How do I add items to the price book?", "price-book-add"],
  ];
  for (const [question, id] of expected) assert.equal(top(question), id, question);
  assert.match(notInApp("How do I refund a customer?") ?? "", /Stripe Dashboard/);
});
