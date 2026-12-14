import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { FORM_LIBRARY } from "@serviceprolink/shared";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { auth, createContext } from "./helpers";

async function textFieldPdf(): Promise<string> {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Brokerage upload", { x: 50, y: 760, size: 12, font });
  const form = doc.getForm();
  form.createTextField("Seller").addToPage(page, { x: 50, y: 700, width: 240, height: 18 });
  form.createTextField("Buyer").addToPage(page, { x: 50, y: 670, width: 240, height: 18 });
  form.createTextField("PropertyAddress").addToPage(page, { x: 50, y: 640, width: 360, height: 18 });
  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save()).toString("base64");
}

async function flatPdf(): Promise<string> {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Brokerage scan with no fields");
  return Buffer.from(await doc.save()).toString("base64");
}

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

test("a brokerage PDF is filled from the selected deal, and a flat PDF becomes a field summary", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona: "maya" }) });
  const token = ((await opened.json()) as { token: string }).token;
  const headers = { ...auth(token), "content-type": "application/json" };

  const uploaded = await ctx.app.request("/dealsteward/form-library/frbar-asis-7/licensed-copy", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "harbor-asis.pdf", contentType: "application/pdf", fileBase64: await textFieldPdf(), dealId: "deal_ds_marsh" }),
  });
  const uploadBody = await uploaded.json() as { fillable: boolean; document: { fileUrl: string } };
  assert.equal(uploaded.status, 201, JSON.stringify(uploadBody));
  assert.equal(uploadBody.fillable, true);

  const marsh = await (await ctx.app.request("/dealsteward/deals/deal_ds_marsh/autofill/preview", { method: "POST", headers, body: JSON.stringify({ formId: "frbar-asis-7" }) })).json() as { mode: string; canApply: boolean; fields: { key: string; value: string }[] };
  const seagrape = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/autofill/preview", { method: "POST", headers, body: JSON.stringify({ formId: "frbar-asis-7" }) })).json() as { mode: string; fields: { key: string; value: string }[] };
  assert.equal(marsh.mode, "licensed_upload");
  assert.equal(marsh.canApply, true);
  assert.equal(marsh.fields.find((field) => field.key === "seller")?.value, "Helen Marsh");
  assert.match(marsh.fields.find((field) => field.key === "address")?.value ?? "", /220 Marsh View Lane/);
  assert.equal(seagrape.fields.find((field) => field.key === "buyer")?.value, "Ada Morales");
  assert.match(seagrape.fields.find((field) => field.key === "address")?.value ?? "", /Seagrape/);
  assert.notEqual(marsh.fields.find((field) => field.key === "address")?.value, seagrape.fields.find((field) => field.key === "address")?.value);

  const draft = await ctx.app.request("/dealsteward/deals/deal_ds_marsh/autofill", { method: "POST", headers, body: JSON.stringify({ formId: "frbar-asis-7" }) });
  const saved = await draft.json() as { document: { fileUrl: string }; notice: string };
  assert.equal(draft.status, 201, JSON.stringify(saved));
  assert.match(saved.notice, /form fields/);
  const file = await ctx.app.request(saved.document.fileUrl, { headers: auth(token) });
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-type") ?? "", /pdf/);
  assert.match(file.headers.get("content-disposition") ?? "", /inline/);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.includes("STANDARDS FOR REAL ESTATE TRANSACTIONS"), false);
  const filled = await PDFDocument.load(bytes);
  assert.equal(filled.getForm().getTextField("Seller").getText(), "Helen Marsh");
  assert.match(filled.getForm().getTextField("PropertyAddress").getText() ?? "", /220 Marsh View Lane/);

  const flat = await ctx.app.request("/dealsteward/form-library/frbar-7/licensed-copy", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "flat-scan.pdf", contentType: "application/pdf", fileBase64: await flatPdf(), dealId: "deal_ds_buyer" }),
  });
  assert.equal((await flat.json() as { fillable: boolean }).fillable, false);
  const flatPreview = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/autofill/preview", { method: "POST", headers, body: JSON.stringify({ formId: "frbar-7" }) })).json() as { mode: string; notice: string; canApply: boolean };
  assert.equal(flatPreview.mode, "licensed_flat");
  assert.equal(flatPreview.canApply, true);
  assert.match(flatPreview.notice, /no fillable fields/);
  const summary = await ctx.app.request("/dealsteward/deals/deal_ds_buyer/autofill", { method: "POST", headers, body: JSON.stringify({ formId: "frbar-7" }) });
  const summaryBody = await summary.json() as { document: { fileUrl: string } };
  assert.equal(summary.status, 201, JSON.stringify(summaryBody));
  const summaryFile = Buffer.from(await (await ctx.app.request(summaryBody.document.fileUrl, { headers: auth(token) })).arrayBuffer());
  assert.match(summaryFile.toString("latin1"), /Seagrape/);
  assert.equal(summaryFile.includes("STANDARDS FOR REAL ESTATE TRANSACTIONS"), false);
});
