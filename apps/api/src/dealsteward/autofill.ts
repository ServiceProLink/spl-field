import { readFileSync } from "node:fs";
import { libraryForm } from "@serviceprolink/shared";
import { many, one } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { uploadDocument } from "./documents";
import { fillAcroTextFields, parseAcroFormFields, readAcroTextFields, renderSamplePdf } from "./pdf";
import { humanDate } from "./humanDate";
import { providerConfigured } from "./providers";

export type FillField = { key: string; label: string; value: string; source: string };

const PDF_FIELD_HINTS: { key: string; test: RegExp }[] = [
  { key: "buyer", test: /buyer/i },
  { key: "seller", test: /seller/i },
  { key: "address", test: /address|property|premises/i },
  { key: "price", test: /price|purchase/i },
  { key: "effective", test: /effective/i },
  { key: "closing", test: /clos(e|ing)/i },
  { key: "inspection", test: /inspect/i },
  { key: "agent", test: /agent|associate/i },
  { key: "brokerage", test: /broker|company/i },
];

function dealFields(deps: AppDeps, user: SessionUser, dealId: string): FillField[] {
  const deal = assertDeal(deps.db, user, dealId);
  const full = one<{ purchase_price: number | null; side: string; closing_date: string | null; effective_date: string | null }>(deps.db, `SELECT purchase_price, side, closing_date, effective_date FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  const parties = many<{ role: string; name: string }>(deps.db, `SELECT role, name FROM deal_parties WHERE company_id = ? AND deal_id = ?`, user.companyId, dealId);
  const deadlines = many<{ type: string; due_date: string }>(deps.db, `SELECT type, due_date FROM deal_deadlines WHERE company_id = ? AND deal_id = ?`, user.companyId, dealId);
  const agent = one<{ name: string; email: string; phone: string | null }>(deps.db, `SELECT name, email, phone FROM users WHERE id = ?`, deal.agent_id);
  const office = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, user.companyId);
  const byType = (type: string) => deadlines.find((row) => row.type === type)?.due_date?.slice(0, 10) ?? "";
  const party = (role: string) => parties.find((row) => row.role === role)?.name ?? "";
  return [
    { key: "buyer", label: "Buyer", value: party("buyer"), source: "Buyer on the file" },
    { key: "seller", label: "Seller", value: party("seller"), source: "Seller on the file" },
    { key: "address", label: "Property address", value: deal.property_address, source: "Deal address" },
    { key: "price", label: "Purchase price", value: full?.purchase_price ? String(full.purchase_price) : "", source: "Deal price" },
    { key: "effective", label: "Effective date", value: humanDate((full?.effective_date ?? deal.effective_date ?? "").slice(0, 10)), source: "Effective date" },
    { key: "closing", label: "Closing date", value: humanDate((full?.closing_date ?? deal.closing_date ?? "").slice(0, 10)), source: "Closing date" },
    { key: "inspection", label: "Inspection deadline", value: humanDate(byType("inspection")), source: "Inspection deadline" },
    { key: "agent", label: "Agent", value: agent ? `${agent.name}${agent.email ? ` · ${agent.email}` : ""}` : "", source: "Assigned agent" },
    { key: "brokerage", label: "Brokerage", value: office?.name ?? "", source: "Brokerage name" },
  ];
}

function applyEdits(fields: FillField[], edits: unknown): FillField[] {
  if (!edits || typeof edits !== "object") return fields;
  const map = edits as Record<string, unknown>;
  return fields.map((field) => (typeof map[field.key] === "string" ? { ...field, value: (map[field.key] as string).trim() } : field));
}

type PdfMapping = { pdfField: string; key: string; label: string; value: string; source: string };

function mapWidgets(widgets: { name: string }[], fields: FillField[]): PdfMapping[] {
  return widgets.map((widget) => {
    const hint = PDF_FIELD_HINTS.find((item) => item.test.test(widget.name));
    const field = hint ? fields.find((item) => item.key === hint.key) : undefined;
    return { pdfField: widget.name, key: field?.key ?? "", label: field?.label ?? widget.name, value: field?.value ?? "", source: field?.source ?? "Not mapped" };
  });
}

function summaryLines(title: string, fields: FillField[]): string[] {
  return [
    `${title} — filled draft`,
    "Field summary from the deal. This is not the official form.",
    "Review this before anyone signs. Nothing has been sent.",
    "Fields filled from the file:",
    ...fields.filter((field) => field.value).map((field) => `${field.label}: ${field.value} (${field.source})`),
  ];
}

export async function previewAutofill(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const fields = dealFields(deps, user, dealId);
  const formId = typeof body.formId === "string" ? body.formId : "";
  const documentId = typeof body.documentId === "string" ? body.documentId : "";
  if (formId) {
    const form = libraryForm(formId);
    if (!form) throw new ApiError(404, "NOT_FOUND", "That form is not in the library.");
    if (form.kind === "licensed_placeholder") {
      const copy = one<{ name: string; storage_path: string }>(deps.db, `SELECT name, storage_path FROM brokerage_licensed_forms WHERE company_id = ? AND form_id = ?`, user.companyId, formId);
      if (copy) {
        const widgets = await readAcroTextFields(readFileSync(copy.storage_path));
        const mapping = mapWidgets(widgets, fields);
        const mapped = mapping.filter((row) => row.key);
        if (widgets.length === 0 || mapped.length === 0) {
          const notice = widgets.length === 0
            ? "This PDF has no fillable fields. DealSteward cannot write names into it. Saving makes a field summary from this deal for you to copy onto the form. The form text is not stored here."
            : "This PDF has fillable fields, but none match the deal's buyer, seller, address, price, or dates. Saving makes a field summary to copy by hand. The form text is not stored here.";
          return { mode: "licensed_flat" as const, formId, title: form.title, canApply: true, notice, fields, mapping };
        }
        return {
          mode: "licensed_upload" as const,
          formId,
          title: form.title,
          canApply: true,
          notice: "These values will be written into the brokerage's uploaded PDF, in the fillable fields that match. Review them, then save the draft. DealSteward does not keep that form's text in the library.",
          fields,
          mapping,
        };
      }
      const configured = providerConfigured("docusign") || providerConfigured("dotloop");
      return {
        mode: "licensed" as const,
        formId,
        title: form.title,
        canApply: false,
        notice: configured
          ? "This form is not stored in DealSteward. Upload the brokerage's licensed PDF, or connect that account and prefill its own template. The values below are ready to review. The form text is not copied."
          : "Florida Realtors forms are not stored here. Upload the PDF your brokerage is licensed to use, or connect the brokerage's own DocuSign or Dotloop account (DOCUSIGN_CLIENT_ID or DOTLOOP_CLIENT_ID and the matching secret and redirect). Nothing was copied.",
        fields,
      };
    }
    return { mode: "public" as const, formId, title: form.title, canApply: true, notice: "These values are filled from the file. Review them, then save a draft. Nothing is sent for signature.", fields };
  }
  if (!documentId) throw new ApiError(400, "BAD_REQUEST", "Choose a library form or an uploaded template.");
  const doc = one<{ name: string; storage_path: string; deal_id: string }>(deps.db, `SELECT name, storage_path, deal_id FROM deal_documents WHERE id = ? AND company_id = ?`, documentId, user.companyId);
  if (!doc || doc.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "That template is not on this file.");
  const widgets = parseAcroFormFields(readFileSync(doc.storage_path));
  const mapping = widgets.map((widget) => {
    const hint = PDF_FIELD_HINTS.find((item) => item.test.test(widget.name));
    const field = hint ? fields.find((item) => item.key === hint.key) : undefined;
    return { pdfField: widget.name, key: field?.key ?? "", label: field?.label ?? widget.name, value: field?.value ?? "", source: field?.source ?? "Not mapped" };
  });
  return { mode: "template" as const, documentId, title: doc.name, canApply: true, notice: mapping.length ? "Mapped fillable fields. Change any value before saving the draft." : "This PDF has no fillable fields I can see. The draft will list the deal values for you to copy.", fields, mapping };
}

function draftCategory(mode: string, formId: string | undefined): string {
  if (mode === "public") return "disclosure";
  if (mode === "licensed_upload" || mode === "licensed_flat") return libraryForm(formId ?? "")?.category ?? "other";
  return "other";
}

export async function saveAutofillDraft(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const preview = await previewAutofill(deps, user, dealId, body);
  if (!preview.canApply) throw new ApiError(409, "NOT_CONFIGURED", preview.notice);
  const fields = applyEdits(preview.fields, body.fields);
  const lines = summaryLines(preview.title, fields);
  if (preview.mode === "public" && preview.formId) {
    const form = libraryForm(preview.formId);
    if (form?.kind === "public_text") lines.push("", "Notice text, unchanged:", ...form.lines, "", `Source: ${form.sourceUrl}`);
  }
  if (preview.mode === "template" && preview.mapping) {
    lines.push("", "Template fields:", ...preview.mapping.map((row) => `${row.pdfField} → ${row.value || "(blank)"}`));
  }
  let pdf = renderSamplePdf(preview.title, lines);
  let notice = "Filled draft saved on the file. Review it before sending for signature.";
  if (preview.mode === "licensed_upload" && preview.formId && preview.mapping) {
    const copy = one<{ storage_path: string }>(deps.db, `SELECT storage_path FROM brokerage_licensed_forms WHERE company_id = ? AND form_id = ?`, user.companyId, preview.formId);
    const byName: Record<string, string> = {};
    for (const row of preview.mapping) {
      if (!row.pdfField || !row.key) continue;
      const value = fields.find((field) => field.key === row.key)?.value ?? "";
      if (value) byName[row.pdfField] = value;
    }
    if (copy) {
      try {
        pdf = await fillAcroTextFields(readFileSync(copy.storage_path), byName);
        notice = "Filled draft saved on the file. Names and the address were written into the brokerage PDF's form fields. Review it before sending for signature.";
      } catch {
        notice = "The uploaded PDF could not be filled. A field summary was saved instead. Review it before sending for signature.";
      }
    }
  }
  if (preview.mode === "licensed_flat") {
    notice = "Filled draft saved on the file. The brokerage PDF has no fields DealSteward can fill, so this is a field summary to copy onto the form. Review it before sending for signature.";
  }
  const saved = uploadDocument(deps, user, dealId, {
    name: `${preview.title} (filled draft)`,
    category: draftCategory(preview.mode, preview.formId),
    contentType: "application/pdf",
    fileBase64: pdf.toString("base64"),
  });
  return { document: saved.document, fields, notice };
}
