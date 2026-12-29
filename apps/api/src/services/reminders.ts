import { many } from "../db";
import { releaseQueuedMessages } from "./messages";
import { runAppointmentReminders } from "./appointmentReminders";
import { queueEstimateFollowups, queueInvoiceReminders } from "./approvalDrafts";
import { runUnopenedAutoFollowUp } from "./unopenedEstimates";
import { queueReviewRequests } from "./ai/rep";
import { runPushWatch } from "./push";
import { runLightningWatch } from "./lightning/engine";
import type { AppDeps } from "./types";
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
  // Day-before (estimate and job) and morning-of (job) reminders. These replace the older 9 AM
  // job-only day-before text (message template "day_before"), so a customer never gets both.
  const reminders = await runAppointmentReminders(deps, companyId);
  // Follow-ups and invoice reminders are only queued as drafts here. The office approves each one.
  queueEstimateFollowups(deps, companyId);
  queueInvoiceReminders(deps, companyId);
  await runUnopenedAutoFollowUp(deps, companyId);
  // Review requests after the delay (drafts when that setting is on; the AI rep's own path otherwise).
  queueReviewRequests(deps, companyId);
  // Team alerts (assigned, moved, starts in an hour, estimate approved, payment in). Never customers.
  await runPushWatch(deps, companyId);
  // Lightning Stop Work / all-clear for today's jobs. Team only; never customers.
  await runLightningWatch(deps, companyId).catch((error: unknown) => console.error("Lightning watch failed", error instanceof Error ? error.message : error));
  return { released, remindersSent: reminders.sent, remindersMissed: reminders.skipped };
}
