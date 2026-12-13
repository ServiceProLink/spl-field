import assert from "node:assert/strict";
import test from "node:test";
import { buildIcs, commissionSplit, floridaDocStamp, sellerNetSheet } from "./dealstewardOffice";

test("Florida deed documentary stamp is per $100 or fraction", () => {
  assert.equal(floridaDocStamp(100_000, false), 700);
  assert.equal(floridaDocStamp(100_000, true), 600);
  assert.equal(floridaDocStamp(100_050, false), 700.7);
  assert.equal(floridaDocStamp(400_000, false), 2800);
  assert.equal(floridaDocStamp(0, false), 0);
});

test("seller net sheet subtracts payoff, stamp, fees, and both commissions", () => {
  const sheet = sellerNetSheet({
    salePrice: 400_000,
    mortgagePayoffs: [150_000, 50_000],
    titleFees: 1500,
    proratedTaxes: 800,
    hoaFees: 250,
    sellerConcessions: 2000,
    listingCommissionPercent: 3,
    buyerBrokerPercent: 2.5,
  });
  assert.equal(sheet.docStamp, 2800);
  assert.equal(sheet.listingCommission, 12000);
  assert.equal(sheet.buyerBrokerCommission, 10000);
  assert.equal(sheet.estimatedNet, 170650);
  const miami = sellerNetSheet({ salePrice: 400_000, miamiDade: true });
  assert.equal(miami.docStamp, 2400);
});

test("commission split takes referral off the top and the transaction fee from the agent", () => {
  const split = commissionSplit({ gross: 10_000, agentSplitPercent: 70, transactionFee: 395, referralPercent: 10 });
  assert.equal(split.referral, 1000);
  assert.equal(split.afterReferral, 9000);
  assert.equal(split.agentShare, 6300);
  assert.equal(split.brokerageShare, 2700);
  assert.equal(split.agentNet, 5905);
  assert.equal(split.brokerageNet, 2700);
});

test("ics calendar uses CRLF and the required event fields", () => {
  const ics = buildIcs(
    [{ uid: "evt_1@dealsteward", title: "Showing, 4 Palm", start: "2026-04-02T15:00:00.000Z", end: "2026-04-02T16:00:00.000Z", location: "4 Palm Court" }],
    "DealSteward",
    new Date("2026-04-01T12:00:00.000Z"),
  );
  assert.match(ics, /\r\n/);
  assert.match(ics, /BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:/);
  assert.match(ics, /UID:evt_1@dealsteward/);
  assert.match(ics, /DTSTART:20260402T150000Z/);
  assert.match(ics, /SUMMARY:Showing\\, 4 Palm/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
});
