/**
 * Demo only: a few sample customer text threads for the message center (Dec 8 2026). Made-up customers on 555 numbers.
 * Idempotent (fixed ids, INSERT OR IGNORE), so it runs on every demo boot without duplicating or touching tester data.
 */
import { one, run, type DB } from "./db";
import { IDS } from "./seed";

type Row = { id: string; customer: string; job: string | null; estimate?: string | null; dir: "inbound" | "outbound"; minutesAgo: number; body: string; sender?: string | null; automated?: boolean; template?: string | null };

export function seedDemoThreads(db: DB, now = new Date()): number {
  const company = one<{ name: string }>(db, `SELECT name FROM companies WHERE id = ?`, IDS.company);
  if (!company) return 0;
  const has = (table: string, key: string) => Boolean(one(db, `SELECT id FROM ${table} WHERE id = ? AND company_id = ?`, key, IDS.company));
  const name = company.name || "Fortress Floor Coatings";
  const rows: Row[] = [
    { id: "sms_demo_t1_1", customer: "cus_demo_1", job: "job_demo_1", dir: "outbound", minutesAgo: 60 * 26, automated: true, template: "job_scheduled", body: `Hi Sample, your ${name} crew is scheduled for your garage floor this week. We'll text when we're on the way.\n\nReply STOP to opt out` },
    { id: "sms_demo_t1_2", customer: "cus_demo_1", job: "job_demo_1", dir: "inbound", minutesAgo: 60 * 25, body: "Great, thank you! Should I move the cars out the night before?" },
    { id: "sms_demo_t1_3", customer: "cus_demo_1", job: "job_demo_1", dir: "outbound", minutesAgo: 60 * 24, sender: "usr_dawn", body: "Yes please. Clear the garage floor the night before and we'll take care of the rest." },
    { id: "sms_demo_t1_4", customer: "cus_demo_1", job: "job_demo_1", dir: "inbound", minutesAgo: 35, body: "Perfect. Also, is the flake color still the gray blend we picked?" },
    { id: "sms_demo_t2_1", customer: "cus_demo_3", job: "job_demo_3", dir: "outbound", minutesAgo: 60 * 3, sender: "usr_rick", body: "Hi Robin, just confirming your porch coating. Does the morning still work for you?" },
    { id: "sms_demo_t2_2", customer: "cus_demo_3", job: "job_demo_3", dir: "inbound", minutesAgo: 60 * 2, body: "Morning works. Can you text me a picture of the color chips?" },
    { id: "sms_demo_t3_1", customer: "cus_demo_1205", job: null, estimate: "est_demo_1205", dir: "outbound", minutesAgo: 60 * 30, sender: "usr_rick", body: "Hi Jordan, thanks for having us out today. Your estimate is on the way by text and email." },
    { id: "sms_demo_t3_2", customer: "cus_demo_1205", job: null, estimate: "est_demo_1205", dir: "inbound", minutesAgo: 90, body: "Got it, thanks. I'll look it over tonight. Is the military discount already in there?" },
  ];
  let made = 0;
  for (const row of rows) {
    if (!has("customers", row.customer)) continue;
    if (row.job && !has("jobs", row.job)) continue;
    if (one(db, `SELECT id FROM messages WHERE id = ?`, row.id)) continue;
    const at = new Date(now.getTime() - row.minutesAgo * 60_000).toISOString();
    run(
      db,
      `INSERT OR IGNORE INTO messages (id, company_id, job_id, customer_id, estimate_id, direction, body, template_key, automated, sender_user_id, status, created_at, sent_at, simulated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, 1)`,
      row.id,
      IDS.company,
      row.job,
      row.customer,
      row.estimate && has("estimates", row.estimate) ? row.estimate : null,
      row.dir,
      row.body,
      row.template ?? null,
      row.automated ? 1 : 0,
      row.dir === "outbound" ? row.sender ?? null : null,
      at,
      row.dir === "outbound" ? at : null,
    );
    made += 1;
  }
  return made;
}
