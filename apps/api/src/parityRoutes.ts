/**
 * HCP parity routes (Dec 9 2026). Kept out of app.ts so the big file stays readable.
 * Every feature here respects the company's Features switches (services/features.ts).
 */
import { readFileSync } from "node:fs";
import type { Hono } from "hono";
import { calendarFeed, calendarLink, deleteTeamMessage, handlePortalRequest, listPortalRequests, markTeamRead, portalLink, portalRequest, postTeamMessage, publicPortal, teamMessages, teamUnread } from "./services/community";
import { companyFeatures, presentFeatures, updateFeatures } from "./services/features";
import { addCard, fieldCharge, listCards, refundPayment, removeCard, terminalConnectionToken } from "./services/fieldPay";
import { applyMarkup, attachmentLink, deleteAttachment, jobStamps, listAttachments, markupRules, readAttachmentByToken, recordStamp, saveAttachment, saveMarkupRules, teamLocations } from "./services/files";
import { cancelPlan, listPlanTemplates, listPlans, savePlanTemplate, sellPlan, settlePlanCharge } from "./services/plans";
import { payrollCsv } from "./services/timeclock";
import type { AppDeps } from "./services/types";
import {
  addChecklistToJob, applyTemplateToJob, approveEstimateInPerson, createChecklistTemplate, createSeries, createTask, deleteJobTemplate, deleteTask,
  duplicateJob, listJobTemplates, listTasks, saveJobTemplate, seriesFor, setArrivalWindow, templateFromJob, updateSeries, updateTask,
} from "./services/work";

type ReadJson = (c: { req: { json: () => Promise<unknown> } }) => Promise<Record<string, unknown>>;

/** Public (no login) routes: customer portal, calendar feed, signed file links. Register before the authed app. */
export function registerParityPublic(app: Hono, deps: AppDeps, readJson: ReadJson) {
  app.get("/public/portal/:token", (c) => c.json(publicPortal(deps, c.req.param("token"))));
  app.post("/public/portal/:token/request", async (c) => c.json(await portalRequest(deps, c.req.param("token"), await readJson(c)), 201));
  app.get("/public/calendar/:file", (c) => {
    const file = c.req.param("file");
    const ics = calendarFeed(deps, file.replace(/\.ics$/, ""));
    return c.body(ics, 200, { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "private, max-age=900", "Content-Disposition": 'inline; filename="spl-field.ics"' });
  });
  app.get("/public/attachments/:token", (c) => {
    const file = readAttachmentByToken(deps, c.req.param("token"));
    const safe = file.filename.replace(/["\r\n]/g, "");
    return c.body(new Uint8Array(readFileSync(file.path)), 200, { "Content-Type": file.contentType, "Cache-Control": "private, max-age=300", "Content-Disposition": `inline; filename="${safe}"`, "X-Content-Type-Options": "nosniff" });
  });
}

/** Feature switches for routes that existed before the Features page. */
const FEATURE_PATHS: { pattern: RegExp; key: string }[] = [
  { pattern: /^\/(ask|ai)(\/|$)/, key: "ai_helper" },
  { pattern: /^\/photo-issue/, key: "photo_issues" },
  { pattern: /^\/estimate-requests/, key: "online_booking" },
];

/** Register right after the auth middleware so it runs before the older routes it guards. */
export function registerFeatureGate(authed: Hono, deps: AppDeps) {
  authed.use("*", async (c, next) => {
    const match = FEATURE_PATHS.find((item) => item.pattern.test(c.req.path));
    const user = c.get("user");
    if (match && user && (companyFeatures(deps.db, user.companyId) as Record<string, boolean>)[match.key] === false) {
      return c.json({ error: { code: "FEATURE_OFF", message: "This feature is turned off in Settings > Features." } }, 403);
    }
    await next();
  });
}

export function registerParityRoutes(authed: Hono, deps: AppDeps, readJson: ReadJson) {
  // Features page (owner edits; everyone can read so the app can hide what's off).
  authed.get("/settings/features", (c) => c.json(presentFeatures(deps.db, c.get("user"))));
  authed.patch("/settings/features", async (c) => c.json(updateFeatures(deps, c.get("user"), await readJson(c))));

  // Cards on file, field checkout, Tap to Pay, refunds.
  authed.get("/customers/:id/cards", (c) => c.json(listCards(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/customers/:id/cards", async (c) => c.json(addCard(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.delete("/cards/:id", (c) => c.json(removeCard(deps, c.get("user"), c.req.param("id"))));
  authed.post("/invoices/:id/field-charge", async (c) => c.json(await fieldCharge(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/payments/terminal/connection-token", async (c) => c.json(await terminalConnectionToken(deps, c.get("user"))));
  authed.post("/payments/:id/refund", async (c) => c.json(refundPayment(deps, c.get("user"), c.req.param("id"), await readJson(c))));

  // Jobs: duplicate, recurring series, arrival windows, templates, extra checklists.
  authed.post("/jobs/:id/duplicate", async (c) => c.json(duplicateJob(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.get("/jobs/:id/series", (c) => c.json(seriesFor(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/series", async (c) => c.json(createSeries(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.patch("/jobs/:id/series", async (c) => c.json(updateSeries(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.put("/jobs/:id/arrival", async (c) => c.json(setArrivalWindow(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/jobs/:id/apply-template", async (c) => c.json(applyTemplateToJob(deps, c.get("user"), c.req.param("id"), String((await readJson(c)).templateId ?? ""))));
  authed.post("/jobs/:id/save-template", async (c) => c.json(templateFromJob(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.post("/jobs/:id/checklists", async (c) => c.json(addChecklistToJob(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/jobs/:id/location-stamps", (c) => c.json(jobStamps(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/checklist-templates", async (c) => c.json(createChecklistTemplate(deps, c.get("user"), await readJson(c)), 201));
  authed.get("/job-templates", (c) => c.json(listJobTemplates(deps.db, c.get("user"))));
  authed.post("/job-templates", async (c) => c.json(saveJobTemplate(deps, c.get("user"), null, await readJson(c)), 201));
  authed.put("/job-templates/:id", async (c) => c.json(saveJobTemplate(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.delete("/job-templates/:id", (c) => c.json(deleteJobTemplate(deps, c.get("user"), c.req.param("id"))));

  // Tasks.
  authed.get("/tasks", (c) => c.json(listTasks(deps.db, c.get("user"), { scope: c.req.query("scope") ?? undefined, status: c.req.query("status") ?? undefined })));
  authed.post("/tasks", async (c) => c.json(await createTask(deps, c.get("user"), await readJson(c)), 201));
  authed.patch("/tasks/:id", async (c) => c.json(await updateTask(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.delete("/tasks/:id", (c) => c.json(deleteTask(deps, c.get("user"), c.req.param("id"))));

  // Estimates: customer signs on the tech's phone.
  authed.post("/estimates/:id/approve-in-person", async (c) => c.json(approveEstimateInPerson(deps, c.get("user"), c.req.param("id"), await readJson(c))));

  // Attachments.
  authed.get("/attachments/:kind/:ownerId", (c) => c.json(listAttachments(deps.db, c.get("user"), c.req.param("kind"), c.req.param("ownerId"))));
  authed.post("/attachments/:kind/:ownerId", async (c) => c.json(saveAttachment(deps, c.get("user"), c.req.param("kind"), c.req.param("ownerId"), await readJson(c)), 201));
  authed.post("/attachment-links/:id", (c) => c.json(attachmentLink(deps, c.get("user"), c.req.param("id"))));
  authed.delete("/attachment-files/:id", (c) => c.json(deleteAttachment(deps, c.get("user"), c.req.param("id"))));

  // GPS stamps.
  authed.post("/location/stamp", async (c) => c.json(recordStamp(deps, c.get("user"), await readJson(c)), 201));
  authed.get("/location/team", (c) => c.json(teamLocations(deps.db, c.get("user"))));

  // Price book markup rules; payroll export.
  authed.get("/price-book/markup", (c) => c.json(markupRules(deps.db, c.get("user"))));
  authed.put("/price-book/markup", async (c) => c.json(saveMarkupRules(deps, c.get("user"), await readJson(c))));
  authed.post("/price-book/markup/apply", (c) => c.json(applyMarkup(deps, c.get("user"))));
  authed.get("/time/payroll.csv", (c) => {
    const out = payrollCsv(deps, c.get("user"), c.req.query("week") ?? null);
    return c.body(out.csv, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${out.filename}"` });
  });

  // Service plans.
  authed.get("/service-plan-templates", (c) => c.json(listPlanTemplates(deps.db, c.get("user"))));
  authed.post("/service-plan-templates", async (c) => c.json(savePlanTemplate(deps, c.get("user"), null, await readJson(c)), 201));
  authed.put("/service-plan-templates/:id", async (c) => c.json(savePlanTemplate(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/service-plans", (c) => c.json(listPlans(deps.db, c.get("user"), { customerId: c.req.query("customerId") ?? null, status: c.req.query("status") ?? null })));
  authed.post("/customers/:id/plans", async (c) => c.json(sellPlan(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.post("/service-plans/:id/cancel", (c) => c.json(cancelPlan(deps, c.get("user"), c.req.param("id"))));
  authed.post("/plan-charges/:id/settle", async (c) => c.json(settlePlanCharge(deps, c.get("user"), c.req.param("id"), await readJson(c))));

  // Customer portal, calendar sync, team chat.
  authed.post("/customers/:id/portal-link", async (c) => c.json(portalLink(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/portal-requests", (c) => c.json(listPortalRequests(deps.db, c.get("user"))));
  authed.post("/portal-requests/:id/handled", (c) => c.json(handlePortalRequest(deps, c.get("user"), c.req.param("id"))));
  authed.post("/me/calendar-link", async (c) => c.json(calendarLink(deps, c.get("user"), await readJson(c))));
  authed.get("/team-chat", (c) => c.json(teamMessages(deps.db, c.get("user"), { before: c.req.query("before") ?? null })));
  authed.get("/team-chat/unread", (c) => c.json({ unread: teamUnread(deps.db, c.get("user")) }));
  authed.post("/team-chat", async (c) => c.json(await postTeamMessage(deps, c.get("user"), await readJson(c)), 201));
  authed.post("/team-chat/read", (c) => c.json(markTeamRead(deps, c.get("user"))));
  authed.delete("/team-chat/:id", (c) => c.json(deleteTeamMessage(deps, c.get("user"), c.req.param("id"))));
}
