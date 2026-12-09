/**
 * Demo only (Dec 9 2026): repair invoices that were created before invoices copied the job's line items.
 * An unsent invoice with no payments whose lines are a single $0 line named after the job title (often the customer's name)
 * gets the job's real line items. Also sets the job's value from its line items when it's unset. Idempotent.
 */
import { many, run, type DB } from "./db";

const round2 = (value: number) => Math.round(value * 100) / 100;

export function repairDemoJobLineInvoices(db: DB): number {
  let fixed = 0;
  const invoices = many<{ id: string; job_id: string; title: string; lines_json: string; total: number; job_title: string }>(
    db,
    `SELECT i.id, i.job_id, i.title, i.lines_json, i.total, j.title AS job_title FROM invoices i JOIN jobs j ON j.id = i.job_id
      WHERE i.sent_at IS NULL AND i.estimate_id IS NULL AND i.total = 0
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.id)`,
  );
  for (const invoice of invoices) {
    let lines: { name?: string; unitPrice?: number }[] = [];
    try {
      lines = JSON.parse(invoice.lines_json || "[]");
    } catch {
      continue;
    }
    if (lines.length !== 1 || Number(lines[0]?.unitPrice) !== 0 || String(lines[0]?.name ?? "") !== invoice.job_title) continue;
    const jobLines = many<{ name: string; description: string | null; color: string | null; unit: string | null; qty: number; unit_price: number }>(
      db,
      `SELECT name, description, color, unit, qty, unit_price FROM job_lines WHERE job_id = ? ORDER BY position`,
      invoice.job_id,
    );
    if (!jobLines.length) continue;
    const next = jobLines.map((line) => {
      const qty = Number(line.qty) || 0;
      const unitPrice = round2(Number(line.unit_price) || 0);
      return { name: line.name, description: [line.description, line.color ? `Color: ${line.color}` : null].filter(Boolean).join(" · ") || null, qty, unit: line.unit, unitPrice, total: round2(qty * unitPrice) };
    });
    const total = round2(next.reduce((sum, line) => sum + line.total, 0));
    if (total <= 0) continue;
    run(db, `UPDATE invoices SET lines_json = ?, subtotal = ?, total = ? WHERE id = ?`, JSON.stringify(next), total, total, invoice.id);
    fixed += 1;
  }
  const jobs = many<{ id: string; sum: number }>(
    db,
    `SELECT j.id, SUM(l.qty * l.unit_price) AS sum FROM jobs j JOIN job_lines l ON l.job_id = j.id WHERE j.monetary_value IS NULL GROUP BY j.id`,
  );
  for (const job of jobs) if (Number(job.sum) > 0) run(db, `UPDATE jobs SET monetary_value = ? WHERE id = ?`, round2(Number(job.sum)), job.id);
  return fixed;
}
