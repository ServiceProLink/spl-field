import assert from "node:assert/strict";
import test from "node:test";
import { one, many, run } from "../src/db";
import { IDS } from "../src/seed";
import { resetIntakeRateLimits } from "../src/services/intake";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const json = async <T = any>(response: Response) => (await response.json()) as T;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const EIN = "12-3456789";

async function admin(ctx: Ctx) {
  run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE id = ?`, IDS.rick);
  return login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email);
}

async function makeLink(ctx: Ctx, token: string, extra: Record<string, unknown> = {}) {
  const response = await ctx.app.request("/platform/intake-links", { method: "POST", headers: auth(token), body: JSON.stringify({ companyName: "Gulf Coast Coatings", ownerName: "Jamie Rivera", email: "jamie@gulfcoast.example", ...extra }) });
  assert.equal(response.status, 201, await response.clone().text());
  const body = await json<{ id: string; url: string; expiresAt: string }>(response);
  const secret = body.url.split("/intake/")[1]!;
  return { ...body, secret };
}

async function openPage(ctx: Ctx, secret: string) {
  const page = await ctx.app.request(`/intake/${secret}`);
  const html = await page.text();
  const boot = /<script type="application\/json" id="spl-boot">(.*?)<\/script>/s.exec(html);
  return { page, html, boot: boot ? (JSON.parse(boot[1]!) as { sessionKey: string; token: string; prefill: Record<string, string> }) : null };
}

function goodBody(overrides: Record<string, unknown> = {}) {
  const body = {
    business: {
      legalName: "Gulf Coast Coatings LLC", dba: "Gulf Coast Coatings", ein: EIN, structure: "LLC", yearsInBusiness: 6,
      legalAddress: { line1: "100 Palafox St", line2: "Suite 4", city: "Pensacola", state: "FL", postalCode: "32502" },
      shopDifferent: true, shopAddress: { line1: "55 Shop Rd", city: "Gulf Breeze", state: "FL", postalCode: "32561" },
      email: "office@gulfcoast.example", phone: "(850) 555-0123", website: "https://gulfcoast.example", facebookUrl: "", licenseNumber: "CBC1234567",
    },
    texting: {
      rep: { firstName: "Jamie", lastName: "Rivera", title: "Owner", email: "jamie@gulfcoast.example", mobile: "(850) 555-0188" },
      useCases: { estimates: true, invoices: true, reminders: true, onMyWay: false }, marketing: false,
      optInMethod: "Customers check a box on our written estimate agreeing to texts.",
      sample1: "Hi Sam, this is Gulf Coast Coatings. Your estimate is ready. Reply STOP to unsubscribe.",
      sample2: "Hi Sam, Gulf Coast Coatings is on the way. Reply STOP to unsubscribe.",
    },
    branding: { primaryColor: "#0d1b2a", secondaryColor: "#ff7a1a", tagline: "Floors that last", logo: { name: "logo.png", type: "image/png", dataBase64: PNG }, photos: [{ name: "job1.png", type: "image/png", dataBase64: PNG }] },
    services: {
      list: ["Concrete coating / garage floors"], other: "", pricingApproach: "Per square foot", pricingNotes: "$500 minimum", cities: "Pensacola, Gulf Breeze", zips: "", radiusMiles: 30, timeZone: "America/Chicago",
      hours: { mon: { open: "08:00", close: "17:00", closed: false }, sat: { open: "09:00", close: "13:00", closed: true } }, crewSize: 4,
    },
    crew: [
      { name: "Jamie Rivera", email: "jamie@gulfcoast.example", role: "Owner / admin" },
      { name: "Pat Office", email: "pat@gulfcoast.example", role: "Office" },
      { name: "Lee Lead", email: "lee@gulfcoast.example", role: "Crew lead" },
      { name: "Cam Crew", email: "cam@gulfcoast.example", role: "Crew" },
    ],
    prices: {
      depositPercent: 40, discounts: [{ name: "Military / first responder", percent: 10, cap: 500 }],
      paymentTerms: "Balance due when the job is finished.", careNote: "Light foot traffic after 24 hours.", terms: "",
      items: [{ name: "Garage floor coating", unit: "sq ft", price: 7.25 }, { name: "Crack repair", unit: "each", price: 150 }],
    },
    payments: { stripe: "existing", stripeEmail: "jamie@gulfcoast.example", methods: "both", passFee: "yes" },
    accounts: { bookingPreferences: "Estimates Tue to Thu", leadSources: ["Google"], existingCrm: "None", crmNotes: "", numbersToPort: "", gbpStatus: "will_invite", facebookAccessStatus: "will_invite", socialAccessAck: true },
    consent: { a2p: true, accuracy: true, use: true },
  };
  return { ...body, ...overrides } as Record<string, any>;
}

async function submit(ctx: Ctx, secret: string, sessionKey: string, body: unknown) {
  return ctx.app.request(`/public/intake/${secret}/submit`, { method: "POST", headers: { "content-type": "application/json", "x-intake-session": sessionKey }, body: JSON.stringify(body) });
}

async function filled(ctx: Ctx, adminToken: string, body = goodBody(), extra: Record<string, unknown> = {}) {
  const link = await makeLink(ctx, adminToken, extra);
  const { boot } = await openPage(ctx, link.secret);
  const response = await submit(ctx, link.secret, boot!.sessionKey, body);
  return { link, boot: boot!, response };
}

test("only SPL admins can make, list or revoke intake links; nobody else can read submissions", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  assert.equal((await ctx.app.request("/platform/intake-links", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })).status, 401);
  assert.equal((await ctx.app.request("/platform/intake-links", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ companyName: "X Co" }) })).status, 404);
  assert.equal((await ctx.app.request("/platform/intake-links", { headers: auth(owner.token) })).status, 404);
  const adm = await admin(ctx);
  assert.equal((await ctx.app.request("/platform/intake-links", { method: "POST", headers: auth(adm.token), body: JSON.stringify({ companyName: "" }) })).status, 400);
  const link = await makeLink(ctx, adm.token);
  assert.match(link.url, /^http:\/\/api\.test\/intake\/[A-Za-z0-9_-]{40,}$/);
  // The token is stored hashed; the plain token is nowhere in the table.
  assert.equal(many(ctx.db, `SELECT * FROM intake_links WHERE token_hash = ?`, link.secret).length, 0);
  assert.ok(!JSON.stringify(many(ctx.db, `SELECT token_hash, label FROM intake_links`)).includes(link.secret));
  const list = await json(await ctx.app.request("/platform/intake-links", { headers: auth(adm.token) }));
  assert.equal(list.links[0].status, "waiting");
  assert.equal(list.links[0].url, link.url);
  const revoke = await ctx.app.request(`/platform/intake-links/${link.id}/revoke`, { method: "POST", headers: auth(owner.token) });
  assert.equal(revoke.status, 404);
});

test("the private page: noindex, no-store, locked-down CSP, prefilled, and bad links all say the same thing", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const link = await makeLink(ctx, adm.token);
  const { page, html, boot } = await openPage(ctx, link.secret);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.ok(boot?.sessionKey && boot.prefill.companyName === "Gulf Coast Coatings");
  assert.ok(!html.includes("cp575"), "no CP-575 upload any more");
  assert.ok(html.includes("SPL Field Management App"));
  assert.ok(html.includes("$80 a month") && html.includes("$20 a month"));
  assert.ok(html.includes('name="stripe_status"'));
  const asset = await ctx.app.request("/intake-assets/form.js");
  assert.equal(asset.status, 200);
  assert.equal((await ctx.app.request("/intake-assets/..%2Fschema.sql")).status, 404);
  assert.equal((await ctx.app.request("/intake-assets/secret.txt")).status, 404);
  const unknown = await ctx.app.request("/intake/not-a-real-token-not-a-real-token");
  assert.equal(unknown.status, 404);
  const expired = await makeLink(ctx, adm.token, { days: 1 });
  ctx.now.value = new Date(ctx.now.value.getTime() + 2 * 86400_000);
  const gone = await ctx.app.request(`/intake/${expired.secret}`);
  assert.equal(gone.status, 404);
  assert.equal((await gone.text()).includes("isn't valid anymore"), true);
});

test("submitting the form creates the company with every answer in the right place", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const companiesBefore = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM companies`)!.n;
  const { link, response } = await filled(ctx, adm.token);
  assert.equal(response.status, 201, await response.clone().text());
  const result = await json(response);
  assert.equal(result.companyName, "Gulf Coast Coatings");
  assert.equal(result.ownerEmail, "jamie@gulfcoast.example");
  assert.ok(!JSON.stringify(result).includes("12-3456789") && !JSON.stringify(result).includes("123456789"));
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM companies`)!.n, companiesBefore + 1);

  const co = one<any>(ctx.db, `SELECT * FROM companies WHERE created_via = 'intake'`)!;
  assert.equal(co.name, "Gulf Coast Coatings");
  assert.equal(co.legal_name, "Gulf Coast Coatings LLC");
  assert.equal(String(co.shop_phone).replace(/\D/g, "").slice(-10), "8505550123");
  assert.equal(co.address1, "55 Shop Rd", "estimates show the shop address when it differs");
  assert.equal(co.city, "Gulf Breeze");
  assert.equal(co.support_email, "office@gulfcoast.example");
  assert.equal(co.website, "https://gulfcoast.example");
  assert.equal(co.license_number, "CBC1234567");
  assert.equal(co.description, "Floors that last");
  assert.equal(co.timezone, "America/Chicago");
  assert.equal(co.estimate_deposit_percent, 40);
  assert.equal(co.estimate_payment_terms, "Balance due when the job is finished.");
  assert.equal(co.estimate_care_note, "Light foot traffic after 24 hours.");
  assert.equal(co.pass_processing_fees, 1);
  assert.match(co.logo_data_url, /^data:image\/png;base64,/);
  assert.equal(co.ein_last4, "6789");
  assert.ok(co.ein_enc && !co.ein_enc.includes("123456789"), "EIN is stored encrypted");
  assert.equal(JSON.parse(co.business_hours_json).mon.closed, false);
  assert.equal(JSON.parse(co.business_hours_json).sat.closed, true);
  assert.match(co.terms_text, /Scope/, "starter terms when none were pasted");

  // The EIN appears nowhere in plain text in any intake table.
  for (const table of ["onboarding_intakes", "a2p_registrations", "intake_audit", "intake_alerts", "intake_links", "platform_audit"]) {
    const dump = JSON.stringify(many(ctx.db, `SELECT * FROM ${table}`));
    assert.ok(!dump.includes("123456789") && !dump.includes("12-3456789"), `${table} must not hold the EIN`);
  }

  const users = many<any>(ctx.db, `SELECT name, email, role, must_change_password FROM users WHERE company_id = ? ORDER BY name`, co.id);
  assert.deepEqual(users.map((u) => [u.email, u.role]).sort(), [["cam@gulfcoast.example", "crew_member"], ["jamie@gulfcoast.example", "owner"], ["lee@gulfcoast.example", "crew_lead"], ["pat@gulfcoast.example", "dispatcher"]]);
  assert.ok(users.every((u) => u.must_change_password === 1), "nobody has a password until they use their invite");
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM invites WHERE company_id = ?`, co.id)!.n, 4);

  const discounts = many<any>(ctx.db, `SELECT name, kind, value, cap, enabled FROM company_discount_types WHERE company_id = ?`, co.id);
  assert.equal(discounts.length, 1);
  assert.deepEqual([discounts[0].name, discounts[0].kind, discounts[0].value, discounts[0].cap, discounts[0].enabled], ["Military / first responder", "percent", 10, 500, 1]);
  const items = many<any>(ctx.db, `SELECT name, unit, unit_price FROM price_book_items WHERE company_id = ? ORDER BY position`, co.id);
  assert.deepEqual(items.map((i) => [i.name, i.unit, i.unit_price]), [["Garage floor coating", "sq ft", 7.25], ["Crack repair", "each", 150]]);

  const pay = one<any>(ctx.db, `SELECT * FROM payment_accounts WHERE company_id = ?`, co.id)!;
  assert.equal(pay.connect_intent, "existing");
  assert.equal(pay.stripe_email, "jamie@gulfcoast.example");
  assert.equal(pay.account_id, null, "nothing is connected until they do it on Stripe");
  assert.deepEqual([pay.accept_card, pay.accept_ach], [1, 1]);

  const a2p = one<any>(ctx.db, `SELECT * FROM a2p_registrations WHERE company_id = ?`, co.id)!;
  assert.equal(a2p.status, "collected");
  assert.equal(a2p.legal_name, "Gulf Coast Coatings LLC");
  assert.equal(a2p.legal_address1, "100 Palafox St");
  assert.equal(a2p.legal_address2, "Suite 4");
  assert.equal(a2p.rep_first_name, "Jamie");
  assert.equal(a2p.rep_mobile.replace(/\D/g, "").slice(-10), "8505550188");
  assert.equal(JSON.parse(a2p.use_cases_json).estimates, true);
  assert.equal(a2p.marketing_texts, 0);
  assert.match(a2p.sample_message_2, /on the way/);
  assert.ok(a2p.consent_at);

  assert.equal(one<any>(ctx.db, `SELECT status FROM subscriptions WHERE company_id = ?`, co.id)!.status, "trialing");
  assert.equal(many(ctx.db, `SELECT 1 FROM intake_files WHERE company_id = ?`, co.id).length, 2);

  // The link is now spent.
  const again = await ctx.app.request(`/intake/${link.secret}`);
  assert.equal(again.status, 410);
  const second = await submit(ctx, link.secret, "x.y", goodBody());
  assert.equal(second.status, 410);
});

test("alerts for Michael, Leo and Sergio are captured and nothing is sent", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const outboxBefore = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM outbox_messages`)!.n;
  const { response } = await filled(ctx, adm.token);
  assert.equal(response.status, 201);
  const alerts = many<any>(ctx.db, `SELECT recipient_name, to_address, from_address, status, reason, body, kind FROM intake_alerts WHERE kind = 'staff_alert' ORDER BY recipient_name`);
  assert.deepEqual(alerts.map((a) => a.recipient_name), ["Leo", "Michael", "Sergio"]);
  assert.deepEqual(alerts.map((a) => a.to_address), ["leoduro.highlevel@gmail.com", "michael@serviceprolink.io", "sergio@goldsharksolutions.com"]);
  assert.ok(alerts.every((a) => a.status === "captured" && /never send email/.test(a.reason)));
  assert.ok(alerts.every((a) => a.from_address === "michael@serviceprolink.io"));
  assert.ok(alerts.every((a) => !/123456789|12-3456789/.test(a.body)), "alerts never carry the EIN");
  assert.match(alerts[0].body, /Gulf Coast Coatings just filled in/);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM outbox_messages`)!.n, outboxBefore, "no company outbox rows either");
  const list = await json(await ctx.app.request("/platform/intake-links", { headers: auth(adm.token) }));
  assert.equal(list.alerts.filter((a: any) => a.kind === "staff_alert").length, 3);
});

test("first sign-in: an invite link from SPL lands the owner on Set up payments, pointed at the Stripe option they picked", async () => {
  for (const [choice, landing, expectIntent] of [["existing", "/onboarding?step=payments", "existing"], ["new", "/onboarding?step=payments", "new"], ["later", "/onboarding", "later"]] as const) {
    resetIntakeRateLimits();
    const ctx = createContext();
    const adm = await admin(ctx);
    const body = goodBody({ payments: { stripe: choice, stripeEmail: choice === "later" ? "" : "jamie@gulfcoast.example", methods: "card", passFee: "no" } });
    const { response } = await filled(ctx, adm.token, body);
    assert.equal(response.status, 201, await response.clone().text());
    const intake = one<{ id: string; company_id: string }>(ctx.db, `SELECT id, company_id FROM onboarding_intakes`)!;
    const owner = one<{ id: string }>(ctx.db, `SELECT id FROM users WHERE company_id = ? AND role = 'owner'`, intake.company_id)!;
    // Staff get the link; a non-admin can't.
    const stranger = await login(ctx.app, "owner@samplecoatings.example");
    assert.equal((await ctx.app.request(`/platform/intakes/${intake.id}/users/${owner.id}/invite`, { method: "POST", headers: auth(stranger.token) })).status, 404);
    const issued = await json(await ctx.app.request(`/platform/intakes/${intake.id}/users/${owner.id}/invite`, { method: "POST", headers: auth(adm.token) }));
    assert.match(issued.inviteUrl, /^http:\/\/web\.test\/invite\//);
    const invite = issued.inviteUrl.split("/invite/")[1];
    const preview = await json(await ctx.app.request(`/public/invites/${invite}`));
    assert.equal(preview.companyName, "Gulf Coast Coatings");
    const accepted = await ctx.app.request(`/public/invites/${invite}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "a long private passphrase" }) });
    assert.equal(accepted.status, 200);
    const session = await json(accepted);
    assert.equal(session.landing, landing, choice);
    // A used invite can't be used twice.
    assert.equal((await ctx.app.request(`/public/invites/${invite}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "another long passphrase" }) })).status, 404);

    const settings = await json(await ctx.app.request("/settings/payments", { headers: auth(session.token) }));
    assert.equal(settings.settings.connectIntent, expectIntent);
    assert.equal(settings.settings.connected, false);
    assert.equal(settings.settings.stripeEmail, choice === "later" ? null : "jamie@gulfcoast.example");
    assert.equal(settings.settings.acceptCard, true);
    assert.equal(settings.settings.acceptAch, false, "card only was chosen");
    assert.equal(settings.settings.passProcessingFees, false);
    const status = await json(await ctx.app.request("/onboarding/status", { headers: auth(session.token) }));
    assert.equal(status.selfServe, true);
    const done = (key: string) => status.steps.find((s: any) => s.key === key).done;
    assert.equal(done("company"), true);
    assert.equal(done("team"), true);
    assert.equal(done("priceBook"), true);
    assert.equal(done("payments"), false);
    assert.equal(status.intake.einLast4, "6789");
    assert.equal(status.intake.textingRegistration, "collected");

    if (choice === "existing") {
      // And the existing-account link still works and keeps what they chose on the form.
      const start = await json(await ctx.app.request("/settings/payments/connect-existing", { method: "POST", headers: auth(session.token) }));
      const url = new URL(start.authorizeUrl);
      const finish = await ctx.app.request("/settings/payments/connect-existing/complete", { method: "POST", headers: auth(session.token), body: JSON.stringify({ code: url.searchParams.get("code"), state: url.searchParams.get("state") }) });
      assert.equal(finish.status, 200);
      const after = (await json(finish)).settings;
      assert.equal(after.connectKind, "existing");
      assert.equal(after.acceptAch, false, "the card-only choice survives connecting");
    }
  }
});

test("a company made from the form is private in the demo: not in the sample switcher, and /auth/demo can't enter it", async () => {
  resetIntakeRateLimits();
  const saved = process.env.DEMO_MODE;
  process.env.DEMO_MODE = "1";
  try {
    const ctx = createContext();
    const adm = await admin(ctx);
    const { response } = await filled(ctx, adm.token);
    assert.equal(response.status, 201, await response.clone().text());
    const co = one<{ id: string }>(ctx.db, `SELECT id FROM companies WHERE created_via = 'intake'`)!;
    const listed = await json(await ctx.app.request("/auth/demo/companies"));
    assert.ok(!listed.companies.some((c: any) => c.companyId === co.id));
    assert.equal((await ctx.app.request(`/auth/demo?company=${co.id}`, { method: "POST" })).status, 404);
  } finally {
    if (saved === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = saved;
  }
});

test("owners don't get another company's data: the new company is its own world", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const { response } = await filled(ctx, adm.token);
  assert.equal(response.status, 201);
  const intake = one<{ id: string; company_id: string }>(ctx.db, `SELECT id, company_id FROM onboarding_intakes`)!;
  const owner = one<{ id: string }>(ctx.db, `SELECT id FROM users WHERE company_id = ? AND role = 'owner'`, intake.company_id)!;
  const issued = await json(await ctx.app.request(`/platform/intakes/${intake.id}/users/${owner.id}/invite`, { method: "POST", headers: auth(adm.token) }));
  const session = await json(await ctx.app.request(`/public/invites/${issued.inviteUrl.split("/invite/")[1]}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "a long private passphrase" }) }));
  assert.equal((await ctx.app.request(`/platform/intakes/${intake.id}`, { headers: auth(session.token) })).status, 404, "an intake customer is not an SPL admin");
  const customers = await json(await ctx.app.request("/customers", { headers: auth(session.token) }));
  assert.equal((customers.customers ?? customers).length, 0);
});

test("anything that looks like a Stripe key, card number, SSN or password is refused, and the link stays usable", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const link = await makeLink(ctx, adm.token);
  const { boot } = await openPage(ctx, link.secret);
  const companies = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM companies`)!.n;
  const cases: [string, (b: Record<string, any>) => void][] = [
    ["a Stripe secret key", (b) => { b.payments.stripeEmail = "jamie@gulfcoast.example"; b.accounts.crmNotes = `my key is ${"sk"}_live_${"a1b2c3d4e5f6g7h8"}`; }],
    ["a webhook secret", (b) => { b.accounts.bookingPreferences = `whsec_${"abcdef123456"}`; }],
    ["a card number", (b) => { b.accounts.crmNotes = "card 4242 4242 4242 4242 exp 12/30"; }],
    ["a card number in one run", (b) => { b.prices.paymentTerms = "pay with 4111111111111111"; }],
    ["a Social Security number", (b) => { b.texting.optInMethod = "my ssn is 123-45-6789 so you can verify"; }],
    ["a password", (b) => { b.accounts.crmNotes = "password: hunter22hunter22"; }],
    ["a bank number", (b) => { b.accounts.crmNotes = "routing number: 021000021"; }],
    ["a password field", (b) => { b.business.password = "hunter22hunter22"; }],
    ["a card field", (b) => { b.payments.cardNumber = "x"; }],
    ["a secret field", (b) => { b.payments.stripeSecretKey = "x"; }],
    ["a nested token field", (b) => { b.accounts.apiToken = "x"; }],
  ];
  for (const [label, mutate] of cases) {
    const body = goodBody();
    mutate(body);
    const res = await submit(ctx, link.secret, boot!.sessionKey, body);
    assert.equal(res.status, 400, `${label} should be refused`);
    assert.equal((await json(res)).error.code, "SECRET_REFUSED", label);
  }
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM companies`)!.n, companies, "nothing was created");
  const rejected = many<any>(ctx.db, `SELECT detail FROM intake_audit WHERE action = 'submit_rejected'`);
  assert.equal(rejected.length, cases.length);
  assert.ok(!JSON.stringify(rejected).includes("hunter22") && !JSON.stringify(rejected).includes("4242") && !JSON.stringify(rejected).includes("a1b2c3d4"), "the audit log doesn't copy what was refused");
  // A clean submission still works afterwards. A 10-digit phone and a 9-digit EIN are not card numbers.
  const ok = await submit(ctx, link.secret, boot!.sessionKey, goodBody());
  assert.equal(ok.status, 201, await ok.clone().text());
});

test("validation: plain-English errors that name the field, and nothing is created on a bad form", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const link = await makeLink(ctx, adm.token);
  const { boot } = await openPage(ctx, link.secret);
  const bad = goodBody();
  bad.business.ein = "00-1234567";
  bad.business.email = "nope";
  bad.crew = [{ name: "Pat Office", email: "pat@gulfcoast.example", role: "Office" }];
  bad.payments = { stripe: "existing", stripeEmail: "", methods: "both", passFee: "no" };
  bad.consent = { a2p: true, accuracy: false, use: true };
  bad.branding.logo = { name: "evil.svg", type: "image/svg+xml", dataBase64: Buffer.from("<svg onload=alert(1)></svg>").toString("base64") };
  const res = await submit(ctx, link.secret, boot!.sessionKey, bad);
  assert.equal(res.status, 400);
  const body = await json(res);
  assert.equal(body.error.code, "INTAKE_INVALID");
  const fields = body.error.details.fields as Record<string, string>;
  for (const key of ["business.ein", "business.email", "crew.owner", "payments.stripeEmail", "consent", "branding.logo"]) assert.ok(fields[key], `expected an error for ${key}: ${JSON.stringify(fields)}`);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM companies WHERE created_via = 'intake'`)!.n, 0);
  assert.equal(one<any>(ctx.db, `SELECT submitted_at FROM intake_links WHERE id = ?`, link.id)!.submitted_at, null, "a bad form doesn't use up the link");
  // Duplicate emails, bad deposit, bad discount.
  const dupe = goodBody();
  dupe.crew[1].email = dupe.crew[0].email;
  dupe.prices.depositPercent = 150;
  dupe.prices.discounts = [{ name: "Vet", percent: 500, cap: 0 }];
  const res2 = await submit(ctx, link.secret, boot!.sessionKey, dupe);
  assert.equal(res2.status, 400);
  const f2 = (await json(res2)).error.details.fields as Record<string, string>;
  assert.ok(f2["crew[1].email"] && f2["prices.depositPercent"] && f2["prices.discounts[0].percent"], JSON.stringify(f2));
  // Garbage body.
  const junk = await ctx.app.request(`/public/intake/${link.secret}/submit`, { method: "POST", headers: { "content-type": "application/json", "x-intake-session": boot!.sessionKey }, body: "not json" });
  assert.equal(junk.status, 400);
});

test("the signed session key is required, tied to its own link, expires, and can be refreshed", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const a = await makeLink(ctx, adm.token);
  const b = await makeLink(ctx, adm.token, { companyName: "Other Co" });
  const pageA = (await openPage(ctx, a.secret)).boot!;
  const pageB = (await openPage(ctx, b.secret)).boot!;
  assert.equal((await submit(ctx, a.secret, "", goodBody())).status, 401);
  assert.equal((await submit(ctx, a.secret, `${pageA.sessionKey}x`, goodBody())).status, 401, "tampered");
  assert.equal((await submit(ctx, a.secret, pageB.sessionKey, goodBody())).status, 401, "a key from another link");
  assert.equal((await submit(ctx, "short", pageA.sessionKey, goodBody())).status, 404);
  ctx.now.value = new Date(ctx.now.value.getTime() + 7 * 3600_000);
  assert.equal((await submit(ctx, a.secret, pageA.sessionKey, goodBody())).status, 401, "expired after 6 hours");
  const fresh = await json(await ctx.app.request(`/public/intake/${a.secret}/session`, { method: "POST" }));
  const ok = await submit(ctx, a.secret, fresh.sessionKey, goodBody());
  assert.equal(ok.status, 201, await ok.clone().text());
  assert.equal((await ctx.app.request(`/public/intake/${a.secret}/session`, { method: "POST" })).status, 410, "no new keys once the link is used");
});

test("a revoked link stops working; the submit, page and session all say so", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const link = await makeLink(ctx, adm.token);
  const { boot } = await openPage(ctx, link.secret);
  assert.equal((await ctx.app.request(`/platform/intake-links/${link.id}/revoke`, { method: "POST", headers: auth(adm.token) })).status, 200);
  assert.equal((await ctx.app.request(`/intake/${link.secret}`)).status, 404);
  assert.equal((await submit(ctx, link.secret, boot!.sessionKey, goodBody())).status, 404);
  assert.equal((await ctx.app.request(`/public/intake/${link.secret}/session`, { method: "POST" })).status, 404);
  const list = await json(await ctx.app.request("/platform/intake-links", { headers: auth(adm.token) }));
  assert.equal(list.links[0].status, "revoked");
  assert.equal(list.links[0].url, null);
});

test("rate limits: page opens, session refreshes and submissions slow down after too many tries", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const link = await makeLink(ctx, adm.token);
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    resetIntakeRateLimits();
    let blockedAt = 0;
    for (let i = 1; i <= 60; i += 1) {
      const res = await ctx.app.request(`/intake/${link.secret}`, { headers: { "fly-client-ip": "203.0.113.9" } });
      if (res.status === 429) { blockedAt = i; break; }
    }
    assert.equal(blockedAt, 41, "40 opens per 10 minutes per address");
    // Another address is not affected.
    assert.equal((await ctx.app.request(`/intake/${link.secret}`, { headers: { "fly-client-ip": "203.0.113.10" } })).status, 200);
    resetIntakeRateLimits();
    const { boot } = await openPage(ctx, link.secret);
    let sub = 0;
    for (let i = 1; i <= 20; i += 1) {
      const res = await ctx.app.request(`/public/intake/${link.secret}/submit`, { method: "POST", headers: { "content-type": "application/json", "x-intake-session": boot!.sessionKey, "fly-client-ip": "198.51.100.7" }, body: JSON.stringify({}) });
      if (res.status === 429) { sub = i; break; }
      assert.equal(res.status, 400);
    }
    assert.equal(sub, 11, "10 tries per link per hour");
  } finally {
    process.env.NODE_ENV = saved;
    resetIntakeRateLimits();
  }
});

test("the EIN: masked everywhere, revealed only to an SPL admin with a reason, and every reveal is on the record", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const { response } = await filled(ctx, adm.token);
  assert.equal(response.status, 201);
  const intake = one<{ id: string; company_id: string }>(ctx.db, `SELECT id, company_id FROM onboarding_intakes`)!;
  const detailRes = await ctx.app.request(`/platform/intakes/${intake.id}`, { headers: auth(adm.token) });
  const detailText = await detailRes.text();
  assert.equal(detailRes.status, 200);
  assert.ok(!detailText.includes("123456789") && !detailText.includes("12-3456789"));
  const detail = JSON.parse(detailText);
  assert.equal(detail.einMasked, "\u2022\u2022-\u2022\u2022\u20226789");
  assert.equal(detail.texting.legal_name, "Gulf Coast Coatings LLC");
  assert.equal(detail.payments.intent, "existing");
  assert.equal(detail.users.length, 4);
  assert.equal(detail.files.length, 2);
  assert.equal(detail.alerts.length, 3);
  // A company owner's own settings never show the full EIN either.
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  assert.equal((await ctx.app.request(`/platform/intakes/${intake.id}/reveal-ein`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ reason: "curious" }) })).status, 404);
  assert.equal((await ctx.app.request(`/platform/intakes/${intake.id}/reveal-ein`, { method: "POST", headers: auth(adm.token), body: JSON.stringify({}) })).status, 400, "a reason is required");
  const reveal = await ctx.app.request(`/platform/intakes/${intake.id}/reveal-ein`, { method: "POST", headers: auth(adm.token), body: JSON.stringify({ reason: "Submitting the texting brand registration" }) });
  assert.equal(reveal.status, 200);
  assert.equal(reveal.headers.get("cache-control"), "no-store");
  assert.equal((await json(reveal)).ein, EIN);
  const trail = many<any>(ctx.db, `SELECT actor, action, detail FROM intake_audit WHERE action = 'ein_revealed'`);
  assert.equal(trail.length, 1);
  assert.equal(trail[0].actor, adm.user.id);
  assert.ok(!trail[0].detail.includes("123456789"));
  const file = detail.files.find((f: any) => f.kind === "logo");
  const download = await ctx.app.request(`/platform/intakes/${intake.id}/files/${file.id}`, { headers: auth(adm.token) });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "image/png");
  assert.equal((await ctx.app.request(`/platform/intakes/${intake.id}/files/${file.id}`, { headers: auth(owner.token) })).status, 404);
  assert.ok(many<any>(ctx.db, `SELECT 1 FROM intake_audit WHERE action = 'file_downloaded'`).length === 1);
});

test("your own terms are saved as version 1 on top of the starter, a free-access link grants free access, and a bad file type is refused", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const body = goodBody();
  body.prices.terms = "1. We do the work described in the option you approve.\n2. Payment is due as stated on the estimate.\n3. Colors are a guide.";
  const { response } = await filled(ctx, adm.token, body, { freeAccess: true });
  assert.equal(response.status, 201, await response.clone().text());
  const co = one<any>(ctx.db, `SELECT id, terms_text FROM companies WHERE created_via = 'intake'`)!;
  assert.match(co.terms_text, /^1\. We do the work/);
  const versions = many<any>(ctx.db, `SELECT version, body FROM terms_versions WHERE company_id = ? ORDER BY version`, co.id);
  assert.equal(versions.length, 2);
  assert.equal(versions[1].version, 2);
  assert.equal(one<any>(ctx.db, `SELECT plan, status FROM subscriptions WHERE company_id = ?`, co.id)!.plan, "partner");

  const link = await makeLink(ctx, adm.token, { companyName: "Photo Test Co" });
  const { boot } = await openPage(ctx, link.secret);
  const evil = goodBody();
  evil.branding.photos = [{ name: "notes.txt", type: "text/plain", dataBase64: Buffer.from("hello there, this is not an image at all").toString("base64") }];
  evil.crew = [{ name: "Jo Owner", email: "jo@photo.example", role: "Owner / admin" }];
  const res = await submit(ctx, link.secret, boot!.sessionKey, evil);
  assert.equal(res.status, 400);
  assert.ok((await json(res)).error.details.fields["branding.photos"]);
});

test("a fresh install with no price items, no discount and 'unsure' still builds a working company", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const adm = await admin(ctx);
  const body = goodBody();
  body.prices = { depositPercent: "", discounts: [], paymentTerms: "", careNote: "", terms: "", items: [] };
  body.payments = { stripe: "unsure", stripeEmail: "", methods: "both", passFee: "unsure" };
  body.branding = { primaryColor: "", secondaryColor: "", tagline: "", logo: null, photos: [] };
  body.business.shopDifferent = false;
  body.business.shopAddress = null;
  const { response } = await filled(ctx, adm.token, body);
  assert.equal(response.status, 201, await response.clone().text());
  const co = one<any>(ctx.db, `SELECT * FROM companies WHERE created_via = 'intake'`)!;
  assert.equal(co.address1, "100 Palafox St, Suite 4");
  assert.equal(co.estimate_deposit_percent, null);
  assert.equal(co.logo_data_url, null);
  assert.equal(co.pass_processing_fees, 0);
  assert.equal(many(ctx.db, `SELECT 1 FROM price_book_items WHERE company_id = ?`, co.id).length, 0);
  assert.equal(many(ctx.db, `SELECT 1 FROM company_discount_types WHERE company_id = ?`, co.id).length, 0);
  assert.equal(one<any>(ctx.db, `SELECT connect_intent FROM payment_accounts WHERE company_id = ?`, co.id)!.connect_intent, "unsure");
});

async function signupOwner(ctx: Ctx, companyName: string, ownerName: string, email: string, password = "a solid test password") {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName, ownerName, email, password, acceptTerms: true, timezone: "America/Chicago" }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  const body = await json<{ token: string; companyId: string; user: { id: string } }>(response);
  return { ...body, password };
}

test("signup emails a private intake link (captured, not sent) and starts a trial that is not started yet (clock waits for texting)", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const created = await signupOwner(ctx, "Bay Breeze Coatings", "Jamie Rivera", "jamie@baybreeze.example");
  const sub = one<{ plan: string; status: string; trial_ends_at: string }>(ctx.db, `SELECT plan, status, trial_ends_at FROM subscriptions WHERE company_id = ?`, created.companyId)!;
  assert.equal(sub.status, "trialing");
  assert.equal(sub.trial_ends_at, null);
  assert.equal(sub.status, "trialing");
  const link = one<any>(ctx.db, `SELECT * FROM intake_links WHERE company_id = ?`, created.companyId)!;
  assert.equal(link.source, "signup");
  assert.equal(link.submitted_at, null);
  const mail = one<any>(ctx.db, `SELECT * FROM intake_alerts WHERE kind = 'client_link' AND company_id = ?`, created.companyId)!;
  assert.equal(mail.to_address, "jamie@baybreeze.example");
  assert.equal(mail.from_address, "michael@serviceprolink.io");
  assert.equal(mail.status, "captured");
  assert.match(mail.reason, /never send email/);
  assert.equal(mail.subject, "Your setup form for the SPL Field app");
  assert.match(mail.body, /^Hi Jamie,/);
  assert.match(mail.body, /first month is free/);
  assert.match(mail.body, /starts when texting is turned on/);
  assert.doesNotMatch(mail.body, /walk on it in 24|drive on it in 48|24 hours, drive/i);
  assert.match(mail.body, /Stripe/);
  const token = /\/intake\/([A-Za-z0-9_-]{40,})/.exec(mail.body)?.[1];
  assert.ok(token);
  assert.match(mail.body, new RegExp(`/intake/${token}`));
  // The signup response does not leak the private token.
  assert.ok(!JSON.stringify(created).includes(token!));
  const adm = await admin(ctx);
  const list = await json<{ links: any[]; alerts: any[] }>(await ctx.app.request("/platform/intake-links", { headers: auth(adm.token) }));
  const row = list.links.find((l) => l.companyId === created.companyId);
  assert.equal(row.source, "signup");
  assert.equal(row.canResend, true);
  assert.ok(row.url.includes(token));
  const resend = await json<{ to: string; status: string; sent: boolean; subject: string }>(await ctx.app.request(`/platform/intake-links/${row.id}/resend`, { method: "POST", headers: auth(adm.token) }));
  assert.equal(resend.to, "jamie@baybreeze.example");
  assert.equal(resend.sent, false);
  assert.equal(resend.status, "captured");
  assert.equal(many(ctx.db, `SELECT 1 FROM intake_alerts WHERE kind = 'client_link' AND company_id = ?`, created.companyId).length, 2);
  // Admin-made links can still be revoked; signup link too.
  const revoke = await ctx.app.request(`/platform/intake-links/${row.id}/revoke`, { method: "POST", headers: auth(adm.token) });
  assert.equal(revoke.status, 200);
  assert.equal((await ctx.app.request(`/intake/${token}`)).status, 404);
});

test("filling the form after signup updates that company and keeps the owner's password and unstarted trial", async () => {
  resetIntakeRateLimits();
  const ctx = createContext();
  const created = await signupOwner(ctx, "Bay Breeze Coatings", "Jamie Rivera", "jamie@baybreeze.example");
  const trialBefore = one<{ trial_ends_at: string; status: string }>(ctx.db, `SELECT trial_ends_at, status FROM subscriptions WHERE company_id = ?`, created.companyId)!;
  const companiesBefore = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM companies`)!.n;
  const mail = one<any>(ctx.db, `SELECT body FROM intake_alerts WHERE kind = 'client_link' AND company_id = ? ORDER BY created_at`, created.companyId)!;
  const token = /\/intake\/([A-Za-z0-9_-]{40,})/.exec(mail.body)![1];
  const { boot } = await openPage(ctx, token);
  const body = goodBody();
  body.business.dba = "Bay Breeze Coatings";
  body.business.legalName = "Bay Breeze Coatings LLC";
  body.business.email = "jamie@baybreeze.example";
  body.crew[0] = { name: "Jamie Rivera", email: "jamie@baybreeze.example", role: "Owner / admin" };
  body.payments = { stripe: "new", stripeEmail: "jamie@baybreeze.example", methods: "both", passFee: "yes" };
  const response = await submit(ctx, token, boot!.sessionKey, body);
  assert.equal(response.status, 201, await response.clone().text());
  const payload = await json<{ alreadyHasLogin: boolean; companyName: string }>(response);
  assert.equal(payload.alreadyHasLogin, true);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM companies`)!.n, companiesBefore, "does not create a second company");
  const co = one<any>(ctx.db, `SELECT * FROM companies WHERE id = ?`, created.companyId)!;
  assert.equal(co.name, "Bay Breeze Coatings");
  assert.equal(co.legal_name, "Bay Breeze Coatings LLC");
  assert.equal(co.created_via, "signup");
  assert.equal(co.address1, "55 Shop Rd");
  assert.equal(co.ein_last4, "6789");
  const pay = one<any>(ctx.db, `SELECT * FROM payment_accounts WHERE company_id = ?`, created.companyId)!;
  assert.equal(pay.connect_intent, "new");
  assert.equal(pay.stripe_email, "jamie@baybreeze.example");
  const trialAfter = one<{ trial_ends_at: string; status: string; plan: string }>(ctx.db, `SELECT trial_ends_at, status, plan FROM subscriptions WHERE company_id = ?`, created.companyId)!;
  assert.equal(trialAfter.status, "trialing");
  assert.equal(trialAfter.trial_ends_at, trialBefore.trial_ends_at);
  // Same password still works.
  const login = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "jamie@baybreeze.example", password: created.password, companyId: created.companyId }) });
  assert.equal(login.status, 200, await login.clone().text());
  const staff = many<any>(ctx.db, `SELECT recipient_name, to_address, status, kind FROM intake_alerts WHERE intake_id IS NOT NULL AND kind = 'staff_alert' ORDER BY recipient_name`);
  assert.deepEqual(staff.map((a) => [a.recipient_name, a.to_address, a.status]), [
    ["Leo", "leoduro.highlevel@gmail.com", "captured"],
    ["Michael", "michael@serviceprolink.io", "captured"],
    ["Sergio", "sergio@goldsharksolutions.com", "captured"],
  ]);
});

test("INTAKE_ALERT_EMAILS overrides the default staff list and still captures only", async () => {
  resetIntakeRateLimits();
  const previous = process.env.INTAKE_ALERT_EMAILS;
  process.env.INTAKE_ALERT_EMAILS = "michael@serviceprolink.io, extras@example.com";
  try {
    const ctx = createContext();
    const adm = await admin(ctx);
    const { response } = await filled(ctx, adm.token);
    assert.equal(response.status, 201);
    const alerts = many<any>(ctx.db, `SELECT to_address, status FROM intake_alerts WHERE kind = 'staff_alert' ORDER BY to_address`);
    assert.deepEqual(alerts.map((a) => [a.to_address, a.status]), [["extras@example.com", "captured"], ["michael@serviceprolink.io", "captured"]]);
  } finally {
    if (previous === undefined) delete process.env.INTAKE_ALERT_EMAILS;
    else process.env.INTAKE_ALERT_EMAILS = previous;
  }
});
