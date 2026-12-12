/**
 * Automatic GoHighLevel contact lookup/creation (Dec 12, 2026): a customer with no ghl_contact_id is found (or, only if none
 * exists, created) in THEIR company's own GoHighLevel location the first time an email or text goes out, the id is saved on
 * the customer row, and the message is sent to it. globalThis.fetch is replaced with a fake GoHighLevel: anything else throws,
 * so no real contact, email or text can be made.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { migrate, one, openDatabase, run } from "../src/db";
import { LiveGhlClient } from "../src/ghl/live";
import { MockGhlClient } from "../src/ghl/mock";
import { IDS, seedFortress } from "../src/seed";
import { encryptSecret, ensureGhlContact } from "../src/services/ghlConnect";
import { recordCustomerSend } from "../src/services/office";

const BASE = "https://services.leadconnectorhq.com";
const FORTRESS_PIT = "pit-fortress-fake-0001";
const OTHER_PIT = "pit-other-fake-0002";
const OTHER_LOCATION = "loc_other_company";

type Call = { method: string; path: string; token: string; body: Record<string, unknown> | null };
type Contact = { id: string; email: string; phone: string; firstName: string };

function fakeGhl() {
  const calls: Call[] = [];
  // One contact book per location, picked by the bearer token. A token can only see its own location.
  const books: Record<string, Contact[]> = { [FORTRESS_GHL.locationId]: [], [OTHER_LOCATION]: [] };
  const tokenLocation: Record<string, string> = { [FORTRESS_PIT]: FORTRESS_GHL.locationId, [OTHER_PIT]: OTHER_LOCATION };
  const state = { searchStatus: 0, upsertStatus: 0, sendStatus: 0, next: 1 };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(BASE)) throw new Error("Unexpected network call in a test: " + url);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const token = (headers.get("authorization") ?? "").replace("Bearer ", "");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const pathOnly = url.slice(BASE.length);
    calls.push({ method, path: pathOnly, token, body });
    const location = tokenLocation[token];
    if (!location) return new Response("bad token", { status: 401 });
    const book = books[location];
    if (method === "GET" && pathOnly.startsWith("/contacts/search/duplicate")) {
      if (state.searchStatus) return new Response(JSON.stringify({ message: "nope" }), { status: state.searchStatus });
      const query = new URL(url).searchParams;
      assert.equal(query.get("locationId"), location, "lookup asks for the token's own location");
      const email = query.get("email");
      const number = query.get("number");
      const hit = book.find((contact) => (email && contact.email === email) || (number && contact.phone === number));
      return Response.json({ contact: hit ? { id: hit.id } : null });
    }
    if (method === "POST" && pathOnly === "/contacts/upsert") {
      if (state.upsertStatus) return new Response(JSON.stringify({ message: "Invalid email" }), { status: state.upsertStatus });
      assert.equal(body?.locationId, location, "upsert writes to the token's own location");
      const email = String(body?.email ?? "");
      const phone = String(body?.phone ?? "");
      const hit = book.find((contact) => (email && contact.email === email) || (phone && contact.phone === phone));
      if (hit) return Response.json({ contact: { id: hit.id }, new: false });
      const made = { id: "ghlc_" + state.next++, email, phone, firstName: String(body?.firstName ?? "") };
      book.push(made);
      return Response.json({ contact: { id: made.id }, new: true });
    }
    if (method === "POST" && pathOnly === "/conversations/messages") {
      if (state.sendStatus) return new Response(JSON.stringify({ message: "refused" }), { status: state.sendStatus });
      return Response.json({ messageId: "gm_" + calls.length, conversationId: "gc_" + String(body?.contactId) });
    }
    return new Response("not found", { status: 404 });
  };
  return {
    calls,
    books,
    state,
    fetchImpl,
    contactCalls: () => calls.filter((call) => call.path.startsWith("/contacts")),
    sends: () => calls.filter((call) => call.method === "POST" && call.path === "/conversations/messages"),
  };
}

function ctxSetup() {
  const fake = fakeGhl();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fake.fetchImpl;
  const saved = { loc: process.env.GHL_LOCATION_ID, out: process.env.GHL_ALLOW_OUTBOUND, demo: process.env.DEMO_MODE };
  process.env.GHL_LOCATION_ID = FORTRESS_GHL.locationId;
  process.env.GHL_ALLOW_OUTBOUND = "1";
  delete process.env.DEMO_MODE;
  const db = openDatabase(":memory:");
  migrate(db);
  const now = new Date("2026-12-12T15:00:00.000Z");
  seedFortress(db, { inProgressStageId: "stage_ip", now, webhookSecret: "test-webhook-secret" });
  run(db, "UPDATE companies SET ghl_direct_send = 1 WHERE id = ?", IDS.company);
  const ghl = new LiveGhlClient({ token: FORTRESS_PIT, locationId: FORTRESS_GHL.locationId, sleepImpl: async () => {} });
  const deps = { db, ghl, now: () => now, uploadDir: "/tmp", authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" };
  // A second company with its OWN token and location.
  run(db, "INSERT INTO companies (id, name, slug, timezone, created_at, ghl_direct_send) VALUES ('co_other', 'Other Co', 'other', 'America/Chicago', '2026-10-22T00:00:00.000Z', 1)");
  run(
    db,
    "INSERT INTO ghl_connections (company_id, location_id, pipeline_id, pipeline_name, job_scheduled_stage_id, job_scheduled_stage_name, in_progress_stage_name, job_completed_stage_id, job_completed_stage_name, sms_from_number, timezone, quiet_start_hour, quiet_end_hour, webhook_secret, updated_at, pit_ciphertext) VALUES ('co_other', ?, 'p', 'P', 's1', 'S1', 'In Progress', 's3', 'S3', '+18505550100', 'America/Chicago', 21, 8, 'wh', '2026-10-22T00:00:00.000Z', ?)",
    OTHER_LOCATION,
    encryptSecret(OTHER_PIT),
  );
  const addCustomer = (id: string, companyId: string, fields: { ghl?: string | null; first?: string; email?: string | null; phone?: string | null }) =>
    run(
      db,
      "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at) VALUES (?, ?, ?, ?, 'Test', ?, ?, '1 Main St', 'Pensacola', 'FL', '32501', 0, '2026-12-12T00:00:00.000Z')",
      id,
      companyId,
      fields.ghl ?? null,
      fields.first ?? "Pat",
      fields.phone === undefined ? "(850) 555-0144" : fields.phone,
      fields.email === undefined ? "pat@example.com" : fields.email,
    );
  const linkOf = (customerId: string) => one<{ ghl_contact_id: string | null }>(db, "SELECT ghl_contact_id FROM customers WHERE id = ?", customerId)!.ghl_contact_id;
  const done = () => {
    globalThis.fetch = realFetch;
    for (const [key, value] of [["GHL_LOCATION_ID", saved.loc], ["GHL_ALLOW_OUTBOUND", saved.out], ["DEMO_MODE", saved.demo]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  const send = (companyId: string, customerId: string, channel: "email" | "text", to: string | null) =>
    recordCustomerSend(deps, {
      companyId,
      estimateId: null,
      customerId,
      channel,
      to,
      subject: channel === "email" ? "Your estimate" : null,
      body: "Hello from the test",
      html: channel === "email" ? "<p>Hello from the test</p>" : null,
      attachmentName: null,
      actorId: null,
    });
  return { db, deps, fake, addCustomer, linkOf, send, done };
}

test("unlinked customer: reuses the existing GoHighLevel contact (no duplicate), saves ghl_contact_id, sends the email to it", async () => {
  const ctx = ctxSetup();
  try {
    ctx.fake.books[FORTRESS_GHL.locationId].push({ id: "ghlc_existing", email: "pat@example.com", phone: "", firstName: "Pat" });
    ctx.addCustomer("cust_pat", IDS.company, { email: "pat@example.com" });
    assert.equal(ctx.linkOf("cust_pat"), null);
    const out = await ctx.send(IDS.company, "cust_pat", "email", "pat@example.com");
    assert.equal(out.status, "sent", String(out.reason));
    assert.equal(ctx.linkOf("cust_pat"), "ghlc_existing");
    assert.equal(ctx.fake.books[FORTRESS_GHL.locationId].length, 1, "no duplicate contact was created");
    assert.equal(ctx.fake.contactCalls().filter((call) => call.method === "POST").length, 0, "found by the read-only lookup; nothing written to the contact");
    const sends = ctx.fake.sends();
    assert.equal(sends.length, 1);
    assert.equal(sends[0].body?.type, "Email");
    assert.equal(sends[0].body?.contactId, "ghlc_existing");
    assert.equal(sends[0].token, FORTRESS_PIT);
    assert.equal("emailTo" in (sends[0].body ?? {}), false);
    // Second send: already linked, so no more contact calls.
    const before = ctx.fake.contactCalls().length;
    assert.equal((await ctx.send(IDS.company, "cust_pat", "email", "pat@example.com")).status, "sent");
    assert.equal(ctx.fake.contactCalls().length, before);
  } finally {
    ctx.done();
  }
});

test("unlinked customer with no contact in GoHighLevel: one is created with email/phone/name/address, saved, then the text goes to it", async () => {
  const ctx = ctxSetup();
  try {
    ctx.addCustomer("cust_new", IDS.company, { first: "Nora", email: "nora@example.com", phone: "850-555-0177" });
    const out = await ctx.send(IDS.company, "cust_new", "text", "+18505550177");
    assert.equal(out.status, "sent", String(out.reason));
    const link = ctx.linkOf("cust_new");
    assert.match(link ?? "", /^ghlc_/);
    const upserts = ctx.fake.calls.filter((call) => call.path === "/contacts/upsert");
    assert.equal(upserts.length, 1);
    assert.deepEqual(
      { first: upserts[0].body?.firstName, email: upserts[0].body?.email, phone: upserts[0].body?.phone, address: upserts[0].body?.address1, zip: upserts[0].body?.postalCode, loc: upserts[0].body?.locationId },
      { first: "Nora", email: "nora@example.com", phone: "+18505550177", address: "1 Main St", zip: "32501", loc: FORTRESS_GHL.locationId },
    );
    const sends = ctx.fake.sends();
    assert.equal(sends[0].body?.type, "SMS");
    assert.equal(sends[0].body?.contactId, link);
    // A second customer with the same phone number matches the contact that now exists: still one contact.
    ctx.addCustomer("cust_dupe", IDS.company, { first: "Nora2", email: null, phone: "850-555-0177" });
    const dupe = await ctx.send(IDS.company, "cust_dupe", "text", "+18505550177");
    assert.equal(dupe.status, "sent", String(dupe.reason));
    assert.equal(ctx.fake.books[FORTRESS_GHL.locationId].length, 1, "still one contact for that phone number");
    assert.equal(ctx.fake.sends().at(-1)?.body?.contactId, link);
  } finally {
    ctx.done();
  }
});

test("a second customer that matches a contact already held by another customer in the company still sends, and does not crash on the unique link", async () => {
  const ctx = ctxSetup();
  try {
    ctx.addCustomer("cust_a", IDS.company, { ghl: "ghlc_shared", email: "same@example.com" });
    ctx.fake.books[FORTRESS_GHL.locationId].push({ id: "ghlc_shared", email: "same@example.com", phone: "", firstName: "Same" });
    ctx.addCustomer("cust_b", IDS.company, { email: "same@example.com" });
    const out = await ctx.send(IDS.company, "cust_b", "email", "same@example.com");
    assert.equal(out.status, "sent", String(out.reason));
    assert.equal(ctx.linkOf("cust_b"), null, "the id belongs to cust_a, so cust_b is not linked to it");
    assert.equal(ctx.fake.sends()[0].body?.contactId, "ghlc_shared");
  } finally {
    ctx.done();
  }
});

test("already-linked customer: the saved ghl_contact_id is used directly, with no contact lookup at all", async () => {
  const ctx = ctxSetup();
  try {
    ctx.addCustomer("cust_linked", IDS.company, { ghl: "ghlc_saved" });
    const out = await ctx.send(IDS.company, "cust_linked", "email", "pat@example.com");
    assert.equal(out.status, "sent");
    assert.equal(ctx.fake.contactCalls().length, 0);
    assert.equal(ctx.fake.sends()[0].body?.contactId, "ghlc_saved");
    assert.equal(ctx.linkOf("cust_linked"), "ghlc_saved");
  } finally {
    ctx.done();
  }
});

test("multi-company isolation: each company uses only its own token and location, and a company cannot touch another's customer", async () => {
  const ctx = ctxSetup();
  try {
    // The same person exists as a Fortress contact only.
    ctx.fake.books[FORTRESS_GHL.locationId].push({ id: "ghlc_fortress_pat", email: "pat@example.com", phone: "", firstName: "Pat" });
    ctx.addCustomer("cust_f", IDS.company, { email: "pat@example.com" });
    ctx.addCustomer("cust_o", "co_other", { email: "pat@example.com" });

    const other = await ctx.send("co_other", "cust_o", "email", "pat@example.com");
    assert.equal(other.status, "sent", String(other.reason));
    const otherLink = ctx.linkOf("cust_o");
    assert.notEqual(otherLink, "ghlc_fortress_pat", "never reuses a contact from another company's location");
    assert.equal(ctx.fake.books[OTHER_LOCATION].length, 1);
    assert.equal(ctx.fake.books[FORTRESS_GHL.locationId].length, 1, "Fortress's contact book is untouched");
    assert.ok(ctx.fake.calls.every((call) => call.token === OTHER_PIT), "every call so far used the other company's token");
    assert.equal(ctx.linkOf("cust_f"), null, "Fortress's customer row is untouched");

    const mine = await ctx.send(IDS.company, "cust_f", "email", "pat@example.com");
    assert.equal(mine.status, "sent", String(mine.reason));
    assert.equal(ctx.linkOf("cust_f"), "ghlc_fortress_pat");
    const last = ctx.fake.sends().at(-1)!;
    assert.equal(last.token, FORTRESS_PIT);
    assert.equal(last.body?.contactId, "ghlc_fortress_pat");

    // Another company's customer id can never be linked through this company.
    ctx.addCustomer("cust_o2", "co_other", { email: "zed@example.com" });
    const calls = ctx.fake.calls.length;
    const cross = await ensureGhlContact(ctx.deps, { companyId: IDS.company, customerId: "cust_o2", channel: "email" });
    assert.equal(cross.ok, false);
    assert.equal(ctx.linkOf("cust_o2"), null);
    assert.equal(ctx.fake.calls.length, calls, "no GoHighLevel call for a customer outside the company");
    const crossSend = await ctx.send(IDS.company, "cust_o2", "email", "zed@example.com");
    assert.equal(crossSend.status, "failed");
    assert.equal(ctx.fake.calls.length, calls);
  } finally {
    ctx.done();
  }
});

test("a company without its own GoHighLevel connection never borrows another company's", async () => {
  const ctx = ctxSetup();
  try {
    run(ctx.db, "INSERT INTO companies (id, name, slug, timezone, created_at, ghl_direct_send) VALUES ('co_none', 'No GHL Co', 'none', 'America/Chicago', '2026-10-22T00:00:00.000Z', 1)");
    ctx.addCustomer("cust_n", "co_none", { email: "n@example.com" });
    const out = await ctx.send("co_none", "cust_n", "email", "n@example.com");
    assert.equal(out.status, "failed");
    assert.match(out.reason ?? "", /GoHighLevel isn't connected/);
    assert.equal(ctx.fake.calls.length, 0);
    assert.equal(ctx.linkOf("cust_n"), null);
  } finally {
    ctx.done();
  }
});

test("missing email / missing phone: a clear message, nothing created in GoHighLevel, nothing sent", async () => {
  const ctx = ctxSetup();
  try {
    ctx.addCustomer("cust_noemail", IDS.company, { email: null });
    const noTo = await ctx.send(IDS.company, "cust_noemail", "email", null);
    assert.equal(noTo.status, "blocked");
    assert.match(noTo.reason ?? "", /No email address/);
    const direct = await ensureGhlContact(ctx.deps, { companyId: IDS.company, customerId: "cust_noemail", channel: "email" });
    assert.deepEqual(direct.ok ? null : /no email address on file/.test(direct.reason), true);
    ctx.addCustomer("cust_nophone", IDS.company, { phone: null, email: "np@example.com" });
    const text = await ctx.send(IDS.company, "cust_nophone", "text", "+18505550100");
    assert.equal(text.status, "failed");
    assert.match(text.reason ?? "", /no valid phone number/);
    assert.equal(ctx.fake.calls.length, 0);
    assert.equal(ctx.linkOf("cust_noemail"), null);
  } finally {
    ctx.done();
  }
});

test("GoHighLevel errors: friendly failed outcome, no crash, customer stays unlinked, nothing sent", async () => {
  const ctx = ctxSetup();
  try {
    ctx.addCustomer("cust_err", IDS.company, { email: "err@example.com" });
    ctx.fake.state.searchStatus = 500;
    const a = await ctx.send(IDS.company, "cust_err", "email", "err@example.com");
    assert.equal(a.status, "failed");
    assert.match(a.reason ?? "", /Couldn't find or create this customer in GoHighLevel/);
    ctx.fake.state.searchStatus = 0;
    ctx.fake.state.upsertStatus = 422;
    const b = await ctx.send(IDS.company, "cust_err", "email", "err@example.com");
    assert.equal(b.status, "failed");
    assert.match(b.reason ?? "", /Couldn't find or create this customer in GoHighLevel/);
    assert.equal(ctx.linkOf("cust_err"), null);
    assert.equal(ctx.fake.sends().length, 0);
    assert.equal(one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM outbox_messages WHERE status = 'failed'")!.n, 2, "both failures are recorded in the outbox as failed");
    // The contact exists but GoHighLevel refuses the send itself: still a normal failed outcome, and the link is kept.
    ctx.fake.state.upsertStatus = 0;
    ctx.fake.state.sendStatus = 422;
    const c = await ctx.send(IDS.company, "cust_err", "email", "err@example.com");
    assert.equal(c.status, "failed");
    assert.match(c.reason ?? "", /GoHighLevel didn't accept it/);
    assert.match(ctx.linkOf("cust_err") ?? "", /^ghlc_/);
  } finally {
    ctx.done();
  }
});

test("a token without the search scope falls back to upsert (which matches by email, so still no duplicate)", async () => {
  const ctx = ctxSetup();
  try {
    ctx.fake.books[FORTRESS_GHL.locationId].push({ id: "ghlc_old", email: "scope@example.com", phone: "", firstName: "Scope" });
    ctx.addCustomer("cust_scope", IDS.company, { email: "scope@example.com" });
    ctx.fake.state.searchStatus = 403;
    const out = await ctx.send(IDS.company, "cust_scope", "email", "scope@example.com");
    assert.equal(out.status, "sent", String(out.reason));
    assert.equal(ctx.linkOf("cust_scope"), "ghlc_old");
    assert.equal(ctx.fake.books[FORTRESS_GHL.locationId].length, 1);
  } finally {
    ctx.done();
  }
});

test("an email sent to a different address than the customer's main one keeps the emailTo override, with the main email on the contact", async () => {
  const ctx = ctxSetup();
  try {
    ctx.addCustomer("cust_alt", IDS.company, { email: "main@example.com" });
    const out = await ctx.send(IDS.company, "cust_alt", "email", "spouse@example.com");
    assert.equal(out.status, "sent", String(out.reason));
    assert.equal(ctx.fake.sends()[0].body?.emailTo, "spouse@example.com");
    assert.equal(ctx.fake.calls.find((call) => call.path === "/contacts/upsert")?.body?.email, "main@example.com");
  } finally {
    ctx.done();
  }
});

test("mock client: findOrCreateContact reuses a contact by email or phone and only creates when none matches", async () => {
  const mock = new MockGhlClient();
  const base = { locationId: "loc", firstName: "A", lastName: "B", address1: null, city: null, state: null, postalCode: null };
  const first = await mock.findOrCreateContact({ ...base, email: "a@example.com", phone: "+18505550101" });
  assert.equal(first.created, true);
  assert.deepEqual(await mock.findOrCreateContact({ ...base, email: "A@Example.com", phone: null }), { contactId: first.contactId, created: false });
  assert.deepEqual(await mock.findOrCreateContact({ ...base, email: null, phone: "+18505550101" }), { contactId: first.contactId, created: false });
  assert.equal((await mock.findOrCreateContact({ ...base, email: "c@example.com", phone: null })).created, true);
});

test("live client refuses a location that is not its own and a lookup with neither email nor phone", async () => {
  const ctx = ctxSetup();
  try {
    const client = new LiveGhlClient({ token: FORTRESS_PIT, locationId: FORTRESS_GHL.locationId, sleepImpl: async () => {} });
    const base = { firstName: "A", lastName: "B", address1: null, city: null, state: null, postalCode: null };
    await assert.rejects(client.findOrCreateContact({ ...base, locationId: OTHER_LOCATION, email: "a@example.com", phone: null }), /does not match/);
    await assert.rejects(client.findOrCreateContact({ ...base, locationId: FORTRESS_GHL.locationId, email: null, phone: null }), /email or a phone/);
    assert.equal(ctx.fake.calls.length, 0);
  } finally {
    ctx.done();
  }
});
