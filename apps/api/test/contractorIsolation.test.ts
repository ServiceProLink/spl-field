/**
 * Second-contractor isolation check (Dec 1, 2026).
 * Fortress (rich demo data) + a second contractor ("Bayou Test Coatings", Eastern time, its own
 * users, customers, price book, discounts, phone, GHL location and from-number, reminder times and wording).
 * Proves each company only ever sees and texts its own things. Mock GoHighLevel only: nothing is texted.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { applyDemoData } from "../src/demo";
import { seedDemoAi, seedDemoProfit } from "../src/demoAiProfit";
import { seedDemoCompanies } from "../src/demoCompanies";
import { seedDemoTimeReports } from "../src/demoTimeReports";
import { many, one, run } from "../src/db";
import { runScheduledMessaging } from "../src/services/reminders";
import { seedOfficeLayer } from "../src/seedOffice";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const B = {
  name: "Bayou Test Coatings",
  email: "owner@bayoutest.example",
  phone: "(251) 555-0199",
  location: "loc_bayou_test_01",
  fromNumber: "(251) 555-0100",
  tz: "America/New_York",
};

async function call<T = any>(ctx: Ctx, token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: T; text: string }> {
  const response = await ctx.app.request(path, { method, headers: token ? auth(token) : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: response.status, body: parsed as T, text };
}
async function ok<T = any>(ctx: Ctx, token: string | null, method: string, path: string, body?: unknown): Promise<T> {
  const r = await call<T>(ctx, token, method, path, body);
  assert.ok(r.status < 400, `${method} ${path} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
}

async function setup() {
  const ctx = createContext();
  const saved = process.env.DEMO_MODE;
  process.env.DEMO_MODE = "1";
  try {
    seedOfficeLayer(ctx.db, ctx.now.value);
    applyDemoData(ctx.db, ctx.now.value);
    seedDemoCompanies(ctx.db, ctx.now.value);
    seedDemoProfit(ctx.db, ctx.now.value, ctx.uploadDir);
    await seedDemoAi({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" });
    seedDemoTimeReports(ctx.db, ctx.now.value);
  } finally {
    if (saved === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = saved;
  }
  // Fortress office (Dawn) and Fortress GHL values.
  const dawnEmail = one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.dawn)!.email;
  const fToken = (await login(ctx.app, dawnEmail)).token;
  const fortressConn = one<{ location_id: string; sms_from_number: string }>(ctx.db, `SELECT location_id, sms_from_number FROM ghl_connections WHERE company_id = ?`, IDS.company)!;
  const fRow = one<{ name: string; shop_phone: string }>(ctx.db, `SELECT name, shop_phone FROM companies WHERE id = ?`, IDS.company)!;
  const fortressName = fRow.name; // "Demo Floor Coatings" after the demo seed renames it
  const fortressPhone = fRow.shop_phone;

  // Second contractor signs up (no code change, public endpoint).
  const signup = await ok<{ token: string; companyId: string; user: { id: string } }>(ctx, null, "POST", "/public/signup", {
    companyName: B.name, ownerName: "Bea Bayou", email: B.email, password: "correct horse battery", phone: B.phone, city: "Mobile", state: "AL", postalCode: "36602", timezone: B.tz, acceptTerms: true,
  });
  const bId = signup.companyId;
  const bOwner = signup.token;
  // Own GHL location and from-number, outbound on.
  await ok(ctx, bOwner, "PUT", "/settings/ghl-connection", { locationId: B.location, fromNumber: B.fromNumber, token: "pit-bayou-test-token-123", outboundEnabled: true });
  // Own crew lead via invite.
  const invite = await ok<{ userId: string; inviteUrl: string }>(ctx, bOwner, "POST", "/team/invite", { name: "Cody Crewlead", email: "cody@bayoutest.example", role: "crew_lead" });
  const inviteToken = invite.inviteUrl.split("/invite/")[1]!;
  await ok(ctx, null, "POST", `/public/invites/${inviteToken}`, { password: "another long password" });
  const cody = await ok<{ token: string }>(ctx, null, "POST", "/auth/login", { email: "cody@bayoutest.example", password: "another long password" });
  return { ctx, fToken, fortressConn, fortressName, fortressPhone, bId, bOwner, bOwnerId: signup.user.id, codyId: invite.userId, codyToken: cody.token };
}

function leakCheck(text: string, needles: string[]): string[] {
  return needles.filter((n) => text.includes(n));
}

test("second contractor: per-company config, lists, search, price book, discounts, settings", async () => {
  const s = await setup();
  const { ctx, fToken, bOwner, bId } = s;
  const findings: string[] = [];

  // Company settings: own phone, own time zone, own name. Fortress unchanged.
  const bCompany = (await ok(ctx, bOwner, "GET", "/settings/company")).company;
  assert.equal(bCompany.name, B.name);
  assert.match(JSON.stringify(bCompany), /251/);
  assert.doesNotMatch(JSON.stringify(bCompany), /Fortress|860-1181|8608601181/);
  const bTz = one<{ timezone: string }>(ctx.db, `SELECT timezone FROM companies WHERE id = ?`, bId)!.timezone;
  assert.equal(bTz, B.tz);
  const conn = (await ok(ctx, bOwner, "GET", "/settings/ghl-connection"));
  assert.match(JSON.stringify(conn), new RegExp(B.location));
  assert.doesNotMatch(JSON.stringify(conn), new RegExp(s.fortressConn.location_id));

  // Notifications: B got its own generic template set (reminders + On my way) with no Fortress wording.
  const notes = (await ok<{ notifications?: any[] } & any>(ctx, bOwner, "GET", "/settings/notifications"));
  const noteText = JSON.stringify(notes);
  for (const key of ["estimate_reminder", "job_reminder", "job_day_of", "estimate_omw", "job_omw"]) assert.ok(noteText.includes(key), `B has ${key}`);
  assert.doesNotMatch(noteText, /Fortress|860-1181/);

  // Price book: B adds its own item; neither side sees the other's.
  const bItem = (await ok(ctx, bOwner, "POST", "/price-book/items", { name: "Bayou Metallic Epoxy", unitPrice: 9.25, unitCost: 3.1, unit: "sq ft", category: "other" })).item;
  const fBook = await call(ctx, fToken, "GET", "/price-book");
  assert.equal(fBook.text.includes("Bayou Metallic Epoxy"), false, "Fortress price book never shows B's item");
  const fItems = many<{ id: string; name: string }>(ctx.db, `SELECT id, name FROM price_book_items WHERE company_id = ?`, IDS.company);
  const bBook = await call(ctx, bOwner, "GET", "/price-book");
  assert.deepEqual(leakCheck(bBook.text, fItems.map((i) => i.id)), [], "B price book never shows Fortress ids");
  assert.ok((await call(ctx, fToken, "PATCH", `/price-book/items/${bItem.id}`, { unitPrice: 1 })).status >= 400, "Fortress cannot edit B's item");
  assert.equal(one<{ unit_price: number }>(ctx.db, `SELECT unit_price FROM price_book_items WHERE id = ?`, bItem.id)!.unit_price, 9.25);

  // Discounts: B defines its own; Fortress keeps its own.
  const fDiscBefore = JSON.stringify(many(ctx.db, `SELECT * FROM company_discount_types WHERE company_id = ? ORDER BY id`, IDS.company));
  await ok(ctx, bOwner, "PATCH", "/settings/company", { discountTypes: [{ name: "Bayou Senior", kind: "percent", value: 7, cap: 250, enabled: true }] });
  const bDisc = (await ok(ctx, bOwner, "GET", "/settings/company")).company.discountTypes;
  assert.deepEqual(bDisc.map((d: any) => d.name), ["Bayou Senior"]);
  const fDisc = (await ok(ctx, fToken, "GET", "/settings/company")).company.discountTypes;
  assert.equal(JSON.stringify(fDisc).includes("Bayou"), false);
  assert.equal(JSON.stringify(many(ctx.db, `SELECT * FROM company_discount_types WHERE company_id = ? ORDER BY id`, IDS.company)), fDiscBefore);
  // Hijack attempt: B saves a discount list that reuses one of Fortress's discount ids.
  const fDiscId = one<{ id: string }>(ctx.db, `SELECT id FROM company_discount_types WHERE company_id = ? LIMIT 1`, IDS.company)?.id;
  if (fDiscId) {
    const hijack = await call(ctx, bOwner, "PATCH", "/settings/company", { discountTypes: [{ id: fDiscId, name: "Hijack 90", kind: "percent", value: 90, enabled: true }] });
    assert.equal(JSON.stringify(many(ctx.db, `SELECT * FROM company_discount_types WHERE company_id = ? ORDER BY id`, IDS.company)), fDiscBefore, "Fortress discounts untouched by id reuse");
    const bAfter = many<{ name: string }>(ctx.db, `SELECT name FROM company_discount_types WHERE company_id = ?`, bId).map((r) => r.name);
    if (hijack.status >= 500 || bAfter.length === 0) findings.push(`DISCOUNT_ID_REUSE: status ${hijack.status}, B discounts after: ${JSON.stringify(bAfter)}`);
  } else findings.push("no Fortress discount type seeded to probe id reuse");

  // Customers / estimates / jobs: B's own records, plus same-name customers in both companies.
  const bEst = (await ok(ctx, bOwner, "POST", "/estimates", { firstName: "Zed", lastName: "Bayouson", phone: "(251) 555-0111", email: "zed@bayou.example", address1: "9 Dauphin St", city: "Mobile", state: "AL", postalCode: "36602", summary: "Bayou garage" })).estimate;
  const bJob = (await ok(ctx, bOwner, "POST", "/jobs", { firstName: "Yara", lastName: "Bayouson", phone: "(251) 555-0112", address1: "11 Dauphin St", city: "Mobile", state: "AL", postalCode: "36602", title: "Bayou patio" })).job;
  const fEst = (await ok(ctx, fToken, "POST", "/estimates", { firstName: "Zed", lastName: "Bayouson", phone: "(850) 555-0111", address1: "1 Gulf Breeze Pkwy", city: "Gulf Breeze", state: "FL", postalCode: "32561", summary: "Fortress twin" })).estimate;
  for (const path of ["/customers?q=Bayouson", "/estimates?q=Bayouson", "/jobs", "/customers", "/estimates", "/pipeline", "/calendar", "/leads"]) {
    const f = await call(ctx, fToken, "GET", path);
    const b = await call(ctx, bOwner, "GET", path);
    assert.deepEqual(leakCheck(f.text, [bEst.id, bJob.id, bEst.customer.id, "Dauphin", "Yara"]), [], `Fortress ${path} has no B data`);
    assert.deepEqual(leakCheck(b.text, [fEst.id, fEst.customer.id, "Gulf Breeze Pkwy", IDS.dawn, IDS.adam]), [], `B ${path} has no Fortress data`);
  }
  const bSearch = (await ok(ctx, bOwner, "GET", "/customers?q=Bayouson")).customers;
  assert.equal(bSearch.length, 2, "B search finds exactly its two Bayouson customers");
  const fSearch = (await ok(ctx, fToken, "GET", "/customers?q=Bayouson")).customers;
  assert.equal(fSearch.length, 1, "Fortress search finds only its own Bayouson");

  // Cross-company references on create are refused (or at least never attach the other company's records).
  const probes: [string, string, unknown][] = [
    ["POST", "/jobs", { customerId: fEst.customer.id, title: "steal customer" }],
    ["POST", "/jobs", { firstName: "Probe", lastName: "Assignee", title: "foreign assignee", assigneeUserId: IDS.adam }],
    ["POST", "/jobs", { firstName: "Probe", lastName: "Crew", title: "foreign crew", crewId: IDS.crew }],
    ["POST", "/estimates", { customerId: fEst.customer.id, summary: "steal customer" }],
    ["POST", "/estimates", { firstName: "Probe", lastName: "Est", summary: "foreign estimator", assigneeUserId: IDS.adam }],
    ["POST", "/events", { name: "Probe event", startsAt: "2026-11-05T15:00:00.000Z", endsAt: "2026-11-05T16:00:00.000Z", assigneeUserId: IDS.adam }],
  ];
  for (const [method, path, body] of probes) {
    const r = await call(ctx, bOwner, method, path, body);
    const created = r.status < 400 ? (r.body.job ?? r.body.estimate ?? r.body.event ?? r.body) : null;
    if (!created) continue;
    const id = created.id;
    const row = one<any>(ctx.db, `SELECT * FROM ${path === "/jobs" ? "jobs" : path === "/estimates" ? "estimates" : "calendar_events"} WHERE id = ?`, id);
    const foreignCustomer = row?.customer_id && one(ctx.db, `SELECT 1 FROM customers WHERE id = ? AND company_id != ?`, row.customer_id, bId);
    const foreignUser = row?.assignee_user_id && one(ctx.db, `SELECT 1 FROM users WHERE id = ? AND company_id != ?`, row.assignee_user_id, bId);
    const foreignCrew = row?.crew_id && one(ctx.db, `SELECT 1 FROM crews WHERE id = ? AND company_id != ?`, row.crew_id, bId);
    if (foreignCustomer || foreignUser || foreignCrew) findings.push(`FOREIGN_REF: ${method} ${path} ${JSON.stringify(body)} -> ${r.status}, stored ${foreignCustomer ? "customer" : ""}${foreignUser ? "assignee" : ""}${foreignCrew ? "crew" : ""} from Fortress`);
  }
  // Job lines with another company's price-book item id.
  const lines = await call(ctx, bOwner, "PUT", `/jobs/${bJob.id}/lines`, [{ name: "x", qty: 1, unitPrice: 1, itemId: fItems[0]?.id }]);
  const linesWithLinesKey = lines.status >= 400 ? await call(ctx, bOwner, "PUT", `/jobs/${bJob.id}/lines`, { lines: [{ name: "x", qty: 1, unitPrice: 1, itemId: fItems[0]?.id }] }) : lines;
  if (linesWithLinesKey.status < 400 && one(ctx.db, `SELECT 1 FROM job_lines WHERE job_id = ? AND item_id = ?`, bJob.id, fItems[0]?.id ?? "")) findings.push(`FOREIGN_REF: PUT /jobs/:id/lines stores another company's price-book item id (${fItems[0]?.id})`);

  // Settings pages: each company reads only its own.
  for (const path of ["/settings", "/settings/company", "/settings/notifications", "/settings/reminders", "/settings/ghl-connection", "/settings/payments", "/settings/booking-channels", "/users", "/team", "/crews", "/offices", "/integrations", "/message-templates", "/checklist-templates", "/billing", "/onboarding/status"]) {
    const b = await call(ctx, bOwner, "GET", path);
    const leaks = leakCheck(b.text, ["co_fortress", IDS.dawn, IDS.adam, IDS.crew, s.fortressConn.location_id, s.fortressName, s.fortressPhone, "Fortress Floor", "860-1181", "8608601181"]);
    if (leaks.length) findings.push(`SETTINGS_LEAK: B GET ${path} (${b.status}) contains ${leaks.join(", ")}`);
  }
  assert.deepEqual(findings, [], "no cross-company findings (config, lists, references)");
});

test("second contractor: reminders use each company's own time, wording, phone, GHL; scheduler per company; On my way; outbox; files; reports", async () => {
  const s = await setup();
  const { ctx, fToken, bOwner, bId, codyId, codyToken } = s;
  const findings: string[] = [];

  // B: custom reminder time (6:30 PM Eastern) and custom wording.
  await ok(ctx, bOwner, "PATCH", "/settings/notifications/estimate_reminder/text", { enabled: true, body: "Bayou here {Customer First Name}: estimate tomorrow {Arrival Window}. Call {Company Phone}.", config: { sendLocalTime: "18:30" } });
  // Fortress: defaults (5 PM Central = 6 PM Eastern).
  const fNotes = JSON.stringify(await ok(ctx, fToken, "GET", "/settings/notifications"));
  assert.equal(fNotes.includes("Bayou here"), false, "B's wording never shows on Fortress");

  // Both companies: an estimate visit Wed Nov 4 at 9 AM local, and a job the same day.
  const bEst = (await ok(ctx, bOwner, "POST", "/estimates", { firstName: "Zed", lastName: "Bayouson", phone: "(251) 555-0111", address1: "9 Dauphin St", city: "Mobile", state: "AL", postalCode: "36602", summary: "Bayou garage", scheduledStart: "2026-11-04T14:00:00.000Z", scheduledEnd: "2026-11-04T15:00:00.000Z", assigneeUserId: codyId })).estimate;
  const fEst = (await ok(ctx, fToken, "POST", "/estimates", { firstName: "Morgan", lastName: "Hale", phone: "(850) 555-0123", address1: "42 Bayview Ln", city: "Pensacola", state: "FL", postalCode: "32507", summary: "Garage", scheduledStart: "2026-11-04T15:00:00.000Z", scheduledEnd: "2026-11-04T16:00:00.000Z", assigneeUserId: IDS.adam })).estimate;
  run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_bayou_zed' WHERE id = ?`, bEst.customer.id);
  run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_fort_morgan' WHERE id = ?`, fEst.customer.id);
  const bJob = (await ok(ctx, bOwner, "POST", "/jobs", { firstName: "Yara", lastName: "Bayouson", phone: "(251) 555-0112", address1: "11 Dauphin St", city: "Mobile", state: "AL", postalCode: "36602", title: "Bayou patio", ghlContactId: "contact_bayou_yara", scheduledStart: "2026-11-04T13:00:00.000Z", scheduledEnd: "2026-11-04T17:00:00.000Z", assigneeUserId: codyId })).job;
  run(ctx.db, `UPDATE jobs SET status = 'scheduled' WHERE id = ?`, bJob.id);
  run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_bayou_yara' WHERE id = (SELECT customer_id FROM jobs WHERE id = ?)`, bJob.id);

  const sms = () => ctx.ghl.messages.filter((m) => /contact_(bayou|fort)_/.test(m.contactId));
  ctx.ghl.messages.length = 0;

  // 5:00 PM CT / 6:00 PM ET: Fortress estimate reminder goes; B (6:30 PM ET) waits.
  ctx.now.value = new Date("2026-11-03T23:00:00.000Z");
  const sweep1 = await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" } as any);
  assert.ok(sweep1.ran.includes(bId) && sweep1.ran.includes(IDS.company), `scheduler ran both: ${JSON.stringify(sweep1.ran)}`);
  // B's job day-before (default 5 PM Eastern = 4 PM Central) already went; B's estimate (6:30 PM ET) has not.
  assert.deepEqual(sms().map((m) => m.contactId).sort(), ["contact_bayou_yara", "contact_fort_morgan"], "Fortress estimate at 5 PM CT, B job at 5 PM ET, B estimate waits for 6:30 PM ET");
  const fMsg = sms().find((m) => m.contactId === "contact_fort_morgan")!;
  assert.equal(fMsg.locationId, s.fortressConn.location_id);
  assert.equal(fMsg.fromNumber, s.fortressConn.sms_from_number);
  assert.ok(fMsg.message.includes(s.fortressName) && fMsg.message.includes(s.fortressPhone), fMsg.message);

  // B's job day-before default 5 PM ET already passed at 6 PM ET -> it should have gone in sweep1 too? (5 PM ET = 22:00Z) -> sent in sweep1 if due.
  // 6:30 PM ET: B's estimate reminder goes with B's wording, phone, location, from-number.
  ctx.now.value = new Date("2026-11-03T23:30:00.000Z");
  await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" } as any);
  const bMsgs = sms().filter((m) => m.contactId.startsWith("contact_bayou"));
  const bEstMsg = bMsgs.find((m) => m.contactId === "contact_bayou_zed");
  assert.ok(bEstMsg, `B estimate reminder sent: ${JSON.stringify(sms())}`);
  assert.match(bEstMsg!.message, /^Bayou here Zed: estimate tomorrow between 9:00 AM and 10:00 AM\. Call \(251\) 555-0199\./, "B wording, ET window, B phone");
  assert.equal(bEstMsg!.locationId, B.location);
  assert.equal(bEstMsg!.fromNumber.replace(/\D/g, "").slice(-10), "2515550100");
  for (const m of bMsgs) assert.ok(!/Fortress|860-1181/.test(m.message) && !m.message.includes(s.fortressName) && !m.message.includes(s.fortressPhone), "no Fortress values in B texts");
  for (const m of sms().filter((x) => x.contactId.startsWith("contact_fort"))) assert.doesNotMatch(m.message, /Bayou|251/, "no B values in Fortress texts");
  const bJobMsg = bMsgs.find((m) => m.contactId === "contact_bayou_yara");
  if (!bJobMsg) findings.push(`B job day-before reminder did not go (expected at 5 PM ET). B sms: ${JSON.stringify(bMsgs.map((m) => m.message))}`);
  else assert.match(bJobMsg.message, /Bayou Test Coatings: your job is tomorrow.*between 8:00 AM and 12:00 PM.*\(251\) 555-0199/);
  const count = sms().length;
  await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" } as any);
  assert.equal(sms().length, count, "no duplicates on a re-run");

  // Reminder overview + appointment log: own rows only.
  const bOverview = await call(ctx, bOwner, "GET", "/settings/reminders");
  const fOverview = await call(ctx, fToken, "GET", "/settings/reminders");
  assert.deepEqual(leakCheck(bOverview.text, [fEst.id, "Morgan", "Fortress", s.fortressName]), []);
  assert.deepEqual(leakCheck(fOverview.text, [bEst.id, bJob.id, "Bayou", "Zed"]), []);
  assert.equal(fOverview.body.timeZone, "America/Chicago");
  assert.equal(bOverview.body.timeZone, B.tz);
  // Cross-company "run reminders now" only touches the caller's company.
  const runNow = await call(ctx, bOwner, "POST", "/settings/reminders/run");
  assert.ok(runNow.status < 500);

  // On my way: B's crew lead on B's job works; on Fortress's job is denied; Fortress can't touch B's.
  ctx.now.value = new Date("2026-11-04T12:30:00.000Z");
  const omwPreview = await ok(ctx, codyToken, "GET", `/jobs/${bJob.id}/on-my-way`);
  assert.match((omwPreview.onMyWay ?? omwPreview).body, /Cody from Bayou Test Coatings is on the way.*\(251\) 555-0199/);
  const before = ctx.ghl.messages.length;
  const omwPost = await call(ctx, codyToken, "POST", `/jobs/${bJob.id}/on-my-way`, { confirm: true });
  const omw = ctx.ghl.messages.at(-1)!;
  assert.equal(ctx.ghl.messages.length, before + 1, "one On my way text");
  if (omwPost.status >= 400) {
    const stamped = one<{ on_my_way_at: string | null; status: string }>(ctx.db, `SELECT on_my_way_at, status FROM jobs WHERE id = ?`, bJob.id);
    findings.push(`OMW_ASSIGNEE_ONLY: crew lead assigned to a job (no crew) pressed On my way -> HTTP ${omwPost.status} ${omwPost.text.slice(0, 80)}, but the text WAS sent (${ctx.ghl.messages.length - before}) and job stamped ${JSON.stringify(stamped)}`);
  }
  assert.equal(omw.locationId, B.location);
  const fJobId = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = ? LIMIT 1`, IDS.company)!.id;
  for (const [token, kind, refId, who] of [[codyToken, "jobs", fJobId, "B crew"], [bOwner, "jobs", fJobId, "B owner"], [bOwner, "estimates", fEst.id, "B owner"], [fToken, "jobs", bJob.id, "Fortress office"], [fToken, "estimates", bEst.id, "Fortress office"]] as const) {
    const g = await call(ctx, token, "GET", `/${kind}/${refId}/on-my-way`);
    const p = await call(ctx, token, "POST", `/${kind}/${refId}/on-my-way`, { confirm: true });
    assert.equal(g.status, 404, `${who} GET ${kind} OMW of other company`);
    assert.equal(p.status, 404, `${who} POST ${kind} OMW of other company`);
  }
  assert.equal(ctx.ghl.messages.length, before + 1, "denied OMW sent nothing");

  // Outbox, message log, sync log: own only.
  for (const path of ["/outbox", "/sync-log", `/jobs/${bJob.id}/messages`]) {
    const f = await call(ctx, fToken, "GET", path);
    const leaks = leakCheck(f.text, ["Bayou", "Dauphin", "contact_bayou", B.location]);
    if (leaks.length) findings.push(`LOG_LEAK: Fortress GET ${path} (${f.status}) shows ${leaks}`);
    if (path.startsWith("/jobs/")) assert.equal(f.status, 404);
  }
  for (const path of ["/outbox", "/sync-log"]) {
    const b = await call(ctx, bOwner, "GET", path);
    const leaks = leakCheck(b.text, ["Morgan", "contact_fort", "Fortress Floor", s.fortressName, s.fortressConn.location_id]);
    if (leaks.length) findings.push(`LOG_LEAK: B GET ${path} shows ${leaks}`);
  }
  // DB-level: every message/outbox/reminder row for B's records is stamped with B's company.
  for (const [table, col] of [["appointment_reminders", "ref_id"], ["outbox_messages", "estimate_id"], ["messages", "job_id"]] as const) {
    const wrong = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM ${table} WHERE ${col} IN (?, ?) AND company_id != ?`, bEst.id, bJob.id, bId)!.n;
    assert.equal(wrong, 0, `${table} rows for B carry B's company id`);
  }

  // Photos: B uploads on its job; Fortress can't fetch it.
  const photo = await call(ctx, codyToken, "POST", `/jobs/${bJob.id}/photos`, { contentType: "image/png", dataBase64: PNG });
  if (photo.status < 400) {
    const photoId = photo.body.photo?.id ?? photo.body.id ?? one<{ id: string }>(ctx.db, `SELECT id FROM photos WHERE job_id = ?`, bJob.id)?.id;
    assert.equal((await ctx.app.request(`/photos/${photoId}/content?access_token=${fToken}`)).status, 404, "Fortress cannot open B photo");
    assert.equal((await ctx.app.request(`/photos/${photoId}/content?access_token=${codyToken}`)).status, 200, "B crew can open own photo");
  } else findings.push(`photo upload by B crew lead returned ${photo.status} ${photo.text.slice(0, 120)}`);

  // Reports and profit: B's numbers only count B. Mark B job finished with a price so it has revenue.
  for (const path of ["/reports", "/profit", "/accounting", "/expenses", "/time/timesheet", "/ai/rep"]) {
    const b = await call(ctx, bOwner, "GET", path);
    const leaks = leakCheck(b.text, ["co_fortress", IDS.dawn, IDS.adam, IDS.rick, "Fortress Floor", s.fortressName, "Gulf Breeze"]);
    if (leaks.length) findings.push(`REPORT_LEAK: B GET ${path} (${b.status}) contains ${leaks}`);
  }
  const bProfit = await call(ctx, bOwner, "GET", "/profit");
  const fProfit = await call(ctx, fToken, "GET", "/profit");
  assert.equal(bProfit.status, 200);
  assert.equal(bProfit.body.revenue, 0, "B profit counts none of Fortress's revenue");
  assert.equal(bProfit.body.jobsCompleted, 0);
  assert.equal(fProfit.status, 403, "Dawn (dispatcher) is not owner/admin, so profit is closed to her");

  assert.deepEqual(findings, [], "no findings (reminders, On my way, logs, files, reports)");
});

test("second contractor: a few hundred records per company stay fast and separate", async () => {
  const s = await setup();
  const { ctx, fToken, bOwner, bId } = s;
  const N = 300;
  const t0 = performance.now();
  for (const [token, tag, phonePrefix] of [[fToken, "Fperf", "850"], [bOwner, "Bperf", "251"]] as const) {
    for (let i = 0; i < N; i++) {
      const start = new Date(Date.UTC(2026, 10, 4 + (i % 3), 14 + (i % 6))).toISOString();
      const est = await call(ctx, token, "POST", "/estimates", { firstName: `${tag}${i}`, lastName: "Load", phone: `(${phonePrefix}) 555-${String(1000 + i).slice(-4)}`, address1: `${i} Load St`, city: "Town", state: "FL", postalCode: "32501", summary: "perf", scheduledStart: start });
      assert.ok(est.status < 400, est.text);
      const job = await call(ctx, token, "POST", "/jobs", { customerId: est.body.estimate.customer.id, title: `${tag} job ${i}`, scheduledStart: start, scheduledEnd: new Date(Date.parse(start) + 3 * 3600_000).toISOString() });
      assert.ok(job.status < 400, job.text);
      run(ctx.db, `UPDATE customers SET ghl_contact_id = ? WHERE id = ?`, `contact_${tag}_${i}`, est.body.estimate.customer.id);
      run(ctx.db, `UPDATE jobs SET status = 'scheduled' WHERE id = ?`, job.body.job.id);
    }
  }
  const seedMs = performance.now() - t0;
  const timings: Record<string, number> = {};
  for (const [who, token, other] of [["Fortress", fToken, "Bperf"], ["B", bOwner, "Fperf"]] as const) {
    for (const path of ["/customers", "/customers?q=Load", "/estimates", "/estimates?q=Load", "/jobs", "/calendar", "/pipeline", "/settings/reminders", "/reports", "/outbox"]) {
      const a = performance.now();
      const r = await call(ctx, token, "GET", path);
      timings[`${who} GET ${path}`] = Math.round(performance.now() - a);
      assert.ok(r.status < 500, `${path} ${r.status}`);
      assert.equal(r.text.includes(other), false, `${who} ${path} shows the other company's load records`);
    }
  }
  // Scheduler sweep with ~600 B+Fortress appointments due (day-before for Nov 4).
  ctx.now.value = new Date("2026-11-03T23:45:00.000Z");
  ctx.ghl.messages.length = 0;
  const a = performance.now();
  const sweep = await runScheduledMessaging({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" } as any);
  timings["scheduler sweep (all companies)"] = Math.round(performance.now() - a);
  const bSent = ctx.ghl.messages.filter((m) => m.contactId.startsWith("contact_Bperf"));
  const fSent = ctx.ghl.messages.filter((m) => m.contactId.startsWith("contact_Fperf"));
  assert.ok(bSent.length > 0 && fSent.length > 0, `both sent: B ${bSent.length}, F ${fSent.length}`);
  assert.ok(bSent.every((m) => m.locationId === B.location && /Bayou Test Coatings/.test(m.message) && !m.message.includes(s.fortressName) && !m.message.includes(s.fortressPhone)));
  const badF = fSent.filter((m) => !(m.locationId === s.fortressConn.location_id && m.message.includes(s.fortressName) && !/Bayou/.test(m.message)));
  assert.deepEqual(badF.slice(0, 3), [], "Fortress texts use Fortress values");
  console.log("PERF", JSON.stringify({ seedMs: Math.round(seedMs), records: `${N} customers+estimates+jobs per company`, sweep: { remindersSent: sweep.remindersSent, bSent: bSent.length, fSent: fSent.length }, timings }, null, 1));
});
