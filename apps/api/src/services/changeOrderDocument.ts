import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export type ChangeOrderPdf = {
  number: string;
  title: string;
  jobNumber: string;
  customerName: string;
  notes: string | null;
  lines: { name: string; qty: number; unit: string | null; unitPrice: number; total: number; action: string }[];
  previousJobTotal: number;
  changeTotal: number;
  newJobTotal: number;
  signerName: string | null;
  signedAt: string | null;
};

export async function renderChangeOrderPdf(company: { name: string; phone: string | null }, doc: ChangeOrderPdf): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.13, 0.17);
  const muted = rgb(0.36, 0.42, 0.48);
  let y = 744;
  const text = (value: string, x: number, size = 11, heavy = false, color = ink) => {
    page.drawText(value.slice(0, 110), { x, y, size, font: heavy ? bold : font, color });
  };
  page.drawRectangle({ x: 0, y: 786, width: 612, height: 6, color: rgb(0.05, 0.17, 0.31) });
  text(company.name, 48, 16, true);
  y = 716;
  text("CHANGE ORDER", 48, 12, true);
  text(doc.number, 430, 12, true);
  y = 694;
  text(`Job ${doc.jobNumber} · ${doc.customerName}`, 48, 11, false, muted);
  y = 670;
  text(doc.title, 48, 14, true);
  y = 646;
  if (doc.notes) {
    text(doc.notes.slice(0, 110), 48, 10, false, muted);
    y = 626;
  }
  text("Item", 48, 9, true, muted);
  text("Qty", 340, 9, true, muted);
  text("Amount", 470, 9, true, muted);
  y -= 16;
  for (const line of doc.lines) {
    text(`${line.action === "remove" ? "Remove: " : line.action === "adjust" ? "Adjust: " : ""}${line.name}`, 48, 10);
    text(String(line.qty), 340, 10);
    text(`$${line.total.toFixed(2)}`, 470, 10);
    y -= 16;
    if (y < 120) break;
  }
  y -= 10;
  text(`Previous job total: $${doc.previousJobTotal.toFixed(2)}`, 48, 11);
  y -= 16;
  text(`This change: $${doc.changeTotal.toFixed(2)}`, 48, 11, true);
  y -= 16;
  text(`New job total: $${doc.newJobTotal.toFixed(2)}`, 48, 12, true);
  y -= 28;
  if (doc.signerName) {
    text(`Signed by ${doc.signerName}${doc.signedAt ? ` on ${doc.signedAt.slice(0, 10)}` : ""}`, 48, 10);
  } else {
    text("Customer signature pending.", 48, 10, false, muted);
  }
  y = 48;
  text(`${company.name}${company.phone ? ` · ${company.phone}` : ""}`, 48, 9, false, muted);
  return pdf.save();
}
