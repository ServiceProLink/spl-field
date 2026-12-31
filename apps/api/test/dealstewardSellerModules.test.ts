import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { resetPublicRateLimitForTests } from "../src/dealsteward/sellerModules/shared";
import { auth, createContext } from "./helpers";

async function setup(envEnabled = true) {
  const prevFlag = process.env.DEALSTEWARD_SELLER_MODULES;
  if (envEnabled) process.env.DEALSTEWARD_SELLER_MODULES = "1";
  else delete process.env.DEALSTEWARD_SELLER_MODULES;
  resetPublicRateLimitForTests();

  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const opened = await ctx.app.request("/dealsteward/demo/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ persona: "maya" }),
  });
  const token = ((await opened.json()) as { token: string }).token;

  return {
    ctx,
    headers: { ...auth(token), "content-type": "application/json" },
    cleanup() {
      if (prevFlag === undefined) delete process.env.DEALSTEWARD_SELLER_MODULES;
      else process.env.DEALSTEWARD_SELLER_MODULES = prevFlag;
      ctx.db.close();
    },
  };
}

test("Feature flag off returns 404 for seller modules and leaves SPL Field untouched", async () => {
  const { ctx, headers, cleanup } = await setup(false);
  try {
    const res = await ctx.app.request("/dealsteward/seller-modules/cash-offer", { headers });
    assert.equal(res.status, 404);
    const health = await ctx.app.request("/health");
    assert.equal(health.status, 200);
  } finally {
    cleanup();
  }
});

test("Module 1 (Cash Offer Decoder): extracts terms, compares net sheets, purges upload, and respects TCPA consent", async () => {
  const { ctx, headers, cleanup } = await setup(true);
  try {
    const settingsRes = await ctx.app.request("/dealsteward/seller-modules/cash-offer", { headers });
    assert.equal(settingsRes.status, 200);
    const settingsJson = (await settingsRes.json()) as { link: { code: string; qrSvg: string; smsConsentText: string } };
    assert.ok(settingsJson.link.code.length >= 8);
    assert.ok(settingsJson.link.qrSvg.includes("<svg"));
    assert.ok(settingsJson.link.smsConsentText.includes("STOP"));

    const pubRes = await ctx.app.request(`/dealsteward/public/cash-offer/${settingsJson.link.code}`);
    assert.equal(pubRes.status, 200);
    const pubJson = (await pubRes.json()) as { branding: { displayName: string }; disclaimers: string[] };
    assert.ok(pubJson.branding.displayName.length > 0);
    assert.ok(pubJson.disclaimers.some((d) => d.includes("not an appraisal")));

    const sampleOffer = [
      "Buyer: QuickClose Holdings LLC and/or assigns",
      "Property: 412 Bayshore Blvd, Pensacola, FL 32507",
      "Purchase price: $310,000",
      "Escrow deposit: $2,000",
      "Service fee: 6%",
      "Repair credit: $9,500",
      "Seller closing costs: $2,500",
      "Inspection period: 20 days",
      "Closing within 14 calendar days. Property sold AS-IS.",
    ].join("\n");

    const decodeOnly = await ctx.app.request(`/dealsteward/public/cash-offer/${settingsJson.link.code}/decode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        offerText: sampleOffer,
        estimatedRetailPrice: 375000,
        mortgagePayoffs: 140000,
        submitToAgent: false,
      }),
    });
    assert.equal(decodeOnly.status, 200);
    const decJson = (await decodeOnly.json()) as {
      offer: { offerPrice: number; serviceFeePercent: number; repairCredit: number; hasAssignmentClause: boolean };
      comparison: { cashOfferNet: number; listingNet: number; redFlags: string[]; uploadPurged: boolean };
      dealId: string | null;
    };
    assert.equal(decJson.offer.offerPrice, 310000);
    assert.equal(decJson.offer.serviceFeePercent, 6);
    assert.equal(decJson.offer.repairCredit, 9500);
    assert.equal(decJson.offer.hasAssignmentClause, true);
    assert.equal(decJson.comparison.uploadPurged, true);
    assert.ok(decJson.comparison.listingNet > decJson.comparison.cashOfferNet);
    assert.ok(decJson.comparison.redFlags.some((r) => r.includes("Assignment")));
    assert.equal(decJson.dealId, null);

    const submitRes = await ctx.app.request(`/dealsteward/public/cash-offer/${settingsJson.link.code}/decode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        offerText: sampleOffer,
        estimatedRetailPrice: 375000,
        mortgagePayoffs: 140000,
        representedByAgent: "no",
        submitToAgent: true,
        homeownerName: "Sam Seller",
        homeownerEmail: "sam@example.com",
        homeownerPhone: "850-555-0199",
        smsConsentGranted: true,
      }),
    });
    assert.equal(submitRes.status, 200);
    const subJson = (await submitRes.json()) as { dealId: string; listingId: string };
    assert.ok(subJson.dealId);
    assert.ok(subJson.listingId);

    const dealRow = ctx.db.prepare(`SELECT lead_source, stage FROM deals WHERE id = ?`).get(subJson.dealId) as { lead_source: string; stage: string };
    assert.equal(dealRow.lead_source, "Cash Offer Decoder");
    assert.equal(dealRow.stage, "lead");

    const partyRow = ctx.db.prepare(`SELECT sms_consent_status FROM deal_parties WHERE deal_id = ?`).get(subJson.dealId) as { sms_consent_status: string };
    assert.equal(partyRow.sms_consent_status, "granted");

    const noConsentRes = await ctx.app.request(`/dealsteward/public/cash-offer/${settingsJson.link.code}/decode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyAddress: "500 Palafox St, Pensacola, FL",
        offerPrice: 280000,
        estimatedRetailPrice: 320000,
        submitToAgent: true,
        homeownerName: "NoText Seller",
        homeownerPhone: "850-555-0122",
        smsConsentGranted: false,
      }),
    });
    assert.equal(noConsentRes.status, 200);
    const noConsentJson = (await noConsentRes.json()) as { dealId: string };
    const partyNoConsent = ctx.db.prepare(`SELECT sms_consent_status FROM deal_parties WHERE deal_id = ?`).get(noConsentJson.dealId) as { sms_consent_status: string };
    assert.equal(partyNoConsent.sms_consent_status, "unknown");
  } finally {
    cleanup();
  }
});
