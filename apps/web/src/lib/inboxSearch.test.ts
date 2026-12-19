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

test("Inbox search can be cleared without deleting the typed query by hand", () => {
  const page = readFileSync(new URL("../app/inbox/page.tsx", import.meta.url), "utf8");
  assert.match(page, /data-testid="inbox-search-clear"/);
  assert.match(page, /aria-label="Clear search"/);
  assert.match(page, /event\.key === "Escape"|e\.key === "Escape"/);
  assert.match(page, /showAllMessages/);
  assert.match(page, /setFilter\("all"\)/);
  assert.match(page, /setQ\(""\)/);
  assert.match(page, /data-testid=\{key === "all" \? "inbox-filter-all"/);
});

test("Inbox can start a new text, archive, schedule, note, and clear delivery warnings", () => {
  const page = readFileSync(new URL("../app/inbox/page.tsx", import.meta.url), "utf8");
  assert.match(page, /data-testid="web-inbox-new"/);
  assert.match(page, /\+ New/);
  assert.match(page, /inbox-filter-archived/);
  assert.match(page, /web-inbox-mark-unread/);
  assert.match(page, /web-inbox-archive/);
  assert.match(page, /Internal note/);
  assert.match(page, /Tomorrow 8:00 AM/);
  assert.match(page, /Estimate link/);
  assert.match(page, /Invoice link/);
  assert.match(page, /Review link/);
  assert.match(page, /Opted out · STOP/);
  assert.match(page, /web-inbox-job-/);
  assert.match(page, /\/customers\/\$\{selected\}\/conversation\/notes/);
  assert.match(page, /\/customers\/\$\{selected\}\/conversation\/schedule/);
});

test("Inbox thread header can delete a text thread after confirming the customer stays", () => {
  const page = readFileSync(new URL("../app/inbox/page.tsx", import.meta.url), "utf8");
  assert.match(page, /data-testid="web-inbox-delete-thread"/);
  assert.match(page, /data-testid="web-inbox-delete-confirm"/);
  assert.match(page, /method: "DELETE"/);
  assert.match(page, /\/customers\/\$\{selected\}\/conversation/);
  assert.match(page, /from the SPL Field Inbox only/);
  assert.match(page, /customer record, estimates, and jobs stay/);
  assert.match(page, /Nothing is deleted in GoHighLevel/);
});
