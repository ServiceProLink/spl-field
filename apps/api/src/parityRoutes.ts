/**
 * HCP parity routes (Dec 9 2026). Kept out of app.ts so the big file stays readable.
 * Every feature here respects the company's Features switches (services/features.ts).
 */
import { readFileSync } from "node:fs";
import type { Hono } from "hono";
import { calendarFeed, calendarLink, deleteTeamMessage, handlePortalRequest, listPortalRequests, markTeamRead, portalLink, portalRequest, postTeamMessage, publicPortal, teamMessages, teamUnread } from "./services/community";
import { presentKnowledge, saveKnowledge } from "./services/ai/companyKnowledge";
import { companyFeatures, presentFeatures, updateFeatures } from "./services/features";
import { lightningForJob, lightningStatusForUser, presentLightningSettings, updateLightningSettings } from "./services/lightning/engine";
import { requireDispatch } from "./services/access";
import { addCard, fieldCharge, fieldChargeQuote, listCards, refundPayment, removeCard, terminalConnectionToken } from "./services/fieldPay";
import { applyMarkup, attachmentLink, deleteAttachment, jobStamps, listAttachments, markupRules, readAttachmentByToken, recordStamp, saveAttachment, saveMarkupRules, teamLocations } from "./services/files";
import { cancelPlan, listPlanTemplates, listPlans, savePlanTemplate, sellPlan, settlePlanCharge } from "./services/plans";
import { payrollCsv } from "./services/timeclock";
import type { AppDeps } from "./services/types";
import {
  addContact, addEstimateChecklist, addLateFeeNow, answerEstimateChecklist, archiveJobFieldDef, checklistPdfByToken, checklistPdfLink, createBatchInvoice,
  duplicateCustomers, estimateChecklist, jobFieldValues, leaderboard, listContacts, listJobFieldDefs, markupsFor, mergeCustomers, photoMarkup, presentLateFees,
  removeContact, removeEstimateChecklistItem, saveCustomerExtras, saveJobFieldDef, saveLateFees, savePhotoMarkup, setJobFieldValues, setLanguage, teamSchedule,
  uninvoicedJobs, waiveLateFee,
} from "./services/round2";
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
  { pattern: /^\/visualizer(\/|$)/, key: "aiFloorVisualizer" },
  { pattern: /^\/(estimates|leads|jobs)\/[^/]+\/visualizations/, key: "aiFloorVisualizer" },
  { pattern: /^\/(estimates|leads|jobs)\/[^/]+\/measurements/, key: "satelliteArMeasuring" },
  { pattern: /^\/settings\/measure/, key: "satelliteArMeasuring" },
  { pattern: /^\/measure-shares/, key: "satelliteArMeasuring" },
  { pattern: /^\/(jobs\/[^/]+\/)?change-orders/, key: "changeOrders" },
  { pattern: /^\/estimates\/walk-and-talk/, key: "voiceToEstimate" },
  { pattern: /^\/jobs\/[^/]+\/(marketing|review-request)/, key: "beforeAfterMarketing" },
  { pattern: /^\/dispatch\/route/, key: "routeDispatchTracker" },
  { pattern: /^\/(jobs|estimates)\/[^/]+\/tracking/, key: "routeDispatchTracker" },
  { pattern: /^\/estimates\/[^/]+\/unopened-follow-up/, key: "unopenedEstimateFollowUp" },
  { pattern: /^\/lightning\/(settings|jobs|status)/, key: "lightningStormSafety" },
  { pattern: /^\/jobs\/[^/]+\/lightning/, key: "lightningStormSafety" },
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
  authed.get("/settings/features", (c) => {
    requireDispatch(c.get("user")); // Dec 10 2026: Features is office-only (the phone reads companyFeatures from /auth/me)
    return c.json(presentFeatures(deps.db, c.get("user")));
  });
  authed.patch("/settings/features", async (c) => c.json(updateFeatures(deps, c.get("user"), await readJson(c))));

  authed.get("/lightning/settings", (c) => c.json(presentLightningSettings(deps.db, c.get("user"))));
  authed.patch("/lightning/settings", async (c) => c.json(updateLightningSettings(deps, c.get("user"), await readJson(c))));
  authed.get("/lightning/status", async (c) => c.json(await lightningStatusForUser(deps, c.get("user"), c.req.query("date") || undefined)));
  authed.get("/jobs/:id/lightning", async (c) => c.json(await lightningForJob(deps, c.get("user"), c.req.param("id"))));

  // Cards on file, field checkout, Tap to Pay, refunds.
  authed.get("/customers/:id/cards", (c) => c.json(listCards(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/customers/:id/cards", async (c) => c.json(addCard(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.delete("/cards/:id", (c) => c.json(removeCard(deps, c.get("user"), c.req.param("id"))));
  authed.get("/invoices/:id/field-charge/quote", (c) => c.json(fieldChargeQuote(deps, c.get("user"), c.req.param("id"), { amount: c.req.query("amount"), tip: c.req.query("tip") })));
  authed.post("/invoices/:id/field-charge", async (c) => c.json(await fieldCharge(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/payments/terminal/connection-token", async (c) => c.json(await terminalConnectionToken(deps, c.get("user"))));
  authed.post("/payments/:id/refund", async (c) => c.json(await refundPayment(deps, c.get("user"), c.req.param("id"), await readJson(c))));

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

/** Round 2 public route: signed checklist PDF links (15 minutes). */
export function registerRound2Public(app: Hono, deps: AppDeps) {
  app.get("/public/checklists/:token", (c) => {
    const out = checklistPdfByToken(deps, c.req.param("token"));
    return c.body(Buffer.from(out.bytes), 200, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${out.filename}"`, "Cache-Control": "private, no-store" });
  });
}

/** Round 2 routes (Dec 9 2026 afternoon). */
export function registerRound2Routes(authed: Hono<any>, deps: AppDeps, readJson: ReadJson) {
  // Custom job fields.
  authed.get("/job-fields", (c) => {
    requireDispatch(c.get("user")); // Dec 10 2026: Job fields settings is office-only (job values use /jobs/:id/fields)
    return c.json(listJobFieldDefs(deps.db, c.get("user")));
  });
  authed.post("/job-fields", async (c) => c.json(saveJobFieldDef(deps, c.get("user"), await readJson(c)), 201));
  authed.put("/job-fields/:id", async (c) => c.json(saveJobFieldDef(deps, c.get("user"), await readJson(c), c.req.param("id"))));
  authed.delete("/job-fields/:id", (c) => c.json(archiveJobFieldDef(deps, c.get("user"), c.req.param("id"))));
  authed.get("/jobs/:id/fields", (c) => c.json(jobFieldValues(deps.db, c.get("user"), c.req.param("id"))));
  authed.put("/jobs/:id/fields", async (c) => c.json(setJobFieldValues(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  // Batch invoices, late fees.
  authed.get("/customers/:id/uninvoiced-jobs", (c) => c.json(uninvoicedJobs(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/customers/:id/batch-invoice", async (c) => c.json({ invoice: createBatchInvoice(deps, c.get("user"), c.req.param("id"), await readJson(c)) }, 201));
  authed.get("/settings/late-fees", (c) => c.json(presentLateFees(deps.db, c.get("user"))));
  authed.put("/settings/late-fees", async (c) => c.json(saveLateFees(deps, c.get("user"), await readJson(c))));
  // What the AI knows about this business (owner only; each company only ever sees and uses its own).
  authed.get("/settings/ai-knowledge", (c) => c.json(presentKnowledge(deps.db, c.get("user"))));
  authed.put("/settings/ai-knowledge", async (c) => c.json(saveKnowledge(deps, c.get("user"), await readJson(c))));
  authed.post("/invoices/:id/late-fee", (c) => c.json({ invoice: addLateFeeNow(deps, c.get("user"), c.req.param("id")) }));
  authed.post("/invoices/:id/late-fee/waive", (c) => c.json({ invoice: waiveLateFee(deps, c.get("user"), c.req.param("id")) }));
  // Customers: duplicates, merge, company name, billing address, contacts.
  authed.get("/customers/:id/duplicates", (c) => c.json(duplicateCustomers(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/customers/:id/merge", async (c) => c.json(mergeCustomers(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/customers/:id/contacts", (c) => c.json(listContacts(deps.db, c.get("user"), c.req.param("id"))));
  authed.patch("/customers/:id/extras", async (c) => c.json(saveCustomerExtras(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/customers/:id/contacts", async (c) => c.json(addContact(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.delete("/customer-contacts/:id", (c) => c.json(removeContact(deps, c.get("user"), c.req.param("id"))));
  // Checklists on estimates, checklist PDFs.
  authed.get("/estimates/:id/checklist", (c) => c.json(estimateChecklist(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/estimates/:id/checklist", async (c) => c.json(addEstimateChecklist(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.patch("/estimate-checklist-items/:id", async (c) => c.json(answerEstimateChecklist(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.delete("/estimate-checklist-items/:id", (c) => c.json(removeEstimateChecklistItem(deps, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/checklist-pdf", (c) => c.json(checklistPdfLink(deps, c.get("user"), "job", c.req.param("id"))));
  authed.post("/estimates/:id/checklist-pdf", (c) => c.json(checklistPdfLink(deps, c.get("user"), "estimate", c.req.param("id"))));
  // Photo markup.
  authed.get("/photo-markup/:kind/:id", (c) => c.json(photoMarkup(deps.db, c.get("user"), c.req.param("kind"), c.req.param("id"))));
  authed.put("/photo-markup/:kind/:id", async (c) => c.json(savePhotoMarkup(deps, c.get("user"), c.req.param("kind"), c.req.param("id"), await readJson(c))));
  authed.post("/photo-markup/:kind/lookup", async (c) => c.json(markupsFor(deps.db, c.get("user"), c.req.param("kind"), ((await readJson(c)).ids as string[] | undefined) ?? [])));
  // Team schedule (techs, when allowed), leaderboard, language.
  authed.get("/schedule/team", (c) => c.json(teamSchedule(deps.db, c.get("user"), { from: c.req.query("from") ?? null, days: c.req.query("days") ?? null })));
  authed.get("/reports/leaderboard", (c) => c.json(leaderboard(deps, c.get("user"), c.req.query("period") ?? null)));
  authed.put("/me/language", async (c) => c.json(setLanguage(deps, c.get("user"), await readJson(c))));
}
