import assert from "node:assert/strict";
import test from "node:test";
import {
  STARTER_DEAL_CHECKLIST,
  appointmentReminder,
  canManageBrokerage,
  canSeeEveryDeal,
  checklistLabels,
  contactFollowUp,
  esignInvite,
  followUpDraft,
  realtorRoleFor,
  resolveDealStewardApiUrl,
  showingFeedbackRequest,
} from "./dealstewardBrokerage";

test("brokerage roles stay distinct and agents do not see the whole office", () => {
  assert.equal(realtorRoleFor("owner").label, "Managing broker");
  assert.equal(realtorRoleFor("dispatcher").label, "Transaction coordinator");
  assert.equal(realtorRoleFor("crew_lead").key, "agent");
  assert.equal(realtorRoleFor("crew_member").label, "Agent");
  assert.equal(realtorRoleFor("unknown").key, "agent");
  assert.equal(canSeeEveryDeal("owner"), true);
  assert.equal(canSeeEveryDeal("dispatcher"), false);
  assert.equal(canSeeEveryDeal("crew_lead"), false);
  assert.equal(canManageBrokerage("crew_member"), false);
  assert.equal(canManageBrokerage("dispatcher"), true);
});

test("starter checklist and compliance templates are editable copies", () => {
  assert.equal(checklistLabels(null)[0], STARTER_DEAL_CHECKLIST[0]);
  assert.deepEqual(checklistLabels(["  Confirm the listing agreement  ", "", "x".repeat(201)]), ["Confirm the listing agreement"]);
  assert.equal(checklistLabels(["Custom file step"])[0], "Custom file step");
});

test("client drafts sound like the agent and flag missing contact info", () => {
  const follow = followUpDraft({ agentName: "Maya Chen", partyName: "Ada Lovelace", address: "18 Seagrape Lane", deadline: { type: "inspection", dueDate: "2026-04-16" } });
  assert.match(follow, /^Hi Ada, it's Maya Chen\./);
  assert.match(follow, /18 Seagrape Lane/);
  assert.equal(follow.toLowerCase().includes("as an ai"), false);
  assert.equal(follow.toLowerCase().includes("following up on the file"), false);
  const feedback = showingFeedbackRequest({ partyName: "Casey Agent", property: "the Orange Ave showing" });
  assert.match(feedback, /^Hi Casey,/);
  assert.match(feedback, /price seem right/);
  const reminder = appointmentReminder({ partyName: "Mina Buyer", title: "Inspection", whenLabel: "Thursday at 2:00", location: "18 Seagrape Lane" });
  assert.match(reminder, /^Hi Mina, a reminder for Inspection/);
  assert.match(reminder, /18 Seagrape Lane/);
  const invite = esignInvite({ signerName: "Ada Lovelace", agentName: "Maya Chen", brokerageName: "Harbor & Pine Realty", documentTitle: "The purchase contract" });
  assert.match(invite, /Harbor & Pine Realty/);
  assert.match(invite, /ready for your signature/);
  assert.deepEqual(contactFollowUp({ phone: "", email: "ada@example.com" }), { missingPhone: true, missingEmail: false, label: "Missing phone" });
  assert.equal(contactFollowUp({ phone: "8505550100", email: "ada@example.com" }).label, null);
});

test("production API origin never stays on loopback", () => {
  assert.equal(resolveDealStewardApiUrl("http://127.0.0.1:4310", true), "https://serviceprolink-api.fly.dev");
  assert.equal(resolveDealStewardApiUrl("http://localhost:4310", true), "https://serviceprolink-api.fly.dev");
  assert.equal(resolveDealStewardApiUrl("", true), "https://serviceprolink-api.fly.dev");
  assert.equal(resolveDealStewardApiUrl("https://serviceprolink-api.fly.dev", true), "https://serviceprolink-api.fly.dev");
  assert.equal(resolveDealStewardApiUrl("", false), "http://127.0.0.1:4310");
});
