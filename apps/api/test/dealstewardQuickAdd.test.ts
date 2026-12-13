import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { IDS } from "../src/seed";
import { auth, createContext } from "./helpers";

async function call(ctx: ReturnType<typeof createContext>, token: string | null, method: string, path: string, body?: unknown) {
  const response = await ctx.app.request(path, {
    method,
    headers: token ? auth(token) : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, any> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: response.status, data, text };
}

async function demo(ctx: ReturnType<typeof createContext>, persona?: string) {
  const opened = await call(ctx, null, "POST", "/dealsteward/demo/session", persona ? { persona } : undefined);
  assert.equal(opened.status, 200, opened.text);
  return opened.data.token as string;
}

async function signUp(ctx: ReturnType<typeof createContext>) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      companyName: "Other Pine Realty",
      ownerName: "Sam Other",
      email: "sam-other@pine.example",
      password: "other long password",
      phone: "(904) 555-0191",
      city: "Jacksonville",
      state: "FL",
      postalCode: "32202",
      timezone: "America/New_York",
      acceptTerms: true,
    }),
  });
  const data = (await response.json()) as { token: string };
  assert.equal(response.status, 201);
  return data.token;
}

test("quick add creates people and offers inside the brokerage, and playbooks fill an offer", async () => {
  const ctx = createContext();
  const fortressBefore = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deals WHERE company_id = ?`, IDS.company)!.n;
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await demo(ctx, "jordan");
  const priya = await demo(ctx, "priya");
  const maya = await demo(ctx);
  const other = await signUp(ctx);

  const buyer = await call(ctx, jordan, "POST", "/dealsteward/quick-add", {
    kind: "buyer",
    name: "Nina Cole",
    phone: "(904) 555-0170",
    email: "nina.cole@example.com",
    want: "3 bedrooms near the beach",
    propertyAddress: "14 Beachcomber Road, Jacksonville Beach, FL",
  });
  assert.equal(buyer.status, 201, buyer.text);
  assert.equal(buyer.data.deal.stage, "showing");
  assert.equal(buyer.data.deal.side, "buyer");
  assert.equal(buyer.data.party.role, "buyer");
  assert.equal(buyer.data.deal.agentId, "usr_ds_jordan");
  assert.equal((await call(ctx, priya, "GET", `/dealsteward/deals/${buyer.data.deal.id}`)).status, 404);
  assert.equal((await call(ctx, other, "GET", `/dealsteward/people/${buyer.data.party.id}`)).status, 404);

  const stolen = await call(ctx, jordan, "POST", "/dealsteward/quick-add", {
    kind: "seller",
    name: "Pat Sellers",
    propertyAddress: "1 Not Mine Lane",
    agentId: "usr_ds_priya",
  });
  assert.equal(stolen.status, 403, stolen.text);

  const seller = await call(ctx, maya, "POST", "/dealsteward/quick-add", {
    kind: "seller",
    name: "Pat Sellers",
    phone: "9045550171",
    propertyAddress: "9 Listing Lane, Jacksonville, FL",
    agentId: "usr_ds_jordan",
  });
  assert.equal(seller.status, 201, seller.text);
  assert.equal(seller.data.deal.stage, "lead");
  assert.equal(seller.data.deal.side, "seller");
  assert.equal(seller.data.deal.agentId, "usr_ds_jordan");
  assert.equal((await call(ctx, jordan, "GET", `/dealsteward/deals/${seller.data.deal.id}`)).status, 200);
  assert.equal((await call(ctx, priya, "GET", `/dealsteward/deals/${seller.data.deal.id}`)).status, 404);

  const offer = await call(ctx, jordan, "POST", "/dealsteward/quick-add", {
    kind: "deal",
    name: "Nina Cole",
    propertyAddress: "14 Beachcomber Road, Jacksonville Beach, FL",
    want: "buy",
  });
  assert.equal(offer.status, 201, offer.text);
  assert.equal(offer.data.deal.stage, "offer");
  const keys = (offer.data.checklist as { playbookKey: string | null }[]).map((item) => item.playbookKey);
  assert.equal(keys.includes("doc:agency_disclosure"), true);
  assert.equal(keys.includes("doc:purchase_contract"), true);
  assert.equal((offer.data.deadlines as { type: string }[]).some((item) => item.type === "escrow"), true);
  assert.equal((offer.data.deadlines as { type: string }[]).some((item) => item.type === "inspection"), true);

  const showing = await call(ctx, jordan, "POST", "/dealsteward/quick-add", {
    kind: "showing",
    propertyAddress: "14 Beachcomber Road, Jacksonville Beach, FL",
    name: "Nina Cole",
    phone: "9045550170",
  });
  assert.equal(showing.status, 201, showing.text);
  assert.equal(showing.data.event.eventType, "showing");
  const events = await call(ctx, jordan, "GET", "/dealsteward/calendar/events");
  assert.equal((events.data.events as { title: string }[]).some((item) => item.title.includes("Beachcomber")), true);
  assert.equal((await call(ctx, priya, "GET", "/dealsteward/calendar/events")).data.events.some((item: { title: string }) => item.title.includes("Beachcomber")), false);

  const task = await call(ctx, jordan, "POST", "/dealsteward/quick-add", { kind: "task", title: "Call the inspector" });
  assert.equal(task.status, 201, task.text);
  assert.equal(task.data.event.eventType, "task");

  const note = await call(ctx, jordan, "POST", "/dealsteward/quick-add", { kind: "note", name: "Nina Cole", body: "Wants a fenced yard." });
  assert.equal(note.status, 201, note.text);
  assert.equal(note.data.message.channel, "note");
  assert.equal(note.data.message.status, "saved");

  const oversight = await call(ctx, maya, "GET", "/dealsteward/oversight");
  assert.equal(oversight.status, 200, oversight.text);
  assert.equal(JSON.stringify(oversight.data).includes("Beachcomber"), true);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deals WHERE company_id = ?`, IDS.company)!.n, fortressBefore);
  assert.equal(ctx.ghl.messages.length, 0);
  assert.equal(ctx.ghl.emails.length, 0);
});

test("a lead or note without an address stays blank instead of storing buy or a placeholder", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = await demo(ctx);
  const lead = await call(ctx, maya, "POST", "/dealsteward/quick-add", {
    kind: "lead",
    name: "Pat Sample",
    phone: "(904) 555-0108",
    email: "pat.sample@example.com",
    want: "buy",
  });
  assert.equal(lead.status, 201, lead.text);
  assert.equal(lead.data.deal.propertyAddress, "");
  assert.equal(lead.data.deal.side, "buyer");
  const note = await call(ctx, maya, "POST", "/dealsteward/quick-add", {
    kind: "note",
    name: "Casey Sample",
    body: "Fictional note. Nothing is sent.",
  });
  assert.equal(note.status, 201, note.text);
  const detail = await call(ctx, maya, "GET", `/dealsteward/deals/${note.data.dealId}`);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.data.deal.propertyAddress, "");
  const offer = await call(ctx, maya, "POST", "/dealsteward/quick-add", { kind: "deal", name: "No Address", want: "buy" });
  assert.equal(offer.status, 400, offer.text);
});

test("client history and drafts stay inside the role, and drafts do not send", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await demo(ctx, "jordan");
  const priya = await demo(ctx, "priya");
  const luis = await demo(ctx, "luis");
  const taylor = await demo(ctx, "taylor");
  const maya = await demo(ctx);

  const jordanInbox = await call(ctx, jordan, "GET", "/dealsteward/inbox");
  assert.equal(jordanInbox.status, 200, jordanInbox.text);
  const jordanNames = (jordanInbox.data.conversations as { name: string }[]).map((row) => row.name);
  assert.equal(jordanNames.includes("Ada Morales"), true);
  assert.equal(jordanNames.includes("Elena Vasquez"), false);
  assert.equal(jordanNames.includes("Helen Marsh"), false);
  assert.equal(jordanInbox.data.unread > 0, true);

  const priyaInbox = await call(ctx, priya, "GET", "/dealsteward/inbox");
  const priyaNames = (priyaInbox.data.conversations as { name: string }[]).map((row) => row.name);
  assert.equal(priyaNames.includes("Elena Vasquez"), true);
  assert.equal(priyaNames.includes("Ada Morales"), false);

  const luisHome = await call(ctx, luis, "GET", "/dealsteward/home");
  assert.equal((luisHome.data.overdue as { propertyAddress: string }[]).some((row) => row.propertyAddress.includes("Palmetto")), true);
  assert.equal((luisHome.data.unread as { name: string }[]).some((row) => row.name === "Noah Brooks"), true);
  assert.equal((luisHome.data.unread as { name: string }[]).some((row) => row.name === "Elena Vasquez"), false);

  const ada = await call(ctx, jordan, "GET", "/dealsteward/people/dpty_ds_ada");
  assert.equal(ada.status, 200, ada.text);
  assert.equal((ada.data.messages as { direction: string }[]).some((row) => row.direction === "inbound"), true);
  assert.equal((await call(ctx, priya, "GET", "/dealsteward/people/dpty_ds_ada")).status, 404);
  assert.equal((await call(ctx, taylor, "GET", "/dealsteward/people/dpty_ds_elena")).status, 404);
  assert.equal((await call(ctx, maya, "GET", "/dealsteward/people/dpty_ds_elena")).status, 200);
  assert.equal((await call(ctx, maya, "GET", "/dealsteward/inbox")).data.conversations.length > priyaInbox.data.conversations.length, true);

  const before = ctx.ghl.messages.length + ctx.ghl.emails.length;
  const draft = await call(ctx, jordan, "POST", "/dealsteward/messages/drafts", {
    partyId: "dpty_ds_ada",
    template: "showing_confirmation",
    whenLabel: "Thursday at 9:00 AM",
  });
  assert.equal(draft.status, 201, draft.text);
  assert.equal(draft.data.message.status, "draft");
  assert.match(draft.data.message.body, /Ada/);
  assert.equal(ctx.ghl.messages.length + ctx.ghl.emails.length, before);

  const cross = await call(ctx, priya, "POST", "/dealsteward/messages/drafts", { partyId: "dpty_ds_ada", body: "Hi from the wrong agent" });
  assert.equal(cross.status, 404, cross.text);
  const noteApprove = await call(ctx, luis, "POST", "/dealsteward/messages/dmsg_ds_helen_note/approve", { confirm: true });
  assert.equal(noteApprove.status, 409);
  assert.equal(ctx.ghl.messages.length + ctx.ghl.emails.length, before);

  const people = await call(ctx, jordan, "GET", "/dealsteward/people");
  assert.equal((people.data.people as { name: string }[]).some((row) => row.name === "Elena Vasquez"), false);
  assert.equal((people.data.people as { name: string }[]).some((row) => row.name === "Ada Morales"), true);
});
