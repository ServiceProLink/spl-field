import assert from "node:assert/strict";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { extractFacts, loadAiSettings } from "../src/services/ai/rep";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const FINANCE_KEYS = /^(profit|margin|unitCost|unit_cost|materials|labor|totalCost|otherCosts|expenses?)$/;

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 200)}`);
  }
}

type Conversation = {
  id: string;
  status: string;
  step: string;
  estimate: { id: string; number: string; scheduledStart: string | null } | null;
  messages: { author: string; direction: string; body: string; delivery: string }[];
  facts: { service: string | null; sqft: number | null; inArea: boolean | null; timeline: string | null };
  handoffReason: string | null;
};

function noFinanceKeys(value: unknown, path = "root"): void {
  if (Array.isArray(value)) return value.forEach((item, index) => noFinanceKeys(item, `${path}[${index}]`));
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      assert.equal(FINANCE_KEYS.test(key), false, `leaked ${key} at ${path}`);
      noFinanceKeys(child, `${path}.${key}`);
    }
  }
}

test("AI rep: off by default, answers a new lead, qualifies, books the estimate; every message is blocked in the outbox", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const crew = await login(ctx.app, CREW_LEAD);

  assert.equal(loadAiSettings(ctx.db, "co_fortress").enabled, false);
  const off = await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ channel: "text", message: "garage floor" }) });
  assert.equal(off.status, 409);
  assert.equal((await ctx.app.request("/ai/rep", { headers: auth(crew.token) })).status, 403);

  const on = await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enabled: true, estimatorUserId: "usr_rick", replyMode: "auto" }) });
  assert.equal(on.status, 200);

  const started = await json<{ conversation: Conversation }>(
    await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ channel: "text", firstName: "Testy", message: "Want my garage done in flake, I'm in Gulf Breeze 32563" }) }),
  );
  let convo = started.conversation;
  assert.equal(convo.status, "active");
  const firstReply = convo.messages.find((message) => message.author === "ai");
  assert.ok(firstReply, "AI replied right away");
  assert.match(firstReply.body, /how big/i);
  assert.match(firstReply.body, /Reply STOP/);
  assert.equal(convo.facts.service, "Garage floor coating");
  assert.equal(convo.facts.inArea, true);

  const say = async (body: string) =>
    (convo = (await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${convo.id}/simulate`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ body }) }))).conversation);
  await say("2 car garage");
  assert.equal(convo.facts.sqft, 450);
  await say("next couple weeks");
  assert.equal(convo.step, "offer");
  assert.match(convo.messages.at(-1)?.body ?? "", /1\) .* 2\) /);
  await say("2");
  assert.equal(convo.status, "pending_confirmation", "the AI holds the time; the office confirms");
  assert.ok(convo.estimate?.scheduledStart, "the hold is on the calendar");
  assert.match(convo.messages.at(-1)?.body ?? "", /penciled you in/);

  const estimate = ctx.db.prepare(`SELECT status, assignee_user_id, scheduled_start, booking_hold, pipeline_stage FROM estimates WHERE id = ?`).get(convo.estimate?.id ?? "") as { status: string; assignee_user_id: string; booking_hold: string; pipeline_stage: string };
  assert.equal(estimate.status, "scheduled");
  assert.equal(estimate.assignee_user_id, "usr_rick");
  assert.equal(estimate.booking_hold, "pending");
  assert.equal(estimate.pipeline_stage, "Pending confirmation");
  const leadStatus = () => (ctx.db.prepare(`SELECT l.status FROM leads l JOIN ai_conversations a ON a.lead_id = l.id WHERE a.id = ?`).get(convo.id) as { status: string }).status;
  assert.notEqual(leadStatus(), "Won", "not Won until the office confirms");
  assert.equal((await ctx.app.request(`/ai/holds/${convo.estimate?.id}/confirm`, { method: "POST", headers: auth(crew.token), body: "{}" })).status, 403);
  const confirmed = await ctx.app.request(`/ai/holds/${convo.estimate?.id}/confirm`, { method: "POST", headers: auth(owner.token), body: "{}" });
  assert.equal(confirmed.status, 200);
  assert.equal(leadStatus(), "Won");
  convo = (await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${convo.id}`, { headers: auth(owner.token) }))).conversation;
  assert.equal(convo.status, "booked");
  assert.match(convo.messages.at(-1)?.body ?? "", /confirmed/);
  assert.equal((await ctx.app.request(`/ai/holds/${convo.estimate?.id}/confirm`, { method: "POST", headers: auth(owner.token), body: "{}" })).status, 409);

  const outbox = ctx.db.prepare(`SELECT status FROM outbox_messages WHERE reason LIKE 'AI rep%' OR reason LIKE 'Office%'`).all() as { status: string }[];
  assert.ok(outbox.length >= 4);
  assert.ok(outbox.every((row) => row.status === "blocked"), "nothing leaves the app");
  assert.equal(ctx.ghl.calls.filter((call) => /send|message/i.test(call.op)).length, 0, "no GHL send calls");

  const leads = await json<{ leads: { id: string; ai: { status: string } | null }[] }>(await ctx.app.request("/leads", { headers: auth(owner.token) }));
  assert.ok(leads.leads.some((item) => item.ai?.status === "booked"), "lead list shows the AI conversation");
});

test("AI rep: take over pauses the AI, out-of-area and 'talk to a person' hand off, STOP closes", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enabled: true }) });
  const start = async (message: string, channel = "chat") =>
    (await json<{ conversation: Conversation }>(await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ channel, message }) }))).conversation;
  const say = async (id: string, body: string) =>
    (await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${id}/simulate`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body }) }))).conversation;

  const far = await start("Shop floor, 1500 sq ft");
  const handed = await say(far.id, "Mobile, AL 36602");
  assert.equal(handed.status, "handed_off");
  assert.match(handed.handoffReason ?? "", /Outside service area/);

  const human = await start("Pool deck", "dm");
  assert.equal((await say(human.id, "can I talk to a person?")).status, "handed_off");

  const paused = await start("garage", "text");
  const taken = await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${paused.id}/takeover`, { method: "POST", headers: auth(dawn.token) }));
  assert.equal(taken.conversation.status, "taken_over");
  const before = taken.conversation.messages.filter((message) => message.author === "ai").length;
  const after = await say(paused.id, "about 500 sq ft");
  assert.equal(after.messages.filter((message) => message.author === "ai").length, before, "AI stays quiet after take over");
  const replied = await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${paused.id}/reply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body: "Hi, Dawn here." }) }));
  assert.equal(replied.conversation.messages.at(-1)?.author, "staff");
  assert.equal(replied.conversation.messages.at(-1)?.delivery, "blocked");

  const quitter = await start("garage", "text");
  const closed = await say(quitter.id, "STOP");
  assert.equal(closed.status, "closed");
});

test("AI rep: rules-based understanding", () => {
  const settings = { serviceArea: ["Gulf Breeze", "32563"] } as Parameters<typeof extractFacts>[2];
  assert.deepEqual(extractFacts("3 car garage in Gulf Breeze, asap", "", settings, {}).sqft, 650);
  assert.equal(extractFacts("pool deck", "", settings, {}).service, "Pool deck coating");
  assert.equal(extractFacts("Mobile AL 36602", "location", settings, {}).inArea, false);
  assert.equal(extractFacts("20 x 24", "sqft", settings, { service: "Garage floor coating" }).sqft, 480);
});

test("Ask: read-only answers, crew see only their crew's jobs, profit and revenue are owner-only", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const ask = async (token: string, question: string) =>
    json<{ answer: string; toolsUsed: { name: string }[]; actions: { kind: string; path?: string }[]; readOnly: boolean; blocks: unknown[] }>(
      await ctx.app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question }) }),
    );
  const outboxBefore = (ctx.db.prepare(`SELECT COUNT(*) AS n FROM outbox_messages`).get() as { n: number }).n;

  const profit = await ask(owner.token, "What's our profit this month?");
  assert.equal(profit.readOnly, true);
  assert.deepEqual(profit.toolsUsed.map((tool) => tool.name), ["profit"]);
  assert.match(profit.answer, /profit on/);

  const unpaid = await ask(dawn.token, "Who has unpaid invoices?");
  assert.deepEqual(unpaid.toolsUsed.map((tool) => tool.name), ["unpaid_invoices"]);
  assert.ok(unpaid.actions.every((action) => action.kind === "navigate" || action.path?.startsWith("/invoices/")));

  const dispatcherProfit = await ask(dawn.token, "What's our profit this month?");
  assert.match(dispatcherProfit.answer, /only visible to the owner/);
  noFinanceKeys(dispatcherProfit.blocks);

  const crewRevenue = await ask(crew.token, "what was revenue last month");
  assert.match(crewRevenue.answer, /only visible to the owner/);
  const crewJobs = await ask(crew.token, "what are my open jobs");
  assert.deepEqual(crewJobs.toolsUsed.map((tool) => tool.name), ["open_jobs"]);
  assert.match(crewJobs.answer, /1 open job/);
  const crewLeads = await ask(crew.token, "how many leads this month?");
  assert.match(crewLeads.answer, /office/);

  const lookup = await ask(dawn.token, "Look up Morgan Sample");
  assert.match(lookup.answer, /Morgan Sample/);

  const outboxAfter = (ctx.db.prepare(`SELECT COUNT(*) AS n FROM outbox_messages`).get() as { n: number }).n;
  assert.equal(outboxAfter, outboxBefore, "Ask never sends anything");
});

test("Expenses, job costs and profit: anyone logs a receipt, only owners see totals; CSV and mock QuickBooks/Wave", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);

  const crewExpense = await ctx.app.request("/expenses", {
    method: "POST",
    headers: auth(crew.token),
    body: JSON.stringify({ vendor: "Supply Co", category: "Materials", amount: 120.5, spentOn: "2026-10-21", jobId: "job_sample_garage", receipt: { contentType: "image/png", dataBase64: PNG } }),
  });
  assert.equal(crewExpense.status, 201);
  const expense = (await json<{ expense: { id: string; hasReceipt: boolean } }>(crewExpense)).expense;
  assert.equal(expense.hasReceipt, true);
  const receipt = await ctx.app.request(`/expenses/${expense.id}/receipt?access_token=${crew.token}`);
  assert.equal(receipt.status, 200);
  assert.equal(receipt.headers.get("content-type"), "image/png");

  await ctx.app.request("/expenses", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ vendor: "Insurance", category: "Insurance", amount: 400, spentOn: "2026-10-05" }) });
  const crewList = await json<{ expenses: unknown[]; canSeeAll: boolean }>(await ctx.app.request("/expenses", { headers: auth(crew.token) }));
  assert.equal(crewList.canSeeAll, false);
  assert.equal(crewList.expenses.length, 1, "crew only see their own");
  const ownerList = await json<{ expenses: unknown[] }>(await ctx.app.request("/expenses", { headers: auth(owner.token) }));
  assert.equal(ownerList.expenses.length, 2);

  assert.equal((await ctx.app.request("/profit", { headers: auth(dawn.token) })).status, 403);
  assert.equal((await ctx.app.request("/profit", { headers: auth(crew.token) })).status, 403);
  assert.equal((await ctx.app.request("/jobs/job_board_7/profit", { headers: auth(dawn.token) })).status, 403);

  ctx.db.prepare(`UPDATE jobs SET completed_at = '2026-10-20T18:00:00.000Z' WHERE id = 'job_board_7'`).run();
  const cost = await ctx.app.request("/jobs/job_board_7/costs", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ kind: "labor", description: "Crew", qty: 10, unitCost: 30 }) });
  assert.equal(cost.status, 201);
  const job = await json<{ financials: { revenue: number; labor: number; profit: number } }>(cost);
  assert.equal(job.financials.labor, 300);
  assert.equal(job.financials.profit, job.financials.revenue - 300);

  const report = await json<{ revenue: number; overhead: number; profit: number; months: unknown[] }>(await ctx.app.request("/profit?period=2026-10", { headers: auth(owner.token) }));
  assert.ok(report.revenue >= job.financials.revenue);
  assert.equal(report.overhead, 400);
  assert.equal(report.months.length, 6);

  // Costs never reach the customer pay page.
  const invoice = ctx.db.prepare(`SELECT public_token FROM invoices WHERE job_id = 'job_board_7'`).get() as { public_token: string } | undefined;
  if (invoice) noFinanceKeys(await json(await ctx.app.request(`/public/invoices/${invoice.public_token}`)));

  assert.equal((await ctx.app.request("/accounting/export.csv", { headers: auth(dawn.token) })).status, 403);
  const csv = await ctx.app.request("/accounting/export.csv?period=all", { headers: auth(owner.token) });
  assert.equal(csv.status, 200);
  const body = await csv.text();
  assert.match(body.split("\r\n")[0], /^Date,Type,Reference/);
  assert.match(body, /Expense,.*Insurance.*-400\.00/);
  const bank = await (await ctx.app.request("/accounting/export.csv?period=all&format=bank", { headers: auth(owner.token) })).text();
  assert.equal(bank.split("\r\n")[0], "Date,Description,Amount");

  assert.equal((await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ features: { quickbooksSync: true } }) })).status, 200);
  for (const provider of ["quickbooks", "wave"]) {
    assert.equal((await ctx.app.request(`/accounting/${provider}/connect`, { method: "POST", headers: auth(dawn.token) })).status, 403);
    const connected = await json<{ connector: { status: string; mode: string }; authorizeUrl: string | null }>(await ctx.app.request(`/accounting/${provider}/connect`, { method: "POST", headers: auth(owner.token) }));
    assert.equal(connected.connector.mode, "mock");
    assert.equal(connected.connector.status, "connected");
    assert.equal(connected.authorizeUrl, null);
    const synced = await json<{ result: { expenses: number; invoices: number; payments: number; skipped: number } }>(await ctx.app.request(`/accounting/${provider}/sync`, { method: "POST", headers: auth(owner.token) }));
    assert.equal(synced.result.expenses, 2);
    if (provider === "wave") assert.equal(synced.result.payments, 0);
    const again = await json<{ result: { expenses: number } }>(await ctx.app.request(`/accounting/${provider}/sync`, { method: "POST", headers: auth(owner.token) }));
    assert.equal(again.result.expenses, 0, "sync is idempotent");
  }
});

test("Accounting live path builds an Intuit authorize URL with state only when keys are set", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ features: { quickbooksSync: true } }) });
  process.env.QBO_CLIENT_ID = "test-client";
  process.env.QBO_CLIENT_SECRET = "test-secret";
  process.env.QBO_REDIRECT_URI = "https://api.example.test/integrations/accounting/quickbooks/callback";
  try {
    const connected = await json<{ connector: { status: string; mode: string }; authorizeUrl: string }>(await ctx.app.request(`/accounting/quickbooks/connect`, { method: "POST", headers: auth(owner.token) }));
    assert.equal(connected.connector.mode, "live");
    assert.equal(connected.connector.status, "pending");
    const url = new URL(connected.authorizeUrl);
    assert.equal(url.origin + url.pathname, "https://appcenter.intuit.com/connect/oauth2");
    assert.equal(url.searchParams.get("scope"), "com.intuit.quickbooks.accounting");
    assert.ok(url.searchParams.get("state")?.startsWith("quickbooks.co_fortress."));
    const bad = await ctx.app.request(`/integrations/accounting/quickbooks/callback?code=x&state=quickbooks.co_fortress.wrong&realmId=1`);
    assert.equal(bad.status, 302);
    assert.match(bad.headers.get("location") ?? "", /result=bad_state/);
  } finally {
    delete process.env.QBO_CLIENT_ID;
    delete process.env.QBO_CLIENT_SECRET;
    delete process.env.QBO_REDIRECT_URI;
  }
});
