import assert from "node:assert/strict";
import test from "node:test";
import { buildInstantQuote } from "./instantQuote";

test("instant quote builds Good Better Best ranges from sq-ft price book items", () => {
  const quote = buildInstantQuote({
    squareFeet: 480,
    space: "garage",
    system: "flake",
    blendName: "Domino",
    items: [
      { id: "a", name: "Garage flake", unit: "sq ft", unitPrice: 6.5, kind: "service" },
      { id: "b", name: "Garage flake plus repair", unit: "sq ft", unitPrice: 7.5, kind: "service" },
      { id: "c", name: "Premium garage flake", unit: "sq ft", unitPrice: 8.5, kind: "service" },
      { id: "d", name: "Crack repair", unit: "each", unitPrice: 150, kind: "service" },
    ],
  });
  assert.equal(quote.tiers.length, 3);
  assert.equal(quote.tiers[0]!.name, "Good");
  assert.equal(quote.tiers[1]!.recommended, true);
  assert.ok(quote.low > 0 && quote.high > quote.low);
  assert.ok(quote.tiers[0]!.high < quote.tiers[2]!.low + 500);
});

test("instant quote ignores material prices and prefers the space being quoted", () => {
  const quote = buildInstantQuote({
    squareFeet: 480,
    space: "garage",
    system: "flake",
    items: [
      { id: "mat", name: "Flake broadcast", unit: "sq ft", unitPrice: 1.25, kind: "material", category: "flake" },
      { id: "g", name: "Garage floor coating", unit: "sq ft", unitPrice: 6.5, kind: "service", category: "flake" },
      { id: "p", name: "Patio coating", unit: "sq ft", unitPrice: 7, kind: "service", category: "flake" },
      { id: "d", name: "Pool deck coating", unit: "sq ft", unitPrice: 8, kind: "service", category: "flake" },
    ],
  });
  assert.equal(quote.tiers[0]!.itemName, "Garage floor coating");
  assert.ok(quote.tiers.every((tier) => tier.itemName !== "Flake broadcast"));
  assert.ok(quote.tiers[0]!.unitPrice >= 6.5);
});

test("instant quote keeps the chosen floor system when a cheaper space match exists", () => {
  const quote = buildInstantQuote({
    squareFeet: 480,
    space: "garage",
    system: "quartz",
    items: [
      { id: "flake", name: "Garage floor coating", unit: "sq ft", unitPrice: 6.5, kind: "service", category: "flake" },
      { id: "quartz", name: "Quartz garage coating", unit: "sq ft", unitPrice: 9.5, kind: "service", category: "quartz" },
      { id: "patio", name: "Patio quartz", unit: "sq ft", unitPrice: 10, kind: "service", category: "quartz" },
    ],
  });
  assert.equal(quote.tiers[0]!.itemName, "Quartz garage coating");
  assert.ok(quote.tiers.every((tier) => tier.unitPrice >= 9.5));
  assert.ok(quote.tiers.every((tier) => tier.itemName !== "Garage floor coating"));
});

test("instant quote can collapse to one range when Good Better Best is off", () => {
  const quote = buildInstantQuote({
    squareFeet: 200,
    space: "patio",
    system: "flake",
    showTiers: false,
    items: [{ id: "a", name: "Patio flake", unit: "sq ft", unitPrice: 7, kind: "service" }],
  });
  assert.equal(quote.tiers.length, 1);
});
