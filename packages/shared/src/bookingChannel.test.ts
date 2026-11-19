import assert from "node:assert/strict";
import test from "node:test";
import { googleAiModePreference, isBlockedEstimateSource } from "./bookingChannel";

test("the Google AI Mode preference cannot report a connection", () => {
  for (const enabled of [false, true]) {
    const state = googleAiModePreference(enabled);
    assert.equal(state.preferenceEnabled, enabled);
    assert.equal(state.providerStatus, "unavailable");
    assert.equal(state.connected, false);
    assert.equal(state.canActivate, false);
    assert.match(state.activationBlockedReason, /does not connect Google/);
    assert.match(state.activationBlockedReason, /activation cannot occur/);
  }
});

test("Google-labeled estimate sources are rejected", () => {
  assert.equal(isBlockedEstimateSource("google"), true);
  assert.equal(isBlockedEstimateSource("Google_AI_Mode"), true);
  assert.equal(isBlockedEstimateSource("office"), false);
  assert.equal(isBlockedEstimateSource(undefined), false);
});
