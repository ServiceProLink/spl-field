import assert from "node:assert/strict";
import test from "node:test";
import { estimateMatchesFilter, FIELD_TABS, formatMoney, linesSubtotal, mobileAccess, OFFICE_TABS } from "./mobileAccess";

test("installers (crew lead / crew member) keep the build 6 tabs and no office tools", () => {
  for (const role of ["crew_lead", "crew_member"]) {
    const access = mobileAccess({ role, features: { office: false, finance: false } });
    assert.equal(access.view, "field");
    assert.deepEqual(access.tabs, ["jobs", "schedule", "account"]);
    assert.equal(access.canCreateEstimates, false);
    assert.equal(access.canSeeCustomers, false);
    assert.equal(access.canSeePrices, false);
    assert.equal(access.canSeeCosts, false);
  }
  assert.deepEqual([...FIELD_TABS], ["jobs", "schedule", "account"]);
});

test("owner sees everything, costs included", () => {
  const access = mobileAccess({ role: "owner", features: { office: true, finance: true } });
  assert.equal(access.view, "office");
  assert.deepEqual(access.tabs, [...OFFICE_TABS]);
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
  assert.equal(estimateMatchesFilter("awaiting_approval", "open"), false);
  assert.equal(estimateMatchesFilter("pro_approved", "approved"), true);
  assert.equal(estimateMatchesFilter("lost", "all"), true);
  assert.equal(formatMoney(2450), "$2,450");
  assert.equal(formatMoney(2450.5), "$2,450.50");
  assert.equal(linesSubtotal([{ qty: 500, unitPrice: 6.5 }, { qty: 1, unitPrice: 125.255 }]), 3375.26);
});
