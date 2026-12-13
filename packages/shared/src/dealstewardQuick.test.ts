import assert from "node:assert/strict";
import test from "node:test";
import {
  assignedAgentId,
  clientMessageTemplate,
  partyRoleForQuickAdd,
  showingEventType,
  sideForQuickAdd,
  stageForQuickAdd,
} from "./dealstewardQuick";

test("quick add starts buyers at showing, sellers at lead, and offers at offer", () => {
  assert.equal(stageForQuickAdd("lead"), "lead");
  assert.equal(stageForQuickAdd("buyer"), "showing");
  assert.equal(stageForQuickAdd("seller"), "lead");
  assert.equal(stageForQuickAdd("deal"), "offer");
  assert.equal(sideForQuickAdd("buyer", "sell"), "buyer");
  assert.equal(sideForQuickAdd("seller", "buy"), "seller");
  assert.equal(sideForQuickAdd("lead", "sell"), "seller");
  assert.equal(sideForQuickAdd("lead", "both"), "dual");
  assert.equal(sideForQuickAdd("deal", ""), "buyer");
  assert.equal(partyRoleForQuickAdd("seller"), "seller");
  assert.equal(partyRoleForQuickAdd("buyer"), "buyer");
  assert.equal(showingEventType(false), "showing");
  assert.equal(showingEventType(true), "open_house");
});

test("only brokers and coordinators can assign a quick add to another agent", () => {
  assert.equal(assignedAgentId({ actorId: "jordan", canAssignOthers: false, requestedId: "", memberIds: ["jordan", "priya"] }), "jordan");
  assert.equal(assignedAgentId({ actorId: "jordan", canAssignOthers: false, requestedId: "jordan", memberIds: ["jordan"] }), "jordan");
  assert.throws(() => assignedAgentId({ actorId: "jordan", canAssignOthers: false, requestedId: "priya", memberIds: ["jordan", "priya"] }), /yourself/);
  assert.equal(assignedAgentId({ actorId: "maya", canAssignOthers: true, requestedId: "priya", memberIds: ["maya", "priya"] }), "priya");
  assert.throws(() => assignedAgentId({ actorId: "maya", canAssignOthers: true, requestedId: "outsider", memberIds: ["maya", "priya"] }), /not in this brokerage/);
});

test("client templates stay drafts and name the person, agent, and property", () => {
  const showing = clientMessageTemplate({
    id: "showing_confirmation",
    agentName: "Jordan Hale",
    partyName: "Ada Morales",
    address: "18 Seagrape Lane",
    whenLabel: "Thursday at 9:00 AM",
  });
  assert.equal(showing?.channel, "sms");
  assert.match(showing?.body ?? "", /Ada/);
  assert.match(showing?.body ?? "", /Jordan Hale/);
  assert.match(showing?.body ?? "", /18 Seagrape Lane/);
  const dated = clientMessageTemplate({
    id: "inspection_scheduled",
    agentName: "Jordan Hale",
    partyName: "Ada Morales",
    address: "18 Seagrape Lane, Jacksonville, FL 32250",
    whenLabel: "2026-12-25",
  });
  assert.match(dated?.body ?? "", /18 Seagrape Lane/);
  assert.doesNotMatch(dated?.body ?? "", /32250|2026-12-25/);
  assert.match(dated?.body ?? "", /Friday, Dec 25/);
  const signature = clientMessageTemplate({ id: "needs_signature", agentName: "Priya Shah", partyName: "Elena Vasquez", address: "410 Magnolia Street" });
  assert.equal(signature?.channel, "email");
  assert.match(signature?.subject ?? "", /410 Magnolia Street/);
  assert.equal(clientMessageTemplate({ id: "nope", agentName: "A", partyName: "B", address: "C" }), null);
});
