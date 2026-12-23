import assert from "node:assert/strict";
import test from "node:test";
import { calculateMaterials, DEFAULT_MEASURE_CALC_SETTINGS, materialLineDrafts, normalizeMeasureCalcSettings } from "./materialCalc.js";

test("defaults: 500 sq ft with 10% waste yields gallons, flake boxes, and crew time", () => {
  const result = calculateMaterials({ sqFt: 500, linearFt: 90 });
  assert.equal(result.wasteFactorPct, 10);
  assert.equal(result.billableSqFt, 550);
  assert.equal(result.baseCoatGallons, 2.8);
  assert.equal(result.topcoatGallons, 3.5);
  assert.equal(result.primerGallons, 0);
  assert.equal(result.flakeLbs, 110);
  assert.equal(result.flakeBoxes, 3);
  assert.ok(result.crewHours > 4 && result.crewHours < 5);
  assert.equal(result.linearFt, 90);
});

test("primer is optional and company coverage rates override the defaults", () => {
  const result = calculateMaterials(
    { sqFt: 300, includePrimer: true, wasteFactorPct: 0 },
    { ...DEFAULT_MEASURE_CALC_SETTINGS, primerSqFtPerGal: 150, flakeLbPerBox: 40, flakeSqFtPerLb: 5 },
  );
  assert.equal(result.billableSqFt, 300);
  assert.equal(result.primerGallons, 2);
  assert.equal(result.flakeBoxes, 2);
});

test("normalizeMeasureCalcSettings clamps wild values and keeps defaults", () => {
  const settings = normalizeMeasureCalcSettings({ wasteFactorPct: 99, crewSize: 0, flakeLbPerBox: "40" });
  assert.equal(settings.wasteFactorPct, 40);
  assert.equal(settings.crewSize, 1);
  assert.equal(settings.baseCoatSqFtPerGal, DEFAULT_MEASURE_CALC_SETTINGS.baseCoatSqFtPerGal);
});

test("material line drafts include primer only when requested, and never mention joints", () => {
  const withPrimer = materialLineDrafts(calculateMaterials({ sqFt: 200, includePrimer: true }));
  assert.ok(withPrimer.some((line) => line.name === "Moisture barrier primer"));
  const plain = materialLineDrafts(calculateMaterials({ sqFt: 200 }));
  assert.equal(plain.some((line) => /primer/i.test(line.name)), false);
  const blob = JSON.stringify(plain);
  assert.doesNotMatch(blob, /joint/i);
});
