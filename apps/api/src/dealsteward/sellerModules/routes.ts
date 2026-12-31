import type { Hono } from "hono";
import type { AppDeps, SessionUser } from "../../services/types";
import { assertSellerModulesEnabled } from "./shared";
import {
  decodePublicCashOffer,
  getCashOfferAgentSettings,
  getPublicCashOfferBranding,
  saveCashOfferAgentSettings,
} from "./cashOffer";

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
}
