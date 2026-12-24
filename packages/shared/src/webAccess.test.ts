import test from "node:test";
import assert from "node:assert/strict";
import { webPageAccess, webPageNeed } from "./webAccess";

const owner = { role: "owner", features: { office: true, finance: true, platformAdmin: true } };
const dispatcher = { role: "dispatcher", features: { office: true, finance: false } };
const dispatcherCosts = { role: "dispatcher", features: { office: true, finance: true } };
const crew = { role: "crew_member", features: { office: false, finance: false } };

test("office pages are closed to crew, open to owner and dispatcher", () => {
  for (const path of ["/ai-rep", "/settings/ai-rep", "/follow-ups", "/onboarding", "/reporting", "/sync", "/team", "/settings/roles", "/settings/billing", "/settings/gohighlevel", "/settings/integrations", "/settings/late-fees", "/settings/lead-sources", "/settings/floor-swatches", "/settings/notifications", "/settings/features", "/settings/job-fields", "/settings/trash", "/settings/outbox", "/settings/payments", "/settings/portal-requests", "/settings/reminders", "/jobs/new", "/estimates/new", "/events/new"]) {
    assert.equal(webPageAccess(path, crew).allowed, false, path);
    assert.equal(webPageAccess(path, dispatcher).allowed, true, path);
    assert.equal(webPageAccess(path, owner).allowed, true, path);
  }
});

test("profit and accounting follow cost/profit access", () => {
  for (const path of ["/profit", "/settings/accounting"]) {
    assert.equal(webPageAccess(path, crew).allowed, false);
    assert.equal(webPageAccess(path, dispatcher).allowed, false);
    assert.equal(webPageAccess(path, dispatcherCosts).allowed, true);
    assert.equal(webPageAccess(path, owner).allowed, true);
  }
});

test("owner-only pages", () => {
  for (const path of ["/feedback", "/settings/feedback", "/settings/import", "/settings/ai-knowledge"]) {
    assert.equal(webPageAccess(path, crew).allowed, false);
    assert.equal(webPageAccess(path, dispatcher).allowed, false);
    assert.equal(webPageAccess(path, owner).allowed, true);
  }
  assert.equal(webPageAccess("/platform", dispatcher).allowed, false);
  assert.equal(webPageAccess("/platform", owner).allowed, true);
});

test("everyday pages stay open to everyone", () => {
  for (const path of ["/", "/jobs", "/jobs/job_1", "/schedule", "/inbox", "/estimates", "/estimates/est_1", "/invoices", "/customers", "/leads", "/pipeline", "/settings", "/price-book", "/checklists", "/templates", "/time", "/timesheets", "/expenses", "/ask", "/account", "/booking"]) {
    assert.equal(webPageNeed(path), null, path);
    assert.equal(webPageAccess(path, crew).allowed, true, path);
  }
});

test("new customer follows the Edit customers switch for crew", () => {
  assert.equal(webPageAccess("/customers/new", crew).allowed, false);
  assert.equal(webPageAccess("/customers/new", { ...crew, permissions: { edit_customers: true } }).allowed, true);
  assert.equal(webPageAccess("/customers/new", dispatcher).allowed, true);
});

test("unknown roles fail closed; query strings ignored", () => {
  assert.equal(webPageAccess("/profit", { role: "weird" }).allowed, false);
  assert.equal(webPageAccess("/follow-ups?status=all", crew).allowed, false);
});

test("Crews settings stays visible to crew (view-only); Features, Job fields and Recently deleted are office-only", () => {
  assert.equal(webPageAccess("/settings/crews", crew).allowed, true);
  for (const path of ["/settings/features", "/settings/job-fields", "/settings/trash"]) assert.equal(webPageAccess(path, crew).allowed, false, path);
});
