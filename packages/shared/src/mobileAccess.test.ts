import assert from "node:assert/strict";
import test from "node:test";
import { estimateBoardStage, estimateMatchesFilter, isEstimateExpired, FIELD_TABS, formatMoney, jobBoardStage, linesSubtotal, mobileAccess, quickAddKinds, OFFICE_TABS, PIPELINE_STAGES } from "./mobileAccess";

test("installers (crew lead / crew member) keep the build 6 tabs and no office tools", () => {
  for (const role of ["crew_lead", "crew_member"]) {
    const access = mobileAccess({ role, features: { office: false, finance: false } });
    assert.equal(access.view, "field");
    // Dec 8 2026: customer texting Inbox tab (Chat with customers is on by default for installers).
    assert.deepEqual(access.tabs, ["jobs", "schedule", "inbox", "account"]);
    assert.equal(access.canCreateEstimates, false);
    assert.equal(access.canSeeCustomers, false);
    // Michael (Dec 6): installers see prices, take payments, see contact info and text customers. No field signatures.
    assert.equal(access.canSeePrices, true);
    assert.equal("canSign" in access, false);
    assert.equal(access.canDispatch, false);
    assert.equal(access.canEditTeam, false);
    assert.equal(access.canSeeContact, true);
    assert.equal(access.canChat, true);
    assert.equal(access.canSeeCosts, false);
    assert.equal(access.canUsePipeline, false);
  }
  assert.deepEqual([...FIELD_TABS], ["jobs", "schedule", "account"]);
});

test("owner sees everything, costs included", () => {
  const access = mobileAccess({ role: "owner", features: { office: true, finance: true } });
  assert.equal(access.view, "office");
  assert.deepEqual(access.tabs, ["home", "schedule", "inbox", "pipeline", "estimates", "more"]);
  assert.deepEqual([...OFFICE_TABS], ["home", "schedule", "pipeline", "estimates", "more"]);
  assert.equal(access.canSendEstimates, true);
  assert.equal(access.canMarkWon, true);
  assert.equal(access.canSeeCosts, true);
});

test("dispatcher gets the office tools but not costs unless the server grants finance", () => {
  const plain = mobileAccess({ role: "dispatcher", features: { office: true, finance: false } });
  assert.equal(plain.view, "office");
  assert.equal(plain.canCreateEstimates, true);
  assert.equal(plain.canSeeCosts, false);
  assert.equal(mobileAccess({ role: "dispatcher", features: { office: true, finance: true } }).canSeeCosts, true);
});

test("fails closed: unknown role, missing role, or server saying not office shows the field view", () => {
  assert.equal(mobileAccess({ role: "admin" }).view, "field");
  assert.equal(mobileAccess({ role: null }).view, "field");
  assert.equal(mobileAccess({ role: "owner", features: { office: false } }).view, "field");
});

test("estimate filters and money helpers", () => {
  assert.equal(estimateMatchesFilter("awaiting_approval", "sent"), true);
  assert.equal(estimateMatchesFilter("awaiting_approval", "open"), true);
  assert.equal(estimateMatchesFilter("awaiting_approval", "draft"), false);
  assert.equal(estimateMatchesFilter("scheduled", "draft"), true);
  assert.equal(estimateMatchesFilter("awaiting_approval", "open", true), false);
  assert.equal(estimateMatchesFilter("awaiting_approval", "sent", true), false);
  assert.equal(estimateMatchesFilter("awaiting_approval", "expired", true), true);
  assert.equal(estimateMatchesFilter("scheduled", "expired", false), false);
  assert.equal(estimateMatchesFilter("pro_approved", "approved"), true);
  assert.equal(estimateMatchesFilter("lost", "all"), true);
  assert.equal(formatMoney(2450), "$2,450");
  assert.equal(formatMoney(2450.5), "$2,450.50");
  assert.equal(linesSubtotal([{ qty: 500, unitPrice: 6.5 }, { qty: 1, unitPrice: 125.255 }]), 3375.26);
});

test("dispatcher defaults: price book + settings + send + won, no costs; per-person switches override", () => {
  const dawn = mobileAccess({ role: "dispatcher", features: { office: true, finance: false } });
  assert.deepEqual(dawn.tabs, ["home", "schedule", "inbox", "pipeline", "estimates", "more"]);
  assert.deepEqual(mobileAccess({ role: "dispatcher", features: { office: true }, permissions: { chat_customers: false } }).tabs, ["home", "schedule", "pipeline", "estimates", "more"]);
  assert.equal(dawn.canEditPriceBook, true);
  assert.equal(dawn.canEditSettings, true);
  assert.equal(dawn.canSendEstimates, true);
  assert.equal(dawn.canMarkWon, true);
  assert.equal(dawn.canSeeCosts, false);
  const limited = mobileAccess({ role: "dispatcher", features: { office: true }, permissions: { see_contact: false, add_edit_jobs: false } });
  assert.equal(limited.canSeeContact, false);
  assert.equal(limited.canCreateEstimates, false);
});

test("installer switches turned off on the Team page hide chat and prices", () => {
  const tech = mobileAccess({ role: "crew_member", features: { office: false }, permissions: { chat_customers: false, see_prices: false } });
  assert.equal(tech.canChat, false);
  assert.equal(tech.canSeePrices, false);
  assert.deepEqual(tech.tabs, ["jobs", "schedule", "account"]);
});

test("owner can't be switched off", () => {
  const owner = mobileAccess({ role: "owner", features: { office: true, finance: false }, permissions: { see_margins: false, see_prices: false } });
  assert.equal(owner.canSeeCosts, true);
  assert.equal(owner.canSeePrices, true);
});

test("pipeline columns match the web board", () => {
  assert.equal(estimateBoardStage({ jobId: "job_1", status: "pro_approved" }), "Won Job");
  assert.equal(estimateBoardStage({ status: "awaiting_approval", pipelineStage: "Sent" }), "Sent");
  assert.equal(estimateBoardStage({ status: "scheduled", scheduledStart: "2026-12-07T14:00:00Z" }), "Scheduled");
  assert.equal(estimateBoardStage({ status: "declined" }), "Lost");
  assert.equal(jobBoardStage({ status: "scheduled", scheduledStart: null }), "Unscheduled");
  assert.equal(jobBoardStage({ status: "in_progress", scheduledStart: "x" }), "In Progress");
  assert.equal(jobBoardStage({ status: "complete", pipelineStage: "Paid" }), "Paid");
  assert.ok((PIPELINE_STAGES.estimates as readonly string[]).includes("Won Job"));
});

test("dispatch and team editing: office dispatches; team edits need company settings; owner-only grants", () => {
  const owner = mobileAccess({ role: "owner", features: { office: true } });
  assert.equal(owner.canDispatch, true);
  assert.equal(owner.canEditTeam, true);
  assert.equal(owner.canGrantOwnerOnly, true);
  const dawn = mobileAccess({ role: "dispatcher", features: { office: true } });
  assert.equal(dawn.canDispatch, true);
  assert.equal(dawn.canEditTeam, true);
  assert.equal(dawn.canGrantOwnerOnly, false);
  const noSettings = mobileAccess({ role: "dispatcher", features: { office: true }, permissions: { update_company: false } });
  assert.equal(noSettings.canEditTeam, false);
  assert.equal(noSettings.canDispatch, true);
  const lead = mobileAccess({ role: "crew_lead", features: { office: false }, permissions: { update_company: true } });
  assert.equal(lead.canEditTeam, false);
  assert.equal(lead.canDispatch, false);
});

test("team role choices: Field tech keeps a crew lead a crew lead", async () => {
  const { roleForChoice, teamRoleChoice, MOBILE_PERMISSION_LABELS, defaultMobilePermissions } = await import("./mobileAccess");
  assert.equal(roleForChoice("field", "crew_lead"), "crew_lead");
  assert.equal(roleForChoice("field", "crew_member"), "crew_member");
  assert.equal(roleForChoice("field", "dispatcher"), "crew_member");
  assert.equal(roleForChoice("dispatcher", "crew_lead"), "dispatcher");
  assert.equal(teamRoleChoice("crew_lead"), "field");
  assert.deepEqual(MOBILE_PERMISSION_LABELS.map(([key]) => key).sort(), Object.keys(defaultMobilePermissions("owner")).sort());
});

test("payments: installers take payments on their jobs by default; office manages invoices; prices off turns both off", () => {
  const tech = mobileAccess({ role: "crew_member", features: { office: false } });
  assert.equal(tech.canTakePayments, true);
  assert.equal(tech.canManageInvoices, false);
  assert.equal(mobileAccess({ role: "crew_lead", features: { office: false }, permissions: { see_prices: false } }).canTakePayments, false);
  const dawn = mobileAccess({ role: "dispatcher", features: { office: true } });
  assert.equal(dawn.canManageInvoices, true);
  const noPrices = mobileAccess({ role: "dispatcher", features: { office: true }, permissions: { see_prices: false } });
  assert.equal(noPrices.canManageInvoices, false);
  assert.equal(noPrices.canTakePayments, false);
  assert.equal(mobileAccess({ role: null }).canTakePayments, false);
});

test("isEstimateExpired: only sent estimates past their date", () => {
  assert.equal(isEstimateExpired({ status: "awaiting_approval", expirationDate: "2026-12-01" }, "2026-12-07"), true);
  assert.equal(isEstimateExpired({ status: "awaiting_approval", expirationDate: "2026-12-07T00:00:00Z" }, "2026-12-07"), false);
  assert.equal(isEstimateExpired({ status: "scheduled", expirationDate: "2026-01-01" }, "2026-12-07"), false);
  assert.equal(isEstimateExpired({ status: "awaiting_approval", expirationDate: null }, "2026-12-07"), false);
});

test("quick-add + options follow the role and per-person switches", () => {
  const owner = mobileAccess({ role: "owner", features: { office: true } });
  assert.deepEqual(quickAddKinds(owner), ["job", "estimate", "event", "customer"]);
  assert.deepEqual(quickAddKinds(owner, true), ["job", "estimate", "event"]);
  for (const role of ["crew_lead", "crew_member"]) assert.deepEqual(quickAddKinds(mobileAccess({ role, features: { office: false } })), []);
  const limited = mobileAccess({ role: "dispatcher", features: { office: true }, permissions: { add_edit_jobs: false, edit_customers: false } });
  assert.deepEqual(quickAddKinds(limited), ["event"]);
  assert.deepEqual(quickAddKinds(mobileAccess({ role: null })), []);
});
