import assert from "node:assert/strict";
import test from "node:test";
import { FORM_LIBRARY } from "@serviceprolink/shared";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { auth, createContext } from "./helpers";

test("the form library links out to Florida Realtors and does not store their contract text", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona: "jordan" }) });
  const token = ((await opened.json()) as { token: string }).token;
  const library = await ctx.app.request("/dealsteward/form-library", { headers: auth(token) });
  const body = await library.json() as { forms: { id: string; kind: string; officialSampleUrl: string | null; lines: string[] }[] };
  assert.equal(library.status, 200);
  const asis = body.forms.find((form) => form.id === "frbar-asis-7");
  assert.equal(asis?.kind, "licensed_placeholder");
  assert.match(asis?.officialSampleUrl ?? "", /floridarealtors\.org/);
  assert.equal(asis?.lines.length, 0);
  const joined = FORM_LIBRARY.filter((form) => form.kind === "licensed_placeholder").flatMap((form) => form.lines).join(" ");
  assert.equal(joined.includes("STANDARDS FOR REAL ESTATE TRANSACTIONS"), false);
  const radon = body.forms.find((form) => form.id === "fl-radon");
  assert.match(radon?.lines.join(" ") ?? "", /RADON GAS: Radon is a naturally occurring radioactive gas/);
  const attached = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/form-library/fl-radon", { method: "POST", headers: auth(token) });
  assert.equal(attached.status, 201, await attached.text());
  const docs = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/documents", { headers: auth(token) })).json() as { documents: { name: string }[] };
  assert.equal(docs.documents.some((doc) => doc.name.includes("Radon")), true);
  assert.equal((await ctx.app.request("/dealsteward/deals/deal_ds_seller/form-library/fl-radon", { method: "POST", headers: auth(token) })).status, 404);
});
