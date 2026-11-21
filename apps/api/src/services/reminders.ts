import { addDaysKey, dateKeyInZone, reminderDecision } from "@serviceprolink/shared";
import { id, many, one, run } from "../db";
import { sendJobMessage } from "./messages";
import { releaseQueuedMessages } from "./messages";
import { logSync, loadConnection } from "./stageSync";
import type { AppDeps, JobRow } from "./types";
import { companyAccess, expireFreeAccess, purgeDueCompanies } from "./platform";
import { syncAllSeats } from "./stripeBilling";

export type SweepResult = { released: number; remindersSent: number; remindersMissed: number; companies: number; ran: string[]; failedCompanies: string[]; purged: string[] };

/**
 * The 60-second loop. Runs company by company: a company that is closed, suspended or
 * read-only (unpaid) is skipped, and one company's error never stops the others.
 * Pass companyId to run a single company (the office "sweep" button).
 */
export async function runScheduledMessaging(deps: AppDeps, options?: { companyId?: string }): Promise<SweepResult> {
  const now = deps.now();
  const companies = options?.companyId
    ? [{ id: options.companyId }]
    : many<{ id: string }>(deps.db, `SELECT id FROM companies WHERE status = 'active' ORDER BY id`);
  const total: SweepResult = { released: 0, remindersSent: 0, remindersMissed: 0, companies: 0, ran: [], failedCompanies: [], purged: [] };
  for (const company of companies) {
    if (companyAccess(deps.db, company.id, now).mode !== "full") continue;
    try {
      const result = await runCompany(deps, company.id);
      total.released += result.released;
      total.remindersSent += result.remindersSent;
      total.remindersMissed += result.remindersMissed;
      total.companies += 1;
      total.ran.push(company.id);
    } catch (error) {
      total.failedCompanies.push(company.id);
      console.error(`Scheduled messaging failed for ${company.id}`, error instanceof Error ? error.message : error);
    }
  }
  if (!options?.companyId) {
    total.purged = purgeDueCompanies(deps.db, now);
    expireFreeAccess(deps.db, now);
    // Stripe test billing only: keep each subscription's quantity equal to active users.
    await syncAllSeats(deps).catch((error) => console.error("Seat sync failed", error instanceof Error ? error.message : error));
  }
  return total;
}

async function runCompany(deps: AppDeps, companyId: string): Promise<{ released: number; remindersSent: number; remindersMissed: number }> {
  const released = await releaseQueuedMessages(deps, companyId);
  const now = deps.now();
  const jobs = many<JobRow>(
    deps.db,
    `SELECT * FROM jobs WHERE company_id = ? AND status IN ('scheduled', 'en_route', 'in_progress') AND scheduled_start IS NOT NULL AND COALESCE(auto_messages_off, 0) = 0`,
    companyId,
  );
  let remindersSent = 0;
  let remindersMissed = 0;
  for (const job of jobs) {
    const connection = loadConnection(deps.db, job.company_id);
    const template = one<{ send_local_time: string | null }>(
      deps.db,
      `SELECT send_local_time FROM message_templates WHERE company_id = ? AND key = 'day_before'`,
      job.company_id,
    );
    const [hourRaw, minuteRaw] = (template?.send_local_time || "09:00").split(":");
    const decision = reminderDecision({
      now,
      appointment: new Date(job.scheduled_start as string),
      timeZone: connection.timezone,
      sendHour: Number(hourRaw),
      sendMinute: Number(minuteRaw || 0),
      quietStartHour: connection.quiet_start_hour,
      quietEndHour: connection.quiet_end_hour,
    });
    const jobDay = dateKeyInZone(new Date(job.scheduled_start as string), connection.timezone);
    const dedupeKey = `day_before:${job.id}:${jobDay}`;
    const existing = one<{ id: string }>(deps.db, `SELECT id FROM messages WHERE company_id = ? AND dedupe_key = ?`, job.company_id, dedupeKey);
    if (existing) continue;
    if (decision === "due") {
      const result = await sendJobMessage(deps, { user: null, job, templateKey: "day_before", automated: true, dedupeKey });
      if (result.status === "sent" || result.status === "queued") remindersSent += 1;
    } else if (decision === "missed") {
      const dayBefore = addDaysKey(jobDay, -1);
      run(
        deps.db,
        `INSERT INTO messages (
          id, company_id, job_id, customer_id, direction, body, template_key, automated, status, dedupe_key, attempts, error, created_at
        ) VALUES (?, ?, ?, ?, 'outbound', '', 'day_before', 1, 'skipped', ?, 0, ?, ?)`,
        id("sms"),
        job.company_id,
        job.id,
        job.customer_id,
        dedupeKey,
        `Day-before reminder window passed (${dayBefore} after quiet hours).`,
        now.toISOString(),
      );
      logSync(deps.db, {
        companyId: job.company_id,
        jobId: job.id,
        direction: "out",
        action: "sms_reminder",
        status: "skipped",
        detail: { reason: "Reminder window missed" },
        now,
      });
      remindersMissed += 1;
    }
  }
  return { released, remindersSent, remindersMissed };
}
