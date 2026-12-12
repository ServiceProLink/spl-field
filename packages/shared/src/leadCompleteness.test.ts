import assert from "node:assert/strict";
import test from "node:test";
import { hasRealName, leadCompleteness, missingFieldsLabel } from "./leadCompleteness.js";

test("lead completeness: red without a phone, yellow when details are missing, green when ready", () => {
  assert.deepEqual(leadCompleteness({ firstName: "Pat", email: "pat@example.com", city: "Pace", serviceType: "Garage floor" }), { completeness: "red", missingFields: ["phone"] });
  assert.deepEqual(leadCompleteness({ firstName: "Lead" }), { completeness: "red", missingFields: ["name", "phone", "address", "project_type"] });
  assert.deepEqual(leadCompleteness({ firstName: "Pat", phone: "+18505550101" }), { completeness: "yellow", missingFields: ["address", "project_type"] });
  assert.deepEqual(leadCompleteness({ firstName: "Pat", phone: "+18505550101", postalCode: "32571", notes: "Garage, about 400 sq ft" }), { completeness: "green", missingFields: [] });
  assert.deepEqual(leadCompleteness({ firstName: "  ", phone: "+18505550101", address1: "1 Main St", serviceType: "Patio / porch" }), { completeness: "yellow", missingFields: ["name"] });
  assert.equal(hasRealName("Website", ""), false);
  assert.equal(hasRealName("Jim", "Mohr"), true);
  assert.equal(missingFieldsLabel(["phone", "address"]), "Missing: Phone · Address");
  assert.equal(missingFieldsLabel([]), "Ready");
});
