import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CHECKLIST } from "./checklist";
import { JOB_TYPES, cleanJobTypes, jobTypeLabel } from "./jobTypes";
import {
  COATING_SERVICE_TYPES,
  TRADE_PRESETS,
  classifyServiceType,
  cleanJobTypeOptions,
  cleanServiceTypeList,
  isTradeKey,
  jobTypeKeyFor,
  matchServiceType,
  tradePreset,
} from "./trades";

test("trade presets: every trade has a starter checklist, job types ending in Misc / Other, and service types ending in Other", () => {
  const keys = TRADE_PRESETS.map((preset) => preset.key);
  assert.deepEqual(keys, ["concrete_coatings", "hvac", "plumbing", "electrical", "roofing", "painting", "landscaping", "cleaning", "air_duct_cleaning", "general_service"]);
  for (const preset of TRADE_PRESETS) {
    assert.ok(preset.checklist.length >= 4, preset.key);
    assert.equal(new Set(preset.checklist.map((step) => step.key)).size, preset.checklist.length, preset.key + " checklist keys unique");
    assert.equal(preset.jobTypes.at(-1)?.key, "misc", preset.key);
    assert.equal(new Set(preset.jobTypes.map((type) => type.key)).size, preset.jobTypes.length, preset.key + " job keys unique");
    assert.equal(preset.serviceTypes.at(-1), "Other", preset.key);
    assert.ok(preset.checklist.every((step) => step.label && step.instructions), preset.key);
  }
  // Only the coating trade has coating steps.
  for (const preset of TRADE_PRESETS.filter((item) => item.key !== "concrete_coatings")) {
    assert.ok(!preset.checklist.some((step) => /moisture|grind|basecoat|flake|topcoat/i.test(step.label)), preset.key);
  }
});

test("concrete_coatings is exactly the original lists, and unknown / blank trades fall back to it", () => {
  const coat = tradePreset("concrete_coatings");
  assert.equal(coat.checklist, DEFAULT_CHECKLIST);
  assert.deepEqual(coat.jobTypes, JOB_TYPES.map((type) => ({ key: type.key, label: type.label })));
  assert.deepEqual(coat.serviceTypes, ["Garage floor", "Patio / porch", "Pool deck", "Driveway / walkway", "Commercial / shop", "Repair", "Other"]);
  assert.equal(tradePreset(null).key, "concrete_coatings");
  assert.equal(tradePreset("").key, "concrete_coatings");
  assert.equal(tradePreset("bogus").key, "concrete_coatings");
  assert.ok(isTradeKey("hvac"));
  assert.ok(!isTradeKey("bogus"));
  assert.ok(!isTradeKey(3));
});

test("service type guessing: the coating list answers exactly as before; other trades use their own list", () => {
  // The original coating rules, case by case.
  const legacy: [string, string][] = [
    ["Pool deck reseal", "Pool deck"],
    ["garage flake floor", "Garage floor"],
    ["metallic epoxy", "Garage floor"],
    ["back patio", "Patio / porch"],
    ["pool deck and garage", "Pool deck"],
    ["patio deck", "Patio / porch"],
    ["driveway", "Driveway / walkway"],
    ["restaurant kitchen", "Commercial / shop"],
    ["crack repair", "Repair"],
    ["something else", "Other"],
    ["", "Other"],
  ];
  for (const [text, want] of legacy) assert.equal(classifyServiceType(text), want, text);
  for (const [text, want] of legacy) assert.equal(classifyServiceType(text, COATING_SERVICE_TYPES), want, text);
  const hvac = tradePreset("hvac").serviceTypes;
  assert.equal(classifyServiceType("AC not cooling upstairs", hvac), "AC repair");
  assert.equal(classifyServiceType("Furnace won't light", hvac), "Heating repair");
  assert.equal(classifyServiceType("annual tune-up", hvac), "Maintenance");
  assert.equal(classifyServiceType("garage floor", hvac), "Other");
  const plumbing = tradePreset("plumbing").serviceTypes;
  assert.equal(classifyServiceType("kitchen drain clogged", plumbing), "Drain cleaning");
  assert.equal(classifyServiceType("tankless water heater install", plumbing), "Water heater");
  // A company's own label is matched by its words, before the built-in rules.
  const custom = ["Pool deck / spa", "Garage floor", "Other"];
  assert.equal(classifyServiceType("hot tub spa surround", custom), "Pool deck / spa");
  assert.equal(classifyServiceType("garage", custom), "Garage floor");
  assert.equal(matchServiceType("  ac REPAIR ", hvac), "AC repair");
  assert.equal(matchServiceType("Garage floor", hvac), null);
  assert.equal(matchServiceType("Garage floor"), "Garage floor");
});

test("custom job type lists: trimmed, no repeats, keys kept for renames, Misc / Other always last", () => {
  const list = cleanJobTypeOptions([
    { label: "  AC repair " },
    "ac repair",
    { key: "install_replace", label: "New system" },
    { label: "" },
    { key: "misc", label: "Something else" },
    { key: "BAD KEY", label: "Ductwork" },
    { label: "Misc" },
  ]);
  assert.deepEqual(list, [
    { key: "ac_repair", label: "AC repair" },
    { key: "install_replace", label: "New system" },
    { key: "ductwork", label: "Ductwork" },
    { key: "misc_type", label: "Misc" },
    { key: "misc", label: "Something else" },
  ]);
  assert.deepEqual(cleanJobTypeOptions([]), [{ key: "misc", label: "Misc / Other" }]);
  assert.deepEqual(cleanJobTypeOptions("nope"), [{ key: "misc", label: "Misc / Other" }]);
  assert.equal(jobTypeKeyFor("Pool deck / spa"), "pool_deck_spa");
  assert.deepEqual(cleanServiceTypeList([" Lawn care ", "lawn care", "", "other", "Irrigation"]), ["Lawn care", "Irrigation", "Other"]);
});

test("estimate job types with a company list: only listed keys kept; labels for removed keys still show", () => {
  const hvac = tradePreset("hvac").jobTypes;
  assert.deepEqual(cleanJobTypes(["maintenance", "garage", "ac_repair"], hvac), ["ac_repair", "maintenance"]);
  assert.equal(jobTypeLabel(["ac_repair", "misc"], "Mini split", hvac), "AC repair, Misc / Other: Mini split");
  // A coating key on an estimate made before the company switched trades keeps its old label.
  assert.equal(jobTypeLabel(["garage", "ac_repair"], null, hvac), "AC repair, Garage");
  // A removed custom key gets a readable label.
  assert.equal(jobTypeLabel(["hot_tub_deck"], null, hvac), "Hot tub deck");
  // No list given = the original coating behavior.
  assert.equal(jobTypeLabel(["garage", "misc"], "Basement floor"), "Garage, Misc / Other: Basement floor");
});
