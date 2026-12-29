import assert from "node:assert/strict";
import test from "node:test";
import { defaultFeatures, FEATURES, featureGroups, resolveFeatures } from "./features";

test("payment and automation features are off by default, core features on", () => {
  const d = defaultFeatures();
  for (const key of ["card_on_file", "tap_to_pay", "tips", "auto_invoice", "gps_stamps", "customer_portal", "service_plans"] as const) assert.equal(d[key], false, key);
  for (const key of ["estimate_signature", "required_checklists", "tasks", "job_templates", "photo_issues", "ai_helper"] as const) assert.equal(d[key], true, key);
});

test("stored values override, unknown keys ignored, signature requirement follows its parent", () => {
  const f = resolveFeatures({ card_on_file: true, bogus: true, estimate_signature: false, require_estimate_signature: true });
  assert.equal(f.card_on_file, true);
  assert.equal(f.require_estimate_signature, false);
  assert.equal("bogus" in f, false);
});

test("every feature has a one-line description and a group", () => {
  for (const item of FEATURES) assert.ok(item.description.length > 10 && item.description.length < 140, item.key);
  assert.equal(featureGroups().reduce((n, g) => n + g.items.length, 0), FEATURES.length);
});

test("round 2: team map needs GPS stamps; late fees and leaderboard start off", () => {
  assert.equal(resolveFeatures({ team_map: true }).team_map, false);
  assert.equal(resolveFeatures({ team_map: true, gps_stamps: true }).team_map, true);
  const d = defaultFeatures();
  for (const key of ["late_fees", "tech_leaderboard", "hide_material_lines", "techs_full_schedule"] as const) assert.equal(d[key], false, key);
  for (const key of ["job_fields", "batch_invoicing", "merge_customers", "spanish", "biometric_unlock"] as const) assert.equal(d[key], true, key);
});

test("optional field tools default on except unopened estimate follow-up", () => {
  const d = defaultFeatures();
  for (const key of ["goodBetterBest", "flakeColorPicker", "financingCalculator", "aiFloorVisualizer", "satelliteArMeasuring", "voiceToEstimate", "beforeAfterMarketing", "routeDispatchTracker", "publicFloorVisualizer"] as const) {
    assert.equal(d[key], true, key);
  }
  assert.equal(d.unopenedEstimateFollowUp, false);
  assert.equal(resolveFeatures({ unopenedEstimateFollowUp: true }).unopenedEstimateFollowUp, true);
  assert.equal(resolveFeatures({ goodBetterBest: false }).goodBetterBest, false);
});

test("change orders and QuickBooks sync start off until the owner turns them on", () => {
  const d = defaultFeatures();
  assert.equal(d.changeOrders, false);
  assert.equal(d.quickbooksSync, false);
  assert.equal(resolveFeatures({ changeOrders: true, quickbooksSync: true }).changeOrders, true);
  assert.equal(resolveFeatures({ changeOrders: true, quickbooksSync: true }).quickbooksSync, true);
});

test("Lightning & Storm Safety starts off until the owner turns it on", () => {
  const d = defaultFeatures();
  assert.equal(d.lightningStormSafety, false);
  assert.equal(resolveFeatures({ lightningStormSafety: true }).lightningStormSafety, true);
});
