import type { Hono } from "hono";
import type { AppDeps, SessionUser } from "../../services/types";
import { assertSellerModulesEnabled } from "./shared";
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
  return (c.req.header("x-forwarded-for") || c.req.header("cf-connecting-ip") || "local").split(",")[0].trim();
}

export function registerSellerModulesRoutes(app: Hono, deps: AppDeps): void {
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
}
