/**
 * SPL Field pipeline Phase 1 (Dec 12 2026): lead completeness, the per-company website form webhook,
 * missing-info reply drafts, the optional (off by default) auto-reply, and office-only push alerts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { modelDraftAcceptable, rulesMissingInfoDraft } from "../src/services/webFormLeads";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const ADAM = "lukekeenum@gmail.com"; // Fortress installer (crew)
const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

async function call(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function postForm(ctx: Ctx, companyId: string, token: string | null, fields: Record<string, string>, as: "json" | "form" = "json") {
  const query = token === null ? "" : "?token=" + encodeURIComponent(token);
  const res = await ctx.app.request("/webhooks/web-form/" + companyId + query, as === "json"
    ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fields) }
    : { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  return { status: res.status, data: (await res.json()) as any };
}

async function setup() {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, ADAM);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const A = { token: dawn.token, companyId: IDS.company };
  const B = { token: sb.token as string, companyId: sb.companyId as string };
  const formA = (await call(ctx, A.token, "GET", "/settings/web-form")).data.webForm;
  const formB = (await call(ctx, B.token, "GET", "/settings/web-form")).data.webForm;
  return { ctx, A, B, adam, formA, formB };
}

const count = (ctx: Ctx, sql: string, ...args: unknown[]) => one<{ n: number }>(ctx.db, sql, ...(args as never[]))!.n;

test("completeness: red without a phone, yellow when details are missing, green when ready, on list, pipeline and detail", async () => {
  const { ctx, A } = await setup();
  const make = async (body: Record<string, unknown>) => (await call(ctx, A.token, "POST", "/leads", body)).data.lead;
  const red = await make({ firstName: "Rae", email: "rae@example.com", city: "Pace", notes: "Garage" });
  const yellow = await make({ firstName: "Yul", phone: "8505550161" });
  const green = await make({ firstName: "Gia", lastName: "Green", phone: "8505550162", address1: "1 Bay St", city: "Milton", serviceType: "Garage floor" });
  assert.equal(red.completeness, "red");
  assert.deepEqual(red.missingFields, ["phone"]);
  assert.deepEqual(red.missing_fields, ["phone"]);
  assert.equal(yellow.completeness, "yellow");
  assert.deepEqual(yellow.missing_fields, ["address", "project_type"]);
  assert.equal(green.completeness, "green");
  assert.deepEqual(green.missing_fields, []);
  assert.equal(green.serviceType, "Garage floor");

  const listed = (await call(ctx, A.token, "GET", "/leads")).data.leads as any[];
  assert.equal(listed.find((lead) => lead.id === yellow.id).completeness, "yellow");
  const board = (await call(ctx, A.token, "GET", "/pipeline")).data.leads as any[];
  assert.deepEqual(board.find((lead) => lead.id === red.id).missing_fields, ["phone"]);
  const detail = await call(ctx, A.token, "GET", "/leads/" + green.id);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.lead.completeness, "green");

  // Filling in the address and project flips yellow to green.
  const patched = await call(ctx, A.token, "PATCH", "/leads/" + yellow.id, { postalCode: "32571", projectType: "pool deck resurfacing" });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.lead.completeness, "green");
  assert.equal(patched.data.lead.serviceType, "Pool deck");
});

test("web-form webhook: token required, JSON and URL-encoded, dedupe by email or phone, settings are office only", async () => {
  const { ctx, A, adam, formA } = await setup();
  assert.match(formA.token, /^wf_/);
  assert.equal(formA.autoReplyEnabled, false, "auto-reply is OFF by default");
  assert.equal(formA.url, "http://api.test/webhooks/web-form/" + A.companyId);
  assert.equal((await call(ctx, adam.token, "GET", "/settings/web-form")).status, 403, "crew can't see the token");
  assert.equal((await call(ctx, adam.token, "PATCH", "/settings/web-form", { autoReplyEnabled: true })).status, 403);

  const leadsBefore = count(ctx, "SELECT COUNT(*) AS n FROM leads WHERE company_id = ?", A.companyId);
  assert.equal((await postForm(ctx, A.companyId, "wf_wrong", { name: "Bad Actor", phone: "8505550100" })).status, 401);
  assert.equal((await postForm(ctx, A.companyId, null, { name: "No Token", phone: "8505550100" })).status, 401);
  assert.equal((await postForm(ctx, "co_does_not_exist", formA.token, { name: "Nobody" })).status, 401);
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM leads WHERE company_id = ?", A.companyId), leadsBefore, "rejected posts create nothing");

  const first = await postForm(ctx, A.companyId, formA.token, { name: "Wendy Webb", email: "Wendy.Webb@Example.com", project_type: "Garage floor", city: "Gulf Breeze" });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.equal(first.data.ok, true);
  assert.equal(first.data.completeness, "red");
  assert.deepEqual(first.data.missing_fields, ["phone"]);
  assert.equal(first.data.existing_customer, false);
  assert.equal(first.data.auto_reply, null, "auto-reply stays off by default");
  const lead = one<any>(ctx.db, "SELECT * FROM leads WHERE id = ?", first.data.lead_id);
  assert.equal(lead.company_id, A.companyId);
  assert.equal(lead.status, "New Lead");
  assert.equal(lead.source, "Website");
  assert.equal(lead.email, "wendy.webb@example.com");
  assert.equal(lead.service_type, "Garage floor");

  // Same person again (email in different case) with a phone: same customer, same open lead, now green (city already on file).
  const again = await postForm(ctx, A.companyId, formA.token, { first_name: "Wendy", last_name: "Webb", email: "WENDY.WEBB@example.com", phone: "(850) 555-0177" }, "form");
  assert.equal(again.status, 201, JSON.stringify(again.data));
  assert.equal(again.data.customer_id, first.data.customer_id);
  assert.equal(again.data.lead_id, first.data.lead_id);
  assert.equal(again.data.deduped, true);
  assert.equal(again.data.completeness, "green");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM customers WHERE company_id = ? AND lower(email) = 'wendy.webb@example.com'", A.companyId), 1);

  // Phone only, formatted differently, matches the same customer.
  run(ctx.db, "UPDATE leads SET status = 'Won' WHERE id = ?", first.data.lead_id);
  const byPhone = await postForm(ctx, A.companyId, formA.token, { name: "W Webb", phone: "850.555.0177", message: "Also the patio" });
  assert.equal(byPhone.data.customer_id, first.data.customer_id);
  assert.equal(byPhone.data.existing_customer, true);
  assert.notEqual(byPhone.data.lead_id, first.data.lead_id, "the old lead was Won, so this is a new lead for the same customer");

  // Token in an X-Form-Token header works too; honeypot submissions are ignored.
  const header = await ctx.app.request("/webhooks/web-form/" + A.companyId, { method: "POST", headers: { "content-type": "application/json", "x-form-token": formA.token }, body: JSON.stringify({ name: "Hal Header", phone: "8505550199" }) });
  assert.equal(header.status, 201);
  const leadsBeforeSpam = count(ctx, "SELECT COUNT(*) AS n FROM leads WHERE company_id = ?", A.companyId);
  const spam = await postForm(ctx, A.companyId, formA.token, { name: "Bot", phone: "8505559871", _gotcha: "http://spam" });
  assert.equal(spam.data.ignored, true);
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM leads WHERE company_id = ?", A.companyId), leadsBeforeSpam, "honeypot creates nothing");

  // Regenerating the token retires the old one.
  const rotated = (await call(ctx, A.token, "POST", "/settings/web-form/regenerate")).data.webForm;
  assert.notEqual(rotated.token, formA.token);
  assert.equal((await postForm(ctx, A.companyId, formA.token, { name: "Old Link", phone: "8505550122" })).status, 401);
  assert.equal((await postForm(ctx, A.companyId, rotated.token, { name: "New Link", phone: "8505550122" })).status, 201);
});

test("web-form webhook: strict multi-company isolation", async () => {
  const { ctx, A, B, formA, formB } = await setup();
  assert.notEqual(formA.token, formB.token);
  assert.equal((await postForm(ctx, A.companyId, formB.token, { name: "Cross Post", phone: "8505550133" })).status, 401, "B's token can't post into A");
  assert.equal((await postForm(ctx, B.companyId, formA.token, { name: "Cross Post", phone: "8505550133" })).status, 401, "A's token can't post into B");

  const inA = await postForm(ctx, A.companyId, formA.token, { name: "Sam Same", email: "same@example.com", phone: "9045550144" });
  const inB = await postForm(ctx, B.companyId, formB.token, { name: "Sam Same", email: "same@example.com", phone: "9045550144" });
  assert.equal(inB.status, 201);
  assert.equal(inB.data.existing_customer, false, "A's customer is invisible to B");
  assert.notEqual(inB.data.customer_id, inA.data.customer_id);
  assert.equal(one<any>(ctx.db, "SELECT company_id FROM customers WHERE id = ?", inB.data.customer_id).company_id, B.companyId);

  const bLeads = (await call(ctx, B.token, "GET", "/leads")).data.leads as any[];
  assert.ok(bLeads.every((lead) => lead.id !== inA.data.lead_id));
  assert.equal((await call(ctx, B.token, "GET", "/leads/" + inA.data.lead_id)).status, 404);
  assert.equal((await call(ctx, B.token, "POST", "/leads/" + inA.data.lead_id + "/draft-missing-info", {})).status, 404);
  assert.equal((await call(ctx, B.token, "POST", "/leads/" + inA.data.lead_id + "/send-missing-info", { body: "hi" })).status, 404);
});

test("missing-info draft asks only for what's missing, uses the company's name and phone, and never sends", async () => {
  const { ctx, A, adam, formA } = await setup();
  const company = one<{ name: string; shop_phone: string | null }>(ctx.db, "SELECT name, shop_phone FROM companies WHERE id = ?", A.companyId)!;
  const posted = await postForm(ctx, A.companyId, formA.token, { name: "Ella Email", email: "ella@example.com", project_type: "Patio" });
  const outboxBefore = count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", A.companyId);
  const messagesBefore = count(ctx, "SELECT COUNT(*) AS n FROM messages WHERE company_id = ?", A.companyId);

  const drafted = await call(ctx, A.token, "POST", "/leads/" + posted.data.lead_id + "/draft-missing-info", {});
  assert.equal(drafted.status, 200, JSON.stringify(drafted.data));
  const draft = drafted.data.draft;
  assert.equal(draft.channel, "email");
  assert.equal(draft.to, "ella@example.com");
  assert.deepEqual(draft.missingFields, ["phone", "address"]);
  assert.match(draft.body, /^Hi Ella,/);
  assert.match(draft.body, /phone number/);
  assert.match(draft.body, /address/);
  assert.doesNotMatch(draft.body, /how big|garage floor, patio/i, "doesn't ask about the project it already has");
  assert.ok(draft.body.includes(company.name));
  assert.match(draft.subject, new RegExp(company.name));
  assert.doesNotMatch(draft.body, /\$|free|guarantee/i);
  assert.equal(draft.usedModel, false);
  assert.equal(draft.fallbackReason, "demo");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", A.companyId), outboxBefore, "Draft never sends");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM messages WHERE company_id = ?", A.companyId), messagesBefore);

  // Phone only: a text draft that asks for the address and project, not the phone.
  const phoneOnly = (await call(ctx, A.token, "POST", "/leads", { firstName: "Tom", phone: "8505550188" })).data.lead;
  const text = (await call(ctx, A.token, "POST", "/leads/" + phoneOnly.id + "/draft-missing-info", {})).data.draft;
  assert.equal(text.channel, "text");
  assert.match(text.body, /address/);
  assert.match(text.body, /how big the area is/);
  assert.doesNotMatch(text.body, /phone number/);
  assert.ok(text.body.length <= 480);
  assert.equal((await call(ctx, A.token, "POST", "/leads/" + phoneOnly.id + "/draft-missing-info", { channel: "email" })).status, 409, "no email on file");

  const ready = (await call(ctx, A.token, "POST", "/leads", { firstName: "Rita", phone: "8505550189", city: "Pace", notes: "Garage" })).data.lead;
  assert.equal((await call(ctx, A.token, "POST", "/leads/" + ready.id + "/draft-missing-info", {})).status, 409, "nothing missing");
  assert.equal((await call(ctx, adam.token, "POST", "/leads/" + posted.data.lead_id + "/draft-missing-info", {})).status, 403, "crew can't draft");

  // Send goes through the normal outbox with the outbound gate (GHL_ALLOW_OUTBOUND unset in tests -> blocked).
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  try {
    assert.equal((await call(ctx, adam.token, "POST", "/leads/" + posted.data.lead_id + "/send-missing-info", { body: "hi" })).status, 403);
    const sent = await call(ctx, A.token, "POST", "/leads/" + posted.data.lead_id + "/send-missing-info", { channel: "email", subject: draft.subject, body: draft.body + "\n\n(edited)" });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(sent.data.result.status, "blocked");
    const row = one<any>(ctx.db, "SELECT * FROM outbox_messages WHERE company_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", A.companyId);
    assert.equal(row.to_address, "ella@example.com");
    assert.match(row.body, /\(edited\)/);
  } finally {
    if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
    else process.env.GHL_ALLOW_OUTBOUND = previous;
  }
});

test("missing-info draft: the company's AI phrases it when connected, falls back to rules on bad output or the daily cap", async () => {
  const { ctx, A, formA } = await setup();
  const posted = await postForm(ctx, A.companyId, formA.token, { name: "Moe Model", email: "moe@example.com", project_type: "Garage floor", zip: "32571" });
  const saved = { p: process.env.AI_PROVIDER, k: process.env.AI_API_KEY, m: process.env.AI_MODEL, b: process.env.AI_BASE_URL, cap: process.env.AI_DAILY_QUESTION_CAP, demo: process.env.DEMO_MODE };
  const realFetch = globalThis.fetch;
  let reply = "";
  let calls = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    if (String(url).endsWith("/chat/completions")) {
      calls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: reply } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return realFetch(url as never);
  }) as typeof fetch;
  Object.assign(process.env, { AI_PROVIDER: "openai_compatible", AI_API_KEY: "test-key", AI_MODEL: "test-model", AI_BASE_URL: "http://llm.test/v1" });
  delete process.env.DEMO_MODE;
  try {
    reply = "Hi Moe,\n\nThanks for getting in touch with us. What's the best phone number to reach you? Once I have it we'll get things moving.\n\nThanks,\nDawn";
    const good = (await call(ctx, A.token, "POST", "/leads/" + posted.data.lead_id + "/draft-missing-info", {})).data.draft;
    assert.equal(good.usedModel, true);
    assert.equal(good.body, reply.trim());
    assert.equal(good.provider, "openai_compatible");

    reply = "Hi Moe! Send your phone number and address and we'll give you a free quote for $500 off.";
    const bad = (await call(ctx, A.token, "POST", "/leads/" + posted.data.lead_id + "/draft-missing-info", {})).data.draft;
    assert.equal(bad.usedModel, false);
    assert.equal(bad.fallbackReason, "model_rejected");
    assert.match(bad.body, /phone number/);
    assert.doesNotMatch(bad.body, /\$|free/);

    process.env.AI_DAILY_QUESTION_CAP = "1";
    const before = calls;
    const capped = (await call(ctx, A.token, "POST", "/leads/" + posted.data.lead_id + "/draft-missing-info", {})).data.draft;
    assert.equal(capped.fallbackReason, "daily_cap");
    assert.equal(capped.usedModel, false);
    assert.equal(calls, before, "no model call over the cap");
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of [["AI_PROVIDER", saved.p], ["AI_API_KEY", saved.k], ["AI_MODEL", saved.m], ["AI_BASE_URL", saved.b], ["AI_DAILY_QUESTION_CAP", saved.cap], ["DEMO_MODE", saved.demo]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("model output check: must ask for each missing item and add no prices, numbers or extra asks", () => {
  const facts = { firstName: "Kim", companyName: "Fortress Floor Coatings", companyPhone: "+18505550100", senderFirst: "Dawn", missing: ["address" as const] };
  const draft = rulesMissingInfoDraft("email", facts).body;
  assert.match(draft, /\(850\) 555-0100/);
  assert.equal(modelDraftAcceptable("Hi Kim, could you send the address for the job? Call or text us at (850) 555-0100. Thanks, Dawn", draft, "email", ["address"]), true);
  assert.equal(modelDraftAcceptable("Hi Kim, could you send the address and your best phone number?", draft, "email", ["address"]), false, "asks for a phone we already have");
  assert.equal(modelDraftAcceptable("Hi Kim, what's the address? We can come out within 2 days.", draft, "email", ["address"]), false, "made-up timeline");
  assert.equal(modelDraftAcceptable("Hi Kim, thanks!", draft, "email", ["address"]), false, "doesn't ask for the address");
});

test("auto-reply: off by default; when on, once, only for brand-new incomplete leads with an email; never for existing customers", async () => {
  const { ctx, A, formA } = await setup();
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  const outbox = () => count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", A.companyId);
  try {
    const off = await postForm(ctx, A.companyId, formA.token, { name: "Otto Off", email: "otto@example.com" });
    assert.equal(off.data.auto_reply, null);
    const start = outbox();

    assert.equal((await call(ctx, A.token, "PATCH", "/settings/web-form", { autoReplyEnabled: "yes" })).status, 400);
    const on = (await call(ctx, A.token, "PATCH", "/settings/web-form", { autoReplyEnabled: true })).data.webForm;
    assert.equal(on.autoReplyEnabled, true);

    const fresh = await postForm(ctx, A.companyId, formA.token, { name: "Nina New", email: "nina@example.com", project_type: "Garage floor" });
    assert.ok(fresh.data.auto_reply, "auto-reply recorded");
    assert.equal(fresh.data.auto_reply.status, "blocked", "still behind GHL_ALLOW_OUTBOUND");
    assert.equal(outbox(), start + 1);
    const row = one<any>(ctx.db, "SELECT * FROM outbox_messages WHERE company_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", A.companyId);
    assert.equal(row.to_address, "nina@example.com");
    assert.match(row.body, /phone number/);
    assert.doesNotMatch(row.body, /how big/);

    const repeat = await postForm(ctx, A.companyId, formA.token, { name: "Nina New", email: "nina@example.com", message: "Any update?" });
    assert.equal(repeat.data.deduped, true);
    assert.equal(repeat.data.auto_reply, null);
    assert.equal(outbox(), start + 1, "at most one auto-reply");

    const seeded = one<{ email: string }>(ctx.db, "SELECT email FROM customers WHERE company_id = ? AND email IS NOT NULL AND email <> '' LIMIT 1", A.companyId)!;
    const known = await postForm(ctx, A.companyId, formA.token, { name: "Known Person", email: seeded.email });
    assert.equal(known.data.existing_customer, true);
    assert.equal(known.data.auto_reply, null, "never for existing customers");

    const complete = await postForm(ctx, A.companyId, formA.token, { name: "Cal Complete", email: "cal@example.com", phone: "8505550155", address: "5 Oak Ln", project_type: "Patio" });
    assert.equal(complete.data.completeness, "green");
    assert.equal(complete.data.auto_reply, null);
    const noEmail = await postForm(ctx, A.companyId, formA.token, { name: "Pete Phone", phone: "8505550156" });
    assert.equal(noEmail.data.auto_reply, null);
    assert.equal(outbox(), start + 1);
  } finally {
    if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
    else process.env.GHL_ALLOW_OUTBOUND = previous;
  }
});

test("push alerts for new web leads and leads turning Ready go only to this company's office, never crew or another company", async () => {
  const { ctx, A, B, formA } = await setup();
  const roleOf = new Map(many<{ id: string; role: string; company_id: string }>(ctx.db, "SELECT id, role, company_id FROM users").map((row) => [row.id, row]));
  const officeA = many<{ id: string }>(ctx.db, "SELECT id FROM users WHERE company_id = ? AND active = 1 AND role IN ('owner','dispatcher')", A.companyId).map((row) => row.id).sort();
  assert.ok(officeA.length >= 2);
  assert.ok(many(ctx.db, "SELECT id FROM users WHERE company_id = ? AND role IN ('crew_lead','crew_member')", A.companyId).length > 0, "Fortress has crew to exclude");

  const posted = await postForm(ctx, A.companyId, formA.token, { name: "Pia Push", email: "pia@example.com", project_type: "Garage floor" });
  await tick();
  const alerts = many<{ user_id: string; company_id: string; body: string }>(ctx.db, "SELECT user_id, company_id, body FROM push_log WHERE kind = 'new_lead' AND ref_id = ?", posted.data.lead_id);
  assert.deepEqual(alerts.map((row) => row.user_id).sort(), officeA, "every office user, and only them");
  for (const row of alerts) {
    assert.equal(row.company_id, A.companyId);
    const user = roleOf.get(row.user_id)!;
    assert.equal(user.company_id, A.companyId);
    assert.ok(user.role === "owner" || user.role === "dispatcher", "never crew");
    assert.match(row.body, /Missing: Phone · Address/);
  }

  // The lead turns green: one "Ready" alert per office user.
  const patched = await call(ctx, A.token, "PATCH", "/leads/" + posted.data.lead_id, { phone: "8505550166", city: "Navarre" });
  assert.equal(patched.data.lead.completeness, "green");
  await tick();
  const ready = many<{ user_id: string; company_id: string }>(ctx.db, "SELECT user_id, company_id FROM push_log WHERE kind = 'lead_ready' AND ref_id LIKE ?", posted.data.lead_id + "@%");
  assert.deepEqual(ready.map((row) => row.user_id).sort(), officeA);
  // Already green: editing again doesn't alert again.
  await call(ctx, A.token, "PATCH", "/leads/" + posted.data.lead_id, { notes: "Garage, 2 car" });
  await tick();
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log WHERE kind = 'lead_ready' AND ref_id LIKE ?", posted.data.lead_id + "@%"), officeA.length);

  // Nobody in company B heard about company A's lead, and no crew anywhere got lead alerts.
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log WHERE company_id = ? AND kind IN ('new_lead','lead_ready')", B.companyId), 0);
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log p JOIN users u ON u.id = p.user_id WHERE p.kind IN ('new_lead','lead_ready') AND (u.role NOT IN ('owner','dispatcher') OR u.company_id <> p.company_id)"), 0);
});
