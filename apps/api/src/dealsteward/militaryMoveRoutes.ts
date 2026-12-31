import type { Hono } from "hono";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import {
  militaryMoveFeatureOn,
  getMilitaryMoveLink,
  getMilitaryMoveSubmission,
  listMilitaryMoveSubmissions,
  militaryMoveQrSvg,
  previewMilitaryMove,
  publicMilitaryMoveConfig,
  submitMilitaryMove,
  updateMilitaryMoveLink,
} from "./militaryMove";

function actor(c: { get: (key: string) => unknown }): SessionUser {
  return c.get("user") as SessionUser;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "BAD_JSON", "JSON object required.");
  return body as Record<string, unknown>;
}

/** Signed-in agent routes. Registered from registerDealStewardRoutes. */
export function registerMilitaryMoveRoutes(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/military-move/link", (c) => c.json(getMilitaryMoveLink(deps, actor(c))));
  app.patch("/dealsteward/military-move/link", async (c) => c.json(updateMilitaryMoveLink(deps, actor(c), await readJson(c))));
  app.get("/dealsteward/military-move/qr.svg", async (c) => {
    const svg = await militaryMoveQrSvg(deps, actor(c), c.req.query("origin") ?? "");
    return c.body(svg, 200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "private, no-store" });
  });
  app.get("/dealsteward/military-move/submissions", (c) => c.json(listMilitaryMoveSubmissions(deps, actor(c))));
  app.get("/dealsteward/military-move/submissions/:id", (c) => c.json(getMilitaryMoveSubmission(deps, actor(c), c.req.param("id"))));
}

function clientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  // Fly-Client-IP is set by the edge and can't be spoofed by the browser; X-Forwarded-For is a fallback for local runs.
  return c.req.header("fly-client-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

/** Public homeowner routes. Registered from registerDealStewardPublic. The flag is checked before the body is read. */
export function registerMilitaryMovePublic(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/military-move/public/:code", (c) => c.json(publicMilitaryMoveConfig(deps, c.req.param("code"))));
  app.post("/dealsteward/military-move/public/:code/preview", async (c) => {
    if (!militaryMoveFeatureOn()) throw new ApiError(404, "NOT_FOUND", "Not found.");
    return c.json(previewMilitaryMove(deps, c.req.param("code"), await readJson(c), clientIp(c)));
  });
  app.post("/dealsteward/military-move/public/:code/submit", async (c) => {
    if (!militaryMoveFeatureOn()) throw new ApiError(404, "NOT_FOUND", "Not found.");
    return c.json(submitMilitaryMove(deps, c.req.param("code"), await readJson(c), { ip: clientIp(c), userAgent: c.req.header("user-agent") ?? "" }), 201);
  });
}
