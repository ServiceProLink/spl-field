import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import {
  DEALSTEWARD_DEMO_LUIS_EMAIL,
  DEALSTEWARD_DEMO_OWNER_EMAIL,
  DEALSTEWARD_DEMO_PASSWORD,
  DEALSTEWARD_DEMO_PRIYA_EMAIL,
  ensureDealStewardDemo,
} from "../src/dealsteward/demo";
import { IDS, DAWN_EMAIL } from "../src/seed";
import { auth, createContext } from "./helpers";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<<>>\n%%EOF\n").toString("base64");

async function call(ctx: ReturnType<typeof createContext>, token: string | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await ctx.app.request(path, {
    method,
    headers,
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

async function demoSession(ctx: ReturnType<typeof createContext>, body?: Record<string, unknown>) {
  return call(ctx, null, "POST", "/dealsteward/demo/session", body);
}

test("demo session opens each Harbor & Pine person and nobody else", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = await demoSession(ctx);
  assert.equal(maya.status, 200, maya.text);
  assert.equal(maya.data.demo.email, DEALSTEWARD_DEMO_OWNER_EMAIL);
  assert.equal(maya.data.demo.persona, "maya");

  const priya = await demoSession(ctx, { persona: "priya" });
  assert.equal(priya.status, 200, priya.text);
  assert.equal(priya.data.user.email, DEALSTEWARD_DEMO_PRIYA_EMAIL);
  assert.equal(priya.data.user.name, "Priya Shah");
  const taylor = await demoSession(ctx, { persona: "taylor@harborpine-demo.example" });
  assert.equal(taylor.status, 200, taylor.text);
  assert.equal(taylor.data.demo.persona, "taylor");
  const luis = await demoSession(ctx, { email: "Luis@Harborpine-demo.example" });
  assert.equal(luis.status, 200, luis.text);
  assert.equal(luis.data.user.email, DEALSTEWARD_DEMO_LUIS_EMAIL);

  const outsider = await demoSession(ctx, { email: DAWN_EMAIL });
  assert.equal(outsider.status, 400);
  const mismatch = await demoSession(ctx, { persona: "jordan", email: DEALSTEWARD_DEMO_OWNER_EMAIL });
  assert.equal(mismatch.status, 400);
  const unknown = await demoSession(ctx, { persona: "sam" });
  assert.equal(unknown.status, 400);

  for (const email of [DEALSTEWARD_DEMO_PRIYA_EMAIL, DEALSTEWARD_DEMO_LUIS_EMAIL]) {
    const login = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: DEALSTEWARD_DEMO_PASSWORD }),
    });
    assert.equal(login.status, 200);
  }

  const jordan = await demoSession(ctx, { persona: "jordan" });
  const jordanDeals = await call(ctx, jordan.data.token, "GET", "/dealsteward/deals");
  assert.equal(jordanDeals.data.deals.some((deal: { propertyAddress: string }) => deal.propertyAddress.includes("Seagrape")), true);
  assert.equal(jordanDeals.data.deals.some((deal: { propertyAddress: string }) => deal.propertyAddress.includes("Marsh")), false);
  assert.equal(jordanDeals.data.deals.some((deal: { propertyAddress: string }) => deal.propertyAddress.includes("Magnolia")), false);
  assert.equal((await call(ctx, jordan.data.token, "GET", "/dealsteward/oversight")).status, 403);
  const priyaDeals = await call(ctx, priya.data.token, "GET", "/dealsteward/deals");
  assert.equal(priyaDeals.data.deals.some((deal: { propertyAddress: string }) => deal.propertyAddress.includes("Magnolia")), true);
  assert.equal(priyaDeals.data.deals.some((deal: { propertyAddress: string }) => deal.propertyAddress.includes("Seagrape") || deal.propertyAddress.includes("Marsh")), false);
  const boot = await call(ctx, priya.data.token, "GET", "/dealsteward/bootstrap");
  assert.equal(boot.data.viewer.demo, true);
  assert.equal(boot.data.viewer.oversight, false);
  assert.equal(boot.data.demoPersonas.length, 5);
});

test("playbooks fill a stage once, the calendar drawer is scoped, and reminder scans do not send", async () => {
  const ctx = createContext();
  const fortressDeals = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deals WHERE company_id = ?`, IDS.company)!.n;
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = (await demoSession(ctx)).data.token as string;
  const jordan = (await demoSession(ctx, { persona: "jordan" })).data.token as string;
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM dealsteward_stage_playbooks WHERE company_id = ?`, "co_ds_demo")!.n, 7);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM dealsteward_stage_playbooks WHERE company_id != ?`, "co_ds_demo")!.n, 0);
  assert.equal(one(ctx.db, `SELECT id FROM deal_deadlines WHERE deal_id = 'deal_ds_marsh' AND type = 'inspection'`), undefined);

  const buyerChecklist = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deal_checklist_items WHERE deal_id = 'deal_ds_buyer'`)!.n;
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deal_checklist_items WHERE deal_id = 'deal_ds_buyer'`)!.n, buyerChecklist);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deal_deadlines WHERE deal_id = 'deal_ds_buyer' AND type = 'inspection'`)!.n, 1);

  const created = await call(ctx, jordan, "POST", "/dealsteward/deals", {
    side: "buyer",
    propertyAddress: "3 Playbook Court, Jacksonville, FL 32202",
    stage: "under_contract",
    effectiveDate: "2026-10-01",
    closingDate: "2026-11-20",
  });
  assert.equal(created.status, 201, created.text);
  const dealId = created.data.deal.id as string;
  const keys = (created.data.checklist as { playbookKey: string | null; label: string; done: boolean }[]).map((item) => item.playbookKey);
  assert.equal(keys.includes("doc:agency_disclosure"), true);
  assert.equal(keys.includes("doc:earnest_money"), true);
  assert.equal(keys.includes("task:inspection_deadline"), true);
  const inspection = (created.data.deadlines as { type: string; dueDate: string; basis: string | null }[]).find((item) => item.type === "inspection");
  assert.equal(inspection?.dueDate, "2026-10-11");
  assert.match(inspection?.basis ?? "", /10 days/);
  const again = await call(ctx, jordan, "GET", `/dealsteward/deals/${dealId}`);
  assert.equal(again.data.checklist.length, created.data.checklist.length);
  assert.equal(again.data.stageFile.summary.includes("Inspection overdue"), true);

  const upload = await call(ctx, jordan, "POST", `/dealsteward/deals/${dealId}/documents`, {
    category: "earnest_money_receipt",
    name: "Earnest money receipt",
    contentType: "application/pdf",
    fileBase64: PDF,
  });
  assert.equal(upload.status, 201, upload.text);
  const afterUpload = await call(ctx, jordan, "GET", `/dealsteward/deals/${dealId}`);
  const earnest = (afterUpload.data.checklist as { playbookKey: string | null; done: boolean }[]).find((item) => item.playbookKey === "doc:earnest_money");
  assert.equal(earnest?.done, true);
  assert.equal((afterUpload.data.stageFile.summary as string[]).includes("Earnest Money Receipt still needed"), false);

  const disclosure = await call(ctx, jordan, "POST", `/dealsteward/deals/${dealId}/documents`, {
    category: "disclosure",
    name: "Agency disclosure",
    contentType: "application/pdf",
    fileBase64: PDF,
  });
  assert.equal(disclosure.status, 201, disclosure.text);
  const signedState = await call(ctx, jordan, "GET", `/dealsteward/deals/${dealId}`);
  assert.equal((signedState.data.stageFile.summary as string[]).some((line) => line.includes("awaiting signature")), true);

  const drawer = await call(ctx, jordan, "GET", `/dealsteward/deals/${dealId}/drawer`);
  assert.equal(drawer.status, 200, drawer.text);
  assert.equal(drawer.data.stageLabel, "Under Contract");
  assert.equal(drawer.data.agentName, "Jordan Hale");
  assert.equal(drawer.data.canReview, false);
  assert.equal(drawer.data.documents.some((row: { label: string; stateLabel: string }) => row.label === "Earnest Money Receipt" && row.stateLabel === "In the file"), true);
  assert.equal(drawer.data.deadlines.some((row: { label: string; stateLabel: string }) => row.label === "Inspection deadline" && row.stateLabel === "Overdue"), true);
  assert.equal((await call(ctx, jordan, "GET", "/dealsteward/deals/deal_ds_seller/drawer")).status, 404);
  const brokerDrawer = await call(ctx, maya, "GET", `/dealsteward/deals/${dealId}/drawer`);
  assert.equal(brokerDrawer.data.canReview, true);

  assert.equal((await call(ctx, jordan, "GET", "/dealsteward/playbooks")).status, 403);
  assert.equal((await call(ctx, jordan, "POST", "/dealsteward/automation/scan-reminders")).status, 403);
  const messagesBefore = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deal_messages`)!.n;
  const scan = await call(ctx, maya, "POST", "/dealsteward/automation/scan-reminders");
  assert.equal(scan.status, 200, scan.text);
  assert.equal(scan.data.created > 0, true);
  assert.equal(ctx.ghl.messages.length, 0);
  assert.equal(ctx.ghl.emails.length, 0);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deal_messages`)!.n, messagesBefore);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deal_reminder_drafts WHERE status != 'draft'`)!.n, 0);
  const second = await call(ctx, maya, "POST", "/dealsteward/automation/scan-reminders");
  assert.equal(second.data.created, 0);
  assert.equal(second.data.alreadyQueued > 0, true);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deals WHERE company_id = ?`, IDS.company)!.n, fortressDeals);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deal_reminder_drafts WHERE company_id != ?`, "co_ds_demo")!.n, 0);

  const board = await call(ctx, maya, "GET", "/dealsteward/oversight");
  const marsh = (board.data.deals as { propertyAddress: string; tone: string; blockers: string[] }[]).find((deal) => deal.propertyAddress.includes("Marsh View"));
  assert.equal(marsh?.tone, "good");
  const palmetto = (board.data.deals as { propertyAddress: string; blockers: string[] }[]).find((deal) => deal.propertyAddress.includes("Palmetto"));
  assert.equal(palmetto?.blockers.includes("Inspection overdue"), true);
});
