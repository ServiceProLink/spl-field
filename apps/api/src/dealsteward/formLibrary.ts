import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FORM_LIBRARY, FORM_LIBRARY_DISCLAIMER, libraryForm } from "@serviceprolink/shared";
import { many, run } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { uploadDocument } from "./documents";
import { readAcroTextFields, renderSamplePdf } from "./pdf";

type LicensedRow = {
  form_id: string;
  name: string;
  storage_path: string;
  fillable: number;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function listFormLibrary(deps: AppDeps, user: SessionUser) {
  const copies = new Map(
    many<LicensedRow>(deps.db, `SELECT form_id, name, storage_path, fillable FROM brokerage_licensed_forms WHERE company_id = ?`, user.companyId)
      .map((row) => [row.form_id, row]),
  );
  return {
    disclaimer: FORM_LIBRARY_DISCLAIMER,
    forms: FORM_LIBRARY.map((form) => {
      const copy = copies.get(form.id);
      return {
        id: form.id,
        title: form.title,
        code: form.code,
        purpose: form.purpose,
        stage: form.stage,
        category: form.category,
        kind: form.kind,
        officialSampleUrl: form.officialSampleUrl ?? null,
        sourceUrl: form.sourceUrl,
        lines: form.lines,
        licensedCopy: copy ? { name: copy.name, fillable: copy.fillable === 1 } : null,
      };
    }),
  };
}

/** Attaches a generated sample sheet. Licensed forms get a cover page, not the publisher's text. */
export function attachLibraryForm(deps: AppDeps, user: SessionUser, dealId: string, formId: string) {
  const form = libraryForm(formId);
  if (!form) throw new ApiError(404, "NOT_FOUND", "That form is not in the library.");
  const lines = form.kind === "public_text"
    ? [...form.lines, "", `Source: ${form.sourceUrl}`, "Retrieved December 13, 2026."]
    : [
      form.code,
      form.purpose,
      "DealSteward does not include this form's text.",
      form.officialSampleUrl ? "View the official sample on the publisher's website. It is not stored here." : "No public sample PDF was found. Upload the copy your brokerage is licensed to use.",
    ];
  const pdf = renderSamplePdf(form.title, lines);
  return uploadDocument(deps, user, dealId, {
    name: form.title,
    category: form.category,
    contentType: "application/pdf",
    fileBase64: pdf.toString("base64"),
  });
}

/** Stores the brokerage's own PDF for a licensed form. The library still does not contain that text. */
export async function saveLicensedCopy(deps: AppDeps, user: SessionUser, formId: string, body: Record<string, unknown>) {
  const form = libraryForm(formId);
  if (!form || form.kind !== "licensed_placeholder") throw new ApiError(404, "NOT_FOUND", "Upload a file only for a form the library does not include.");
  const dealId = text(body.dealId);
  if (dealId) assertDeal(deps.db, user, dealId);
  const bytes = Buffer.from(text(body.fileBase64), "base64");
  if (bytes.length < 5 || bytes.subarray(0, 5).toString() !== "%PDF-" || bytes.length > 12_000_000) {
    throw new ApiError(400, "BAD_REQUEST", "Upload a PDF under 12 MB.");
  }
  const name = text(body.name) || `${form.code}.pdf`;
  const folder = path.join(deps.uploadDir, "dealsteward", user.companyId, "licensed");
  mkdirSync(folder, { recursive: true });
  const storage = path.join(folder, `${formId}.pdf`);
  writeFileSync(storage, bytes);
  const fields = await readAcroTextFields(bytes);
  const fillable = fields.length > 0 ? 1 : 0;
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO brokerage_licensed_forms (company_id, form_id, name, storage_path, content_type, fillable, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id, form_id) DO UPDATE SET
       name = excluded.name, storage_path = excluded.storage_path, content_type = excluded.content_type,
       fillable = excluded.fillable, uploaded_by = excluded.uploaded_by, created_at = excluded.created_at`,
    user.companyId,
    formId,
    name,
    storage,
    text(body.contentType) || "application/pdf",
    fillable,
    user.id,
    now,
  );
  const document = dealId
    ? uploadDocument(deps, user, dealId, { name: `${form.title} (licensed copy)`, category: form.category, contentType: "application/pdf", fileBase64: bytes.toString("base64") }).document
    : null;
  const notice = fillable
    ? `Uploaded ${name}. Fill from this deal writes the file's names and address into this PDF's form fields.`
    : `Uploaded ${name}. This PDF has no fillable fields, so Fill from this deal saves a field summary instead of writing on the form.`;
  return { name, fillable: fillable === 1, fieldCount: fields.length, document, notice };
}
