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


test("Module 2 (Post-Closing Homeowner Portal): enforces opt-in, logs sell signals, converts to lead, and honors opt-out", async () => {
  const { ctx, headers, cleanup } = await setup(true);
  try {
    // 1. Enrollment rejected without opt-in
    const badRes = await ctx.app.request("/dealsteward/seller-modules/homeowner-portal/enroll", {
      method: "POST",
      headers,
      body: JSON.stringify({
        homeownerName: "Pat PastClient",
        propertyAddress: "88 Gulf Breeze Pkwy, Gulf Breeze, FL 32561",
        emailOptIn: false,
        smsOptIn: false,
      }),
    });
    assert.equal(badRes.status, 400);

    // 2. Enroll with explicit email opt-in
    const enrollRes = await ctx.app.request("/dealsteward/seller-modules/homeowner-portal/enroll", {
      method: "POST",
      headers,
      body: JSON.stringify({
        homeownerName: "Pat PastClient",
        homeownerEmail: "pat@example.com",
        homeownerPhone: "850-555-0144",
        propertyAddress: "88 Gulf Breeze Pkwy, Gulf Breeze, FL 32561",
        purchasePrice: 360000,
        estimatedValueLow: 410000,
        estimatedValueHigh: 440000,
        estimatedMortgageBalance: 270000,
        emailOptIn: true,
        smsOptIn: false,
        consentSource: "Closing table opt-in form",
      }),
    });
    assert.equal(enrollRes.status, 201);
    const enrollJson = (await enrollRes.json()) as {
      enrollment: { id: string; estimatedEquityLow: number; estimatedEquityHigh: number };
      portalToken: string;
    };
    assert.equal(enrollJson.enrollment.estimatedEquityLow, 140000);
    assert.equal(enrollJson.enrollment.estimatedEquityHigh, 170000);

    // 3. Public portal opens and returns cited Florida reminders + estimate disclaimer
    const openRes = await ctx.app.request(`/dealsteward/public/homeowner-portal/${enrollJson.portalToken}`);
    assert.equal(openRes.status, 200);
    const openJson = (await openRes.json()) as { reminders: { sourceUrl: string }[]; disclaimers: string[] };
    assert.ok(openJson.reminders.some((r) => r.sourceUrl.includes("floridarevenue.com")));
    assert.ok(openJson.disclaimers.some((d) => d.includes("not an appraisal")));

    // 4. Homeowner clicks "Thinking of selling" -> creates alert
    const sigRes = await ctx.app.request(`/dealsteward/public/homeowner-portal/${enrollJson.portalToken}/signal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signalType: "thinking_of_selling", note: "Thinking about downsizing in spring" }),
    });
    assert.equal(sigRes.status, 201);
    const sigJson = (await sigRes.json()) as { alertId: string };
    assert.ok(sigJson.alertId);

    // 5. Agent converts alert to seller lead -> tagged Homeowner Portal, SMS consent stays unknown (since smsOptIn was false)
    const convRes = await ctx.app.request(`/dealsteward/seller-modules/homeowner-portal/alerts/${sigJson.alertId}/convert`, {
      method: "POST",
      headers,
    });
    assert.equal(convRes.status, 201);
    const convJson = (await convRes.json()) as { dealId: string; listingId: string };
    const dealRow = ctx.db.prepare(`SELECT lead_source FROM deals WHERE id = ?`).get(convJson.dealId) as { lead_source: string };
    assert.equal(dealRow.lead_source, "Homeowner Portal");
    const partyRow = ctx.db.prepare(`SELECT sms_consent_status FROM deal_parties WHERE deal_id = ?`).get(convJson.dealId) as { sms_consent_status: string };
    assert.equal(partyRow.sms_consent_status, "unknown");

    // 6. Homeowner opts out -> further signals blocked
    const optOutRes = await ctx.app.request(`/dealsteward/public/homeowner-portal/${enrollJson.portalToken}/opt-out`, { method: "POST" });
    assert.equal(optOutRes.status, 200);
    const blockedSig = await ctx.app.request(`/dealsteward/public/homeowner-portal/${enrollJson.portalToken}/signal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signalType: "valuation_check" }),
    });
    assert.equal(blockedSig.status, 400);
  } finally {
    cleanup();
  }
});


test("Module 3 (Inherited Home Navigator): private family workspace stays private until shared, cites Florida sources, and tags lead", async () => {
  const { ctx, headers, cleanup } = await setup(true);
  try {
    const settings = await ctx.app.request("/dealsteward/seller-modules/inherited-home", { headers });
    assert.equal(settings.status, 200);
    const { link } = (await settings.json()) as { link: { code: string } };

    const createWs = await ctx.app.request(`/dealsteward/public/inherited-home/${link.code}/workspaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyAddress: "704 N 12th Ave, Pensacola, FL", county: "Escambia", familyLabel: "Miller Family" }),
    });
    assert.equal(createWs.status, 201);
    const wsJson = (await createWs.json()) as {
      workspaceToken: string;
      items: { id: string; sourceUrl: string }[];
      disclaimers: string[];
    };
    assert.ok(wsJson.workspaceToken);
    assert.ok(wsJson.items.some((i) => i.sourceUrl.includes("leg.state.fl.us")));
    assert.ok(wsJson.disclaimers.some((d) => d.includes("NOT legal, probate")));

    // Private workspace is NOT visible to agent yet
    const beforeShare = await ctx.app.request("/dealsteward/seller-modules/inherited-home", { headers });
    const beforeJson = (await beforeShare.json()) as { sharedWorkspaces: unknown[] };
    assert.equal(beforeJson.sharedWorkspaces.length, 0);

    // Family checks off an item and adds a shared note/vote
    const toggleRes = await ctx.app.request(
      `/dealsteward/public/inherited-home/workspace/${wsJson.workspaceToken}/items/${wsJson.items[0].id}`,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ done: true, doneBy: "Sister Jane" }) },
    );
    assert.equal(toggleRes.status, 200);

    const noteRes = await ctx.app.request(`/dealsteward/public/inherited-home/workspace/${wsJson.workspaceToken}/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authorName: "Brother Mark", optionVote: "prep_and_list", body: "Let's clean out and list." }),
    });
    assert.equal(noteRes.status, 201);

    // Family explicitly shares with agent -> creates lead tagged Inherited Home Navigator
    const shareRes = await ctx.app.request(`/dealsteward/public/inherited-home/workspace/${wsJson.workspaceToken}/share-with-agent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contactName: "Jane Miller", contactEmail: "jane@example.com", contactPhone: "850-555-0177", smsConsentGranted: true }),
    });
    assert.equal(shareRes.status, 200);
    const shareJson = (await shareRes.json()) as { dealId: string; listingId: string };
    const dealRow = ctx.db.prepare(`SELECT lead_source FROM deals WHERE id = ?`).get(shareJson.dealId) as { lead_source: string };
    assert.equal(dealRow.lead_source, "Inherited Home Navigator");

    const afterShare = await ctx.app.request("/dealsteward/seller-modules/inherited-home", { headers });
    const afterJson = (await afterShare.json()) as { sharedWorkspaces: unknown[] };
    assert.equal(afterJson.sharedWorkspaces.length, 1);
  } finally {
    cleanup();
  }
});


test("Module 4 (Pre-Listing Prep Planner): enforces Michael Menke ownership disclosure and Fortress/ArmorCoat copy guardrails", async () => {
  const { ctx, headers, cleanup } = await setup(true);
  try {
    const settings = await ctx.app.request("/dealsteward/seller-modules/prep-planner", { headers });
    assert.equal(settings.status, 200);
    const { link } = (await settings.json()) as { link: { code: string } };

    // 1. Concrete floor flagged -> returns mandatory ownership disclosure, never mentions terrazzo/franchise/filling expansion joints
    const previewRes = await ctx.app.request(`/dealsteward/public/prep-planner/${link.code}/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyAddress: "210 Scenic Hwy, Pensacola, FL",
        survey: { roof: "aging", garage_concrete_floor: "cracked_stained", interior_paint: "dated" },
        submitToAgent: false,
      }),
    });
    assert.equal(previewRes.status, 200);
    const previewJson = (await previewRes.json()) as {
      includesConcreteCoating: boolean;
      affiliatedDisclosure: string;
      items: { guidance: string }[];
    };
    assert.equal(previewJson.includesConcreteCoating, true);
    assert.ok(previewJson.affiliatedDisclosure.includes("Michael Menke"));
    assert.ok(previewJson.affiliatedDisclosure.includes("Fortress Floor Coatings of NWFL"));
    assert.ok(previewJson.affiliatedDisclosure.includes("ArmorCoat Concrete Solutions"));
    assert.ok(previewJson.affiliatedDisclosure.includes("NEVER required"));
    assert.ok(!/terrazzo/i.test(previewJson.affiliatedDisclosure));
    assert.ok(!/franchise opportunit/i.test(previewJson.affiliatedDisclosure));
    assert.ok(previewJson.affiliatedDisclosure.includes("expansion joints and control joints are never filled"));

    // 2. Routing to affiliated coatings WITHOUT disclosure acknowledgment is rejected (400)
    const unackRes = await ctx.app.request(`/dealsteward/public/prep-planner/${link.code}/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyAddress: "210 Scenic Hwy, Pensacola, FL",
        survey: { garage_concrete_floor: "needs_coating" },
        quoteCategories: ["garage_concrete_floor"],
        routeToAffiliatedCoatings: true,
        affiliatedDisclosureAck: false,
        submitToAgent: true,
        homeownerName: "Alex Owner",
        homeownerEmail: "alex@example.com",
      }),
    });
    assert.equal(unackRes.status, 400);

    // 3. With disclosure acknowledgment -> succeeds and tags lead Pre-Listing Prep Planner
    const okRes = await ctx.app.request(`/dealsteward/public/prep-planner/${link.code}/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyAddress: "210 Scenic Hwy, Pensacola, FL",
        survey: { roof: "repair_needed", garage_concrete_floor: "needs_coating" },
        quoteCategories: ["roof", "garage_concrete_floor"],
        routeToAffiliatedCoatings: true,
        affiliatedDisclosureAck: true,
        submitToAgent: true,
        homeownerName: "Alex Owner",
        homeownerEmail: "alex@example.com",
        homeownerPhone: "850-555-0188",
        smsConsentGranted: true,
      }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as { dealId: string; listingId: string };
    const dealRow = ctx.db.prepare(`SELECT lead_source FROM deals WHERE id = ?`).get(okJson.dealId) as { lead_source: string };
    assert.equal(dealRow.lead_source, "Pre-Listing Prep Planner");
  } finally {
    cleanup();
  }
});


test("Module 5 (Farm & Expired-Listing Dashboard): imports free public CSV, scores transparently, suppresses DNM, exports QR mail, and captures QR lead", async () => {
  const { ctx, headers, cleanup } = await setup(true);
  try {
    // 1. Dashboard shows free public FL DOR sources & disconnected paid stubs
    const dashRes = await ctx.app.request("/dealsteward/seller-modules/farm", { headers });
    assert.equal(dashRes.status, 200);
    const dashJson = (await dashRes.json()) as {
      freePublicSources: { url: string }[];
      pluggableProviders: { status: string; paidDataPurchased: boolean }[];
    };
    assert.ok(dashJson.freePublicSources.some((s) => s.url.includes("floridarevenue.com")));
    assert.ok(dashJson.pluggableProviders.every((p) => p.status === "stub_not_connected" && p.paidDataPurchased === false));

    // 2. Create farm
    const farmRes = await ctx.app.request("/dealsteward/seller-modules/farm", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "East Hill Farm", county: "Escambia", zipCodes: "32503" }),
    });
    assert.equal(farmRes.status, 201);
    const { id: farmId } = (await farmRes.json()) as { id: string };

    // 3. Import free public parcel CSV (2 rows: 1 absentee expired, 1 owner-occupied suppressed)
    const csvText = [
      "parcel_id,property_address,owner_name,mailing_address,assessed_value,years_owned,listing_status",
      "ESC-001,1010 E Strong St Pensacola FL,Morgan Owner,PO Box 555 Atlanta GA,420000,18,expired",
      "ESC-002,2020 E Blount St Pensacola FL,DoNotMail Owner,2020 E Blount St Pensacola FL,380000,10,off_market",
    ].join("\n");
    const impRes = await ctx.app.request(`/dealsteward/seller-modules/farm/${farmId}/import-csv`, {
      method: "POST",
      headers,
      body: JSON.stringify({ csvText }),
    });
    assert.equal(impRes.status, 201);
    const impJson = (await impRes.json()) as { imported: number };
    assert.equal(impJson.imported, 2);

    // 4. Verify transparent Fair Housing-safe score breakdown
    const parcelsRes = await ctx.app.request(`/dealsteward/seller-modules/farm/${farmId}/parcels`, { headers });
    const parcelsJson = (await parcelsRes.json()) as { parcels: { parcelId: string; score: number; scoreBreakdown: { factor: string }[] }[] };
    assert.equal(parcelsJson.parcels[0].parcelId, "ESC-001");
    assert.equal(parcelsJson.parcels[0].score, 90); // 30 (18 yrs) + 25 (absentee) + 35 (expired)
    assert.equal(parcelsJson.parcels[0].scoreBreakdown.length, 3);

    // 5. Add internal suppression for ESC-002 and export direct-mail CSV + QR
    const suppRes = await ctx.app.request("/dealsteward/seller-modules/farm/suppressions", {
      method: "POST",
      headers,
      body: JSON.stringify({ matchValue: "ESC-002", reason: "Owner requested Do Not Mail" }),
    });
    assert.equal(suppRes.status, 201);

    const exportRes = await ctx.app.request(`/dealsteward/seller-modules/farm/${farmId}/export-mail`, {
      method: "POST",
      headers,
      body: JSON.stringify({ minScore: 0, unitCost: 0.9 }),
    });
    assert.equal(exportRes.status, 200);
    const exportJson = (await exportRes.json()) as { recipientCount: number; suppressedCount: number; csv: string; sampleQrSvg: string };
    assert.equal(exportJson.recipientCount, 1);
    assert.equal(exportJson.suppressedCount, 1);
    assert.ok(exportJson.csv.includes("ESC-001"));
    assert.ok(!exportJson.csv.includes("ESC-002"));
    assert.ok(exportJson.sampleQrSvg.includes("<svg"));

    // 6. Inbound QR scan captures lead tagged Farm & Expired Dashboard
    const qrLead = await ctx.app.request(`/dealsteward/public/farm-qr/${farmId}/lead`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyAddress: "1010 E Strong St, Pensacola, FL",
        homeownerName: "Morgan Owner",
        homeownerEmail: "morgan@example.com",
        parcelId: "ESC-001",
      }),
    });
    assert.equal(qrLead.status, 201);
    const qrLeadJson = (await qrLead.json()) as { dealId: string };
    const dealRow = ctx.db.prepare(`SELECT lead_source FROM deals WHERE id = ?`).get(qrLeadJson.dealId) as { lead_source: string };
    assert.equal(dealRow.lead_source, "Farm & Expired Dashboard");
  } finally {
    cleanup();
  }
});


test("Claude Code review fixes: parseMoney first currency, representedByAgent skips draft listing, portal opt-out propagates to deal_parties, CSV formula injection escaped, brand copy checked on link edit", async () => {
  const { ctx, headers, cleanup } = await setup(true);
  try {
    // 1. Brand copy guardrail rejects "terrazzo" or "our franchise" in agent link headline
    const badBrand = await ctx.app.request("/dealsteward/seller-modules/prep-planner/link", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ headline: "Get a terrazzo-style floor from our franchise" }),
    });
    assert.equal(badBrand.status, 400);

    // 2. Cash offer parseMoney ignores trailing numbers ("$310,000 due in 30 days") & representedByAgent="yes" creates NO draft listing
    const coSet = await ctx.app.request("/dealsteward/seller-modules/cash-offer", { headers });
    const { link } = (await coSet.json()) as { link: { code: string } };
    const repRes = await ctx.app.request(`/dealsteward/public/cash-offer/${link.code}/decode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        offerText: "Property: 100 Bay St, Pensacola, FL\nPurchase price: $310,000 due in 30 days",
        estimatedRetailPrice: 350000,
        representedByAgent: "yes",
        submitToAgent: true,
        homeownerName: "Rep Seller",
        homeownerEmail: "rep@example.com",
      }),
    });
    assert.equal(repRes.status, 200);
    const repJson = (await repRes.json()) as { offer: { offerPrice: number }; dealId: string; listingId: string | null };
    assert.equal(repJson.offer.offerPrice, 310000);
    assert.ok(repJson.dealId);
    assert.equal(repJson.listingId, null);

    // 3. Portal opt-out propagates to converted deal_parties + double conversion returns 409
    const enr = await ctx.app.request("/dealsteward/seller-modules/homeowner-portal/enroll", {
      method: "POST",
      headers,
      body: JSON.stringify({
        homeownerName: "Opt Out Test",
        homeownerPhone: "850-555-0133",
        propertyAddress: "55 Bay St, Pensacola, FL",
        emailOptIn: true,
        smsOptIn: true,
      }),
    });
    const { portalToken } = (await enr.json()) as { portalToken: string };
    const sig = await ctx.app.request(`/dealsteward/public/homeowner-portal/${portalToken}/signal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signalType: "thinking_of_selling" }),
    });
    const { alertId } = (await sig.json()) as { alertId: string };
    const c1 = await ctx.app.request(`/dealsteward/seller-modules/homeowner-portal/alerts/${alertId}/convert`, { method: "POST", headers });
    assert.equal(c1.status, 201);
    const { dealId } = (await c1.json()) as { dealId: string };
    const c2 = await ctx.app.request(`/dealsteward/seller-modules/homeowner-portal/alerts/${alertId}/convert`, { method: "POST", headers });
    assert.equal(c2.status, 409);

    await ctx.app.request(`/dealsteward/public/homeowner-portal/${portalToken}/opt-out`, { method: "POST" });
    const partyAfter = ctx.db.prepare(`SELECT sms_consent_status FROM deal_parties WHERE deal_id = ?`).get(dealId) as { sms_consent_status: string };
    assert.equal(partyAfter.sms_consent_status, "opted_out");

    // 4. Farm CSV export escapes formula injection (=CMD)
    const fRes = await ctx.app.request("/dealsteward/seller-modules/farm", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Formula Test", county: "Escambia" }),
    });
    const { id: farmId } = (await fRes.json()) as { id: string };
    await ctx.app.request(`/dealsteward/seller-modules/farm/${farmId}/import-csv`, {
      method: "POST",
      headers,
      body: JSON.stringify({ csvText: "parcel_id,property_address,owner_name,assessed_value\nF-1,10 Oak St,=HYPERLINK(\"bad\"),\"$420,000\"" }),
    });
    const exp = await ctx.app.request(`/dealsteward/seller-modules/farm/${farmId}/export-mail`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    const expJson = (await exp.json()) as { csv: string };
    assert.ok(expJson.csv.includes("'=HYPERLINK"));
  } finally {
    cleanup();
  }
});
