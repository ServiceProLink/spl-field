import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { resetMilitaryMoveLimits } from "../src/dealsteward/militaryMove";
import { buildMovePlan, parseMoveAnswers } from "../src/dealsteward/militaryMovePlan";
import { login, auth, createContext } from "./helpers";
import { DAWN_EMAIL } from "../src/seed";

type Ctx = ReturnType<typeof createContext>;

async function session(ctx: Ctx, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

async function json(response: Response) {
  return (await response.json()) as Record<string, any>;
}

function post(ctx: Ctx, path: string, body: unknown, token?: string) {
  return ctx.app.request(path, { method: "POST", headers: token ? auth(token) : { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function enabledLink(ctx: Ctx, persona = "jordan") {
  const token = await session(ctx, persona);
  const link = (await json(await ctx.app.request("/dealsteward/military-move/link", { headers: auth(token) }))).link as { code: string };
  const on = await ctx.app.request("/dealsteward/military-move/link", { method: "PATCH", headers: auth(token), body: JSON.stringify({ enabled: true, displayName: "Harbor & Pine Realty" }) });
  assert.equal(on.status, 200);
  return { token, code: link.code };
}

const OWNER = {
  propertyAddress: "4120 Bayou Boulevard, Pensacola, FL",
  moveDate: "2027-03-15",
  ordersDate: "2026-12-20",
  installation: "nas_pensacola",
  housingStatus: "own",
  intent: "unsure",
  loanType: "va",
  estimatedPrice: "350000",
  mortgagePayoff: "250000",
  estimatedMonthlyRent: "2200",
  monthlyOwnershipCost: "1800",
  managementFeePercent: "10",
  prepDays: "14",
  marketDays: "30",
  closingDays: "30",
  daysBeforeMoveToClose: "0",
  propertyState: "FL",
};

test("Military Move Planner routes are off unless DEALSTEWARD_MILITARY_MOVE=1", async () => {
  const previous = process.env.DEALSTEWARD_MILITARY_MOVE;
  delete process.env.DEALSTEWARD_MILITARY_MOVE;
  try {
    const ctx = createContext();
    ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
    const jordan = await session(ctx, "jordan");
    assert.equal((await ctx.app.request("/dealsteward/military-move/link", { headers: auth(jordan) })).status, 404);
    assert.equal((await ctx.app.request("/dealsteward/military-move/submissions", { headers: auth(jordan) })).status, 404);
    assert.equal((await ctx.app.request("/dealsteward/military-move/public/abcdefgh")).status, 404);
    assert.equal((await post(ctx, "/dealsteward/military-move/public/abcdefgh/preview", OWNER)).status, 404);
    assert.equal((await post(ctx, "/dealsteward/military-move/public/abcdefgh/submit", OWNER)).status, 404);
  } finally {
    if (previous === undefined) delete process.env.DEALSTEWARD_MILITARY_MOVE;
    else process.env.DEALSTEWARD_MILITARY_MOVE = previous;
  }
});

test("timeline works backward from the move date using only the windows entered", () => {
  const answers = parseMoveAnswers(OWNER);
  const plan = buildMovePlan(answers, "2026-12-30");
  const byKey = Object.fromEntries(plan.timeline.map((step) => [step.key, step.date]));
  assert.equal(byKey.close, "2027-03-15");
  const noGap = buildMovePlan(parseMoveAnswers({ ...OWNER, daysBeforeMoveToClose: "" }), "2026-12-30");
  assert.equal(noGap.timeline.find((step) => step.key === "close")!.date, null);
  assert.equal(noGap.warnings.some((warning) => warning.includes("planning windows are blank")), true);
  assert.equal(byKey.contract, "2027-02-13");
  assert.equal(byKey.list, "2027-01-14");
  assert.equal(byKey.prep, "2026-12-31");
  assert.equal(plan.timelineUsesEnteredWindows, true);
  assert.equal(plan.daysUntilMove, 75);

  const noWindows = buildMovePlan(parseMoveAnswers({ ...OWNER, prepDays: "", marketDays: "", closingDays: "", daysBeforeMoveToClose: "" }), "2026-12-30");
  assert.equal(noWindows.timelineUsesEnteredWindows, false);
  assert.equal(noWindows.timeline.filter((step) => ["prep", "list", "contract", "close"].includes(step.key)).every((step) => step.date === null), true);

  const late = buildMovePlan(answers, "2027-01-20");
  assert.equal(late.warnings.some((warning) => warning.includes("before today")), true);
});

test("sell and rent estimates use entered numbers only and say what is not included", () => {
  const plan = buildMovePlan(parseMoveAnswers(OWNER), "2026-12-30");
  assert.ok(plan.sell);
  // 350,000 - 250,000 payoff - Florida deed doc stamps at $0.70 per $100 (2,450)
  assert.equal(plan.sell!.estimatedNet, 350000 - 250000 - 2450);
  assert.equal(plan.sell!.notIncluded.includes("real estate commissions"), true);
  const withCommission = buildMovePlan(parseMoveAnswers({ ...OWNER, commissionPercent: "5" }), "2026-12-30");
  assert.equal(withCommission.sell!.estimatedNet, 350000 - 250000 - 2450 - 17500);
  assert.equal(withCommission.sell!.notIncluded.includes("real estate commissions"), false);
  const noPayoff = buildMovePlan(parseMoveAnswers({ ...OWNER, mortgagePayoff: "" }), "2026-12-30");
  assert.equal(noPayoff.sell!.estimatedNet, null);
  const noMortgage = buildMovePlan(parseMoveAnswers({ ...OWNER, mortgagePayoff: "", loanType: "none" }), "2026-12-30");
  assert.equal(noMortgage.sell!.estimatedNet, 350000 - 2450);
  const outOfState = buildMovePlan(parseMoveAnswers({ ...OWNER, propertyState: "other" }), "2026-12-30");
  assert.equal(outOfState.sell!.estimatedNet, 100000);
  assert.equal(outOfState.sell!.lines.some((line) => line.label.includes("Florida")), false);
  const miami = buildMovePlan(parseMoveAnswers({ ...OWNER, miamiDade: true }), "2026-12-30");
  assert.equal(miami.sell!.estimatedNet, 350000 - 250000 - 2100);
  assert.match(plan.sell!.label, /estimate/i);
  assert.ok(plan.rent);
  assert.equal(plan.rent!.managementFee, 220);
  assert.equal(plan.rent!.estimatedMonthlyCashFlow, 2200 - 220 - 1800);
  assert.equal(plan.rent!.estimatedTwelveMonthCashFlow, 180 * 12);
  const rentOnly = buildMovePlan(parseMoveAnswers({ ...OWNER, monthlyOwnershipCost: "" }), "2026-12-30");
  assert.equal(rentOnly.rent!.estimatedMonthlyCashFlow, null);
  assert.match(plan.rent!.label, /estimate/i);

  const none = buildMovePlan(parseMoveAnswers({ ...OWNER, estimatedPrice: "", estimatedMonthlyRent: "" }), "2026-12-30");
  assert.equal(none.sell, null);
  assert.equal(none.rent, null);
});

test("VA, SCRA and property manager notes appear for the right answers and cite sources", () => {
  const owner = buildMovePlan(parseMoveAnswers(OWNER), "2026-12-30");
  const keys = owner.notes.map((note) => note.key);
  assert.equal(keys.includes("va_assumption"), true);
  assert.equal(keys.includes("property_manager"), true);
  assert.equal(keys.includes("scra"), false);
  assert.equal(owner.sources.some((source) => source.url.includes("va.gov")), true);

  const renter = buildMovePlan(parseMoveAnswers({ ...OWNER, housingStatus: "rent" }), "2026-12-30");
  assert.equal(renter.notes.some((note) => note.key === "scra"), true);
  assert.match(renter.notes.find((note) => note.key === "scra")!.body, /30 days after the next rent due date/);
  assert.match(renter.notes.find((note) => note.key === "scra")!.body, /copy of the military orders/);
  const civilianRenter = buildMovePlan(parseMoveAnswers({ ...OWNER, housingStatus: "rent", installation: "not_military" }), "2026-12-30");
  assert.equal(civilianRenter.notes.some((note) => note.key === "scra" || note.key === "pcs_help"), false);
  assert.equal(renter.sell, null);
  assert.equal(renter.checklists[0].title, "Moving from a rental");

  const other = buildMovePlan(parseMoveAnswers({ ...OWNER, loanType: "other", intent: "sell" }), "2026-12-30");
  assert.equal(other.notes.some((note) => note.key.startsWith("va_")), false);
  assert.equal(other.disclaimers.some((line) => line.includes("Not affiliated with or endorsed")), true);
});

test("bad input is rejected", () => {
  assert.throws(() => parseMoveAnswers({ ...OWNER, moveDate: "2027-02-30" }));
  assert.throws(() => parseMoveAnswers({ ...OWNER, propertyAddress: "" }));
  assert.throws(() => parseMoveAnswers({ ...OWNER, estimatedPrice: "-5" }));
  assert.throws(() => parseMoveAnswers({ ...OWNER, prepDays: "3.5" }));
});

test("agent link starts off, public page needs it on, and a consented owner plan becomes a Military Move Planner lead with a draft listing", async () => {
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  resetMilitaryMoveLimits();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");

  const first = await json(await ctx.app.request("/dealsteward/military-move/link", { headers: auth(jordan) }));
  assert.equal(first.link.enabled, false);
  const code = first.link.code as string;
  assert.equal((await ctx.app.request(`/dealsteward/military-move/public/${code}`)).status, 404);

  const on = await json(await ctx.app.request("/dealsteward/military-move/link", { method: "PATCH", headers: auth(jordan), body: JSON.stringify({ enabled: true, displayName: "Jordan Hale, Harbor & Pine", brandColor: "#123456" }) }));
  assert.equal(on.link.enabled, true);
  const config = await json(await ctx.app.request(`/dealsteward/military-move/public/${code}`));
  assert.equal(config.branding.displayName, "Jordan Hale, Harbor & Pine");
  assert.equal(config.branding.brandColor, "#123456");
  assert.match(config.smsConsentText, /Consent is not a condition/);
  assert.match(config.smsConsentText, /from Jordan Hale at Harbor & Pine Realty about/);
  assert.equal(config.installations.some((item: { label: string }) => item.label === "NAS Pensacola"), true);
  assert.equal("companyId" in config, false);

  const badColor = await ctx.app.request("/dealsteward/military-move/link", { method: "PATCH", headers: auth(jordan), body: JSON.stringify({ brandColor: "red" }) });
  assert.equal(badColor.status, 400);

  const qr = await ctx.app.request("/dealsteward/military-move/qr.svg?origin=http://localhost:4313", { headers: auth(jordan) });
  assert.equal(qr.status, 200);
  assert.match(await qr.text(), /<svg/);

  const before = ctx.db.prepare("SELECT COUNT(*) AS n FROM dealsteward_military_move_submissions").get() as { n: number };
  const preview = await json(await post(ctx, `/dealsteward/military-move/public/${code}/preview`, OWNER));
  assert.equal(preview.plan.timeline.length > 3, true);
  const after = ctx.db.prepare("SELECT COUNT(*) AS n FROM dealsteward_military_move_submissions").get() as { n: number };
  assert.equal(after.n, before.n);

  const dealsBefore = (ctx.db.prepare("SELECT COUNT(*) AS n FROM deals").get() as { n: number }).n;
  const anon = await post(ctx, `/dealsteward/military-move/public/${code}/submit`, OWNER);
  assert.equal(anon.status, 400);
  assert.equal((ctx.db.prepare("SELECT COUNT(*) AS n FROM deals").get() as { n: number }).n, dealsBefore);

  const sent = await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Sam Carter", email: "sam@example.com", phone: "(850) 555-0142", smsConsent: true });
  assert.equal(sent.status, 201, await sent.clone().text());
  const sentBody = await json(sent);
  assert.equal(sentBody.sentToAgent, true);

  const submission = ctx.db.prepare("SELECT * FROM dealsteward_military_move_submissions WHERE id = ?").get(sentBody.submissionId) as Record<string, any>;
  assert.ok(submission.deal_id);
  assert.ok(submission.listing_id);
  assert.equal(submission.sms_consent, 1);
  assert.equal(submission.sms_consent_text, config.smsConsentText);
  assert.ok(submission.sms_consent_at);

  const deal = ctx.db.prepare("SELECT * FROM deals WHERE id = ?").get(submission.deal_id) as Record<string, any>;
  assert.equal(deal.lead_source, "Military Move Planner");
  assert.equal(deal.side, "seller");
  assert.equal(deal.stage, "lead");
  assert.equal(deal.company_id, "co_ds_demo");
  const party = ctx.db.prepare("SELECT * FROM deal_parties WHERE deal_id = ? AND role = 'seller'").get(submission.deal_id) as Record<string, any>;
  assert.equal(party.name, "Sam Carter");
  assert.equal(party.sms_consent_status, "granted");
  const listing = ctx.db.prepare("SELECT * FROM listings WHERE id = ?").get(submission.listing_id) as Record<string, any>;
  assert.equal(listing.status, "coming_soon");
  assert.equal(listing.deal_id, submission.deal_id);
  assert.equal(listing.list_price, 350000);
  const update = ctx.db.prepare("SELECT body FROM listing_seller_updates WHERE listing_id = ?").get(submission.listing_id) as { body: string };
  assert.match(update.body, /Military Move Planner/);

  const leads = await json(await ctx.app.request("/dealsteward/deals", { headers: auth(jordan) }));
  assert.equal(JSON.stringify(leads).includes(submission.deal_id), true);

  const list = await json(await ctx.app.request("/dealsteward/military-move/submissions", { headers: auth(jordan) }));
  assert.equal(list.submissions.length, 1);
  const mine = list.submissions.find((row: { id: string }) => row.id === sentBody.submissionId);
  assert.equal(mine.source, "Military Move Planner");
  assert.equal(mine.installationLabel, "NAS Pensacola");
});

test("consent is not recorded without a phone or when unchecked, and renters become relocation leads without a listing", async () => {
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  resetMilitaryMoveLimits();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const { token, code } = await enabledLink(ctx);

  const unchecked = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "No Consent", phone: "8505550100", smsConsent: false }));
  const row1 = ctx.db.prepare("SELECT deal_id, sms_consent FROM dealsteward_military_move_submissions WHERE id = ?").get(unchecked.submissionId) as { deal_id: string; sms_consent: number };
  assert.equal(row1.sms_consent, 0);
  const party1 = ctx.db.prepare("SELECT sms_consent_status FROM deal_parties WHERE deal_id = ?").get(row1.deal_id) as { sms_consent_status: string };
  assert.equal(party1.sms_consent_status, "unknown");

  const emailOnly = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Email Only", email: "only@example.com", smsConsent: true }));
  const row2 = ctx.db.prepare("SELECT sms_consent FROM dealsteward_military_move_submissions WHERE id = ?").get(emailOnly.submissionId) as { sms_consent: number };
  assert.equal(row2.sms_consent, 0);

  const renter = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, housingStatus: "rent", name: "Renting Family", email: "rent@example.com" }));
  const row3 = ctx.db.prepare("SELECT deal_id, listing_id FROM dealsteward_military_move_submissions WHERE id = ?").get(renter.submissionId) as { deal_id: string; listing_id: string | null };
  assert.equal(row3.listing_id, null);
  const deal3 = ctx.db.prepare("SELECT side, lead_source FROM deals WHERE id = ?").get(row3.deal_id) as { side: string; lead_source: string };
  assert.equal(deal3.side, "buyer");
  assert.equal(deal3.lead_source, "Military Move Planner");

  const nameOnly = await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Name Only" });
  assert.equal(nameOnly.status, 400);
  const honeypot = await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, website: "spam" });
  assert.equal(honeypot.status, 400);

  const list = await json(await ctx.app.request("/dealsteward/military-move/submissions", { headers: auth(token) }));
  assert.equal(list.submissions.length, 3);
});

test("submissions stay with the agent and brokerage, and SPL Field users cannot see them", async () => {
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  resetMilitaryMoveLimits();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const { code } = await enabledLink(ctx, "jordan");
  const sent = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Private", email: "private@example.com" }));

  const priya = await session(ctx, "priya");
  const priyaList = await json(await ctx.app.request("/dealsteward/military-move/submissions", { headers: auth(priya) }));
  assert.equal(priyaList.submissions.length, 0);
  assert.equal((await ctx.app.request(`/dealsteward/military-move/submissions/${sent.submissionId}`, { headers: auth(priya) })).status, 404);

  const maya = await session(ctx, "maya");
  const mayaList = await json(await ctx.app.request("/dealsteward/military-move/submissions", { headers: auth(maya) }));
  assert.equal(mayaList.submissions.length, 1);
  assert.equal((await ctx.app.request(`/dealsteward/military-move/submissions/${sent.submissionId}`, { headers: auth(maya) })).status, 200);

  const dawn = await login(ctx.app, DAWN_EMAIL);
  const fortressList = await json(await ctx.app.request("/dealsteward/military-move/submissions", { headers: auth(dawn.token) }));
  assert.equal(fortressList.submissions.length, 0);
  assert.equal((await ctx.app.request(`/dealsteward/military-move/submissions/${sent.submissionId}`, { headers: auth(dawn.token) })).status, 404);
  assert.equal((await ctx.app.request("/dealsteward/military-move/submissions")).status, 401);
});

test("a phone that opted out earlier is not marked as consenting again", async () => {
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  resetMilitaryMoveLimits();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const { code } = await enabledLink(ctx);
  const first = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Stopped", phone: "8505550177", smsConsent: true }));
  const firstDeal = (ctx.db.prepare("SELECT deal_id FROM dealsteward_military_move_submissions WHERE id = ?").get(first.submissionId) as { deal_id: string }).deal_id;
  ctx.db.prepare("UPDATE deal_parties SET sms_consent_status = 'opted_out', sms_opted_out_at = ? WHERE deal_id = ?").run(ctx.now.value.toISOString(), firstDeal);
  const again = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Stopped", phone: "8505550177", smsConsent: true }));
  const row = ctx.db.prepare("SELECT deal_id, sms_consent FROM dealsteward_military_move_submissions WHERE id = ?").get(again.submissionId) as { deal_id: string; sms_consent: number };
  const party = ctx.db.prepare("SELECT sms_consent_status, sms_opted_out_at FROM deal_parties WHERE deal_id = ?").get(row.deal_id) as { sms_consent_status: string; sms_opted_out_at: string | null };
  assert.equal(party.sms_consent_status, "opted_out");
  assert.ok(party.sms_opted_out_at);
});

test("public requests are rate limited per IP, and the flag is checked before the body", async () => {
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  resetMilitaryMoveLimits();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const { code } = await enabledLink(ctx);
  const from = (ip: string) => ctx.app.request(`/dealsteward/military-move/public/${code}/preview`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(OWNER) });
  for (let i = 0; i < 40; i++) assert.equal((await from("203.0.113.9")).status, 200);
  assert.equal((await from("203.0.113.9")).status, 429);
  assert.equal((await from("203.0.113.10")).status, 200);
  // One visitor sending junk cannot use up the link for someone else.
  const junk = (ip: string) => ctx.app.request(`/dealsteward/military-move/public/${code}/submit`, { method: "POST", headers: { "content-type": "application/json", "fly-client-ip": ip }, body: JSON.stringify({ ...OWNER, email: "junk@example.com" }) });
  for (let i = 0; i < 6; i++) await junk("203.0.113.50");
  assert.equal((await junk("203.0.113.50")).status, 429);
  assert.equal((await junk("203.0.113.51")).status, 201);

  delete process.env.DEALSTEWARD_MILITARY_MOVE;
  const bad = await ctx.app.request(`/dealsteward/military-move/public/${code}/submit`, { method: "POST", headers: { "content-type": "application/json" }, body: "not json" });
  assert.equal(bad.status, 404);
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
});

test("public submissions are rate limited per link", async () => {
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  resetMilitaryMoveLimits();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const { code } = await enabledLink(ctx);
  const submit = (i: number) => ctx.app.request(`/dealsteward/military-move/public/${code}/submit`, { method: "POST", headers: { "content-type": "application/json", "fly-client-ip": `198.51.100.${i % 250}` }, body: JSON.stringify({ ...OWNER, email: `limit${i}@example.com` }) });
  for (let i = 0; i < 120; i++) assert.equal((await submit(i)).status, 201);
  assert.equal((await submit(500)).status, 429);
});

test("blank-like money input is treated as missing, and partial windows date the steps they can", () => {
  const blank = buildMovePlan(parseMoveAnswers({ ...OWNER, mortgagePayoff: "$" }), "2026-12-30");
  assert.equal(blank.sell!.estimatedNet, null);
  const partial = buildMovePlan(parseMoveAnswers({ ...OWNER, prepDays: "", marketDays: "", closingDays: "30", daysBeforeMoveToClose: "7" }), "2026-12-30");
  const byKey = Object.fromEntries(partial.timeline.map((step) => [step.key, step.date]));
  assert.equal(byKey.close, "2027-03-08");
  assert.equal(byKey.contract, "2027-02-06");
  assert.equal(byKey.list, null);
  assert.equal(byKey.prep, null);
});

test("a repeat send from the same contact updates the earlier plan instead of creating a second lead, and rent-out owners get no draft listing", async () => {
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  resetMilitaryMoveLimits();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const { code } = await enabledLink(ctx);
  const dealsBefore = (ctx.db.prepare("SELECT COUNT(*) AS n FROM deals").get() as { n: number }).n;
  const first = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Repeat", email: "repeat@example.com" }));
  const second = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, moveDate: "2027-04-01", name: "Repeat", email: "repeat@example.com" }));
  assert.equal(second.submissionId, first.submissionId);
  assert.equal(second.updated, true);
  assert.equal((ctx.db.prepare("SELECT COUNT(*) AS n FROM deals").get() as { n: number }).n, dealsBefore + 1);
  const row = ctx.db.prepare("SELECT move_date FROM dealsteward_military_move_submissions WHERE id = ?").get(first.submissionId) as { move_date: string };
  assert.equal(row.move_date, "2027-04-01");

  const rentOut = await json(await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, intent: "rent_out", name: "Landlord", email: "landlord@example.com" }));
  const rentRow = ctx.db.prepare("SELECT deal_id, listing_id FROM dealsteward_military_move_submissions WHERE id = ?").get(rentOut.submissionId) as { deal_id: string; listing_id: string | null };
  assert.ok(rentRow.deal_id);
  assert.equal(rentRow.listing_id, null);

  const stale = await post(ctx, `/dealsteward/military-move/public/${code}/submit`, { ...OWNER, name: "Stale", phone: "8505550188", smsConsent: true, consentText: "Old wording" });
  assert.equal(stale.status, 409);
});
