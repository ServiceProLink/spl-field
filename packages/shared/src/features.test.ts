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
