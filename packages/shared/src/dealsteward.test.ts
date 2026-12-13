import assert from "node:assert/strict";
import test from "node:test";
import {
  BYO_LICENSE_ATTESTATION,
  deadlineWarnings,
  floridaDeadlines,
  groundedFieldValue,
  isFloridaSmsWindow,
  mapIntakeToFields,
  roomFromFilename,
  sortListingPhotos,
  suggestFloridaAddenda,
} from "./dealsteward";

test("Florida SMS window is 8:00 inclusive through 8:00 exclusive", () => {
  const zone = "America/Chicago";
  assert.equal(isFloridaSmsWindow(new Date("2026-10-22T12:30:00.000Z"), zone), false);
  assert.equal(isFloridaSmsWindow(new Date("2026-10-22T13:00:00.000Z"), zone), true);
  assert.equal(isFloridaSmsWindow(new Date("2026-10-23T00:59:00.000Z"), zone), true);
  assert.equal(isFloridaSmsWindow(new Date("2026-10-23T01:00:00.000Z"), zone), false);
});

test("contingency deadlines use the published blank defaults and flag conflicts", () => {
  const rows = floridaDeadlines({ effectiveDate: "2026-04-01", closingDate: "2026-05-15" });
  const due = Object.fromEntries(rows.map((row) => [row.type, row.dueDate]));
  assert.equal(due.escrow, "2026-04-04");
  assert.equal(due.inspection, "2026-04-16");
  assert.equal(due.financing, "2026-05-01");
  assert.equal(due.appraisal, "2026-05-01");
  assert.equal(due.title, "2026-05-10");
  assert.equal(due.closing, "2026-05-15");
  const conflict = deadlineWarnings({
    effectiveDate: "2026-05-20",
    closingDate: "2026-05-01",
    deadlines: floridaDeadlines({ effectiveDate: "2026-05-20", closingDate: "2026-05-01" }),
  });
  assert.equal(conflict.some((item) => item.code === "DATE_CONFLICT" && item.field === "closing_date"), true);
});

test("intake mapping fills schema fields from labels and does not invent missing ones", () => {
  const mapped = mapIntakeToFields(
    [
      { name: "BuyerName", type: "text", required: true },
      { name: "PurchasePrice", type: "text", required: true },
      { name: "EffectiveDate", type: "text", required: true },
    ],
    {},
    "Buyer: Ada Lovelace\nPurchase price: $450,000\n",
  );
  assert.equal(mapped.values.BuyerName, "Ada Lovelace");
  assert.equal(mapped.values.PurchasePrice, "450000");
  assert.deepEqual(mapped.missing, ["EffectiveDate"]);
  assert.equal(groundedFieldValue("Ada Lovelace", "Buyer: Ada Lovelace", "text"), true);
  assert.equal(groundedFieldValue("Grace Hopper", "Buyer: Ada Lovelace", "text"), false);
});

test("addenda are suggested only from supplied facts", () => {
  const suggestions = suggestFloridaAddenda({ yearBuilt: 1962, propertyType: "condo", hoa: true, prose: "" });
  assert.deepEqual(
    suggestions.map((item) => item.addendum),
    ["HOA", "Condo", "Lead-Based Paint"],
  );
  assert.equal(suggestFloridaAddenda({ propertyType: "single family", hoa: false }).length, 0);
  assert.equal(BYO_LICENSE_ATTESTATION.includes("did not supply the form"), true);
});

test("photo filenames sort into listing rooms", () => {
  const sorted = sortListingPhotos([
    { room: roomFromFilename("bath-1.jpg"), index: 0 },
    { room: roomFromFilename("kitchen.jpg"), index: 1 },
    { room: roomFromFilename("exterior-front.jpg"), index: 2 },
  ]);
  assert.deepEqual(sorted.map((item) => item.room), ["Exterior", "Kitchen", "Bathroom"]);
});
