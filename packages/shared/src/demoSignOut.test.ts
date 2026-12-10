import test from "node:test";
import assert from "node:assert/strict";
import { shouldAutoEnterDemo, DEMO_SIGNED_OUT_KEY } from "./demoSignOut";

test("demo web auto-opens the sample company on a normal visit to /login", () => {
  assert.equal(shouldAutoEnterDemo({ demoMode: true, manual: false, signedOut: false }), true);
});

test("demo web does not auto-open after the user pressed Sign out", () => {
  assert.equal(shouldAutoEnterDemo({ demoMode: true, manual: false, signedOut: true }), false);
});

test("?manual=1 still shows the normal sign-in", () => {
  assert.equal(shouldAutoEnterDemo({ demoMode: true, manual: true, signedOut: false }), false);
});

test("non-demo (live) web never auto-opens the demo", () => {
  assert.equal(shouldAutoEnterDemo({ demoMode: false, manual: false, signedOut: false }), false);
});

test("signed-out mark key is separate from the token", () => {
  assert.notEqual(DEMO_SIGNED_OUT_KEY, "spl.token");
});
