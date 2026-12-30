import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("add team member closes the picker before the iOS sheet and keeps the invite link", () => {
  const picker = readFileSync(join(root, "src/office/TeamPicker.tsx"), "utf8");
  const sheet = readFileSync(join(root, "src/office/OptionPicker.tsx"), "utf8");
  assert.match(picker, /Platform\.OS === "ios"/);
  assert.match(picker, /close\(\)/);
  assert.match(picker, /add-team-invite/);
  assert.match(picker, /Copy invite link/);
  assert.doesNotMatch(picker, /onAdded\(\{ id: data\.userId[\s\S]*setAdding\(false\)/);
  assert.match(sheet, /footer\(\{ close:/);
});
