import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

// Dec 10 2026 (Michael): Features, Job fields and Recently deleted are office-only, on the server too.
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com"; // dispatcher
const ADAM = "lukekeenum@gmail.com"; // crew

type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string) => ctx.app.request(path, { method, headers: auth(token) });

test("crew can't read Features, Job fields or Recently deleted; owner and dispatcher can", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  for (const path of ["/settings/features", "/job-fields", "/trash"]) {
    assert.equal((await send(ctx, "GET", path, adam.token)).status, 403, `crew ${path}`);
    assert.equal((await send(ctx, "GET", path, dawn.token)).status, 200, `dispatcher ${path}`);
    assert.equal((await send(ctx, "GET", path, owner.token)).status, 200, `owner ${path}`);
  }
  // Crews list stays readable for crew (view-only page).
  assert.equal((await send(ctx, "GET", "/crews", adam.token)).status, 200);
  // The phone still gets the company's feature switches from /auth/me.
  const me = (await (await send(ctx, "GET", "/auth/me", adam.token)).json()) as { companyFeatures?: Record<string, boolean> };
  assert.ok(me.companyFeatures && typeof me.companyFeatures === "object");
});
