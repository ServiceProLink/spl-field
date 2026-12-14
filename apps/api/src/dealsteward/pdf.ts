import type { FieldSpec } from "@serviceprolink/shared";
import { PDFDocument, PDFTextField, StandardFonts } from "pdf-lib";

export type ParsedField = FieldSpec & { rawType: string };

function decodePdfLiteral(body: string): string {
  return body.replace(/\\([nrtbf()\\])/g, (_match, char: string) => {
    if (char === "n") return "\n";
    if (char === "r") return "\r";
    if (char === "t") return "\t";
    if (char === "b") return "\b";
    if (char === "f") return "\f";
    return char;
  });
}

function decodePdfHex(hex: string): string {
  const cleaned = hex.replace(/\s+/g, "");
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const bytes = Buffer.from(padded, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return bytes.subarray(2).toString("utf16le") || bytes.toString("latin1");
  const text = bytes.toString("latin1");
  return text.replace(/\0/g, "");
}

/**
 * Reads AcroForm widget field names from a PDF the brokerage uploaded.
 * Looks for /T name entries and the nearby /FT and /Ff flags. Required is bit 2 of /Ff.
 */
export function parseAcroFormFields(pdf: Buffer): ParsedField[] {
  const source = pdf.toString("latin1");
  const pattern = /\/T\s*\(((?:\\\)|\\.|[^)])*)\)|\/T\s*<([0-9A-Fa-f\s]+)>/g;
  const found = new Map<string, ParsedField>();
  for (const match of source.matchAll(pattern)) {
    const name = match[1] != null ? decodePdfLiteral(match[1]).trim() : decodePdfHex(match[2] ?? "").trim();
    if (!name || name.startsWith("(")) continue;
    const at = match.index ?? 0;
    const tail = source.slice(at, Math.min(source.length, at + 400));
    const window = `${source.slice(Math.max(0, at - 180), at)}${tail.slice(0, tail.indexOf(">>") === -1 ? 220 : tail.indexOf(">>"))}`;
    const typeMatch = window.match(/\/FT\s*\/(Tx|Btn|Ch|Sig)/);
    const flags = Number(window.match(/\/Ff\s+(\d+)/)?.[1] ?? "0");
    const rawType = typeMatch?.[1] ?? "Tx";
    const type = rawType === "Btn" ? "button" : rawType === "Ch" ? "choice" : rawType === "Sig" ? "signature" : "text";
    const required = (flags & 2) === 2;
    const current = found.get(name);
    if (!current) found.set(name, { name, type, required, rawType });
    else if (required) current.required = true;
  }
  return [...found.values()];
}

/** Pulls visible text operators out of a brokerage-uploaded PDF. Not a full parser. */
export function extractPdfText(pdf: Buffer): string {
  const source = pdf.toString("latin1");
  const parts: string[] = [];
  const pattern = /\(((?:\\\)|\\.|[^)])*)\)\s*Tj/g;
  for (const match of source.matchAll(pattern)) parts.push(decodePdfLiteral(match[1] ?? "").trim());
  return parts.filter(Boolean).join("\n");
}

function pdfEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** A one-page PDF of the fields the agent approved. This is the merge/export artifact, not a copyrighted form. */
export function renderApprovedPdf(title: string, lines: string[]): Buffer {
  const commands = lines.slice(0, 42).map((line, index) => {
    const y = 750 - index * 16;
    return `BT /F1 11 Tf 48 ${y} Td (${pdfEscape(line.slice(0, 100))}) Tj ET`;
  });
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = `%PDF-1.4\n% ${pdfEscape(title)}\n`;
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const startxref = Buffer.byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  body += xref;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

/** A sample sheet with a diagonal SAMPLE mark. Used for public-domain notices and blank licensed-form covers. */
export function renderSamplePdf(title: string, lines: string[]): Buffer {
  const bodyLines = [`SAMPLE, for demo only. ${title}`, ...lines, "Sample template, not legal advice; confirm with your broker/attorney."];
  const commands = [
    "q",
    "0.75 0.75 0.75 rg",
    "BT /F1 54 Tf 0.707 0.707 -0.707 0.707 140 260 Tm (SAMPLE) Tj ET",
    "Q",
    "0 0 0 rg",
    ...bodyLines.slice(0, 36).map((line, index) => `BT /F1 10 Tf 48 ${740 - index * 14} Td (${pdfEscape(line.slice(0, 110))}) Tj ET`),
  ];
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = `%PDF-1.4\n% ${pdfEscape(title)}\n`;
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const startxref = Buffer.byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  body += xref;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

export type AcroTextField = { name: string; type: "text" };

/** Text fields on a brokerage PDF. A flat or unreadable file returns none. */
export async function readAcroTextFields(pdf: Buffer): Promise<AcroTextField[]> {
  try {
    const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
    const names = new Set<string>();
    for (const field of doc.getForm().getFields()) {
      if (!(field instanceof PDFTextField)) continue;
      const name = field.getName().trim();
      if (name) names.add(name);
    }
    return [...names].map((name) => ({ name, type: "text" as const }));
  } catch {
    return [];
  }
}

/** Writes values into the brokerage PDF's own text fields. Does not add form text. */
export async function fillAcroTextFields(pdf: Buffer, values: Record<string, string>): Promise<Buffer> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
  const form = doc.getForm();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const field of form.getFields()) {
    if (!(field instanceof PDFTextField)) continue;
    const value = values[field.getName()];
    if (!value) continue;
    field.setText(value.slice(0, 500));
  }
  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save());
}
