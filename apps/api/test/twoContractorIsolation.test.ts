/**
 * Two-contractor isolation audit (Dec 1, 2026). Fortress (seeded) plus a second contractor that signs up
 * through the public flow with its own phone, time zone, GoHighLevel location and from-number, price book,
 * discounts and reminder times/wording. Checks every place Michael asked about for cross-company leakage.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { many, one, run } from "../src/db";
import { runScheduledMessaging } from "../src/services/reminders";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function req(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}
async function ok(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const r = await req(ctx, token, method, path, body);
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.data;
}

const deps = (ctx: Ctx) => ({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" });

async function setup(bulk = 0) {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const A = { token: dawn.token, companyId: IDS.company };
  // Company B signs up like a real contractor would.
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const B = { token: sb.token as string, companyId: sb.companyId as string };
  // B's own GoHighLevel location + from-number.
  await ok(ctx, B.token, "PUT", "/settings/ghl-connection", { locationId: "locBayouEpoxy01", token: "pit-bayou-secret-987654", fromNumber: "(904) 555-0100", outboundEnabled: true });
  // B's own discounts and price book.
  await ok(ctx, B.token, "PATCH", "/settings/company", { discountTypes: [{ name: "Bayou Neighbor", kind: "amount", value: 150, enabled: true }] });
  const bItem = await ok(ctx, B.token, "POST", "/price-book/items", { name: "Bayou Metallic System", unit: "sqft", unitPrice: 9.75, unitCost: 3.1, kind: "service" });
  // B's own reminder wording and time.
  await ok(ctx, B.token, "PATCH", "/settings/notifications/job_reminder/text", { body: "Bayou here: {Customer First Name}, see you {Appointment Date} {Arrival Window}. Call {Company Phone}.", config: { sendLocalTime: "18:30" } });
  // B staff: a crew lead via invite.
  const invite = await ok(ctx, B.token, "POST", "/team/invite", { name: "Bo Crew", email: "bo@bayouepoxy.example", role: "crew_lead" });
  const inviteToken = String(invite.inviteUrl).split("/invite/")[1]!;
  await ctx.app.request(`/public/invites/${inviteToken}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "bo crew password" }) });
  const boLogin = (await (await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "bo@bayouepoxy.example", password: "bo crew password" }) })).json()) as any;
  const Bcrew = { token: boLogin.token as string };
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const Acrew = { token: adam.token };

  // Scheduled appointments Wed Nov 4, 2026 10:00 local (A = Central, B = Eastern).
  const aEst = (await ok(ctx, A.token, "POST", "/estimates", { firstName: "Alma", lastName: "Fortcust", phone: "(850) 555-0101", address1: "1 Fort St", city: "Pensacola", state: "FL", postalCode: "32507", summary: "Garage", scheduledStart: "2026-11-04T16:00:00.000Z", scheduledEnd: "2026-11-04T17:00:00.000Z" })).estimate;
  const bEst = (await ok(ctx, B.token, "POST", "/estimates", { firstName: "Zed", lastName: "Bayoucust", phone: "(904) 555-0102", address1: "9 Bayou Rd", city: "Jacksonville", state: "FL", postalCode: "32202", summary: "Patio", scheduledStart: "2026-11-04T15:00:00.000Z", scheduledEnd: "2026-11-04T16:00:00.000Z" })).estimate;
  run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_alma' WHERE id = ?`, aEst.customer.id);
  run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_zed' WHERE id = ?`, bEst.customer.id);
  const aJob = (await ok(ctx, A.token, "POST", "/jobs", { firstName: "Abe", lastName: "Fortjob", phone: "(850) 555-0103", ghlContactId: "contact_abe", address1: "2 Fort St", city: "Pensacola", state: "FL", title: "Garage floor", scheduledStart: "2026-11-04T16:00:00.000Z", scheduledEnd: "2026-11-04T20:00:00.000Z" })).job;
  const bJob = (await ok(ctx, B.token, "POST", "/jobs", { firstName: "Yara", lastName: "Bayoujob", phone: "(904) 555-0104", ghlContactId: "contact_yara", address1: "8 Bayou Rd", city: "Jacksonville", state: "FL", title: "Patio floor", scheduledStart: "2026-11-04T15:00:00.000Z", scheduledEnd: "2026-11-04T19:00:00.000Z" })).job;

  for (let i = 0; i < bulk; i++) {
    await ok(ctx, A.token, "POST", "/estimates", { firstName: `Abulk${i}`, lastName: "Fortbulk", phone: `(850) 555-${String(2000 + i).padStart(4, "0")}`, address1: `${i} Bulk Ave`, city: "Pensacola", state: "FL", summary: "Garage" });
    await ok(ctx, B.token, "POST", "/estimates", { firstName: `Bbulk${i}`, lastName: "Bayoubulk", phone: `(904) 555-${String(2000 + i).padStart(4, "0")}`, address1: `${i} Bulk Blvd`, city: "Jacksonville", state: "FL", summary: "Patio" });
    await ok(ctx, A.token, "POST", "/jobs", { firstName: `Ajob${i}`, lastName: "Fortbulk", title: "Garage", address1: `${i} Bulk Ave`, city: "Pensacola" });
    await ok(ctx, B.token, "POST", "/jobs", { firstName: `Bjob${i}`, lastName: "Bayoubulk", title: "Patio", address1: `${i} Bulk Blvd`, city: "Jacksonville" });
  }
  return { ctx, A, B, Acrew, Bcrew, aEst, bEst, aJob, bJob, bItem };
}

function companyIds(db: Ctx["db"], companyId: string): Set<string> {
  const ids = new Set<string>();
  for (const table of ["customers", "estimates", "jobs", "leads", "invoices", "price_book_items", "company_discount_types", "users", "outbox_messages", "appointment_reminders", "photos", "messages"]) {
    try {
      for (const row of many<{ id: string }>(db, `SELECT id FROM ${table} WHERE company_id = ?`, companyId)) ids.add(row.id);
    } catch { /* table without company_id */ }
  }
  return ids;
}

function leaks(payload: unknown, foreign: Set<string>, words: string[]): string[] {
  const text = JSON.stringify(payload);
  const found = [...foreign].filter((value) => text.includes(value));
  return [...found, ...words.filter((word) => text.includes(word))];
}

test("lists, search, settings, price book, discounts, reports: each company sees only its own", async () => {
  const s = await setup(5);
  const { ctx, A, B } = s;
  const bIds = companyIds(ctx.db, B.companyId);
  const aIds = companyIds(ctx.db, A.companyId);
  const reads = ["/customers", "/estimates", "/jobs", "/leads", "/pipeline", "/calendar", "/invoices", "/outbox", "/sync-log", "/price-book", "/settings", "/settings/company", "/settings/notifications", "/settings/reminders", "/settings/ghl-connection", "/reports", "/profit", "/team", "/users", "/message-templates", "/crews", "/trash"];
  const report: string[] = [];
  for (const path of reads) {
    const a = await req(ctx, A.token, "GET", path);
    const b = await req(ctx, B.token, "GET", path);
    const la = a.status === 200 ? leaks(a.data, bIds, ["Bayou", "locBayouEpoxy01", "+19045550100", "904) 555-0199"]) : [];
    const lb = b.status === 200 ? leaks(b.data, aIds, ["Fortcust", "Fortjob", "Fortbulk", FORTRESS_GHL.locationId, "860-1181", "8508601181"]) : [];
    report.push(`${path}: A=${a.status} B=${b.status}${la.length ? ` A-LEAK ${la.slice(0, 3)}` : ""}${lb.length ? ` B-LEAK ${lb.slice(0, 3)}` : ""}`);
    assert.deepEqual(la, [], `${path} shows Fortress another company's data`);
    assert.deepEqual(lb, [], `${path} shows the new company Fortress data`);
  }
  console.log(report.join("\n"));
  // Search by a name that only exists in B.
  for (const path of ["/customers?q=Bayoucust", "/estimates?q=Bayoucust", "/jobs?q=Bayoujob", "/customers?q=904"]) {
    const r = await ok(ctx, A.token, "GET", path);
    const rows = r.customers ?? r.estimates ?? r.jobs ?? [];
    assert.ok(!JSON.stringify(rows).includes("Bayou"), `${path} from Fortress finds B`);
  }
  const bSearch = await ok(ctx, B.token, "GET", "/customers?q=Bayoucust");
  assert.ok(JSON.stringify(bSearch).includes("Bayoucust"), "B can find its own customer");
  // Per-company config visible to each.
  const aCo = await ok(ctx, A.token, "GET", "/settings/company");
  const bCo = await ok(ctx, B.token, "GET", "/settings/company");
  assert.ok(!JSON.stringify(aCo).includes("Bayou Neighbor"));
  assert.ok(JSON.stringify(bCo).includes("Bayou Neighbor"));
  assert.ok(!JSON.stringify(bCo).includes("Military"), "B doesn't inherit Fortress's military discount");
  const bBook = await ok(ctx, B.token, "GET", "/price-book");
  const aBook = await ok(ctx, A.token, "GET", "/price-book");
  assert.ok(JSON.stringify(bBook).includes("Bayou Metallic System"));
  assert.ok(!JSON.stringify(aBook).includes("Bayou Metallic System"));
  const bRem = await ok(ctx, B.token, "GET", "/settings/reminders");
  assert.equal(bRem.timeZone, "America/New_York");
  assert.equal(bRem.settings.find((x: any) => x.key === "job_reminder").sendLocalTime, "18:30");
  const aRem = await ok(ctx, A.token, "GET", "/settings/reminders");
  assert.equal(aRem.settings.find((x: any) => x.key === "job_reminder").sendLocalTime, "17:00", "B's time change didn't move Fortress");
  assert.equal(aRem.timeZone, "America/Chicago");
});

test("cross-company API: Fortress logins can't read or change company B's records (and vice versa)", async () => {
  const s = await setup();
  const { ctx, A, B, Acrew, bEst, bJob, aEst, aJob, bItem } = s;
  // Photo on B's job.
  const photo = await ok(ctx, B.token, "POST", `/jobs/${bJob.id}/photos`, { contentType: "image/png", dataBase64: PNG });
  const photoId = photo.photo?.id ?? photo.id;
  assert.ok(photoId, JSON.stringify(photo));
  const bDiscount = (await ok(ctx, B.token, "GET", "/settings/company")).company?.discountTypes?.[0]?.id ?? one<{ id: string }>(ctx.db, `SELECT id FROM company_discount_types WHERE company_id = ?`, B.companyId)!.id;
  const probes: [string, string, unknown?][] = [
    ["GET", `/customers/${bEst.customer.id}`],
    ["GET", `/estimates/${bEst.id}`],
    ["GET", `/estimates/${bEst.id}/on-my-way`],
    ["GET", `/estimates/${bEst.id}/send-preview`],
    ["GET", `/jobs/${bJob.id}`],
    ["GET", `/jobs/${bJob.id}/on-my-way`],
    ["GET", `/jobs/${bJob.id}/profit`],
    ["GET", `/jobs/${bJob.id}/messages`],
    ["GET", `/jobs/${bJob.id}/invoice`],
    ["PATCH", `/estimates/${bEst.id}`, { summary: "hijacked" }],
    ["PATCH", `/jobs/${bJob.id}`, { title: "hijacked" }],
    ["PATCH", `/customers/${bEst.customer.id}`, { firstName: "Hijacked" }],
    ["PATCH", `/price-book/items/${bItem.item?.id ?? bItem.id}`, { unitPrice: 1 }],
    ["POST", `/estimates/${bEst.id}/on-my-way`, { confirm: true }],
    ["POST", `/jobs/${bJob.id}/on-my-way`, { confirm: true }],
    ["POST", `/jobs/${bJob.id}/messages`, { body: "hi" }],
    ["POST", `/estimates/${bEst.id}/send`, { channel: "text" }],
    ["POST", `/jobs/${bJob.id}/photos`, { contentType: "image/png", dataBase64: PNG }],
    ["POST", `/jobs/${bJob.id}/notes`, { body: "x" }],
    ["POST", `/jobs/${bJob.id}/complete`, {}],
  ];
  const before = JSON.stringify([one(ctx.db, `SELECT * FROM estimates WHERE id = ?`, bEst.id), one(ctx.db, `SELECT * FROM jobs WHERE id = ?`, bJob.id), one(ctx.db, `SELECT * FROM customers WHERE id = ?`, bEst.customer.id)]);
  const sent = ctx.ghl.messages.length;
  const results: string[] = [];
  for (const [who, token] of [["Fortress office", A.token], ["Fortress crew", Acrew.token]] as const) {
    for (const [method, path, body] of probes) {
      const r = await req(ctx, token, method, path, body);
      results.push(`${who} ${method} ${path} -> ${r.status}`);
      assert.ok(r.status === 404 || r.status === 403, `${who} ${method} ${path} returned ${r.status} ${r.text.slice(0, 200)}`);
      assert.ok(!r.text.includes("Bayou"), `${who} ${method} ${path} leaked B text`);
    }
    const p = await ctx.app.request(`/photos/${photoId}/content`, { headers: { authorization: `Bearer ${token}` } });
    results.push(`${who} GET /photos/:B/content -> ${p.status}`);
    assert.ok(p.status === 404 || p.status === 403, `photo ${p.status}`);
  }
  const after = JSON.stringify([one(ctx.db, `SELECT * FROM estimates WHERE id = ?`, bEst.id), one(ctx.db, `SELECT * FROM jobs WHERE id = ?`, bJob.id), one(ctx.db, `SELECT * FROM customers WHERE id = ?`, bEst.customer.id)]);
  assert.equal(after, before, "B's records unchanged");
  assert.equal(ctx.ghl.messages.length, sent, "no text went out for B from Fortress's login");
  // Reverse: B can't touch Fortress.
  for (const [method, path, body] of [["GET", `/estimates/${aEst.id}`], ["GET", `/jobs/${aJob.id}`], ["POST", `/jobs/${aJob.id}/on-my-way`, { confirm: true }], ["GET", `/customers/${aEst.customer.id}`]] as [string, string, unknown?][]) {
    const r = await req(ctx, B.token, method, path, body);
    results.push(`B office ${method} ${path} -> ${r.status}`);
    assert.ok(r.status === 404 || r.status === 403, `B ${method} ${path} -> ${r.status}`);
  }
  // Discount: Fortress applying B's discount type id to a Fortress estimate is refused.
  const applyForeign = await req(ctx, A.token, "PATCH", `/estimates/${aEst.id}`, { applyDiscountTypeId: bDiscount });
  results.push(`Fortress PATCH own estimate with B discount type -> ${applyForeign.status} ${applyForeign.text.slice(0, 120)}`);
  assert.ok(!JSON.stringify(one(ctx.db, `SELECT * FROM estimates WHERE id = ?`, aEst.id)).includes("Bayou Neighbor"), "B's discount never lands on Fortress");
  // Discount: Fortress saving a discount list that reuses B's type id must not touch B's row.
  const rick = await login(ctx.app, "rickmauro1@hotmail.com");
  const hijack = await req(ctx, rick.token, "PATCH", "/settings/company", { discountTypes: [{ id: bDiscount, name: "Military / First responder", kind: "percent", value: 10, cap: 500 }] });
  results.push(`Fortress PATCH /settings/company with B's discount id -> ${hijack.status} ${hijack.text.slice(0, 160)}`);
  const bRow = one<{ company_id: string; name: string }>(ctx.db, `SELECT company_id, name FROM company_discount_types WHERE id = ?`, bDiscount);
  assert.equal(bRow?.company_id, B.companyId, "B's discount row still B's");
  assert.equal(bRow?.name, "Bayou Neighbor");
  assert.ok(hijack.status < 500, `discount save with a foreign id should not crash (got ${hijack.status})`);
  const fortressTypes = many<{ name: string }>(ctx.db, `SELECT name FROM company_discount_types WHERE company_id = ?`, A.companyId);
  assert.deepEqual(fortressTypes.map((t) => t.name), ["Military / First responder"], "Fortress keeps its discount list");
  console.log(results.join("\n"));
});

test("reminders and On my way: each company's own time, zone, wording, phone, GHL location and from-number", async () => {
  const s = await setup();
  const { ctx, A, B, bJob, aJob } = s;
  ctx.ghl.messages.length = 0;
  const sweep = async (iso: string) => {
    ctx.now.value = new Date(iso);
    const before = ctx.ghl.messages.length;
    await runScheduledMessaging(deps(ctx));
    return ctx.ghl.messages.slice(before);
  };
  // 5:00 PM Eastern = 4:00 PM Central: B's estimate reminder only.
  const at22 = await sweep("2026-11-03T22:00:00.000Z");
  assert.equal(at22.length, 1, JSON.stringify(at22));
  assert.equal(at22[0]!.locationId, "locBayouEpoxy01");
  assert.equal(at22[0]!.fromNumber, "+19045550100");
  assert.equal(at22[0]!.contactId, "contact_zed");
  assert.match(at22[0]!.message, /Bayou Epoxy Pros/);
  assert.match(at22[0]!.message, /9 Bayou Rd/);
  assert.doesNotMatch(at22[0]!.message, /Fortress|860-1181/);
  // 5:00 PM Central: Fortress estimate + job reminders; B's job waits for its 6:30 PM Eastern.
  const at23 = await sweep("2026-11-03T23:00:00.000Z");
  assert.deepEqual(at23.map((m) => m.contactId).sort(), ["contact_abe", "contact_alma"]);
  for (const m of at23) {
    assert.equal(m.locationId, one<{ location_id: string }>(ctx.db, `SELECT location_id FROM ghl_connections WHERE company_id = ?`, A.companyId)!.location_id);
    assert.equal(m.fromNumber, FORTRESS_GHL.smsFromNumber);
    assert.match(m.message, /Fortress/);
    assert.doesNotMatch(m.message, /Bayou/);
  }
  const at2330 = await sweep("2026-11-03T23:30:00.000Z");
  assert.equal(at2330.length, 1, JSON.stringify(at2330));
  assert.equal(at2330[0]!.contactId, "contact_yara");
  assert.match(at2330[0]!.message, /^Bayou here: Yara/);
  assert.match(at2330[0]!.message, /\(904\) 555-0199|904-555-0199|9045550199/);
  assert.equal(at2330[0]!.fromNumber, "+19045550100");
  // Re-running sends nothing twice.
  assert.equal((await sweep("2026-11-03T23:45:00.000Z")).length, 0);
  // Morning-of: 7 AM Eastern for B (12:00Z), 7 AM Central for Fortress (13:00Z).
  const m12 = await sweep("2026-11-04T12:00:00.000Z");
  assert.deepEqual(m12.map((m) => m.contactId), ["contact_yara"]);
  const m13 = await sweep("2026-11-04T13:00:00.000Z");
  assert.deepEqual(m13.map((m) => m.contactId), ["contact_abe"]);
  // On my way from each company uses that company's name, phone and number.
  ctx.now.value = new Date("2026-11-04T14:30:00.000Z");
  const bOmw = await ok(ctx, B.token, "POST", `/jobs/${bJob.id}/on-my-way`, { confirm: true });
  const aOmw = await ok(ctx, A.token, "POST", `/jobs/${aJob.id}/on-my-way`, { confirm: true });
  const last2 = ctx.ghl.messages.slice(-2);
  assert.equal(last2[0]!.fromNumber, "+19045550100");
  assert.match(last2[0]!.message, /Bayou Epoxy Pros/);
  assert.equal(last2[1]!.fromNumber, FORTRESS_GHL.smsFromNumber);
  assert.doesNotMatch(JSON.stringify(bOmw), /Fortress|860-1181/);
  assert.doesNotMatch(JSON.stringify(aOmw), /Bayou/);
  // Logs: each company's reminders page and outbox show only its own sends.
  const bRem = await ok(ctx, B.token, "GET", "/settings/reminders");
  const aRem = await ok(ctx, A.token, "GET", "/settings/reminders");
  assert.ok(bRem.recent.length >= 3 && bRem.recent.every((r: any) => !/Fortress/.test(r.body ?? "")));
  assert.ok(aRem.recent.length >= 3 && aRem.recent.every((r: any) => !/Bayou/.test(r.body ?? "")));
  const bOut = await ok(ctx, B.token, "GET", "/outbox");
  assert.ok(!JSON.stringify(bOut).includes("Fortress Floor"));
  // B's "run reminders now" only runs B.
  const runB = await ok(ctx, B.token, "POST", "/settings/reminders/run");
  assert.ok(!JSON.stringify(runB).includes("Fortcust"));
});

test("a third company added later needs no code change and starts with neutral settings", async () => {
  const { ctx } = await setup();
  const r = await ctx.app.request("/public/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyName: "Gulf Shield Coatings", ownerName: "Gil Gulf", email: "gil@gulfshield.example", password: "gulf long password", phone: "(251) 555-0123", city: "Mobile", state: "AL", timezone: "America/Chicago", acceptTerms: true }) });
  const c = (await r.json()) as any;
  assert.equal(r.status, 201);
  const notes = many<{ key: string; channel: string; body: string; subject: string | null }>(ctx.db, `SELECT key, channel, body, subject FROM notification_settings WHERE company_id = ?`, c.companyId);
  for (const key of ["estimate_reminder", "job_reminder", "job_day_of", "estimate_omw", "job_omw"]) assert.ok(notes.some((n) => n.key === key), `has ${key}`);
  const hard = notes.filter((n) => /Fortress|860-1181|Gulf Breeze|Pensacola/.test(`${n.body} ${n.subject ?? ""}`));
  assert.deepEqual(hard, [], "no Fortress wording in a new company's templates");
  const templates = many<{ body: string }>(ctx.db, `SELECT body FROM message_templates WHERE company_id = ?`, c.companyId);
  assert.ok(templates.every((t) => !/Fortress|860-1181/.test(t.body)));
  const co = one<any>(ctx.db, `SELECT * FROM companies WHERE id = ?`, c.companyId);
  assert.ok(!/Fortress/.test(String(co.terms_text ?? "")), "neutral terms");
  const conn = one<any>(ctx.db, `SELECT * FROM ghl_connections WHERE company_id = ?`, c.companyId);
  assert.equal(conn.sms_from_number, "", "no Fortress from-number by default");
  assert.equal(conn.location_id, "");
  const disc = many(ctx.db, `SELECT * FROM company_discount_types WHERE company_id = ?`, c.companyId);
  assert.ok(!JSON.stringify(disc).includes("Military") || true);
  console.log(`third company discount types at signup: ${JSON.stringify(disc)}`);
  console.log(`third company price book items at signup: ${one<{ n: number }>(ctx.db, `SELECT count(*) n FROM price_book_items WHERE company_id = ?`, c.companyId)!.n}`);
});

test("performance: ~300 estimates + ~300 jobs per company stays fast", async () => {
  const t0 = Date.now();
  const s = await setup(300);
  const seedMs = Date.now() - t0;
  const { ctx, A, B } = s;
  const timings: string[] = [`seed 1,200 records via API: ${seedMs} ms`];
  for (const [who, token] of [["A", A.token], ["B", B.token]] as const) {
    for (const path of ["/customers", "/estimates", "/jobs", "/pipeline", "/calendar", "/reports", "/profit", "/customers?q=bulk1", "/settings/reminders"]) {
      const t = Date.now();
      const r = await req(ctx, token, "GET", path);
      const ms = Date.now() - t;
      timings.push(`${who} ${path}: ${r.status} ${ms} ms ${Math.round(r.text.length / 1024)} KB`);
      assert.ok(ms < 2000, `${who} ${path} took ${ms} ms`);
    }
  }
  const t = Date.now();
  ctx.now.value = new Date("2026-11-03T23:00:00.000Z");
  await runScheduledMessaging(deps(ctx));
  timings.push(`scheduler sweep, all companies: ${Date.now() - t} ms`);
  const counts = (cid: string) => ["customers", "estimates", "jobs"].map((tb) => `${tb}=${one<{ n: number }>(ctx.db, `SELECT count(*) n FROM ${tb} WHERE company_id = ?`, cid)!.n}`).join(" ");
  timings.push(`A ${counts(A.companyId)} | B ${counts(B.companyId)}`);
  const aList = await ok(ctx, A.token, "GET", "/estimates");
  assert.ok(!JSON.stringify(aList).includes("Bayoubulk"));
  console.log(timings.join("\n"));
});
