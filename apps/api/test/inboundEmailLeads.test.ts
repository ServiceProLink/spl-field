/**
 * SPL Field pipeline Phase 2 (Dec 12 2026): inbound email to lead. Non-lead filtering, brand-new email leads,
 * reply enrichment that only fills blanks, no duplicate leads for existing customers, office-only push alerts,
 * strict multi-company isolation, and auto-reply OFF by default (draft-first).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { extractFromEmail, hardFilter, normalizeInboundEmail, stripQuotedReply } from "../src/services/inboundEmail";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const ADAM = "lukekeenum@gmail.com"; // Fortress installer (crew)

async function call(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

let seq = 0;
async function sendEmail(ctx: Ctx, companyId: string, token: string | null, email: Record<string, unknown>, how: "query" | "header" | "form" = "query") {
  const payload = { message_id: "<m" + (seq += 1) + "@mail.test>", ...email };
  if (how === "form") {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(payload)) form.set(key, typeof value === "string" ? value : JSON.stringify(value));
    if (token) form.set("token", token);
    const res = await ctx.app.request("/webhooks/inbound-email/" + companyId, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    return { status: res.status, data: (await res.json()) as any };
  }
  const path = "/webhooks/inbound-email/" + companyId + (how === "query" && token !== null ? "?token=" + encodeURIComponent(token) : "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (how === "header" && token) headers["x-inbound-token"] = token;
  const res = await ctx.app.request(path, { method: "POST", headers, body: JSON.stringify(payload) });
  return { status: res.status, data: (await res.json()) as any };
}

async function setup(options: { enable?: boolean } = {}) {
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
  run(ctx.db, "UPDATE companies SET website = 'https://www.fortress-flooring.com', support_email = 'admin@fortress-flooring.com', shop_phone = '+18505550100' WHERE id = ?", A.companyId);
  let inA = (await call(ctx, A.token, "GET", "/settings/inbound-email")).data.inboundEmail;
  let inB = (await call(ctx, B.token, "GET", "/settings/inbound-email")).data.inboundEmail;
  if (options.enable !== false) {
    inA = (await call(ctx, A.token, "PATCH", "/settings/inbound-email", { enabled: true })).data.inboundEmail;
    inB = (await call(ctx, B.token, "PATCH", "/settings/inbound-email", { enabled: true })).data.inboundEmail;
  }
  return { ctx, A, B, adam, inA, inB };
}

const count = (ctx: Ctx, sql: string, ...args: unknown[]) => one<{ n: number }>(ctx.db, sql, ...(args as never[]))!.n;
const leadCount = (ctx: Ctx, companyId: string) => count(ctx, "SELECT COUNT(*) AS n FROM leads WHERE company_id = ?", companyId);
const officeOf = (ctx: Ctx, companyId: string) => many<{ id: string }>(ctx.db, "SELECT id FROM users WHERE company_id = ? AND active = 1 AND role IN ('owner','dispatcher')", companyId).map((row) => row.id).sort();
const pushedTo = (ctx: Ctx, kind: string, refLike: string) => many<{ user_id: string }>(ctx.db, "SELECT user_id FROM push_log WHERE kind = ? AND ref_id LIKE ?", kind, refLike).map((row) => row.user_id).sort();

test("settings: office only, off by default, auto-reply off by default, token rotates, setup notes for each forwarder", async () => {
  const { ctx, A, adam } = await setup({ enable: false });
  const settings = (await call(ctx, A.token, "GET", "/settings/inbound-email")).data.inboundEmail;
  assert.match(settings.token, /^ie_/);
  assert.equal(settings.enabled, false, "inbound email is off until the office turns it on");
  assert.equal(settings.autoReplyEnabled, false, "draft-first by default");
  assert.equal(settings.url, "http://api.test/webhooks/inbound-email/" + A.companyId);
  assert.equal(settings.tokenHeader, "X-Inbound-Token");
  const names = settings.setup.map((item: any) => item.name).join(" ");
  for (const name of ["Gmail", "Mailgun", "Postmark", "Cloudflare", "Zapier"]) assert.ok(names.includes(name), name);
  assert.equal((await call(ctx, adam.token, "GET", "/settings/inbound-email")).status, 403, "crew can't see the token");
  assert.equal((await call(ctx, adam.token, "PATCH", "/settings/inbound-email", { enabled: true })).status, 403);
  assert.equal((await call(ctx, adam.token, "POST", "/settings/inbound-email/regenerate")).status, 403);
  assert.equal((await call(ctx, A.token, "PATCH", "/settings/inbound-email", { enabled: "yes" })).status, 400);

  // Off: accepted (so forwarders don't retry forever) but nothing is made.
  const before = leadCount(ctx, A.companyId);
  const off = await sendEmail(ctx, A.companyId, settings.token, { from: "Olive Off <olive@example.com>", subject: "Garage floor quote", text: "Hi, I'd like a quote for my garage floor." });
  assert.equal(off.status, 200);
  assert.equal(off.data.action, "ignored");
  assert.equal(off.data.reason, "inbound_email_off");
  assert.equal(leadCount(ctx, A.companyId), before);

  const rotated = (await call(ctx, A.token, "POST", "/settings/inbound-email/regenerate")).data.inboundEmail;
  assert.notEqual(rotated.token, settings.token);
  assert.equal((await sendEmail(ctx, A.companyId, settings.token, { from: "x@example.com", text: "hi" })).status, 401, "old token is retired");
  const fresh = (await call(ctx, A.token, "GET", "/settings/inbound-email")).data.inboundEmail;
  assert.ok(fresh.recent.some((row: any) => row.reason === "inbound_email_off"), "the office can see what came in while it was off");
});

test("token: uniform 401 for bad, missing or another company's token, and for an unknown company", async () => {
  const { ctx, A, B, inA, inB } = await setup();
  const email = { from: "Pat Prospect <pat@example.com>", subject: "Patio", text: "Looking to coat my patio." };
  const before = leadCount(ctx, A.companyId) + leadCount(ctx, B.companyId);
  for (const [companyId, token] of [[A.companyId, "ie_wrong"], [A.companyId, null], [A.companyId, inB.token], [B.companyId, inA.token], ["co_does_not_exist", inA.token]] as const) {
    const res = await sendEmail(ctx, companyId, token, email);
    assert.equal(res.status, 401, String(companyId) + " " + String(token));
    assert.equal(res.data.error.code, "BAD_TOKEN");
  }
  const bodyToken = await sendEmail(ctx, A.companyId, "ie_wrong", email, "form");
  assert.equal(bodyToken.status, 401);
  assert.equal(leadCount(ctx, A.companyId) + leadCount(ctx, B.companyId), before, "rejected posts create nothing");
  // Header and form-field tokens both work.
  assert.equal((await sendEmail(ctx, A.companyId, inA.token, { ...email, from: "hdr@example.com" }, "header")).status, 201);
  assert.equal((await sendEmail(ctx, A.companyId, inA.token, { ...email, from: "frm@example.com" }, "form")).status, 201);
});

test("non-leads are filtered before any card is made: no-reply, newsletter, bounce, receipt, ad notice, vendor pitch, self-loop", async () => {
  const { ctx, A, inA } = await setup();
  const before = leadCount(ctx, A.companyId);
  const customersBefore = count(ctx, "SELECT COUNT(*) AS n FROM customers WHERE company_id = ?", A.companyId);
  const cases: [Record<string, unknown>, string][] = [
    [{ from: "Acme <no-reply@acme.example>", subject: "Your garage floor ideas", text: "Hello" }, "no_reply_sender"],
    [{ from: "Deals <deals@coatingsupply.example>", subject: "December specials", text: "Big savings", headers: { "List-Unsubscribe": "<mailto:u@x>" } }, "newsletter"],
    [{ from: "Weekly <hello@blog.example>", subject: "Tips", text: "Read more", headers: [{ name: "Precedence", value: "bulk" }] }, "bulk"],
    [{ from: "Robot <ops@vendor.example>", subject: "Hi", text: "Hi", headers: "Auto-Submitted: auto-generated\r\nX-Other: 1" }, "automated"],
    [{ from: "MAILER-DAEMON@mx.example", subject: "Undelivered Mail Returned to Sender", text: "failed" }, "no_reply_sender"],
    [{ from: "Sam Supplier <sam@supplyhouse.example>", subject: "Invoice #4471 for your order", text: "Attached is your invoice." }, "receipt_or_payment"],
    [{ from: "Pay Co <team@payco.example>", subject: "Payment received - thank you", text: "We received your payment." }, "receipt_or_payment"],
    [{ from: "Ads Team <ads-team@adsplatform.example>", subject: "Your ad has been approved", text: "Your campaign is live." }, "ad_notice"],
    [{ from: "Raj SEO <raj@rankfast.example>", subject: "Quick question", text: "I came across your website and we can get you on the first page of Google with our SEO services." }, "vendor_pitch"],
    [{ from: "Estimator <bids@takeoffs.example>", subject: "Contractors", text: "We offer estimating services and takeoff services for flooring contractors." }, "vendor_pitch"],
    [{ from: "Me <ADMIN@fortress-flooring.com>", subject: "Fwd: garage", text: "Garage floor 123 Oak St" }, "self_loop"],
    [{ from: "Office <dawn@fortress-flooring.com>", subject: "test", text: "test" }, "self_loop"],
    [{ from: DAWN_EMAIL, subject: "test from my own login", text: "Garage floor please, 850-555-0144" }, "self_loop"],
    [{ from: "Jill <jill@example.com>", to: "jill@example.com", subject: "loop", text: "loop" }, "self_loop"],
    [{ from: "Facebook <notification@facebookmail.com>", subject: "New comment", text: "Someone commented" }, "no_reply_sender"],
    [{ from: "Away <away@example.com>", subject: "Automatic reply: your estimate", text: "I'm out" }, "auto_reply"],
  ];
  for (const [email, reason] of cases) {
    const res = await sendEmail(ctx, A.companyId, inA.token, email);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.action, "ignored", JSON.stringify(email));
    assert.equal(res.data.reason, reason, JSON.stringify(email));
    assert.equal(res.data.lead_id, null);
  }
  assert.equal(leadCount(ctx, A.companyId), before, "no lead was created");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM customers WHERE company_id = ?", A.companyId), customersBefore, "no customer was created");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM inbound_emails WHERE company_id = ? AND action = 'ignored'", A.companyId), cases.length, "every skipped email is logged");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log WHERE company_id = ? AND kind IN ('new_lead','customer_email')", A.companyId), 0, "and nobody was pinged");
});

test("brand-new email lead missing a phone: red, missing phone, source Email, pushed to owner/dispatcher only, no auto-reply by default", async () => {
  const { ctx, A, B, inA } = await setup();
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  try {
    const outboxBefore = count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", A.companyId);
    const res = await sendEmail(ctx, A.companyId, inA.token, {
      from: "Wanda Webster <Wanda.Webster@Example.com>",
      to: "admin@go.fortress-flooring.com",
      subject: "Quote for garage floor",
      text: "Hi there,\n\nWe'd like a flake coating on our 2 car garage. We're in Navarre.\n\nThanks,\nWanda",
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.action, "lead_created");
    assert.equal(res.data.completeness, "red");
    assert.ok(res.data.missing_fields.includes("phone"));
    assert.equal(res.data.auto_reply, null, "auto-reply stays OFF by default");
    assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", A.companyId), outboxBefore, "nothing was sent");
    const lead = one<any>(ctx.db, "SELECT * FROM leads WHERE id = ?", res.data.lead_id);
    assert.equal(lead.company_id, A.companyId);
    assert.equal(lead.source, "Email");
    assert.equal(lead.status, "New Lead");
    assert.equal(lead.email, "wanda.webster@example.com");
    assert.equal(lead.first_name, "Wanda");
    assert.equal(lead.last_name, "Webster");
    assert.equal(lead.service_type, "Garage floor");
    assert.match(lead.notes, /flake coating/);
    const customer = one<any>(ctx.db, "SELECT * FROM customers WHERE id = ?", res.data.customer_id);
    assert.equal(customer.company_id, A.companyId);
    assert.equal(customer.email, "wanda.webster@example.com");

    const office = officeOf(ctx, A.companyId);
    assert.ok(office.length >= 2);
    assert.deepEqual(pushedTo(ctx, "new_lead", res.data.lead_id), office, "every office user, and only them");
    const body = one<{ body: string }>(ctx.db, "SELECT body FROM push_log WHERE kind = 'new_lead' AND ref_id = ? LIMIT 1", res.data.lead_id)!.body;
    assert.match(body, /Missing: Phone/);
    assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log p JOIN users u ON u.id = p.user_id WHERE p.ref_id = ? AND (u.role NOT IN ('owner','dispatcher') OR u.company_id <> ?)", res.data.lead_id, A.companyId), 0, "never crew, never another company");
    assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log WHERE company_id = ?", B.companyId), 0);

    // The same email delivered again (forwarder retry) does nothing new.
    const again = await ctx.app.request("/webhooks/inbound-email/" + A.companyId + "?token=" + inA.token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message_id: one<any>(ctx.db, "SELECT message_id FROM inbound_emails WHERE lead_id = ?", res.data.lead_id).message_id, from: "wanda.webster@example.com", text: "dup" }) });
    assert.equal(((await again.json()) as any).action, "duplicate");
    assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM leads WHERE company_id = ? AND lower(email) = 'wanda.webster@example.com'", A.companyId), 1);
  } finally {
    if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
    else process.env.GHL_ALLOW_OUTBOUND = previous;
  }
});

test("customer reply with phone, address and project enriches the open lead, fills blanks only, flips green, and alerts the office once", async () => {
  const { ctx, A, inA } = await setup();
  // An incomplete lead from the website form (no phone, no address, no project).
  run(ctx.db, "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at) VALUES ('cus_rr', ?, NULL, 'Rhonda', 'Reply', NULL, 'rhonda@example.com', NULL, NULL, NULL, NULL, 0, 'mobile', '2026-10-22T10:00:00.000Z')", A.companyId);
  run(ctx.db, "INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code, source, notes, status, value, archived, service_type, created_at, updated_at, last_activity_at) VALUES ('lead_rr', ?, 'L-9001', 'cus_rr', 'Rhonda', 'Reply', NULL, 'rhonda@example.com', NULL, NULL, NULL, NULL, 'Website', NULL, 'New Lead', 0, 0, NULL, '2026-10-22T10:00:00.000Z', '2026-10-22T10:00:00.000Z', '2026-10-22T10:00:00.000Z')", A.companyId);
  const leadsBefore = leadCount(ctx, A.companyId);
  const res = await sendEmail(ctx, A.companyId, inA.token, {
    from: "Rhonda R <RHONDA@example.com>",
    subject: "Re: Quick question about your request with Fortress Floor Coatings",
    text: "Sure! My cell is (850) 555-0147 and the house is 5941 Grayton Pk Ln, Pace, FL 32571. We want the garage floor done.\n\nSent from my iPhone\n\nOn Tue, Oct 21, 2026 at 9:00 AM Fortress Floor Coatings <admin@fortress-flooring.com> wrote:\n> Could you reply with the best phone number? Call us at (850) 555-0100.",
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.action, "lead_updated");
  assert.equal(res.data.lead_id, "lead_rr");
  assert.equal(res.data.completeness, "green");
  assert.equal(res.data.flipped_to_green, true);
  assert.deepEqual(res.data.missing_fields, []);
  assert.equal(leadCount(ctx, A.companyId), leadsBefore, "no new lead");
  const lead = one<any>(ctx.db, "SELECT * FROM leads WHERE id = 'lead_rr'");
  assert.equal(lead.phone, "+18505550147", "the customer's number, not the company's quoted one");
  assert.equal(lead.address1, "5941 Grayton Pk Ln");
  assert.equal(lead.city, "Pace");
  assert.equal(lead.state, "FL");
  assert.equal(lead.postal_code, "32571");
  assert.equal(lead.service_type, "Garage floor");
  assert.equal(lead.first_name, "Rhonda", "an existing name is never overwritten");
  assert.equal(lead.last_name, "Reply");
  assert.match(lead.notes, /My cell is/);
  assert.doesNotMatch(lead.notes, /Could you reply/, "quoted thread isn't stored");
  const customer = one<any>(ctx.db, "SELECT * FROM customers WHERE id = 'cus_rr'");
  assert.equal(customer.phone, "+18505550147");
  assert.equal(customer.postal_code, "32571");
  assert.equal(customer.last_name, "Reply");

  const office = officeOf(ctx, A.companyId);
  assert.deepEqual(pushedTo(ctx, "lead_ready", "lead_rr@%"), office, "Lead ready to book goes to owner/dispatcher only");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log p JOIN users u ON u.id = p.user_id WHERE p.kind = 'lead_ready' AND u.role NOT IN ('owner','dispatcher')"), 0);

  // The office sees what the customer wrote.
  const emails = (await call(ctx, A.token, "GET", "/leads/lead_rr/inbound-emails")).data.emails;
  assert.equal(emails.length, 1);
  assert.deepEqual(emails[0].filled, ["phone", "address", "city", "state", "zip", "project_type"]);
  assert.equal((await call(ctx, A.token, "GET", "/customers/cus_rr/inbound-emails")).data.emails.length, 1);

  // A second reply with a different phone doesn't overwrite, and doesn't alert Ready again.
  const second = await sendEmail(ctx, A.companyId, inA.token, { from: "rhonda@example.com", subject: "Re: one more thing", text: "Actually call my husband at 850-555-0199. Thanks" });
  assert.equal(second.data.action, "customer_note", "the lead is already complete, so it's a note");
  assert.equal(one<any>(ctx.db, "SELECT phone FROM leads WHERE id = 'lead_rr'").phone, "+18505550147");
  assert.equal(pushedTo(ctx, "lead_ready", "lead_rr@%").length, office.length);
});

test("partial reply: yellow lead gets the phone (red -> yellow), stays incomplete, no Ready alert", async () => {
  const { ctx, A, inA } = await setup();
  const created = await sendEmail(ctx, A.companyId, inA.token, { from: "Gus Garage <gus@example.com>", subject: "Estimate", text: "Do you do pool decks?" });
  assert.equal(created.data.completeness, "red");
  const reply = await sendEmail(ctx, A.companyId, inA.token, { from: "gus@example.com", subject: "Re: Estimate", text: "You can reach me at 850.555.0181" });
  assert.equal(reply.data.action, "lead_updated");
  assert.equal(reply.data.lead_id, created.data.lead_id);
  assert.equal(reply.data.completeness, "yellow");
  assert.deepEqual(reply.data.missing_fields, ["address"]);
  assert.equal(reply.data.flipped_to_green, false);
  assert.equal(pushedTo(ctx, "lead_ready", created.data.lead_id + "@%").length, 0);
});

test("existing customer with no open lead (a job customer asking about Monday) gets a note and an office ping, never a duplicate lead", async () => {
  const { ctx, A, adam, inA } = await setup();
  run(ctx.db, "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at) VALUES ('cus_jm', ?, NULL, 'Jim', 'Moesch', '+18505553731', 'jim.m@example.com', '5941 Grayton Pk Ln', 'Pace', 'FL', '32571', 0, 'mobile', '2026-10-22T10:00:00.000Z')", A.companyId);
  run(ctx.db, "INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, source, notes, status, value, archived, created_at, updated_at, last_activity_at) VALUES ('lead_jm_won', ?, 'L-9002', 'cus_jm', 'Jim', 'Moesch', '+18505553731', 'jim.m@example.com', '5941 Grayton Pk Ln', 'Pace', 'Website', 'Garage', 'Won', 0, 0, '2026-10-01T10:00:00.000Z', '2026-10-01T10:00:00.000Z', '2026-10-01T10:00:00.000Z')", A.companyId);
  const leadsBefore = leadCount(ctx, A.companyId);
  const res = await sendEmail(ctx, A.companyId, inA.token, { from: "Jim <JIM.M@example.com>", subject: "Monday", text: "Is Monday Dec 14 still on? What time will the crew get here? Also my wife asked about the receipt for the deposit." });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.action, "customer_note");
  assert.equal(res.data.reason, "existing_customer");
  assert.equal(res.data.customer_id, "cus_jm");
  assert.equal(res.data.lead_id, null);
  assert.equal(leadCount(ctx, A.companyId), leadsBefore, "no duplicate lead");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM customers WHERE company_id = ? AND lower(email) = 'jim.m@example.com'", A.companyId), 1);
  const office = officeOf(ctx, A.companyId);
  assert.deepEqual(pushedTo(ctx, "customer_email", res.data.inbound_id), office, "owner/dispatcher hear about it");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log p JOIN users u ON u.id = p.user_id WHERE p.kind = 'customer_email' AND u.role NOT IN ('owner','dispatcher')"), 0, "crew never");
  assert.ok(count(ctx, "SELECT COUNT(*) AS n FROM staff_notifications WHERE company_id = ? AND body LIKE '%existing customer Jim Moesch%'", A.companyId) >= office.length);
  const emails = (await call(ctx, A.token, "GET", "/customers/cus_jm/inbound-emails")).data.emails;
  assert.equal(emails.length, 1);
  assert.match(emails[0].excerpt, /Monday Dec 14/);
  assert.equal((await call(ctx, adam.token, "GET", "/customers/cus_jm/inbound-emails")).status, 403, "crew can't read customer email");

  // Matched by the phone in the body too (new address, same customer): still no new lead.
  const byPhone = await sendEmail(ctx, A.companyId, inA.token, { from: "Jim Moesch <jim.work@example.com>", subject: "Question", text: "This is Jim, 850-555-3731. Quick question about the porch." });
  assert.equal(byPhone.data.action, "customer_note");
  assert.equal(byPhone.data.customer_id, "cus_jm");
  assert.equal(leadCount(ctx, A.companyId), leadsBefore);

  // A referral who mentions Jim's number under their own name is their own new lead, and Jim's record isn't touched.
  const other = await sendEmail(ctx, A.companyId, inA.token, { from: "Nell Neighbor <nell@example.com>", subject: "Referral", text: "Jim gave me your info. Call me at 850-555-3731, I'm at 9 Elm St, Milton, FL 32570." });
  assert.equal(other.data.action, "lead_created");
  assert.notEqual(other.data.customer_id, "cus_jm");
  assert.equal(one<any>(ctx.db, "SELECT address1 FROM customers WHERE id = 'cus_jm'").address1, "5941 Grayton Pk Ln", "nothing overwritten");

  // An open incomplete lead matched only by a phone in the body gets a note, never filled-in fields.
  run(ctx.db, "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at) VALUES ('cus_pp', ?, NULL, 'Lead', '', '+18505553741', NULL, NULL, NULL, NULL, NULL, 0, 'mobile', '2026-10-22T10:00:00.000Z')", A.companyId);
  run(ctx.db, "INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, email, source, notes, status, value, archived, created_at, updated_at, last_activity_at) VALUES ('lead_pp', ?, 'L-9003', 'cus_pp', 'Lead', '', '+18505553741', NULL, 'Phone', NULL, 'New Lead', 0, 0, '2026-10-22T10:00:00.000Z', '2026-10-22T10:00:00.000Z', '2026-10-22T10:00:00.000Z')", A.companyId);
  const phoneOnly = await sendEmail(ctx, A.companyId, inA.token, { from: "someone@example.com", subject: "Re: call", text: "Following up from 850-555-3741. Address is 1 Pine St, Milton, FL 32570." });
  assert.equal(phoneOnly.data.action, "customer_note");
  assert.equal(phoneOnly.data.reason, "matched_by_phone");
  assert.equal(one<any>(ctx.db, "SELECT address1 FROM leads WHERE id = 'lead_pp'").address1, null, "not filled from a phone-only match");
});

test("strict multi-company isolation: company A's customers and leads never match or change from company B's inbox", async () => {
  const { ctx, A, B, inA, inB } = await setup();
  const inAResult = await sendEmail(ctx, A.companyId, inA.token, { from: "Sam Same <same@example.com>", subject: "Garage", text: "Garage floor quote please" });
  assert.equal(inAResult.data.action, "lead_created");
  const inBResult = await sendEmail(ctx, B.companyId, inB.token, { from: "Sam Same <same@example.com>", subject: "Re: Garage", text: "My number is 904-555-0144 and I'm at 12 Bay St, Jacksonville, FL 32202" });
  assert.equal(inBResult.status, 201);
  assert.equal(inBResult.data.action, "lead_created", "A's customer is invisible to B, so it's a new lead in B");
  assert.notEqual(inBResult.data.customer_id, inAResult.data.customer_id);
  assert.equal(one<any>(ctx.db, "SELECT company_id FROM leads WHERE id = ?", inBResult.data.lead_id).company_id, B.companyId);
  const aLead = one<any>(ctx.db, "SELECT phone, address1 FROM leads WHERE id = ?", inAResult.data.lead_id);
  assert.equal(aLead.phone, null, "B's email never filled A's lead");
  assert.equal(aLead.address1, null);
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log WHERE company_id = ? AND ref_id LIKE ?", B.companyId, inAResult.data.lead_id + "%"), 0);
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM push_log WHERE company_id = ? AND ref_id LIKE ?", A.companyId, inBResult.data.lead_id + "%"), 0);
  assert.equal((await call(ctx, B.token, "GET", "/leads/" + inAResult.data.lead_id + "/inbound-emails")).status, 404);
  assert.equal((await call(ctx, B.token, "GET", "/customers/" + inAResult.data.customer_id + "/inbound-emails")).status, 404);
  const bRecent = (await call(ctx, B.token, "GET", "/settings/inbound-email")).data.inboundEmail.recent;
  assert.ok(bRecent.every((row: any) => row.leadId !== inAResult.data.lead_id));
});

test("auto-reply: OFF by default; when on, one missing-info reply for a brand-new incomplete lead only, behind outbound gates", async () => {
  const { ctx, A, inA } = await setup();
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  const outbox = () => count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", A.companyId);
  try {
    assert.equal(inA.autoReplyEnabled, false);
    const off = await sendEmail(ctx, A.companyId, inA.token, { from: "Otto <otto@example.com>", subject: "Patio", text: "Patio coating?" });
    assert.equal(off.data.auto_reply, null);
    const start = outbox();
    // The web-form switch doesn't turn on email auto-replies.
    await call(ctx, A.token, "PATCH", "/settings/web-form", { autoReplyEnabled: true });
    const still = await sendEmail(ctx, A.companyId, inA.token, { from: "Una <una@example.com>", subject: "Garage", text: "Garage floor" });
    assert.equal(still.data.auto_reply, null);
    assert.equal(outbox(), start);

    const on = (await call(ctx, A.token, "PATCH", "/settings/inbound-email", { autoReplyEnabled: true })).data.inboundEmail;
    assert.equal(on.autoReplyEnabled, true);
    const fresh = await sendEmail(ctx, A.companyId, inA.token, { from: "Nina New <nina@example.com>", subject: "Garage floor", text: "How much for a garage floor?" });
    assert.ok(fresh.data.auto_reply);
    assert.equal(fresh.data.auto_reply.status, "blocked", "still behind GHL_ALLOW_OUTBOUND");
    assert.equal(outbox(), start + 1);
    const row = one<any>(ctx.db, "SELECT * FROM outbox_messages WHERE company_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", A.companyId);
    assert.equal(row.to_address, "nina@example.com");
    assert.match(row.body, /phone number/);
    assert.equal(one<any>(ctx.db, "SELECT missing_info_auto_reply_at FROM leads WHERE id = ?", fresh.data.lead_id).missing_info_auto_reply_at !== null, true, "claimed in the DB");

    const followUp = await sendEmail(ctx, A.companyId, inA.token, { from: "nina@example.com", subject: "Re: Garage floor", text: "Any update?" });
    assert.equal(followUp.data.action, "lead_updated");
    assert.equal(followUp.data.auto_reply, null);
    const known = await sendEmail(ctx, A.companyId, inA.token, { from: "otto@example.com", subject: "Re: Patio", text: "Hello again" });
    assert.equal(known.data.auto_reply, null, "never for existing leads/customers");
    const complete = await sendEmail(ctx, A.companyId, inA.token, { from: "Cal Complete <cal@example.com>", subject: "Patio quote", text: "Patio coating at 5 Oak Ln, Milton, FL 32570. Call 850-555-0155." });
    assert.equal(complete.data.completeness, "green");
    assert.equal(complete.data.auto_reply, null, "nothing missing, nothing to ask");
    assert.equal(outbox(), start + 1, "at most one auto-reply");
  } finally {
    if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
    else process.env.GHL_ALLOW_OUTBOUND = previous;
  }
});

test("AI read (when live): can drop a non-lead, only keeps details that are really in the email, and respects the daily cap", async () => {
  const { ctx, A, inA } = await setup();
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
    reply = '{"is_lead": false, "reason": "job application", "first_name": null}';
    const before = leadCount(ctx, A.companyId);
    const job = await sendEmail(ctx, A.companyId, inA.token, { from: "Jake Jobs <jake@example.com>", subject: "Installer position", text: "I have 5 years experience installing floors, are you hiring?" });
    assert.equal(job.data.action, "ignored");
    assert.match(job.data.reason, /^ai_not_lead/);
    assert.equal(leadCount(ctx, A.companyId), before);

    // The model "finds" a phone and ZIP that aren't in the email; they're thrown out. The real city is kept.
    reply = '{"is_lead": true, "reason": "garage quote", "first_name": "Lara", "last_name": "Lane", "phone": "850-555-0999", "address1": null, "city": "Gulf Breeze", "state": "FL", "postal_code": "32563", "project": "garage floor"}';
    const lead = await sendEmail(ctx, A.companyId, inA.token, { from: "lara@example.com", subject: "Floor", text: "Hi, this is Lara Lane in Gulf Breeze, I'd like my garage done." });
    assert.equal(lead.data.action, "lead_created");
    const row = one<any>(ctx.db, "SELECT * FROM leads WHERE id = ?", lead.data.lead_id);
    assert.equal(row.phone, null, "made-up phone is dropped");
    assert.equal(row.postal_code, null, "made-up ZIP is dropped");
    assert.equal(row.city, "Gulf Breeze");
    assert.equal(row.first_name, "Lara");
    assert.equal(row.last_name, "Lane");
    assert.equal(lead.data.completeness, "red");

    // Broken model output falls back to rules (still a lead).
    reply = "not json";
    const broken = await sendEmail(ctx, A.companyId, inA.token, { from: "Bo <bo@example.com>", subject: "Patio", text: "Patio coating please" });
    assert.equal(broken.data.action, "lead_created");

    process.env.AI_DAILY_QUESTION_CAP = "1";
    const callsBefore = calls;
    const capped = await sendEmail(ctx, A.companyId, inA.token, { from: "Cy <cy@example.com>", subject: "Driveway", text: "Driveway coating?" });
    assert.equal(capped.data.action, "lead_created", "rules still work over the cap");
    assert.equal(calls, callsBefore, "no model call over the cap");
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of [["AI_PROVIDER", saved.p], ["AI_API_KEY", saved.k], ["AI_MODEL", saved.m], ["AI_BASE_URL", saved.b], ["AI_DAILY_QUESTION_CAP", saved.cap], ["DEMO_MODE", saved.demo]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("parsing: Mailgun / Postmark shapes, quoted replies, signatures and addresses", () => {
  const mailgun = normalizeInboundEmail({ sender: "kim@example.com", from: "Kim Kay <kim@example.com>", subject: "Hi", "body-plain": "full", "stripped-text": "Just the reply", "Message-Id": "<a@b>", "message-headers": JSON.stringify([["Precedence", "bulk"]]) });
  assert.equal(mailgun.fromEmail, "kim@example.com");
  assert.equal(mailgun.fromName, "Kim Kay");
  assert.equal(mailgun.reply, "Just the reply");
  assert.equal(mailgun.messageId, "<a@b>");
  assert.equal(mailgun.headers.get("precedence"), "bulk");
  const postmark = normalizeInboundEmail({ FromFull: { Email: "Lee@Example.com", Name: "Lee Lo" }, Subject: "Pool deck", TextBody: "Pool deck at 77 Palm Dr, Navarre, FL 32566", MessageID: "pm-1", Headers: [{ Name: "Auto-Submitted", Value: "no" }] });
  assert.equal(postmark.fromEmail, "lee@example.com");
  assert.equal(hardFilter(postmark, { emails: new Set(), domains: new Set(), phones: new Set() }).lead, true, "Auto-Submitted: no is a person");
  const facts = extractFromEmail(postmark);
  assert.equal(facts.address1, "77 Palm Dr");
  assert.equal(facts.city, "Navarre");
  assert.equal(facts.state, "FL");
  assert.equal(facts.postalCode, "32566");
  assert.equal(facts.serviceType, "Pool deck");
  assert.equal(facts.firstName, "Lee");
  const html = normalizeInboundEmail({ from: "a@example.com", html: "<p>Garage floor</p><p>Phone: 850 555 0177</p>" });
  assert.equal(extractFromEmail(html).phone, "+18505550177");
  assert.equal(stripQuotedReply("Yes please\n\nOn Mon, Dec 1, 2026 at 9:00 AM Bob <b@x.com> wrote:\n> old"), "Yes please");
  assert.equal(stripQuotedReply("Ok\n-----Original Message-----\nFrom: x"), "Ok");
  const signed = normalizeInboundEmail({ from: "info@abcwarehouse.example", subject: "Warehouse floor", text: "Need a quote for our warehouse floor.\n\nThanks,\nMaria Lopez\n850-555-0122" });
  const signedFacts = extractFromEmail(signed, new Set(["+18505550100"]));
  assert.equal(signedFacts.firstName, "Maria");
  assert.equal(signedFacts.lastName, "Lopez");
  assert.equal(signedFacts.phone, "+18505550122");
  assert.equal(signedFacts.serviceType, "Commercial / shop");
  assert.equal(extractFromEmail(normalizeInboundEmail({ from: "z@example.com", text: "Call us at (850) 555-0100" }), new Set(["+18505550100"])).phone, null, "the company's own number isn't the customer's");
});
