import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canSeeEveryDeal } from "@serviceprolink/shared";
import { id, many, one, run } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { isDealStewardDemoCompany } from "./demo";

export const DEALSTEWARD_FEEDBACK_TO = "admin@serviceprolink.io";
const CATEGORIES = new Set(["bug", "idea", "question"]);

function text(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function notifyAdmin(companyId: string, subject: string, body: string): Promise<"held_demo" | "sent" | "not_configured"> {
  if (isDealStewardDemoCompany(companyId)) return "held_demo";
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM?.trim();
  if (!key || !from) return "not_configured";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [DEALSTEWARD_FEEDBACK_TO], subject, text: body }),
  });
  return response.ok ? "sent" : "not_configured";
}

export async function createDealStewardFeedback(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const message = text(input.message);
  if (message.length < 3) throw new ApiError(400, "BAD_REQUEST", "Tell us what's going on first.");
  const category = CATEGORIES.has(text(input.category, 20)) ? text(input.category, 20) : "question";
  const page = text(input.page, 200) || null;
  const feedbackId = id("dsfb");
  const office = officeName(deps, user.companyId);
  let screenshotPath: string | null = null;
  let screenshotType: string | null = null;
  const shot = input.screenshot as { contentType?: unknown; dataBase64?: unknown } | undefined;
  if (shot && typeof shot.dataBase64 === "string" && shot.dataBase64) {
    const contentType = String(shot.contentType ?? "image/png").toLowerCase();
    if (!["image/png", "image/jpeg", "image/webp"].includes(contentType)) throw new ApiError(400, "BAD_FILE", "Use a PNG, JPEG, or WebP screenshot.");
    const bytes = Buffer.from(shot.dataBase64.replace(/^data:[^;]+;base64,/, ""), "base64");
    if (!bytes.length || bytes.length > 8_000_000) throw new ApiError(400, "BAD_FILE", "The screenshot needs to be under 8 MB.");
    const folder = path.join(deps.uploadDir, "dealsteward", user.companyId, "feedback");
    mkdirSync(folder, { recursive: true });
    const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    screenshotPath = path.join(folder, `${feedbackId}.${ext}`);
    writeFileSync(screenshotPath, bytes);
    screenshotType = contentType;
  }
  const notifyStatus = await notifyAdmin(user.companyId, `DealSteward feedback (${category})`, `${user.name} (${user.email}) at ${office}\nPage: ${page ?? "unknown"}\n\n${message}`);
  run(
    deps.db,
    `INSERT INTO dealsteward_feedback (
      id, company_id, user_id, user_name, user_email, role, brokerage_name, category, message, page, screenshot_path, screenshot_type, notify_to, notify_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    feedbackId, user.companyId, user.id, user.name, user.email, user.role, office, category, message, page, screenshotPath, screenshotType, DEALSTEWARD_FEEDBACK_TO, notifyStatus, deps.now().toISOString(),
  );
  return {
    id: feedbackId,
    notifyTo: DEALSTEWARD_FEEDBACK_TO,
    notifyStatus,
    confirmation: notifyStatus === "held_demo"
      ? "Saved. The sample brokerage does not email anyone. The broker can still read it here."
      : notifyStatus === "sent"
        ? `Saved and sent to ${DEALSTEWARD_FEEDBACK_TO}.`
        : `Saved for the broker. Email to ${DEALSTEWARD_FEEDBACK_TO} is not configured on this server yet.`,
  };
}

function officeName(deps: AppDeps, companyId: string): string {
  return one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, companyId)?.name ?? "Brokerage";
}

export function listDealStewardFeedback(deps: AppDeps, user: SessionUser) {
  if (!canSeeEveryDeal(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the managing broker can read feedback for this brokerage.");
  const rows = many<{ id: string; user_name: string; category: string; message: string; page: string | null; notify_to: string; notify_status: string; created_at: string; brokerage_name: string | null }>(
    deps.db,
    `SELECT id, user_name, category, message, page, notify_to, notify_status, created_at, brokerage_name FROM dealsteward_feedback WHERE company_id = ? ORDER BY created_at DESC LIMIT 50`,
    user.companyId,
  );
  return { feedback: rows.map((row) => ({ id: row.id, from: row.user_name, brokerage: row.brokerage_name, category: row.category, message: row.message, page: row.page, notifyTo: row.notify_to, notifyStatus: row.notify_status, createdAt: row.created_at })) };
}
