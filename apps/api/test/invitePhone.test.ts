import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

test("team invite saves an optional phone and crew cannot invite", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.dawn)!.email);
  const invited = await ctx.app.request("/team/invite", {
    method: "POST",
    headers: auth(owner.token),
    body: JSON.stringify({ name: "Pat Phone", email: "pat.phone@example.com", phone: "(850) 555-0199", role: "crew_member" }),
  });
  assert.equal(invited.status, 201);
  const body = (await invited.json()) as { userId: string; inviteUrl: string };
  assert.ok(body.userId);
  assert.ok(body.inviteUrl.includes("/invite/"));
  const row = one<{ phone: string | null; email: string }>(ctx.db, `SELECT phone, email FROM users WHERE id = ?`, body.userId);
  assert.equal(row?.email, "pat.phone@example.com");
  assert.equal(row?.phone, "+18505550199");

  const crew = await login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.adam)!.email);
  const denied = await ctx.app.request("/team/invite", {
    method: "POST",
    headers: auth(crew.token),
    body: JSON.stringify({ name: "Nope", email: "nope@example.com", role: "crew_member" }),
  });
  assert.equal(denied.status, 403);
});
