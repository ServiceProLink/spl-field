import type { Hono } from "hono";
import { ApiError } from "../services/errors";
import type { AppDeps } from "../services/types";
import {
  addHotspot,
  addScene,
  createTour,
  listTours,
  publicSceneImage,
  publicTour,
  readSceneImage,
  reorderScenes,
  updateTour,
} from "./virtualTours";
import { bookableTeam, calendarFeed, calendarIcs, createDeadline, createEvent, teammateAvailability, deleteEvent, eventIcs, listEvents, previewEventReminder, sendEventReminder, updateDeadline, updateEvent } from "./calendar";
import { agentDashboard, saveAgentGoal, saveUserZone, teamDashboard } from "./dashboard";
import { isDealStewardDemoCompany, resetDealStewardDemo } from "./demo";
import { complianceQueue, listDocuments, readDocumentFile, reviewDeal, reviewDocument, uploadDocument } from "./documents";
import { attachLibraryForm, listFormLibrary, saveLicensedCopy } from "./formLibrary";
import { askDealSteward, askSuggestions } from "./ask";
import { publicOnboardingForm, submitOnboardingForm } from "./onboarding";
import { registerSellerReadinessPublic } from "./sellerReadinessRoutes";
import { registerMilitaryMovePublic } from "./militaryMoveRoutes";
import { registerSellerModulesPublic } from "./sellerModules/routes";
import {
  buildListingKit,
  confirmVoiceNote,
  createShowingFeedbackLink,
  draftRiskAlert,
  getInspectionSummary,
  inspectionRepairDraft,
  listLeadInbox,
  morningBriefing,
  previewVoiceNote,
  voiceNoteStatus,
  queueStatusUpdates,
  riskAlertsFor,
  runMorningBriefingJob,
  saveBriefingEmailDraft,
  saveListingKit,
  savedVoiceSample,
  statusUpdateSetting,
  publicShowingFeedbackForm,
  submitPublicShowingFeedback,
  summarizeInspection,
  summarizeShowingFeedback,
  updateInspectionSummary,
} from "./aiFeatures";
import { previewAutofill, saveAutofillDraft } from "./autofill";
import { createDealStewardFeedback, listDealStewardFeedback } from "./productFeedback";
import { brokerOversight, flagDocument, oversightDeal, requestRevision, signOffDeal } from "./oversight";
import { dealDrawer, listStagePlaybooks, reminderDraftsForDeal, saveStagePlaybook, scanReminderDraftsForBroker } from "./playbooks";
import { listShowingFeedback, queueShowingFeedback, recordShowingFeedback } from "./feedback";
import {
  createApiKey,
  createWebhook,
  ingestInboundLead,
  listApiKeys,
  listDeliveries,
  listWebhooks,
  revokeApiKey,
  sendWebhookTest,
} from "./integrations";
import { ingestLeadEmail, leadEmailSettings } from "./leadInbox";
import { calculateNetSheet, getNetSheet, saveNetSheet } from "./netSheet";
import { createSignatureRequest, getSignatureRequest, listSignatureRequests, publicCertificate, publicSignature, publicSignaturePdf, readCertificate, signDocument } from "./signatures";
import {
  applyContractRead,
  applyDates,
  approveCommission,
  cdaPdf,
  commissionTotals,
  createShare,
  decideFile,
  ensureCalendarFeed,
  latestContractRead,
  regenerateCalendarFeed,
  revokeCalendarFeed,
  fileReviewFor,
  getCommission,
  getLifecycleSettings,
  handleSignatureWebhook,
  importEnvelope,
  integrationsOverview,
  isConnectProvider,
  listImportable,
  listOpenReviews,
  previewDates,
  publicCalendarFeed,
  publicClientPage,
  readContract,
  revokeShare,
  saveCommission,
  saveLifecycleSettings,
  saveRequiredDocs,
  sendWithProvider,
  setDocumentShared,
  submitFile,
  syncCalendars,
  syncDealSignatures,
  undoDates,
} from "./officeFeatures";
import { disconnectProvider, finishConnect, startConnect } from "./providers";

function actor(c: { get: (key: string) => unknown }) {
  return c.get("user") as import("../services/types").SessionUser;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "BAD_JSON", "JSON object required.");
  return body as Record<string, unknown>;
}

function meta(c: { req: { header: (name: string) => string | undefined } }) {
  const forwarded = c.req.header("x-forwarded-for");
  return { ip: forwarded?.split(",")[0]?.trim() || c.req.header("x-real-ip") || null, userAgent: c.req.header("user-agent") || null };
}

export function registerDealStewardPhaseRoutes(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/calendar", (c) => c.json(calendarFeed(deps, actor(c), { from: c.req.query("from"), to: c.req.query("to"), dealId: c.req.query("dealId"), eventType: c.req.query("eventType") })));
  app.get("/dealsteward/calendar/export.ics", (c) => c.text(calendarIcs(deps, actor(c), { from: c.req.query("from"), to: c.req.query("to"), dealId: c.req.query("dealId") }), 200, { "Content-Type": "text/calendar; charset=utf-8" }));
  app.get("/dealsteward/calendar/events", (c) => c.json(listEvents(deps, actor(c), { from: c.req.query("from"), to: c.req.query("to"), dealId: c.req.query("dealId"), eventType: c.req.query("eventType"), agentId: c.req.query("agentId") })));
  app.post("/dealsteward/calendar/events", async (c) => c.json(createEvent(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/calendar/bookable", (c) => c.json(bookableTeam(deps, actor(c))));
  app.get("/dealsteward/calendar/availability", (c) => c.json(teammateAvailability(deps, actor(c), { userId: c.req.query("userId"), from: c.req.query("from"), to: c.req.query("to") })));
  app.post("/dealsteward/calendar/deadlines", async (c) => c.json(createDeadline(deps, actor(c), await readJson(c)), 201));
  app.patch("/dealsteward/calendar/deadlines/:id", async (c) => c.json(updateDeadline(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.patch("/dealsteward/calendar/events/:id", async (c) => c.json(updateEvent(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.delete("/dealsteward/calendar/events/:id", (c) => c.json(deleteEvent(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/calendar/events/:id/ics", (c) => c.text(eventIcs(deps, actor(c), c.req.param("id")), 200, { "Content-Type": "text/calendar; charset=utf-8" }));
  app.post("/dealsteward/calendar/events/:id/reminder/preview", async (c) => {
    const body = await readJson(c);
    return c.json(previewEventReminder(deps, actor(c), c.req.param("id"), String(body.partyId ?? "")));
  });
  app.post("/dealsteward/calendar/events/:id/reminder/send", async (c) => {
    const body = await readJson(c);
    return c.json(await sendEventReminder(deps, actor(c), c.req.param("id"), String(body.partyId ?? ""), body.confirm === true));
  });
  app.post("/dealsteward/calendar/events/:id/feedback-draft", (c) => c.json(queueShowingFeedback(deps, actor(c), c.req.param("id"))));

  app.get("/dealsteward/deals/:id/drawer", (c) => c.json(dealDrawer(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/deals/:id/reminder-drafts", (c) => c.json(reminderDraftsForDeal(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/playbooks", (c) => c.json(listStagePlaybooks(deps, actor(c))));
  app.put("/dealsteward/playbooks/:stage", async (c) => c.json(saveStagePlaybook(deps, actor(c), c.req.param("stage"), await readJson(c))));
  app.post("/dealsteward/automation/scan-reminders", (c) => c.json(scanReminderDraftsForBroker(deps, actor(c))));
  app.get("/dealsteward/form-library", (c) => c.json(listFormLibrary(deps, actor(c))));
  app.post("/dealsteward/deals/:id/form-library/:formId", (c) => c.json(attachLibraryForm(deps, actor(c), c.req.param("id"), c.req.param("formId")), 201));
  app.post("/dealsteward/form-library/:formId/licensed-copy", async (c) => c.json(await saveLicensedCopy(deps, actor(c), c.req.param("formId"), await readJson(c)), 201));
  app.get("/dealsteward/ask", (c) => c.json({ suggestions: askSuggestions(), provider: "rules" }));
  app.post("/dealsteward/ask", async (c) => {
    const body = await readJson(c);
    return c.json(await askDealSteward(deps, actor(c), String(body.question ?? "")));
  });
  app.post("/dealsteward/product-feedback", async (c) => c.json(await createDealStewardFeedback(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/product-feedback", (c) => c.json(listDealStewardFeedback(deps, actor(c))));
  app.post("/dealsteward/deals/:id/autofill/preview", async (c) => c.json(await previewAutofill(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/autofill", async (c) => c.json(await saveAutofillDraft(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.get("/dealsteward/deals/:id/documents", (c) => c.json(listDocuments(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/documents", async (c) => c.json(uploadDocument(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.get("/dealsteward/documents/:id/file", (c) => {
    const file = readDocumentFile(deps, actor(c), c.req.param("id"));
    const filename = file.filename.replace(/[^A-Za-z0-9._ -]/g, "").trim().slice(0, 80) || "document.pdf";
    return c.body(new Uint8Array(file.bytes), 200, {
      "Content-Type": file.contentType || "application/pdf",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    });
  });
  app.post("/dealsteward/documents/:id/review", async (c) => c.json(reviewDocument(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/compliance", async (c) => c.json(reviewDeal(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.get("/dealsteward/compliance/queue", (c) => c.json(complianceQueue(deps, actor(c))));
  app.get("/dealsteward/oversight", (c) => c.json(brokerOversight(deps, actor(c), { agentId: c.req.query("agentId"), stage: c.req.query("stage"), attention: c.req.query("attention") })));
  app.get("/dealsteward/oversight/deals/:id", (c) => c.json(oversightDeal(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/oversight/deals/:id/sign-off", async (c) => c.json(signOffDeal(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/oversight/deals/:id/request-revision", async (c) => c.json(requestRevision(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/oversight/documents/:id/flag", async (c) => c.json(flagDocument(deps, actor(c), c.req.param("id"), await readJson(c))));

  app.post("/dealsteward/net-sheet/calculate", async (c) => c.json(calculateNetSheet(await readJson(c))));
  app.get("/dealsteward/deals/:id/net-sheet", (c) => c.json(getNetSheet(deps, actor(c), c.req.param("id"))));
  app.put("/dealsteward/deals/:id/net-sheet", async (c) => c.json(saveNetSheet(deps, actor(c), c.req.param("id"), await readJson(c))));

  app.get("/dealsteward/deals/:id/feedback", (c) => c.json(listShowingFeedback(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/deals/:id/feedback/summary", (c) => summarizeShowingFeedback(deps, actor(c), c.req.param("id")).then((body) => c.json(body)));
  app.post("/dealsteward/deals/:id/feedback-links", async (c) => c.json(createShowingFeedbackLink(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.get("/dealsteward/deals/:id/inspection-summary", (c) => c.json(getInspectionSummary(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/inspection-summary", async (c) => c.json(await summarizeInspection(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.put("/dealsteward/deals/:id/inspection-summary/:artifactId", async (c) => c.json(updateInspectionSummary(deps, actor(c), c.req.param("id"), c.req.param("artifactId"), await readJson(c))));
  app.post("/dealsteward/deals/:id/inspection-summary/:artifactId/repair-draft", (c) => c.json(inspectionRepairDraft(deps, actor(c), c.req.param("id"), c.req.param("artifactId")), 201));
  app.get("/dealsteward/deals/:id/status-updates", (c) => c.json(statusUpdateSetting(deps, actor(c), c.req.param("id"))));
  app.put("/dealsteward/deals/:id/status-updates", async (c) => {
    const body = await readJson(c);
    return c.json(statusUpdateSetting(deps, actor(c), c.req.param("id"), body.enabled === true));
  });
  app.get("/dealsteward/deals/:id/voice-notes/status", (c) => c.json(voiceNoteStatus(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/voice-notes/preview", async (c) => c.json(await previewVoiceNote(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/voice-notes/confirm", async (c) => c.json(confirmVoiceNote(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.get("/dealsteward/deals/:id/voice-notes/sample", (c) => c.json(savedVoiceSample(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/listing-packs/:id/kit", async (c) => c.json(await buildListingKit(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.put("/dealsteward/listing-packs/:id/kit", async (c) => c.json(saveListingKit(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/feedback", async (c) => c.json(recordShowingFeedback(deps, actor(c), c.req.param("id"), await readJson(c)), 201));

  app.get("/dealsteward/deals/:id/signatures", (c) => c.json(listSignatureRequests(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/signatures", async (c) => c.json(createSignatureRequest(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.get("/dealsteward/signatures/:id", (c) => c.json(getSignatureRequest(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/signatures/:id/certificate", (c) => {
    const file = readCertificate(deps, actor(c), c.req.param("id"));
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": "application/pdf" });
  });

  app.get("/dealsteward/deals/:id/tours", (c) => c.json(listTours(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/tours", async (c) => c.json(createTour(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.patch("/dealsteward/tours/:id", async (c) => c.json(updateTour(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/tours/:id/scenes", async (c) => c.json(addScene(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.post("/dealsteward/tours/:id/scenes/reorder", async (c) => c.json(reorderScenes(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/tours/:id/scenes/:sceneId/hotspots", async (c) => c.json(addHotspot(deps, actor(c), c.req.param("id"), c.req.param("sceneId"), await readJson(c)), 201));
  app.get("/dealsteward/tours/:id/scenes/:sceneId/image", (c) => {
    const file = readSceneImage(deps, actor(c), c.req.param("id"), c.req.param("sceneId"));
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": file.contentType });
  });

  app.get("/dealsteward/integrations/api-keys", (c) => c.json(listApiKeys(deps, actor(c))));
  app.post("/dealsteward/integrations/api-keys", async (c) => c.json(createApiKey(deps, actor(c), await readJson(c)), 201));
  app.post("/dealsteward/integrations/api-keys/:id/revoke", (c) => c.json(revokeApiKey(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/integrations/webhooks", (c) => listWebhooks(deps, actor(c)).then((body) => c.json(body)));
  app.post("/dealsteward/integrations/webhooks", async (c) => c.json(await createWebhook(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/integrations/webhooks/:id/deliveries", (c) => c.json(listDeliveries(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/integrations/webhooks/:id/test", (c) => sendWebhookTest(deps, actor(c), c.req.param("id")).then((body) => c.json(body)));
  app.post("/dealsteward/webhooks/inbound/lead", async (c) => c.json(await ingestInboundLead(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/integrations/lead-email", (c) => c.json(leadEmailSettings(deps, actor(c))));
  app.post("/dealsteward/demo/reset", (c) => {
    const user = actor(c);
    if (!isDealStewardDemoCompany(user.companyId) || user.role !== "owner") {
      throw new ApiError(403, "FORBIDDEN", "Only the sample brokerage owner can reset that sample data.");
    }
    return c.json(resetDealStewardDemo(deps.db, deps.now(), deps.uploadDir));
  });

  app.get("/dealsteward/integrations/providers", (c) => c.json(integrationsOverview(deps, actor(c))));
  app.get("/dealsteward/integrations/providers/:provider/start", (c) => {
    const provider = c.req.param("provider");
    if (!isConnectProvider(provider)) throw new ApiError(404, "NOT_FOUND", "Unknown provider.");
    return c.json(startConnect(deps, actor(c), provider));
  });
  app.delete("/dealsteward/integrations/providers/:provider", (c) => {
    const provider = c.req.param("provider");
    if (!isConnectProvider(provider)) throw new ApiError(404, "NOT_FOUND", "Unknown provider.");
    return c.json(disconnectProvider(deps, actor(c), provider));
  });
  app.post("/dealsteward/integrations/calendars/sync", (c) => syncCalendars(deps, actor(c)).then((body) => c.json(body)));
  app.post("/dealsteward/calendar/feed", (c) => c.json(ensureCalendarFeed(deps, actor(c))));
  app.post("/dealsteward/calendar/feed/revoke", (c) => c.json(revokeCalendarFeed(deps, actor(c))));
  app.post("/dealsteward/calendar/feed/regenerate", (c) => c.json(regenerateCalendarFeed(deps, actor(c))));
  app.get("/dealsteward/dashboard", (c) => agentDashboard(deps, actor(c), { period: c.req.query("period"), agentId: c.req.query("agentId") }).then((body) => c.json(body)));
  app.get("/dealsteward/team-dashboard", (c) => teamDashboard(deps, actor(c), { period: c.req.query("period") }).then((body) => c.json(body)));
  app.put("/dealsteward/goals", async (c) => c.json(saveAgentGoal(deps, actor(c), await readJson(c))));
  app.put("/dealsteward/timezone", async (c) => c.json(saveUserZone(deps, actor(c), await readJson(c))));
  app.get("/dealsteward/briefing", (c) => morningBriefing(deps, actor(c)).then((body) => c.json(body)));
  app.post("/dealsteward/briefing/email-draft", (c) => c.json(saveBriefingEmailDraft(deps, actor(c))));
  app.post("/dealsteward/automation/morning-briefing", (c) => runMorningBriefingJob(deps).then((body) => c.json(body)));
  app.get("/dealsteward/risk-alerts", (c) => c.json({ alerts: riskAlertsFor(deps, actor(c)), sourceLabel: "Rule-based — no model configured" }));
  app.post("/dealsteward/risk-alerts/draft", async (c) => c.json(draftRiskAlert(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/leads", (c) => c.json(listLeadInbox(deps, actor(c))));
  app.post("/dealsteward/automation/status-updates", (c) => c.json(queueStatusUpdates(deps, actor(c))));
  app.get("/dealsteward/lifecycle", (c) => c.json(getLifecycleSettings(deps, actor(c))));
  app.put("/dealsteward/lifecycle", async (c) => c.json(saveLifecycleSettings(deps, actor(c), await readJson(c))));
  app.put("/dealsteward/required-docs", async (c) => c.json(saveRequiredDocs(deps, actor(c), await readJson(c))));
  app.get("/dealsteward/file-reviews", (c) => c.json(listOpenReviews(deps, actor(c))));
  app.get("/dealsteward/commissions", (c) => c.json(commissionTotals(deps, actor(c))));

  app.post("/dealsteward/deals/:id/dates/preview", async (c) => c.json(previewDates(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/dates/apply", async (c) => c.json(applyDates(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/dates/undo", (c) => c.json(undoDates(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/deals/:id/contract-read", (c) => c.json(latestContractRead(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/contract-read", async (c) => c.json(await readContract(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/contract-read/:readId/apply", async (c) => c.json(applyContractRead(deps, actor(c), c.req.param("id"), c.req.param("readId"), await readJson(c))));
  app.get("/dealsteward/deals/:id/file-review", (c) => c.json(fileReviewFor(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/file-review/submit", (c) => c.json(submitFile(deps, actor(c), c.req.param("id"))));
  app.post("/dealsteward/deals/:id/file-review/decide", async (c) => c.json(decideFile(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.get("/dealsteward/deals/:id/commission", (c) => c.json(getCommission(deps, actor(c), c.req.param("id"))));
  app.put("/dealsteward/deals/:id/commission", async (c) => c.json(saveCommission(deps, actor(c), c.req.param("id"), await readJson(c))));
  app.post("/dealsteward/deals/:id/commission/approve", (c) => c.json(approveCommission(deps, actor(c), c.req.param("id"))));
  app.get("/dealsteward/deals/:id/cda", (c) => {
    const bytes = cdaPdf(deps, actor(c), c.req.param("id"));
    return c.body(new Uint8Array(bytes), 200, { "Content-Type": "application/pdf" });
  });
  app.post("/dealsteward/deals/:id/share", async (c) => c.json(createShare(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.post("/dealsteward/deals/:id/share/:token/revoke", (c) => c.json(revokeShare(deps, actor(c), c.req.param("id"), c.req.param("token"))));
  app.post("/dealsteward/documents/:id/share", async (c) => {
    const body = await readJson(c);
    return c.json(setDocumentShared(deps, actor(c), c.req.param("id"), body.shared !== false));
  });
  app.post("/dealsteward/deals/:id/provider-signatures", async (c) => c.json(await sendWithProvider(deps, actor(c), c.req.param("id"), await readJson(c)), 201));
  app.post("/dealsteward/deals/:id/signatures/sync", (c) => syncDealSignatures(deps, actor(c), c.req.param("id")).then((body) => c.json(body)));
  app.get("/dealsteward/integrations/docusign/completed", (c) => listImportable(deps, actor(c), "docusign").then((body) => c.json(body)));
  app.get("/dealsteward/integrations/dotloop/completed", (c) => listImportable(deps, actor(c), "dotloop").then((body) => c.json(body)));
  app.post("/dealsteward/deals/:id/import/docusign", async (c) => c.json(await importEnvelope(deps, actor(c), c.req.param("id"), "docusign", textId(await readJson(c)))));
  app.post("/dealsteward/deals/:id/import/dotloop", async (c) => c.json(await importEnvelope(deps, actor(c), c.req.param("id"), "dotloop", textId(await readJson(c)))));
}

function textId(body: Record<string, unknown>): string {
  return typeof body.externalId === "string" ? body.externalId.trim() : "";
}

export function registerDealStewardPublic(app: Hono, deps: AppDeps): void {
  app.get("/sign/:token", (c) => c.json(publicSignature(deps, c.req.param("token"), meta(c))));
  app.get("/sign/:token/document", (c) => {
    const file = publicSignaturePdf(deps, c.req.param("token"));
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": "application/pdf" });
  });
  app.get("/sign/:token/certificate", (c) => {
    const file = publicCertificate(deps, c.req.param("token"));
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": "application/pdf" });
  });
  app.post("/sign/:token", async (c) => c.json(signDocument(deps, c.req.param("token"), await readJson(c), meta(c))));
  app.get("/tour/:slug", (c) => c.json(publicTour(deps, c.req.param("slug"))));
  app.get("/tour/:slug/scenes/:sceneId/image", (c) => {
    const file = publicSceneImage(deps, c.req.param("slug"), c.req.param("sceneId"));
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": file.contentType, "Cache-Control": "public, max-age=3600" });
  });
  app.get("/client/:token", (c) => c.json(publicClientPage(deps, c.req.param("token"))));
  app.get("/dealsteward/onboarding/:token", (c) => c.json(publicOnboardingForm(deps, c.req.param("token"))));
  app.post("/dealsteward/onboarding/:token", async (c) => c.json(submitOnboardingForm(deps, c.req.param("token"), await readJson(c)), 201));
  app.get("/showing-feedback/:token", (c) => c.json(publicShowingFeedbackForm(deps, c.req.param("token"))));
  app.post("/showing-feedback/:token", async (c) => c.json(submitPublicShowingFeedback(deps, c.req.param("token"), await readJson(c)), 201));
  app.get("/dealsteward/calendar/feed/:token", (c) => c.text(publicCalendarFeed(deps, c.req.param("token").replace(/\.ics$/, "")), 200, { "Content-Type": "text/calendar; charset=utf-8" }));
  app.get("/dealsteward/integrations/oauth/:provider/callback", async (c) => {
    const provider = c.req.param("provider");
    if (!isConnectProvider(provider)) throw new ApiError(404, "NOT_FOUND", "Unknown provider.");
    const done = await finishConnect(deps, provider, c.req.query("code") || "", c.req.query("state") || "");
    return c.json({ connected: true, provider, companyId: done.companyId });
  });
  app.post("/dealsteward/hooks/docusign", async (c) => c.json(await handleSignatureWebhook(deps, "docusign", await c.req.text(), c.req.header("x-docusign-signature-1") ?? null)));
  app.post("/dealsteward/hooks/dotloop", async (c) => c.json(await handleSignatureWebhook(deps, "dotloop", await c.req.text(), c.req.header("x-dotloop-signature") ?? null)));
  app.post("/dealsteward/webhooks/inbound-email/:companyId", async (c) => {
    const token = c.req.header("x-dealsteward-inbound-token") || c.req.query("token") || "";
    return c.json(await ingestLeadEmail(deps, c.req.param("companyId"), token, await readJson(c)));
  });
  registerSellerReadinessPublic(app, deps);
  registerMilitaryMovePublic(app, deps);
  registerSellerModulesPublic(app, deps);
}
