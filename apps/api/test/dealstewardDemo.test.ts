import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import {
  DEALSTEWARD_DEMO_AGENT_EMAIL,
  DEALSTEWARD_DEMO_COMPANY_ID,
  DEALSTEWARD_DEMO_COORDINATOR_EMAIL,
  DEALSTEWARD_DEMO_LUIS_EMAIL,
  DEALSTEWARD_DEMO_OWNER_EMAIL,
  DEALSTEWARD_DEMO_PRIYA_EMAIL,
  DEALSTEWARD_DEMO_PASSWORD,
  DEALSTEWARD_DEMO_SIGN_TOKEN,
  DEALSTEWARD_DEMO_TOUR_SLUG,
  ensureDealStewardDemo,
  resetDealStewardDemo,
} from "../src/dealsteward/demo";
import { IDS } from "../src/seed";
import { placeKey } from "../src/services/housePoint";
import { auth, createContext } from "./helpers";

async function loginDemo(ctx: ReturnType<typeof createContext>, email: string) {
  const response = await ctx.app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: DEALSTEWARD_DEMO_PASSWORD }),
  });
  const data = (await response.json()) as { token: string; mustChangePassword: boolean };
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.mustChangePassword, false);
  return data.token;
}

test("sample brokerage is isolated, repeatable, and ready to click through", async () => {
  const ctx = createContext();
  const fortressUsers = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM users WHERE company_id = ?`, IDS.company)!.n;
  const fortressName = one<{ name: string }>(ctx.db, `SELECT name FROM companies WHERE id = ?`, IDS.company)!.name;
  assert.equal(ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir), true);
  assert.equal(ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir), false);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM users WHERE company_id = ?`, IDS.company)!.n, fortressUsers);
  assert.equal(one<{ name: string }>(ctx.db, `SELECT name FROM companies WHERE id = ?`, IDS.company)!.name, fortressName);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deals WHERE company_id = ?`, IDS.company)!.n, 0);

  const session = await ctx.app.request("/dealsteward/demo/session", { method: "POST" });
  const sessionBody = (await session.json()) as { token: string; demo: { email: string } };
  assert.equal(session.status, 200, JSON.stringify(sessionBody));
  assert.equal(sessionBody.demo.email, DEALSTEWARD_DEMO_OWNER_EMAIL);

  const maya = await loginDemo(ctx, DEALSTEWARD_DEMO_OWNER_EMAIL);
  const jordan = await loginDemo(ctx, DEALSTEWARD_DEMO_AGENT_EMAIL);
  const taylor = await loginDemo(ctx, DEALSTEWARD_DEMO_COORDINATOR_EMAIL);
  const pipeline = await ctx.app.request("/dealsteward/deals", { headers: auth(maya) });
  const deals = (await pipeline.json()) as { deals: { propertyAddress: string; id: string }[] };
  assert.equal(pipeline.status, 200);
  assert.equal(deals.deals.some((deal) => deal.propertyAddress.includes("Seagrape")), true);
  assert.equal(deals.deals.some((deal) => deal.propertyAddress.includes("Oleander")), true);
  assert.equal(deals.deals.some((deal) => deal.propertyAddress.includes("Cedar Key")), true);
  const seagrapePin = one<{ lat: number; source: string }>(ctx.db, `SELECT lat, source FROM geocodes WHERE query = ?`, placeKey("18 Seagrape Lane, Jacksonville, FL 32250"));
  assert.equal(seagrapePin?.source, "seed:address");
  assert.ok(seagrapePin && seagrapePin.lat > 30);
  const jordanList = (await (await ctx.app.request("/dealsteward/deals", { headers: auth(jordan) })).json()) as { deals: { propertyAddress: string }[] };
  assert.equal(jordanList.deals.some((deal) => deal.propertyAddress.includes("Oleander")), false);
  assert.equal(jordanList.deals.some((deal) => deal.propertyAddress.includes("Seagrape")), true);
  const jordanPeople = (await (await ctx.app.request("/dealsteward/people", { headers: auth(jordan) })).json()) as { people: { name: string; propertyAddress: string }[] };
  assert.equal(jordanPeople.people.some((person) => person.propertyAddress.includes("Seagrape")), true);
  assert.equal(jordanPeople.people.some((person) => person.name === "Maya Chen" || person.name === "Priya Shah" || person.propertyAddress.includes("Oleander") || person.propertyAddress.includes("Magnolia")), false);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_magnolia", { headers: auth(jordan) })).status, 404);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_seller", { headers: auth(jordan) })).status, 404);
  assert.equal((await ctx.app.request("/dealsteward/people/dpty_ds_elena", { headers: auth(jordan) })).status, 404);
  const jordanSession = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona: "jordan" }) });
  const jordanWho = (await jordanSession.json()) as { user: { id: string; role: string } };
  assert.equal(jordanWho.user.id, "usr_ds_jordan");
  assert.equal(jordanWho.user.role, "crew_lead");
  const jordanTeam = (await (await ctx.app.request("/dealsteward/team", { headers: auth(jordan) })).json()) as { team: { name: string }[] };
  assert.deepEqual(jordanTeam.team.map((person) => person.name), ["Jordan Hale"]);
  const jordanCalendar = (await (await ctx.app.request("/dealsteward/calendar?from=2020-01-01T00:00:00.000Z&to=2035-01-01T00:00:00.000Z", { headers: auth(jordan) })).json()) as { items: { title: string }[] };
  assert.equal(jordanCalendar.items.some((item) => item.title.includes("Oleander")), false);
  assert.equal(jordanCalendar.items.some((item) => item.title.includes("Seagrape")), true);
  const taylorList = (await (await ctx.app.request("/dealsteward/deals", { headers: auth(taylor) })).json()) as { deals: { propertyAddress: string }[] };
  assert.equal(taylorList.deals.some((deal) => deal.propertyAddress.includes("River Birch")), true);
  assert.equal(taylorList.deals.some((deal) => deal.propertyAddress.includes("Oleander")), false);
  assert.equal(taylorList.deals.some((deal) => deal.propertyAddress.includes("Seagrape")), false);
  const team = (await (await ctx.app.request("/dealsteward/team", { headers: auth(maya) })).json()) as { team: { name: string; realtorRoleLabel: string }[] };
  assert.deepEqual(team.team.map((person) => person.name).sort(), ["Avery Cole", "Jordan Hale", "Luis Ortega", "Maya Chen", "Priya Shah", "Samir Patel", "Taylor Brooks"]);
  assert.equal(team.team.filter((person) => person.realtorRoleLabel === "Agent").length, 5);
  assert.equal(team.team.some((person) => person.name === "Maya Chen" && person.realtorRoleLabel === "Managing broker"), true);

  const calendar = await ctx.app.request(`/dealsteward/calendar?from=2026-10-01T00:00:00.000Z&to=2026-12-01T00:00:00.000Z`, { headers: auth(maya) });
  const feed = (await calendar.json()) as { items: { title: string }[] };
  assert.equal(feed.items.some((item) => item.title.includes("Oleander")), true);
  assert.equal(feed.items.some((item) => item.title.includes("Inspection")), true);
  assert.equal(feed.items.some((item) => /closing/i.test(item.title)), true);
  const feedback = await ctx.app.request("/dealsteward/deals/deal_ds_seller/feedback", { headers: auth(maya) });
  assert.equal(((await feedback.json()) as { feedback: { notes: string }[] }).feedback[0]?.notes.includes("lanai"), true);
  const sheet = await ctx.app.request("/dealsteward/deals/deal_ds_seller/net-sheet", { headers: auth(maya) });
  assert.equal(((await sheet.json()) as { sheet: { estimatedNet: number } }).sheet.estimatedNet > 0, true);
  const queue = await ctx.app.request("/dealsteward/compliance/queue", { headers: auth(maya) });
  assert.equal(((await queue.json()) as { documents: { name: string }[] }).documents.some((doc) => doc.name === "Seller disclosure"), true);
  const boardResponse = await ctx.app.request("/dealsteward/oversight", { headers: auth(maya) });
  const board = (await boardResponse.json()) as {
    summary: { needsSignOff: number; missingRequiredDocs: number; overdueDeadlines: number; upcomingDeadlines: number };
    agents: { name: string }[];
    deals: { propertyAddress: string; tone: string; overdueCount: number; missingDocuments: string[]; attention: string[] }[];
  };
  assert.equal(boardResponse.status, 200, JSON.stringify(board));
  assert.equal(board.summary.needsSignOff >= 1, true);
  assert.equal(board.summary.missingRequiredDocs >= 1, true);
  assert.equal(board.summary.overdueDeadlines >= 1, true);
  assert.equal(board.summary.upcomingDeadlines >= 1, true);
  assert.equal(board.agents.some((agent) => agent.name === "Priya Shah"), true);
  assert.equal(board.agents.some((agent) => agent.name === "Luis Ortega"), true);
  assert.equal(board.deals.some((deal) => deal.propertyAddress.includes("Magnolia") && deal.attention.includes("Waiting on sign-off")), true);
  assert.equal(board.deals.some((deal) => deal.propertyAddress.includes("Seagrape") && deal.missingDocuments.length > 0), true);
  assert.equal(board.deals.some((deal) => deal.propertyAddress.includes("Palmetto") && deal.overdueCount > 0), true);
  assert.equal(board.deals.find((deal) => deal.propertyAddress.includes("Marsh View"))?.tone, "good");
  const signoff = (await (await ctx.app.request("/dealsteward/oversight?attention=sign_off", { headers: auth(maya) })).json()) as { deals: { propertyAddress: string }[]; summary: { missingRequiredDocs: number } };
  assert.equal(signoff.deals.some((deal) => deal.propertyAddress.includes("Magnolia")), true);
  assert.equal(signoff.deals.some((deal) => deal.propertyAddress.includes("Marsh View")), false);
  assert.equal(signoff.summary.missingRequiredDocs >= 1, true);
  const missingDocs = (await (await ctx.app.request("/dealsteward/oversight?attention=missing_docs", { headers: auth(maya) })).json()) as { deals: { propertyAddress: string }[] };
  assert.equal(missingDocs.deals.some((deal) => deal.propertyAddress.includes("Seagrape")), true);
  assert.equal(missingDocs.deals.some((deal) => deal.propertyAddress.includes("Marsh View")), false);
  const overdue = (await (await ctx.app.request("/dealsteward/oversight?attention=overdue", { headers: auth(maya) })).json()) as { deals: { propertyAddress: string }[] };
  assert.equal(overdue.deals.some((deal) => deal.propertyAddress.includes("Palmetto")), true);
  assert.equal(overdue.deals.some((deal) => deal.propertyAddress.includes("Marsh View")), false);
  assert.equal((await ctx.app.request("/dealsteward/oversight", { headers: auth(jordan) })).status, 403);
  assert.equal((await ctx.app.request("/dealsteward/oversight", { headers: auth(taylor) })).status, 403);
  const priya = await loginDemo(ctx, DEALSTEWARD_DEMO_PRIYA_EMAIL);
  const luis = await loginDemo(ctx, DEALSTEWARD_DEMO_LUIS_EMAIL);
  assert.equal((await ctx.app.request("/dealsteward/oversight", { headers: auth(priya) })).status, 403);
  const priyaDeals = (await (await ctx.app.request("/dealsteward/deals", { headers: auth(priya) })).json()) as { deals: { propertyAddress: string }[] };
  assert.equal(priyaDeals.deals.some((deal) => deal.propertyAddress.includes("Magnolia")), true);
  assert.equal(priyaDeals.deals.some((deal) => deal.propertyAddress.includes("Marsh View")), false);
  const luisDeals = (await (await ctx.app.request("/dealsteward/deals", { headers: auth(luis) })).json()) as { deals: { propertyAddress: string }[] };
  assert.equal(luisDeals.deals.some((deal) => deal.propertyAddress.includes("Marsh View")), true);
  assert.equal(luisDeals.deals.some((deal) => deal.propertyAddress.includes("Magnolia")), false);
  const mayaBoot = (await (await ctx.app.request("/dealsteward/bootstrap", { headers: auth(maya) })).json()) as { viewer: { oversight: boolean } };
  const jordanBoot = (await (await ctx.app.request("/dealsteward/bootstrap", { headers: auth(jordan) })).json()) as { viewer: { oversight: boolean } };
  assert.equal(mayaBoot.viewer.oversight, true);
  assert.equal(jordanBoot.viewer.oversight, false);
  const missing = await ctx.app.request("/dealsteward/deals/deal_ds_nophone", { headers: auth(jordan) });
  assert.equal(((await missing.json()) as { parties: { followUp: { label: string } }[] }).parties[0]?.followUp.label, "Missing phone");
  const noEmail = await ctx.app.request("/dealsteward/deals/deal_ds_noemail", { headers: auth(taylor) });
  assert.equal(((await noEmail.json()) as { parties: { followUp: { label: string } }[] }).parties[0]?.followUp.label, "Missing email");
  const sign = await ctx.app.request(`/sign/${DEALSTEWARD_DEMO_SIGN_TOKEN}`);
  assert.equal(sign.status, 200);
  const tour = await ctx.app.request(`/tour/${DEALSTEWARD_DEMO_TOUR_SLUG}`);
  assert.equal(tour.status, 200);
  const tourBody = (await tour.json()) as { title: string };
  assert.match(tourBody.title, /Oleander/);

  const approved = await ctx.app.request("/dealsteward/messages/dmsg_ds_follow/approve", {
    method: "POST",
    headers: auth(jordan),
    body: JSON.stringify({ confirm: true }),
  });
  const approvedBody = (await approved.json()) as { message?: { status: string }; error?: { code: string } };
  assert.equal(approved.status, 200, JSON.stringify(approvedBody));
  assert.equal(approvedBody.message?.status, "sent");
  assert.equal(ctx.ghl.messages.length, 0);

  const stranger = await ctx.app.request("/dealsteward/demo/reset", { method: "POST", headers: auth(jordan) });
  assert.equal(stranger.status, 403);
  resetDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM users WHERE company_id = ?`, IDS.company)!.n, fortressUsers);
  assert.equal(one<{ name: string }>(ctx.db, `SELECT name FROM companies WHERE id = ?`, IDS.company)!.name, fortressName);
  assert.equal(one<{ id: string }>(ctx.db, `SELECT id FROM companies WHERE id = ?`, DEALSTEWARD_DEMO_COMPANY_ID)?.id, DEALSTEWARD_DEMO_COMPANY_ID);
  const again = await loginDemo(ctx, DEALSTEWARD_DEMO_OWNER_EMAIL);
  const after = await ctx.app.request("/dealsteward/deals", { headers: auth(again) });
  assert.equal(after.status, 200);
});
