/**
 * Dispatch Inbox texts that were scheduled for a later time.
 * Each row is claimed with an atomic pending → sending update so two ticks never send the same text twice.
 * Sends go through the same conversation path as a typed reply (opt-out, demo simulation, GHL_ALLOW_OUTBOUND).
 */
import { loadUser } from "./access";
import { sendConversationMessage, unarchiveConversation } from "./conversations";
import { ApiError } from "./errors";
import { many, run } from "../db";
import type { AppDeps } from "./types";

type DueRow = {
  id: string;
  company_id: string;
  customer_id: string;
  sender_user_id: string;
  body: string;
  job_id: string | null;
  estimate_id: string | null;
};

export async function dispatchDueScheduledConversationMessages(deps: AppDeps, options?: { companyId?: string }): Promise<{ sent: number; failed: number; skipped: number }> {
  const now = deps.now().toISOString();
  const due = many<DueRow>(
    deps.db,
    `SELECT id, company_id, customer_id, sender_user_id, body, job_id, estimate_id
     FROM scheduled_conversation_messages
     WHERE status = 'pending' AND scheduled_for <= ? AND (? IS NULL OR company_id = ?)
     ORDER BY scheduled_for, id
     LIMIT 50`,
    now,
    options?.companyId ?? null,
    options?.companyId ?? null,
  );
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of due) {
    const claimed = deps.db
      .prepare(`UPDATE scheduled_conversation_messages SET status = 'sending', claimed_at = ? WHERE id = ? AND company_id = ? AND status = 'pending'`)
      .run(now, row.id, row.company_id);
    if (!claimed.changes) {
      skipped += 1;
      continue;
    }
    const user = loadUser(deps.db, row.sender_user_id);
    if (!user || user.companyId !== row.company_id) {
      run(deps.db, `UPDATE scheduled_conversation_messages SET status = 'failed', error = ? WHERE id = ? AND company_id = ?`, "The person who scheduled this text is no longer active.", row.id, row.company_id);
      failed += 1;
      continue;
    }
    try {
      const result = await sendConversationMessage(deps, user, row.customer_id, {
        body: row.body,
        jobId: row.job_id ?? undefined,
        estimateId: row.estimate_id ?? undefined,
      });
      run(
        deps.db,
        `UPDATE scheduled_conversation_messages SET status = 'sent', sent_message_id = ?, error = NULL WHERE id = ? AND company_id = ?`,
        result.id,
        row.id,
        row.company_id,
      );
      unarchiveConversation(deps.db, row.company_id, row.customer_id);
      sent += 1;
    } catch (error) {
      const reason = error instanceof ApiError ? error.message : error instanceof Error ? error.message : "Text failed";
      run(deps.db, `UPDATE scheduled_conversation_messages SET status = 'failed', error = ? WHERE id = ? AND company_id = ?`, reason, row.id, row.company_id);
      failed += 1;
    }
  }
  return { sent, failed, skipped };
}

export function startConversationScheduler(deps: AppDeps, intervalMs = 15_000): { stop: () => void } {
  let stopped = false;
  let running = false;
  const tick = () => {
    if (stopped || running) return;
    running = true;
    dispatchDueScheduledConversationMessages(deps)
      .catch((error: unknown) => console.error("Scheduled Inbox texts failed", error instanceof Error ? error.message : error))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
