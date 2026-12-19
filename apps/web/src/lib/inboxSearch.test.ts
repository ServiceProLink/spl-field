import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Inbox search lists matching customers with no prior texts and can start a number", () => {
  const page = readFileSync(new URL("../app/inbox/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\/conversations\?filter=/);
  assert.match(page, /data\.customers/);
  assert.match(page, /Start new text/);
  assert.match(page, /\/conversations\/start/);
  assert.match(page, /No phone number on file/);
  assert.match(page, /No customers or texts match/);
});
