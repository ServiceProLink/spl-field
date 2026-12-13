import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBrokerOversight,
  canOpenBrokerOversight,
  deadlineTiming,
  missingRequiredDocuments,
  needsBrokerSignOff,
  readinessPercent,
  type OversightDocumentInput,
} from "./dealstewardOversight";

const disclosure = (status: string, version = 1): OversightDocumentInput => ({
  id: `disc-${version}`,
  category: "disclosure",
  name: "Disclosure",
  version,
  reviewStatus: status,
  reviewNotes: null,
});

const contract = (status: string): OversightDocumentInput => ({
  id: "contract-1",
  category: "contract",
  name: "Contract",
  version: 1,
  reviewStatus: status,
  reviewNotes: null,
});

test("oversight opens for the managing broker and a platform admin, not an agent or coordinator", () => {
  assert.equal(canOpenBrokerOversight("owner"), true);
  assert.equal(canOpenBrokerOversight("crew_lead", true), true);
  assert.equal(canOpenBrokerOversight("dispatcher", true), true);
  assert.equal(canOpenBrokerOversight("dispatcher"), false);
  assert.equal(canOpenBrokerOversight("crew_lead"), false);
  assert.equal(canOpenBrokerOversight("crew_member"), false);
});

test("required documents follow the latest copy and only start at offer", () => {
  assert.deepEqual(missingRequiredDocuments("showing", []), []);
  assert.deepEqual(
    missingRequiredDocuments("under_contract", []).map((item) => item.category),
    ["disclosure", "contract"],
  );
  assert.deepEqual(missingRequiredDocuments("under_contract", [disclosure("approved"), contract("pending_review")]), []);
  assert.equal(missingRequiredDocuments("under_contract", [disclosure("needs_fix", 2), disclosure("approved", 1)]).length, 2);
  assert.equal(missingRequiredDocuments("offer", [disclosure("approved", 3), disclosure("needs_fix", 1)]).length, 1);
});

test("sign-off, readiness, and the seven-day window stay stable", () => {
  assert.equal(needsBrokerSignOff("showing", "pending_review", 0), true);
  assert.equal(needsBrokerSignOff("under_contract", null, 2), false);
  assert.equal(needsBrokerSignOff("under_contract", null, 0), true);
  assert.equal(needsBrokerSignOff("under_contract", "approved", 0), false);
  assert.equal(needsBrokerSignOff("under_contract", "needs_fix", 0), false);
  assert.equal(readinessPercent("lead", null, []), null);
  assert.equal(readinessPercent("under_contract", null, []), 0);
  assert.equal(readinessPercent("under_contract", "pending_review", [disclosure("pending_review"), contract("approved")]), 70);
  assert.equal(readinessPercent("clear_to_close", "approved", [disclosure("approved"), contract("approved")]), 100);
  assert.equal(deadlineTiming("2026-10-22", "2026-10-22", "pending"), "upcoming");
  assert.equal(deadlineTiming("2026-10-21", "2026-10-22", "pending"), "overdue");
  assert.equal(deadlineTiming("2026-10-29", "2026-10-22", "pending"), "upcoming");
  assert.equal(deadlineTiming("2026-10-30", "2026-10-22", "pending"), "later");
  assert.equal(deadlineTiming("2026-10-20", "2026-10-22", "done"), "closed");
});

test("brokerage rollups ignore the deal-list filter", () => {
  const board = buildBrokerOversight({
    brokerage: "Harbor Oversight Realty",
    today: "2026-10-22",
    people: [
      { id: "alex", name: "Alex Rivera", email: "alex@example.com", role: "crew_lead" },
      { id: "blake", name: "Blake Chen", email: "blake@example.com", role: "crew_lead" },
    ],
    deals: [
      {
        id: "harbor",
        agentId: "alex",
        side: "buyer",
        propertyAddress: "18 Harbor Road",
        stage: "under_contract",
        purchasePrice: 480000,
        complianceStatus: "pending_review",
        complianceNotes: null,
        clientName: "Ada",
        documents: [disclosure("pending_review"), contract("pending_review")],
        deadlines: [{ type: "escrow", dueDate: "2026-10-23", status: "pending" }],
      },
      {
        id: "pine",
        agentId: "blake",
        side: "buyer",
        propertyAddress: "9 Pine Court",
        stage: "under_contract",
        purchasePrice: 390000,
        complianceStatus: null,
        complianceNotes: null,
        clientName: "Noah",
        documents: [],
        deadlines: [{ type: "inspection", dueDate: "2026-10-01", status: "pending" }],
      },
    ],
    attention: "sign_off",
  });
  assert.equal(board.summary.needsSignOff, 1);
  assert.equal(board.summary.missingRequiredDocs, 1);
  assert.equal(board.summary.overdueDeadlines, 1);
  assert.equal(board.summary.upcomingDeadlines, 1);
  assert.equal(board.deals.length, 1);
  assert.equal(board.deals[0]?.propertyAddress, "18 Harbor Road");
  assert.equal(board.agents.find((agent) => agent.name === "Alex Rivera")?.readinessPercent, 70);
  assert.equal(board.agents.find((agent) => agent.name === "Blake Chen")?.missingDocs, 2);
  assert.equal(board.agents.find((agent) => agent.name === "Blake Chen")?.pendingSignOffs, 0);
});
