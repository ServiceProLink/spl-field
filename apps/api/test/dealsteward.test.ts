import assert from "node:assert/strict";
import test from "node:test";
import { BYO_LICENSE_ATTESTATION, FORTRESS_GHL } from "@serviceprolink/shared";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login, postWebhook } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function acroPdf(): string {
  const source = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R 6 0 R 7 0 R] >> >>
endobj
4 0 obj
<< /Type /Annot /Subtype /Widget /FT /Tx /T (BuyerName) /Ff 2 /Rect [0 0 10 10] >>
endobj
5 0 obj
<< /Type /Annot /Subtype /Widget /FT /Tx /T (PurchasePrice) /Ff 0 /Rect [0 0 10 10] >>
endobj
6 0 obj
<< /Type /Annot /Subtype /Widget /FT /Tx /T (EffectiveDate) /Ff 0 /Rect [0 0 10 10] >>
endobj
7 0 obj
<< /Type /Annot /Subtype /Widget /FT /Tx /T (ClosingDate) /Ff 0 /Rect [0 0 10 10] >>
endobj
trailer
<< /Root 1 0 R >>
%%EOF`;
  return Buffer.from(source).toString("base64");
}

async function call(ctx: ReturnType<typeof createContext>, token: string, method: string, path: string, body?: unknown) {
  const response = await ctx.app.request(path, {
    method,
    headers: auth(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status: response.status, data, text };
}

async function signUp(ctx: ReturnType<typeof createContext>) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      companyName: "Gulf Realty Group",
      ownerName: "Bea Broker",
      email: "bea@gulfrealty.example",
      password: "gulf long password",
      phone: "(904) 555-0199",
      city: "Jacksonville",
      state: "FL",
      postalCode: "32202",
      timezone: "America/New_York",
      acceptTerms: true,
    }),
  });
  const data = (await response.json()) as { token: string; companyId: string; error?: unknown };
  assert.equal(response.status, 201, JSON.stringify(data));
  return data;
}

test("realtor records stay inside the brokerage company", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const other = await signUp(ctx);
  const created = await call(ctx, dawn.token, "POST", "/dealsteward/deals", {
    side: "buyer",
    propertyAddress: "18 Seagrape Lane, Sarasota, FL",
    stage: "offer",
    purchasePrice: 450000,
  });
  assert.equal(created.status, 201, created.text);
  const dealId = (created.data.deal as { id: string }).id;
  const template = await call(ctx, dawn.token, "POST", "/dealsteward/templates", {
    name: "Seagrape residential",
    formVersion: "brokerage-1",
    fileBase64: acroPdf(),
    licenseAttestation: BYO_LICENSE_ATTESTATION,
  });
  assert.equal(template.status, 201, template.text);
  const templateId = (template.data.template as { id: string }).id;
  const draft = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/contracts`, {
    templateId,
    intake: { buyerName: "Ada Lovelace", purchasePrice: "450000", effectiveDate: "2026-04-01" },
  });
  assert.equal(draft.status, 201, draft.text);
  const draftId = (draft.data.contract as { id: string }).id;
  const pack = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/listing-packs`, { propertyFacts: { beds: 3 } });
  assert.equal(pack.status, 201, pack.text);
  const packId = (pack.data.pack as { id: string }).id;
  const party = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/parties`, { role: "buyer", name: "Ada Lovelace", phone: "(850) 555-0144" });
  assert.equal(party.status, 201, party.text);
  await call(ctx, dawn.token, "PATCH", "/dealsteward/settings", { aiTone: "Seagrape voice", a2pStatus: "approved", a2pBrand: "Seagrape", a2pCampaign: "SG1" });
  await call(ctx, dawn.token, "POST", "/dealsteward/mls-connections", { boardName: "Sarasota MLS" });

  const list = await call(ctx, other.token, "GET", "/dealsteward/deals");
  assert.equal(list.status, 200);
  assert.equal(JSON.stringify(list.data).includes("Seagrape"), false);
  assert.equal(JSON.stringify(list.data).includes(dealId), false);
  for (const path of [
    `/dealsteward/deals/${dealId}`,
    `/dealsteward/deals/${dealId}/threads`,
    `/dealsteward/templates/${templateId}/file`,
    `/dealsteward/contracts/${draftId}/pdf`,
    `/dealsteward/listing-packs/${packId}/export`,
  ]) {
    const hidden = await call(ctx, other.token, path.includes("/export") ? "POST" : "GET", path);
    assert.equal(hidden.status, 404, `${path} -> ${hidden.status} ${hidden.text}`);
  }
  const settings = await call(ctx, other.token, "GET", "/dealsteward/settings");
  assert.equal(JSON.stringify(settings.data).includes("Seagrape"), false);
  const boards = await call(ctx, other.token, "GET", "/dealsteward/mls-connections");
  assert.equal(JSON.stringify(boards.data).includes("Sarasota"), false);
  const team = await call(ctx, dawn.token, "GET", "/dealsteward/team");
  assert.equal(JSON.stringify(team.data).includes("crew"), false);
  assert.equal(JSON.stringify(team.data).includes("Managing broker"), true);
  assert.equal(JSON.stringify(team.data).includes("Transaction coordinator"), true);
});

test("BYO attestation, AcroForm fields, and the PDF approval gate", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const denied = await call(ctx, adam.token, "POST", "/dealsteward/templates", { name: "Nope", fileBase64: acroPdf(), licenseAttestation: BYO_LICENSE_ATTESTATION });
  assert.equal(denied.status, 403);

  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "4 Palm Court, Naples, FL" });
  const dealId = (deal.data.deal as { id: string }).id;
  const parked = await call(ctx, dawn.token, "POST", "/dealsteward/templates", { name: "Unattested FAR copy", fileBase64: acroPdf() });
  assert.equal(parked.status, 201, parked.text);
  const parkedId = (parked.data.template as { id: string; active: boolean; fieldSchema: { name: string; required: boolean }[] }).id;
  const parkedTemplate = parked.data.template as { active: boolean; fieldSchema: { name: string; required: boolean }[] };
  assert.equal(parkedTemplate.active, false);
  assert.equal(parkedTemplate.fieldSchema.find((field) => field.name === "BuyerName")?.required, true);
  const blocked = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/contracts`, { templateId: parkedId, intakeText: "Buyer: Ada Lovelace" });
  assert.equal(blocked.status, 409);
  assert.equal((blocked.data.error as { code: string }).code, "ATTESTATION_REQUIRED");

  const attested = await call(ctx, dawn.token, "POST", `/dealsteward/templates/${parkedId}/attest`, { licenseAttestation: BYO_LICENSE_ATTESTATION });
  assert.equal((attested.data.template as { active: boolean }).active, true);
  const draft = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/contracts`, {
    templateId: parkedId,
    intakeText: "Buyer: Ada Lovelace\nPurchase price: $450,000\nEffective date: 2026-04-01\nClosing date: 2026-04-10\nThe property is a condo with an HOA. Year built: 1962",
    intake: { yearBuilt: "1962", propertyType: "condo", hoa: "yes" },
  });
  assert.equal(draft.status, 201, draft.text);
  const contract = draft.data.contract as { id: string; extractedFields: Record<string, string>; warnings: { code: string; addendum?: string }[]; approvalStatus: string };
  assert.equal(contract.extractedFields.BuyerName, "Ada Lovelace");
  assert.equal(contract.extractedFields.PurchasePrice, "450000");
  assert.equal(contract.extractedFields.EffectiveDate, "2026-04-01");
  const addenda = contract.warnings.filter((item) => item.code === "SUGGEST_ADDENDUM").map((item) => item.addendum);
  assert.deepEqual(addenda.sort(), ["Condo", "HOA", "Lead-Based Paint"]);
  assert.equal(contract.warnings.some((item) => item.code === "DATE_CONFLICT"), true);

  const early = await call(ctx, dawn.token, "POST", `/dealsteward/contracts/${contract.id}/pdf`);
  assert.equal(early.status, 409);
  assert.equal((early.data.error as { code: string }).code, "APPROVAL_REQUIRED");
  const unconfirmed = await call(ctx, dawn.token, "POST", `/dealsteward/contracts/${contract.id}/approve`, {});
  assert.equal(unconfirmed.status, 400);
  const approved = await call(ctx, dawn.token, "POST", `/dealsteward/contracts/${contract.id}/approve`, { confirm: true });
  assert.equal((approved.data.contract as { approvalStatus: string }).approvalStatus, "approved");
  const generated = await call(ctx, dawn.token, "POST", `/dealsteward/contracts/${contract.id}/pdf`);
  assert.equal((generated.data.contract as { approvalStatus: string; version: number }).approvalStatus, "exported");
  const file = await ctx.app.request(`/dealsteward/contracts/${contract.id}/pdf`, { headers: auth(dawn.token) });
  assert.equal(file.status, 200);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.equal(bytes.includes("Ada Lovelace"), true);
});

test("listing pack export waits for agent approval", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", {
    side: "seller",
    propertyAddress: "9 Banyan Street, Tampa, FL",
    mlsNumber: "TB123",
    purchasePrice: 625000,
  });
  const dealId = (deal.data.deal as { id: string }).id;
  const pack = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/listing-packs`, {
    propertyFacts: { beds: 3, baths: 2, sqft: 1800, address: "9 Banyan Street, Tampa, FL" },
  });
  const packId = (pack.data.pack as { id: string }).id;
  const photos = await call(ctx, dawn.token, "POST", `/dealsteward/listing-packs/${packId}/photos`, {
    images: [
      { filename: "kitchen.png", contentType: "image/png", dataBase64: PNG },
      { filename: "exterior-front.png", contentType: "image/png", dataBase64: PNG },
    ],
  });
  assert.equal(photos.status, 200, photos.text);
  const generated = await call(ctx, dawn.token, "POST", `/dealsteward/listing-packs/${packId}/generate`);
  assert.equal(generated.status, 200, generated.text);
  const order = (generated.data.pack as { photoOrder: { room: string }[]; approvalStatus: string }).photoOrder;
  assert.deepEqual(order.map((item) => item.room), ["Exterior", "Kitchen"]);
  assert.equal((generated.data.pack as { publicRemarks: string }).publicRemarks.includes("9 Banyan Street"), true);
  const blocked = await call(ctx, dawn.token, "POST", `/dealsteward/listing-packs/${packId}/export`);
  assert.equal(blocked.status, 409);
  await call(ctx, dawn.token, "POST", `/dealsteward/listing-packs/${packId}/approve`, { confirm: true });
  const exported = await call(ctx, dawn.token, "POST", `/dealsteward/listing-packs/${packId}/export`);
  assert.equal(exported.status, 200, exported.text);
  assert.equal(String(exported.data.copyText).includes("Public remarks"), true);
  assert.equal(String(exported.data.copyText).includes("9 Banyan Street"), true);
  assert.equal((exported.data.pack as { approvalStatus: string }).approvalStatus, "exported");
});

test("Florida quiet hours, SMS consent, and STOP opt-out", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const deal = await call(ctx, dawn.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "2 Coral Way, Miami, FL", effectiveDate: "2026-04-01", closingDate: "2026-05-15" });
  const dealId = (deal.data.deal as { id: string }).id;
  const party = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/parties`, {
    role: "buyer",
    name: "Mina Buyer",
    phone: "(850) 555-0191",
    email: "mina@example.com",
    ghlContactId: "contact_mina_deal",
  });
  const partyId = (party.data.party as { id: string }).id;

  const email = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "email", body: "The inspection is on the calendar.", subject: "Inspection" });
  assert.equal(email.status, 200, email.text);
  assert.equal(ctx.ghl.emails.length, 1);
  assert.equal(ctx.ghl.messages.length, 0);

  const noA2p = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "sms", body: "Hello", automated: true });
  assert.equal((noA2p.data.error as { code: string }).code, "A2P_NOT_READY");
  await call(ctx, dawn.token, "PATCH", "/dealsteward/settings", { a2pStatus: "approved", a2pBrand: "Fortress Realty", a2pCampaign: "C1" });
  const noConsent = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "sms", body: "Hello", automated: true });
  assert.equal((noConsent.data.error as { code: string }).code, "SMS_CONSENT_REQUIRED");
  assert.equal(ctx.ghl.messages.length, 0);
  const consent = await call(ctx, dawn.token, "POST", `/dealsteward/parties/${partyId}/consent`, { granted: true, source: "Written text consent on the buyer consult form" });
  assert.equal((consent.data.party as { smsConsentStatus: string; smsConsentSource: string }).smsConsentStatus, "granted");

  const draft = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/drafts`, { partyId, channel: "sms", instruction: "Confirm the escrow deadline." });
  assert.equal(draft.status, 201, draft.text);
  assert.equal(ctx.ghl.messages.length, 0);
  assert.equal((draft.data.message as { status: string }).status, "draft");

  ctx.now.value = new Date("2026-10-22T12:30:00.000Z");
  const tooEarly = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "sms", body: "Automated reminder", automated: true });
  assert.equal((tooEarly.data.message as { status: string }).status, "queued");
  assert.equal(ctx.ghl.messages.length, 0);

  ctx.now.value = new Date("2026-10-22T13:00:00.000Z");
  const opens = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "sms", body: "Window is open", automated: true });
  assert.equal((opens.data.message as { status: string }).status, "sent", opens.text);
  assert.equal(ctx.ghl.messages.length, 1);
  assert.match(ctx.ghl.messages[0]?.message ?? "", /Reply STOP to opt out/);

  ctx.now.value = new Date("2026-10-23T00:59:00.000Z");
  const stillOpen = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "sms", body: "Still open", automated: true });
  assert.equal((stillOpen.data.message as { status: string }).status, "sent");
  assert.equal(ctx.ghl.messages.length, 2);

  ctx.now.value = new Date("2026-10-23T01:00:00.000Z");
  const closed = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "sms", body: "After eight", automated: true });
  assert.equal((closed.data.message as { status: string }).status, "queued");
  assert.equal(ctx.ghl.messages.length, 2);

  const inbound = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: FORTRESS_GHL.locationId,
    contactId: "contact_mina_deal",
    message: { id: "ghl_stop_mina", body: "STOP" },
  });
  assert.equal(inbound.status, 200);
  const threads = await call(ctx, dawn.token, "GET", `/dealsteward/deals/${dealId}/threads`);
  const mina = (threads.data.threads as { party: { smsConsentStatus: string }; messages: { body: string; direction: string }[] }[]).find((thread) => thread.party.smsConsentStatus === "opted_out");
  assert.ok(mina);
  assert.equal(mina?.messages.some((message) => message.direction === "inbound" && message.body === "STOP"), true);
  const blocked = await call(ctx, dawn.token, "POST", `/dealsteward/deals/${dealId}/messages`, { partyId, channel: "sms", body: "One more", automated: false });
  assert.equal((blocked.data.error as { code: string }).code, "SMS_OPTED_OUT");
  assert.equal(ctx.ghl.messages.length, 2);

  const other = await signUp(ctx);
  const foreign = await ctx.app.request("/webhooks/ghl", {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-secret": "test-webhook-secret" },
    body: JSON.stringify({ type: "InboundMessage", locationId: "loc_does_not_exist", contactId: "contact_mina_deal", message: { body: "START" } }),
  });
  assert.equal(foreign.status, 404);
  void other;
});
