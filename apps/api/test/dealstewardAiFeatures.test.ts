import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { auth, createContext } from "./helpers";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

function send(method: string, token: string, body?: unknown) {
  return { method, headers: { ...auth(token), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
}

const CONTRACT = `--- page 1 ---
Buyer: Nina Sample
Seller: Owen Sample
Property: 55 Jasmine Court, Jacksonville, FL 32207
Purchase price: $401,000
Escrow deposit: $9,000
Deposit due: 3 days after Effective Date
Effective Date: 2026-12-01
Binding date: 2026-12-01
Buyer's agent: Jordan Hale
Seller's agent: Morgan Ellis
Lender: Harbor Sample Mortgage
Title company: Harbor Sample Title
--- page 2 ---
Inspection period: 10 days after Effective Date
Financing and loan approval deadline: 21 days after Effective Date
Appraisal: 17 days after Effective Date
Title evidence: 15 days after Effective Date
Closing date: 2027-01-20
`;

test("contract reader shows quotes and math, and waits for confirmation", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const before = await (await ctx.app.request("/dealsteward/deals/deal_ds_jasmine", { headers: auth(jordan) })).json() as { deal: { purchasePrice: number | null } };
  const read = await ctx.app.request("/dealsteward/deals/deal_ds_jasmine/contract-read", send("POST", jordan, { text: CONTRACT }));
  const body = await read.json() as { readId: string; applied: boolean; sourceLabel: string; fields: { buyer: string; inspectionDays: string }; extractions: { key: string; quote: string; page: number; math: string | null; value: string }[] };
  assert.equal(read.status, 200);
  assert.equal(body.applied, false);
  assert.match(body.sourceLabel, /Rule-based/);
  assert.equal(body.fields.buyer, "Nina Sample");
  const inspection = body.extractions.find((item) => item.key === "inspectionDays");
  assert.ok(inspection);
  assert.match(inspection.quote, /10 days after Effective Date/);
  assert.equal(inspection.page, 2);
  assert.match(inspection.math || "", /10 calendar days after Effective Date 2026-12-01/);
  const untouched = await (await ctx.app.request("/dealsteward/deals/deal_ds_jasmine", { headers: auth(jordan) })).json() as { deal: { purchasePrice: number | null } };
  assert.equal(untouched.deal.purchasePrice, before.deal.purchasePrice);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_jasmine/contract-read", send("POST", priya, { text: CONTRACT }))).status, 404);
  const confirmed = await ctx.app.request(`/dealsteward/deals/deal_ds_jasmine/contract-read/${body.readId}/apply`, send("POST", jordan, body.fields));
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const after = await (await ctx.app.request("/dealsteward/deals/deal_ds_jasmine", { headers: auth(jordan) })).json() as { deal: { purchasePrice: number }; deadlines: { type: string; dueDate: string }[]; parties: { role: string; name: string }[] };
  assert.equal(after.deal.purchasePrice, 401000);
  assert.equal(after.deadlines.some((row) => row.type === "inspection"), true);
  assert.equal(after.parties.some((row) => row.role === "lender" && row.name === "Harbor Sample Mortgage"), true);
  assert.equal(after.parties.some((row) => row.role === "title" && row.name.includes("Harbor Sample Title")), true);
});

test("briefing, risk drafts, and the morning job stay inside the role and do not send", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const brief = await (await ctx.app.request("/dealsteward/briefing", { headers: auth(jordan) })).json() as { digest: string; sourceLabel: string; sending: boolean; atRisk: { address: string }[] };
  assert.match(brief.sourceLabel, /Rule-based/);
  assert.equal(brief.sending, false);
  assert.match(brief.digest, /Seagrape/);
  assert.equal(brief.digest.includes("Palmetto"), false);
  assert.equal(brief.digest.includes("Magnolia"), false);
  const hidden = await (await ctx.app.request("/dealsteward/briefing", { headers: auth(priya) })).json() as { digest: string };
  assert.equal(hidden.digest.includes("Seagrape"), false);
  const email = await ctx.app.request("/dealsteward/briefing/email-draft", { method: "POST", headers: auth(jordan) });
  const draft = await email.json() as { status: string; sent: boolean };
  assert.equal(draft.status, "draft");
  assert.equal(draft.sent, false);
  const alerts = await (await ctx.app.request("/dealsteward/risk-alerts", { headers: auth(jordan) })).json() as { alerts: { dealId: string; type: string; address: string; partyId: string }[] };
  assert.equal(alerts.alerts.some((item) => item.address.includes("Palmetto")), false);
  const escrow = alerts.alerts.find((item) => item.dealId === "deal_ds_buyer" && item.type === "escrow");
  assert.ok(escrow, "Seagrape escrow should be flagged without a deposit receipt");
  const sentBefore = ctx.db.prepare(`SELECT COUNT(*) AS n FROM deal_messages WHERE company_id = 'co_ds_demo' AND status = 'sent'`).get() as { n: number };
  const queued = await ctx.app.request("/dealsteward/risk-alerts/draft", send("POST", jordan, { dealId: escrow.dealId, type: escrow.type, channel: "sms", partyId: escrow.partyId }));
  const message = await queued.json() as { status: string; aiDraft: boolean; sent: boolean };
  assert.equal(queued.status, 201);
  assert.equal(message.status, "draft");
  assert.equal(message.aiDraft, true);
  assert.equal(message.sent, false);
  const sentAfter = ctx.db.prepare(`SELECT COUNT(*) AS n FROM deal_messages WHERE company_id = 'co_ds_demo' AND status = 'sent'`).get() as { n: number };
  assert.equal(sentAfter.n, sentBefore.n);
  assert.equal((await ctx.app.request("/dealsteward/risk-alerts/draft", send("POST", priya, { dealId: "deal_ds_buyer", type: "escrow", channel: "sms" }))).status, 404);
  const job = await (await ctx.app.request("/dealsteward/automation/morning-briefing", { method: "POST", headers: auth(jordan) })).json() as { sending: boolean; emailDrafts: number };
  assert.equal(job.sending, false);
  assert.equal(job.emailDrafts, 0);
});

test("inspection summary, status drafts, and voice notes are editable and draft-only", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const report = "MATERIAL: Roof leak at the north valley. Cost: $1,800 to $2,400.\nMODERATE: GFCI outlet missing in the garage.\n";
  const made = await ctx.app.request("/dealsteward/deals/deal_ds_jasmine/inspection-summary", send("POST", jordan, { text: report }));
  const summary = await made.json() as { id: string; sourceLabel: string; issues: { title: string; costRange: string | null }[] };
  assert.equal(made.status, 201);
  assert.match(summary.sourceLabel, /Rule-based/);
  assert.equal(summary.issues[0].costRange, "$1,800 to $2,400");
  assert.equal(summary.issues[1].costRange, null);
  const edited = await ctx.app.request(`/dealsteward/deals/deal_ds_jasmine/inspection-summary/${summary.id}`, send("PUT", jordan, { repairRequest: "Please review the roof item. This is our own note, not a form." }));
  assert.equal(edited.status, 200);
  const repair = await ctx.app.request(`/dealsteward/deals/deal_ds_jasmine/inspection-summary/${summary.id}/repair-draft`, { method: "POST", headers: auth(jordan) });
  const repairText = await repair.text();
  assert.equal(repair.status, 201, repairText);
  const repairBody = JSON.parse(repairText) as { status: string; sent: boolean; aiDraft: boolean };
  assert.equal(repairBody.status, "draft");
  assert.equal(repairBody.sent, false);
  assert.equal(repairBody.aiDraft, true);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_jasmine/inspection-summary", { headers: auth(priya) })).status, 404);

  const off = await (await ctx.app.request("/dealsteward/deals/deal_ds_jasmine/status-updates", { headers: auth(jordan) })).json() as { enabled: boolean };
  assert.equal(off.enabled, false);
  await ctx.app.request("/dealsteward/deals/deal_ds_jasmine/status-updates", send("PUT", jordan, { enabled: true }));
  const queued = await (await ctx.app.request("/dealsteward/automation/status-updates", { method: "POST", headers: auth(jordan) })).json() as { sent: boolean; drafts: { dealId: string; status: string }[] };
  assert.equal(queued.sent, false);
  assert.equal(queued.drafts.every((row) => row.status === "draft"), true);
  assert.equal(queued.drafts.some((row) => row.dealId === "deal_ds_magnolia"), false);

  const voice = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/voice-notes/preview", send("POST", jordan, { transcript: "Call Ada tomorrow about the inspection." }));
  const preview = await voice.json() as { saved: boolean; sourceLabel: string; tasks: { dueDate: string; quote: string }[]; followUp: { body: string } };
  assert.equal(preview.saved, false);
  assert.match(preview.sourceLabel, /Rule-based|No audio/);
  assert.match(preview.tasks[0].quote, /tomorrow/);
  assert.match(preview.tasks[0].dueDate, /^\d{4}-\d{2}-\d{2}$/);
  const tasksBefore = ctx.db.prepare(`SELECT COUNT(*) AS n FROM deal_checklist_items WHERE deal_id = 'deal_ds_buyer'`).get() as { n: number };
  const confirmed = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/voice-notes/confirm", send("POST", jordan, preview));
  const saved = await confirmed.json() as { saved: boolean; sent: boolean; followUp: { status: string } };
  assert.equal(saved.saved, true);
  assert.equal(saved.sent, false);
  assert.equal(saved.followUp.status, "draft");
  const tasksAfter = ctx.db.prepare(`SELECT COUNT(*) AS n FROM deal_checklist_items WHERE deal_id = 'deal_ds_buyer'`).get() as { n: number };
  assert.equal(tasksAfter.n, tasksBefore.n + 1);
  const audio = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/voice-notes/preview", send("POST", jordan, { audioBase64: Buffer.from("not-audio").toString("base64"), contentType: "audio/webm" }))).json() as { needsTranscript: boolean; sourceLabel: string };
  assert.equal(audio.needsTranscript, true);
  assert.match(audio.sourceLabel, /No audio transcription|demo stays on built-in rules/);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_buyer/voice-notes/preview", send("POST", priya, { transcript: "secret" }))).status, 404);
});

test("new leads get a scored draft, listing kits flag fair housing, and feedback links need no login", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const lead = await ctx.app.request("/dealsteward/webhooks/inbound/lead", send("POST", jordan, { name: "Quinn Sample", phone: "9045550199", email: "quinn.sample@example.com", notes: "Preapproved and ready to write this week", source: "Website" }));
  const created = await lead.json() as { dealId: string; leadScore: string; draftId: string; sent: boolean };
  assert.equal(lead.status, 201);
  assert.equal(created.leadScore, "hot");
  assert.equal(created.sent, false);
  const row = ctx.db.prepare(`SELECT status, ai_draft FROM deal_messages WHERE id = ?`).get(created.draftId) as { status: string; ai_draft: number };
  assert.equal(row.status, "draft");
  assert.equal(row.ai_draft, 1);
  const inbox = await (await ctx.app.request("/dealsteward/leads", { headers: auth(jordan) })).json() as { leads: { dealId: string; score: string; reply: string | null }[] };
  assert.equal(inbox.leads.some((item) => item.dealId === created.dealId && item.score === "hot" && item.reply), true);
  const priyaInbox = await (await ctx.app.request("/dealsteward/leads", { headers: auth(priya) })).json() as { leads: { dealId: string }[] };
  assert.equal(priyaInbox.leads.some((item) => item.dealId === created.dealId), false);
  const seeded = await (await ctx.app.request("/dealsteward/leads", { headers: auth(jordan) })).json() as { leads: { name: string; score: string }[] };
  assert.equal(seeded.leads.some((item) => item.name === "Riley Nguyen" && item.score === "cold"), true);

  const pack = await ctx.app.request("/dealsteward/deals/deal_ds_jasmine/listing-packs", send("POST", jordan, { propertyFacts: { beds: 3, baths: 2, address: "55 Jasmine Court" } }));
  const packId = ((await pack.json()) as { pack: { id: string } }).pack.id;
  const kit = await ctx.app.request(`/dealsteward/listing-packs/${packId}/kit`, send("POST", jordan, { notes: "perfect for families, no children" }));
  const kitBody = await kit.json() as { kit: { sourceLabel: string; flags: { phrase: string }[]; openHouseInvite: string } };
  assert.match(kitBody.kit.sourceLabel, /Rule-based/);
  assert.equal(kitBody.kit.flags.some((flag) => /families|children/i.test(flag.phrase)), true);
  const saved = await ctx.app.request(`/dealsteward/listing-packs/${packId}/kit`, send("PUT", jordan, { mlsRemarks: "Adults only community near the church.", posts: [], flyer: "55 Jasmine Court", openHouseInvite: "Come by Saturday." }));
  const flagged = await saved.json() as { kit: { flags: { reason: string }[] } };
  assert.equal(flagged.kit.flags.length > 0, true);
  assert.equal((await ctx.app.request(`/dealsteward/listing-packs/${packId}/kit`, send("POST", priya, {}))).status, 404);

  const link = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/feedback-links", send("POST", jordan, {}));
  const linked = await link.json() as { path: string; sent: boolean; draft: { status: string } | null };
  assert.equal(link.status, 201);
  assert.equal(linked.sent, false);
  assert.equal(linked.draft?.status, "draft");
  const token = linked.path.split("/").pop();
  const form = await ctx.app.request(`/showing-feedback/${token}`);
  assert.equal(form.status, 200);
  assert.equal(form.headers.get("www-authenticate"), null);
  const posted = await ctx.app.request(`/showing-feedback/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ interestLevel: "high", priceOpinion: "at asking", conditionRating: "good", notes: "Loved the kitchen." }) });
  assert.equal(posted.status, 201);
  const summary = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/feedback/summary", { headers: auth(jordan) })).json() as { paragraph: string; priceSignals: string[]; sourceLabel: string };
  assert.match(summary.paragraph, /Seagrape|showing/i);
  assert.equal(summary.priceSignals.includes("at asking"), true);
  assert.match(summary.sourceLabel, /Rule-based/);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_buyer/feedback/summary", { headers: auth(priya) })).status, 404);
});

test("Ask stays on the signed-in files, and the calendar feed can be revoked", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const closing = await (await ctx.app.request("/dealsteward/ask", send("POST", jordan, { question: "Which of my deals close this month?" }))).json() as { answer: string; citations: { href: string; label: string }[]; known: boolean };
  assert.equal(closing.known, true);
  assert.match(closing.answer, /Jasmine/);
  assert.equal(closing.answer.includes("Magnolia"), false);
  assert.equal(closing.answer.includes("Palmetto"), false);
  assert.equal(closing.citations.every((item) => item.href.startsWith("/deals/")), true);
  const missing = await (await ctx.app.request("/dealsteward/ask", send("POST", jordan, { question: "What's still missing on 18 Seagrape?" }))).json() as { answer: string; citations: { href: string }[] };
  assert.match(missing.answer, /Seagrape/);
  assert.match(missing.answer, /missing/i);
  assert.equal(missing.citations[0].href, "/deals/deal_ds_buyer");
  const leak = await (await ctx.app.request("/dealsteward/ask", send("POST", priya, { question: "Which of my deals close this month on Seagrape?" }))).json() as { known: boolean; answer: string };
  assert.equal(leak.known, false);
  assert.equal(leak.answer.includes("Seagrape"), false);

  const feed = await (await ctx.app.request("/dealsteward/calendar/feed", { method: "POST", headers: auth(jordan) })).json() as { path: string };
  const ics = await (await ctx.app.request(feed.path)).text();
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /Seagrape/);
  assert.equal(ics.includes("Palmetto"), false);
  const priyaFeed = await (await ctx.app.request("/dealsteward/calendar/feed", { method: "POST", headers: auth(priya) })).json() as { path: string };
  const priyaIcs = await (await ctx.app.request(priyaFeed.path)).text();
  assert.equal(priyaIcs.includes("Seagrape"), false);
  await ctx.app.request("/dealsteward/calendar/feed/revoke", { method: "POST", headers: auth(jordan) });
  assert.equal((await ctx.app.request(feed.path)).status, 404);
  const again = await (await ctx.app.request("/dealsteward/calendar/feed/regenerate", { method: "POST", headers: auth(jordan) })).json() as { path: string };
  assert.notEqual(again.path, feed.path);
  assert.equal((await ctx.app.request(again.path)).status, 200);
});

test("a configured model that is over the daily cap or blocked in demo falls back to rules", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const previous = {
    provider: process.env.AI_PROVIDER,
    key: process.env.AI_API_KEY,
    model: process.env.AI_MODEL,
    cap: process.env.AI_DAILY_QUESTION_CAP,
    demo: process.env.DEMO_MODE,
    live: process.env.AI_LIVE_IN_DEMO,
  };
  try {
    process.env.AI_PROVIDER = "openai_compatible";
    process.env.AI_API_KEY = "sk-test";
    process.env.AI_MODEL = "gpt-test";
    process.env.AI_DAILY_QUESTION_CAP = "1";
    process.env.AI_LIVE_IN_DEMO = "1";
    delete process.env.DEMO_MODE;
    ctx.db.prepare(`INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES ('ask_ds_cap', 'co_ds_demo', 'usr_ds_jordan', 'cap', '[]', 'demo', ?)`).run(ctx.now.value.toISOString());
    const capped = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/contract-read", send("POST", jordan, { text: "Buyer: Ada Morales\nEffective Date: 2026-12-01\n" }))).json() as { sourceLabel: string; fields: { buyer: string } };
    assert.match(capped.sourceLabel, /limit/);
    assert.equal(capped.fields.buyer, "Ada Morales");
    delete process.env.AI_LIVE_IN_DEMO;
    process.env.DEMO_MODE = "1";
    const blocked = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/contract-read", send("POST", jordan, { text: "Buyer: Ada Morales\nSeller: Chris Dalton\n" }))).json() as { sourceLabel: string };
    assert.match(blocked.sourceLabel, /demo stays on built-in rules/);
  } finally {
    const restore = (key: string, value: string | undefined) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
    restore("AI_PROVIDER", previous.provider);
    restore("AI_API_KEY", previous.key);
    restore("AI_MODEL", previous.model);
    restore("AI_DAILY_QUESTION_CAP", previous.cap);
    restore("DEMO_MODE", previous.demo);
    restore("AI_LIVE_IN_DEMO", previous.live);
  }
});
