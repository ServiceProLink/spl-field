import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { HELP_ARTICLES, NON_HELP_ROUTES, lineText, searchHelp } from "../src/services/ai/helpGuide";
import { feedbackIntent } from "../src/services/feedback";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";
const WEB_APP = path.resolve(import.meta.dirname, "../../web/src/app");
const WEB_SRC = path.resolve(import.meta.dirname, "../../web/src");
const MOBILE_SRC = path.resolve(import.meta.dirname, "../../mobile/src");
const SECRET_KEYS = /^(profit|margin|unitCost|unit_cost|hourlyRate|hourly_rate|laborCost|labor|totalCost|expenses?)$/;

type AskOut = { answer: string; toolsUsed: { name: string; args: Record<string, unknown> }[]; actions: { id: string; kind: string; label: string; href?: string; path?: string; body?: Record<string, unknown>; confirm?: string }[]; blocks: any[]; readOnly: boolean };

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function routes(): string[] {
  return walk(WEB_APP)
    .filter((file) => file.endsWith(`${path.sep}page.tsx`))
    .map((file) => "/" + path.relative(WEB_APP, path.dirname(file)).split(path.sep).join("/"))
    .map((route) => (route === "/." || route === "/" ? "/" : route.replace(/\/$/, "")));
}

function noSecrets(value: unknown, where = "root"): void {
  if (Array.isArray(value)) return value.forEach((item, index) => noSecrets(item, `${where}[${index}]`));
  if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) {
    assert.equal(SECRET_KEYS.test(key), false, `leaked ${key} at ${where}`);
    noSecrets(child, `${where}.${key}`);
  }
}

test("help guide matches the real app: every link is a real screen, every quoted label exists, every staff screen is covered", () => {
  const all = new Set(routes());
  const covered = new Set<string>();
  const normal = (href: string) => href.split("?")[0].split("#")[0];
  const matches = (href: string) => all.has(normal(href)) || [...all].some((route) => new RegExp(`^${route.replace(/\[[^\]]+\]/g, "[^/]+")}$`).test(normal(href)));
  for (const article of HELP_ARTICLES) {
    assert.ok(matches(article.href), `${article.id}: ${article.href} is not a page in apps/web`);
    covered.add(normal(article.href));
    for (const extra of article.alsoCovers ?? []) {
      assert.ok(matches(extra), `${article.id}: alsoCovers ${extra} is not a page`);
      covered.add(normal(extra));
    }
    assert.ok(article.steps.length >= 2, `${article.id} has steps`);
  }
  const uncovered = [...all].filter((route) => !covered.has(route) && !NON_HELP_ROUTES.includes(route));
  assert.deepEqual(uncovered, [], "every screen is in the help guide or listed as not needing help");

  const source = [...walk(WEB_SRC), ...walk(MOBILE_SRC), path.resolve(import.meta.dirname, "../src/services/ai/ask.ts")].filter((file) => /\.(tsx|ts)$/.test(file)).map((file) => readFileSync(file, "utf8")).join("\n");
  const missing: string[] = [];
  for (const article of HELP_ARTICLES) for (const step of [...article.steps, ...(article.notes ?? [])].map(lineText)) for (const [, label] of step.matchAll(/"([^"]{2,60})"/g)) {
    const plain = label.replace(/\u2026|\.\.\.$/g, "").trim();
    if (!source.includes(plain) && !source.includes(plain.replace(/&/g, "&amp;"))) missing.push(`${article.id}: "${label}"`);
  }
  assert.deepEqual(missing, [], "quoted labels are the real labels in the web app");
});

test("help search finds the right article for common questions", () => {
  const top = (q: string) => searchHelp(q)[0]?.article.id;
  assert.equal(top("How do I mark an estimate as won?"), "estimate-won");
  assert.equal(top("how do I clock in"), "time-clock");
  assert.equal(top("where do I restore something I deleted"), "trash");
  assert.equal(top("how do I add a customer"), "customer-add");
  assert.equal(top("how do I import from housecall pro"), "hcp-import");
  assert.equal(top("how do I send a review request"), "review-requests");
  assert.equal(top("how do I make the AI rep wait for office approval"), "ai-rep");
  assert.equal(searchHelp("how do I bake a cake").length, 0);
  assert.equal(top("how do I give feedback?"), "send-feedback");
});

test("Ask how-to: click-by-click steps with a link; says so when a feature isn't in the app", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const ask = async (token: string, question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question }) })).json()) as AskOut;

  const won = await ask(dawn.token, "How do I mark an estimate as won?");
  assert.deepEqual(won.toolsUsed.map((tool) => tool.name), ["app_help"]);
  const steps = won.blocks.find((block) => block.type === "steps");
  assert.ok(steps, "steps block");
  assert.ok(steps.steps.some((step: string) => /Mark as won job/.test(step)));
  assert.ok(won.actions.some((action) => action.kind === "navigate" && action.href === steps.href));

  const payroll = await ask(dawn.token, "How do I run payroll?");
  assert.match(payroll.answer, /doesn't|does not|isn't|not in/i);
  assert.equal(payroll.blocks.filter((block) => block.type === "steps").length, 0);
  const unknown = await ask(dawn.token, "How do I bake a cake in the app?");
  assert.match(unknown.answer, /couldn't find that/);

  const crewProfit = await ask(crew.token, "How do I see job profit?");
  assert.match(crewProfit.answer, /only available to the owner/);
  assert.equal(crewProfit.blocks.length, 0, "no owner-only steps for crew");
});

test("Ask: 'how do I give feedback?' and variants answer with the feedback steps and a Send feedback button (no save)", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const ask = async (token: string, question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question, page: "/" }) })).json()) as AskOut;
  for (const [token, question] of [
    [owner.token, "how do I give feedback?"],
    [dawn.token, "How can I send feedback"],
    [dawn.token, "suggest a change"],
    [crew.token, "report a bug"],
    [crew.token, "feedback"],
    [owner.token, "Where do I leave a suggestion?"],
    [dawn.token, "how do I report a problem"],
  ] as const) {
    const out = await ask(token, question);
    assert.deepEqual(out.toolsUsed.map((tool) => tool.name), ["app_help"], question);
    const steps = out.blocks.find((block) => block.type === "steps");
    assert.equal(steps?.title, "Send feedback or a suggestion", question);
    const button = out.actions.find((action) => action.kind === "feedback");
    assert.equal(button?.label, "Send feedback", question);
  }
  assert.equal((ctx.db.prepare(`SELECT COUNT(*) AS n FROM feedback`).get() as { n: number }).n, 0, "asking how never saves feedback");
  const real = await ask(dawn.token, "Suggestion: add a feedback shortcut");
  assert.equal(real.actions[0]?.label, "Send to the owner", "a real suggestion still gets the confirm-to-send action");
});

test("Ask business data: company-scoped tools, owner-only cost/profit/pay with a polite refusal, never sends", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const ask = async (token: string, question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question }) })).json()) as AskOut;
  const outbox = () => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM outbox_messages`).get() as { n: number }).n;
  const before = outbox();

  const pipeline = await ask(dawn.token, "What's in the pipeline?");
  assert.deepEqual(pipeline.toolsUsed.map((tool) => tool.name), ["pipeline_summary"]);
  assert.match(pipeline.answer, /Pipeline: \d+ estimates/);
  const estimateNumber = (ctx.db.prepare(`SELECT number FROM estimates WHERE company_id = 'co_fortress' ORDER BY created_at LIMIT 1`).get() as { number: string }).number;
  const est = await ask(dawn.token, `Status of ${estimateNumber}`);
  assert.ok(est.toolsUsed.some((tool) => tool.name === "estimates"));
  assert.match(JSON.stringify(est.blocks), new RegExp(estimateNumber));
  const team = await ask(dawn.token, "Who is on the team?");
  assert.ok(team.toolsUsed.some((tool) => tool.name === "team"));
  noSecrets(team.blocks);
  const hours = await ask(dawn.token, "Hours worked this week");
  assert.ok(hours.toolsUsed.some((tool) => tool.name === "timesheets"));
  noSecrets(hours);
  const settings = await ask(dawn.token, "What are our business hours and lead sources?");
  assert.ok(settings.toolsUsed.some((tool) => tool.name === "business_settings"));
  const payments = await ask(dawn.token, "What payments came in this month?");
  assert.ok(payments.toolsUsed.some((tool) => tool.name === "payments"));

  // Polite refusals for owner-only numbers.
  for (const [token, question] of [
    [dawn.token, "What's our profit this month?"],
    [dawn.token, "What is Luke's pay rate?"],
    [dawn.token, "What's the unit cost of flake?"],
    [crew.token, "What was revenue last month?"],
    [crew.token, "What's our margin on FT-1107?"],
    [crew.token, "what's my hourly rate"],
  ] as const) {
    const out = await ask(token, question);
    assert.match(out.answer, /^Sorry, .* only visible to the owner/m, question);
    noSecrets(out);
  }
  const ownerPay = await ask(owner.token, "Hours and pay rates this week");
  assert.ok(ownerPay.toolsUsed.some((tool) => tool.name === "timesheets"));
  assert.doesNotMatch(ownerPay.answer, /only visible to the owner/);
  const ownerSchedule = await ask(owner.token, "What's on the schedule this week?");
  assert.ok(ownerSchedule.toolsUsed.some((tool) => tool.name === "schedule"));
  const ownerRevenue = await ask(owner.token, "What was revenue last month?");
  assert.match(ownerRevenue.answer, /\$/);

  // Crew can't use office data tools.
  const crewPipeline = await ask(crew.token, "What's in the pipeline?");
  assert.match(crewPipeline.answer, /for the office/);
  assert.equal(outbox(), before, "Ask never sends anything");
});

test("Ask is isolated between companies: tools never see another company's customers, estimates or team", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Zephyr Coatings", ownerName: "Quinlan Zephyrson", email: "quin@zephyr.example", password: "correct horse battery", phone: "(850) 555-0188", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
  });
  assert.equal(signup.status, 201);
  const other = (await signup.json()) as { token: string; companyId: string };
  const created = await ctx.app.request("/jobs", { method: "POST", headers: auth(other.token), body: JSON.stringify({ firstName: "Xanthe", lastName: "Quillfeather", phone: "(251) 555-0101", title: "Garage floor" }) });
  assert.ok(created.status < 300, `customer create ${created.status}`);
  const ask = async (token: string, question: string) => (await (await ctx.app.request("/ask", { method: "POST", headers: auth(token), body: JSON.stringify({ question }) })).json()) as AskOut;

  const fromFortress = await ask(dawn.token, "Look up Xanthe Quillfeather");
  assert.match(fromFortress.answer, /couldn't find a customer/);
  assert.doesNotMatch(JSON.stringify([fromFortress.blocks, fromFortress.actions]), /Quillfeather/);
  const fortressEstimates = await ask(dawn.token, "Show estimates for Quillfeather");
  assert.doesNotMatch(JSON.stringify(fortressEstimates.blocks), /Quillfeather/);
  const fortressTeam = await ask(dawn.token, "Who is on the team?");
  assert.doesNotMatch(JSON.stringify(fortressTeam), /Zephyrson/);
  const fortressSettings = await ask(dawn.token, "What are our company settings?");
  assert.doesNotMatch(JSON.stringify(fortressSettings), /Zephyr/);

  const fromOther = await ask(other.token, "Look up Xanthe Quillfeather");
  assert.match(JSON.stringify(fromOther.blocks), /Quillfeather/);
  const otherLookup = await ask(other.token, "Look up Morgan Sample");
  assert.match(otherLookup.answer, /couldn't find a customer/);
  assert.doesNotMatch(JSON.stringify([otherLookup.blocks, otherLookup.actions]), /Morgan/);
  const otherPipeline = await ask(other.token, "What's in the pipeline?");
  assert.match(otherPipeline.answer, /Pipeline: 0 estimates/);
  const otherTeam = await ask(other.token, "Who is on the team?");
  assert.doesNotMatch(JSON.stringify(otherTeam), /Dawn|Luke|Rick/);
  const otherSettings = await ask(other.token, "What are our company settings?");
  assert.match(otherSettings.answer, /Zephyr Coatings/);
  assert.doesNotMatch(JSON.stringify(otherSettings), /Fortress/);
});

test("Feedback: any role can send it (after a confirm tap), owner/SPL admin read it, no outbound, no cross-company", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const outbox = () => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM outbox_messages`).get() as { n: number }).n;
  const before = outbox();
  assert.equal(feedbackIntent("How do I add a customer?"), null);
  assert.equal(feedbackIntent("Suggestion: put the phone number on the job card"), "put the phone number on the job card");
  assert.ok(feedbackIntent("It would be nice if the schedule showed drive time"));

  const proposed = (await (await ctx.app.request("/ask", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ question: "Suggestion: put the phone number on the job card", page: "/jobs" }) })).json()) as AskOut;
  assert.equal((ctx.db.prepare(`SELECT COUNT(*) AS n FROM feedback`).get() as { n: number }).n, 0, "Ask doesn't save on its own");
  const action = proposed.actions.find((item) => item.id === "send-feedback")!;
  assert.equal(action.kind, "api");
  assert.equal(action.label, "Send to the owner");
  assert.ok(action.confirm);
  assert.deepEqual(action.body, { message: "put the phone number on the job card", page: "/jobs" });

  const sent = await ctx.app.request(action.path!, { method: "POST", headers: auth(dawn.token), body: JSON.stringify(action.body) });
  assert.equal(sent.status, 201);
  const confirmation = (await sent.json()) as { confirmation: string; feedback: { from: string; role: string; page: string } };
  assert.match(confirmation.confirmation, /saved for the owner/);
  assert.equal(confirmation.feedback.page, "/jobs");
  const crewSent = await ctx.app.request("/feedback", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ message: "Clock in button should be bigger", page: "/time" }) });
  assert.equal(crewSent.status, 201);
  assert.equal((await ctx.app.request("/feedback", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ message: "" }) })).status, 400);

  assert.equal((await ctx.app.request("/feedback", { headers: auth(dawn.token) })).status, 403);
  assert.equal((await ctx.app.request("/feedback", { headers: auth(crew.token) })).status, 403);
  const inbox = (await (await ctx.app.request("/feedback", { headers: auth(owner.token) })).json()) as { items: { id: string; from: string; role: string; page: string; message: string; status: string }[] };
  assert.equal(inbox.items.length, 2);
  const dawnItem = inbox.items.find((item) => item.page === "/jobs")!;
  assert.equal(dawnItem.role, "Office");
  assert.ok(dawnItem.from.length > 0);
  assert.equal(inbox.items.find((item) => item.page === "/time")!.role, "Field tech (lead)");
  assert.equal((await ctx.app.request(`/feedback/${dawnItem.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ status: "done" }) })).status, 403);
  assert.equal((await ctx.app.request(`/feedback/${dawnItem.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ status: "reviewed" }) })).status, 200);

  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Zephyr Coatings", ownerName: "Quinlan Zephyrson", email: "quin@zephyr.example", password: "correct horse battery", phone: "(850) 555-0188", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
  });
  const other = (await signup.json()) as { token: string };
  const otherInbox = (await (await ctx.app.request("/feedback", { headers: auth(other.token) })).json()) as { items: unknown[] };
  assert.equal(otherInbox.items.length, 0, "other company's owner sees none of Fortress's feedback");
  assert.equal((await ctx.app.request(`/feedback/${dawnItem.id}`, { method: "PATCH", headers: auth(other.token), body: JSON.stringify({ status: "done" }) })).status, 404);
  const scoped = (await (await ctx.app.request("/feedback?scope=all", { headers: auth(other.token) })).json()) as { items: unknown[] };
  assert.equal(scoped.items.length, 0, "scope=all only works for SPL admin");

  ctx.db.prepare(`UPDATE users SET platform_admin = 1 WHERE email = ?`).run("quin@zephyr.example");
  const admin = (await (await ctx.app.request("/feedback?scope=all", { headers: auth(other.token) })).json()) as { items: unknown[]; canSeeAll: boolean };
  assert.equal(admin.canSeeAll, true);
  assert.equal(admin.items.length, 2, "SPL admin sees all companies");
  const me = (await (await ctx.app.request("/auth/me", { headers: auth(dawn.token) })).json()) as { features: { feedbackInbox: boolean } };
  assert.equal(me.features.feedbackInbox, false);
  assert.equal(outbox(), before, "feedback sends no texts or emails");
});
