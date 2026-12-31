import type { Hono } from "hono";
import type { AppDeps, SessionUser } from "../../services/types";
import { assertSellerModulesEnabled, checkPublicRateLimit, isSellerModulesEnabled } from "./shared";
import {
  decodePublicCashOffer,
  getCashOfferAgentSettings,
  getPublicCashOfferBranding,
  saveCashOfferAgentSettings,
} from "./cashOffer";
import {
  convertPortalAlertToLead,
  enrollHomeownerPortal,
  getPublicHomeownerPortal,
  listHomeownerPortals,
  optOutPublicHomeownerPortal,
  recordPublicPortalSignal,
  updateHomeownerPortalSnapshot,
} from "./homeownerPortal";
import {
  addInheritedFamilyNote,
  createPublicInheritedWorkspace,
  getInheritedHomeAgentSettings,
  getPublicInheritedHomeBranding,
  getPublicInheritedWorkspace,
  saveInheritedHomeAgentSettings,
  shareInheritedWorkspaceWithAgent,
  toggleInheritedChecklistItem,
} from "./inheritedHome";
import {
  getPrepPlannerAgentSettings,
  getPublicPrepPlannerBranding,
  savePrepPlannerAgentSettings,
  submitPublicPrepPlan,
} from "./prepPlanner";
import {
  addFarmSuppression,
  capturePublicFarmQrLead,
  createFarmArea,
  exportFarmDirectMailCsv,
  importFarmParcelsCsv,
  listFarmParcels,
  listFarmsDashboard,
} from "./farmDashboard";

function actor(c: { get: (key: string) => unknown }): SessionUser {
  return c.get("user") as SessionUser;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const parsed = await c.req.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    return {};
  } catch {
    return {};
  }
}

function ipFor(c: { req: { header: (name: string) => string | undefined } }): string {
  return (c.req.header("fly-client-ip") || c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for") || "local").split(",")[0].trim();
}

export function registerSellerModulesRoutes(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/seller-modules/status", (c) => c.json({ enabled: isSellerModulesEnabled() }));
  // Module 1: Cash Offer Decoder (agent)
  app.get("/dealsteward/seller-modules/cash-offer", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await getCashOfferAgentSettings(deps, actor(c)));
  });
  app.patch("/dealsteward/seller-modules/cash-offer/link", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await saveCashOfferAgentSettings(deps, actor(c), await readJson(c)));
  });

  // Module 2: Post-Closing Homeowner Portal (agent)
  app.get("/dealsteward/seller-modules/homeowner-portal", (c) => {
    assertSellerModulesEnabled();
    return c.json(listHomeownerPortals(deps, actor(c)));
  });
  app.post("/dealsteward/seller-modules/homeowner-portal/enroll", async (c) => {
    assertSellerModulesEnabled();
    return c.json(enrollHomeownerPortal(deps, actor(c), await readJson(c)), 201);
  });
  app.patch("/dealsteward/seller-modules/homeowner-portal/:id", async (c) => {
    assertSellerModulesEnabled();
    return c.json(updateHomeownerPortalSnapshot(deps, actor(c), c.req.param("id"), await readJson(c)));
  });
  app.post("/dealsteward/seller-modules/homeowner-portal/alerts/:alertId/convert", (c) => {
    assertSellerModulesEnabled();
    return c.json(convertPortalAlertToLead(deps, actor(c), c.req.param("alertId")), 201);
  });

  // Module 3: Inherited Home Navigator (agent)
  app.get("/dealsteward/seller-modules/inherited-home", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await getInheritedHomeAgentSettings(deps, actor(c)));
  });
  app.patch("/dealsteward/seller-modules/inherited-home/link", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await saveInheritedHomeAgentSettings(deps, actor(c), await readJson(c)));
  });

  // Module 4: Pre-Listing Prep Planner (agent)
  app.get("/dealsteward/seller-modules/prep-planner", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await getPrepPlannerAgentSettings(deps, actor(c)));
  });
  app.patch("/dealsteward/seller-modules/prep-planner/link", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await savePrepPlannerAgentSettings(deps, actor(c), await readJson(c)));
  });

  // Module 5: Farm & Expired-Listing Dashboard (agent)
  app.get("/dealsteward/seller-modules/farm", (c) => {
    assertSellerModulesEnabled();
    return c.json(listFarmsDashboard(deps, actor(c)));
  });
  app.post("/dealsteward/seller-modules/farm", async (c) => {
    assertSellerModulesEnabled();
    return c.json(createFarmArea(deps, actor(c), await readJson(c)), 201);
  });
  app.get("/dealsteward/seller-modules/farm/:farmId/parcels", (c) => {
    assertSellerModulesEnabled();
    return c.json(listFarmParcels(deps, actor(c), c.req.param("farmId")));
  });
  app.post("/dealsteward/seller-modules/farm/:farmId/import-csv", async (c) => {
    assertSellerModulesEnabled();
    return c.json(importFarmParcelsCsv(deps, actor(c), c.req.param("farmId"), await readJson(c)), 201);
  });
  app.post("/dealsteward/seller-modules/farm/suppressions", async (c) => {
    assertSellerModulesEnabled();
    return c.json(addFarmSuppression(deps, actor(c), await readJson(c)), 201);
  });
  app.post("/dealsteward/seller-modules/farm/:farmId/export-mail", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await exportFarmDirectMailCsv(deps, actor(c), c.req.param("farmId"), await readJson(c)));
  });
}

export function registerSellerModulesPublic(app: Hono, deps: AppDeps): void {
  // Module 1: Cash Offer Decoder (public)
  app.get("/dealsteward/public/cash-offer/:code", (c) => {
    assertSellerModulesEnabled();
    return c.json(getPublicCashOfferBranding(deps, c.req.param("code")));
  });
  app.post("/dealsteward/public/cash-offer/:code/decode", async (c) => {
    assertSellerModulesEnabled();
    return c.json(await decodePublicCashOffer(deps, c.req.param("code"), await readJson(c), ipFor(c)), 200);
  });

  // Module 2: Post-Closing Homeowner Portal (public token)
  app.get("/dealsteward/public/homeowner-portal/:token", (c) => {
    assertSellerModulesEnabled();
    return c.json(getPublicHomeownerPortal(deps, c.req.param("token"), ipFor(c)));
  });
  app.post("/dealsteward/public/homeowner-portal/:token/signal", async (c) => {
    assertSellerModulesEnabled();
    return c.json(recordPublicPortalSignal(deps, c.req.param("token"), await readJson(c), ipFor(c)), 201);
  });
  app.post("/dealsteward/public/homeowner-portal/:token/opt-out", (c) => {
    assertSellerModulesEnabled();
    return c.json(optOutPublicHomeownerPortal(deps, c.req.param("token"), ipFor(c)));
  });

  // Module 3: Inherited Home Navigator (public)
  app.get("/dealsteward/public/inherited-home/:code", (c) => {
    assertSellerModulesEnabled();
    return c.json(getPublicInheritedHomeBranding(deps, c.req.param("code")));
  });
  app.post("/dealsteward/public/inherited-home/:code/workspaces", async (c) => {
    assertSellerModulesEnabled();
    return c.json(createPublicInheritedWorkspace(deps, c.req.param("code"), await readJson(c), ipFor(c)), 201);
  });
  app.get("/dealsteward/public/inherited-home/workspace/:token", (c) => {
    assertSellerModulesEnabled();
    checkPublicRateLimit(`inherited_ws:${ipFor(c)}`);
    return c.json(getPublicInheritedWorkspace(deps, c.req.param("token")));
  });
  app.patch("/dealsteward/public/inherited-home/workspace/:token/items/:itemId", async (c) => {
    assertSellerModulesEnabled();
    return c.json(toggleInheritedChecklistItem(deps, c.req.param("token"), c.req.param("itemId"), await readJson(c)));
  });
  app.post("/dealsteward/public/inherited-home/workspace/:token/notes", async (c) => {
    assertSellerModulesEnabled();
    return c.json(addInheritedFamilyNote(deps, c.req.param("token"), await readJson(c)), 201);
  });
  app.post("/dealsteward/public/inherited-home/workspace/:token/share-with-agent", async (c) => {
    assertSellerModulesEnabled();
    return c.json(shareInheritedWorkspaceWithAgent(deps, c.req.param("token"), await readJson(c), ipFor(c)));
  });

  // Module 4: Pre-Listing Prep Planner (public)
  app.get("/dealsteward/public/prep-planner/:code", (c) => {
    assertSellerModulesEnabled();
    return c.json(getPublicPrepPlannerBranding(deps, c.req.param("code")));
  });
  app.post("/dealsteward/public/prep-planner/:code/plan", async (c) => {
    assertSellerModulesEnabled();
    return c.json(submitPublicPrepPlan(deps, c.req.param("code"), await readJson(c), ipFor(c)));
  });

  // Module 5: Farm QR Direct-Mail Lead Capture (public)
  app.post("/dealsteward/public/farm-qr/:farmId/lead", async (c) => {
    assertSellerModulesEnabled();
    return c.json(capturePublicFarmQrLead(deps, c.req.param("farmId"), await readJson(c), ipFor(c)), 201);
  });
}
