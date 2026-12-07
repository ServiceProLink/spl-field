import { invoiceIsPastDue } from "@serviceprolink/shared";
import {
  companyAddress,
  paymentMethodLines,
  pdfBytes,
  prettyDate,
  qtyWithUnit,
  textWidth,
  unitPriceWithUnit,
  usd,
  wrap,
  type DocCompany,
} from "./estimateDocument";

/** Customer-facing invoice PDF, matching the estimate document's type, colors, and fonts. */
export type InvoicePdfPayment = { methodLabel: string; amount: number; createdAt: string; purposeLabel?: string | null; note?: string | null };
export type InvoicePdfLine = { name: string; description?: string | null; qty: number; unit?: string | null; unitPrice: number; total: number };
export type InvoicePdf = {
  number: string;
  title: string | null;
  jobNumber?: string | null;
  status: "paid" | "partial" | "unpaid";
  dueDate: string | null;
  createdAt?: string | null;
  customer: { firstName: string; lastName: string; address1?: string | null; city?: string | null; state?: string | null; postalCode?: string | null } | null;
  lines: InvoicePdfLine[];
  subtotal: number;
  tax: number;
  total: number;
  paid: number;
  balance: number;
  payments: InvoicePdfPayment[];
};

type Rgb = [number, number, number];
const INK: Rgb = [0.086, 0.125, 0.173];
const MUTED: Rgb = [0.365, 0.42, 0.482];
const BRAND: Rgb = [0.051, 0.169, 0.306];
const OK: Rgb = [0.106, 0.431, 0.227];
const ALERT: Rgb = [0.784, 0.118, 0.118];

function todayKey(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}

function statusLabel(invoice: InvoicePdf, timezone: string, now: Date): { label: string; color: Rgb } {
  if (invoice.status === "paid") return { label: "Paid", color: OK };
  if (invoiceIsPastDue({ status: invoice.status, dueDate: invoice.dueDate }, todayKey(now, timezone))) return { label: "Past due", color: ALERT };
  if (invoice.status === "partial") return { label: "Partial", color: BRAND };
  return { label: "Balance due", color: BRAND };
}

function customerName(customer: InvoicePdf["customer"]): string {
  if (!customer) return "";
  return `${customer.firstName} ${customer.lastName}`.trim();
}

function customerAddress(customer: InvoicePdf["customer"]): string[] {
  if (!customer) return [];
  return [customer.address1, [customer.city, customer.state, customer.postalCode].filter(Boolean).join(", ")].filter((line): line is string => Boolean(line));
}

export function renderInvoicePdfDocument(
  company: DocCompany,
  invoice: InvoicePdf,
  links: { payUrl: string },
  image?: { width: number; height: number; rgb: Buffer } | null,
  now = new Date(),
): Uint8Array {
  const W = 612, H = 792, L = 48, R = 564;
  const tz = company.timezone || "America/Chicago";
  const pages: string[][] = [[]];
  let y = H - 48;
  const page = () => pages[pages.length - 1]!;
  const color = (c: Rgb) => `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)}`;
  const text = (x: number, yy: number, value: string, size = 10, bold = false, c: Rgb = INK) => {
    page().push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${color(c)} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td (${pdfBytes(value)}) Tj ET`);
  };
  const right = (xr: number, yy: number, value: string, size = 10, bold = false, c: Rgb = INK) => text(xr - textWidth(value, size, bold), yy, value, size, bold, c);
  const rule = (yy: number, c: Rgb = [0.89, 0.91, 0.937], w = 0.75, x1 = L, x2 = R) => page().push(`${color(c)} RG ${w} w ${x1} ${yy.toFixed(2)} m ${x2} ${yy.toFixed(2)} l S`);
  const rect = (x: number, yy: number, w: number, h: number, c: Rgb) => page().push(`${color(c)} rg ${x} ${yy.toFixed(2)} ${w} ${h.toFixed(2)} re f`);
  const footer = () => {
    rule(54, [0.89, 0.91, 0.937]);
    text(L, 40, `${company.name}${company.phone ? ` · ${company.phone}` : ""}${company.email ? ` · ${company.email}` : ""}`, 8.5, false, MUTED);
  };
  const ensure = (needed: number) => {
    if (y - needed < 72) {
      footer();
      pages.push([]);
      y = H - 56;
      text(L, y, `${company.name} · Invoice ${invoice.number} (continued)`, 9, true, MUTED);
      y -= 22;
    }
  };

  rect(0, H - 6, W, 6, BRAND);
  const nameX = L + 64;
  if (image) {
    page().push(`q 52 0 0 52 ${L} ${H - 100} cm /Im1 Do Q`);
  } else {
    rect(L, H - 100, 52, 52, BRAND);
    const mark = initials(company.name);
    text(L + 26 - textWidth(mark, 18, true) / 2, H - 80, mark, 18, true, [1, 1, 1]);
  }
  text(nameX, H - 62, company.name, 16, true);
  const contact = [company.phone, company.email].filter(Boolean).join("  ·  ");
  if (contact) text(nameX, H - 77, contact, 9, false, MUTED);
  const address = companyAddress(company);
  if (address) text(nameX, H - 89, address, 9, false, MUTED);
  const badge = statusLabel(invoice, tz, now);
  right(R, H - 52, "INVOICE", 10, true, BRAND);
  right(R, H - 72, invoice.number, 18, true);
  right(R, H - 88, badge.label, 10, true, badge.color);
  y = H - 118;
  rule(y + 10);
  y -= 8;

  const bill = customerName(invoice.customer);
  text(L, y, "BILL TO", 8, true, MUTED);
  right(R, y, invoice.createdAt ? `Date: ${prettyDate(invoice.createdAt, tz)}` : "", 9, false, MUTED);
  y -= 14;
  if (bill) { text(L, y, bill, 12, true); y -= 13; }
  for (const line of customerAddress(invoice.customer)) { text(L, y, line, 9.5); y -= 12; }
  if (invoice.dueDate) { right(R, H - 148, `Due: ${prettyDate(invoice.dueDate, tz)}`, 9, false, badge.label === "Past due" ? ALERT : MUTED); }
  if (invoice.jobNumber) { text(L, y, `Job ${invoice.jobNumber}${invoice.title ? ` · ${invoice.title}` : ""}`, 9.5, false, MUTED); y -= 12; }
  else if (invoice.title) { text(L, y, invoice.title, 9.5, false, MUTED); y -= 12; }
  y -= 8;

  ensure(40);
  text(L, y, "ITEMS", 8, true, MUTED);
  y -= 8;
  rule(y + 4);
  y -= 14;
  const cQty = L + 300;
  const cRate = L + 400;
  const cAmt = R;
  text(L, y, "Description", 8, true, MUTED);
  right(cQty, y, "Qty", 8, true, MUTED);
  right(cRate, y, "Each", 8, true, MUTED);
  right(cAmt, y, "Amount", 8, true, MUTED);
  y -= 16;
  for (const line of invoice.lines) {
    const nameLines = wrap(line.name || "Item", 10, cQty - L - 12, true);
    const descLines = line.description ? wrap(line.description, 8.5, cQty - L - 12) : [];
    ensure(16 + (nameLines.length + descLines.length) * 12);
    nameLines.forEach((part, index) => {
      text(L, y, part, 10, true);
      if (index === 0) {
        right(cQty, y, qtyWithUnit(line.qty, line.unit ?? null), 9.5, false, MUTED);
        right(cRate, y, unitPriceWithUnit(line.unitPrice, line.unit ?? null), 9.5, false, MUTED);
        right(cAmt, y, usd(line.total), 10, true);
      }
      y -= 12;
    });
    for (const part of descLines) { text(L, y, part, 8.5, false, MUTED); y -= 11; }
    y -= 4;
  }

  y -= 4;
  ensure(70);
  const row = (label: string, amount: string, bold = false) => {
    text(L + 300, y, label, bold ? 12 : 10, bold);
    right(R, y, amount, bold ? 12 : 10, bold);
    y -= 14;
  };
  row("Subtotal", usd(invoice.subtotal));
  if (invoice.tax > 0) row("Tax", usd(invoice.tax));
  rule(y + 8, INK, 1.25, L + 300, R);
  y -= 4;
  row("Total", usd(invoice.total), true);
  if (invoice.paid > 0) row("Paid", usd(invoice.paid));
  if (invoice.balance > 0.004 || invoice.status !== "paid") row("Balance due", usd(invoice.balance), true);
  y -= 6;

  if (invoice.payments.length) {
    ensure(40);
    text(L, y, "PAYMENTS", 8, true, MUTED);
    y -= 8;
    rule(y + 4);
    y -= 14;
    for (const payment of invoice.payments) {
      ensure(16);
      const when = payment.createdAt ? prettyDate(payment.createdAt, tz) : "";
      const label = [payment.purposeLabel, payment.methodLabel, when].filter(Boolean).join(" · ");
      text(L, y, label, 9.5);
      right(R, y, usd(payment.amount), 10, true);
      y -= 14;
    }
    y -= 4;
  }

  const methods = paymentMethodLines(company);
  if (invoice.balance > 0.004 || methods.length) {
    ensure(40);
    text(L, y, "HOW TO PAY", 8, true, MUTED);
    y -= 14;
    if (invoice.balance > 0.004) {
      for (const line of wrap(`Pay online at ${links.payUrl}`, 10, R - L, true)) { ensure(13); text(L, y, line, 10, true); y -= 13; }
    }
    for (const method of methods) for (const line of wrap(method, 9.5, R - L)) { ensure(13); text(L, y, line, 9.5); y -= 12; }
    y -= 8;
  }

  ensure(30);
  const thanks = company.footerMessage?.trim() || `Thank you for choosing ${company.name}!`;
  text((W - textWidth(thanks, 12, true)) / 2, y, thanks, 12, true, BRAND);
  footer();

  const objects: Buffer[] = [];
  const total = pages.length;
  const fontF1 = 3, fontF2 = 4, img = 5, firstPage = image ? 6 : 5;
  const kids = pages.map((_, index) => `${firstPage + index * 2} 0 R`).join(" ");
  objects.push(Buffer.from(`1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n`));
  objects.push(Buffer.from(`2 0 obj<< /Type /Pages /Count ${total} /Kids [${kids}] >>endobj\n`));
  objects.push(Buffer.from(`${fontF1} 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>endobj\n`));
  objects.push(Buffer.from(`${fontF2} 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>endobj\n`));
  if (image) {
    objects.push(Buffer.concat([
      Buffer.from(`${img} 0 obj<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${image.rgb.length} >>stream\n`),
      image.rgb,
      Buffer.from("\nendstream endobj\n"),
    ]));
  }
  pages.forEach((commands, index) => {
    const pageId = firstPage + index * 2;
    const contentId = pageId + 1;
    if (total > 1) commands.push(`BT /F1 8.5 Tf ${color(MUTED)} rg ${(R - textWidth(`Page ${index + 1} of ${total}`, 8.5)).toFixed(2)} 40 Td (Page ${index + 1} of ${total}) Tj ET`);
    const stream = Buffer.from(commands.join("\n"), "latin1");
    const resources = `/Resources<< /Font<< /F1 ${fontF1} 0 R /F2 ${fontF2} 0 R >>${image ? ` /XObject<< /Im1 ${img} 0 R >>` : ""} >>`;
    objects.push(Buffer.from(`${pageId} 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${contentId} 0 R ${resources} >>endobj\n`));
    objects.push(Buffer.concat([Buffer.from(`${contentId} 0 obj<< /Length ${stream.length} >>stream\n`), stream, Buffer.from("\nendstream endobj\n")]));
  });
  let body = Buffer.from("%PDF-1.4\n");
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body = Buffer.concat([body, object]);
  }
  const xref = body.length;
  let trailer = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) trailer += `${String(offset).padStart(10, "0")} 00000 n \n`;
  trailer += `trailer<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.concat([body, Buffer.from(trailer)]);
}
