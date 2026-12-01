import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors";

/**
 * DEMO ONLY: "Send feedback" from testers on the public demo. Not registered unless DEMO_MODE=1.
 * Stored in its own SQLite file (DEMO_FEEDBACK_DB, on a small volume) so it survives the demo's
 * re-seed on every deploy/restart. Nothing is texted or emailed. Reading, exporting and deleting
 * need the DEMO_FEEDBACK_KEY secret (every demo visitor signs in as the sample owner, so "owner"
 * alone would let testers read each other's names and phone numbers).
 */
let store: DatabaseSync | null = null;

function db(): DatabaseSync {
  if (store) return store;
  const file = process.env.DEMO_FEEDBACK_DB || path.join(process.cwd(), "data", "demo-feedback.sqlite");
  mkdirSync(path.dirname(file), { recursive: true });
  store = new DatabaseSync(file);
  store.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS demo_feedback (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      message TEXT NOT NULL,
      screen TEXT,
      name TEXT,
      contact TEXT,
      signed_in_as TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS demo_feedback_created ON demo_feedback(created_at);`);
  return store;
}

const hits = new Map<string, number[]>();
function rateLimit(ip: string, now: Date): void {
  const list = (hits.get(ip) ?? []).filter((at) => now.getTime() - at < 60 * 60_000);
  if (list.length >= (process.env.NODE_ENV === "test" ? 1000 : 30)) throw new ApiError(429, "SLOW_DOWN", "That's a lot of feedback at once. Try again in a little while.");
  list.push(now.getTime());
  hits.set(ip, list);
}

const clean = (value: unknown, max: number): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);

export type DemoFeedback = { id: string; createdAt: string; message: string; screen: string | null; name: string | null; contact: string | null; signedInAs: string | null };

export function createDemoFeedback(input: Record<string, unknown>, ip: string, now: Date, signedInAs: string | null, userAgent: string | null) {
  rateLimit(ip, now);
  const message = clean(input.message, 3000);
  if (!message || message.length < 3) throw new ApiError(400, "EMPTY", "Type your feedback first.");
  const row: DemoFeedback = {
    id: `dfb_${randomBytes(8).toString("hex")}`,
    createdAt: now.toISOString(),
    message,
    screen: clean(input.screen, 200),
    name: clean(input.name, 80),
    contact: clean(input.contact, 120),
    signedInAs,
  };
  db().prepare(`INSERT INTO demo_feedback (id, created_at, message, screen, name, contact, signed_in_as, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(row.id, row.createdAt, row.message, row.screen, row.name, row.contact, row.signedInAs, clean(userAgent, 200));
  return { ok: true, id: row.id, confirmation: "Thanks! Your feedback was saved for the ServiceProLink team. Nobody was texted or emailed." };
}

export function checkFeedbackKey(given: string | undefined | null): void {
  const key = process.env.DEMO_FEEDBACK_KEY || "";
  const a = Buffer.from(String(given ?? ""));
  const b = Buffer.from(key);
  if (!key || a.length !== b.length || !timingSafeEqual(a, b)) throw new ApiError(403, "FEEDBACK_KEY", "Enter the feedback key to read feedback.");
}

export function listDemoFeedback(): DemoFeedback[] {
  return (db().prepare(`SELECT id, created_at, message, screen, name, contact, signed_in_as FROM demo_feedback ORDER BY created_at DESC, id DESC`).all() as Record<string, string | null>[]).map((r) => ({
    id: String(r.id), createdAt: String(r.created_at), message: String(r.message), screen: r.screen, name: r.name, contact: r.contact, signedInAs: r.signed_in_as,
  }));
}

export function demoFeedbackCsv(): string {
  const cell = (value: string | null) => {
    let v = value ?? "";
    if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`; // keep spreadsheet apps from running formulas
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = ["Date (UTC),Feedback,Screen,Name,Phone or email,Signed in as,ID"];
  for (const r of listDemoFeedback()) lines.push([r.createdAt, r.message, r.screen, r.name, r.contact, r.signedInAs, r.id].map(cell).join(","));
  return lines.join("\r\n") + "\r\n";
}

export function deleteDemoFeedback(feedbackId: string): { deleted: number } {
  return { deleted: Number(db().prepare(`DELETE FROM demo_feedback WHERE id = ?`).run(feedbackId).changes) };
}
