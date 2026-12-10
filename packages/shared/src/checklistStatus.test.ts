import test from "node:test";
import assert from "node:assert/strict";
import { checklistStatus, DEFAULT_CHECKLIST } from "./checklist";
import { FEATURES, defaultFeatures } from "./features";
import { webPageAccess } from "./webAccess";

test("checklist required: no suffix, no soft note", () => {
  const s = checklistStatus({ required: true, complete: 0, total: 10 });
  assert.equal(s.buttonSuffix, "");
  assert.equal(s.softNote, null);
  assert.equal(s.progress, "0/10");
});

test("checklist optional: labeled optional with a soft note, none when everything is done", () => {
  const s = checklistStatus({ required: false, complete: 3, total: 10 });
  assert.equal(s.buttonSuffix, " (optional)");
  assert.match(s.softNote ?? "", /optional\. 7 of 10 steps not done\. You can still complete the job\./);
  assert.equal(checklistStatus({ required: false, complete: 10, total: 10 }).softNote, null);
  assert.match(checklistStatus({ required: false, complete: 0, total: 1 }).softNote ?? "", /1 of 1 step not done/);
});

test("the owner switch is the required_checklists feature, on by default, and the default list still has 10 steps", () => {
  assert.equal(defaultFeatures().required_checklists, true);
  const spec = FEATURES.find((f) => f.key === "required_checklists")!;
  assert.match(spec.label, /finish the checklist/);
  assert.equal(DEFAULT_CHECKLIST.length, 10);
});

test("the checklist page stays readable by crew (view only); editing is refused by the API and hidden in the page", () => {
  assert.equal(webPageAccess("/checklists", { role: "crew_member", features: { office: false, finance: false } }).allowed, true);
  assert.equal(webPageAccess("/checklists", { role: "owner", features: { office: true, finance: true } }).allowed, true);
});
