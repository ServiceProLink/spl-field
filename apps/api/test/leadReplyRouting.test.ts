import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { ingestLead } from "../src/services/leads";
import { findAiConversationForInbound, startAiConversation } from "../src/services/ai/rep";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login, postWebhook } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const CO = "co_fortress";

async function setup(replyMode: "approve" | "auto" = "approve") {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const on = await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enabled: true, estimatorUserId: "usr_rick", replyMode }) });
  assert.equal(on.status, 200);
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value } as never;
  const newLead = async (contactId: string, phone: string, notes = "Want my garage done in flake, Gulf Breeze 32563") => {
    const { leadId } = ingestLead(deps, CO, { firstName: "Testlead", lastName: "Routing", phone, email: `${contactId}@example.com`, source: "GoHighLevel", notes, externalId: contactId } as never, "gohighlevel");
    const conversationId = await startAiConversation(deps, CO, leadId);
    assert.ok(conversationId, "AI rep started on the new lead");
    return conversationId as string;
  };
  const inbound = async (payload: Record<string, unknown>) => {
    const response = await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, ...payload });
    assert.equal(response.status, 200);
    return (await response.json()) as Record<string, unknown>;
  };
  const messages = (conversationId: string) =>
    ctx.db.prepare(`SELECT author, delivery, body FROM ai_messages WHERE conversation_id = ? ORDER BY created_at, rowid`).all(conversationId) as { author: string; delivery: string; body: string }[];
  const status = (conversationId: string) => (ctx.db.prepare(`SELECT status FROM ai_conversations WHERE id = ?`).get(conversationId) as { status: string }).status;
  const outbox = () => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM outbox_messages`).get() as { n: number }).n;
  const sends = () => ctx.ghl.calls.filter((call) => /send|message/i.test(call.op)).length;
  return { ctx, owner, dawn, newLead, inbound, messages, status, outbox, sends };
}

test("a lead's GHL reply goes into its AI rep conversation and gets a draft reply (approve mode); nothing is sent", async () => {
  const { newLead, inbound, messages, status, outbox, sends } = await setup("approve");
  const convo = await newLead("ghl-testlead-1", "+18505550161");
  const before = outbox();
  const sendsBefore = sends();
  const result = await inbound({ contactId: "ghl-testlead-1", message: { body: "2 car garage", direction: "inbound" } });
  assert.equal(result.action, "inbound_ai_rep");
  assert.equal(result.conversationId, convo);
  const log = messages(convo);
  assert.equal(log.at(-2)?.author, "lead");
  assert.equal(log.at(-2)?.body, "2 car garage");
  assert.equal(log.at(-1)?.author, "ai");
  assert.equal(log.at(-1)?.delivery, "pending_approval", "office approves each reply");
  assert.equal(status(convo), "active");
  assert.equal(outbox(), before, "drafts never reach the outbox");
  assert.equal(sends(), sendsBefore, "no GHL send calls");

  // Matched by phone when GHL sends a different contact id (e.g. a merged contact).
  const byPhone = await inbound({ contactId: "ghl-someone-else", phone: "(850) 555-0161", message: { body: "next couple weeks" } });
  assert.equal(byPhone.action, "inbound_ai_rep");
  assert.equal(byPhone.conversationId, convo);
  assert.equal(messages(convo).at(-1)?.delivery, "pending_approval");
});

test("auto mode: the AI reply goes to the outbox as blocked while outbound is off", async () => {
  const { newLead, inbound, messages, sends } = await setup("auto");
  const convo = await newLead("ghl-testlead-auto", "+18505550162");
  const sendsBefore = sends();
  await inbound({ contactId: "ghl-testlead-auto", message: { body: "2 car garage" } });
  assert.equal(messages(convo).at(-1)?.delivery, "blocked");
  assert.equal(sends(), sendsBefore);
});

test("STOP closes the conversation, discards waiting drafts, and the AI never replies again", async () => {
  const { newLead, inbound, messages, status } = await setup("approve");
  const convo = await newLead("ghl-testlead-stop", "+18505550163");
  const stopped = await inbound({ contactId: "ghl-testlead-stop", message: { body: "STOP" } });
  assert.equal(stopped.action, "inbound_ai_rep");
  assert.equal(stopped.optedOut, true);
  assert.equal(status(convo), "closed");
  assert.ok(messages(convo).every((message) => message.delivery !== "pending_approval"), "waiting drafts discarded");
  const count = messages(convo).length;
  await inbound({ contactId: "ghl-testlead-stop", message: { body: "hello?" } });
  const after = messages(convo);
  assert.equal(after.length, count + 1, "the reply is logged");
  assert.equal(after.at(-1)?.author, "lead", "no AI reply after STOP");
});

test("taken over: the reply is logged for the office, no AI reply, and the office is notified", async () => {
  const { ctx, dawn, newLead, inbound, messages, status } = await setup("approve");
  const convo = await newLead("ghl-testlead-take", "+18505550164");
  const taken = await ctx.app.request(`/ai/conversations/${convo}/takeover`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(taken.status, 200);
  const notes = () => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM staff_notifications WHERE company_id = ? AND body LIKE '%office is handling%'`).get(CO) as { n: number }).n;
  const before = notes();
  await inbound({ contactId: "ghl-testlead-take", message: { body: "Is Tuesday ok?" } });
  assert.equal(status(convo), "taken_over");
  assert.equal(messages(convo).at(-1)?.author, "lead");
  assert.ok(notes() > before, "office pinged");
  // Hand back: the next reply gets an AI draft again.
  await ctx.app.request(`/ai/conversations/${convo}/release`, { method: "POST", headers: auth(dawn.token) });
  await inbound({ contactId: "ghl-testlead-take", message: { body: "2 car garage" } });
  assert.equal(messages(convo).at(-1)?.author, "ai");
});

test("'talk to a person' hands the lead to the office", async () => {
  const { ctx, newLead, inbound, status } = await setup("approve");
  const convo = await newLead("ghl-testlead-human", "+18505550165");
  await inbound({ contactId: "ghl-testlead-human", message: { body: "Can I talk to a person?" } });
  assert.equal(status(convo), "handed_off");
  const handoff = ctx.db.prepare(`SELECT COUNT(*) AS n FROM staff_notifications WHERE company_id = ? AND body LIKE '%handed%'`).get(CO) as { n: number };
  assert.ok(handoff.n >= 1);
});

test("messages that match a job still go to the job, not the AI rep", async () => {
  const { ctx, newLead, inbound, messages } = await setup("approve");
  // The sample garage customer has a job. Even with an AI conversation on the same contact id, the job wins.
  const convo = await newLead("sample-contact-garage", "+18505550166");
  const count = messages(convo).length;
  const jobMessagesBefore = (ctx.db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE direction = 'inbound'`).get() as { n: number }).n;
  const result = await inbound({ contactId: "sample-contact-garage", message: { body: "What time is the crew coming?" } });
  assert.equal(result.action, "inbound_message");
  assert.ok(result.jobId);
  assert.equal(messages(convo).length, count, "AI conversation untouched");
  assert.equal((ctx.db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE direction = 'inbound'`).get() as { n: number }).n, jobMessagesBefore + 1);
});

test("outbound echoes, unknown contacts and Phase 2 off are not routed", async () => {
  const { newLead, inbound, messages } = await setup("approve");
  const convo = await newLead("ghl-testlead-echo", "+18505550167");
  const count = messages(convo).length;
  const echo = await inbound({ type: "OutboundMessage", contactId: "ghl-testlead-echo", message: { body: "Hi from the office", direction: "outbound" } });
  assert.notEqual(echo.action, "inbound_ai_rep");
  const echo2 = await inbound({ contactId: "ghl-testlead-echo", message: { body: "Hi again", direction: "outbound" } });
  assert.notEqual(echo2.action, "inbound_ai_rep");
  assert.equal(messages(convo).length, count);
  const unknown = await inbound({ contactId: "ghl-nobody", phone: "+18505550999", message: { body: "hello" } });
  assert.equal(unknown.action, "inbound_ignored");
  const saved = process.env.FEATURE_PHASE2;
  process.env.FEATURE_PHASE2 = "0";
  try {
    const off = await inbound({ contactId: "ghl-testlead-echo", message: { body: "2 car garage" } });
    assert.equal(off.action, "inbound_ignored");
    assert.equal(messages(convo).length, count);
  } finally {
    if (saved === undefined) delete process.env.FEATURE_PHASE2;
    else process.env.FEATURE_PHASE2 = saved;
  }
});

test("matching is company-scoped", async () => {
  const { ctx, newLead } = await setup("approve");
  await newLead("ghl-testlead-scope", "+18505550168");
  assert.ok(findAiConversationForInbound(ctx.db, CO, { contactId: "ghl-testlead-scope" }));
  assert.equal(findAiConversationForInbound(ctx.db, "co_sample", { contactId: "ghl-testlead-scope", phone: "+18505550168" }), undefined);
});
