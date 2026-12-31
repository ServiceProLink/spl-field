import assert from "node:assert/strict";
import test from "node:test";
import { defaultFeatures } from "@serviceprolink/shared";
import { featureOn, setCompanyFeatures } from "./features";

test("featureOn reflects defaultFeatures, honors per-company overrides, and resets on null", () => {
  const defaults = defaultFeatures();
  setCompanyFeatures(null);
  assert.equal(featureOn("aiFloorVisualizer"), defaults.aiFloorVisualizer);
  assert.equal(featureOn("lightningStormSafety"), defaults.lightningStormSafety);

  setCompanyFeatures({ aiFloorVisualizer: true, lightningStormSafety: false });
  assert.equal(featureOn("aiFloorVisualizer"), true);
  assert.equal(featureOn("lightningStormSafety"), false);

  setCompanyFeatures({ aiFloorVisualizer: false, lightningStormSafety: true });
  assert.equal(featureOn("aiFloorVisualizer"), false);
  assert.equal(featureOn("lightningStormSafety"), true);

  setCompanyFeatures(null);
  assert.equal(featureOn("aiFloorVisualizer"), defaults.aiFloorVisualizer);
  assert.equal(featureOn("lightningStormSafety"), defaults.lightningStormSafety);
});
