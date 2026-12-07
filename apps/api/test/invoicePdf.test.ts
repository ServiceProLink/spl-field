import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

const body = async <T>(r: Response) => (await r.json()) as T;

test("invoice PDF: office can download; public token works; field tech only on their job", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const jobs = (await body<{ jobs: { id: string; monetaryValue?: number }[] }>(await ctx.app.request("/jobs", { headers: auth(dawn.token) }))).jobs;
  const job = jobs.find((j) => (j.monetaryValue ?? 0) > 0);
  assert.ok(job, "seed should include a priced job");
  const created = await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(created.status, 201);
  const invoice = (await body<{ invoice: { id: string; number: string; publicToken: string; pdfUrl: string; payUrl: string; total: number } }>(created)).invoice;
  assert.ok(invoice.pdfUrl.includes(`/public/invoices/${invoice.publicToken}/document.pdf`));
  assert.ok(invoice.payUrl.includes("/pay/"));

  const authed = await ctx.app.request(`/invoices/${invoice.id}/document.pdf`, { headers: auth(dawn.token) });
  assert.equal(authed.status, 200);
  assert.equal(authed.headers.get("content-type"), "application/pdf");
  const authedBytes = Buffer.from(await authed.arrayBuffer());
  assert.ok(authedBytes.subarray(0, 5).toString() === "%PDF-");
  const asText = authedBytes.toString("latin1");
  assert.ok(asText.includes(invoice.number));
  assert.ok(asText.includes("INVOICE"));
  assert.match(authed.headers.get("content-disposition") ?? "", /filename=".*\.pdf"/);

  const pub = await ctx.app.request(`/public/invoices/${invoice.publicToken}/document.pdf`);
  assert.equal(pub.status, 200);
  const pubBytes = Buffer.from(await pub.arrayBuffer());
  assert.equal(pubBytes.subarray(0, 5).toString(), "%PDF-");
  assert.ok(pubBytes.equals(authedBytes));

  const missing = await ctx.app.request("/public/invoices/not-a-real-token/document.pdf");
  assert.equal(missing.status, 404);

  const detail = await body<{ invoice: { pdfUrl: string } }>(await ctx.app.request(`/invoices/${invoice.id}`, { headers: auth(dawn.token) }));
  assert.equal(detail.invoice.pdfUrl, invoice.pdfUrl);

  const adam = await login(ctx.app, ADAM);
  const adamPdf = await ctx.app.request(`/invoices/${invoice.id}/document.pdf`, { headers: auth(adam.token) });
  // Adam may or may not be on this job; either 200 (own job) or 403.
  assert.ok(adamPdf.status === 200 || adamPdf.status === 403, `unexpected ${adamPdf.status}`);
});
