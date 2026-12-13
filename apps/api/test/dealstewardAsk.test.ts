import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { DEALSTEWARD_FEEDBACK_TO } from "../src/dealsteward/productFeedback";
import { auth, createContext } from "./helpers";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

test("Ask stays inside the role, feedback is stored for admin, and a public form fills as a draft", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const maya = await session(ctx, "maya");

  const asked = await ctx.app.request("/dealsteward/ask", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ question: "What's due this week on Seagrape?" }) });
  const answer = await asked.json() as { answer: string; citations: { label: string; detail: string }[]; known: boolean };
  assert.equal(asked.status, 200);
  assert.equal(answer.known, true);
  assert.match(answer.answer, /Seagrape/);
  assert.match(answer.answer, /Due between \w{3}, \w{3} \d{1,2} and /);
  assert.equal(/\d{4}-\d{2}-\d{2}/.test(answer.answer), false);
  assert.equal(answer.citations.some((item) => `${item.label} ${item.detail}`.includes("deal_")), false);
  assert.equal(answer.citations.every((item) => item.label.includes("Seagrape")), true);

  const hidden = await (await ctx.app.request("/dealsteward/ask", { method: "POST", headers: { ...auth(priya), "content-type": "application/json" }, body: JSON.stringify({ question: "What's due this week on Seagrape?" }) })).json() as { answer: string; known: boolean };
  assert.equal(hidden.known, false);
  assert.equal(hidden.answer.includes("Seagrape"), false);
  assert.match(hidden.answer, /don't see a file/);

  const how = await (await ctx.app.request("/dealsteward/ask", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ question: "How do I add a vendor?" }) })).json() as { answer: string; actions: { href: string }[] };
  assert.match(how.answer, /Vendors/);
  assert.equal(how.actions.some((item) => item.href === "/people"), true);

  const saved = await ctx.app.request("/dealsteward/product-feedback", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ message: "The calendar arrow is hard to see.", category: "bug", page: "/calendar" }) });
  const feedback = await saved.json() as { notifyTo: string; notifyStatus: string };
  assert.equal(saved.status, 201);
  assert.equal(feedback.notifyTo, DEALSTEWARD_FEEDBACK_TO);
  assert.equal(feedback.notifyTo.includes("support@"), false);
  assert.equal(feedback.notifyStatus, "held_demo");
  assert.equal((await ctx.app.request("/dealsteward/product-feedback", { headers: auth(jordan) })).status, 403);
  const inbox = await (await ctx.app.request("/dealsteward/product-feedback", { headers: auth(maya) })).json() as { feedback: { message: string; notifyTo: string }[] };
  assert.equal(inbox.feedback.some((row) => row.message.includes("calendar arrow") && row.notifyTo === "admin@serviceprolink.io"), true);

  const preview = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/autofill/preview", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ formId: "fl-radon" }) });
  const filled = await preview.json() as { canApply: boolean; mode: string; fields: { key: string; value: string }[]; notice: string };
  assert.equal(preview.status, 200);
  assert.equal(filled.mode, "public");
  assert.equal(filled.canApply, true);
  assert.equal(filled.fields.find((field) => field.key === "address")?.value.includes("Seagrape"), true);
  assert.equal(filled.notice.toLowerCase().includes("standards for real estate"), false);
  const draft = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/autofill", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ formId: "fl-radon", fields: { buyer: "Ada Morales" } }) });
  assert.equal(draft.status, 201, await draft.clone().text());

  const licensed = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/autofill/preview", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ formId: "frbar-asis-7" }) })).json() as { mode: string; canApply: boolean; notice: string };
  assert.equal(licensed.mode, "licensed");
  assert.equal(licensed.canApply, false);
  assert.match(licensed.notice, /not stored/);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_buyer/autofill", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ formId: "frbar-asis-7" }) })).status, 409);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_seller/autofill/preview", { method: "POST", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ formId: "fl-radon" }) })).status, 404);
});
