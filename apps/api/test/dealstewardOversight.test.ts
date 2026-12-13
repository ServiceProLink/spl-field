import assert from "node:assert/strict";
import test from "node:test";
import { id, run } from "../src/db";
import { hashPassword } from "../src/password";
import { defaultPermissions } from "../src/services/office";
import { auth, createContext } from "./helpers";

const PDF = Buffer.from("%PDF-1.4 oversight").toString("base64");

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

async function signUp(ctx: ReturnType<typeof createContext>, email: string, companyName: string, ownerName: string) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      companyName,
      ownerName,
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
  const data = (await response.json()) as { token: string; companyId: string };
  assert.equal(response.status, 201, JSON.stringify(data));
  return data;
}

function addUser(ctx: ReturnType<typeof createContext>, companyId: string, email: string, role: "dispatcher" | "crew_lead", name: string) {
  const userId = id("usr");
  const office = ctx.db.prepare(`SELECT default_office_id AS id FROM companies WHERE id = ?`).get(companyId) as { id: string } | undefined;
  run(
    ctx.db,
    `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 1, 0, 'Oversight test user', ?, ?)`,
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

async function upload(ctx: ReturnType<typeof createContext>, token: string, dealId: string, name: string, category: string) {
  const response = await call(ctx, token, "POST", `/dealsteward/deals/${dealId}/documents`, {
    name,
    category,
    contentType: "application/pdf",
    fileBase64: PDF,
  });
  assert.equal(response.status, 201, response.text);
  return response.data.document.id as string;
}

test("managing broker rollups stay inside the brokerage and agents are refused", async () => {
  const ctx = createContext();
  const harbor = await signUp(ctx, "avery@harbor-oversight.example", "Harbor Oversight Realty", "Avery Broker");
  const secret = await signUp(ctx, "blair@secret-pine.example", "Secret Pine Realty", "Blair Broker");
  addUser(ctx, harbor.companyId, "alex@harbor-oversight.example", "crew_lead", "Alex Rivera");
  addUser(ctx, harbor.companyId, "blake@harbor-oversight.example", "crew_lead", "Blake Chen");
  addUser(ctx, harbor.companyId, "terry@harbor-oversight.example", "dispatcher", "Terry Cole");
  addUser(ctx, secret.companyId, "sam@secret-pine.example", "crew_lead", "Sam Secret");
  const alex = await loginAs(ctx, "alex@harbor-oversight.example");
  const blake = await loginAs(ctx, "blake@harbor-oversight.example");
  const terry = await loginAs(ctx, "terry@harbor-oversight.example");
  const sam = await loginAs(ctx, "sam@secret-pine.example");

  const harborDeal = await call(ctx, alex, "POST", "/dealsteward/deals", {
    side: "buyer",
    propertyAddress: "18 Harbor Road, Jacksonville",
    stage: "under_contract",
    purchasePrice: 480000,
    effectiveDate: "2026-10-20",
    closingDate: "2026-12-01",
  });
  assert.equal(harborDeal.status, 201, harborDeal.text);
  const harborId = harborDeal.data.deal.id as string;
  await upload(ctx, alex, harborId, "Agency disclosure", "disclosure");
  const harborContract = await upload(ctx, alex, harborId, "Purchase contract", "contract");

  const lead = await call(ctx, alex, "POST", "/dealsteward/deals", { side: "buyer", propertyAddress: "3 Lead Lane, Jacksonville", stage: "lead" });
  assert.equal(lead.status, 201, lead.text);

  const pine = await call(ctx, blake, "POST", "/dealsteward/deals", {
    side: "buyer",
    propertyAddress: "9 Pine Court, Jacksonville",
    stage: "under_contract",
    purchasePrice: 390000,
    effectiveDate: "2026-09-01",
    closingDate: "2026-11-20",
  });
  assert.equal(pine.status, 201, pine.text);
  const pineId = pine.data.deal.id as string;

  const clear = await call(ctx, blake, "POST", "/dealsteward/deals", {
    side: "seller",
    propertyAddress: "1 Clear Street, Jacksonville",
    stage: "clear_to_close",
    purchasePrice: 610000,
  });
  assert.equal(clear.status, 201, clear.text);
  const clearId = clear.data.deal.id as string;
  const clearDisclosure = await upload(ctx, blake, clearId, "Agency disclosure", "disclosure");
  const clearContract = await upload(ctx, blake, clearId, "Listing contract", "contract");
  assert.equal((await call(ctx, harbor.token, "POST", `/dealsteward/documents/${clearDisclosure}/review`, { status: "approved" })).status, 200);
  assert.equal((await call(ctx, harbor.token, "POST", `/dealsteward/documents/${clearContract}/review`, { status: "approved" })).status, 200);
  assert.equal((await call(ctx, harbor.token, "POST", `/dealsteward/deals/${clearId}/compliance`, { status: "approved", notes: "Complete file." })).status, 200);

  const hidden = await call(ctx, sam, "POST", "/dealsteward/deals", { side: "seller", propertyAddress: "400 Secret Cedar House, Tampa", stage: "under_contract" });
  assert.equal(hidden.status, 201, hidden.text);
  const hiddenId = hidden.data.deal.id as string;

  const deniedAgent = await call(ctx, alex, "GET", "/dealsteward/oversight");
  assert.equal(deniedAgent.status, 403);
  assert.equal(deniedAgent.data.error.code, "FORBIDDEN");
  assert.equal((await call(ctx, alex, "GET", `/dealsteward/oversight/deals/${harborId}`)).status, 403);
  assert.equal((await call(ctx, alex, "POST", `/dealsteward/oversight/deals/${harborId}/sign-off`, {})).status, 403);
  assert.equal((await call(ctx, terry, "GET", "/dealsteward/oversight")).status, 403);
  assert.equal((await call(ctx, alex, "GET", "/dealsteward/bootstrap")).data.viewer.oversight, false);
  assert.equal((await call(ctx, terry, "GET", "/dealsteward/bootstrap")).data.viewer.oversight, false);
  assert.equal((await call(ctx, harbor.token, "GET", "/dealsteward/bootstrap")).data.viewer.oversight, true);

  const board = await call(ctx, harbor.token, "GET", "/dealsteward/oversight");
  assert.equal(board.status, 200, board.text);
  assert.equal(board.data.brokerage, "Harbor Oversight Realty");
  assert.equal(board.data.asOfLabel, "October 22, 2026");
  assert.equal(JSON.stringify(board.data).includes("Secret Cedar"), false);
  assert.equal(JSON.stringify(board.data).includes("Sam Secret"), false);
  assert.equal(JSON.stringify(board.data).includes("Blair Broker"), false);
  assert.equal(JSON.stringify(board.data).includes(secret.companyId), false);
  assert.equal(JSON.stringify(board.data).includes("sha256"), false);
  assert.equal(JSON.stringify(board.data).includes("storage"), false);
  assert.equal(board.data.summary.activeDeals, 4);
  assert.equal(board.data.summary.needsSignOff, 1);
  assert.equal(board.data.summary.missingRequiredDocs, 1);
  assert.equal(board.data.summary.overdueDeadlines, 4);
  assert.equal(board.data.summary.upcomingDeadlines, 1);
  const stages = Object.fromEntries((board.data.summary.byStage as { id: string; count: number }[]).map((stage) => [stage.id, stage.count]));
  assert.equal(stages.lead, 1);
  assert.equal(stages.under_contract, 2);
  assert.equal(stages.clear_to_close, 1);
  assert.equal(stages.showing, 0);
  const alexRow = (board.data.agents as { name: string; readinessPercent: number; missingDocs: number; pendingSignOffs: number; overdueDeadlines: number; upcomingDeadlines: number; activeDeals: number }[]).find((agent) => agent.name === "Alex Rivera");
  const blakeRow = (board.data.agents as { id: string; name: string; roleLabel: string; readinessPercent: number; missingDocs: number; pendingSignOffs: number; overdueDeadlines: number; activeDeals: number }[]).find((agent) => agent.name === "Blake Chen");
  assert.ok(alexRow);
  assert.ok(blakeRow);
  assert.equal(alexRow.activeDeals, 2);
  assert.equal(alexRow.readinessPercent, 70);
  assert.equal(alexRow.missingDocs, 0);
  assert.equal(alexRow.pendingSignOffs, 1);
  assert.equal(alexRow.overdueDeadlines, 0);
  assert.equal(alexRow.upcomingDeadlines, 1);
  assert.equal(blakeRow.roleLabel, "Agent");
  assert.equal(blakeRow.activeDeals, 2);
  assert.equal(blakeRow.readinessPercent, 50);
  assert.equal(blakeRow.missingDocs, 2);
  assert.equal(blakeRow.pendingSignOffs, 0);
  assert.equal(blakeRow.overdueDeadlines, 4);
  const harborCard = (board.data.deals as { propertyAddress: string; attention: string[]; tone: string }[]).find((deal) => deal.propertyAddress.includes("Harbor Road"));
  assert.equal(harborCard?.tone, "warn");
  assert.equal(harborCard?.attention.includes("Waiting on sign-off"), true);
  assert.equal(harborCard?.attention.some((item) => item.startsWith("Earnest money due")), true);
  assert.equal((board.data.deals as { propertyAddress: string; tone: string }[]).find((deal) => deal.propertyAddress.includes("Pine Court"))?.tone, "danger");
  assert.equal((board.data.deals as { propertyAddress: string; tone: string; complianceLabel: string }[]).find((deal) => deal.propertyAddress.includes("Clear Street"))?.tone, "good");

  const signoff = await call(ctx, harbor.token, "GET", "/dealsteward/oversight?attention=sign_off");
  assert.deepEqual((signoff.data.deals as { propertyAddress: string }[]).map((deal) => deal.propertyAddress), ["18 Harbor Road, Jacksonville"]);
  assert.equal(signoff.data.summary.missingRequiredDocs, 1);
  const missing = await call(ctx, harbor.token, "GET", "/dealsteward/oversight?attention=missing_docs");
  assert.deepEqual((missing.data.deals as { propertyAddress: string }[]).map((deal) => deal.propertyAddress), ["9 Pine Court, Jacksonville"]);
  const late = await call(ctx, harbor.token, "GET", "/dealsteward/oversight?attention=overdue");
  assert.deepEqual((late.data.deals as { propertyAddress: string }[]).map((deal) => deal.propertyAddress), ["9 Pine Court, Jacksonville"]);
  const alexOnly = await call(ctx, harbor.token, "GET", `/dealsteward/oversight?agentId=${(board.data.agents as { id: string; name: string }[]).find((agent) => agent.name === "Alex Rivera")!.id}`);
  assert.equal((alexOnly.data.deals as { propertyAddress: string }[]).every((deal) => deal.propertyAddress.includes("Harbor") || deal.propertyAddress.includes("Lead")), true);
  assert.equal(alexOnly.data.deals.length, 2);
  assert.equal(alexOnly.data.summary.overdueDeadlines, 4);
  const none = await call(ctx, harbor.token, "GET", `/dealsteward/oversight?agentId=${blakeRow.id}&stage=lead`);
  assert.equal(none.data.deals.length, 0);
  assert.equal(none.data.summary.needsSignOff, 1);
  assert.equal((await call(ctx, harbor.token, "GET", "/dealsteward/oversight?attention=nope")).status, 400);
  assert.equal((await call(ctx, harbor.token, "GET", "/dealsteward/oversight?stage=mystery")).status, 400);
  const foreignAgent = await call(ctx, harbor.token, "GET", `/dealsteward/oversight?agentId=${id("usr")}`);
  assert.equal(foreignAgent.status, 400);
  assert.equal(foreignAgent.text.includes("Secret"), false);

  const otherOffice = await call(ctx, secret.token, "GET", "/dealsteward/oversight");
  assert.equal(otherOffice.status, 200, otherOffice.text);
  assert.equal(JSON.stringify(otherOffice.data).includes("Harbor Road"), false);
  assert.equal(JSON.stringify(otherOffice.data).includes("Alex Rivera"), false);
  assert.equal(JSON.stringify(otherOffice.data).includes(harbor.companyId), false);
  assert.equal(JSON.stringify(otherOffice.data).includes("Secret Cedar"), true);
  assert.equal((await call(ctx, secret.token, "GET", `/dealsteward/oversight/deals/${harborId}`)).status, 404);
  assert.equal((await call(ctx, secret.token, "POST", `/dealsteward/oversight/deals/${harborId}/sign-off`, { notes: "Taking it" })).status, 404);
  assert.equal((await call(ctx, secret.token, "POST", `/dealsteward/oversight/deals/${harborId}/request-revision`, { notes: "No" })).status, 404);
  assert.equal((await call(ctx, harbor.token, "GET", `/dealsteward/oversight/deals/${hiddenId}`)).status, 404);

  run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE email = ?`, "blake@harbor-oversight.example");
  const asAdmin = await call(ctx, blake, "GET", "/dealsteward/oversight");
  assert.equal(asAdmin.status, 200, asAdmin.text);
  assert.equal((asAdmin.data.deals as { propertyAddress: string }[]).some((deal) => deal.propertyAddress.includes("Harbor Road")), true);
  assert.equal(JSON.stringify(asAdmin.data).includes("Secret Cedar"), false);
  assert.equal((asAdmin.data.agents as { name: string; roleLabel: string }[]).find((agent) => agent.name === "Blake Chen")?.roleLabel, "Agent");
  assert.equal((await call(ctx, blake, "GET", "/dealsteward/bootstrap")).data.viewer.oversight, true);

  const emptyNote = await call(ctx, harbor.token, "POST", `/dealsteward/oversight/deals/${pineId}/request-revision`, {});
  assert.equal(emptyNote.status, 400);
  const revision = await call(ctx, harbor.token, "POST", `/dealsteward/oversight/deals/${pineId}/request-revision`, { notes: "Please add the contract and the disclosure." });
  assert.equal(revision.status, 200, revision.text);
  assert.equal(revision.data.notes, "Please add the contract and the disclosure.");
  assert.equal(revision.data.deal.complianceLabel, "Revision requested");
  assert.equal(revision.data.deal.missingDocuments.length, 2);
  assert.equal((await call(ctx, alex, "POST", `/dealsteward/oversight/deals/${pineId}/request-revision`, { notes: "I will fix it" })).status, 403);

  const packet = await call(ctx, harbor.token, "GET", `/dealsteward/oversight/deals/${harborId}`);
  assert.equal(packet.status, 200, packet.text);
  assert.equal(packet.data.deal.complianceLabel, "Waiting on broker sign-off");
  assert.equal(packet.data.requiredDocuments.every((item: { present: boolean }) => item.present), true);
  assert.equal(packet.data.documents.some((doc: { name: string }) => doc.name === "Purchase contract"), true);
  const signed = await call(ctx, harbor.token, "POST", `/dealsteward/oversight/deals/${harborId}/sign-off`, { notes: "Looks complete." });
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.data.deal.complianceLabel, "Signed off");
  assert.equal(signed.data.notes, "Looks complete.");
  const after = await call(ctx, harbor.token, "GET", "/dealsteward/oversight");
  assert.equal(after.data.summary.needsSignOff, 0);
  assert.equal((after.data.agents as { name: string; readinessPercent: number; pendingSignOffs: number }[]).find((agent) => agent.name === "Alex Rivera")?.readinessPercent, 100);
  assert.equal((after.data.agents as { name: string; pendingSignOffs: number }[]).find((agent) => agent.name === "Alex Rivera")?.pendingSignOffs, 0);

  const flagged = await call(ctx, harbor.token, "POST", `/dealsteward/oversight/documents/${harborContract}/flag`, { notes: "Page 4 is blank." });
  assert.equal(flagged.status, 200, flagged.text);
  assert.equal(flagged.data.documents.find((doc: { name: string }) => doc.name === "Purchase contract")?.reviewLabel, "Needs a new copy");
  assert.equal(flagged.data.deal.complianceLabel, "Revision requested");
  assert.equal(flagged.data.deal.missingDocuments.includes("Purchase or listing contract"), true);
  assert.equal((await call(ctx, secret.token, "POST", `/dealsteward/oversight/documents/${harborContract}/flag`, { notes: "No" })).status, 404);
  assert.equal((await call(ctx, alex, "POST", `/dealsteward/oversight/documents/${harborContract}/flag`, { notes: "No" })).status, 403);
});
