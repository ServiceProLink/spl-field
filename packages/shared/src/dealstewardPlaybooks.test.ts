import assert from "node:assert/strict";
import test from "node:test";
import {
  deadlineInReminderWindow,
  describeDealFile,
  dueDateForTask,
  parseStagePlaybook,
  reminderDraftText,
  requirementsForStage,
  shouldCreatePlaybookDeadline,
  starterStagePlaybooks,
  type FileDocument,
  type FileSignature,
} from "./dealstewardPlaybooks";

const disclosure = (status = "approved"): FileDocument => ({
  id: "disc",
  category: "disclosure",
  name: "Agency disclosure",
  version: 1,
  reviewStatus: status,
});

const contract = (status = "pending_review"): FileDocument => ({
  id: "contract",
  category: "contract",
  name: "Purchase contract",
  version: 1,
  reviewStatus: status,
});

test("starter playbooks carry forward earlier stage requirements", () => {
  const playbooks = starterStagePlaybooks();
  const underContract = requirementsForStage(playbooks, "under_contract");
  assert.equal(underContract.documents.some((item) => item.key === "agency_disclosure"), true);
  assert.equal(underContract.documents.some((item) => item.key === "earnest_money"), true);
  assert.equal(underContract.tasks.some((item) => item.deadlineType === "inspection" && item.offsetDays === 10), true);
  assert.equal(requirementsForStage(playbooks, "lead").documents.length, 0);
  assert.equal(dueDateForTask({ anchor: "effective", offsetDays: 3 }, { effectiveDate: "2026-04-01" }), "2026-04-04");
  assert.equal(dueDateForTask({ anchor: "closing", offsetDays: -1 }, { closingDate: "2026-05-15" }), "2026-05-14");
  assert.equal(shouldCreatePlaybookDeadline("under_contract", "clear_to_close", "2026-01-01", "2026-04-01"), false);
  assert.equal(shouldCreatePlaybookDeadline("under_contract", "under_contract", "2026-01-01", "2026-04-01"), true);
  assert.equal(parseStagePlaybook({ enabled: true, documents: [], tasks: [{ key: "1bad", label: "Nope", kind: "task", anchor: "effective", offsetDays: 1 }] }, "lead"), null);
});

test("stage blockers name an overdue inspection, unsigned documents, and broker sign-off", () => {
  const playbooks = starterStagePlaybooks();
  const pending: FileSignature = { id: "sig-1", title: "Purchase contract for 18 Seagrape", status: "pending", category: null, signers: ["Ada Morales"] };
  const second: FileSignature = { id: "sig-2", title: "Agency disclosure packet", status: "pending", category: "disclosure", signers: ["Ada Morales"] };
  const report = describeDealFile({
    propertyAddress: "18 Seagrape Lane",
    stage: "under_contract",
    side: "buyer",
    agentName: "Jordan Hale",
    clients: ["Ada Morales"],
    today: "2026-10-22",
    effectiveDate: "2026-10-01",
    closingDate: "2026-11-12",
    playbooks,
    documents: [disclosure("pending_review"), contract("pending_review")],
    signatures: [pending, second],
    deadlines: [{ id: "insp", type: "inspection", dueDate: "2026-10-20", status: "pending" }],
    events: [],
    complianceStatus: "pending_review",
  });
  assert.equal(report.summary.includes("Inspection overdue"), true);
  assert.equal(report.summary.includes("2 documents awaiting signature"), true);
  assert.equal(report.summary.includes("Needs broker sign-off"), true);
  assert.equal(report.documents.some((item) => item.label === "Earnest Money Receipt" && item.stateLabel === "Missing"), true);
  assert.equal(report.stageLabel, "Under Contract");
  assert.equal(report.clients[0], "Ada Morales");
});

test("a signed-off file does not ask for sign-off again", () => {
  const report = describeDealFile({
    propertyAddress: "220 Marsh View Lane",
    stage: "clear_to_close",
    side: "seller",
    agentName: "Luis Ortega",
    clients: ["Helen Marsh"],
    today: "2026-10-22",
    effectiveDate: "2026-09-01",
    closingDate: "2026-11-27",
    playbooks: starterStagePlaybooks(),
    documents: [disclosure(), contract("approved")],
    signatures: [{ id: "sig", title: "Purchase contract", status: "completed", category: "contract", signers: ["Helen Marsh"] }],
    deadlines: [{ id: "close", type: "closing", dueDate: "2026-11-27", status: "pending" }],
    events: [],
    complianceStatus: "approved",
  });
  assert.equal(report.summary.includes("Needs broker sign-off"), false);
  assert.equal(report.complianceLabel, "Broker signed off");
  assert.equal(report.summary.some((line) => line.includes("still needed")), true);
});

test("reminder drafts stay human-review copy and the 48-hour window is date based", () => {
  const client = reminderDraftText({
    audience: "client",
    recipientName: "Ada Morales",
    agentName: "Jordan Hale",
    address: "18 Seagrape Lane",
    kind: "overdue",
    label: "Inspection",
    dueDate: "2026-10-20",
  });
  assert.match(client.body, /^Hi Ada, it's Jordan Hale/);
  assert.equal(client.body.includes("Nothing has been sent"), false);
  const agent = reminderDraftText({
    audience: "agent",
    recipientName: "Jordan Hale",
    agentName: "Jordan Hale",
    address: "18 Seagrape Lane",
    kind: "unsigned",
    label: "Purchase contract",
  });
  assert.match(agent.body, /Nothing has been sent/);
  const repeated = reminderDraftText({
    audience: "client",
    recipientName: "Ada Morales",
    agentName: "Jordan Hale",
    address: "18 Seagrape Lane, Jacksonville, FL 32250",
    kind: "unsigned",
    label: "Purchase contract for 18 Seagrape Lane",
  });
  assert.equal(repeated.body.includes("18 Seagrape Lane for 18 Seagrape Lane"), false);
  const coordinator = reminderDraftText({
    audience: "coordinator",
    recipientName: "Taylor Brooks",
    agentName: "Jordan Hale",
    address: "18 Seagrape Lane",
    kind: "upcoming",
    label: "Earnest money due",
    dueDate: "2026-12-13",
  });
  assert.match(coordinator.body, /Earnest money due on Jordan Hale's file at 18 Seagrape Lane \(2026-12-13\)/);
  assert.equal(deadlineInReminderWindow("2026-10-21", "2026-10-22"), "overdue");
  assert.equal(deadlineInReminderWindow("2026-10-22", "2026-10-22"), "upcoming");
  assert.equal(deadlineInReminderWindow("2026-10-23", "2026-10-22"), "upcoming");
  assert.equal(deadlineInReminderWindow("2026-10-24", "2026-10-22"), null);
});
