import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import {
  getMobileLead,
  getPushSettings,
  listMobileLeads,
  markLeadContacted,
  pwaStatus,
  sendTestPush,
  subscribePush,
  unmarkLeadContacted,
  unsubscribePush,
  updatePushSettings,
} from "./pwa";

function actor(c: { get: (key: string) => unknown }): SessionUser {
  return c.get("user") as SessionUser;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

const smallBody = bodyLimit({
  maxSize: 8 * 1024,
  onError: (c) => c.json({ error: { code: "BODY_TOO_LARGE", message: "That request is too large." } }, 413),
});

/** Signed-in agent routes for the installable app. Registered from registerDealStewardRoutes. */
export function registerPwaRoutes(app: Hono, deps: AppDeps): void {
  // Status answers even when the flag is off, so the web app can hide every install/alert control.
  app.get("/dealsteward/pwa/status", (c) => c.json(pwaStatus()));

  app.get("/dealsteward/pwa/push/settings", (c) => c.json(getPushSettings(deps, actor(c))));
  app.put("/dealsteward/pwa/push/settings", smallBody, async (c) => c.json(updatePushSettings(deps, actor(c), await readJson(c))));
  app.post("/dealsteward/pwa/push/subscribe", smallBody, async (c) =>
    c.json(subscribePush(deps, actor(c), await readJson(c), c.req.header("user-agent") ?? ""), 201),
  );
  app.post("/dealsteward/pwa/push/unsubscribe", smallBody, async (c) => c.json(unsubscribePush(deps, actor(c), await readJson(c))));
  app.post("/dealsteward/pwa/push/test", async (c) => c.json(await sendTestPush(deps, actor(c))));

  app.get("/dealsteward/pwa/leads", (c) => c.json(listMobileLeads(deps, actor(c), c.req.query("filter") ?? "all")));
  app.get("/dealsteward/pwa/leads/:dealId", (c) => c.json(getMobileLead(deps, actor(c), c.req.param("dealId"))));
  app.post("/dealsteward/pwa/leads/:dealId/contacted", smallBody, async (c) =>
    c.json(markLeadContacted(deps, actor(c), c.req.param("dealId"), await readJson(c))),
  );
  app.delete("/dealsteward/pwa/leads/:dealId/contacted", (c) => c.json(unmarkLeadContacted(deps, actor(c), c.req.param("dealId"))));
}

export { ApiError };
