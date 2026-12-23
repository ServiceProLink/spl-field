import assert from "node:assert/strict";
import test from "node:test";
import { formatLeadAddress } from "./lead-address";

test("formatLeadAddress joins street, city, state, and postal code", () => {
  assert.equal(formatLeadAddress({ address1: "12 Oak St", city: "Pensacola", state: "FL", postalCode: "32501" }), "12 Oak St, Pensacola, FL 32501");
  assert.equal(formatLeadAddress({ address1: null, city: "Mobile", state: "AL", postalCode: null }), "Mobile, AL");
  assert.equal(formatLeadAddress({}), "");
});
