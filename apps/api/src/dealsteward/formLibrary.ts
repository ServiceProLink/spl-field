import { FORM_LIBRARY, FORM_LIBRARY_DISCLAIMER, libraryForm } from "@serviceprolink/shared";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { uploadDocument } from "./documents";
import { renderSamplePdf } from "./pdf";

export function listFormLibrary() {
  return {
    disclaimer: FORM_LIBRARY_DISCLAIMER,
    forms: FORM_LIBRARY.map((form) => ({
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
    })),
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
