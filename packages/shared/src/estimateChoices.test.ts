import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FLAKE_SWATCHES, companyFinancingReady, defaultIncludeFinancing, monthlyPayment, parseFlakeSwatches, parseHighlights, parseIdList } from "./estimateChoices.js";

test("monthly payment uses a standard amortizing formula and a 0% APR split", () => {
  assert.equal(monthlyPayment(0, 9.99, 60), 0);
  assert.equal(monthlyPayment(6000, 0, 60), 100);
  const payment = monthlyPayment(2808, 9.99, 60);
  assert.ok(payment > 59 && payment < 61, `expected about $59.67, got ${payment}`);
});

test("financing stays hidden without a company URL and defaults on at the $500 minimum", () => {
  assert.equal(companyFinancingReady({ enabled: true, url: "" }), false);
  assert.equal(companyFinancingReady({ enabled: false, url: "https://wisetack.example/prequalify" }), false);
  assert.equal(companyFinancingReady({ enabled: true, url: "https://wisetack.example/prequalify" }), true);
  assert.equal(defaultIncludeFinancing(true, 499.99, 500), false);
  assert.equal(defaultIncludeFinancing(true, 500, 500), true);
  assert.equal(defaultIncludeFinancing(false, 5000, 500), false);
});

test("flake swatches, highlights, and id lists parse safely", () => {
  assert.equal(DEFAULT_FLAKE_SWATCHES.length >= 6, true);
  assert.deepEqual(parseHighlights("Crack repair\nCove base"), ["Crack repair", "Cove base"]);
  assert.deepEqual(parseIdList('["a","b","a"]'), ["a", "b"]);
  const swatches = parseFlakeSwatches([{ name: "Domino", hex: "#4a4f55" }, { name: "", hex: "nope" }]);
  assert.equal(swatches.length, 1);
  assert.equal(swatches[0]?.name, "Domino");
});
