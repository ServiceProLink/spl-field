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
