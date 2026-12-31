import type { MiddlewareHandler } from "hono";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import {
  getSellerReadinessLink,
  getSellerReadinessSubmission,
  listSellerReadinessSubmissions,
  previewSellerReadiness,
  publicSellerReadinessConfig,
  sellerReadinessQrSvg,
  sellerReadinessFeatureOn,
  submitSellerReadiness,
  updateSellerReadinessLink,
} from "./sellerReadiness";

function actor(c: { get: (key: string) => unknown }): SessionUser {
  return c.get("user") as SessionUser;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "BAD_JSON", "JSON object required.");
  return body as Record<string, unknown>;
}

/** Signed-in agent routes. Registered from registerDealStewardRoutes. */
export function registerSellerReadinessRoutes(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/seller-readiness/link", (c) => c.json(getSellerReadinessLink(deps, actor(c))));
  app.patch("/dealsteward/seller-readiness/link", smallBody, async (c) => c.json(updateSellerReadinessLink(deps, actor(c), await readJson(c))));
  app.get("/dealsteward/seller-readiness/qr.svg", async (c) => {
    const svg = await sellerReadinessQrSvg(deps, actor(c), c.req.query("origin") ?? "");
    return c.body(svg, 200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "private, no-store" });
  });
  app.get("/dealsteward/seller-readiness/submissions", (c) => c.json(listSellerReadinessSubmissions(deps, actor(c))));
  app.get("/dealsteward/seller-readiness/submissions/:id", (c) => c.json(getSellerReadinessSubmission(deps, actor(c), c.req.param("id"))));
}

function clientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  return c.req.header("fly-client-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

/** With the feature off, every public route answers 404 before the body is read. */
const featureGate: MiddlewareHandler = async (c, next) => {
  if (!sellerReadinessFeatureOn()) return c.json({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
  await next();
};

const smallBody = bodyLimit({
  maxSize: 16 * 1024,
  onError: (c) => c.json({ error: { code: "BODY_TOO_LARGE", message: "That report is too large." } }, 413),
});

/** Public homeowner routes. Registered from registerDealStewardPublic. */
export function registerSellerReadinessPublic(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/seller-readiness/public/:code", featureGate, (c) => c.json(publicSellerReadinessConfig(deps, c.req.param("code"))));
  app.post("/dealsteward/seller-readiness/public/:code/preview", featureGate, smallBody, async (c) => c.json(previewSellerReadiness(deps, c.req.param("code"), await readJson(c), clientIp(c))));
  app.post("/dealsteward/seller-readiness/public/:code/submit", featureGate, smallBody, async (c) =>
    c.json(submitSellerReadiness(deps, c.req.param("code"), await readJson(c), { ip: clientIp(c), userAgent: c.req.header("user-agent") ?? "" }), 201),
  );
}
