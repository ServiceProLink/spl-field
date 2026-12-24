import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../src/db";
import { auth, createContext, login } from "./helpers";

type Lead = { id: string; status: string; archived: boolean; archivedReason: string | null; lastActivityAt: string };

function addLead(ctx: ReturnType<typeof createContext>, id: string, status: string, daysAgo: number) {
  const at = new Date(ctx.now.value.getTime() - daysAgo * 86_400_000).toISOString();
  run(
    ctx.db,
    `INSERT INTO leads (id, company_id, number, first_name, last_name, status, value, archived, created_at, updated_at, last_activity_at)
     VALUES (?, 'co_fortress', ?, 'Sample', 'Archive', ?, 0, 0, ?, ?, ?)`,
    id, `LD-T${id.slice(-3)}`, status, at, at, at,
  );
}

async function leadsOf(ctx: ReturnType<typeof createContext>, token: string): Promise<Map<string, Lead>> {
  const response = await ctx.app.request("/pipeline", { headers: auth(token) });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { leads: Lead[] };
  return new Map(body.leads.map((lead) => [lead.id, lead]));
}

test("Won and Lost leads older than 60 days are archived by date; newer ones and open stages stay on the board", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  addLead(ctx, "lead_t_w61", "Won", 61);
  addLead(ctx, "lead_t_l90", "Lost", 90);
  addLead(ctx, "lead_t_w59", "Won", 59);
  addLead(ctx, "lead_t_n99", "New Lead", 99);
  const leads = await leadsOf(ctx, dawn.token);
  assert.equal(leads.get("lead_t_w61")?.archived, true);
  assert.equal(leads.get("lead_t_w61")?.archivedReason, "older_than_60_days");
  assert.equal(leads.get("lead_t_l90")?.archived, true);
  assert.equal(leads.get("lead_t_w59")?.archived, false);
  assert.equal(leads.get("lead_t_n99")?.archived, false, "open stages never auto-archive");
});

test("archive and unarchive by hand; unarchiving an old Won lead keeps it on the board; moving a card unarchives it", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  addLead(ctx, "lead_t_n01", "First Contact", 2);
  addLead(ctx, "lead_t_w80", "Won", 80);
  const patch = (id: string, body: unknown) => ctx.app.request(`/leads/${id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify(body) });

  const archived = await patch("lead_t_n01", { archived: true });
  assert.equal(archived.status, 200);
  assert.equal(((await archived.json()) as { lead: Lead }).lead.archivedReason, "manual");
  assert.equal((await leadsOf(ctx, dawn.token)).get("lead_t_n01")?.archived, true);

  const back = await patch("lead_t_n01", { archived: false });
  assert.equal(((await back.json()) as { lead: Lead }).lead.archived, false);

  const old = await patch("lead_t_w80", { archived: false });
  const restored = ((await old.json()) as { lead: Lead }).lead;
  assert.equal(restored.archived, false);
  assert.ok(Date.now() - Date.parse(restored.lastActivityAt) < 60_000, "unarchive counts as activity");

  await patch("lead_t_n01", { archived: true });
  const moved = await patch("lead_t_n01", { status: "Second Contact" });
  assert.equal(moved.status, 200);
  const after = (await leadsOf(ctx, dawn.token)).get("lead_t_n01");
  assert.equal(after?.status, "Second Contact");
  assert.equal(after?.archived, false);
});

test("crew can't archive leads", async () => {
  const ctx = createContext();
  addLead(ctx, "lead_t_c01", "New Lead", 1);
  const crew = await login(ctx.app, "lukekeenum@gmail.com");
  const response = await ctx.app.request("/leads/lead_t_c01", { method: "PATCH", headers: auth(crew.token), body: JSON.stringify({ archived: true }) });
  assert.ok(response.status === 403 || response.status === 404, String(response.status));
});
