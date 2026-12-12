/**
 * floorcoat.getpricing.io (the pricing calculator) posting to a company's web-form webhook (Dec 12 2026).
 * The payload shape is copied from the calculator's own page code. It sends JSON only, no custom headers, and
 * echoes the partner's webhook URL back as partnerWebhookUrl.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { parseWebForm, sanitizeWebFormFields } from "../src/services/webFormLeads";
import { auth, createContext, login } from "./helpers";

const calculatorPayload = (webhookUrl: string) => ({
  name: "Test PricingCalcCheck",
  email: "test-pricingcalc@example.com",
  phone: "+18505550198",
  address: "100 Example Test Ave",
  zipCode: "32561",
  city: "Gulf Breeze",
  projectType: "Garage Floor",
  design: "Color Chips",
  squareFootage: "500-1,000 sq ft",
  timeline: "ASAP",
  partnerCompany: "Fortress Floor Coatings of NWFL",
  partnerRepName: "Dawn",
  partnerPrice: "6.50",
  partnerPhone: "(850) 555-0100",
  partnerEmail: "partner@example.com",
  partnerAddress: "Gulf Breeze, Florida",
  partnerLogo: "",
  partnerUrlSlug: "fortress-flooring",
  partnerEmbedCode: "",
  partnerWebhookUrl: webhookUrl,
  partnerId: "partner-abc-123",
  coatingType: "chips",
  colorChoice: "Gravel",
  hasExistingCoating: false,
  hasCracks: true,
  crackCount: "1-3",
  priceRangeLow: 2000,
  priceRangeHigh: 7000,
  priceRangeFormatted: "$2,000 - $7,000",
  monthlyFinancing: 375,
  aiMessage: "Based on your Garage Floor project with Color Chips finish covering 500-1,000 sq ft, we estimate $2,000 - $7,000.",
  submittedAt: "2026-12-12T20:00:00.000Z",
});

test("pricing calculator payload: ZIP, address, city, notes and source land; webhook URL and token are never stored", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const settings = await ctx.app.request("/settings/web-form", { headers: auth(dawn.token) });
  const form = ((await settings.json()) as any).webForm;
  const urlWithToken = "http://api.test/webhooks/web-form/" + IDS.company + "?token=" + encodeURIComponent(form.token);
  const outboxBefore = one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM outbox_messages")!.n;

  // Exactly what the calculator sends: POST, JSON content type, nothing else.
  const res = await ctx.app.request(urlWithToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(calculatorPayload(urlWithToken)) });
  const body = (await res.json()) as any;
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.completeness, "green");
  assert.deepEqual(body.missing_fields, []);
  assert.equal(body.auto_reply, null, "auto-reply is off");

  const lead = one<any>(ctx.db, "SELECT * FROM leads WHERE id = ?", body.lead_id);
  assert.equal(lead.company_id, IDS.company);
  assert.equal(lead.first_name, "Test");
  assert.equal(lead.last_name, "PricingCalcCheck");
  assert.equal(lead.email, "test-pricingcalc@example.com");
  assert.equal(lead.phone, "+18505550198");
  assert.equal(lead.address1, "100 Example Test Ave");
  assert.equal(lead.city, "Gulf Breeze");
  assert.equal(lead.postal_code, "32561");
  assert.equal(lead.source, "Pricing Calculator");
  assert.equal(lead.service_type, "Garage floor");
  for (const line of [
    "Project: Garage Floor",
    "Design: Color Chips / Gravel",
    "Size: 500-1,000 sq ft",
    "Timeline: ASAP",
    "Quoted range: $2,000 - $7,000",
    "Financing from: $375/month (if qualified)",
    "Existing coating: No",
    "Cracks: Yes (1-3)",
  ]) assert.ok(String(lead.notes).includes(line), "notes should include: " + line + "\n" + lead.notes);
  assert.ok(!String(lead.notes).includes("Based on your Garage Floor"), "the calculator sentence is not repeated in the notes");
  const customer = one<any>(ctx.db, "SELECT * FROM customers WHERE id = ?", body.customer_id);
  assert.equal(customer.postal_code, "32561");

  // The stored intake record has no webhook URL and no token.
  const intake = many<{ payload: string }>(ctx.db, "SELECT payload FROM intake_events WHERE lead_id = ?", body.lead_id);
  assert.equal(intake.length, 1);
  assert.ok(!intake[0].payload.includes("partnerWebhookUrl"));
  assert.ok(!intake[0].payload.includes(form.token));
  assert.ok(!intake[0].payload.includes("token="));
  assert.ok(intake[0].payload.includes("zipCode"), "the rest of the payload is kept");

  // Nothing anywhere in the database holds the token except the company's own token column.
  let found = 0;
  for (const t of many<{ name: string }>(ctx.db, "SELECT name FROM sqlite_master WHERE type = 'table'")) {
    for (const c of many<{ name: string }>(ctx.db, "PRAGMA table_info(" + t.name + ")")) {
      if (t.name === "companies" && c.name === "web_form_token") continue;
      const row = one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM " + t.name + " WHERE CAST(" + c.name + " AS TEXT) LIKE ?", "%" + form.token + "%")!;
      found += row.n;
    }
  }
  assert.equal(found, 0, "the webhook token is not stored in any other table or column");

  // No customer message of any kind.
  assert.equal(one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM outbox_messages")!.n, outboxBefore, "no email or text was queued");
});

test("pricing calculator fields: explicit source wins, plain forms stay Website, failures redact tokens too", () => {
  const url = "https://example.test/webhooks/web-form/co_x?token=wf_secret123&x=1";
  assert.equal(parseWebForm({ ...calculatorPayload(url), source: "Facebook" }).source, "Facebook");
  assert.equal(parseWebForm({ name: "Plain Person", phone: "8505550100" }).source, "Website");
  assert.equal(parseWebForm({ name: "Calc Person", partnerId: "p1" }).source, "Pricing Calculator");
  assert.equal(parseWebForm({ name: "Zip Person", zip: "32563", zipCode: "99999" }).postalCode, "32563", "zip still wins over zipCode");
  assert.equal(parseWebForm({ name: "Low High", priceRangeLow: 1500, priceRangeHigh: 4500 }).notes, "Quoted range: $1,500 - $4,500");

  const clean = sanitizeWebFormFields({ ...calculatorPayload(url), message: "see " + url, list: [url] });
  assert.ok(!("partnerWebhookUrl" in clean));
  const text = JSON.stringify(clean);
  assert.ok(!text.includes("wf_secret123"), text);
  assert.ok(text.includes("token=[removed]"));
  assert.equal(clean.city, "Gulf Breeze");
});
