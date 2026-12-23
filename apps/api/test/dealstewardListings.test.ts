import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { hashPassword } from "../src/password";
import { defaultPermissions } from "../src/services/office";
import { id, run } from "../src/db";
import { auth, createContext } from "./helpers";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

async function signUp(ctx: ReturnType<typeof createContext>, email: string, companyName: string) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      companyName,
      ownerName: "Owner",
      email,
      password: "broker long password",
      phone: "(904) 555-0199",
      city: "Jacksonville",
      state: "FL",
      postalCode: "32202",
      timezone: "America/New_York",
      acceptTerms: true,
    }),
  });
  const data = (await response.json()) as { token: string; companyId: string };
  assert.equal(response.status, 201, JSON.stringify(data));
  return data;
}

test("Harbor listings cover every status, stay inside the brokerage, and Ask can cite them", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = await session(ctx, "maya");
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");

  const all = await ctx.app.request("/dealsteward/listings", { headers: auth(maya) });
  const body = await all.json() as { listings: { id: string; status: string; propertyAddress: string; daysOnMarket: number; sellerName: string; showingCount: number; dealId: string | null }[]; counts: Record<string, number> };
  assert.equal(all.status, 200, JSON.stringify(body));
  assert.equal(body.listings.some((row) => row.status === "coming_soon"), true);
  assert.equal(body.listings.some((row) => row.status === "active" && row.propertyAddress.includes("Oleander")), true);
  assert.equal(body.listings.some((row) => row.status === "pending"), true);
  assert.equal(body.listings.some((row) => row.status === "closed"), true);
  assert.equal(body.listings.some((row) => row.status === "expired"), true);
  const oleander = body.listings.find((row) => row.propertyAddress.includes("Oleander"));
  assert.ok(oleander);
  assert.equal(oleander.sellerName, "Patrice Lang");
  assert.equal(oleander.showingCount >= 2, true);
  assert.equal(oleander.dealId, "deal_ds_seller");
  assert.equal(oleander.daysOnMarket > 0, true);

  const active = await (await ctx.app.request("/dealsteward/listings?status=active", { headers: auth(maya) })).json() as { listings: { status: string }[] };
  assert.equal(active.listings.every((row) => row.status === "active"), true);

  const detail = await (await ctx.app.request(`/dealsteward/listings/${oleander.id}`, { headers: auth(maya) })).json() as { listing: { priceHistory: unknown[]; sellerUpdates: unknown[]; latestFeedback: { notes: string | null } | null } };
  assert.equal(detail.listing.priceHistory.length >= 2, true);
  assert.equal(detail.listing.sellerUpdates.length >= 1, true);
  assert.match(detail.listing.latestFeedback?.notes || "", /kitchen|lanai/i);

  const logged = await ctx.app.request(`/dealsteward/listings/${oleander.id}/seller-updates`, {
    method: "POST",
    headers: { ...auth(maya), "content-type": "application/json" },
    body: JSON.stringify({ body: "Told Patrice the open house is Saturday." }),
  });
  assert.equal(logged.status, 201, await logged.clone().text());

  const jordanList = await (await ctx.app.request("/dealsteward/listings", { headers: auth(jordan) })).json() as { listings: { propertyAddress: string }[] };
  assert.equal(jordanList.listings.some((row) => row.propertyAddress.includes("Oleander")), false);
  assert.equal(jordanList.listings.some((row) => row.propertyAddress.includes("Coming Soon")), true);
  const hidden = await ctx.app.request(`/dealsteward/listings/${oleander.id}`, { headers: auth(jordan) });
  assert.equal(hidden.status, 404);

  const priyaExpired = await (await ctx.app.request("/dealsteward/listings?status=expired", { headers: auth(priya) })).json() as { listings: { propertyAddress: string }[] };
  assert.equal(priyaExpired.listings.some((row) => row.propertyAddress.includes("Withdrawn")), true);

  const asked = await (await ctx.app.request("/dealsteward/ask", { method: "POST", headers: { ...auth(maya), "content-type": "application/json" }, body: JSON.stringify({ question: "What's the list price on Oleander?" }) })).json() as { answer: string; citations: { href: string }[]; known: boolean };
  assert.equal(asked.known, true);
  assert.match(asked.answer, /629,000|629000/);
  assert.equal(asked.citations.some((item) => item.href.startsWith("/listings/")), true);

  const how = await (await ctx.app.request("/dealsteward/ask", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ question: "How do I log a seller update?" }) })).json() as { answer: string; citations: { href: string }[] };
  assert.match(how.answer, /Listings/);
  assert.equal(how.citations.some((item) => item.href === "/listings"), true);

  const officeA = await signUp(ctx, "list-a@harbor.example", "Listing Realty A");
  const officeB = await signUp(ctx, "list-b@pine.example", "Listing Realty B");
  const created = await ctx.app.request("/dealsteward/listings", {
    method: "POST",
    headers: { ...auth(officeA.token), "content-type": "application/json" },
    body: JSON.stringify({ propertyAddress: "8 Isolation Listing Lane", sellerName: "Alex Seller", listPrice: 410000, status: "active" }),
  });
  const createdBody = await created.json() as { listing: { id: string; dealId: string } };
  assert.equal(created.status, 201, JSON.stringify(createdBody));
  const other = await ctx.app.request(`/dealsteward/listings/${createdBody.listing.id}`, { headers: auth(officeB.token) });
  assert.equal(other.status, 404);
  const otherList = await (await ctx.app.request("/dealsteward/listings", { headers: auth(officeB.token) })).json() as { listings: { propertyAddress: string }[] };
  assert.equal(otherList.listings.some((row) => row.propertyAddress.includes("Isolation")), false);
});

test("brokerage onboarding links stay in the company and the demo preview accepts a submission", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = await session(ctx, "maya");
  const jordan = await session(ctx, "jordan");

  const preview = await ctx.app.request("/dealsteward/onboarding/harbor-pine-onboarding-demo");
  const boot = await preview.json() as { demo: boolean; brokerageName: string };
  assert.equal(preview.status, 200, JSON.stringify(boot));
  assert.equal(boot.demo, true);
  assert.match(boot.brokerageName, /Harbor/);

  const submitted = await ctx.app.request("/dealsteward/onboarding/harbor-pine-onboarding-demo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "brokerage",
      brokerageName: "Harbor & Pine Realty",
      state: "FL",
      brokerageLicense: "BK123456",
      mlsBoard: "Northeast Florida MLS",
      managingBrokerName: "Maya Chen",
      managingBrokerEmail: "maya@harborpine-demo.example",
      agents: [{ name: "Jordan Hale", email: "jordan@harborpine-demo.example" }],
      leadSources: ["zillow", "google_ppc", "zapier_ghl"],
      esignPreference: "built_in",
      smsNotes: "Use the brokerage number after A2P.",
    }),
  });
  assert.equal(submitted.status, 201, await submitted.clone().text());

  const admin = await ctx.app.request("/dealsteward/onboarding-links", { headers: auth(maya) });
  const adminBody = await admin.json() as { demoPreviewPath: string; submissions: { brokerageName: string }[] };
  assert.equal(admin.status, 200, JSON.stringify(adminBody));
  assert.equal(adminBody.demoPreviewPath, "/onboarding/harbor-pine-onboarding-demo");
  assert.equal(adminBody.submissions.some((row) => row.brokerageName.includes("Harbor")), true);
  assert.equal((await ctx.app.request("/dealsteward/onboarding-links", { headers: auth(jordan) })).status, 403);

  const officeA = await signUp(ctx, "onboard-a@harbor.example", "Onboard Realty A");
  const officeB = await signUp(ctx, "onboard-b@pine.example", "Onboard Realty B");
  const created = await ctx.app.request("/dealsteward/onboarding-links", {
    method: "POST",
    headers: { ...auth(officeA.token), "content-type": "application/json" },
    body: JSON.stringify({ label: "A intake" }),
  });
  const link = await created.json() as { path: string; token: string };
  assert.equal(created.status, 201, JSON.stringify(link));
  const token = link.path.split("/onboarding/")[1]!;
  const filled = await ctx.app.request(`/dealsteward/onboarding/${token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ brokerageName: "Onboard Realty A", state: "FL", esignPreference: "docusign" }),
  });
  assert.equal(filled.status, 201, await filled.clone().text());
  const again = await ctx.app.request(`/dealsteward/onboarding/${token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ brokerageName: "Onboard Realty A again" }),
  });
  assert.equal(again.status, 409);
  const bList = await (await ctx.app.request("/dealsteward/onboarding-links", { headers: auth(officeB.token) })).json() as { submissions: { brokerageName: string }[]; links: { label: string }[] };
  assert.equal(bList.submissions.some((row) => row.brokerageName.includes("Onboard Realty A")), false);
  assert.equal(bList.links.some((row) => row.label === "A intake"), false);

  const office = ctx.db.prepare(`SELECT default_office_id AS id FROM companies WHERE id = ?`).get(officeA.companyId) as { id: string };
  const agentId = id("usr");
  run(
    ctx.db,
    `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
     VALUES (?, ?, ?, 'Alex Agent', 'agent-onboard-a@harbor.example', NULL, 'crew_lead', ?, 1, 0, 'Test', ?, ?)`,
    agentId,
    officeA.companyId,
    office.id,
    hashPassword("broker long password"),
    new Date().toISOString(),
    JSON.stringify(defaultPermissions("crew_lead")),
  );
  const agentLogin = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "agent-onboard-a@harbor.example", password: "broker long password" }) });
  const agentToken = ((await agentLogin.json()) as { token: string }).token;
  assert.equal((await ctx.app.request("/dealsteward/onboarding-links", { headers: auth(agentToken) })).status, 403);
});
