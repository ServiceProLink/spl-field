/**
 * Demo only: a couple of sample photo issues so More > Photo issues isn't empty (Dec 9 2026).
 * Idempotent (fixed ids). The pictures are plain generated samples labelled "Sample".
 */
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { one, run, type DB } from "./db";
import { IDS } from "./seed";

export function seedDemoPhotoIssues(db: DB, now: Date, uploadDir: string): void {
  const company = IDS.company;
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const issues = [
    { id: "pis_demo_1", job: "job_demo_1", category: "damage_before", urgency: "high", note: "Cracks across the garage floor near the door, wider than a credit card. Needs a crack fill before the basecoat.", by: "usr_adam", hours: 5, status: "open", image: "issue-crack.jpg" },
    { id: "pis_demo_2", job: "job_demo_3", category: "prep_problem", urgency: "normal", note: "Old paint peeling in the back corner. Grind it down before coating.", by: "usr_justin", hours: 26, status: "open", image: "issue-prep.jpg" },
    { id: "pis_demo_3", job: "job_demo_2", category: "coating_defect", urgency: "low", note: "Small bare spot by the water heater. Touched up the same day.", by: "usr_dillon", hours: 70, status: "resolved", image: "issue-resolved.jpg" },
  ];
  for (const issue of issues) {
    if (one(db, `SELECT id FROM photo_issues WHERE id = ?`, issue.id)) continue;
    if (!one(db, `SELECT id FROM jobs WHERE id = ? AND company_id = ?`, issue.job, company)) continue;
    const resolved = issue.status === "resolved";
    run(
      db,
      `INSERT INTO photo_issues (id, company_id, job_id, category, note, urgency, status, flagged_by, created_at, resolved_at, resolved_by, resolution_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      issue.id,
      company,
      issue.job,
      issue.category,
      issue.note,
      issue.urgency,
      issue.status,
      issue.by,
      ago(issue.hours),
      resolved ? ago(issue.hours - 20) : null,
      resolved ? "usr_dawn" : null,
      resolved ? "Touched up by the crew. Customer happy." : null,
    );
    const imageId = `pii_demo_${issue.id.slice(-1)}`;
    const dir = path.join(uploadDir, company, "photo-issues", issue.id);
    mkdirSync(dir, { recursive: true });
    const storage = path.join(dir, `${imageId}.jpg`);
    try {
      copyFileSync(new URL(`./demo-assets/${issue.image}`, import.meta.url), storage);
    } catch {
      continue;
    }
    run(db, `INSERT INTO photo_issue_images (id, issue_id, company_id, source, storage_path, content_type, sort) VALUES (?, ?, ?, 'upload', ?, 'image/jpeg', 0)`, imageId, issue.id, company, storage);
  }
}
