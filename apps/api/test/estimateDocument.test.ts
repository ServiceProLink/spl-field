import assert from "node:assert/strict";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

// Costs on the sample estimate: unit cost $2.10 x 400 sq ft = $840, profit $1,760. A distinctive extra cost is set below.
const COST_TEXT = /unit cost|total cost|\bcost\b|profit|\$2\.10|\b2\.10\b|\$840(?:\.00)?|\b840\.00\b|3\.1416|\$1,760/i;
const OLD_CURE = /walk on (?:the floor|it) (?:after|in) 24|drive on it (?:after|in) 48/i;
// "No signature needed." is fine; a signature line, a "Signature:" field or a "Signed by" stamp is not.
const SIGNATURE = /signature:|signature line|sign here|signed by|x_{3,}|_{6,}|<canvas/i;

async function setupSample() {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  const detail = (await (await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) })).json()) as { estimate: { options: { id: string; lines: Record<string, unknown>[] }[] } };
  const option = detail.estimate.options[0]!;
  // Two lines with descriptions/colors/units, a military discount, tax, deposit and a valid-until date.
  const patched = await ctx.app.request("/estimates/est_casey", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({
      optionId: option.id,
      lines: [
        { ...option.lines[0], description: "Grind, crack fill, base coat, full flake broadcast, polyaspartic clear.", color: "Domino" },
        { kind: "service", name: "Stair tread and riser", qty: 3, unit: "each", unitPrice: 85, unitCost: 3.1416 },
      ],
      taxRate: 7.5,
      discountName: "Military / Veteran discount",
      discountAmount: 100,
      depositAmount: 500,
      expirationDate: "2026-12-31",
      summary: "Two-car garage. Sample estimate, not a real customer.",
      privateNotes: "INTERNAL ONLY: gate code 1234",
    }),
  });
  assert.equal(patched.status, 200, await patched.clone().text());
  // Company "After your install" note with the approved cure times, and payment terms.
  const settings = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({ estimateCareNote: "Light foot traffic: 24 hours\nLightweight items: 24 hours\nFull use: 48–72 hours", estimatePaymentTerms: "[Placeholder: payment terms]" }),
  });
  assert.equal(settings.status, 200);
  return { ctx, owner };
}

test("customer estimate page: branded header, dates, customer + job address, line items with units, discount, tax, total, deposit, terms, thank-you; no costs, no signature", async () => {
  const { ctx } = await setupSample();
  const response = await ctx.app.request("/public/estimates/pubcaseysample/page");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/, "mobile-first viewport");
  assert.match(html, /Sample Coatings Co/);
  assert.match(html, /\(850\) 555-0140/);
  assert.match(html, /href="tel:8505550140"/);
  assert.match(html, /<div class="num">EST-1001<\/div>/);
  assert.match(html, /<dt>Date<\/dt><dd>Oct 22, 2026<\/dd>/);
  assert.match(html, /<dt>Valid until<\/dt><dd>Dec 31, 2026<\/dd>/);
  assert.match(html, /Prepared for<\/div><div class="big">Casey Sample/);
  assert.match(html, /Job address<\/div><div>10 Demo Lane<\/div><div>Pensacola, FL 32501<\/div>/);
  assert.match(html, /Project overview/);
  assert.match(html, /400 sq ft/);
  assert.match(html, /\$6\.50 \/ sq ft/);
  assert.match(html, /Color: <strong>Domino<\/strong>/);
  assert.match(html, />3<\/div>/, "qty for an each-priced line has no unit");
  assert.match(html, /\$85\.00 each/);
  // 400 x 6.50 + 3 x 85 = 2,855; less 100 = 2,755; tax 7.5% = 206.63; total 2,961.63
  assert.match(html, /Subtotal<\/td><td>\$2,855\.00/);
  assert.match(html, /Military \/ Veteran discount<\/td><td>-\$100\.00/);
  assert.match(html, /Tax \(7\.5%\)<\/td><td>\$206\.63/);
  assert.match(html, /Total<\/td><td>\$2,961\.63/);
  assert.match(html, /Deposit due at approval<\/td><td>\$500\.00/);
  assert.match(html, /Balance after deposit<\/td><td>\$2,461\.63/);
  // Owner placeholders in brackets never reach the customer.
  assert.doesNotMatch(html, /\[Placeholder/);
  assert.match(html, /After your install/);
  assert.match(html, /Light foot traffic: 24 hours<br>Lightweight items: 24 hours<br>Full use: 48–72 hours/);
  assert.match(html, /href="http:\/\/api\.test\/public\/companies\/sample-coatings\/terms\/v\/\d+"/, "terms link pinned to a version");
  assert.match(html, /Thank you for choosing|Sample Coatings Co installs practice floors/);
  // Standalone page (old links) shows the approve button that opens the web approval page.
  assert.match(html, /<a class="btn" href="http:\/\/web\.test\/e\/pubcaseysample">Review &amp; approve estimate<\/a>/);
  assert.equal(COST_TEXT.test(html), false, html.match(COST_TEXT)?.[0]);
  assert.equal(html.includes("INTERNAL ONLY"), false, "private notes never shown");
  assert.equal(SIGNATURE.test(html), false, "no signature line");
  assert.equal(OLD_CURE.test(html), false);
});

test("embedded page (inside the approval page) reports its height and has no second approve button", async () => {
  const { ctx } = await setupSample();
  const html = await (await ctx.app.request("/public/estimates/pubcaseysample/page?embed=1")).text();
  assert.match(html, /spl-estimate-height/);
  assert.equal(html.includes('class="btn"'), false);
  assert.match(html, /Approving this estimate online means you agree to the Sample Coatings Co/);
});

test("approved estimate shows an approval banner and marks the chosen option; declined shows a declined banner", async () => {
  const { ctx } = await setupSample();
  const approved = await ctx.app.request("/public/estimates/pubcaseysample/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: "opt_casey_1" }) });
  if (approved.status !== 200) {
    const pub = (await (await ctx.app.request("/public/estimates/pubcaseysample")).json()) as { estimate: { options: { id: string }[] } };
    const retry = await ctx.app.request("/public/estimates/pubcaseysample/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: pub.estimate.options[0]!.id }) });
    assert.equal(retry.status, 200);
  }
  const html = await (await ctx.app.request("/public/estimates/pubcaseysample/page")).text();
  assert.match(html, /class="banner ok"><strong>Approved<\/strong> on .* CT/);
  assert.match(html, /<span class="pill ok">Approved<\/span>/);
  assert.equal(html.includes('class="btn"'), false, "no approve button once approved");
  assert.equal(SIGNATURE.test(html), false);
  const pdf = Buffer.from(await (await ctx.app.request("/public/estimates/pubcaseysample/document.pdf")).arrayBuffer()).toString("latin1");
  assert.match(pdf, /Approved online/);
  assert.equal(SIGNATURE.test(pdf), false);

  const other = await setupSample();
  const declined = await other.ctx.app.request("/public/estimates/pubcaseysample/decline", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Sample reason: waiting until spring." }) });
  assert.equal(declined.status, 200);
  const declinedHtml = await (await other.ctx.app.request("/public/estimates/pubcaseysample/page")).text();
  assert.match(declinedHtml, /class="banner muted"><strong>Declined<\/strong>/);
  assert.match(declinedHtml, /Sample reason: waiting until spring\./);
  assert.equal(declinedHtml.includes('class="btn"'), false);
});

test("send preview: polished email (logo URL, line items, totals, approve button, PDF + terms links) and a short text; nothing is recorded or sent", async () => {
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  const { ctx, owner } = await setupSample();
  const before = (await (await ctx.app.request("/outbox", { headers: auth(owner.token) })).json()) as { messages: unknown[] };
  const response = await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(owner.token) });
  const preview = (await response.json()) as { email: { subject: string; body: string; html: string }; text: { body: string }; outbound: string };
  assert.equal(response.status, 200);
  assert.equal(preview.outbound, "blocked");
  const html = preview.email.html;
  assert.equal(preview.email.subject, "Estimate EST-1001 from Sample Coatings Co");
  assert.match(html, /<img alt="Sample Coatings Co" src="http:\/\/api\.test\/public\/companies\/sample-coatings\/logo"/);
  assert.match(html, /Your estimate is ready/);
  assert.match(html, /Hi Casey,/);
  assert.match(html, /400 sq ft × \$6\.50 \/ sq ft/);
  assert.match(html, /Military \/ Veteran discount/);
  assert.match(html, /\$2,961\.63/);
  assert.match(html, /Deposit due at approval/);
  assert.match(html, /<a href="http:\/\/web\.test\/e\/pubcaseysample"[^>]*>Review &amp; approve estimate<\/a>/);
  assert.match(html, /public\/estimates\/pubcaseysample\/document\.pdf/);
  assert.match(html, /Terms and Conditions/);
  assert.match(html, /Valid until:<\/strong> Dec 31, 2026/);
  assert.equal(COST_TEXT.test(html), false, html.match(COST_TEXT)?.[0]);
  assert.equal(html.includes("INTERNAL ONLY"), false);
  assert.equal(SIGNATURE.test(html), false);
  assert.equal(COST_TEXT.test(preview.email.body), false);

  const sms = preview.text.body;
  assert.equal(
    sms,
    "Hi Casey, your estimate EST-1001 from Sample Coatings Co is ready. Review and approve it here:\nhttp://web.test/e/pubcaseysample\n\nQuestions? Call (850) 555-0140.\n\nReply STOP to opt out",
  );
  assert.ok(sms.length < 320, `text stays short (${sms.length})`);
  assert.equal(/\$/.test(sms), false, "no prices or costs in the text");
  assert.equal(/terms/i.test(sms), false, "no separate terms link in the text");
  const after = (await (await ctx.app.request("/outbox", { headers: auth(owner.token) })).json()) as { messages: unknown[] };
  assert.equal(after.messages.length, before.messages.length, "preview records nothing");
  assert.equal(ctx.ghl.messages.length, 0);
  if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
  else process.env.GHL_ALLOW_OUTBOUND = previous;
});

test("the recorded send uses the same email and text as the preview, stays blocked, and the crew can't preview", async () => {
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  const { ctx, owner } = await setupSample();
  const preview = (await (await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(owner.token) })).json()) as { email: { html: string }; text: { body: string } };
  const sent = (await (await ctx.app.request("/estimates/est_casey/send", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ email: true, text: true }) })).json()) as { outbound: string; messages: { status: string; body: string }[] };
  assert.equal(sent.outbound, "blocked");
  assert.ok(sent.messages.every((message) => message.status === "blocked"));
  assert.match(sent.messages.find((message) => message.body.startsWith("Hi Casey, your estimate"))?.body ?? "", /Sample Coatings Co: Reply STOP to opt out, HELP for help/);
  const outbox = (await (await ctx.app.request("/outbox", { headers: auth(owner.token) })).json()) as { messages: { channel: string; html: string | null }[] };
  assert.equal(outbox.messages.find((message) => message.channel === "email")?.html, preview.email.html);
  assert.equal(ctx.ghl.messages.length, 0);
  const crew = await login(ctx.app, "lukekeenum@gmail.com");
  assert.equal((await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(crew.token) })).status, 403, "crew cannot preview customer messages");
  if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
  else process.env.GHL_ALLOW_OUTBOUND = previous;
});

test("estimate PDF: real layout with header, dates, line items, discount, tax, total, deposit, care note; no costs, no signature", async () => {
  const { ctx } = await setupSample();
  const response = await ctx.app.request("/public/estimates/pubcaseysample/document.pdf");
  const pdf = Buffer.from(await response.arrayBuffer()).toString("latin1");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.match(response.headers.get("content-disposition") ?? "", /EST-1001\.pdf/);
  assert.match(pdf, /^%PDF-1\.4/);
  assert.match(pdf, /\/BaseFont \/Helvetica-Bold/);
  for (const text of ["ESTIMATE", "EST-1001", "Valid until: Dec 31, 2026", "PREPARED FOR", "JOB ADDRESS", "Casey Sample", "400 sq ft", "$6.50", "Military / Veteran discount", "-$100.00", "Tax \\(7.5%\\)", "$2,961.63", "Deposit due at approval: $500.00", "AFTER YOUR INSTALL", "Light foot traffic: 24 hours", "Terms and Conditions"]) {
    assert.ok(pdf.includes(text), `PDF has ${text}`);
  }
  assert.equal(COST_TEXT.test(pdf), false, pdf.match(COST_TEXT)?.[0]);
  assert.equal(pdf.includes("INTERNAL ONLY"), false);
  assert.equal(SIGNATURE.test(pdf), false);
  assert.match(pdf, /No signature needed/);
  assert.equal(OLD_CURE.test(pdf), false);
});

test("company logo is served as an image for email clients", async () => {
  const ctx = createContext();
  const response = await ctx.app.request("/public/companies/sample-coatings/logo");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^image\//);
  assert.equal((await ctx.app.request("/public/companies/no-such-company/logo")).status, 404);
});

test("Fortress estimates show (850) 860-1181 and never the old 549-9585 number", async () => {
  const ctx = createContext();
  const office = await login(ctx.app, DAWN_EMAIL);
  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(office.token),
    body: JSON.stringify({ firstName: "Sample", lastName: "Phonecheck", address1: "100 Demo Way", city: "Gulf Breeze", state: "FL", postalCode: "32563", email: "sample@example.com", phone: "+18505550111" }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const { estimate } = (await created.json()) as { estimate: { id: string; publicToken: string } };
  const page = await (await ctx.app.request(`/public/estimates/${estimate.publicToken}/page`)).text();
  assert.match(page, /\(850\) 860-1181/);
  assert.equal(/549-9585|5499585/.test(page), false);
  const preview = (await (await ctx.app.request(`/estimates/${estimate.id}/send-preview`, { headers: auth(office.token) })).json()) as { email: { html: string }; text: { body: string } };
  assert.match(preview.text.body, /Questions\? Call \(850\) 860-1181\./);
  assert.match(preview.email.html, /\(850\) 860-1181/);
  assert.equal(/549-9585/.test(preview.email.html + preview.text.body), false);
  const pdf = Buffer.from(await (await ctx.app.request(`/public/estimates/${estimate.publicToken}/document.pdf`)).arrayBuffer()).toString("latin1");
  assert.ok(pdf.includes("\\(850\\) 860-1181"), "PDF has the Fortress phone");
  assert.equal(/549-9585/.test(pdf), false);
});

test("customer-facing seeds and templates never use the old 'walk 24 / drive 48' cure wording", async () => {
  const { JOB_COMPLETE_TEXT } = await import("@serviceprolink/shared");
  assert.equal(OLD_CURE.test(JOB_COMPLETE_TEXT), false);
  assert.match(JOB_COMPLETE_TEXT, /24 hours for light foot traffic, 24 hours for lightweight items and 48-72 hours for full use/);
  const ctx = createContext();
  const terms = await (await ctx.app.request("/public/companies/sample-coatings/terms")).text();
  assert.equal(OLD_CURE.test(terms), false);
});

test("if the web URL was never configured, the customer link falls back to the API estimate page (never a localhost link)", async () => {
  const { estimateLink } = await import("../src/services/office");
  const base = { publicApiUrl: "https://api.example.com" } as Parameters<typeof estimateLink>[0];
  const previous = process.env.PUBLIC_WEB_URL;
  delete process.env.PUBLIC_WEB_URL;
  assert.equal(estimateLink(base, "tok1"), "https://api.example.com/public/estimates/tok1/page");
  assert.equal(estimateLink({ ...base, publicWebUrl: "https://web.example.com/" }, "tok1"), "https://web.example.com/e/tok1");
  if (previous !== undefined) process.env.PUBLIC_WEB_URL = previous;
});
