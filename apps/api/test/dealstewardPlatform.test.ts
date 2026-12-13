import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { BYO_LICENSE_ATTESTATION, ESIGN_CONSENT, FORTRESS_GHL } from "@serviceprolink/shared";
import { one } from "../src/db";
import { flushDealStewardWebhooks, resetDealStewardWebhookTestHooks, setDealStewardWebhookTestHooks } from "../src/dealsteward/integrations";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function acroPdf(): string {
  const source = `%PDF-1.4
4 0 obj
<< /FT /Tx /T (BuyerName) /Ff 2 >>
endobj
%%EOF`;
  return Buffer.from(source).toString("base64");
}

async function call(ctx: ReturnType<typeof createContext>, token: string, method: string, path: string, body?: unknown, headers?: Record<string, string>) {
  const response = await ctx.app.request(path, {
    method,
    headers: { ...auth(token), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, any> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: response.status, data, text };
}

async function signUp(ctx: ReturnType<typeof createContext>, email: string) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Palm Brokerage", ownerName: "Bea Broker", email, password: "palm long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const data = (await response.json()) as { token: string };
  assert.equal(response.status, 201);
  return data.token;
}

test("calendar isolation, feed, ics, and Florida reminder quiet hours", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const other = await signUp(ctx, "bea-cal@palm.example");
  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "4 Palm Court, Naples, FL", effectiveDate: "2026-04-01", closingDate: "2026-05-15" });
  const dealId = deal.data.deal.id as string;
  const party = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/parties`, { role: "buyer", name: "Mina Buyer", phone: "(850) 555-0177", ghlContactId: "contact_cal_mina" });
  const partyId = party.data.party.id as string;
  const created = await call(ctx, dawn.token, "POST", "/dealsteward/calendar/events", {
    title: "Naples showing",
    eventType: "showing",
    dealId,
    partyIds: [partyId],
    startAt: "2026-04-02T15:00:00.000Z",
    endAt: "2026-04-02T16:00:00.000Z",
    timezone: "America/New_York",
  });
  assert.equal(created.status, 201, created.text);
  const eventId = created.data.event.id as string;
  const hidden = await call(ctx, other, "GET", `/dealsteward/calendar/events/${eventId}/ics`);
  assert.equal(hidden.status, 404);
  const foreignList = await call(ctx, other, "GET", "/dealsteward/calendar/events?from=2026-04-01T00:00:00.000Z&to=2026-06-01T00:00:00.000Z");
  assert.equal(JSON.stringify(foreignList.data).includes("Naples"), false);
  const feed = await call(ctx, dawn.token, "GET", "/dealsteward/calendar?from=2026-04-01T00:00:00.000Z&to=2026-06-01T00:00:00.000Z&dealId=" + dealId);
  assert.equal(feed.status, 200, feed.text);
  const items = feed.data.items as { kind: string; title: string }[];
  assert.equal(items.some((item) => item.kind === "event" && item.title === "Naples showing"), true);
  assert.equal(items.some((item) => item.kind === "deadline" && item.title === "escrow deadline"), true);
  const ics = await ctx.app.request(`/dealsteward/calendar/events/${eventId}/ics`, { headers: auth(dawn.token) });
  const body = await ics.text();
  assert.match(body, /BEGIN:VCALENDAR\r\nVERSION:2\.0/);
  assert.match(body, /UID:/);
  assert.match(body, /DTSTART:20260402T150000Z/);
  assert.match(body, /SUMMARY:Naples showing/);
  assert.match(body, /END:VCALENDAR\r\n$/);
  const updated = await call(ctx, dawn.token, "PATCH", `/dealsteward/calendar/events/${eventId}`, { title: "Naples showing updated" });
  assert.equal(updated.data.event.title, "Naples showing updated");
  await call(ctx, dawn.token, "PATCH", "/dealsteward/settings", { a2pStatus: "approved", a2pBrand: "Palm", a2pCampaign: "C1" });
  ctx.now.value = new Date("2026-10-22T12:30:00.000Z");
  const held = await call(ctx, dawn.token, "POST", `/dealsteward/calendar/events/${eventId}/reminder/send`, { partyId });
  assert.equal(held.data.message.status, "draft", held.text);
  assert.equal(held.data.needsApproval, true);
  assert.equal(ctx.ghl.messages.length, 0);
  const noConsent = await call(ctx, dawn.token, "POST", `/dealsteward/calendar/events/${eventId}/reminder/send`, { partyId, confirm: true });
  assert.equal(noConsent.data.error.code, "SMS_CONSENT_REQUIRED");
  await call(ctx, dawn.token, "POST", `/dealsteward/parties/${partyId}/consent`, { granted: true, source: "Written showing consent" });
  const queued = await call(ctx, dawn.token, "POST", `/dealsteward/calendar/events/${eventId}/reminder/send`, { partyId, confirm: true });
  assert.equal(queued.data.message.status, "queued", queued.text);
  assert.equal(ctx.ghl.messages.length, 0);
  ctx.now.value = new Date("2026-10-22T13:00:00.000Z");
  const sent = await call(ctx, dawn.token, "POST", `/dealsteward/calendar/events/${eventId}/reminder/send`, { partyId, confirm: true });
  assert.equal(sent.data.message.status, "sent", sent.text);
  assert.equal(ctx.ghl.messages.length, 1);
  const removed = await call(ctx, dawn.token, "DELETE", `/dealsteward/calendar/events/${eventId}`);
  assert.equal(removed.data.deleted, true);
});

test("e-sign consent, audit trail, and completed record", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const other = await signUp(ctx, "bea-sign@palm.example");
  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "9 Banyan Street" });
  const dealId = deal.data.deal.id as string;
  const template = await call(ctx, dawn.token, "POST", "/dealsteward/templates", { name: "Broker form", fileBase64: acroPdf(), licenseAttestation: BYO_LICENSE_ATTESTATION });
  const templateId = template.data.template.id as string;
  const draft = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/contracts`, { templateId, intake: { buyerName: "Ada Lovelace" } });
  const draftId = draft.data.contract.id as string;
  const early = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/signatures`, { draftId, signers: [{ name: "Ada Lovelace", role: "buyer" }] });
  assert.equal(early.status, 409);
  await call(ctx, dawn.token, "POST", `/dealsteward/contracts/${draftId}/approve`, { confirm: true });
  const request = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/signatures`, {
    draftId,
    signers: [{ name: "Ada Lovelace", role: "buyer", email: "ada@example.com" }, { name: "Grace Hopper", role: "seller" }],
  });
  assert.equal(request.status, 201, request.text);
  const requestId = request.data.request.id as string;
  const signers = request.data.request.signers as { token: string; name: string }[];
  assert.equal(signers.length, 2);
  const denied = await call(ctx, other, "GET", `/dealsteward/signatures/${requestId}`);
  assert.equal(denied.status, 404);
  const viewed = await ctx.app.request(`/sign/${signers[0]!.token}`, { headers: { "x-forwarded-for": "203.0.113.10", "user-agent": "BuyerBrowser" } });
  assert.equal(viewed.status, 200);
  const missing = await ctx.app.request(`/sign/${signers[0]!.token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signatureType: "typed", signatureData: "Ada Lovelace" }) });
  assert.equal(missing.status, 400);
  const signed = await ctx.app.request(`/sign/${signers[0]!.token}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10", "user-agent": "BuyerBrowser" },
    body: JSON.stringify({ esignConsent: true, consentText: ESIGN_CONSENT, signatureType: "typed", signatureData: "Ada Lovelace" }),
  });
  assert.equal(signed.status, 200);
  await ctx.app.request(`/sign/${signers[1]!.token}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.8", "user-agent": "SellerBrowser" },
    body: JSON.stringify({ esignConsent: true, consentText: ESIGN_CONSENT, signatureType: "typed", signatureData: "Grace Hopper" }),
  });
  const record = await call(ctx, dawn.token, "GET", `/dealsteward/signatures/${requestId}`);
  assert.equal(record.data.request.status, "completed");
  assert.equal(record.data.request.audit.some((item: { action: string; ip: string }) => item.action === "signed" && item.ip === "203.0.113.10"), true);
  const certificate = await ctx.app.request(`/dealsteward/signatures/${requestId}/certificate`, { headers: auth(dawn.token) });
  const pdf = Buffer.from(await certificate.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.equal(pdf.includes(record.data.request.documentSha256), true);
  assert.equal(pdf.includes("Ada Lovelace"), true);
  assert.equal(pdf.includes("Grace Hopper"), true);
});

test("document vault review and seller net sheet math", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const other = await signUp(ctx, "bea-doc@palm.example");
  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "seller", propertyAddress: "2 Coral Way" });
  const dealId = deal.data.deal.id as string;
  const first = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/documents`, { name: "Disclosure", category: "disclosure", contentType: "application/pdf", fileBase64: Buffer.from("%PDF-1.4 disclosure").toString("base64") });
  const second = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/documents`, { name: "Disclosure", category: "disclosure", contentType: "application/pdf", fileBase64: Buffer.from("%PDF-1.4 disclosure v2").toString("base64") });
  assert.equal(second.data.document.version, 2);
  const queue = await call(ctx, dawn.token, "GET", "/dealsteward/compliance/queue");
  assert.equal(queue.data.documents.some((doc: { id: string }) => doc.id === first.data.document.id), true);
  const hidden = await call(ctx, other, "GET", `/dealsteward/deals/${dealId}/documents`);
  assert.equal(hidden.status, 404);
  const needs = await call(ctx, dawn.token, "POST", `/dealsteward/documents/${first.data.document.id}/review`, { status: "needs_fix", notes: "Missing page 2" });
  assert.equal(needs.data.document.reviewStatus, "needs_fix");
  const approved = await call(ctx, dawn.token, "POST", `/dealsteward/documents/${second.data.document.id}/review`, { status: "approved", notes: "Accepted" });
  assert.equal(approved.data.document.reviewStatus, "approved");
  assert.ok(approved.data.document.reviewedBy);
  assert.ok(approved.data.document.reviewedAt);
  const sheet = await call(ctx, dawn.token, "PUT", `/dealsteward/deals/${dealId}/net-sheet`, {
    salePrice: 400000,
    mortgagePayoffs: [200000],
    titleFees: 1500,
    proratedTaxes: 800,
    hoaFees: 250,
    sellerConcessions: 2000,
    listingCommissionPercent: 3,
    buyerBrokerPercent: 2.5,
    split: { agentSplitPercent: 70, transactionFee: 395, referralPercent: 10 },
  });
  assert.equal(sheet.data.sheet.docStamp, 2800);
  assert.equal(sheet.data.sheet.estimatedNet, 170650);
  const miami = await call(ctx, dawn.token, "POST", "/dealsteward/net-sheet/calculate", { salePrice: 400000, miamiDade: true, split: { gross: 10000, agentSplitPercent: 70, transactionFee: 395, referralPercent: 10 } });
  assert.equal(miami.data.sheet.docStamp, 2400);
  assert.equal(miami.data.split.agentNet, 5905);
  assert.equal(miami.data.split.brokerageNet, 2700);
  const saved = await call(ctx, other, "GET", `/dealsteward/deals/${dealId}/net-sheet`);
  assert.equal(saved.status, 404);
});

test("showing feedback draft stays gated by consent and quiet hours", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "seller", propertyAddress: "8 Orange Ave" });
  const dealId = deal.data.deal.id as string;
  const party = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/parties`, { role: "co_op_agent", name: "Casey Agent", phone: "(850) 555-0188", ghlContactId: "contact_casey_show" });
  const partyId = party.data.party.id as string;
  const event = await call(ctx, dawn.token, "POST", "/dealsteward/calendar/events", {
    title: "Orange showing",
    eventType: "showing",
    dealId,
    partyIds: [partyId],
    startAt: "2026-04-03T18:00:00.000Z",
    endAt: "2026-04-03T18:30:00.000Z",
  });
  const eventId = event.data.event.id as string;
  const done = await call(ctx, dawn.token, "PATCH", `/dealsteward/calendar/events/${eventId}`, { status: "completed" });
  assert.equal(ctx.ghl.messages.length, 0);
  const draftId = done.data.feedback.draftId as string;
  assert.ok(draftId);
  const blocked = await call(ctx, dawn.token, "POST", `/dealsteward/messages/${draftId}/approve`, { confirm: true });
  assert.equal(blocked.data.error.code, "A2P_NOT_READY");
  await call(ctx, dawn.token, "PATCH", "/dealsteward/settings", { a2pStatus: "approved", a2pBrand: "Orange", a2pCampaign: "C2" });
  const noConsent = await call(ctx, dawn.token, "POST", `/dealsteward/messages/${draftId}/approve`, { confirm: true });
  assert.equal(noConsent.data.error.code, "SMS_CONSENT_REQUIRED");
  await call(ctx, dawn.token, "POST", `/dealsteward/parties/${partyId}/consent`, { granted: true, source: "Co-op agent text consent card" });
  ctx.now.value = new Date("2026-10-22T12:30:00.000Z");
  const queued = await call(ctx, dawn.token, "POST", `/dealsteward/messages/${draftId}/approve`, { confirm: true });
  assert.equal(queued.data.message.status, "queued");
  assert.equal(ctx.ghl.messages.length, 0);
  ctx.now.value = new Date("2026-10-22T13:00:00.000Z");
  const released = await call(ctx, dawn.token, "POST", "/dealsteward/messages/release-queued");
  assert.equal(released.data.released, 1);
  assert.equal(ctx.ghl.messages.length, 1);
  const logged = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/feedback`, { eventId, interestLevel: "high", priceOpinion: "at asking", conditionRating: "good", notes: "Loved the kitchen" });
  assert.equal(logged.status, 201);
  const list = await call(ctx, dawn.token, "GET", `/dealsteward/deals/${dealId}/feedback`);
  assert.equal(list.data.feedback[0].interestLevel, "high");
});

test("published tours are public and drafts stay hidden", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const other = await signUp(ctx, "bea-tour@palm.example");
  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "seller", propertyAddress: "1 Bay Lane" });
  const dealId = deal.data.deal.id as string;
  const tour = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/tours`, { title: "Bay Lane walkthrough" });
  const tourId = tour.data.tour.id as string;
  const slug = tour.data.tour.publicSlug as string;
  const hidden = await ctx.app.request(`/tour/${slug}`);
  assert.equal(hidden.status, 404);
  await call(ctx, dawn.token, "POST", `/dealsteward/tours/${tourId}/scenes`, { name: "Kitchen", mode: "photo_2d", contentType: "image/png", fileBase64: PNG });
  const withLiving = await call(ctx, dawn.token, "POST", `/dealsteward/tours/${tourId}/scenes`, { name: "Living", mode: "equirectangular_360", contentType: "image/png", fileBase64: PNG });
  const scenes = withLiving.data.tour.scenes as { id: string; name: string }[];
  const kitchen = scenes.find((scene) => scene.name === "Kitchen")!;
  const living = scenes.find((scene) => scene.name === "Living")!;
  const hotspot = await call(ctx, dawn.token, "POST", `/dealsteward/tours/${tourId}/scenes/${kitchen.id}/hotspots`, { targetSceneId: living.id, label: "To living", xPct: 40, yPct: 60, yaw: 10, pitch: 0 });
  assert.equal(hotspot.status, 201, hotspot.text);
  await call(ctx, dawn.token, "PATCH", `/dealsteward/tours/${tourId}`, { status: "published" });
  const published = await (await ctx.app.request(`/tour/${slug}`)).json() as { title: string; scenes: { name: string; hotspots: { label: string }[] }[] };
  assert.equal(published.title, "Bay Lane walkthrough");
  assert.equal(published.scenes.length, 2);
  assert.equal(published.scenes.find((scene) => scene.name === "Kitchen")?.hotspots[0]?.label, "To living");
  const image = await ctx.app.request(`/tour/${slug}/scenes/${kitchen.id}/image`);
  assert.equal(image.status, 200);
  const foreign = await call(ctx, other, "GET", `/dealsteward/deals/${dealId}/tours`);
  assert.equal(foreign.status, 404);
});

test("tenant API keys and signed outbound webhooks stay inside the brokerage", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const other = await signUp(ctx, "bea-hook@palm.example");
  const sent: { body: string; headers: Record<string, string> }[] = [];
  setDealStewardWebhookTestHooks({
    resolve: async () => ["1.1.1.1"],
    send: async (callInfo) => {
      sent.push(callInfo);
      return { status: 204 };
    },
  });
  try {
    const local = await call(ctx, dawn.token, "POST", "/dealsteward/integrations/webhooks", { label: "Local", targetUrl: "https://127.0.0.1/hook", events: ["deal.created"] });
    assert.equal(local.status, 400, local.text);
    const priv = await call(ctx, dawn.token, "POST", "/dealsteward/integrations/webhooks", { label: "Private", targetUrl: "https://10.1.1.1/hook", events: ["deal.created"] });
    assert.equal(priv.status, 400);
    const hook = await call(ctx, dawn.token, "POST", "/dealsteward/integrations/webhooks", { label: "Zapier", targetUrl: "https://hooks.dealsteward-receiver.com/catch", events: ["deal.created"] });
    assert.equal(hook.status, 201, hook.text);
    const secret = hook.data.signingSecret as string;
    const created = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "3 Hook Street" });
    await flushDealStewardWebhooks();
    assert.equal(sent.length, 1);
    const signature = sent[0]!.headers["X-DealSteward-Signature"];
    const timestamp = sent[0]!.headers["X-DealSteward-Timestamp"];
    const expected = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${sent[0]!.body}`).digest("hex")}`;
    assert.equal(signature, expected);
    assert.match(sent[0]!.body, /3 Hook Street/);
    const tested = await call(ctx, dawn.token, "POST", `/dealsteward/integrations/webhooks/${hook.data.id}/test`);
    assert.equal(tested.data.deliveries.some((row: { event: string; ok: boolean }) => row.event === "webhook.test" && row.ok), true);
    const foreignHooks = await call(ctx, other, "GET", "/dealsteward/integrations/webhooks");
    assert.equal(JSON.stringify(foreignHooks.data).includes("Zapier"), false);

    const key = await call(ctx, dawn.token, "POST", "/dealsteward/integrations/api-keys", { label: "Make" });
    assert.equal(key.status, 201);
    const plaintext = key.data.apiKey as string;
    assert.equal(plaintext.startsWith("ds_"), true);
    const listed = await call(ctx, dawn.token, "GET", "/dealsteward/integrations/api-keys");
    assert.equal(JSON.stringify(listed.data).includes(plaintext), false);
    assert.equal(listed.data.keys[0].prefix, plaintext.slice(0, 11));
    const stored = one<{ key_hash: string }>(ctx.db, `SELECT key_hash FROM dealsteward_api_keys WHERE id = ?`, key.data.id);
    assert.equal(stored?.key_hash, createHash("sha256").update(plaintext).digest("hex"));
    assert.notEqual(stored?.key_hash, plaintext);
    const viaKey = await ctx.app.request("/dealsteward/deals", { headers: { authorization: `Bearer ${plaintext}` } });
    assert.equal(viaKey.status, 200);
    const body = await viaKey.json() as { deals: { propertyAddress: string }[] };
    assert.equal(body.deals.some((deal) => deal.propertyAddress === "3 Hook Street"), true);
    const jobs = await ctx.app.request("/jobs", { headers: { authorization: `Bearer ${plaintext}` } });
    assert.equal(jobs.status, 401);
    const lead = await ctx.app.request("/dealsteward/webhooks/inbound/lead", {
      method: "POST",
      headers: { authorization: `Bearer ${plaintext}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Zillow Pat", email: "pat@example.com", phone: "(850) 555-0101", side: "buyer", property_address: "5 Lead Lane", source: "Zillow", sms_consent_source: "Zillow form", sms_consent_at: "2026-04-01T15:00:00.000Z" }),
    });
    assert.equal(lead.status, 201);
    const leadBody = await lead.json() as { dealId: string; partyId: string; companyId: string };
    const party = one<{ sms_consent_status: string; sms_consent_source: string }>(ctx.db, `SELECT sms_consent_status, sms_consent_source FROM deal_parties WHERE id = ?`, leadBody.partyId);
    assert.equal(party?.sms_consent_status, "granted");
    assert.equal(party?.sms_consent_source, "Zillow form");
    const otherDeals = await call(ctx, other, "GET", "/dealsteward/deals");
    assert.equal(JSON.stringify(otherDeals.data).includes("5 Lead Lane"), false);
    assert.equal(JSON.stringify(otherDeals.data).includes(leadBody.dealId), false);
    await call(ctx, dawn.token, "POST", `/dealsteward/integrations/api-keys/${key.data.id}/revoke`);
    const revoked = await ctx.app.request("/dealsteward/deals", { headers: { authorization: `Bearer ${plaintext}` } });
    assert.equal(revoked.status, 401);
    void FORTRESS_GHL;
  } finally {
    resetDealStewardWebhookTestHooks();
  }
});
