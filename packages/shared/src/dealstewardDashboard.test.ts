import assert from "node:assert/strict";
import test from "node:test";
import { commissionBreakdown } from "./dealstewardAutopilot";
import { addMonthsKey, dateInWindow, forecastWindow, monthKeys, onPace, periodWindow, yearPace } from "./dealstewardDashboard";

test("period windows stay inside the brokerage civil date", () => {
  assert.deepEqual(periodWindow("2026-12-14", "month"), { start: "2026-12-01", end: "2026-12-14" });
  assert.deepEqual(periodWindow("2026-12-14", "quarter"), { start: "2026-10-01", end: "2026-12-14" });
  assert.deepEqual(periodWindow("2026-12-14", "year"), { start: "2026-01-01", end: "2026-12-14" });
  assert.deepEqual(periodWindow("2026-12-14", "trailing12"), { start: "2025-12-14", end: "2026-12-14" });
  assert.equal(addMonthsKey("2026-03-31", -1), "2026-02-28");
  assert.equal(dateInWindow("2026-12-14T23:00:00.000Z", "2026-12-01", "2026-12-14"), true);
  assert.equal(dateInWindow("2026-12-15", "2026-12-01", "2026-12-14"), false);
  assert.deepEqual(monthKeys("2026-10-01", "2026-12-14"), ["2026-10", "2026-11", "2026-12"]);
});

test("cap, split, and fees match the commission breakdown the dashboard reuses", () => {
  const open = commissionBreakdown({
    salePrice: 400_000,
    mode: "percent",
    grossPercent: 3,
    agentSplitPercent: 70,
    referralPercent: 10,
    franchiseFee: 250,
    transactionFee: 395,
    capAmount: 20_000,
    yearToDateBefore: 5_000,
  });
  assert.equal(open.gross, 12_000);
  assert.equal(open.referral, 1_200);
  assert.equal(open.afterReferral, 10_800);
  assert.equal(open.agentShare, 7_560);
  assert.equal(open.brokerageShare, 3_240);
  assert.equal(open.agentNet, 6_915);
  assert.equal(open.capped, false);

  const capped = commissionBreakdown({
    salePrice: 400_000,
    mode: "percent",
    grossPercent: 3,
    agentSplitPercent: 70,
    referralPercent: 0,
    franchiseFee: 250,
    transactionFee: 395,
    capAmount: 20_000,
    yearToDateBefore: 20_000,
  });
  assert.equal(capped.capped, true);
  assert.equal(capped.agentSplitPercent, 100);
  assert.equal(capped.agentShare, 12_000);
  assert.equal(capped.brokerageShare, 0);
  assert.equal(capped.agentNet, 11_355);
});

test("forecast windows are cumulative and pace uses the civil year", () => {
  assert.equal(forecastWindow("2026-12-14", "2026-12-20"), 30);
  assert.equal(forecastWindow("2026-12-14", "2027-01-20"), 60);
  assert.equal(forecastWindow("2026-12-14", "2027-02-28"), 90);
  assert.equal(forecastWindow("2026-12-14", "2026-12-13"), null);
  assert.equal(forecastWindow("2026-12-14", "2027-04-01"), null);
  const today = "2026-07-02";
  assert.ok(Math.abs(yearPace(today) - 0.5) < 0.02);
  assert.equal(onPace(50, 100, today), true);
  assert.equal(onPace(40, 100, today), false);
  assert.equal(onPace(10, null, today), null);
});
