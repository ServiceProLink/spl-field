import { BYO_LICENSE_ATTESTATION, DEAL_SIDES, DEAL_STAGES, DEADLINE_TYPES, DEALSTEWARD_ROLE_GUIDE, PARTY_ROLES, canOpenBrokerOversight, realtorRoleFor } from "@serviceprolink/shared";
import { brokerageZone, todayKey } from "./clock";
import { DEALSTEWARD_DEMO_PERSONAS, isDealStewardDemoCompany } from "./demo";
import type { Hono } from "hono";
import { ApiError } from "../services/errors";
import { aiProviderStatus } from "../services/ai/provider";
import { isPlatformAdmin } from "../services/platform";
import type { AppDeps, SessionUser } from "../services/types";
import { getPerson, homeFeed, listInbox, listPeople, saveDraft } from "./commsHub";
import { registerDealStewardPhaseRoutes } from "./phaseRoutes";
import { registerDealStewardTeamChat } from "./teamChat";
import { registerSellerReadinessRoutes } from "./sellerReadinessRoutes";
import { registerMilitaryMoveRoutes } from "./militaryMoveRoutes";
import { registerSellerModulesRoutes } from "./sellerModules/routes";
import { registerPwaRoutes } from "./pwaRoutes";
import { addListingPrice, addSellerUpdate, createListing, ensureListingForDeal, getListing, listListings, updateListing } from "./listings";
import { createOnboardingLink, getOnboardingSubmission, listOnboardingLinks, revokeOnboardingLink } from "./onboarding";
import { quickAdd } from "./quickAdd";
import { assignVendor, createVendor, listVendors, updateVendor, vendorsForDeal } from "./vendors";
import {
  addComplianceDoc,
  addListingPhotos,
  addParty,
  approveContract,
  approveDealMessage,
  approveListingPack,
  attestTemplate,
  createContractDraft,
  createDeal,
  createListingPack,
  createMlsPlaceholder,
  discardDraft,
  updateDraft,
  draftDealReply,
  exportListingPack,
  generateContractPdf,
  generateListingPack,
  getDeal,
  getSettings,
  listDeals,
  listMlsConnections,
  listTeam,
  listTemplates,
  listThreads,
  readComplianceFile,
  readContractPdf,
  readTemplateFile,
  recordConsent,
  releaseQueuedMessages,
  saveDealNote,
  sendDealMessage,
  setChecklist,
  updateContractDraft,
  updateDeal,
  updateSettings,
  uploadTemplate,
} from "./service";

function actor(c: { get: (key: string) => unknown }): SessionUser {
  return c.get("user") as SessionUser;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "BAD_JSON", "JSON object required.");
  return body as Record<string, unknown>;
}

function pdf(c: { body: (data: Uint8Array, status: 200, headers: Record<string, string>) => Response }, file: { bytes: Buffer; filename: string }) {
  return c.body(new Uint8Array(file.bytes), 200, {
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/g, "-")}"`,
    "Cache-Control": "private, no-store",
  });
}

export function registerDealStewardRoutes(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/bootstrap", (c) => {
    const user = actor(c);
    const ai = aiProviderStatus();
    const timeZone = brokerageZone(deps.db, user.companyId, user.id);
    return c.json({
      timeZone,
      today: todayKey(deps.now(), timeZone),
      product: "DealSteward",
      stages: DEAL_STAGES,
      sides: DEAL_SIDES,
      partyRoles: PARTY_ROLES,
      deadlineTypes: DEADLINE_TYPES,
      licenseAttestation: BYO_LICENSE_ATTESTATION,
      viewer: {
        ...realtorRoleFor(user.role),
        name: user.name,
        email: user.email,
        oversight: canOpenBrokerOversight(user.role, isPlatformAdmin(deps.db, user.id)),
        demo: isDealStewardDemoCompany(user.companyId),
      },
      demoPersonas: isDealStewardDemoCompany(user.companyId)
        ? DEALSTEWARD_DEMO_PERSONAS.map((persona) => ({ key: persona.key, name: persona.name, title: persona.title, email: persona.email }))
        : [],
      roles: DEALSTEWARD_ROLE_GUIDE,
      smsWindow: {
        startHour: 8,
        endHour: 20,
        timeZoneBasis: "recipient local time, using the brokerage texting timezone",
        rule: "Automated texts wait until 8:00 AM and stop at 8:00 PM in the recipient's local timezone.",
      },
      mlsSync: "unavailable",
      ai: { provider: ai.provider, live: ai.live, model: ai.model },
    });
  });

  app.get("/dealsteward/home", (c) => c.json(homeFeed(deps, actor(c))));
  app.get("/dealsteward/people", (c) => c.json(listPeople(deps, actor(c))));
  app.get("/dealsteward/people/:id", (c) => c.json(getPerson(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/inbox", (c) => c.json(listInbox(deps, actor(c))));
  app.post("/dealsteward/quick-add", async (c) => c.json(await quickAdd(deps, actor(c), await readJson(c)), 201));
  app.post("/dealsteward/messages/drafts", async (c) => c.json(saveDraft(deps, actor(c), await readJson(c)), 201));
  app.post("/dealsteward/notes", async (c) => {
    const body = await readJson(c);
    return c.json(saveDealNote(deps, actor(c), String(body.partyId ?? ""), String(body.body ?? "")), 201);
  });

  app.get("/dealsteward/vendors", (c) => c.json(listVendors(deps, actor(c))));
  app.post("/dealsteward/vendors", async (c) => c.json(createVendor(deps, actor(c), await readJson(c)), 201));
  app.patch("/dealsteward/vendors/:id", async (c) => c.json(updateVendor(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.get("/dealsteward/listings", (c) => c.json(listListings(deps, actor(c), c.req.query("status"))));
  app.post("/dealsteward/listings", async (c) => c.json(createListing(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/listings/:id", (c) => c.json(getListing(deps, actor(c), c.req.param("id"))));
  app.patch("/dealsteward/listings/:id", async (c) => c.json(updateListing(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/listings/:id/price", async (c) => c.json(addListingPrice(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/listings/:id/seller-updates", async (c) => c.json(addSellerUpdate(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.get("/dealsteward/onboarding-links", (c) => c.json(listOnboardingLinks(deps, actor(c))));
  app.post("/dealsteward/onboarding-links", async (c) => c.json(createOnboardingLink(deps, actor(c), await readJson(c)), 201));
  app.post("/dealsteward/onboarding-links/:id/revoke", (c) => c.json(revokeOnboardingLink(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/onboarding-submissions/:id", (c) => c.json(getOnboardingSubmission(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/deals", (c) => c.json(listDeals(deps, actor(c))));
  app.post("/dealsteward/deals/:id/vendors/:vendorId", (c) => c.json(assignVendor(deps, actor(c), c.req.param("id"), c.req.param("vendorId"))));
  app.get("/dealsteward/deals/:id/vendors", (c) => c.json({ vendors: vendorsForDeal(deps.db, actor(c), c.req.param("id")) }));
  app.post("/dealsteward/deals", async (c) => {
    const created = await createDeal(deps, actor(c), await readJson(c));
    ensureListingForDeal(deps, actor(c), created.deal.id);
    return c.json(created, 201);
  });
  app.get("/dealsteward/deals/:id", (c) => c.json(getDeal(deps, actor(c), c.req.param("id"))));
  app.patch("/dealsteward/deals/:id", async (c) => c.json(updateDeal(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/checklist/:itemId", async (c) => {
    const body = await readJson(c);
    return c.json(setChecklist(deps, actor(c), c.req.param("id"), c.req.param("itemId"), body.done === true));
  });
  app.post("/dealsteward/deals/:id/parties", async (c) => c.json({ party: addParty(deps, actor(c), c.req.param("id"), await readJson(c)) }, 201));
  app.post("/dealsteward/parties/:id/consent", async (c) => c.json({ party: recordConsent(deps, actor(c), c.req.param("id"), await readJson(c)) }));

  app.get("/dealsteward/templates", (c) => c.json(listTemplates(deps, actor(c))));
  app.post("/dealsteward/templates", async (c) => c.json({ template: uploadTemplate(deps, actor(c), await readJson(c)) }, 201));
  app.post("/dealsteward/templates/:id/attest", async (c) => c.json({ template: attestTemplate(deps, actor(c), c.req.param("id"), await readJson(c)) }));
  app.get("/dealsteward/templates/:id/file", (c) => pdf(c, readTemplateFile(deps, actor(c), c.req.param("id"))));

  app.post("/dealsteward/deals/:id/contracts", async (c) => c.json({ contract: await createContractDraft(deps, actor(c), c.req.param("id"), await readJson(c)) }, 201));
  app.patch("/dealsteward/contracts/:id", async (c) => c.json({ contract: updateContractDraft(deps, actor(c), c.req.param("id"), await readJson(c)) }));
  app.post("/dealsteward/contracts/:id/approve", async (c) => c.json({ contract: approveContract(deps, actor(c), c.req.param("id"), await readJson(c)) }));
  app.post("/dealsteward/contracts/:id/pdf", (c) => c.json({ contract: generateContractPdf(deps, actor(c), c.req.param("id")) }));
  app.get("/dealsteward/contracts/:id/pdf", (c) => pdf(c, readContractPdf(deps, actor(c), c.req.param("id"))));

  app.post("/dealsteward/deals/:id/listing-packs", async (c) => c.json({ pack: createListingPack(deps, actor(c), c.req.param("id"), await readJson(c)) }, 201));
  app.post("/dealsteward/listing-packs/:id/photos", async (c) => c.json({ pack: addListingPhotos(deps, actor(c), c.req.param("id"), await readJson(c)) }));
  app.post("/dealsteward/listing-packs/:id/generate", async (c) => c.json({ pack: await generateListingPack(deps, actor(c), c.req.param("id")) }));
  app.post("/dealsteward/listing-packs/:id/approve", async (c) => c.json({ pack: approveListingPack(deps, actor(c), c.req.param("id"), await readJson(c)) }));
  app.post("/dealsteward/listing-packs/:id/export", (c) => c.json(exportListingPack(deps, actor(c), c.req.param("id"))));

  app.get("/dealsteward/deals/:id/threads", (c) => c.json(listThreads(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/messages", async (c) => c.json(await sendDealMessage(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/drafts", async (c) => c.json(await draftDealReply(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.post("/dealsteward/messages/release-queued", async (c) => c.json(await releaseQueuedMessages(deps, actor(c))));
  app.post("/dealsteward/messages/:id/approve", async (c) => c.json(await approveDealMessage(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.patch("/dealsteward/messages/:id", async (c) => c.json(updateDraft(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/messages/:id/discard", (c) => c.json(discardDraft(deps, actor(c), c.req.param("id"))));

  app.get("/dealsteward/settings", (c) => c.json(getSettings(deps, actor(c))));
  app.patch("/dealsteward/settings", async (c) => c.json(updateSettings(deps, actor(c), await readJson(c))));
  app.post("/dealsteward/settings/compliance-docs", async (c) => c.json(addComplianceDoc(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/compliance/:id/file", (c) => pdf(c, readComplianceFile(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/team", (c) => c.json(listTeam(deps, actor(c))));
  app.get("/dealsteward/mls-connections", (c) => c.json(listMlsConnections(deps, actor(c))));
  app.post("/dealsteward/mls-connections", async (c) => c.json(createMlsPlaceholder(deps, actor(c), await readJson(c)), 201));
  app.post("/dealsteward/mls-connections/:id/sync", () => {
    throw new ApiError(404, "MLS_SYNC_UNAVAILABLE", "Live MLS board sync is not part of this release.");
  });

  registerDealStewardPhaseRoutes(app, deps);
  registerDealStewardTeamChat(app, deps);
  registerSellerReadinessRoutes(app, deps);
  registerMilitaryMoveRoutes(app, deps);
  registerSellerModulesRoutes(app, deps);
  registerPwaRoutes(app, deps);
}
