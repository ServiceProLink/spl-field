import assert from "node:assert/strict";
import test from "node:test";
import { BYO_LICENSE_ATTESTATION, STARTER_DEAL_CHECKLIST } from "@serviceprolink/shared";
import { id, run } from "../src/db";
import { resetDealStewardWebhookTestHooks, setDealStewardWebhookTestHooks } from "../src/dealsteward/integrations";
import { hashPassword } from "../src/password";
import { defaultPermissions } from "../src/services/office";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function acroPdf(): string {
  return Buffer.from("%PDF-1.4\n4 0 obj\n<< /FT /Tx /T (BuyerName) /Ff 2 >>\nendobj\n%%EOF").toString("base64");
}

async function call(ctx: ReturnType<typeof createContext>, token: string, method: string, path: string, body?: unknown) {
  const response = await ctx.app.request(path, {
    method,
    headers: auth(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, any> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: response.status, data, text };
}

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
  const data = (await response.json()) as { token: string; companyId: string; userId?: string };
  assert.equal(response.status, 201, JSON.stringify(data));
  return data;
}

function addUser(ctx: ReturnType<typeof createContext>, companyId: string, email: string, role: "dispatcher" | "crew_lead", name: string) {
  const userId = id("usr");
  const office = ctx.db.prepare(`SELECT default_office_id AS id FROM companies WHERE id = ?`).get(companyId) as { id: string } | undefined;
  run(
    ctx.db,
    `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 1, 0, 'Test brokerage user', ?, ?)`,
    userId,
    companyId,
    office?.id ?? null,
    name,
    email,
    role,
    hashPassword("broker long password"),
    new Date().toISOString(),
    JSON.stringify(defaultPermissions(role)),
  );
  return userId;
}

async function loginAs(ctx: ReturnType<typeof createContext>, email: string) {
  const response = await ctx.app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "broker long password" }),
  });
  const data = (await response.json()) as { token: string };
  assert.equal(response.status, 200, JSON.stringify(data));
  return data.token;
}

test("brokerage B cannot read, edit, or delete brokerage A records", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const officeA = await signUp(ctx, "owner-a@harbor.example", "Harbor Realty A");
  const officeB = await signUp(ctx, "owner-b@pine.example", "Pine Realty B");
  addUser(ctx, officeA.companyId, "agent-a@harbor.example", "crew_lead", "Alex Agent");
  addUser(ctx, officeA.companyId, "tc-a@harbor.example", "dispatcher", "Terry Coordinator");
  const agent = await loginAs(ctx, "agent-a@harbor.example");
  const coordinator = await loginAs(ctx, "tc-a@harbor.example");
  setDealStewardWebhookTestHooks({ resolve: async () => ["1.1.1.1"], send: async () => ({ status: 204 }) });
  try {
    const deal = await call(ctx, officeA.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "18 Seagrape Lane, Jacksonville", purchasePrice: 480000, effectiveDate: "2026-04-01", closingDate: "2026-05-01" });
    assert.equal(deal.status, 201, deal.text);
    const dealId = deal.data.deal.id as string;
    const party = await call(ctx, officeA.token, "POST", `/dealsteward/deals/${dealId}/parties`, { role: "buyer", name: "Ada Morales", phone: "(904) 555-0101", email: "ada@example.com" });
    const partyId = party.data.party.id as string;
    const event = await call(ctx, officeA.token, "POST", "/dealsteward/calendar/events", {
      title: "Seagrape inspection",
      eventType: "inspection",
      dealId,
      partyIds: [partyId],
      startAt: "2026-04-10T15:00:00.000Z",
      endAt: "2026-04-10T16:00:00.000Z",
    });
    const eventId = event.data.event.id as string;
    const doc = await call(ctx, officeA.token, "POST", `/dealsteward/deals/${dealId}/documents`, { name: "Disclosure", category: "disclosure", contentType: "application/pdf", fileBase64: Buffer.from("%PDF-1.4 a").toString("base64") });
    const docId = doc.data.document.id as string;
    await call(ctx, officeA.token, "PUT", `/dealsteward/deals/${dealId}/net-sheet`, { salePrice: 480000, listingCommissionPercent: 3, buyerBrokerPercent: 2.5, split: { agentSplitPercent: 70, transactionFee: 395 } });
    await call(ctx, officeA.token, "POST", `/dealsteward/deals/${dealId}/feedback`, { interestLevel: "high", priceOpinion: "at asking", conditionRating: "good", notes: "Private note" });
    const tour = await call(ctx, officeA.token, "POST", `/dealsteward/deals/${dealId}/tours`, { title: "Seagrape tour" });
    const tourId = tour.data.tour.id as string;
    const template = await call(ctx, officeA.token, "POST", "/dealsteward/templates", { name: "Harbor form", fileBase64: acroPdf(), licenseAttestation: BYO_LICENSE_ATTESTATION });
    const templateId = template.data.template.id as string;
    const draft = await call(ctx, officeA.token, "POST", `/dealsteward/deals/${dealId}/contracts`, { templateId, intake: { buyerName: "Ada Morales" } });
    const draftId = draft.data.contract.id as string;
    await call(ctx, officeA.token, "POST", `/dealsteward/contracts/${draftId}/approve`, { confirm: true });
    const signature = await call(ctx, officeA.token, "POST", `/dealsteward/deals/${dealId}/signatures`, { draftId, signers: [{ name: "Ada Morales", role: "buyer", email: "ada@example.com" }] });
    const signatureId = signature.data.request.id as string;
    const key = await call(ctx, officeA.token, "POST", "/dealsteward/integrations/api-keys", { label: "Harbor key" });
    const keyId = key.data.id as string;
    const hook = await call(ctx, officeA.token, "POST", "/dealsteward/integrations/webhooks", { label: "Harbor zap", targetUrl: "https://hooks.dealsteward-receiver.com/a", events: ["deal.created"] });
    const hookId = hook.data.id as string;
    const ownDeal = await call(ctx, agent, "POST", "/dealsteward/deals", { side: "seller", propertyAddress: "9 Agent Street" });
    const ownDealId = ownDeal.data.deal.id as string;

    const hidden = [
      ["GET", `/dealsteward/deals/${dealId}`],
      ["PATCH", `/dealsteward/deals/${dealId}`],
      ["POST", `/dealsteward/deals/${dealId}/checklist/nope`],
      ["POST", `/dealsteward/parties/${partyId}/consent`],
      ["GET", `/dealsteward/calendar/events/${eventId}/ics`],
      ["PATCH", `/dealsteward/calendar/events/${eventId}`],
      ["DELETE", `/dealsteward/calendar/events/${eventId}`],
      ["GET", `/dealsteward/deals/${dealId}/documents`],
      ["GET", `/dealsteward/documents/${docId}/file`],
      ["POST", `/dealsteward/documents/${docId}/review`],
      ["POST", `/dealsteward/deals/${dealId}/compliance`],
      ["GET", `/dealsteward/deals/${dealId}/net-sheet`],
      ["PUT", `/dealsteward/deals/${dealId}/net-sheet`],
      ["GET", `/dealsteward/deals/${dealId}/feedback`],
      ["POST", `/dealsteward/deals/${dealId}/feedback`],
      ["GET", `/dealsteward/deals/${dealId}/signatures`],
      ["GET", `/dealsteward/signatures/${signatureId}`],
      ["GET", `/dealsteward/signatures/${signatureId}/certificate`],
      ["GET", `/dealsteward/deals/${dealId}/tours`],
      ["PATCH", `/dealsteward/tours/${tourId}`],
      ["GET", `/dealsteward/templates/${templateId}/file`],
      ["PATCH", `/dealsteward/contracts/${draftId}`],
      ["GET", `/dealsteward/contracts/${draftId}/pdf`],
      ["GET", `/dealsteward/deals/${dealId}/threads`],
      ["POST", `/dealsteward/integrations/api-keys/${keyId}/revoke`],
      ["GET", `/dealsteward/integrations/webhooks/${hookId}/deliveries`],
      ["POST", `/dealsteward/integrations/webhooks/${hookId}/test`],
      ["GET", "/dealsteward/deals/deal_guessed"],
    ] as const;
    for (const [method, path] of hidden) {
      const response = await call(ctx, officeB.token, method, path, method === "GET" || method === "DELETE" ? undefined : {});
      assert.equal(response.status, 404, `${method} ${path} -> ${response.status} ${response.text}`);
    }
    const listing = await call(ctx, officeA.token, "POST", "/dealsteward/listings", { propertyAddress: "18 Listing Isolation Lane", sellerName: "Ada Seller", listPrice: 455000, status: "active" });
    assert.equal(listing.status, 201, listing.text);
    const listingId = listing.data.listing.id as string;
    const listingHidden = await call(ctx, officeB.token, "GET", `/dealsteward/listings/${listingId}`);
    assert.equal(listingHidden.status, 404);
    const listingWrite = await call(ctx, officeB.token, "POST", `/dealsteward/listings/${listingId}/seller-updates`, { body: "Stolen update" });
    assert.equal(listingWrite.status, 404);
    const listingList = await call(ctx, officeB.token, "GET", "/dealsteward/listings");
    assert.equal(JSON.stringify(listingList.data).includes("Isolation Lane"), false);
    const list = await call(ctx, officeB.token, "GET", "/dealsteward/deals");
    assert.equal(JSON.stringify(list.data).includes("Seagrape"), false);
    assert.equal(JSON.stringify(list.data).includes(dealId), false);
    const boards = await call(ctx, officeB.token, "GET", "/dealsteward/mls-connections");
    assert.equal(JSON.stringify(boards.data).includes("Seagrape"), false);
    const team = await call(ctx, officeB.token, "GET", "/dealsteward/team");
    assert.equal(JSON.stringify(team.data).includes("Alex Agent"), false);
    const keys = await call(ctx, officeB.token, "GET", "/dealsteward/integrations/api-keys");
    assert.equal(JSON.stringify(keys.data).includes("Harbor"), false);
    const hooks = await call(ctx, officeB.token, "GET", "/dealsteward/integrations/webhooks");
    assert.equal(JSON.stringify(hooks.data).includes("Harbor"), false);
    const fortress = await call(ctx, dawn.token, "GET", `/dealsteward/deals/${dealId}`);
    assert.equal(fortress.status, 404);
    const dawnJobs = await call(ctx, dawn.token, "GET", "/jobs");
    assert.equal(dawnJobs.status, 200);
    assert.equal(JSON.stringify(dawnJobs.data).includes("Seagrape"), false);
    const officeJobs = await call(ctx, officeA.token, "GET", "/jobs");
    assert.equal(officeJobs.status, 200);
    assert.equal(JSON.stringify(officeJobs.data).includes("Seagrape"), false);
    const agentHidden = await call(ctx, agent, "GET", `/dealsteward/deals/${dealId}`);
    assert.equal(agentHidden.status, 404);
    const agentList = await call(ctx, agent, "GET", "/dealsteward/deals");
    assert.equal(JSON.stringify(agentList.data).includes("Seagrape"), false);
    assert.equal(JSON.stringify(agentList.data).includes("9 Agent Street"), true);
    const agentSettings = await call(ctx, agent, "PATCH", "/dealsteward/settings", { displayName: "Stolen" });
    assert.equal(agentSettings.status, 403);
    const agentReview = await call(ctx, agent, "POST", `/dealsteward/documents/${docId}/review`, { status: "approved" });
    assert.equal(agentReview.status, 403);
    const agentKeys = await call(ctx, agent, "GET", "/dealsteward/integrations/api-keys");
    assert.equal(agentKeys.status, 403);
    const coordinatorView = await call(ctx, coordinator, "GET", `/dealsteward/deals/${dealId}`);
    assert.equal(coordinatorView.status, 404);
    const coordinatorFile = await call(ctx, coordinator, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "4 Coordinator Court" });
    assert.equal(coordinatorFile.status, 201, coordinatorFile.text);
    const coordinatorOwn = await call(ctx, coordinator, "GET", `/dealsteward/deals/${coordinatorFile.data.deal.id}`);
    assert.equal(coordinatorOwn.status, 200);
    assert.equal((await call(ctx, coordinator, "GET", `/dealsteward/deals/${ownDealId}`)).status, 404);
    const stillThere = await call(ctx, officeA.token, "GET", `/dealsteward/deals/${dealId}`);
    assert.equal(stillThere.data.deal.propertyAddress, "18 Seagrape Lane, Jacksonville");
    const guide = await call(ctx, officeA.token, "GET", "/dealsteward/bootstrap");
    assert.equal(guide.data.viewer.label, "Managing broker");
    assert.equal(guide.data.viewer.oversight, true);
    assert.equal(guide.data.roles.some((role: { key: string }) => role.key === "platform_admin"), true);
    assert.equal(guide.data.roles.some((role: { key: string }) => role.key === "transaction_coordinator"), true);
    const oversightB = await call(ctx, officeB.token, "GET", "/dealsteward/oversight");
    assert.equal(oversightB.status, 200, oversightB.text);
    assert.equal(JSON.stringify(oversightB.data).includes("Seagrape"), false);
    assert.equal(JSON.stringify(oversightB.data).includes("Alex Agent"), false);
    const oversightDeal = await call(ctx, officeB.token, "GET", `/dealsteward/oversight/deals/${dealId}`);
    assert.equal(oversightDeal.status, 404);
    const oversightSign = await call(ctx, officeB.token, "POST", `/dealsteward/oversight/deals/${dealId}/sign-off`, {});
    assert.equal(oversightSign.status, 404);
    const agentOversight = await call(ctx, agent, "GET", "/dealsteward/oversight");
    assert.equal(agentOversight.status, 403);
    const agentGuide = await call(ctx, agent, "GET", "/dealsteward/bootstrap");
    assert.equal(agentGuide.data.viewer.oversight, false);
    const coordinatorOversight = await call(ctx, coordinator, "GET", "/dealsteward/oversight");
    assert.equal(coordinatorOversight.status, 403);
  } finally {
    resetDealStewardWebhookTestHooks();
  }
});

test("each brokerage keeps its own starter checklist", async () => {
  const ctx = createContext();
  const officeA = await signUp(ctx, "check-a@harbor.example", "Checklist Realty A");
  const officeB = await signUp(ctx, "check-b@pine.example", "Checklist Realty B");
  const saved = await call(ctx, officeA.token, "PATCH", "/dealsteward/settings", { displayName: "Harbor & Pine A", checklist: ["Harbor only file step"] });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.data.settings.checklist[0], "Harbor only file step");
  assert.equal(saved.data.settings.displayName, "Harbor & Pine A");
  const dealA = await call(ctx, officeA.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "1 Harbor Way" });
  assert.equal(dealA.data.checklist[0].label, "Harbor only file step");
  const dealB = await call(ctx, officeB.token, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "2 Pine Way" });
  const labels = (dealB.data.checklist as { label: string }[]).map((item) => item.label);
  assert.equal(labels.includes("Harbor only file step"), false);
  assert.equal(labels[0], STARTER_DEAL_CHECKLIST[0]);
  const settingsB = await call(ctx, officeB.token, "GET", "/dealsteward/settings");
  assert.equal(JSON.stringify(settingsB.data).includes("Harbor & Pine A"), false);
  assert.equal(settingsB.data.settings.complianceTemplates.length > 0, true);
});

test("inbound leads flag missing phone or email and stay in that brokerage", async () => {
  const ctx = createContext();
  const officeA = await signUp(ctx, "lead-a@harbor.example", "Lead Realty A");
  const officeB = await signUp(ctx, "lead-b@pine.example", "Lead Realty B");
  const key = await call(ctx, officeA.token, "POST", "/dealsteward/integrations/api-keys", { label: "Zapier" });
  const plaintext = key.data.apiKey as string;
  const response = await ctx.app.request("/dealsteward/webhooks/inbound/lead", {
    method: "POST",
    headers: { authorization: `Bearer ${plaintext}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "Riley Nguyen", email: "riley@example.com", propertyAddress: "15 Cedar Key Court", side: "buyer", source: "Website" }),
  });
  const body = (await response.json()) as { followUp: { missingPhone: boolean; label: string }; dealId: string };
  assert.equal(response.status, 201);
  assert.equal(body.followUp.missingPhone, true);
  assert.equal(body.followUp.label, "Missing phone");
  const detail = await call(ctx, officeA.token, "GET", `/dealsteward/deals/${body.dealId}`);
  assert.equal(detail.data.parties[0].followUp.label, "Missing phone");
  const other = await call(ctx, officeB.token, "GET", "/dealsteward/deals");
  assert.equal(JSON.stringify(other.data).includes("Cedar Key"), false);
});

test("production CORS keeps SPL Field origins and adds DealSteward", async () => {
  const ctx = createContext({ corsOrigins: ["https://serviceprolink-web.fly.dev"] });
  const deal = await ctx.app.request("/health", { headers: { origin: "https://dealsteward.ai" } });
  assert.equal(deal.headers.get("access-control-allow-origin"), "https://dealsteward.ai");
  const www = await ctx.app.request("/health", { headers: { origin: "https://www.dealsteward.ai" } });
  assert.equal(www.headers.get("access-control-allow-origin"), "https://www.dealsteward.ai");
  const spl = await ctx.app.request("/health", { headers: { origin: "https://serviceprolink-web.fly.dev" } });
  assert.equal(spl.headers.get("access-control-allow-origin"), "https://serviceprolink-web.fly.dev");
  const other = await ctx.app.request("/health", { headers: { origin: "https://evil.example" } });
  assert.notEqual(other.headers.get("access-control-allow-origin"), "https://evil.example");
});
