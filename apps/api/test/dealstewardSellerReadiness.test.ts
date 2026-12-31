import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { parseAnswers, scoreReadiness } from "../src/dealsteward/sellerReadinessScoring";
import { auth, createContext, login } from "./helpers";
import { DAWN_EMAIL } from "../src/seed";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

async function call(ctx: ReturnType<typeof createContext>, token: string | null, method: string, path: string, body?: unknown) {
  const response = await ctx.app.request(path, {
    method,
    headers: token ? auth(token) : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, any> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: response.status, data, text, type: response.headers.get("content-type") ?? "" };
}

function withFlag<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const before = process.env.DEALSTEWARD_SELLER_READINESS;
  if (value === undefined) delete process.env.DEALSTEWARD_SELLER_READINESS;
  else process.env.DEALSTEWARD_SELLER_READINESS = value;
  return fn().finally(() => {
    if (before === undefined) delete process.env.DEALSTEWARD_SELLER_READINESS;
    else process.env.DEALSTEWARD_SELLER_READINESS = before;
  });
}

const answers = {
  propertyAddress: "123 Palafox Place, Pensacola, FL 32502",
  propertyType: "condo",
  county: "Escambia",
  floodZone: "a_ae",
  floodInsurance: "no",
  floodHistory: "yes",
  roofAge: "15_plus",
  windMitigation: "no",
  condoStories: "3_plus",
  milestoneSummary: "no",
  specialAssessment: "pending",
  estimatedPrice: 400000,
  mortgagePayoff: 150000,
};

test("readiness scoring uses property facts only and builds a Florida checklist", () => {
  const result = scoreReadiness(parseAnswers(answers));
  const keys = result.checklist.map((item) => item.key);
  for (const key of ["roof_age", "wind_mitigation", "flood_insurance", "flood_history", "milestone", "assessment"]) assert.ok(keys.includes(key), key);
  assert.equal(result.level, "needs_prep");
  assert.ok(result.score > 0, "several issues should not bottom out at 0");
  assert.ok(result.netSheet);
  // $400,000 - $150,000 payoff - $2,800 doc stamps at $0.70 per $100.
  assert.equal(result.netSheet?.estimatedNet, 247200);
  const clean = scoreReadiness(parseAnswers({ propertyType: "single_family", roofAge: "under_10", roofPermit: "yes", windMitigation: "yes", floodZone: "x", floodHistory: "no", openClaims: "no", mortgagePayoff: 0 }));
  assert.ok(clean.score > result.score);
  assert.ok(result.disclaimers.some((line) => /not an appraisal/i.test(line)));
  // Unknown or unexpected values fall back to "unknown" instead of being trusted.
  assert.equal(parseAnswers({ roofAge: "race" }).roofAge, "unknown");
});

test("seller readiness routes are hidden while the feature flag is off", async () => {
  await withFlag(undefined, async () => {
    const ctx = createContext();
    ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
    const jordan = await session(ctx, "jordan");
    assert.equal((await call(ctx, jordan, "GET", "/dealsteward/seller-readiness/link")).status, 404);
    assert.equal((await call(ctx, null, "GET", "/dealsteward/seller-readiness/public/abcdefgh")).status, 404);
    assert.equal((await call(ctx, null, "POST", "/dealsteward/seller-readiness/public/abcdefgh/submit", answers)).status, 404);
  });
});

test("agent link, public report, lead, draft listing, consent, and isolation", async () => {
  await withFlag("1", async () => {
    const ctx = createContext();
    ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
    const jordan = await session(ctx, "jordan");
    const priya = await session(ctx, "priya");
    const maya = await session(ctx, "maya");

    const created = await call(ctx, jordan, "GET", "/dealsteward/seller-readiness/link");
    assert.equal(created.status, 200, created.text);
    assert.equal(created.data.link.enabled, false);
    const code = created.data.link.code as string;

    // Off until the agent turns it on.
    assert.equal((await call(ctx, null, "GET", `/dealsteward/seller-readiness/public/${code}`)).status, 404);

    const bad = await call(ctx, jordan, "PATCH", "/dealsteward/seller-readiness/link", { brandColor: "red" });
    assert.equal(bad.status, 400);
    const on = await call(ctx, jordan, "PATCH", "/dealsteward/seller-readiness/link", { enabled: true, displayName: "Jordan Hale Realty", brandColor: "#123456", headline: "Ready to sell?" });
    assert.equal(on.status, 200, on.text);
    assert.equal(on.data.link.brandColor, "#123456");

    const config = await call(ctx, null, "GET", `/dealsteward/seller-readiness/public/${code}`);
    assert.equal(config.status, 200, config.text);
    assert.equal(config.data.branding.displayName, "Jordan Hale Realty");
    assert.match(config.data.smsConsentText, /not a condition/i);
    assert.equal(JSON.stringify(config.data).includes("company"), false);

    const qr = await call(ctx, jordan, "GET", "/dealsteward/seller-readiness/qr.svg?origin=http%3A%2F%2Flocalhost%3A4313");
    assert.equal(qr.status, 200);
    assert.match(qr.type, /svg/);

    // Preview stores nothing.
    const preview = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/preview`, answers);
    assert.equal(preview.status, 200, preview.text);
    assert.equal((ctx.db.prepare(`SELECT COUNT(*) AS n FROM dealsteward_seller_readiness_submissions`).get() as { n: number }).n, 0);

    // Anonymous report: saved for the agent, no lead.
    const anon = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, answers);
    assert.equal(anon.status, 201, anon.text);
    assert.equal(anon.data.sentToAgent, false);

    // Contact without consent: lead and draft listing, consent stays unknown.
    const lead = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, name: "Pat Seller", email: "pat@example.com", phone: "(850) 555-0142", smsConsent: false });
    assert.equal(lead.status, 201, lead.text);
    assert.equal(lead.data.sentToAgent, true);

    // Contact with consent checked.
    const consented = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, propertyAddress: "9 Bayou Blvd, Pensacola, FL", name: "Sam Seller", phone: "8505550199", smsConsent: true });
    assert.equal(consented.status, 201, consented.text);

    const deals = ctx.db.prepare(`SELECT id, side, stage, lead_source, agent_id FROM deals WHERE lead_source = 'Seller Readiness Report'`).all() as { id: string; side: string; stage: string; agent_id: string }[];
    assert.equal(deals.length, 2);
    assert.ok(deals.every((deal) => deal.side === "seller" && deal.stage === "lead"));
    const parties = ctx.db.prepare(`SELECT name, sms_consent_status, sms_consent_at FROM deal_parties WHERE deal_id IN (${deals.map(() => "?").join(",")}) AND role = 'seller'`).all(...deals.map((d) => d.id)) as { name: string; sms_consent_status: string }[];
    // Demo brokerage: names are replaced and contact details are not kept.
    assert.equal(parties.length, 2);
    assert.ok(parties.every((p) => p.name === "Demo visitor"));
    assert.deepEqual(parties.map((p) => p.sms_consent_status).sort(), ["granted", "unknown"]);

    const listings = ctx.db.prepare(`SELECT l.status, l.deal_id FROM listings l WHERE l.deal_id IN (${deals.map(() => "?").join(",")})`).all(...deals.map((d) => d.id)) as { status: string }[];
    assert.equal(listings.length, 2);
    assert.ok(listings.every((row) => row.status === "coming_soon"));
    const updates = ctx.db.prepare(`SELECT body FROM listing_seller_updates WHERE body LIKE 'Draft listing%'`).all() as { body: string }[];
    assert.equal(updates.length, 2);

    const inbox = await call(ctx, jordan, "GET", "/dealsteward/leads");
    assert.equal(inbox.status, 200);
    assert.ok((inbox.data.leads as { source: string | null }[]).some((item) => item.source === "Seller Readiness Report"));

    const mine = await call(ctx, jordan, "GET", "/dealsteward/seller-readiness/submissions");
    assert.equal(mine.data.submissions.length, 3);
    const other = await call(ctx, priya, "GET", "/dealsteward/seller-readiness/submissions");
    assert.equal(other.data.submissions.length, 0);
    const broker = await call(ctx, maya, "GET", "/dealsteward/seller-readiness/submissions");
    assert.equal(broker.data.submissions.length, 3);
    const hidden = await call(ctx, priya, "GET", `/dealsteward/seller-readiness/submissions/${mine.data.submissions[0].id}`);
    assert.equal(hidden.status, 404);

    // Honeypot and validation.
    assert.equal((await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, website: "spam" })).status, 400);
    assert.equal((await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, propertyAddress: "" })).status, 400);
    assert.equal((await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, name: "No contact" })).status, 400);

    // Turning the link off closes the public page.
    await call(ctx, jordan, "PATCH", "/dealsteward/seller-readiness/link", { enabled: false });
    assert.equal((await call(ctx, null, "GET", `/dealsteward/seller-readiness/public/${code}`)).status, 404);

    // SPL Field contractor accounts are not affected: existing contractor routes still answer.
    const dawn = await login(ctx.app, DAWN_EMAIL);
    assert.equal((await call(ctx, dawn.token, "GET", "/auth/me")).status, 200);
  });
});

async function signUp(ctx: ReturnType<typeof createContext>, email: string, companyName: string) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      companyName,
      ownerName: "Owner",
      email,
      password: "broker long password",
      phone: "(904) 555-0199",
      city: "Jacksonville",
      state: "FL",
      postalCode: "32202",
      timezone: "America/New_York",
      acceptTerms: true,
    }),
  });
  const data = (await response.json()) as { token: string; companyId: string };
  assert.equal(response.status, 201, JSON.stringify(data));
  return data;
}

function counts(ctx: ReturnType<typeof createContext>) {
  const tables = (ctx.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[])
    .map((row) => row.name)
    .filter((name) => !name.startsWith("dealsteward_seller_readiness_"))
    .filter((name) => !name.startsWith("deal") && !name.startsWith("listing") && name !== "realtor_settings" && !name.startsWith("brokerage"));
  const out: Record<string, number> = {};
  for (const name of tables) out[name] = (ctx.db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n;
  return out;
}

test("review fixes: STOP stays opted out, duplicates reuse the lead, other brokerages are blocked, SPL Field data unchanged", async () => {
  await withFlag("1", async () => {
    const ctx = createContext();
    ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
    const jordan = await session(ctx, "jordan");
    const link = await call(ctx, jordan, "GET", "/dealsteward/seller-readiness/link");
    const code = link.data.link.code as string;
    await call(ctx, jordan, "PATCH", "/dealsteward/seller-readiness/link", { enabled: true });

    const config = await call(ctx, null, "GET", `/dealsteward/seller-readiness/public/${code}`);
    assert.match(config.data.smsConsentText, /Jordan Hale/);
    assert.match(config.data.smsConsentText, /marketing/);
    assert.equal(config.data.branding.demo, true);
    assert.ok(config.data.branding.brokerageName);

    // Demo brokerage: contact details are not stored.
    const demoSubmit = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, name: "Real Person", email: "real@example.com", phone: "8505550111", smsConsent: true });
    assert.equal(demoSubmit.status, 201, demoSubmit.text);
    const stored = ctx.db.prepare(`SELECT contact_email, contact_phone FROM dealsteward_seller_readiness_submissions ORDER BY created_at DESC LIMIT 1`).get() as { contact_email: string | null; contact_phone: string | null };
    assert.equal(stored.contact_email, null);
    assert.equal(stored.contact_phone, null);

    // A real (non-demo) brokerage.
    const broker = await signUp(ctx, "broker-readiness@example.com", "Readiness Realty");
    const other = await signUp(ctx, "other-readiness@example.com", "Other Realty");
    const mine = await call(ctx, broker.token, "GET", "/dealsteward/seller-readiness/link");
    assert.equal(mine.status, 200, mine.text);
    const myCode = mine.data.link.code as string;
    await call(ctx, broker.token, "PATCH", "/dealsteward/seller-readiness/link", { enabled: true, displayName: "Custom Brand" });
    const myConfig = await call(ctx, null, "GET", `/dealsteward/seller-readiness/public/${myCode}`);
    assert.equal(myConfig.data.branding.displayName, "Custom Brand");
    assert.equal(myConfig.data.branding.brokerageName, "Readiness Realty");
    assert.equal(myConfig.data.branding.demo, false);
    assert.match(myConfig.data.smsConsentText, /Readiness Realty/);

    const before = counts(ctx);
    const first = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${myCode}/submit`, { ...answers, name: "Lee Seller", email: "lee@example.com", phone: "8505550123", smsConsent: true });
    assert.equal(first.status, 201, first.text);
    const again = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${myCode}/submit`, { ...answers, name: "Lee Seller", email: "lee@example.com" });
    assert.equal(again.status, 201, again.text);
    const leadCount = (ctx.db.prepare(`SELECT COUNT(*) AS n FROM deals WHERE company_id = ? AND lead_source = 'Seller Readiness Report'`).get(broker.companyId) as { n: number }).n;
    assert.equal(leadCount, 1, "repeat send reuses the lead");
    const listing = ctx.db.prepare(`SELECT list_price FROM listings WHERE company_id = ?`).get(broker.companyId) as { list_price: number | null };
    assert.equal(listing.list_price, null);
    const evidence = ctx.db.prepare(`SELECT sms_consent, sms_consent_text, sms_consent_ip FROM dealsteward_seller_readiness_submissions WHERE company_id = ? ORDER BY created_at LIMIT 1`).get(broker.companyId) as { sms_consent: number; sms_consent_text: string; sms_consent_ip: string | null };
    assert.equal(evidence.sms_consent, 1);
    assert.match(evidence.sms_consent_text, /Readiness Realty/);
    assert.ok(evidence.sms_consent_ip);

    // SPL Field tables are unchanged by public submissions (DealSteward deal tables excluded).
    const after = counts(ctx);
    for (const [table, n] of Object.entries(before)) assert.equal(after[table], n, `${table} changed`);

    // Earlier STOP: a new submission with the same phone stays opted out.
    ctx.db.prepare(`UPDATE deal_parties SET sms_consent_status = 'opted_out' WHERE company_id = ? AND phone IS NOT NULL`).run(broker.companyId);
    const stopped = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${myCode}/submit`, { ...answers, propertyAddress: "77 Stop Street, Pensacola, FL", name: "Lee Seller", phone: "8505550123", smsConsent: true });
    assert.equal(stopped.status, 201, stopped.text);
    const statuses = ctx.db.prepare(`SELECT sms_consent_status FROM deal_parties WHERE company_id = ? AND phone IS NOT NULL`).all(broker.companyId) as { sms_consent_status: string }[];
    assert.ok(statuses.length >= 2);
    assert.ok(statuses.every((row) => row.sms_consent_status === "opted_out"));

    // Another brokerage cannot read these reports.
    const foreign = await call(ctx, other.token, "GET", "/dealsteward/seller-readiness/submissions");
    assert.equal(foreign.status, 200);
    assert.equal(foreign.data.submissions.length, 0);
    const list = await call(ctx, broker.token, "GET", "/dealsteward/seller-readiness/submissions");
    const one = await call(ctx, other.token, "GET", `/dealsteward/seller-readiness/submissions/${list.data.submissions[0].id}`);
    assert.equal(one.status, 404);

    // Oversized body is rejected.
    const big = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${myCode}/submit`, { ...answers, name: "x".repeat(20000) });
    assert.equal(big.status, 413);

    // Per-visitor limit.
    let limited = false;
    for (let i = 0; i < 10; i++) {
      const r = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${myCode}/submit`, { ...answers, propertyAddress: `${i} Limit Lane, Pensacola, FL` });
      if (r.status === 429) limited = true;
    }
    assert.equal(limited, true);
  });
});

test("repeat send adds a phone and consent to the existing lead, and flag-off public posts answer 404", async () => {
  await withFlag("1", async () => {
    const ctx = createContext();
    const broker = await signUp(ctx, "repeat-readiness@example.com", "Repeat Realty");
    const mine = await call(ctx, broker.token, "GET", "/dealsteward/seller-readiness/link");
    const code = mine.data.link.code as string;
    await call(ctx, broker.token, "PATCH", "/dealsteward/seller-readiness/link", { enabled: true });
    const first = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, name: "Robin Seller", email: "robin@example.com" });
    assert.equal(first.status, 201, first.text);
    const second = await call(ctx, null, "POST", `/dealsteward/seller-readiness/public/${code}/submit`, { ...answers, name: "Robin Seller", email: "robin@example.com", phone: "8505550177", smsConsent: true });
    assert.equal(second.status, 201, second.text);
    const deals = ctx.db.prepare(`SELECT id FROM deals WHERE company_id = ? AND lead_source = 'Seller Readiness Report'`).all(broker.companyId) as { id: string }[];
    assert.equal(deals.length, 1);
    const party = ctx.db.prepare(`SELECT phone, sms_consent_status FROM deal_parties WHERE deal_id = ? AND role = 'seller'`).get(deals[0].id) as { phone: string | null; sms_consent_status: string };
    assert.ok(party.phone && party.phone.includes("8505550177"), String(party.phone));
    assert.equal(party.sms_consent_status, "granted");

    const spaced = scoreReadiness(parseAnswers({ ...answers, county: "Miami Dade" }));
    const dashed = scoreReadiness(parseAnswers({ ...answers, county: "Miami-Dade" }));
    assert.deepEqual(spaced.netSheet?.lines, dashed.netSheet?.lines);
  });
  await withFlag(undefined, async () => {
    const ctx = createContext();
    const bad = await ctx.app.request("/dealsteward/seller-readiness/public/abcdefgh/submit", { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    assert.equal(bad.status, 404);
  });
});
