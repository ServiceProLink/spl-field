import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { addContractDays } from "@serviceprolink/shared";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { renderApprovedPdf } from "../src/dealsteward/pdf";
import { providerCalls, setProviderTransport, type ProviderCall } from "../src/dealsteward/providers";
import { auth, createContext } from "./helpers";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

function send(method: string, token: string, body?: unknown) {
  return { method, headers: { ...auth(token), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) };
}

test("contract dates roll forward, reads wait for confirmation, and closing waits on the broker", async () => {
  assert.equal(addContractDays("2026-12-22", 3, "calendar", "weekend_and_holiday"), "2026-12-28");
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const maya = await session(ctx, "maya");
  const priya = await session(ctx, "priya");

  const preview = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/dates/preview", send("POST", jordan, { effectiveDate: "2026-12-14", closingDate: "2027-01-15", inspectionDays: 10, dayBasis: "calendar", roll: "weekend_and_holiday" }) );
  const previewBody = await preview.json() as { disclaimer: string; planned: { type: string; dueDate: string }[]; changes: { type: string }[] };
  assert.equal(preview.status, 200);
  assert.match(previewBody.disclaimer, /Verify against your contract/);
  assert.equal(previewBody.planned.some((row) => row.type === "inspection"), true);
  const applied = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/dates/apply", send("POST", jordan, { effectiveDate: "2026-12-14", closingDate: "2027-01-15", inspectionDays: 10 }) );
  assert.equal(applied.status, 200);
  const undone = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/dates/undo", { method: "POST", headers: auth(jordan) });
  assert.equal(undone.status, 200);

  const pdf = renderApprovedPdf("Contract", ["Buyer: Ada Morales", "Seller: Helen Marsh", "Property: 18 Seagrape Lane", "Price: 425000", "Deposit: 5000", "Financing: Conventional", "Effective: 2026-12-14", "Closing: 2027-01-15", "Inspection days: 10"]);
  const read = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/contract-read", send("POST", jordan, { fileBase64: pdf.toString("base64") }) );
  const readBody = await read.json() as { readId: string; fields: { buyer: string }; applied: boolean };
  assert.equal(readBody.applied, false);
  assert.equal(readBody.fields.buyer, "Ada Morales");
  const before = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer", { headers: auth(jordan) })).json() as { deal: { purchasePrice: number | null } };
  const confirmed = await ctx.app.request(`/dealsteward/deals/deal_ds_buyer/contract-read/${readBody.readId}/apply`, send("POST", jordan, readBody.fields));
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const after = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer", { headers: auth(jordan) })).json() as { deal: { purchasePrice: number | null } };
  assert.notEqual(before.deal.purchasePrice, 425000);
  assert.equal(after.deal.purchasePrice, 425000);

  const blocked = await ctx.app.request("/dealsteward/deals/deal_ds_buyer", send("PATCH", jordan, { stage: "closed" }) );
  assert.equal(blocked.status, 409);
  const submitted = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/file-review/submit", { method: "POST", headers: auth(jordan) });
  assert.equal(submitted.status, 200);
  const approved = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/file-review/decide", send("POST", maya, { status: "approved" }) );
  assert.equal(approved.status, 200);
  const closed = await ctx.app.request("/dealsteward/deals/deal_ds_buyer", send("PATCH", jordan, { stage: "closed" }) );
  assert.equal(closed.status, 200);

  const saved = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/commission", send("PUT", jordan, { mode: "percent", grossPercent: 3, agentSplitPercent: 70, transactionFee: 395, capAmount: 15000 }) );
  assert.equal(saved.status, 200);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_buyer/commission", { headers: auth(priya) })).status, 404);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_buyer/commission/approve", { method: "POST", headers: auth(maya) })).status, 200);
  const cda = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/cda", { headers: auth(jordan) });
  assert.equal(cda.headers.get("content-type"), "application/pdf");
  const totals = await (await ctx.app.request("/dealsteward/commissions", { headers: auth(jordan) })).json() as { totals: { agentId: string }[] };
  assert.equal(totals.totals.every((row) => row.agentId === "usr_ds_jordan"), true);

  const share = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/share", send("POST", jordan, {}) )).json() as { token: string };
  const client = await (await ctx.app.request(`/client/${share.token}`)).json() as { wireWarning: string; agent: { name: string } };
  assert.match(client.wireWarning, /Never wire money based on an email/);
  assert.equal(client.agent.name, "Jordan Hale");
  assert.equal(JSON.stringify(client).includes("note"), false);

  const threads = JSON.stringify(await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/threads", { headers: auth(jordan) })).json());
  assert.match(threads, /Never wire money based on an email/);
  assert.match(threads, /short review/);

  const providers = await (await ctx.app.request("/dealsteward/integrations/providers", { headers: auth(maya) })).json() as { providers: { provider: string; configured: boolean; env: string[] }[] };
  const docusign = providers.providers.find((item) => item.provider === "docusign");
  assert.equal(docusign?.configured, false);
  assert.equal((await ctx.app.request("/dealsteward/integrations/providers/docusign/start", { headers: auth(maya) })).status, 404);
  const feed = await (await ctx.app.request("/dealsteward/calendar/feed", { method: "POST", headers: auth(jordan) })).json() as { path: string };
  const ics = await ctx.app.request(feed.path);
  assert.match(await ics.text(), /BEGIN:VCALENDAR/);
});

test("DocuSign stays on the brokerage account and copies the signed PDF back", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = await session(ctx, "maya");
  const jordan = await session(ctx, "jordan");
  const previous = {
    id: process.env.DOCUSIGN_CLIENT_ID,
    secret: process.env.DOCUSIGN_CLIENT_SECRET,
    redirect: process.env.DOCUSIGN_REDIRECT_URI,
    hook: process.env.DOCUSIGN_CONNECT_SECRET,
  };
  process.env.DOCUSIGN_CLIENT_ID = "ds-client";
  process.env.DOCUSIGN_CLIENT_SECRET = "ds-secret";
  process.env.DOCUSIGN_REDIRECT_URI = "https://example.com/callback";
  process.env.DOCUSIGN_CONNECT_SECRET = "connect-secret";
  setProviderTransport(async (call: ProviderCall) => {
    if (call.method === "DELETE") return { status: 500, body: "delete refused" };
    if (call.url.includes("/oauth/token")) return { status: 200, body: JSON.stringify({ access_token: "tok", refresh_token: "ref", expires_in: 3600 }) };
    if (call.url.includes("/oauth/userinfo")) return { status: 200, body: JSON.stringify({ accounts: [{ account_id: "acc_1", account_name: "Harbor Sample", base_uri: "https://demo.docusign.net", is_default: true }] }) };
    if (call.method === "POST" && call.url.endsWith("/envelopes")) return { status: 201, body: JSON.stringify({ envelopeId: "env_1" }) };
    if (call.url.endsWith("/envelopes/env_1")) return { status: 200, body: JSON.stringify({ status: "completed", completedDateTime: "2026-12-12T15:00:00.000Z" }) };
    if (call.url.includes("/documents/combined") || call.url.includes("/documents/certificate") || call.url.includes("/env_outside/documents")) return { status: 200, body: "", bytes: Buffer.from("%PDF-1.4 signed copy") };
    if (call.url.includes("status=completed")) return { status: 200, body: JSON.stringify({ envelopes: [{ envelopeId: "env_outside", emailSubject: "Outside signing", completedDateTime: "2026-12-01T00:00:00.000Z" }, { envelopeId: "env_1", emailSubject: "Deal document", completedDateTime: "2026-12-12T15:00:00.000Z" }] }) };
    return { status: 200, body: "{}" };
  });
  try {
    assert.equal((await ctx.app.request("/dealsteward/integrations/providers/docusign/start", { headers: auth(jordan) })).status, 403);
    const start = await (await ctx.app.request("/dealsteward/integrations/providers/docusign/start", { headers: auth(maya) })).json() as { url: string };
    assert.match(start.url, /client_id=ds-client/);
    const state = new URL(start.url).searchParams.get("state") || "";
    const callback = await ctx.app.request(`/dealsteward/integrations/oauth/docusign/callback?code=abc&state=${state}`);
    assert.equal(callback.status, 200);
    const sent = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/provider-signatures", send("POST", jordan, { provider: "docusign", title: "Seagrape contract", signers: [{ name: "Ada Morales", email: "ada.morales@example.com" }] }) );
    assert.equal(sent.status, 201, await sent.clone().text());
    const raw = JSON.stringify({ event: "envelope-completed", data: { accountId: "acc_1", envelopeId: "env_1", envelopeSummary: { status: "completed", completedDateTime: "2026-12-12T15:00:00.000Z" } } });
    const signature = createHmac("sha256", "connect-secret").update(raw).digest("base64");
    const hook = await ctx.app.request("/dealsteward/hooks/docusign", { method: "POST", headers: { "content-type": "application/json", "x-docusign-signature-1": signature }, body: raw });
    assert.equal(hook.status, 200, await hook.clone().text());
    const docs = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/documents", { headers: auth(jordan) })).json() as { documents: { name: string; signatureStatus: string | null; signedAt: string | null }[] };
    assert.equal(docs.documents.some((doc) => doc.name.includes("certificate of completion") && doc.signatureStatus === "signed"), true);
    assert.equal(docs.documents.some((doc) => doc.signatureStatus === "signed" && doc.signedAt?.startsWith("2026-12-12")), true);
    const listed = await (await ctx.app.request("/dealsteward/integrations/docusign/completed", { headers: auth(jordan) })).json() as { configured: boolean; items: { id: string }[] };
    assert.equal(listed.configured, true);
    assert.equal(listed.items.some((item) => item.id === "env_outside"), true);
    const imported = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/import/docusign", send("POST", jordan, { externalId: "env_outside" }) );
    assert.equal(imported.status, 200, await imported.clone().text());
    assert.equal(providerCalls().some((call) => call.method === "DELETE"), false);
    assert.equal((await ctx.app.request("/dealsteward/integrations/providers/docusign", send("DELETE", maya))).status, 200);
  } finally {
    setProviderTransport(null);
    process.env.DOCUSIGN_CLIENT_ID = previous.id;
    process.env.DOCUSIGN_CLIENT_SECRET = previous.secret;
    process.env.DOCUSIGN_REDIRECT_URI = previous.redirect;
    process.env.DOCUSIGN_CONNECT_SECRET = previous.hook;
  }
});
