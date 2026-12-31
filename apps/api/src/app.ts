import { isMediaPath, legacyMediaQueryAllowed, readMediaUrl, signMediaUrl } from "./mediaUrls";
import { LoginLimiter } from "./loginLimiter";
import { phoneOptedOut, SMS_LOG_BLOCK } from "./smsOptOut";
import { createWebhook, deleteWebhook, listWebhookDeliveries, listWebhooks, revealWebhookSecret, rotateOutboundWebhookSecret, sendWebhookTest, updateWebhook } from "./services/outboundWebhooks";
import { PUBLIC_DEMO_COMPANY_ID, PUBLIC_DEMO_OWNER_ID, ensurePublicDemoCompany, isPublicDemoCompany, publicDemoBlockedReason, publicDemoEnabled, publicDemoFetch, publicDemoInboundPath, publicDemoInfo } from "./publicDemo";
import { dealStewardDemoEnabled, ensureDealStewardDemo, resolveDealStewardDemoPersona } from "./dealsteward/demo";
import { DEALSTEWARD_PRODUCTION_ORIGINS } from "@serviceprolink/shared";
import { runAsPublicDemo } from "./services/ai/publicDemoGuard";
import { assigneeMatchSql } from "./services/assignees";
import QRCode from "qrcode";
import { addCustomerAddress, companyJobTags, createAddonEstimate, customerPhotosForEstimate, deleteCustomerAddress, deleteEstimateTemplate, listCustomerAddresses, listEstimateTemplates, applyEstimateTemplate, saveEstimateTemplate, setJobTags, setPhotoCustomerVisible, useAddressOnJob } from "./services/p2extras";
import { placeKey, rememberPlacePoint, resolveHousePoint } from "./services/housePoint";
import { addVisit, deleteVisit, listVisits, updateVisit } from "./services/visits";
import { markAlertsRead, myAlerts, pushSettings, registerPushToken, savePushSettings, sendTestPush, setDevicePush, unregisterPushToken } from "./services/push";
import { approveDraft, draftSettings, listApprovalDrafts, skipDraft, updateDraftSettings } from "./services/approvalDrafts";
import { addCrewMember, createCrew, deleteCrew, listCrews, removeCrewMember, updateCrew } from "./services/crews";
import { matchesCustomerSearch, normalizeSearch } from "./services/search";
import { globalSearch, homeSummary } from "./services/home";
import { createCustomer, customerProfileFields, customerTabs, updateCustomerColumns } from "./services/customerProfile";
import { cancelTrial, convertDueTrial, resumeTrial, saveDemoCard, startTrialWhenTextingEnabled, trialForSession } from "./services/trial";
import { SEAT_PRICING, billingProvider, createBillingCheckout, createBillingPortal, handleBillingWebhook, syncSeats } from "./services/stripeBilling";
import {
  approveShifts,
  clockIn,
  clockOut,
  clockStatus,
  endBreak,
  listEditRequests,
  managerAddShift,
  managerEditShift,
  requestEdit,
  reviewEditRequest,
  setMemberPay,
  shiftHistory,
  startBreak,
  timesheet,
  unapproveShift,
} from "./services/timeclock";
import { reports } from "./services/reports";
import { addPresetChecklist, companyServiceTypes, presentTradeSettings, updateTradeSettings } from "./services/tradeConfig";
import { readFileSync } from "node:fs";
import { INTAKE_MAX_BODY_BYTES, createIntakeLink, getIntakeDetail, inviteLanding, issueSignupIntakeLink, listIntakeAlerts, listIntakeLinks, openIntakeForm, readIntakeFile, refreshIntakeSession, reissueInvite, resendIntakeLink, revealEin, revokeIntakeLink, submitIntake } from "./services/intake";
import { checklistType, parseOptions } from "./services/checklistTypes";
import { checklistRequired, cleanSteps, replaceTemplateSteps, syncOpenJobs } from "./services/checklistEdit";
import { GHL_CUSTOM_FIELDS, canDispatch, canManageWorkspace, normalizePhone, type Role } from "@serviceprolink/shared";
import { listTrash, previewDelete, purgeTrash, restoreTrash, trashRecord, type TrashKind } from "./services/trash";
import { Hono, type Context } from "hono";
import { registerFeatureGate, registerParityPublic, registerParityRoutes, registerRound2Public, registerRound2Routes } from "./parityRoutes";
import { userLanguage } from "./services/round2";
import { autoInvoiceOnFinish } from "./services/work";
import { companyFeatures, featureOn } from "./services/features";
import { cors } from "hono/cors";
import { many, one, run } from "./db";
import { loadUser, loadUserByEmail, requireDispatch } from "./services/access";
import { createOfficeEstimate, decideEstimate, listEstimateRequests, presentBookingChannel, setGoogleAiModePreference } from "./services/bookingChannel";
import { createCampaign, listCampaigns, listReviewJobs, marketingOverview, previewReviewRequest, refuseCampaignSend, setReviewAutoRequest, submitCampaignForApproval, updateCampaign, websiteOverview } from "./services/marketing";
import { resolveCompanyGhl } from "./services/ghlResolve";
import { ApiError } from "./services/errors";
import {
  addNote,
  clock,
  completeJob,
  createManualJob,
  getJobDetail,
  listJobs,
  markEnRoute,
  readPhoto,
  replaceJobLines,
  retagPhoto,
  savePhoto,
  saveSignature,
  startJob,
  updateChecklistItem,
  updateJobPlan,
  editNote,
} from "./services/jobs";
import { buildJobCollage, generateDraftsAfterComplete, generateJobMarketingDrafts, jobMarketingOverview, previewJobReviewRequest, readJobCollage, readPublicAfterPhoto, sendJobReviewRequest, setJobPhotoMarketingConsent } from "./services/jobMarketing";
import { listInbox, listTemplates, markInboxRead, sendJobMessage } from "./services/messages";
import { hashPassword, verifyPassword } from "./password";
import { renderSharePage, sharePhoto } from "./publicPage";
import { runScheduledMessaging } from "./services/reminders";
import { onMyWayStatus, reminderOverview, runAppointmentReminders, sendOnMyWay, stampJobOnMyWay } from "./services/appointmentReminders";
import { loadConnection, logSync } from "./services/stageSync";
import { syncJobToGhl } from "./services/stageSync";
import { WON_STAGE, markEstimateWon, undoEstimateWon } from "./services/won";
import type { AppDeps, SessionUser } from "./services/types";
import { connectionFieldIds } from "./services/types";
import { DEFAULT_TOKEN_TTL_SECONDS, readToken, signToken, tokenVersionMatches, type TokenPayload } from "./tokens";
import { DEMO_USER_ID, isDemoMode } from "./demo";
import { ask, askSuggestions } from "./services/ai/ask";
import { listEstimatePhotos, listPhotoIssues, readEstimatePhoto, resolvePhotoIssue, saveEstimatePhoto } from "./services/photos";
import {
  attachVisualization,
  createFloorSwatch,
  detachVisualization,
  generateFloorPreview,
  getVisualization,
  listFloorSwatches,
  listVisualizations,
  readPublicVisualizationImage,
  readVisualizationImage,
  updateFloorSwatch,
} from "./services/floorVisualizer";
import {
  leadVisualizerDesign,
  limitPublicVisualizerSegment,
  publicVisualizerConfig,
  publicVisualizerPreview,
  readLeadVisualizerPreview,
  requirePublicVisualizerCompany,
  resolvePublicVisualizerHost,
  submitPublicVisualizerLead,
  updateVisualizerSettings,
  visualizerSettings,
} from "./services/publicVisualizer";
import { publicInstantQuote, submitInstantQuoteLead } from "./services/instantQuote";
import { createMeasureShare, listMeasureShares, publicMeasureShare, submitPublicMeasure } from "./services/selfMeasure";
import { changeOrderPdf, createChangeOrder, listChangeOrders, publicChangeOrder, sendChangeOrder, signChangeOrderInPerson, signPublicChangeOrder, updateChangeOrder } from "./services/changeOrders";
import { segmentFloorPhoto } from "./services/floorSegment";
import { createPhotoIssue, getPhotoIssue, listPhotoIssueRecords, readPhotoIssueImage, resolvePhotoIssueRecord } from "./services/photoIssues";
import { canDraftEstimate, draftEstimateProposal, saveEstimateProposal } from "./services/ai/estimateDraft";
import { applyWalkAndTalk, assertCanWalkAndTalk, parseWalkAndTalk, readWalkAndTalkAudio, walkAndTalkAudioStatus } from "./services/walkAndTalk";
import { askMode, satelliteMeasureOn } from "./services/capabilities";
import { adminFeedbackScreenshot, adminListFeedback, feedbackScreenshotForUser, checkAdminFeedbackToken, createFeedback, listFeedback, updateFeedback } from "./services/feedback";
import { checkFeedbackKey, createDemoFeedback, deleteDemoFeedback, demoFeedbackCsv, listDemoFeedback } from "./services/demoFeedback";
import { aiProviderStatus } from "./services/ai/provider";
import { assistStatus, saveEstimateDraft } from "./services/ai/assist";
import {
  aiFeaturesAvailable,
  aiRepOverview,
  loadAiSettings,
  getConversation,
  queueAiReviewRequests,
  releaseToAi,
  resolveHold,
  reviewDraft,
  simulateLeadReply,
  simulateNewLead,
  staffReply,
  takeOver,
  updateAiSettings,
} from "./services/ai/rep";
import { connectAccounting, disconnectAccounting, exportCsv, finishAccountingOAuth, listAccounting, retryAccountingSync, syncAccounting } from "./services/accounting";
import {
  addJobCost,
  createExpense,
  deleteExpense,
  deleteJobCost,
  importEstimateMaterials,
  jobProfit,
  listExpenses,
  profitReport,
  readReceipt,
  updateExpense,
} from "./services/profit";
import { canSeeCosts } from "./services/priceBook";
import { userFromDealStewardApiKey } from "./dealsteward/integrations";
import { registerDealStewardPublic } from "./dealsteward/phaseRoutes";
import { registerDealStewardRoutes } from "./dealsteward/routes";
import { routeDealStewardInbound } from "./dealsteward/inbound";
import { ingestWebhook } from "./services/webhooks";
import { suggestTextReplies } from "./services/ai/textSuggest";
import { addConversationNote, archiveConversation, cancelScheduledConversationMessage, deleteConversation, getConversation as getCustomerThread, listConversations, markConversationRead, markConversationUnread, readMessageMedia, scheduleConversationMessage, sendConversationMessage, simulateCustomerReply, startConversationByPhone } from "./services/conversations";
import { listTermsVersions } from "./services/compliance";
import { applyConsentCapture, applyEmailUnsubscribe, listConsentRecords, listOptOutLog, parseConsentFields, presentConsentBasis, readUnsubscribeToken, saveConsentBasis } from "./services/consentRecords";
import { locateAddress } from "./services/locate";
import { cachedHousePhoto } from "./services/housePhoto";
import { convertLead } from "./services/leadConvert";
import { getInboundEmailSettings, ingestInboundEmail, listInboundEmailsFor, regenerateInboundEmailToken, updateInboundEmailSettings, verifyInboundEmailToken } from "./services/inboundEmail";
import { getLeadSmsAlertSettings, updateLeadSmsAlertSettings } from "./services/leadSmsAlerts";
import { draftMissingInfo, getWebFormSettings, ingestWebForm, pushLeadReadyIfFlipped, regenerateWebFormToken, sanitizeWebFormFields, sendMissingInfo, updateWebFormSettings, verifyWebFormToken } from "./services/webFormLeads";
import { scheduledMessagePreview } from "./services/messages";
import { geocodeAddress } from "./services/geocode";
import { parseRouteNote, routeBook, routeDay, routeSuggestions } from "./services/routing";
import { applyDispatchRoute, previewDispatchRoute } from "./services/routeDispatch";
import { publicTracking, setTrackingStatus, startTracking, trackingStatus, updateTracking, type TrackStatus } from "./services/liveTrack";
import { recordEstimateView, sendUnopenedFollowUp, unopenedQueue, unopenedSettings, updateUnopenedSettings } from "./services/unopenedEstimates";
import { disconnectGhl, ghlFor, presentGhlConnection, rotateWebhookSecret, saveGhlConnection, testGhlConnection } from "./services/ghlConnect";
import {
  acceptInvite,
  allowedWhenReadOnly,
  billingSummary,
  closeCompany,
  companyAccess,
  deleteMyAccount,
  grantFreeAccess,
  handleDeletionRequest,
  inviteStaff,
  isPlatformAdmin,
  listDeletionRequests,
  markOnboarding,
  matchingMemberships,
  mockCancel,
  mockFailPayment,
  mockSubscribe,
  onboardingStatus,
  otherMemberships,
  PLANS,
  platformAction,
  platformAuditLog,
  platformCompanies,
  readInvite,
  requestDeletion,
  requirePlatformAdmin,
  signup,
  signupOpen,
  starterPriceBook,
  TRIAL_DAYS,
  trialCardRequired,
} from "./services/platform";
import { deleteHcpKey, importOverview, inspectImportCsv, previewOrImport, rollbackImport, saveHcpKey, testStoredHcpKey } from "./services/hcp/service";
import {
  ESTIMATE_STAGES,
  JOB_STAGES,
  LEAD_STAGES,
  assertPipelineStage,
  pausePipelineMove,
  connectorOrThrow,
  ingestLead,
  listAutomations,
  listConnectors,
  listIntake,
  listLeads,
  createLead,
  listSources,
  createSource,
  updateSource,
  updateLeadDetails,
  listLeadAttachments,
  saveLeadAttachment,
  readLeadAttachment,
  parseLeadEmail,
  pollGhlReadonly,
  recordIntake,
  getVisibleLead,
  runDueAutomations,
  setAutomation,
  rotateConnectorSecret,
  setConnector,
  updateLeadArchive,
  updateLeadStage,
  verifyGhlLeadAuth,
  verifySignature,
} from "./services/leads";
import { parseGhlLeadPayload } from "./services/ghlWebhookPayload";
import { bulkPriceBook, createPriceBookItem, exportPriceBookCsv, listPriceBook, reorderPriceBook, updatePriceBookItem } from "./services/priceBook";
import { importPriceBook, SAMPLE_PRICE_BOOK_CSV } from "./services/priceBookImport";
import { googlePlaceAddress, suggestAddresses, type AddressSuggestion } from "./services/addressSuggest";
import {
  completeConnectExisting,
  connectPayments,
  createInvoiceForJob,
  demoPay,
  getInvoice,
  handleStripeWebhook,
  invoiceForJob,
  listInvoices,
  presentPaymentSettings,
  publicInvoice,
  recordDepositPayment,
  recordInvoicePayment,
  paymentsSetupState,
  refreshPaymentAccount,
  previewJobBalanceLink,
  sendInvoice,
  previewInvoiceSend,
  previewPaymentReceipt,
  sendPaymentReceipt,
  payLink,
  invoicePdfLink,
  renderInvoicePdf,
  renderInvoicePdfForUser,
  sendJobBalanceLink,
  startConnectExisting,
  startCheckout,
  updatePaymentSettings,
  editInvoice,
} from "./services/payments";
import {
  approvePublicEstimate,
  declinePublicEstimate,
  calendarPayload,
  copyEstimateToJob,
  createEstimate,
  createEvent,
  getEstimate,
  listEstimates,
  listNotifications,
  listOutbox,
  listTeam,
  moveCalendarItem,
  presentCompany,
  publicEstimate,
  renderEstimatePage,
  renderEstimatePdf,
  companyLogo,
  previewEstimateSend,
  renderTermsPage,
  sendEstimate,
  updateCalendarSettings,
  updateCompany,
  updateEstimate,
  updateEvent,
  updateMemberAccess,
  updateNotification,
  loadCompany,
} from "./services/office";
import { effectivePermissions, hasPermission, assertPermission as assertUserPermission, fieldScheduleFilter } from "./services/office";
import { estimateLink as estimateCustomerLink } from "./services/office";
import { publicWebUrl } from "./services/payments";
import type { SignatureStroke } from "@serviceprolink/shared";
import { applyMeasurements, clearPin, getPin, jobMeasurements, listLeadMeasurements, listMeasurements, saveLeadMeasurements, saveMeasurements, savePin } from "./services/measure";
import { applyMaterialCalc, companyMeasureSettings, estimateMaterialCalc, saveCompanyMeasureSettings } from "./services/measureCalc";
import { esriImageryAllowed, fetchEsriTile, parseTileCoord } from "./services/esriTiles";

/**
 * Opt-in paging for big lists: `?limit=N&offset=M` (limit 1..1000). Without `limit` the full list comes back
 * exactly as before, so older screens and the crew app keep working.
 */
export function pageParams(limitRaw: string | undefined, offsetRaw: string | undefined): { limit: number; offset: number } | null {
  if (limitRaw === undefined || limitRaw === "") return null;
  const limit = Math.trunc(Number(limitRaw));
  const offset = Math.trunc(Number(offsetRaw ?? 0));
  if (!Number.isFinite(limit) || limit < 1 || limit > 1000) throw new ApiError(400, "BAD_LIMIT", "limit must be between 1 and 1000.");
  if (!Number.isFinite(offset) || offset < 0) throw new ApiError(400, "BAD_OFFSET", "offset must be 0 or more.");
  return { limit, offset };
}

export function pageOf<T>(items: T[], page: { limit: number; offset: number } | null): { items: T[]; page: { total: number; limit: number; offset: number; nextOffset: number | null } | null } {
  if (!page) return { items, page: null };
  const slice = items.slice(page.offset, page.offset + page.limit);
  const next = page.offset + slice.length;
  return { items: slice, page: { total: items.length, limit: page.limit, offset: page.offset, nextOffset: next < items.length ? next : null } };
}

async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 1, width: 240 });
}

export function createApp(deps: AppDeps) {
  const app = new Hono();
  const allowList = deps.corsOrigins && deps.corsOrigins.length > 0
    ? [...new Set([...deps.corsOrigins, ...DEALSTEWARD_PRODUCTION_ORIGINS])]
    : [];
  const corsOrigin = allowList.length > 0 ? allowList : "*";
  // Website forms post from the contractor's own site (any origin). The company token, not the origin, is the check.
  app.use("/webhooks/web-form/*", cors({ origin: "*", allowMethods: ["POST", "OPTIONS"], allowHeaders: ["Content-Type", "X-Form-Token"] }));
  // Public visualizer pages (including custom hostnames and website embeds) call these routes from any origin.
  app.use("/public/visualizer/*", cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["Content-Type"] }));
  app.use("/public/measure/*", cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["Content-Type"] }));
  app.use("/public/change-orders/*", cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["Content-Type"] }));
  // Company logos are loaded from custom visualizer hosts and estimate emails.
  app.use("/public/companies/:slug/logo", cors({ origin: "*", allowMethods: ["GET", "OPTIONS"], allowHeaders: ["Content-Type"] }));
  app.use("*", cors({ origin: corsOrigin, allowHeaders: ["Authorization", "Content-Type", "X-Webhook-Secret", "X-GHL-Delivery", "X-Lead-Signature", "X-Feedback-Key"], exposeHeaders: ["Content-Disposition"] }));
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, message: error.message, details: error.details ?? null } }, error.status as 400);
    }
    console.error(error);
    return c.json({ error: { code: "SERVER_ERROR", message: "Something went wrong." } }, 500);
  });

  // Public demo (GB-118): nothing outside can push data into the demo company (web-form, inbound email, lead webhooks).
  app.use("*", async (c, next) => {
    if (publicDemoInboundPath(c.req.path)) return c.json({ error: { code: "UNAUTHORIZED", message: "This webhook isn't accepted." } }, 401);
    await next();
  });
  /** Public demo sessions use only free, keyless map lookups (no paid Google calls). */
  const geoFetch = (user: SessionUser): typeof fetch => (isPublicDemoCompany(user.companyId) ? publicDemoFetch : fetch);

  app.get("/health", (c) => {
    try {
      one(deps.db, `SELECT 1 AS ok`);
    } catch {
      return c.json({ ok: false, service: "serviceprolink-api", database: "unavailable" }, 503);
    }
    return c.json({ ok: true, service: "serviceprolink-api", ghlMode: deps.ghl.mode, database: "ok" });
  });

  app.get("/", (c) =>
    c.json({
      name: "ServiceProLink API",
      health: "/health",
      ghlMode: deps.ghl.mode,
    }),
  );

  function tokenVersionOf(userId: string): number | null {
    const row = one<{ token_version: number }>(deps.db, "SELECT token_version FROM users WHERE id = ?", userId);
    return row ? row.token_version : null;
  }
  function issueSessionToken(userId: string, ttlSeconds = DEFAULT_TOKEN_TTL_SECONDS): string {
    return signToken(userId, deps.authSecret, deps.now(), ttlSeconds, tokenVersionOf(userId) ?? 0);
  }
  function readSessionToken(token: string): TokenPayload | null {
    const payload = readToken(token, deps.authSecret, deps.now());
    if (!payload) return null;
    const current = tokenVersionOf(payload.sub);
    // A missing user still falls through to loadUser, which keeps the existing error messages.
    if (current !== null && !tokenVersionMatches(payload, current)) return null;
    return payload;
  }

  function mediaUser(c: Context): SessionUser | null {
    const header = c.req.header("authorization") ?? "";
    const signed = c.req.query("media_sig");
    if (signed !== undefined) {
      const media = readMediaUrl(deps.authSecret, signed, c.req.path, deps.now());
      if (!media) return null;
      const user = loadUser(deps.db, media.sub);
      if (!user || user.companyId !== media.companyId) return null;
      if ((tokenVersionOf(user.id) ?? 0) !== media.tokenVersion) return null;
      if (companyAccess(deps.db, user.companyId, deps.now()).mode === "closed") return null;
      return user;
    }
    let token = "";
    if (header.startsWith("Bearer ")) {
      token = header.slice(7).trim();
    } else {
      token = c.req.query("access_token") ?? "";
      if (token && !legacyMediaQueryAllowed(c.req.routePath, c.req.header("user-agent") ?? "")) return null;
    }
    const payload = token ? readSessionToken(token) : null;
    const user = payload ? loadUser(deps.db, payload.sub) : null;
    if (user && signed === undefined && !header.startsWith("Bearer ")) c.header("Deprecation", "true");
    return user;
  }

  app.get("/estimate-photos/:id/content", async (c, next) => {
    if (c.req.query("media_sig") === undefined) return next();
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    if (user.mustChangePassword) return c.json({ error: { code: "PASSWORD_CHANGE_REQUIRED", message: "Set a new password before using ServiceProLink." } }, 403);
    const photo = readEstimatePhoto(deps.db, user, c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(photo.path)), 200, { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=600", "Referrer-Policy": "no-referrer" });
  });

  app.get("/expenses/:id/receipt", (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    const receipt = readReceipt(deps, user, c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(receipt.path)), 200, { "Content-Type": receipt.contentType, "Cache-Control": "private, max-age=600" });
  });

  // OAuth redirect from Intuit / Wave. Public: the state value ties it to the company that started connect.
  app.get("/integrations/accounting/:provider/callback", async (c) => {
    const target = await finishAccountingOAuth(deps, c.req.param("provider"), {
      code: c.req.query("code"),
      state: c.req.query("state"),
      realmId: c.req.query("realmId"),
      error: c.req.query("error"),
    });
    return c.redirect(target, 302);
  });

  // Photos sent from a customer thread (MMS). Unguessable token; the texting provider fetches this link to deliver the photo.
  app.get("/public/message-media/:token", (c) => {
    const media = readMessageMedia(deps.db, c.req.param("token"));
    if (!media) return c.text("Not found", 404);
    return c.body(media.bytes, 200, { "Content-Type": media.contentType, "Cache-Control": "private, max-age=86400", "X-Robots-Tag": "noindex" });
  });

  app.get("/photos/:id/content", (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    const photo = readPhoto(deps.db, user, c.req.param("id"));
    const bytes = new Uint8Array(readFileSync(photo.path));
    return c.body(bytes, 200, { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=3600" });
  });

  app.get("/lead-attachments/:id/content", (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    const photo = readLeadAttachment(deps.db, user, c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(photo.path)), 200, { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=3600" });
  });

  app.get("/visualizer/:id/:side/content", (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    if (!featureOn(deps.db, user.companyId, "aiFloorVisualizer")) return c.json({ error: { code: "FEATURE_OFF", message: "This feature is turned off in Settings > Features." } }, 403);
    const image = readVisualizationImage(deps.db, user, c.req.param("id"), c.req.param("side"));
    return c.body(new Uint8Array(readFileSync(image.path)), 200, { "Content-Type": image.contentType, "Cache-Control": "private, max-age=3600" });
  });

  app.get("/public/after-photos/:token", (c) => {
    const photo = readPublicAfterPhoto(deps.db, c.req.param("token"));
    if (!photo) return c.text("Not found", 404);
    if (!featureOn(deps.db, photo.companyId, "beforeAfterMarketing")) return c.text("Not found", 404);
    const bytes = new Uint8Array(readFileSync(photo.path));
    const download = c.req.query("download") === "1";
    return c.body(bytes, 200, {
      "Content-Type": photo.contentType,
      "Cache-Control": "private, max-age=3600",
      "X-Robots-Tag": "noindex",
      ...(download ? { "Content-Disposition": `attachment; filename="finished-floor.${photo.contentType.includes("png") ? "png" : "jpg"}"` } : {}),
    });
  });

  app.get("/jobs/:id/marketing/after-photo/content", (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    if (!featureOn(deps.db, user.companyId, "beforeAfterMarketing")) return c.json({ error: { code: "FEATURE_OFF", message: "This feature is turned off in Settings > Features." } }, 403);
    const marketing = jobMarketingOverview(deps, user, c.req.param("id"));
    if (!marketing.afterPhoto) return c.json({ error: { code: "NOT_FOUND", message: "No clean After photo is available for this job." } }, 404);
    const photo = readPhoto(deps.db, user, marketing.afterPhoto.id);
    return c.body(new Uint8Array(readFileSync(photo.path)), 200, { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=3600" });
  });

  app.get("/jobs/:id/marketing/collage/:collageId/content", (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    if (!featureOn(deps.db, user.companyId, "beforeAfterMarketing")) return c.json({ error: { code: "FEATURE_OFF", message: "This feature is turned off in Settings > Features." } }, 403);
    const file = readJobCollage(deps, user, c.req.param("id"), c.req.param("collageId"));
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": file.contentType, "Cache-Control": "private, max-age=3600" });
  });

  // Customer links (estimates, invoices, job share pages, terms) stop working once a company is closed.
  app.use("/public/*", async (c, next) => {
    const match = c.req.path.match(/^\/public\/(estimates|invoices|jobs|companies|visualizer)\/([^/]+)/);
    if (match) {
      const [, kind, key] = match;
      if (kind === "visualizer" && key === "resolve") {
        await next();
        return;
      }
      const sql =
        kind === "estimates" ? `SELECT company_id AS id FROM estimates WHERE public_token = ?`
        : kind === "invoices" ? `SELECT company_id AS id FROM invoices WHERE public_token = ?`
        : kind === "jobs" ? `SELECT company_id AS id FROM share_links WHERE token = ?`
        : `SELECT id FROM companies WHERE slug = ?`;
      const owner = one<{ id: string }>(deps.db, sql, key!);
      const status = owner ? one<{ status: string }>(deps.db, `SELECT status FROM companies WHERE id = ?`, owner.id)?.status : null;
      if (status === "closed") return c.json({ error: { code: "COMPANY_CLOSED", message: "This company no longer uses ServiceProLink." } }, 410);
    }
    await next();
  });

  app.post("/webhooks/google-ai-mode", async (c) => {
    await c.req.text().catch(() => "");
    return c.json(
      {
        accepted: false,
        error: {
          code: "CHANNEL_UNAVAILABLE",
          message: "Google AI Mode is not connected. ServiceProLink does not accept booking events from Google.",
        },
      },
      422,
    );
  });

  app.post("/webhooks/ghl", async (c) => {
    const raw = await c.req.text();
    const queryLocationId = c.req.query("locationId") || c.req.query("location_id") || null;
    const result = await ingestWebhook(deps, raw, c.req.header("x-webhook-secret"), c.req.header("x-ghl-delivery"), { locationId: queryLocationId });
    const duplicate = Boolean(result.body && typeof result.body === "object" && "duplicate" in result.body && (result.body as { duplicate?: boolean }).duplicate === true);
    if (result.status === 200 && !duplicate) {
      try {
        routeDealStewardInbound(deps, raw, { locationId: queryLocationId });
      } catch (error) {
        console.error("DealSteward inbound", error instanceof Error ? error.message : error);
      }
    }
    return c.json(result.body, result.status as 200);
  });

  app.get("/public/jobs/:token", (c) => {
    const page = renderSharePage(deps.db, c.req.param("token"));
    if (!("html" in page) || !page.html) return c.text("Not found", 404);
    return c.html(page.html, page.status as 200);
  });

  app.get("/public/companies/:slug/terms/v/:version", (c) => c.html(renderTermsPage(deps.db, c.req.param("slug"), Number(c.req.param("version")))));
  app.get("/public/companies/:slug/terms", (c) => c.html(renderTermsPage(deps.db, c.req.param("slug"))));

  app.post("/webhooks/leads/:companyId", async (c) => {
    const raw = await c.req.text();
    const companyId = c.req.param("companyId");
    try {
      const connector = connectorOrThrow(deps.db, companyId, "webhook");
      if (!verifySignature(connector.secret, raw, c.req.header("x-lead-signature"))) {
        recordIntake(deps.db, companyId, "webhook", raw, "Bad signature", null);
        return c.json({ error: { code: "BAD_SIGNATURE", message: "Lead signature did not match." } }, 401);
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(raw);
      } catch {
        recordIntake(deps.db, companyId, "webhook", raw, "Bad JSON", null);
        return c.json({ error: { code: "BAD_JSON", message: "Webhook body must be valid JSON." } }, 400);
      }
      if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
        recordIntake(deps.db, companyId, "webhook", raw, "Bad JSON", null);
        return c.json({ error: { code: "BAD_JSON", message: "Webhook body must be a JSON object." } }, 400);
      }
      const body = parsedBody as Record<string, unknown>;
      const result = ingestLead(deps, companyId, {
        firstName: String(body.firstName ?? body.name ?? "Lead"),
        lastName: body.lastName ? String(body.lastName) : "",
        phone: body.phone ? String(body.phone) : null,
        email: body.email ? String(body.email) : null,
        address1: body.address1 ? String(body.address1) : null,
        city: body.city ? String(body.city) : null,
        source: body.source ? String(body.source) : "Webhook",
        notes: body.notes ? String(body.notes) : null,
        externalId: body.externalId ? String(body.externalId) : null,
        smsConsent: body.smsConsent ?? body.sms_consent,
        callConsent: body.callConsent ?? body.call_consent,
        emailConsent: body.emailConsent ?? body.email_consent,
        consentDisclosure: body.consentDisclosure ?? body.consent_disclosure,
        consentVersion: body.consentVersion ?? body.consent_version,
      }, "webhook");
      recordIntake(deps.db, companyId, "webhook", raw, null, result.leadId);
      return c.json(result, 201);
    } catch (error) {
      if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status as 400);
      throw error;
    }
  });

  // Pipeline Phase 1: a website form posts straight into ONE company's pipeline. JSON, URL-encoded or multipart.
  // The company's own token comes as ?token=, an X-Form-Token header, or a "token" field. A wrong token never says
  // whether the company exists. "_gotcha" is a honeypot: bots that fill it get a quiet ok and no lead.
  app.post("/webhooks/web-form/:companyId", async (c) => {
    const companyId = c.req.param("companyId");
    const length = Number(c.req.header("content-length") ?? 0);
    if (length > 64_000) return c.json({ ok: false, error: { code: "TOO_LARGE", message: "The form is too large." } }, 413);
    const type = (c.req.header("content-type") ?? "").toLowerCase();
    let fields: Record<string, unknown> = {};
    try {
      if (type.includes("application/json")) {
        const parsed = JSON.parse((await c.req.text()) || "{}") as unknown;
        fields = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
      } else {
        const body = await c.req.parseBody({ all: true });
        for (const [key, value] of Object.entries(body)) if (typeof value === "string" || (Array.isArray(value) && value.every((item) => typeof item === "string"))) fields[key] = value;
      }
    } catch {
      return c.json({ ok: false, error: { code: "BAD_FORM", message: "The form data couldn't be read." } }, 400);
    }
    const token = c.req.query("token") || c.req.header("x-form-token") || (typeof fields.token === "string" ? fields.token : "") || (typeof fields._token === "string" ? fields._token : "");
    delete fields.token;
    delete fields._token;
    if (!verifyWebFormToken(deps.db, companyId, token)) {
      return c.json({ ok: false, error: { code: "BAD_TOKEN", message: "This form link isn't valid. Copy the current link from Settings > Integrations." } }, 401);
    }
    if (typeof fields._gotcha === "string" && fields._gotcha.trim()) return c.json({ ok: true, ignored: true }, 200);
    delete fields._gotcha;
    try {
      return c.json(await ingestWebForm(deps, companyId, fields, { ip: c.req.header("fly-client-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local", userAgent: c.req.header("user-agent") ?? null }), 201);
    } catch (error) {
      if (error instanceof ApiError) {
        recordIntake(deps.db, companyId, "web_form", JSON.stringify(sanitizeWebFormFields(fields)).slice(0, 20_000), error.message, null);
        return c.json({ ok: false, error: { code: error.code, message: error.message } }, error.status as 400);
      }
      throw error;
    }
  });

  // Pipeline Phase 2: inbound email (Mailgun / Postmark / Cloudflare Email Workers / Zapier / Make) into ONE company's
  // pipeline. Token as ?token=, an X-Inbound-Token header, or a "token" field. Wrong token and unknown company look the same.
  app.post("/webhooks/inbound-email/:companyId", async (c) => {
    const companyId = c.req.param("companyId");
    const length = Number(c.req.header("content-length") ?? 0);
    if (length > 15_000_000) return c.json({ ok: false, error: { code: "TOO_LARGE", message: "The email is too large." } }, 413);
    const headerToken = c.req.query("token") || c.req.header("x-inbound-token") || "";
    // Check a header/query token before reading the body, so strangers can't make us parse big uploads.
    if (headerToken && !verifyInboundEmailToken(deps.db, companyId, headerToken)) {
      return c.json({ ok: false, error: { code: "BAD_TOKEN", message: "This inbound email link isn't valid. Copy the current one from Settings > Integrations." } }, 401);
    }
    const type = (c.req.header("content-type") ?? "").toLowerCase();
    let fields: Record<string, unknown> = {};
    try {
      if (type.includes("application/json")) {
        const parsed = JSON.parse((await c.req.text()) || "{}") as unknown;
        fields = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
      } else {
        const body = await c.req.parseBody({ all: true });
        // Attachments (File values) are dropped; only text fields are read.
        for (const [key, value] of Object.entries(body)) if (typeof value === "string" || (Array.isArray(value) && value.every((item) => typeof item === "string"))) fields[key] = value;
      }
    } catch {
      return c.json({ ok: false, error: { code: "BAD_EMAIL", message: "The email data couldn't be read." } }, 400);
    }
    const token = headerToken || (typeof fields.token === "string" ? fields.token : "");
    delete fields.token;
    if (!verifyInboundEmailToken(deps.db, companyId, token)) {
      return c.json({ ok: false, error: { code: "BAD_TOKEN", message: "This inbound email link isn't valid. Copy the current one from Settings > Integrations." } }, 401);
    }
    const outcome = await ingestInboundEmail(deps, companyId, fields);
    return c.json(outcome, outcome.action === "lead_created" ? 201 : 200);
  });

  app.post("/webhooks/ghl-leads/:companyId", async (c) => {
    const raw = await c.req.text();
    const companyId = c.req.param("companyId");
    try {
      const connector = connectorOrThrow(deps.db, companyId, "gohighlevel");
      if (!verifyGhlLeadAuth(connector.secret, raw, {
        signature: c.req.header("x-lead-signature"),
        leadSecret: c.req.header("x-lead-secret"),
        webhookSecret: c.req.header("x-webhook-secret"),
        authorization: c.req.header("authorization"),
        token: c.req.query("token"),
      })) {
        recordIntake(deps.db, companyId, "gohighlevel", raw, "Bad signature", null);
        return c.json({ error: { code: "BAD_SIGNATURE", message: "GoHighLevel lead signature or token did not match." } }, 401);
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(raw);
      } catch {
        recordIntake(deps.db, companyId, "gohighlevel", raw, "Bad JSON", null);
        return c.json({ error: { code: "BAD_JSON", message: "Webhook body must be valid JSON." } }, 400);
      }
      if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
        recordIntake(deps.db, companyId, "gohighlevel", raw, "Bad JSON", null);
        return c.json({ error: { code: "BAD_JSON", message: "Webhook body must be a JSON object." } }, 400);
      }
      const body = parsedBody as Record<string, unknown>;
      const parsed = parseGhlLeadPayload(body);
      const result = ingestLead(deps, companyId, {
        firstName: parsed.firstName,
        lastName: parsed.lastName,
        phone: parsed.phone,
        email: parsed.email,
        address1: parsed.address1,
        city: parsed.city,
        state: parsed.state,
        postalCode: parsed.postalCode,
        source: parsed.source,
        notes: parsed.notes,
        externalId: parsed.contactId,
        ghlContactId: parsed.contactId,
        smsConsent: body.smsConsent ?? body.sms_consent,
        callConsent: body.callConsent ?? body.call_consent,
        emailConsent: body.emailConsent ?? body.email_consent,
        consentDisclosure: body.consentDisclosure ?? body.consent_disclosure,
        consentVersion: body.consentVersion ?? body.consent_version,
      }, "gohighlevel");
      recordIntake(deps.db, companyId, "gohighlevel", raw, null, result.leadId);
      return c.json({ ...result, wroteToGoHighLevel: false }, 201);
    } catch (error) {
      if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status as 400);
      throw error;
    }
  });

  app.post("/intake/email/:companyId", async (c) => {
    const raw = await c.req.text();
    const companyId = c.req.param("companyId");
    try {
      const connector = connectorOrThrow(deps.db, companyId, "email");
      if (!verifySignature(connector.secret, raw, c.req.header("x-lead-signature"))) {
        recordIntake(deps.db, companyId, "email", raw, "Bad signature", null);
        return c.json({ error: { code: "BAD_SIGNATURE", message: "Email intake signature did not match." } }, 401);
      }
      const parsed = parseLeadEmail(raw);
      const result = ingestLead(deps, companyId, parsed, "email");
      recordIntake(deps.db, companyId, "email", raw, null, result.leadId);
      return c.json({ ...result, parsed }, 201);
    } catch (error) {
      if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status as 400);
      throw error;
    }
  });

  app.get("/public/estimates/:token/page", (c) => {
    if (c.req.query("embed") !== "1") recordEstimateView(deps, c.req.param("token"));
    return c.html(renderEstimatePage(deps, c.req.param("token"), c.req.query("layout") || "simple", { embed: c.req.query("embed") === "1" }));
  });

  app.get("/public/estimates/:token/document.pdf", (c) => {
    const pdf = renderEstimatePdf(deps, c.req.param("token"));
    const number = one<{ number: string }>(deps.db, `SELECT number FROM estimates WHERE public_token = ?`, c.req.param("token"))?.number ?? "estimate";
    return c.body(Buffer.from(pdf), 200, { "content-type": "application/pdf", "content-disposition": `inline; filename="${number.replace(/[^A-Za-z0-9_-]/g, "")}.pdf"` });
  });

  app.get("/public/visualizer/resolve", (c) => c.json(resolvePublicVisualizerHost(deps, c.req.query("host") ?? "")));
  app.get("/public/visualizer/:slug", (c) => c.json(publicVisualizerConfig(deps, c.req.param("slug"))));
  app.post("/public/visualizer/:slug/preview", async (c) => {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
    return c.json(await publicVisualizerPreview(deps, c.req.param("slug"), await readJson(c), ip));
  });
  app.post("/public/visualizer/:slug/segment-floor", async (c) => {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
    requirePublicVisualizerCompany(deps.db, c.req.param("slug"));
    limitPublicVisualizerSegment(ip, deps.now());
    return c.json(await segmentFloorPhoto(await readJson(c)));
  });
  app.post("/public/visualizer/:slug/leads", async (c) => {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
    return c.json(submitPublicVisualizerLead(deps, c.req.param("slug"), await readJson(c), ip), 201);
  });
  app.get("/public/visualizer/:slug/quote", (c) => c.json(publicInstantQuote(deps, c.req.param("slug"), {
    squareFeet: c.req.query("squareFeet"),
    space: c.req.query("space"),
    system: c.req.query("system"),
    blendName: c.req.query("blendName"),
  })));
  app.post("/public/visualizer/:slug/quote-leads", async (c) => {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
    return c.json(submitInstantQuoteLead(deps, c.req.param("slug"), await readJson(c), ip), 201);
  });
  app.get("/public/measure/:token", (c) => c.json(publicMeasureShare(deps, c.req.param("token"))));
  app.post("/public/measure/:token", async (c) => {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
    return c.json(submitPublicMeasure(deps, c.req.param("token"), await readJson(c), ip), 201);
  });
  app.get("/public/change-orders/:token", (c) => c.json(publicChangeOrder(deps, c.req.param("token"))));
  app.post("/public/change-orders/:token/sign", async (c) => c.json(await signPublicChangeOrder(deps, c.req.param("token"), await readJson(c))));
  app.get("/public/change-orders/:token/document.pdf", async (c) => {
    const file = await changeOrderPdf(deps, null, c.req.param("token"), true);
    return c.body(new Uint8Array(readFileSync(file.path)), 200, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${file.number}.pdf"` });
  });

  app.get("/public/companies/:slug/logo", (c) => {
    const logo = companyLogo(deps.db, c.req.param("slug"));
    if (!logo) return c.json({ error: { code: "NOT_FOUND", message: "No logo." } }, 404);
    return c.body(new Uint8Array(logo.bytes), 200, { "content-type": logo.type, "cache-control": "public, max-age=3600" });
  });

  // Gap 13: only photos the office ticked "show customer" on are served on the customer's estimate link.
  app.get("/public/estimates/:token/photos/:photoId", (c) => {
    const est = one<{ id: string }>(deps.db, `SELECT id FROM estimates WHERE public_token = ?`, c.req.param("token"));
    const photo = est ? one<{ storage_path: string; content_type: string }>(deps.db, `SELECT storage_path, content_type FROM estimate_photos WHERE id = ? AND estimate_id = ? AND show_customer = 1 AND category <> 'issue'`, c.req.param("photoId"), est.id) : undefined;
    if (!photo) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
    return c.body(new Uint8Array(readFileSync(photo.storage_path)), 200, { "Content-Type": photo.content_type, "Cache-Control": "public, max-age=600" });
  });

  app.get("/public/estimates/:token/visualizations/:id/:side", (c) => {
    const estimate = one<{ company_id: string }>(deps.db, `SELECT company_id FROM estimates WHERE public_token = ?`, c.req.param("token"));
    if (!estimate || !featureOn(deps.db, estimate.company_id, "aiFloorVisualizer")) throw new ApiError(404, "NOT_FOUND", "Floor preview not found.");
    const image = readPublicVisualizationImage(deps.db, c.req.param("token"), c.req.param("id"), c.req.param("side"));
    return c.body(new Uint8Array(image.bytes), 200, { "Content-Type": image.contentType, "Cache-Control": "public, max-age=600" });
  });

  app.get("/public/estimates/:token", (c) => {
    recordEstimateView(deps, c.req.param("token"));
    return c.json(publicEstimate(deps.db, c.req.param("token")));
  });

  app.get("/public/track/:token", (c) => {
    const session = one<{ company_id: string }>(deps.db, `SELECT company_id FROM tracking_sessions WHERE token = ?`, c.req.param("token"));
    if (session && !featureOn(deps.db, session.company_id, "routeDispatchTracker")) throw new ApiError(404, "NOT_FOUND", "This tracking link isn't valid.");
    return c.json(publicTracking(deps, c.req.param("token")), 200, { "Cache-Control": "no-store" });
  });

  app.post("/public/estimates/:token/approve", async (c) => {
    // Fly-Client-IP is set by the edge and can't be spoofed by the browser; X-Forwarded-For is a fallback for local runs.
    const ip = c.req.header("fly-client-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1";
    return c.json(await approvePublicEstimate(deps, c.req.param("token"), await readJson(c), { ip, userAgent: c.req.header("user-agent") || "" }));
  });

  app.post("/public/estimates/:token/decline", async (c) => {
    const ip = c.req.header("fly-client-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1";
    return c.json(await declinePublicEstimate(deps, c.req.param("token"), await readJson(c), { ip, userAgent: c.req.header("user-agent") || "" }));
  });

  app.get("/public/invoices/:token", (c) => c.json(publicInvoice(deps.db, c.req.param("token"))));

  app.get("/public/invoices/:token/document.pdf", (c) => {
    const pdf = renderInvoicePdf(deps, c.req.param("token"));
    const number = publicInvoice(deps.db, c.req.param("token")).invoice.number;
    const safe = number.replace(/[^A-Za-z0-9._-]/g, "") || "invoice";
    return c.body(Buffer.from(pdf), 200, { "content-type": "application/pdf", "content-disposition": `inline; filename="${safe}.pdf"` });
  });

  app.post("/public/invoices/:token/checkout", async (c) => c.json(await startCheckout(deps, "invoice", c.req.param("token"), await readJson(c))));

  app.post("/public/invoices/:token/demo-pay", async (c) => {
    const result = await demoPay(deps, "invoice", c.req.param("token"), await readJson(c));
    return c.json({ ...result, ...publicInvoice(deps.db, c.req.param("token")) }, result.ok ? 200 : 402);
  });

  app.post("/public/estimates/:token/deposit/checkout", async (c) => c.json(await startCheckout(deps, "deposit", c.req.param("token"), await readJson(c))));

  app.post("/public/estimates/:token/deposit/demo-pay", async (c) => {
    const result = await demoPay(deps, "deposit", c.req.param("token"), await readJson(c));
    return c.json({ ...result, ...publicEstimate(deps.db, c.req.param("token")) }, result.ok ? 200 : 402);
  });

  // SPL's own subscription billing (Stripe TEST mode only in this build; 404 unless configured).
  app.post("/webhooks/spl-billing", async (c) => {
    const payload = await c.req.text();
    return c.json(await handleBillingWebhook(deps, payload, c.req.header("stripe-signature") ?? ""));
  });

  app.post("/webhooks/stripe", async (c) => {
    const payload = await c.req.text();
    return c.json(await handleStripeWebhook(deps, payload, c.req.header("stripe-signature") ?? ""));
  });

  app.get("/public/jobs/:token/photos/:photoId", (c) => {
    const photo = sharePhoto(deps.db, c.req.param("token"), c.req.param("photoId"));
    if (!photo) return c.text("Not found", 404);
    const bytes = new Uint8Array(readFileSync(photo.path));
    return c.body(bytes, 200, { "Content-Type": photo.contentType, "Cache-Control": "public, max-age=300" });
  });

  const clientIp = (c: { req: { header: (name: string) => string | undefined } }) => c.req.header("fly-client-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";

  // Platform pages (no company): plans, self-serve signup, staff invites, account deletion requests.
  app.get("/public/plans", (c) => c.json({ plans: PLANS.filter((plan) => plan.key !== "partner"), pricing: SEAT_PRICING, trialDays: TRIAL_DAYS, cardRequired: trialCardRequired(), provider: billingProvider(), signupOpen: signupOpen() }));

  app.post("/public/signup", async (c) => {
    const created = signup(deps, await readJson(c), clientIp(c));
    const owner = one<{ name: string; email: string; phone: string | null }>(deps.db, `SELECT name, email, phone FROM users WHERE id = ?`, created.userId);
    const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, created.companyId);
    try {
      if (owner && company) issueSignupIntakeLink(deps, { companyId: created.companyId, userId: created.userId, companyName: company.name, ownerName: owner.name, email: owner.email, phone: owner.phone });
    } catch {
      // The company already exists. SPL admin can resend the form link from Customer onboarding.
    }
    const user = loadUser(deps.db, created.userId);
    if (!user) throw new ApiError(500, "SIGNUP_FAILED", "The account was created but could not sign in.");
    const token = issueSessionToken(user.id);
    return c.json({ token, user: publicUser(user), companyId: created.companyId }, 201);
  });

  app.get("/public/invites/:token", (c) => {
    const found = readInvite(deps.db, c.req.param("token"), deps.now());
    return c.json({ companyName: found.company.name, name: found.user.name, email: found.user.email, role: found.user.role });
  });

  app.post("/public/invites/:token", async (c) => {
    const body = await readJson(c);
    const accepted = acceptInvite(deps, c.req.param("token"), String(body.password ?? ""));
    const user = loadUser(deps.db, accepted.userId);
    if (!user) throw new ApiError(404, "INVITE_INVALID", "This invite is no longer valid.");
    return c.json({ token: issueSessionToken(user.id), user: publicUser(user), landing: inviteLanding(deps.db, user.id) });
  });

  // ---- Customer onboarding form (private link, made by SPL staff). The page is served from here so the form, the signed
  // session key and the submit endpoint share one origin. Nothing on this page is indexable or cacheable.
  const intakeHeaders = {
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  };
  const intakeFile = (name: string) => readFileSync(new URL(`./intake/${name}`, import.meta.url));
  const intakeNotice = (title: string, message: string, status: 404 | 410 | 429) =>
    new Response(`<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#121821"><h1 style="font-size:22px">${title}</h1><p style="line-height:1.55">${message}</p><p style="color:#5a6575;font-size:14px">ServiceProLink &middot; (844) 484-3800 &middot; admin@serviceprolink.io</p></body>`, { status, headers: { "content-type": "text/html; charset=utf-8", ...intakeHeaders } });

  app.get("/intake/:token", (c) => {
    try {
      const opened = openIntakeForm(deps, c.req.param("token"), clientIp(c));
      const boot = JSON.stringify({ ...opened, token: c.req.param("token") }).replace(/</g, "\\u003c");
      const html = intakeFile("form.html").toString("utf8").replace("__SPL_BOOT__", () => boot);
      return c.html(html, 200, intakeHeaders);
    } catch (error) {
      if (error instanceof ApiError) return intakeNotice(error.status === 410 ? "Already received" : error.status === 429 ? "Slow down a moment" : "This link isn't working", error.message, error.status as 404);
      throw error;
    }
  });

  const INTAKE_ASSETS: Record<string, string> = { "form.js": "application/javascript; charset=utf-8", "logo-horizontal.png": "image/png", "logo.png": "image/png" };
  app.get("/intake-assets/:file", (c) => {
    const type = INTAKE_ASSETS[c.req.param("file")];
    if (!type) return c.text("Not found", 404);
    return c.body(new Uint8Array(intakeFile(c.req.param("file") === "form.js" ? "form.js" : `assets/${c.req.param("file")}`)), 200, { "Content-Type": type, "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" });
  });

  app.post("/public/intake/:token/session", (c) => c.json(refreshIntakeSession(deps, c.req.param("token"), clientIp(c)), 200, { "Cache-Control": "no-store" }));

  app.post("/public/intake/:token/submit", async (c) => {
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > INTAKE_MAX_BODY_BYTES) throw new ApiError(413, "TOO_BIG", "That's too much to send at once. Try fewer or smaller photos.");
    const raw = await c.req.text();
    if (raw.length > INTAKE_MAX_BODY_BYTES) throw new ApiError(413, "TOO_BIG", "That's too much to send at once. Try fewer or smaller photos.");
    let body: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      throw new ApiError(400, "BAD_JSON", "We couldn't read that form. Reload the page and try again.");
    }
    const result = submitIntake(deps, c.req.param("token"), c.req.header("x-intake-session") ?? "", body, clientIp(c));
    return c.json(result, 201, { "Cache-Control": "no-store" });
  });

  app.post("/public/deletion-requests", async (c) => c.json(requestDeletion(deps, await readJson(c), clientIp(c)), 201));

  app.get("/public/unsubscribe/:token", (c) => {
    const payload = readUnsubscribeToken(c.req.param("token"), deps.authSecret, deps.now());
    if (!payload) return c.json({ error: { code: "BAD_TOKEN", message: "This unsubscribe link is invalid or has expired." } }, 400);
    const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, payload.c);
    return c.json({ ok: true, companyName: company?.name ?? "this contractor", email: payload.e });
  });
  app.post("/public/unsubscribe/:token", (c) => c.json(applyEmailUnsubscribe(deps, c.req.param("token"), clientIp(c))));

  /**
   * Sign-in. Emails are unique per company, so one person can work for two companies.
   * If the password matches more than one membership the app asks which company (no token yet).
   */
  app.post("/auth/login", async (c) => {
    const body = await c.req.json().catch(() => null) as { email?: string; password?: string; companyId?: string } | null;
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    // Slow down password guessing: 10 misses per email+IP (or 40 per IP) in 15 minutes locks sign-in for a while.
    const ip = c.req.header("fly-client-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const now = deps.now().getTime();
    const keys = [`${ip}|${email.toLowerCase()}`, ip];
    const limits = process.env.NODE_ENV === "test" ? [1000, 1000] : [10, 40];
    const recent = keys.map((key) => loginMisses.recent(key, now));
    if (recent.some((list, index) => list.length >= limits[index]!)) {
      return c.json({ error: { code: "SLOW_DOWN", message: "Too many sign-in attempts. Wait 15 minutes and try again, or reset your password." } }, 429);
    }
    const matches = email && password ? matchingMemberships(deps.db, email, password) : [];
    const chosen = typeof body?.companyId === "string" && body.companyId ? matches.filter((item) => item.companyId === body.companyId) : matches;
    if (!chosen.length) {
      keys.forEach((key, index) => loginMisses.record(key, [...recent[index]!, now], now, limits[index]!));
      return c.json({ error: { code: "BAD_LOGIN", message: "That email and password didn't match an active user." } }, 401);
    }
    if (chosen.length > 1) {
      return c.json({ chooseCompany: true, companies: chosen.map((item) => ({ companyId: item.companyId, companyName: item.companyName, role: item.role })) });
    }
    const user = loadUser(deps.db, chosen[0]!.userId);
    if (!user) return c.json({ error: { code: "BAD_LOGIN", message: "That email and password didn't match an active user." } }, 401);
    const token = issueSessionToken(user.id);
    return c.json({ token, mustChangePassword: user.mustChangePassword, user: publicUser(user) });
  });

  /**
   * Public no-signup demo (GB-118): signs the visitor in as the owner of the made-up public demo company
   * (co_public_demo). No email, phone or password. Every other company stays out of reach: the token is for that one
   * demo user, and the demo company can't send, bill, connect or invite (see publicDemoBlockedReason).
   */
  const publicDemoHits = new Map<string, number[]>();
  app.post("/auth/public-demo", (c) => {
    if (!publicDemoEnabled()) return c.json({ error: { code: "DEMO_UNAVAILABLE", message: "The public demo isn't available right now." } }, 404);
    const ip = clientIp(c);
    const nowMs = deps.now().getTime();
    const limit = process.env.NODE_ENV === "test" ? 1000 : 30;
    const recent = (publicDemoHits.get(ip) ?? []).filter((at) => nowMs - at < 10 * 60_000);
    if (recent.length >= limit) return c.json({ error: { code: "SLOW_DOWN", message: "Too many demo sessions from this network. Wait a few minutes and try again." } }, 429);
    publicDemoHits.set(ip, [...recent, nowMs]);
    if (publicDemoHits.size > 5000) publicDemoHits.clear();
    if (!one(deps.db, `SELECT id FROM companies WHERE id = ?`, PUBLIC_DEMO_COMPANY_ID)) ensurePublicDemoCompany(deps.db, deps.now());
    const user = loadUser(deps.db, PUBLIC_DEMO_OWNER_ID);
    if (!user || user.companyId !== PUBLIC_DEMO_COMPANY_ID) return c.json({ error: { code: "DEMO_UNAVAILABLE", message: "The public demo isn't available right now." } }, 503);
    const token = issueSessionToken(user.id, 60 * 60 * 12);
    return c.json({ token, mustChangePassword: false, user: publicUser(user), publicDemo: publicDemoInfo() }, 200, { "Cache-Control": "no-store" });
  });

  const dealStewardDemoHits = new Map<string, number[]>();
  app.post("/dealsteward/demo/session", async (c) => {
    if (!dealStewardDemoEnabled()) return c.json({ error: { code: "DEMO_UNAVAILABLE", message: "The sample brokerage isn't available on this install." } }, 404);
    const ip = clientIp(c);
    const nowMs = deps.now().getTime();
    const limit = process.env.NODE_ENV === "test" ? 1000 : 30;
    const recent = (dealStewardDemoHits.get(ip) ?? []).filter((at) => nowMs - at < 10 * 60_000);
    if (recent.length >= limit) return c.json({ error: { code: "SLOW_DOWN", message: "Too many sample sessions from this network. Wait a few minutes and try again." } }, 429);
    dealStewardDemoHits.set(ip, [...recent, nowMs]);
    const raw = await c.req.text();
    let body: Record<string, unknown> = {};
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return c.json({ error: { code: "BAD_JSON", message: "JSON object required." } }, 400);
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return c.json({ error: { code: "BAD_JSON", message: "JSON object required." } }, 400);
      }
    }
    const persona = resolveDealStewardDemoPersona({ persona: body.persona, email: body.email });
    if (!persona) return c.json({ error: { code: "BAD_REQUEST", message: "That sample person isn't part of Harbor & Pine Realty." } }, 400);
    ensureDealStewardDemo(deps.db, deps.now(), deps.uploadDir);
    const user = loadUser(deps.db, persona.userId);
    if (!user || user.companyId !== "co_ds_demo" || user.email.toLowerCase() !== persona.email) {
      return c.json({ error: { code: "DEMO_UNAVAILABLE", message: "The sample brokerage isn't available right now." } }, 503);
    }
    const token = issueSessionToken(user.id, 60 * 60 * 12);
    return c.json({
      token,
      mustChangePassword: false,
      user: publicUser(user),
      demo: { company: "Harbor & Pine Realty (Demo)", email: user.email, persona: persona.key, name: persona.name, title: persona.title },
    }, 200, { "Cache-Control": "no-store" });
  });

  if (isDemoMode()) {
    // Demo only: "Send feedback" from testers (saved in its own file, never texted/emailed). Reading needs DEMO_FEEDBACK_KEY.
    app.post("/demo-feedback", async (c) => {
      const header = c.req.header("authorization") ?? "";
      const payload = header.startsWith("Bearer ") ? readSessionToken(header.slice(7).trim()) : null;
      const who = payload ? loadUser(deps.db, payload.sub) : null;
      const company = who ? one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, who.companyId)?.name : null;
      const signedInAs = who ? `${who.name} (${who.role}${company ? `, ${company}` : ""})` : null;
      return c.json(createDemoFeedback(await readJson(c), clientIp(c), deps.now(), signedInAs, c.req.header("user-agent") ?? null), 201);
    });
    app.get("/demo-feedback", (c) => {
      checkFeedbackKey(c.req.header("x-feedback-key"));
      return c.json({ items: listDemoFeedback() });
    });
    app.get("/demo-feedback.csv", (c) => {
      checkFeedbackKey(c.req.header("x-feedback-key"));
      return c.body(demoFeedbackCsv(), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="spl-demo-feedback-${deps.now().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" });
    });
    app.delete("/demo-feedback/:id", (c) => {
      checkFeedbackKey(c.req.header("x-feedback-key"));
      return c.json(deleteDemoFeedback(c.req.param("id")));
    });
  }

  if (isDemoMode()) {
    // Demo only: the sample companies the switcher can enter (names only).
    app.get("/auth/demo/companies", (c) =>
      c.json({
        companies: many<{ id: string; name: string }>(deps.db, `SELECT id, name FROM companies WHERE status != 'closed' AND COALESCE(created_via, '') NOT IN ('signup', 'intake', 'dealsteward_demo') ORDER BY CASE id WHEN 'co_fortress' THEN 0 ELSE 1 END, created_at`).map((row) => ({ companyId: row.id, companyName: row.name })),
      }),
    );
    app.post("/auth/demo", (c) => {
      // Demo only: ?as=dispatcher or ?as=crew signs in as a sample office or crew user to show role views.
      const as = c.req.query("as");
      // ?company=<id> enters a seeded sample company as its owner (multi-company demo switcher).
      // Companies a visitor signed up in the demo are private to that visitor (normal password sign-in).
      const companyId = c.req.query("company");
      const companyOwner = companyId
        ? one<{ id: string }>(deps.db, `SELECT u.id FROM users u JOIN companies co ON co.id = u.company_id WHERE u.company_id = ? AND u.role = 'owner' AND u.active = 1 AND co.status != 'closed' AND COALESCE(co.created_via, '') NOT IN ('signup', 'intake', 'dealsteward_demo') ORDER BY u.created_at LIMIT 1`, companyId)?.id
        : null;
      if (companyId && !companyOwner) return c.json({ error: { code: "DEMO_UNAVAILABLE", message: "That sample company isn't available." } }, 404);
      const user = loadUser(deps.db, companyOwner ?? (as === "dispatcher" ? "usr_dawn" : as === "crew" ? "usr_justin" : DEMO_USER_ID));
      if (!user) return c.json({ error: { code: "DEMO_UNAVAILABLE", message: "The demo user is missing." } }, 503);
      const token = issueSessionToken(user.id, 60 * 60 * 24 * 7);
      return c.json({ token, mustChangePassword: false, user: publicUser(user) });
    });

    // Demo only: the pipeline board posts one trace per drag (pointer event types, pointer type,
    // buttons, hovered column, resolved drop column, save result) so `fly logs` shows what a real
    // browser sent. Sample data only; no names, phones or addresses are included by the client.
    let traceWindow = { at: 0, count: 0 };
    app.post("/debug/drag-trace", async (c) => {
      const now = Date.now();
      if (now - traceWindow.at > 60_000) traceWindow = { at: now, count: 0 };
      if (++traceWindow.count > 120) return c.json({ ok: false }, 429);
      const raw = (await c.req.text().catch(() => "")).slice(0, 24_000);
      let parsed: unknown = null;
      try { parsed = JSON.parse(raw); } catch { parsed = { unparsed: raw.slice(0, 2000) }; }
      console.log(`[drag-trace] ${JSON.stringify({ at: new Date(now).toISOString(), ua: c.req.header("user-agent") ?? "", trace: parsed })}`);
      return c.json({ ok: true });
    });
  }

  registerParityPublic(app, deps, readJson);
  registerRound2Public(app, deps);

  const authed = new Hono();
  authed.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    const requestPath = c.req.path;
    if ((requestPath === "/dealsteward" || requestPath.startsWith("/dealsteward/")) && token.startsWith("ds_")) {
      const apiUser = userFromDealStewardApiKey(deps.db, token);
      if (!apiUser) return c.json({ error: { code: "UNAUTHORIZED", message: "API key is not valid." } }, 401);
      const access = companyAccess(deps.db, apiUser.companyId, deps.now());
      if (access.mode === "closed") return c.json({ error: { code: "COMPANY_CLOSED", message: access.reason } }, 401);
      if (access.mode === "read_only" && !allowedWhenReadOnly(c.req.method, requestPath)) {
        return c.json({ error: { code: "READ_ONLY", message: access.reason, details: { access } } }, 402);
      }
      c.set("user", apiUser);
      await next();
      return;
    }
    const payload = readSessionToken(token);
    if (!payload) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    const user = loadUser(deps.db, payload.sub);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "This account is off." } }, 401);
    const path = c.req.path;
    const passwordChangeOnly = path === "/auth/me" || path === "/auth/password";
    if (user.mustChangePassword && !passwordChangeOnly) {
      return c.json({ error: { code: "PASSWORD_CHANGE_REQUIRED", message: "Set a new password before using ServiceProLink." } }, 403);
    }
    // Closed companies sign everyone out; read-only companies (unpaid, trial over, suspended) can view but not change.
    convertDueTrial(deps, user.companyId); // mock billing: first bill on day 31 unless cancelled
    const access = companyAccess(deps.db, user.companyId, deps.now());
    if (access.mode === "closed") return c.json({ error: { code: "COMPANY_CLOSED", message: access.reason } }, 401);
    if (access.mode === "read_only" && !allowedWhenReadOnly(c.req.method, path)) {
      return c.json({ error: { code: "READ_ONLY", message: access.reason, details: { access } } }, 402);
    }
    c.set("user", user);
    await next();
    // Owner-only numbers: unit cost / estimate cost / profit never reach roles without see_margins,
    // whatever endpoint returns an estimate (list, detail, pipeline, AI, calendar...).
    if (COST_SCRUB_PATHS.test(path) && c.res.headers.get("content-type")?.includes("application/json") && !canSeeCosts(deps.db, user)) {
      const data = await c.res.clone().json().catch(() => undefined);
      if (data !== undefined) c.res = new Response(JSON.stringify(scrubCosts(data)), { status: c.res.status, headers: c.res.headers });
    }
    // Per-person switches (Team page): "Take payments and see prices" and "See customer phone and email".
    // Owners always see both. Applied to every response that can carry a price or a customer's contact info.
    if (COST_SCRUB_PATHS.test(path) && c.res.headers.get("content-type")?.includes("application/json")) {
      const perms = effectivePermissions(deps.db, user);
      if (!perms.see_prices || !perms.see_contact) {
        const data = await c.res.clone().json().catch(() => undefined);
        if (data !== undefined) c.res = new Response(JSON.stringify(scrubFields(data, { prices: !perms.see_prices, contact: !perms.see_contact })), { status: c.res.status, headers: c.res.headers });
      }
    }
  });

  // Public demo (GB-118): lock account / billing / integration / invite / import / payment changes, and run every
  // request inside the demo context so live AI model calls draw on the demo's small shared daily budget.
  authed.use("*", async (c, next) => {
    const user = c.get("user");
    if (!user || !isPublicDemoCompany(user.companyId)) return next();
    const blocked = publicDemoBlockedReason(c.req.method, c.req.path);
    if (blocked) return c.json({ error: { code: "PUBLIC_DEMO_LOCKED", message: blocked } }, 403);
    await runAsPublicDemo(() => next());
  });

  // Phase 2 (GB-7/8/9) stays hidden unless DEMO_MODE=1 or FEATURE_PHASE2=1. FEATURE_PHASE2 is never set on live.
  const PHASE2_PATHS = [/^\/profit/, /^\/expenses/, /^\/jobs\/[^/]+\/(profit|costs)/, /^\/time\//, /^\/reports/, /^\/ai\//, /^\/ask/];
  authed.use("*", async (c, next) => {
    // Ask can run in help-only mode (ASK_HELP=1) without the rest of Phase 2; its data tools stay off in that mode.
    if (/^\/ask/.test(c.req.path) && askMode() !== "off") return next();
    if (!aiFeaturesAvailable() && PHASE2_PATHS.some((pattern) => pattern.test(c.req.path))) {
      return c.json({ error: { code: "NOT_AVAILABLE", message: "This feature is not turned on for this install." } }, 404);
    }
    await next();
  });

  registerFeatureGate(authed, deps);

  authed.post("/media/signed-urls", async (c) => {
    const user = c.get("user");
    const body = await readJson(c);
    const paths = (body as { paths?: unknown }).paths;
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 100 || !paths.every(isMediaPath)) {
      throw new ApiError(400, "BAD_MEDIA_PATH", "Send between 1 and 100 valid media paths.");
    }
    const tokenVersion = tokenVersionOf(user.id) ?? 0;
    const urls = (paths as string[]).map((path) => ({
      path,
      ...signMediaUrl(deps.authSecret, { companyId: user.companyId, path, sub: user.id, tokenVersion }, deps.now()),
    }));
    c.header("Cache-Control", "no-store");
    return c.json({ urls });
  });

  authed.get("/auth/me", (c) => {
    const user = c.get("user");
    const company = one<{ id: string; name: string; timezone: string }>(deps.db, `SELECT id, name, timezone FROM companies WHERE id = ?`, user.companyId);
    const crews = user.crewIds.length
      ? many<{ id: string; name: string; lead_name: string | null; office_name: string | null }>(
          deps.db,
          `SELECT c.id, c.name, u.name AS lead_name, o.name AS office_name
           FROM crews c
           LEFT JOIN users u ON u.id = c.lead_user_id
           LEFT JOIN offices o ON o.id = c.office_id
           WHERE c.id IN (${user.crewIds.map(() => "?").join(",")})`,
          ...user.crewIds,
        )
      : [];
    return c.json({
      user: publicUser(user),
      company,
      crews: crews.map((crew) => ({ id: crew.id, name: crew.name, leadName: crew.lead_name, officeName: crew.office_name })),
      ghlMode: deps.ghl.mode,
      // The signed-in person's Team-page switches, so the phone can hide what the API will refuse anyway.
      permissions: effectivePermissions(deps.db, user),
      // Settings > Features switches for this company (owner edits them).
      companyFeatures: companyFeatures(deps.db, user.companyId),
      language: userLanguage(deps.db, user),
      features: { ai: aiFeaturesAvailable(), satellite: satelliteMeasureOn(), ask: askMode() !== "off", askMode: askMode(), phase2: aiFeaturesAvailable(), finance: canSeeCosts(deps.db, user), office: canDispatch(user.role), platformAdmin: isPlatformAdmin(deps.db, user.id), feedbackInbox: user.role === "owner" || isPlatformAdmin(deps.db, user.id) },
      access: companyAccess(deps.db, user.companyId, deps.now()),
      trial: canDispatch(user.role) ? trialForSession(deps.db, user.companyId, deps.now()) : null,
      memberships: otherMemberships(deps.db, user).map((item) => ({ companyId: item.companyId, companyName: item.companyName, role: item.role, current: item.userId === user.id })),
      onboarding: canDispatch(user.role) ? onboardingStatus(deps.db, user) : null,
      payments: user.role === "owner" ? paymentsSetupState(deps.db, user.companyId) : null,
      // Public demo company (GB-118): the web and phone app show the demo bar.
      publicDemo: isPublicDemoCompany(user.companyId) ? publicDemoInfo() : null,
    });
  });

  authed.post("/auth/password", async (c) => {
    const user = c.get("user");
    const body = await readJson(c);
    const current = String(body.currentPassword ?? "");
    const nextPassword = String(body.newPassword ?? "");
    const missed = passwordAttempt(deps, user.id, "change");
    const row = one<{ password_hash: string }>(deps.db, `SELECT password_hash FROM users WHERE id = ?`, user.id);
    if (!row || !verifyPassword(current, row.password_hash)) {
      missed();
      throw new ApiError(401, "BAD_LOGIN", "Current password didn't match.");
    }
    if (nextPassword.length < 8) throw new ApiError(400, "WEAK_PASSWORD", "Use at least 8 characters.");
    if (nextPassword === current) throw new ApiError(400, "WEAK_PASSWORD", "Choose a password that is different from the current one.");
    if (nextPassword === "pilot-demo") throw new ApiError(400, "WEAK_PASSWORD", "Choose a password other than the local demo password.");
    run(deps.db, `UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ? AND company_id = ?`, hashPassword(nextPassword), user.id, user.companyId);
    // Other sessions end here. This session gets a new token that keeps the original expiry (demo sessions stay short).
    const previous = readToken((c.req.header("authorization") ?? "").slice(7).trim(), deps.authSecret, deps.now());
    const remaining = previous ? Math.max(1, previous.exp - Math.floor(deps.now().getTime() / 1000)) : DEFAULT_TOKEN_TTL_SECONDS;
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, mustChangePassword: false, token: issueSessionToken(user.id, remaining) });
  });

  authed.get("/jobs", (c) => {
    const user = c.get("user");
    const jobs = listJobs(deps.db, user, {
      date: c.req.query("date") || undefined,
      status: c.req.query("status") || undefined,
      officeId: c.req.query("officeId") || undefined,
      crewId: c.req.query("crewId") || undefined,
      q: c.req.query("q") || undefined,
      tag: c.req.query("tag") || undefined,
      unscheduled: c.req.query("unscheduled") === "1",
      mine: c.req.query("mine") === "1",
    });
    // Field users without "Show the full schedule" only get today's jobs (and any job they're on right now).
    const onlyToday = fieldScheduleFilter(deps.db, user, deps.now());
    const visibleJobs = onlyToday ? jobs.filter((job) => onlyToday({ scheduledStart: job.scheduledStart, status: job.status })) : jobs;
    const paged = pageOf(visibleJobs, pageParams(c.req.query("limit"), c.req.query("offset")));
    return c.json(paged.page ? { jobs: paged.items, page: paged.page } : { jobs: visibleJobs });
  });

  authed.post("/jobs", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    const job = await createManualJob(deps, c.get("user"), await readJson(c));
    return c.json({ job }, 201);
  });

  authed.get("/jobs/:id", (c) => {
    const user = c.get("user");
    const job = getJobDetail(deps.db, user, c.req.param("id"));
    // "Show the full schedule" off: a direct link to a future job doesn't open either.
    const onlyToday = fieldScheduleFilter(deps.db, user, deps.now());
    if (onlyToday && !onlyToday({ scheduledStart: job.scheduledStart, status: job.status })) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    return c.json({ job });
  });

  authed.patch("/jobs/:id", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    const job = await updateJobPlan(deps, c.get("user"), c.req.param("id"), await readJson(c));
    return c.json({ job });
  });

  authed.patch("/jobs/:id/stage", async (c) => {
    const user = c.get("user");
    requireDispatch(user);
    const body = await readJson(c);
    const stage = assertPipelineStage("jobs", String(body.pipelineStage ?? ""));
    const job = one(deps.db, `SELECT id FROM jobs WHERE id = ? AND company_id = ?`, c.req.param("id"), user.companyId);
    if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    await pausePipelineMove();
    run(deps.db, `UPDATE jobs SET pipeline_stage = ?, updated_at = ? WHERE id = ? AND company_id = ?`, stage, deps.now().toISOString(), c.req.param("id"), user.companyId);
    return c.json({ job: getJobDetail(deps.db, user, c.req.param("id")) });
  });

  authed.post("/jobs/:id/start", async (c) => {
    const result = await startJob(deps, c.get("user"), c.req.param("id"));
    return c.json(result);
  });

  authed.post("/jobs/:id/en-route", async (c) => c.json({ job: await markEnRoute(deps, c.get("user"), c.req.param("id")) }));

  // "On my way" button (estimate visit and job): preview, then send after the user confirms.
  // The preview shows the customer's number, so it follows "See customer contact info"; sending is a customer text ("Chat with customers").
  const omwPreview = (user: SessionUser, preview: ReturnType<typeof onMyWayStatus>) => (hasPermission(deps.db, user, "see_contact") ? preview : { ...preview, to: null });
  // HCP-style Notify customer / Don't notify after scheduling. Preview shows the exact Scheduled text; POST sends it (demo: logged only).
  authed.get("/jobs/:id/scheduled-message", (c) => c.json(scheduledMessagePreview(deps, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/scheduled-message", async (c) => {
    requireDispatch(c.get("user"));
    const preview = scheduledMessagePreview(deps, c.get("user"), c.req.param("id"));
    if (preview.blocked) throw new ApiError(400, "BLOCKED", preview.blocked);
    const job = one<Parameters<typeof sendJobMessage>[1]["job"]>(deps.db, `SELECT * FROM jobs WHERE id = ? AND company_id = ?`, c.req.param("id"), c.get("user").companyId)!;
    const result = await sendJobMessage(deps, { user: c.get("user"), job, templateKey: "job_scheduled", automated: false });
    return c.json({ result, demo: preview.demo });
  });

  authed.get("/jobs/:id/on-my-way", (c) => c.json({ onMyWay: omwPreview(c.get("user"), onMyWayStatus(deps, c.get("user"), "job", c.req.param("id"))) }));
  authed.post("/jobs/:id/on-my-way", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    const result = await sendOnMyWay(deps, c.get("user"), "job", c.req.param("id"), await readJson(c));
    const ok = result.message.status === "sent" || result.message.status === "queued";
    return c.json(ok ? result : { ...result, error: { code: "NOT_SENT", message: result.message.error ?? "The text didn't go out." } }, (ok ? 201 : result.message.status === "failed" ? 502 : 409) as 201);
  });
  authed.get("/estimates/:id/on-my-way", (c) => c.json({ onMyWay: omwPreview(c.get("user"), onMyWayStatus(deps, c.get("user"), "estimate", c.req.param("id"))) }));
  authed.post("/estimates/:id/on-my-way", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    const result = await sendOnMyWay(deps, c.get("user"), "estimate", c.req.param("id"), await readJson(c));
    const ok = result.message.status === "sent" || result.message.status === "queued";
    return c.json(ok ? result : { ...result, error: { code: "NOT_SENT", message: result.message.error ?? "The text didn't go out." } }, (ok ? 201 : result.message.status === "failed" ? 502 : 409) as 201);
  });
  // Appointment reminders: settings, planned and recent (office), and a "run now" for this company only.
  authed.get("/settings/reminders", (c) => c.json(reminderOverview(deps, c.get("user"))));
  authed.post("/settings/reminders/run", async (c) => {
    const user = c.get("user");
    if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can run reminders.");
    const result = await runAppointmentReminders(deps, user.companyId);
    return c.json({ result, ...reminderOverview(deps, user) });
  });

  authed.put("/jobs/:id/lines", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    // Line items are prices; someone who can't see prices can't rewrite them blind.
    assertUserPermission(c.get("user"), deps.db, "see_prices");
    const body = await readJson(c);
    const lines = replaceJobLines(deps.db, c.get("user"), c.req.param("id"), body.lines);
    return c.json({ lines, job: getJobDetail(deps.db, c.get("user"), c.req.param("id")) });
  });

  authed.post("/jobs/:id/complete", async (c) => {
    const body = await readJson(c);
    const result = await completeJob(deps, c.get("user"), c.req.param("id"), Boolean(body.override), body.notifyCustomer !== false);
    queueAiReviewRequests(deps, c.get("user").companyId);
    // Features > "Send invoice when job is finished" (off by default). Never blocks finishing the job.
    const autoInvoice = await autoInvoiceOnFinish(deps, c.get("user").companyId, c.req.param("id")).catch(() => null);
    generateDraftsAfterComplete(deps, c.get("user"), c.req.param("id"));
    return c.json({ ...result, autoInvoice, marketing: jobMarketingOverview(deps, c.get("user"), c.req.param("id")) });
  });

  authed.post("/jobs/:id/sync", async (c) => {
    requireDispatch(c.get("user"));
    const job = getJobDetail(deps.db, c.get("user"), c.req.param("id"));
    const reason = job.status === "complete" ? "completed" : job.status === "in_progress" ? "started" : "fields";
    const sync = await syncJobToGhl(deps, job.id, reason);
    return c.json({ sync, job: getJobDetail(deps.db, c.get("user"), job.id) });
  });

  authed.post("/jobs/:id/checklist/:itemId", async (c) => {
    const body = await readJson(c);
    const job = updateChecklistItem(deps, c.get("user"), c.req.param("id"), c.req.param("itemId"), {
      completed: Boolean(body.completed),
      reading: body.reading === undefined ? undefined : body.reading == null ? null : String(body.reading),
      note: body.note === undefined ? undefined : body.note == null ? null : String(body.note),
      value: body.value,
    });
    return c.json({ job });
  });

  authed.post("/jobs/:id/photos", async (c) => {
    const body = await readJson(c);
    const photo = savePhoto(deps, c.get("user"), c.req.param("id"), {
      contentType: String(body.contentType ?? ""),
      dataBase64: String(body.dataBase64 ?? ""),
      checklistItemId: typeof body.checklistItemId === "string" ? body.checklistItemId : null,
      category: typeof body.category === "string" ? body.category : null,
      caption: typeof body.caption === "string" ? body.caption : null,
    });
    return c.json({ photo }, 201);
  });

  authed.patch("/photos/:id", async (c) => {
    const body = await readJson(c);
    return c.json(retagPhoto(deps, c.get("user"), c.req.param("id"), body.category));
  });

  authed.get("/jobs/:id/marketing", (c) => c.json(jobMarketingOverview(deps, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/marketing/posts", (c) => c.json(generateJobMarketingDrafts(deps, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/marketing/collage", async (c) => c.json(buildJobCollage(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.get("/jobs/:id/marketing/collage/:collageId", (c) => {
    const file = readJobCollage(deps, c.get("user"), c.req.param("id"), c.req.param("collageId"));
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": file.contentType, "Cache-Control": "private, max-age=3600", "Content-Disposition": `attachment; filename="before-after.${file.contentType.includes("svg") ? "svg" : "png"}"` });
  });
  authed.get("/jobs/:id/review-request", (c) => c.json(previewJobReviewRequest(deps, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/review-request", async (c) => c.json(await sendJobReviewRequest(deps, c.get("user"), c.req.param("id"))));
  authed.patch("/jobs/:id/marketing/consent", async (c) => c.json(setJobPhotoMarketingConsent(deps, c.get("user"), c.req.param("id"), (await readJson(c)).consent)));
  authed.get("/jobs/:id/marketing/after-photo", (c) => {
    const marketing = jobMarketingOverview(deps, c.get("user"), c.req.param("id"));
    if (!marketing.afterPhoto) throw new ApiError(404, "NOT_FOUND", "No clean After photo is available for this job.");
    const photo = readPhoto(deps.db, c.get("user"), marketing.afterPhoto.id);
    return c.body(new Uint8Array(readFileSync(photo.path)), 200, { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=3600", "Content-Disposition": `attachment; filename="finished-floor.${photo.contentType.includes("png") ? "png" : "jpg"}"` });
  });

  authed.post("/jobs/:id/notes", async (c) => {
    const body = await readJson(c);
    const job = await addNote(deps, c.get("user"), c.req.param("id"), String(body.body ?? ""));
    return c.json({ job }, 201);
  });

  authed.post("/jobs/:id/signature", async (c) => {
    // Fortress doesn't collect field signatures (customers approve the estimate online); the phone no longer offers it.
    // Kept for older app builds and the offline queue, with no extra switch.
    const body = await readJson(c);
    const strokes = Array.isArray(body.strokes) ? (body.strokes as SignatureStroke[]) : [];
    const signature = saveSignature(deps, c.get("user"), c.req.param("id"), String(body.signerName ?? ""), strokes);
    return c.json({ signature }, 201);
  });

  authed.post("/jobs/:id/time", async (c) => {
    const body = await readJson(c);
    const direction = body.direction === "out" ? "out" : "in";
    const job = clock(deps, c.get("user"), c.req.param("id"), direction, numberOrNull(body.lat), numberOrNull(body.lng));
    return c.json({ job });
  });

  // Customer message center (HCP-style Inbox): one text thread per customer. Field techs only see customers on their jobs.
  authed.get("/conversations", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(listConversations(deps.db, c.get("user"), { filter: c.req.query("filter"), q: c.req.query("q") }));
  });
  // Inbox search: start a first text to a number that isn't a customer yet. Company-scoped; reuses a matching customer.
  authed.post("/conversations/start", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    const started = startConversationByPhone(deps, c.get("user"), await readJson(c));
    return c.json(started, started.created ? 201 : 200);
  });
  authed.get("/customers/:id/conversation", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(getCustomerThread(deps, c.get("user"), c.req.param("id"), { markRead: c.req.query("peek") !== "1" }));
  });
  // Delete the text thread only. Customer, estimates, jobs, and GoHighLevel stay. Company-scoped like the rest of Inbox.
  authed.delete("/customers/:id/conversation", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(deleteConversation(deps, c.get("user"), c.req.param("id")));
  });
  authed.post("/customers/:id/conversation/read", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    markConversationRead(deps, c.get("user"), c.req.param("id"));
    return c.json({ ok: true });
  });
  authed.post("/customers/:id/conversation/unread", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(markConversationUnread(deps, c.get("user"), c.req.param("id")));
  });
  authed.post("/customers/:id/conversation/archive", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(archiveConversation(deps, c.get("user"), c.req.param("id"), true));
  });
  authed.post("/customers/:id/conversation/unarchive", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(archiveConversation(deps, c.get("user"), c.req.param("id"), false));
  });
  authed.post("/customers/:id/conversation/notes", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json({ note: addConversationNote(deps, c.get("user"), c.req.param("id"), await readJson(c)) }, 201);
  });
  authed.post("/customers/:id/conversation/schedule", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json({ scheduled: scheduleConversationMessage(deps, c.get("user"), c.req.param("id"), await readJson(c)) }, 201);
  });
  authed.post("/customers/:id/conversation/scheduled/:scheduleId/cancel", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(cancelScheduledConversationMessage(deps, c.get("user"), c.req.param("id"), c.req.param("scheduleId")));
  });
  authed.post("/customers/:id/conversation/messages", async (c) => {
    const message = await sendConversationMessage(deps, c.get("user"), c.req.param("id"), await readJson(c));
    return c.json({ message }, 201);
  });
  // "AI suggest": three reply options for this thread. Never sends; same permission and visibility as texting the customer.
  authed.post("/customers/:id/conversation/suggest", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    const body = await readJson(c);
    return c.json(await suggestTextReplies(deps, c.get("user"), c.req.param("id"), body as Record<string, unknown>));
  });
  // Demo only (404 on live): pretend the customer replied, to test the thread and the push alert.
  authed.post("/customers/:id/conversation/simulate-reply", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(await simulateCustomerReply(deps, c.get("user"), c.req.param("id"), await readJson(c)));
  });

  authed.get("/inbox", (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    return c.json(listInbox(deps.db, c.get("user"), { category: c.req.query("category"), filter: c.req.query("filter") }));
  });

  authed.get("/jobs/:id/messages", (c) => {
    const user = c.get("user");
    // "Chat with customers" switch (on by default for everyone).
    assertUserPermission(user, deps.db, "chat_customers");
    const job = getJobDetail(deps.db, user, c.req.param("id"));
    markInboxRead(deps.db, user, job.id, deps.now());
    const messages = many<Record<string, unknown>>(
      deps.db,
      `SELECT m.id, m.direction, m.body, m.template_key, m.automated, m.status, m.quiet_hours_warning, m.scheduled_for, m.error, m.created_at, m.sent_at, u.name AS sender_name
       FROM messages m LEFT JOIN users u ON u.id = m.sender_user_id
       WHERE m.job_id = ? ORDER BY m.created_at`,
      job.id,
    );
    return c.json({
      messages: messages.map((message) => ({
        id: String(message.id),
        direction: String(message.direction),
        body: String(message.body),
        templateKey: message.template_key ? String(message.template_key) : null,
        automated: Boolean(message.automated),
        status: String(message.status),
        quietHoursWarning: Boolean(message.quiet_hours_warning),
        scheduledFor: message.scheduled_for ? String(message.scheduled_for) : null,
        error: message.error ? String(message.error) : null,
        createdAt: String(message.created_at),
        sentAt: message.sent_at ? String(message.sent_at) : null,
        senderName: message.sender_name ? String(message.sender_name) : null,
      })),
    });
  });

  authed.post("/jobs/:id/messages", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "chat_customers");
    const user = c.get("user");
    const detail = getJobDetail(deps.db, user, c.req.param("id"));
    const body = await readJson(c);
    const jobRow = one<Parameters<typeof sendJobMessage>[1]["job"]>(deps.db, `SELECT * FROM jobs WHERE id = ?`, detail.id);
    if (!jobRow) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    const result = await sendJobMessage(deps, {
      user,
      job: jobRow,
      templateKey: typeof body.templateKey === "string" ? body.templateKey : undefined,
      body: typeof body.body === "string" ? body.body : undefined,
      eta: typeof body.eta === "string" ? body.eta : undefined,
      automated: false,
    });
    if (body.templateKey === "on_my_way" && (result.status === "sent" || result.status === "queued")) {
      stampJobOnMyWay(deps.db, user, detail.id, deps.now().toISOString());
      await markEnRoute(deps, user, detail.id);
    }
    const status = result.status === "sent" ? 201 : result.status === "blocked" || result.status === "skipped" ? 409 : 502;
    return c.json({ message: result }, status as 201);
  });

  authed.get("/crews", (c) => c.json({ crews: listCrews(deps.db, c.get("user")) }));
  authed.post("/crews", async (c) => c.json({ crew: createCrew(deps.db, c.get("user"), await readJson(c)) }, 201));
  authed.patch("/crews/:id", async (c) => c.json({ crew: updateCrew(deps.db, c.get("user"), c.req.param("id"), await readJson(c)) }));
  authed.delete("/crews/:id", (c) => c.json(deleteCrew(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/crews/:id/members", async (c) => c.json({ crew: addCrewMember(deps.db, c.get("user"), c.req.param("id"), await readJson(c)) }));
  authed.delete("/crews/:id/members/:userId", (c) => c.json({ crew: removeCrewMember(deps.db, c.get("user"), c.req.param("id"), c.req.param("userId")) }));

  authed.get("/customers", (c) => {
    const user = c.get("user");
    const q = normalizeSearch(c.req.query("q"));
    const params: (string | number)[] = [user.companyId, user.companyId];
    let crewSql = "";
    // Field users see customers on their own jobs, unless "See and edit the customer list" is on for them.
    if (!canDispatch(user.role) && !hasPermission(deps.db, user, "edit_customers")) {
      crewSql = ` AND c.id IN (SELECT customer_id FROM jobs WHERE company_id = ? AND (${user.crewIds.length ? `crew_id IN (${user.crewIds.map(() => "?").join(",")}) OR ` : ""}${assigneeMatchSql("jobs")}))`;
      params.push(user.companyId, ...user.crewIds, user.id, user.id);
    }
    const rows = many<Record<string, unknown>>(
      deps.db,
      `SELECT c.*,
        COALESCE(j.job_count, 0) AS job_count,
        COALESCE(j.complete_count, 0) AS complete_count
       FROM customers c
       LEFT JOIN (
         SELECT customer_id, COUNT(*) AS job_count, SUM(CASE WHEN status = 'complete' THEN 1 ELSE 0 END) AS complete_count
         FROM jobs WHERE company_id = ?
         GROUP BY customer_id
       ) j ON j.customer_id = c.id
       WHERE c.company_id = ?${crewSql}
       ORDER BY c.last_name, c.first_name`,
      ...params,
    );
    const customers = rows
      .map((row) => ({
        id: String(row.id),
        firstName: String(row.first_name),
        lastName: String(row.last_name),
        phone: row.phone ? String(row.phone) : null,
        email: row.email ? String(row.email) : null,
        address1: row.address1 ? String(row.address1) : null,
        city: row.city ? String(row.city) : null,
        state: row.state ? String(row.state) : null,
        postalCode: row.postal_code ? String(row.postal_code) : null,
        smsOptedOut: Boolean(row.sms_opted_out),
        companyName: row.company_name ? String(row.company_name) : null,
        jobCount: Number(row.job_count ?? 0),
        completeCount: Number(row.complete_count ?? 0),
      }))
      // Name, address (street/city/state/zip), email or phone (formatting ignored); every word must match.
      .filter((customer) => matchesCustomerSearch(customer, q, [customer.companyName ?? ""]));
    return c.json({ customers, query: q || null });
  });

  authed.get("/customers/:id", (c) => {
    const user = c.get("user");
    const customer = one<Record<string, unknown>>(deps.db, `SELECT * FROM customers WHERE id = ? AND company_id = ?`, c.req.param("id"), user.companyId);
    if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
    const jobs = listJobs(deps.db, user, {}).filter((job) => job.customer.id === customer.id);
    if (!canDispatch(user.role) && jobs.length === 0 && !hasPermission(deps.db, user, "edit_customers")) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
    return c.json({
      customer: {
        id: String(customer.id),
        firstName: String(customer.first_name),
        lastName: String(customer.last_name),
        phone: customer.phone ? String(customer.phone) : null,
        email: customer.email ? String(customer.email) : null,
        address1: customer.address1 ? String(customer.address1) : null,
        city: customer.city ? String(customer.city) : null,
        state: customer.state ? String(customer.state) : null,
        postalCode: customer.postal_code ? String(customer.postal_code) : null,
        smsOptedOut: Boolean(customer.sms_opted_out),
        phoneType: customer.phone_type ? String(customer.phone_type) : "mobile",
        ...customerProfileFields(customer),
      },
      jobs,
      ...customerTabs(deps.db, user, String(customer.id), jobs.map((job) => job.id)),
      // Office only: the customer's estimates (customer-safe fields; no cost or profit) for "Mark as won job".
      estimates: canDispatch(user.role)
        ? listEstimates(deps.db, user, { customerId: String(customer.id) })
            .map((estimate) => ({ id: estimate.id, number: estimate.number, status: estimate.status, pipelineStage: estimate.pipelineStage, jobId: estimate.jobId, total: estimate.total, scheduledStart: estimate.scheduledStart, summary: estimate.summary, createdAt: estimate.createdAt }))
        : [],
    });
  });

  authed.get("/offices", (c) => {
    const offices = many(deps.db, `SELECT id, name, city, state FROM offices WHERE company_id = ? ORDER BY name`, c.get("user").companyId);
    return c.json({ offices });
  });

  authed.get("/users", (c) => {
    requireDispatch(c.get("user"));
    const users = many<Record<string, unknown>>(
      deps.db,
      `SELECT id, name, email, phone, role, active, notes, office_id FROM users WHERE company_id = ? ORDER BY name`,
      c.get("user").companyId,
    );
    return c.json({
      users: users.map((user) => ({
        id: String(user.id),
        name: String(user.name),
        email: String(user.email),
        phone: user.phone ? String(user.phone) : null,
        role: String(user.role),
        active: Boolean(user.active),
        notes: user.notes ? String(user.notes) : null,
        officeId: user.office_id ? String(user.office_id) : null,
      })),
    });
  });

  authed.patch("/users/:id", async (c) => {
    const actor = c.get("user");
    requireDispatch(actor);
    const body = await readJson(c);
    if (c.req.param("id") === actor.id && body.active === false) {
      throw new ApiError(400, "SELF_DEACTIVATE", "You can't turn off your own login.");
    }
    const target = one<{ id: string; role: string }>(deps.db, `SELECT id, role FROM users WHERE id = ? AND company_id = ?`, c.req.param("id"), actor.companyId);
    if (!target) throw new ApiError(404, "NOT_FOUND", "User not found.");
    if (body.active !== undefined) {
      // Only an owner can turn an owner's login on or off, and the last active owner always stays on.
      if (target.role === "owner" && actor.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change an owner's login.");
      if (target.role === "owner" && !body.active) {
        const owners = one<{ n: number }>(deps.db, `SELECT count(*) AS n FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 AND id != ?`, actor.companyId, target.id)?.n ?? 0;
        if (owners < 1) throw new ApiError(409, "LAST_OWNER", "The company needs at least one active owner.");
      }
      // Public demo: the shared sample logins stay on so the demo keeps working for every visitor.
      if (isDemoMode() && !body.active && [DEMO_USER_ID, "usr_dawn", "usr_justin"].includes(target.id)) {
        throw new ApiError(403, "DEMO_PROTECTED", "The demo's sample logins can't be turned off. Invite a test teammate to try this.");
      }
      run(deps.db, `UPDATE users SET active = ? WHERE id = ? AND company_id = ?`, body.active ? 1 : 0, target.id, actor.companyId);
    }
    return c.json({ ok: true });
  });

  authed.get("/message-templates", (c) => c.json({ templates: listTemplates(deps.db, c.get("user").companyId) }));

  authed.put("/message-templates/:key", async (c) => {
    const user = c.get("user");
    if (!canManageWorkspace(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit templates.");
    const body = await readJson(c);
    const text = String(body.body ?? "").trim();
    if (!text) throw new ApiError(400, "EMPTY_TEMPLATE", "Template text is required.");
    const updated = deps.db.prepare(`UPDATE message_templates SET body = ? WHERE company_id = ? AND key = ?`).run(text, user.companyId, c.req.param("key"));
    if (!updated.changes) throw new ApiError(404, "NOT_FOUND", "Template not found.");
    return c.json({ templates: listTemplates(deps.db, user.companyId) });
  });

  authed.get("/checklist-templates", (c) => {
    const templates = many<{ id: string; name: string; job_type: string | null; is_default: number }>(
      deps.db,
      `SELECT id, name, job_type, is_default FROM checklist_templates WHERE company_id = ? ORDER BY is_default DESC, name`,
      c.get("user").companyId,
    );
    const viewer = c.get("user");
    return c.json({
      checklistRequired: checklistRequired(deps.db, viewer.companyId),
      canEdit: canManageWorkspace(viewer.role),
      canEditRequirement: viewer.role === "owner",
      templates: templates.map((template) => ({
        id: template.id,
        name: template.name,
        jobType: template.job_type,
        isDefault: Boolean(template.is_default),
        items: many<Record<string, unknown>>(deps.db, `SELECT id, position, step_key AS key, label, instructions, require_photo AS requirePhoto, require_reading AS requireReading, reading_label AS readingLabel, reading_unit AS readingUnit, item_type AS type, required, options_json, section FROM checklist_template_items WHERE template_id = ? ORDER BY position`, template.id).map((item) => ({ ...item, requirePhoto: Boolean(item.requirePhoto), requireReading: Boolean(item.requireReading), type: checklistType(item.type), required: item.required === null || item.required === undefined ? true : Boolean(item.required), options: parseOptions(item.options_json ?? null), options_json: undefined, section: item.section ?? null })),
      })),
    });
  });

  authed.put("/checklist-templates/:id", async (c) => {
    const user = c.get("user");
    if (!canManageWorkspace(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit checklists.");
    const body = await readJson(c);
    const template = one<{ id: string; job_type: string | null; is_default: number }>(deps.db, `SELECT id, job_type, is_default FROM checklist_templates WHERE id = ? AND company_id = ?`, c.req.param("id"), user.companyId);
    if (!template) throw new ApiError(404, "NOT_FOUND", "Checklist not found.");
    const items = Array.isArray(body.items) ? body.items : null;
    if (!items?.length) throw new ApiError(400, "EMPTY_CHECKLIST", "A checklist needs at least one step.");
    if (items.length > 60) throw new ApiError(400, "TOO_MANY_STEPS", "A checklist can have up to 60 steps.");
    const steps = cleanSteps(items);
    // Dec 10 2026 (Michael): only the owner decides whether a step is required or optional. Everyone else who can edit
    // the checklist (dispatchers) keeps each existing step's required flag and new steps are added as required.
    if (user.role !== "owner") {
      const stored = new Map(
        many<{ key: string; required: number | null }>(deps.db, `SELECT step_key AS key, required FROM checklist_template_items WHERE template_id = ?`, template.id)
          .map((row) => [row.key, row.required === null || row.required === undefined ? true : Boolean(row.required)]),
      );
      steps.forEach((step, index) => {
        const keep = stored.has(step.key) ? stored.get(step.key)! : true;
        const raw = (items[index] ?? {}) as Record<string, unknown>;
        const sent = raw.required !== undefined && raw.required !== null;
        if (sent && step.required !== keep) throw new ApiError(403, "OWNER_ONLY", "Only the owner can change whether a checklist step is required.");
        step.required = keep;
      });
    }
    const now = deps.now().toISOString();
    let applied: ReturnType<typeof syncOpenJobs> | null = null;
    deps.db.exec("BEGIN");
    try {
      if (typeof body.name === "string" && body.name.trim()) {
        run(deps.db, `UPDATE checklist_templates SET name = ?, updated_at = ? WHERE id = ? AND company_id = ?`, body.name.trim().slice(0, 80), now, template.id, user.companyId);
      } else {
        run(deps.db, `UPDATE checklist_templates SET updated_at = ? WHERE id = ? AND company_id = ?`, now, template.id, user.companyId);
      }
      replaceTemplateSteps(deps.db, template.id, steps);
      if (body.applyToOpenJobs === true) applied = syncOpenJobs(deps.db, user.companyId, template, steps);
      deps.db.exec("COMMIT");
    } catch (error) {
      deps.db.exec("ROLLBACK");
      throw error;
    }
    return c.json({
      ok: true,
      appliedToOpenJobs: applied,
      note: applied
        ? `Saved. Updated ${applied.jobsUpdated} open job${applied.jobsUpdated === 1 ? "" : "s"}; anything already checked off stayed.`
        : "Saved for new jobs. Jobs already created keep the checklist they were given.",
    });
  });

  authed.get("/settings/booking-channels", (c) => {
    return c.json(presentBookingChannel(deps.db, c.get("user"), deps.now()));
  });

  authed.patch("/settings/booking-channels", async (c) => {
    const user = c.get("user");
    const body = await readJson(c);
    if (typeof body.preferenceEnabled !== "boolean") {
      throw new ApiError(400, "PREFERENCE_REQUIRED", "Send preferenceEnabled as true or false. That saves a preference only.");
    }
    const saved = setGoogleAiModePreference(deps.db, user, body.preferenceEnabled, deps.now());
    return c.json({
      ...saved,
      notice: saved.channel.preferenceEnabled
        ? "Preference saved. Google is not connected, so this channel stays inactive and cannot be activated."
        : "Preference saved off. Google AI Mode requests stay out of this business.",
    });
  });

  authed.get("/estimate-requests", (c) => c.json({ estimates: listEstimateRequests(deps.db, c.get("user")) }));

  authed.post("/estimate-requests", async (c) => {
    const estimate = createOfficeEstimate(deps.db, c.get("user"), await readJson(c), deps.now());
    return c.json({ estimate }, 201);
  });

  authed.post("/estimate-requests/:id/approve", (c) => {
    const result = decideEstimate(deps.db, c.get("user"), c.req.param("id"), "approve", deps.now());
    return c.json({ ...result, notice: "Approved as an estimate. It is not on the calendar." });
  });

  authed.post("/estimate-requests/:id/decline", (c) => {
    const result = decideEstimate(deps.db, c.get("user"), c.req.param("id"), "decline", deps.now());
    return c.json({ ...result, notice: "Estimate request declined. Nothing was scheduled." });
  });

  authed.post("/settings/ghl-lookup", async (c) => {
    requireDispatch(c.get("user"));
    const result = await resolveCompanyGhl(deps, c.get("user").companyId);
    const connection = loadConnection(deps.db, c.get("user").companyId);
    return c.json({
      ...settingsBody(deps, connection),
      lookup: result,
    });
  });

  authed.get("/settings", (c) => {
    const user = c.get("user");
    // GoHighLevel setup: office only (was readable by any signed-in user).
    requireDispatch(user);
    const connection = loadConnection(deps.db, user.companyId);
    return c.json(settingsBody(deps, connection));
  });

  function settingsBody(deps: AppDeps, connection: ReturnType<typeof loadConnection>) {
    return {
      ghlMode: deps.ghl.mode,
      locationId: connection.location_id,
      pipelineId: connection.pipeline_id,
      pipelineName: connection.pipeline_name,
      jobScheduledStageId: connection.job_scheduled_stage_id,
      jobScheduledStageName: connection.job_scheduled_stage_name,
      inProgressStageId: connection.in_progress_stage_id,
      inProgressStageName: connection.in_progress_stage_name,
      inProgressConfigured: Boolean(connection.in_progress_stage_id.trim()) && !connection.in_progress_stage_id.startsWith("REPLACE_WITH"),
      jobCompletedStageId: connection.job_completed_stage_id,
      jobCompletedStageName: connection.job_completed_stage_name,
      smsFromNumber: connection.sms_from_number,
      timezone: connection.timezone,
      quietStartHour: connection.quiet_start_hour,
      quietEndHour: connection.quiet_end_hour,
      webhookSecretSet: Boolean(connection.webhook_secret),
      customFieldIds: connectionFieldIds(connection),
      tokenStored: false,
    };
  }

  authed.patch("/settings", async (c) => {
    const user = c.get("user");
    if (!canManageWorkspace(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit GoHighLevel settings.");
    const body = await readJson(c);
    const connection = loadConnection(deps.db, user.companyId);
    const ids = connectionFieldIds(connection);
    const incoming = body.customFieldIds;
    if (incoming && typeof incoming === "object") {
      const record = incoming as Record<string, unknown>;
      const models = record.contact || record.opportunity ? (["contact", "opportunity"] as const) : (["contact", "opportunity"] as const);
      for (const model of models) {
        const block = record.contact || record.opportunity ? record[model] : record;
        if (!block || typeof block !== "object") continue;
        for (const field of GHL_CUSTOM_FIELDS) {
          const value = (block as Record<string, unknown>)[field.key];
          if (typeof value === "string") ids[model][field.key] = value.trim();
        }
      }
    }
    const inProgress = body.inProgressStageId === undefined ? connection.in_progress_stage_id : String(body.inProgressStageId).trim();
    run(
      deps.db,
      `UPDATE ghl_connections SET in_progress_stage_id = ?, custom_field_ids_json = ?, updated_at = ? WHERE company_id = ?`,
      inProgress,
      JSON.stringify(ids),
      deps.now().toISOString(),
      user.companyId,
    );
    logSync(deps.db, { companyId: user.companyId, direction: "out", action: "settings", status: "ok", detail: { inProgressStageId: inProgress }, now: deps.now() });
    return c.json({ ok: true, inProgressStageId: inProgress, customFieldIds: ids });
  });

  authed.get("/sync-log", (c) => {
    requireDispatch(c.get("user"));
    const rows = many<Record<string, unknown>>(
      deps.db,
      `SELECT id, job_id, direction, action, status, detail_json, created_at FROM sync_log WHERE company_id = ? ORDER BY created_at DESC LIMIT 100`,
      c.get("user").companyId,
    );
    return c.json({
      entries: rows.map((row) => ({
        id: String(row.id),
        jobId: row.job_id ? String(row.job_id) : null,
        direction: String(row.direction),
        action: String(row.action),
        status: String(row.status),
        detail: row.detail_json ? JSON.parse(String(row.detail_json)) : null,
        createdAt: String(row.created_at),
      })),
    });
  });

  authed.post("/admin/sweep", async (c) => {
    requireDispatch(c.get("user"));
    // Only this company's reminders and queued texts.
    const result = await runScheduledMessaging(deps, { companyId: c.get("user").companyId });
    return c.json(result);
  });

  authed.get("/settings/health", async (c) => {
    requireDispatch(c.get("user"));
    const connection = loadConnection(deps.db, c.get("user").companyId);
    try {
      const pipelines = await ghlFor(deps, connection.company_id).getPipelines({ locationId: connection.location_id });
      logSync(deps.db, { companyId: connection.company_id, direction: "out", action: "health", status: "ok", detail: { pipelines: pipelines.length }, now: deps.now() });
      return c.json({ ok: true, mode: deps.ghl.mode, pipelines });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Health check failed";
      logSync(deps.db, { companyId: connection.company_id, direction: "out", action: "health", status: "failed", detail: { message }, now: deps.now() });
      return c.json({ ok: false, mode: deps.ghl.mode, message }, 502);
    }
  });

  // ---- Multi-company: switching, per-company GoHighLevel, onboarding, invites, billing, deletion, platform admin.
  authed.get("/auth/companies", (c) => {
    const user = c.get("user");
    return c.json({ companies: otherMemberships(deps.db, user).map((item) => ({ companyId: item.companyId, companyName: item.companyName, role: item.role, current: item.userId === user.id })) });
  });

  authed.post("/auth/switch", async (c) => {
    const user = c.get("user");
    const body = await readJson(c);
    const target = otherMemberships(deps.db, user).find((item) => item.companyId === body.companyId);
    if (!target) throw new ApiError(404, "NOT_FOUND", "You don't belong to that company.");
    // Each membership has its own password, so switching asks for that company's password (demo skips it).
    if (!isDemoMode()) {
      const missed = passwordAttempt(deps, user.id, "switch");
      const row = one<{ password_hash: string }>(deps.db, `SELECT password_hash FROM users WHERE id = ?`, target.userId);
      if (!row || !verifyPassword(String(body.password ?? ""), row.password_hash)) {
        missed();
        throw new ApiError(401, "BAD_LOGIN", "That password didn't match for that company.");
      }
    }
    const next = loadUser(deps.db, target.userId);
    if (!next) throw new ApiError(404, "NOT_FOUND", "That membership is off.");
    return c.json({ token: issueSessionToken(next.id), user: publicUser(next) });
  });

  authed.get("/settings/ghl-connection", (c) => {
    requireDispatch(c.get("user"));
    return c.json({ connection: presentGhlConnection(deps, c.get("user")) });
  });
  authed.put("/settings/ghl-connection", async (c) => c.json({ connection: await saveGhlConnection(deps, c.get("user"), await readJson(c)) }));
  authed.post("/settings/ghl-connection/test", async (c) => c.json(await testGhlConnection(deps, c.get("user"))));
  authed.post("/settings/ghl-connection/webhook-secret", (c) => c.json(rotateWebhookSecret(deps, c.get("user"))));
  authed.delete("/settings/ghl-connection", (c) => c.json({ connection: disconnectGhl(deps, c.get("user")) }));

  authed.get("/onboarding/status", (c) => {
    requireDispatch(c.get("user"));
    return c.json(onboardingStatus(deps.db, c.get("user")));
  });
  authed.post("/onboarding/price-book", (c) => c.json(starterPriceBook(deps.db, c.get("user"))));
  authed.post("/onboarding/:step", (c) => {
    requireDispatch(c.get("user"));
    return c.json(markOnboarding(deps.db, c.get("user"), c.req.param("step")));
  });
  authed.post("/team/invite", async (c) => {
    const invited = inviteStaff(deps, c.get("user"), await readJson(c));
    // Same seat billing as the rest of the plan: extra active users raise the Stripe quantity. A failed sync does not undo the invite.
    await syncSeats(deps, c.get("user").companyId).catch(() => undefined);
    return c.json(invited, 201);
  });

  authed.get("/billing", (c) => {
    requireDispatch(c.get("user"));
    return c.json(billingSummary(deps.db, c.get("user"), deps.now()));
  });
  authed.post("/billing/checkout", async (c) => {
    const user = c.get("user");
    if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change billing.");
    if (billingProvider() === "mock") return c.json({ mode: "mock", ...mockSubscribe(deps, user, { plan: "standard" }) });
    return c.json({ mode: billingProvider(), ...(await createBillingCheckout(deps, user)) });
  });
  authed.post("/billing/portal", async (c) => {
    const user = c.get("user");
    if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change billing.");
    return c.json(await createBillingPortal(deps, user));
  });
  authed.post("/billing/subscribe", async (c) => c.json(mockSubscribe(deps, c.get("user"), await readJson(c))));
  authed.post("/billing/cancel", async (c) => {
    const user = c.get("user");
    // During the free trial, cancelling keeps access to the end of the trial and nothing is charged.
    if (await cancelTrial(deps, user)) return c.json(billingSummary(deps.db, user, deps.now()));
    return c.json(mockCancel(deps, user));
  });
  authed.post("/billing/resume", async (c) => {
    const user = c.get("user");
    if (!(await resumeTrial(deps, user))) throw new ApiError(409, "NOT_CANCELLED", "Nothing to undo: this trial isn't set to cancel.");
    return c.json(billingSummary(deps.db, user, deps.now()));
  });
  // Mock provider only (demo and tests): Stripe test cards, brand and last four stored, never the number.
  authed.post("/billing/card", async (c) => {
    const user = c.get("user");
    saveDemoCard(deps, user, await readJson(c));
    return c.json(billingSummary(deps.db, user, deps.now()));
  });
  authed.post("/billing/simulate-failed-payment", (c) => c.json(mockFailPayment(deps, c.get("user"))));

  // Data import (owner of the company, or a platform admin). Housecall Pro is only ever read.
  // /import/* and /import/hcp/* are the same handlers; the generic CSV path uses source: "generic".
  for (const base of ["/import", "/import/hcp"]) {
    authed.get(base, (c) => c.json(importOverview(deps.db, c.get("user"), c.req.query("companyId"))));
    authed.post(`${base}/preview`, async (c) => c.json(await previewOrImport(deps.db, c.get("user"), await readJson(c), deps.now(), true)));
    authed.post(`${base}/run`, async (c) => c.json(await previewOrImport(deps.db, c.get("user"), await readJson(c), deps.now(), false)));
    authed.post(`${base}/batches/:id/rollback`, async (c) => c.json(rollbackImport(deps.db, c.get("user"), c.req.param("id"), (await readJson(c)).companyId, deps.now())));
  }
  authed.post("/import/csv/inspect", async (c) => c.json(inspectImportCsv(deps.db, c.get("user"), await readJson(c))));
  authed.post("/import/hcp/key", async (c) => c.json(saveHcpKey(deps.db, c.get("user"), await readJson(c), deps.now())));
  authed.delete("/import/hcp/key", (c) => c.json(deleteHcpKey(deps.db, c.get("user"), c.req.query("companyId"))));
  authed.post("/import/hcp/key/test", async (c) => c.json(await testStoredHcpKey(deps.db, c.get("user"), (await readJson(c)).companyId, deps.now())));

  authed.post("/account/delete", async (c) => c.json(deleteMyAccount(deps, c.get("user"), await readJson(c))));
  authed.post("/company/close", async (c) => c.json(closeCompany(deps, c.get("user"), await readJson(c))));

  // SPL admin: create a company + owner while public signup is invite-only (e.g. the App Review sample company).
  authed.post("/platform/companies", async (c) => {
    requirePlatformAdmin(deps.db, c.get("user"));
    const body = await readJson(c);
    const created = signup(deps, body, "admin", { admin: true });
    const wantFree = body.freeAccess === true || body.giveFreeAccess === true || String(body.plan ?? "") === "partner";
    if (wantFree) {
      grantFreeAccess(deps, c.get("user"), created.companyId, { note: body.note ?? body.freeNote, until: body.until ?? body.freeUntil });
    }
    return c.json({
      companyId: created.companyId,
      ownerUserId: created.userId,
      freeAccess: wantFree,
      companies: platformCompanies(deps.db, deps.now()),
      audit: platformAuditLog(deps.db),
    }, 201);
  });
  authed.get("/platform/companies", (c) => {
    requirePlatformAdmin(deps.db, c.get("user"));
    return c.json({ companies: platformCompanies(deps.db, deps.now()), deletionRequests: listDeletionRequests(deps.db), audit: platformAuditLog(deps.db) });
  });
  // SPL admin: customer onboarding links and what came back through them. Platform admins only.
  authed.post("/platform/intake-links", async (c) => c.json(createIntakeLink(deps, c.get("user"), await readJson(c)), 201));
  authed.get("/platform/intake-links", (c) => c.json({ links: listIntakeLinks(deps, c.get("user")), alerts: listIntakeAlerts(deps, c.get("user")) }));
  authed.post("/platform/intake-links/:id/resend", (c) => c.json(resendIntakeLink(deps, c.get("user"), c.req.param("id"))));
  authed.post("/platform/intake-links/:id/revoke", (c) => c.json(revokeIntakeLink(deps, c.get("user"), c.req.param("id"))));
  authed.get("/platform/intakes/:id", (c) => c.json(getIntakeDetail(deps, c.get("user"), c.req.param("id"))));
  authed.post("/platform/intakes/:id/reveal-ein", async (c) => c.json(revealEin(deps, c.get("user"), c.req.param("id"), (await readJson(c)).reason), 200, { "Cache-Control": "no-store" }));
  authed.post("/platform/intakes/:id/users/:userId/invite", (c) => c.json(reissueInvite(deps, c.get("user"), c.req.param("id"), c.req.param("userId")), 200, { "Cache-Control": "no-store" }));
  authed.get("/platform/intakes/:id/files/:fileId", (c) => {
    const file = readIntakeFile(deps, c.get("user"), c.req.param("id"), c.req.param("fileId"));
    return c.body(new Uint8Array(file.data), 200, { "Content-Type": file.contentType, "Content-Disposition": `attachment; filename="${file.filename.replace(/"/g, "")}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  });
  authed.post("/platform/companies/:id/:action", async (c) => {
    requirePlatformAdmin(deps.db, c.get("user"));
    return c.json(await platformAction(deps, c.get("user"), c.req.param("id"), c.req.param("action"), await readJson(c)));
  });
  authed.post("/platform/deletion-requests/:id", async (c) => {
    requirePlatformAdmin(deps.db, c.get("user"));
    const body = await readJson(c);
    return c.json(handleDeletionRequest(deps, c.get("user"), c.req.param("id"), String(body.status ?? "")));
  });

  authed.get("/settings/company", (c) => c.json({ company: presentCompany(deps.db, loadCompany(deps.db, c.get("user").companyId)) }));

  // Trade preset + the company's estimate job types and report service types (Dec 12 2026). Anyone signed in can read
  // them (the estimate and job pickers need them); only people who can update company settings can change them.
  // Outbound webhooks (Zapier / Make / n8n / custom): owner and office staff only; secrets are masked except on create / rotate / Copy.
  authed.get("/settings/webhooks", (c) => c.json(listWebhooks(deps.db, c.get("user"))));
  authed.post("/settings/webhooks", async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await createWebhook(deps, c.get("user"), await readJson(c)), 201);
  });
  authed.patch("/settings/webhooks/:id", async (c) => c.json(await updateWebhook(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.delete("/settings/webhooks/:id", (c) => c.json(deleteWebhook(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/settings/webhooks/:id/rotate-secret", (c) => {
    c.header("cache-control", "no-store");
    return c.json(rotateOutboundWebhookSecret(deps, c.get("user"), c.req.param("id")));
  });
  authed.get("/settings/webhooks/:id/secret", (c) => {
    c.header("cache-control", "no-store");
    return c.json(revealWebhookSecret(deps.db, c.get("user"), c.req.param("id")));
  });
  authed.post("/settings/webhooks/:id/test", async (c) => c.json(await sendWebhookTest(deps, c.get("user"), c.req.param("id"))));
  authed.get("/settings/webhooks/:id/deliveries", (c) => c.json(listWebhookDeliveries(deps.db, c.get("user"), c.req.param("id"))));
  authed.get("/settings/trade", (c) => c.json({ tradeSettings: presentTradeSettings(deps.db, c.get("user").companyId) }));
  authed.patch("/settings/trade", async (c) => c.json({ tradeSettings: updateTradeSettings(deps, c.get("user"), await readJson(c)) }));
  authed.post("/settings/trade/checklist", async (c) => c.json({ checklist: addPresetChecklist(deps, c.get("user"), await readJson(c)) }, 201));
  authed.get("/settings/terms", (c) => c.json({ versions: listTermsVersions(deps.db, c.get("user").companyId) }));

  authed.get("/geocode", async (c) => {
    const query = c.req.query("q") || "";
    return c.json(await geocodeAddress(deps.db, query, fetch, deps.now()));
  });

  // Pin for the estimate / job / customer map. Keyless (Census, Photon, offline town table), cached.
  // ZIP and exact street for a picked Google suggestion.
  authed.get("/geocode/place", async (c) => {
    const address = await googlePlaceAddress(c.req.query("id") || "", geoFetch(c.get("user")), (c.req.query("session") || "").slice(0, 64) || undefined, deps.db).catch(() => null);
    // Remember the picked place's rooftop point for this exact address (the house photo and maps use it).
    if (address?.lat != null && address.lng != null) rememberPlacePoint(deps.db, `${address.address1}, ${address.city}, ${address.state} ${address.postalCode}`, address.lat, address.lng, deps.now());
    return c.json({ address: address ? { address1: address.address1, city: address.city, state: address.state, postalCode: address.postalCode, label: address.label, ...(address.lat != null ? { lat: address.lat, lng: address.lng } : {}) } : null });
  });

  authed.get("/geocode/locate", async (c) => {
    // Google's rooftop point for this exact address (picked place or address-level text match) beats the street-range estimate.
    const q = c.req.query("q") || "";
    const point = placeKey(q) ? await resolveHousePoint(deps.db, { address: q, companyId: c.get("user").companyId }, geoFetch(c.get("user"))) : null;
    if (point && point.source !== "lookup") {
      return c.json({ found: true, lat: point.lat, lng: point.lng, precision: "address", source: "google", confidence: "high", interpolated: false, warning: null });
    }
    return c.json(await locateAddress(deps.db, q, fetch));
  });

  // House photo for customer / job / estimate. Street View when that Google API is enabled; otherwise satellite.
  authed.get("/geocode/house-photo", async (c) => {
    const query = (c.req.query("q") || "").slice(0, 240);
    if (query.replace(/[,\s]/g, "").length < 3) return c.json({ found: false, reason: "empty" });
    const point = await resolveHousePoint(deps.db, { address: query, companyId: c.get("user").companyId, estimateId: c.req.query("estimateId") || null }, geoFetch(c.get("user")));
    if (!point) return c.json({ found: false, reason: "not_found" });
    const photo = await cachedHousePhoto(deps.db, query, point.lat, point.lng, geoFetch(c.get("user")));
    if (!photo) return c.json({ found: false, reason: "no_image" });
    return c.json({
      found: true,
      /** Where the point came from: pin (estimate pin), place/google (Google rooftop), lookup (street-range estimate, may be off). */
      point: point.source,
      exact: point.exact,
      // The house is at the image center on the satellite view; the app draws a marker there.
      marker: photo.source === "satellite" ? { x: 0.5, y: 0.5 } : null,
      source: photo.source,
      contentType: photo.contentType,
      imageBase64: photo.bytes.toString("base64"),
      attribution: photo.attribution,
    });
  });

  authed.get("/geocode/suggest", async (c) => {
    const query = c.req.query("q") || "";
    const user = c.get("user");
    const known = many<{ address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
      deps.db,
      `SELECT address1, city, state, postal_code FROM customers WHERE company_id = ? AND address1 IS NOT NULL`,
      user.companyId,
    ).flatMap((row): AddressSuggestion[] => {
      if (!row.address1) return [];
      const city = row.city ?? "";
      const state = row.state ?? "";
      const postalCode = row.postal_code ?? "";
      return [{ address1: row.address1, city, state, postalCode, label: [row.address1, city, state, postalCode].filter(Boolean).join(", ") }];
    });
    const session = (c.req.query("session") || "").slice(0, 64) || undefined;
    return c.json({ suggestions: await suggestAddresses(query, known, geoFetch(user), { session }) });
  });

  authed.get("/leads", (c) => c.json({ leads: listLeads(deps.db, c.get("user"), deps.now().getTime()), stages: LEAD_STAGES }));

  authed.post("/leads", async (c) => c.json({ lead: createLead(deps, c.get("user"), await readJson(c)) }, 201));

  authed.get("/leads/:id", (c) => c.json({ lead: getVisibleLead(deps.db, c.get("user"), c.req.param("id")) }));
  // Pipeline Phase 1: a short reply asking ONLY for what the lead is missing. Never sends.
  authed.post("/leads/:id/draft-missing-info", async (c) => c.json({ draft: await draftMissingInfo(deps, c.get("user"), c.req.param("id"), await readJson(c)) }));
  // Sends the (edited) draft through the normal email outbox or the customer's text thread, with the usual outbound gates.
  authed.post("/leads/:id/send-missing-info", async (c) => c.json({ result: await sendMissingInfo(deps, c.get("user"), c.req.param("id"), await readJson(c)) }));
  authed.get("/settings/consent-basis", (c) => c.json({ consentBasis: presentConsentBasis(deps.db, c.get("user").companyId) }));
  authed.patch("/settings/consent-basis", async (c) => c.json({ consentBasis: saveConsentBasis(deps, c.get("user"), await readJson(c)) }));
  authed.get("/consent-records", (c) => c.json({ records: listConsentRecords(deps.db, c.get("user").companyId, c.req.query("customerId") || undefined) }));
  authed.get("/opt-out-log", (c) => c.json({ entries: listOptOutLog(deps.db, c.get("user").companyId) }));
  authed.get("/settings/web-form", (c) => c.json({ webForm: getWebFormSettings(deps, c.get("user")) }));
  authed.patch("/settings/web-form", async (c) => c.json({ webForm: updateWebFormSettings(deps, c.get("user"), await readJson(c)) }));
  authed.post("/settings/web-form/regenerate", (c) => c.json({ webForm: regenerateWebFormToken(deps, c.get("user")) }));
  // Pipeline Phase 2: inbound email settings (office only) and what customers emailed in.
  authed.get("/settings/lead-alerts", (c) => c.json({ leadAlerts: getLeadSmsAlertSettings(deps, c.get("user")) }));
  authed.patch("/settings/lead-alerts", async (c) => c.json({ leadAlerts: updateLeadSmsAlertSettings(deps, c.get("user"), await readJson(c)) }));
  authed.get("/settings/inbound-email", (c) => c.json({ inboundEmail: getInboundEmailSettings(deps, c.get("user")) }));
  authed.patch("/settings/inbound-email", async (c) => c.json({ inboundEmail: updateInboundEmailSettings(deps, c.get("user"), await readJson(c)) }));
  authed.post("/settings/inbound-email/regenerate", (c) => c.json({ inboundEmail: regenerateInboundEmailToken(deps, c.get("user")) }));
  authed.get("/leads/:id/inbound-emails", (c) => c.json({ emails: listInboundEmailsFor(deps.db, c.get("user"), "lead", c.req.param("id")) }));
  authed.get("/customers/:id/inbound-emails", (c) => c.json({ emails: listInboundEmailsFor(deps.db, c.get("user"), "customer", c.req.param("id")) }));

  authed.get("/leads/:id/attachments", (c) => c.json({ attachments: listLeadAttachments(deps.db, c.get("user"), c.req.param("id")) }));
  authed.post("/leads/:id/attachments", async (c) => c.json({ attachment: saveLeadAttachment(deps, c.get("user"), c.req.param("id"), await readJson(c)) }, 201));
  authed.get("/lead-attachments/:id/content", (c) => {
    const photo = readLeadAttachment(deps.db, c.get("user"), c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(photo.path)), 200, { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=3600" });
  });

  // One tap: turn a lead into an estimate or a job, prefilled with the lead's customer, address and photos. The lead moves to Won.
  authed.post("/leads/:id/convert", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    const body = await readJson(c);
    const target = body.target === "job" ? "job" : body.target === "estimate" ? "estimate" : null;
    if (!target) throw new ApiError(400, "BAD_TARGET", "Choose estimate or job.");
    return c.json(await convertLead(deps, c.get("user"), c.req.param("id"), target), 201);
  });

  authed.patch("/leads/:id", async (c) => {
    const body = await readJson(c);
    let lead = null;
    if (["source", "assigneeUserId", "firstName", "lastName", "phone", "email", "address1", "city", "state", "postalCode", "notes", "value", "tags", "serviceType", "projectType"].some((key) => body[key] !== undefined)) {
      const user = c.get("user");
      const before = canDispatch(user.role) ? (() => { try { return getVisibleLead(deps.db, user, c.req.param("id")).completeness; } catch { return null; } })() : null;
      lead = updateLeadDetails(deps.db, user, c.req.param("id"), body);
      // Office alert when an incomplete lead now has everything (owner / dispatcher of this company only).
      void pushLeadReadyIfFlipped(deps, user.companyId, lead.id, before).catch(() => undefined);
    }
    if (body.status !== undefined) {
      const stage = assertPipelineStage("leads", String(body.status));
      await pausePipelineMove();
      lead = updateLeadStage(deps.db, c.get("user"), c.req.param("id"), stage);
    }
    if (body.archived !== undefined) lead = updateLeadArchive(deps.db, c.get("user"), c.req.param("id"), body.archived === true || body.archived === "true" || body.archived === 1);
    if (!lead) throw new ApiError(400, "NO_CHANGE", "Nothing to update.");
    return c.json({ lead });
  });

  authed.get("/pipeline", (c) => {
    const user = c.get("user");
    const page = pageParams(c.req.query("limit"), c.req.query("offset"));
    const leads = pageOf(listLeads(deps.db, user, deps.now().getTime()), page);
    const estimates = pageOf(listEstimates(deps.db, user), page);
    const jobs = pageOf(listJobs(deps.db, user, {}), page);
    return c.json({
      stages: { leads: LEAD_STAGES, estimates: ESTIMATE_STAGES, jobs: JOB_STAGES },
      leads: leads.items,
      estimates: estimates.items,
      jobs: jobs.items,
      // Only with ?limit=: totals per section so the board can say "showing N of M".
      ...(page ? { page: { leads: leads.page, estimates: estimates.page, jobs: jobs.page } } : {}),
    });
  });

  authed.get("/automations", (c) => c.json({ automations: listAutomations(deps.db, c.get("user").companyId) }));

  authed.patch("/automations/:id", async (c) => {
    const body = await readJson(c);
    return c.json({ automations: setAutomation(deps.db, c.get("user"), c.req.param("id"), Boolean(body.enabled)) });
  });

  authed.post("/automations/run", async (c) => {
    // Sends texts to leads, so office only (was open to any signed-in user).
    requireDispatch(c.get("user"));
    return c.json({ queued: await runDueAutomations(deps, c.get("user").companyId) });
  });

  authed.get("/integrations", (c) => {
    requireDispatch(c.get("user"));
    return c.json({ connectors: listConnectors(deps.db, c.get("user").companyId, deps.publicApiUrl), events: listIntake(deps.db, c.get("user").companyId) });
  });

  authed.patch("/integrations/:kind", async (c) => c.json({ connectors: setConnector(deps.db, c.get("user"), c.req.param("kind"), await readJson(c)) }));
  authed.post("/integrations/:kind/secret", (c) => c.json(rotateConnectorSecret(deps.db, c.get("user"), c.req.param("kind"))));

  authed.post("/integrations/:kind/test", async (c) => {
    // Creates a sample lead, so office only (was open to any signed-in user).
    requireDispatch(c.get("user"));
    const kind = c.req.param("kind");
    listConnectors(deps.db, c.get("user").companyId);
    const result = ingestLead(deps, c.get("user").companyId, {
      firstName: "Casey",
      lastName: "Sample",
      phone: "+18505550140",
      email: "casey.sample@example.com",
      city: "Gulf Breeze",
      source: "Test",
      notes: "Sample test lead. Not a real customer.",
      externalId: `test-${kind}-${Date.now()}`,
    }, kind);
    return c.json(result, 201);
  });

  authed.post("/integrations/gohighlevel/poll", async (c) => c.json(await pollGhlReadonly(deps, c.get("user"))));


  authed.get("/marketing", (c) => c.json(marketingOverview(deps, c.get("user"))));
  authed.get("/marketing/reviews", (c) => c.json(listReviewJobs(deps.db, c.get("user"))));
  authed.get("/marketing/reviews/:jobId/preview", (c) => c.json(previewReviewRequest(deps.db, c.get("user"), c.req.param("jobId"))));
  authed.patch("/marketing/reviews/settings", async (c) => {
    const body = await readJson(c);
    if (typeof body.autoRequest !== "boolean") throw new ApiError(400, "BAD_SETTING", "Send autoRequest as true or false.");
    return c.json(setReviewAutoRequest(deps.db, c.get("user"), body.autoRequest, deps.now()));
  });
  authed.get("/marketing/campaigns", (c) => c.json({ campaigns: listCampaigns(deps.db, c.get("user")) }));
  authed.post("/marketing/campaigns", async (c) => c.json({ campaign: createCampaign(deps.db, c.get("user"), await readJson(c), deps.now()) }, 201));
  authed.patch("/marketing/campaigns/:id", async (c) => c.json({ campaign: updateCampaign(deps.db, c.get("user"), c.req.param("id"), await readJson(c), deps.now()) }));
  authed.post("/marketing/campaigns/:id/submit-for-approval", (c) => c.json(submitCampaignForApproval(deps.db, c.get("user"), c.req.param("id"), deps.now())));
  authed.post("/marketing/campaigns/:id/send", (c) => refuseCampaignSend(deps.db, c.get("user"), c.req.param("id")));
  authed.get("/marketing/website", (c) => c.json(websiteOverview(deps, c.get("user"))));

  authed.get("/lead-sources", (c) => c.json({ sources: listSources(deps.db, c.get("user").companyId, c.req.query("all") === "1"), serviceTypes: companyServiceTypes(deps.db, c.get("user").companyId) }));
  authed.post("/lead-sources", async (c) => c.json({ source: createSource(deps.db, c.get("user"), await readJson(c)) }, 201));
  authed.patch("/lead-sources/:id", async (c) => c.json({ source: updateSource(deps.db, c.get("user"), c.req.param("id"), await readJson(c)) }));

  // Full HCP-style create form (office, or anyone with "See and edit the customer list").
  authed.post("/customers", async (c) => c.json({ customer: createCustomer(deps, c.get("user"), await readJson(c)) }, 201));

  authed.patch("/customers/:id", async (c) => {
    const user = c.get("user");
    // "See and edit the customer list" switch (on for office by default, off for installers).
    assertUserPermission(user, deps.db, "edit_customers");
    const body = await readJson(c);
    const customer = one<{ id: string; phone: string | null }>(deps.db, `SELECT id, phone FROM customers WHERE id = ? AND company_id = ?`, c.req.param("id"), user.companyId);
    if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
    if (body.smsOptedOut !== undefined && !body.smsOptedOut) {
      const effectivePhone = typeof body.phone === "string" || body.phone === null ? (body.phone ? normalizePhone(body.phone) : null) : customer.phone;
      if (phoneOptedOut(deps.db, user.companyId, effectivePhone)) throw new ApiError(409, "SMS_OPTED_OUT", SMS_LOG_BLOCK);
    }
    if (body.phoneType !== undefined) {
      const phoneType = ["mobile", "landline", "other"].includes(String(body.phoneType)) ? String(body.phoneType) : "mobile";
      run(deps.db, `UPDATE customers SET phone_type = ? WHERE id = ? AND company_id = ?`, phoneType, c.req.param("id"), user.companyId);
    }
    if (body.smsOptedOut !== undefined) run(deps.db, `UPDATE customers SET sms_opted_out = ? WHERE id = ? AND company_id = ?`, body.smsOptedOut ? 1 : 0, c.req.param("id"), user.companyId);
    if (body.doNotCall !== undefined) run(deps.db, `UPDATE customers SET do_not_call = ? WHERE id = ? AND company_id = ?`, body.doNotCall ? 1 : 0, c.req.param("id"), user.companyId);
    applyConsentCapture(deps.db, user.companyId, parseConsentFields(body), {
      source: "office_customer_edit",
      actorId: user.id,
      customerId: c.req.param("id"),
      phone: typeof body.phone === "string" ? body.phone : null,
      email: typeof body.email === "string" ? body.email : null,
    }, deps.now().toISOString());
    const text = (key: string, max: number) => {
      const value = body[key];
      if (value === undefined) return undefined;
      if (value !== null && typeof value !== "string") throw new ApiError(400, "BAD_INPUT", `${key} must be text.`);
      const trimmed = (value ?? "").trim();
      if (trimmed.length > max) throw new ApiError(400, "TOO_LONG", `${key} is too long.`);
      return trimmed;
    };
    const fields: [string, string | null | undefined][] = [];
    const first = text("firstName", 80);
    if (first !== undefined) {
      if (!first) throw new ApiError(400, "NAME_REQUIRED", "First name is required.");
      fields.push(["first_name", first]);
    }
    const last = text("lastName", 80);
    if (last !== undefined) fields.push(["last_name", last]);
    const email = text("email", 200);
    if (email !== undefined) {
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "BAD_EMAIL", "That email doesn't look right.");
      fields.push(["email", email || null]);
    }
    const phone = text("phone", 40);
    if (phone !== undefined) {
      const normalized = phone ? normalizePhone(phone) : null;
      if (phone && !normalized) throw new ApiError(400, "BAD_PHONE", "That phone number doesn't look right.");
      fields.push(["phone", normalized]);
    }
    for (const [key, column, max] of [["address1", "address1", 200], ["city", "city", 80], ["state", "state", 40], ["postalCode", "postal_code", 20]] as const) {
      const value = text(key, max);
      if (value !== undefined) fields.push([column, value || null]);
    }
    if (fields.length) {
      run(deps.db, `UPDATE customers SET ${fields.map(([column]) => `${column} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND company_id = ?`, ...fields.map(([, value]) => value ?? null), new Date().toISOString(), c.req.param("id"), user.companyId);
    }
    // HCP-style profile fields (company, type, alt phone, tags, lead source, referred by, notes, do not service, email preference).
    const extraKeys = ["companyName", "customerType", "altPhone", "tags", "leadSource", "referredBy", "notes", "doNotService", "emailOptedOut"];
    const extras = Object.fromEntries(Object.entries(body).filter(([key]) => extraKeys.includes(key)));
    if (Object.keys(extras).length) updateCustomerColumns(deps.db, user, c.req.param("id"), extras);
    const sms = one<{ sms_opted_out: number }>(deps.db, `SELECT sms_opted_out FROM customers WHERE id = ? AND company_id = ?`, c.req.param("id"), user.companyId);
    return c.json({ ok: true, smsOptedOut: sms?.sms_opted_out === 1 });
  });

  // Edit + delete everywhere: deletes go to "Recently deleted" (restorable), see services/trash.ts for the rules.
  authed.get("/delete-preview/:kind/:id", (c) => c.json({ preview: previewDelete(deps.db, c.get("user"), c.req.param("kind") as TrashKind, c.req.param("id")) }));
  const trashRoute = (path: string, kind: TrashKind) => authed.delete(path, (c) => c.json(trashRecord(deps.db, c.get("user"), kind, c.req.param("id") as string)));
  trashRoute("/customers/:id", "customer");
  trashRoute("/estimates/:id", "estimate");
  trashRoute("/jobs/:id", "job");
  trashRoute("/invoices/:id", "invoice");
  trashRoute("/leads/:id", "lead");
  trashRoute("/events/:id", "event");
  trashRoute("/price-book/items/:id", "price_book_item");
  trashRoute("/notes/:id", "note");
  trashRoute("/photos/:id", "photo");
  trashRoute("/time/shifts/:id", "time_shift");
  trashRoute("/lead-sources/:id", "lead_source");
  authed.get("/trash", (c) => {
    requireDispatch(c.get("user")); // Dec 10 2026: Recently deleted is office-only. Undo right after a delete still uses POST /trash/:id/restore.
    return c.json({ items: listTrash(deps.db, c.get("user")) });
  });
  authed.post("/trash/:id/restore", (c) => c.json(restoreTrash(deps.db, c.get("user"), c.req.param("id"))));
  authed.delete("/trash/:id", (c) => c.json(purgeTrash(deps.db, c.get("user"), c.req.param("id"))));
  authed.patch("/notes/:id", async (c) => c.json({ note: editNote(deps.db, c.get("user"), c.req.param("id"), await readJson(c)) }));
  authed.patch("/invoices/:id", async (c) => {
    const invoice = editInvoice(deps.db, c.get("user"), c.req.param("id"), await readJson(c));
    return c.json({ invoice: { ...invoice, payUrl: payLink(deps, invoice.publicToken) } });
  });

  authed.patch("/settings/company", async (c) => {
    const user = c.get("user");
    const body = await readJson(c);
    const company = updateCompany(deps.db, user, body);
    if (body.ghlDirectSend) await startTrialWhenTextingEnabled(deps, user.companyId, user.id);
    return c.json({ company });
  });

  authed.get("/settings/notifications", (c) => c.json({ notifications: listNotifications(deps.db, c.get("user").companyId) }));

  authed.patch("/settings/notifications/:key/:channel", async (c) =>
    c.json({ notification: updateNotification(deps.db, c.get("user"), c.req.param("key"), c.req.param("channel"), await readJson(c)) }),
  );

  authed.get("/outbox", (c) => c.json({ messages: listOutbox(deps.db, c.get("user")) }));

  // Multi-visit jobs (HCP gap 3). Visit 1 is the job's own time; these are the extra ones.
  authed.get("/jobs/:id/visits", (c) => c.json(listVisits(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/visits", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    return c.json(addVisit(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201);
  });
  authed.patch("/jobs/:id/visits/:visitId", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    return c.json(updateVisit(deps, c.get("user"), c.req.param("id"), c.req.param("visitId"), await readJson(c)));
  });
  authed.delete("/jobs/:id/visits/:visitId", (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    return c.json(deleteVisit(deps, c.get("user"), c.req.param("id"), c.req.param("visitId")));
  });

  // Team push alerts: register the phone, read my alerts.
  authed.post("/push/register", async (c) => c.json(registerPushToken(deps, c.get("user"), await readJson(c))));
  authed.post("/push/unregister", async (c) => c.json(unregisterPushToken(deps, c.get("user"), await readJson(c))));
  authed.get("/alerts", (c) => c.json(myAlerts(deps.db, c.get("user"))));
  authed.post("/alerts/read", (c) => c.json(markAlertsRead(deps, c.get("user"))));
  authed.get("/push/settings", (c) => c.json(pushSettings(deps.db, c.get("user"))));
  authed.patch("/push/settings", async (c) => c.json(savePushSettings(deps, c.get("user"), await readJson(c))));
  authed.post("/push/device", async (c) => c.json(setDevicePush(deps, c.get("user"), await readJson(c))));
  authed.post("/push/test", async (c) => c.json(await sendTestPush(deps, c.get("user"))));

  // Estimate follow-ups and invoice reminders wait here for the office to approve (never auto-sent).
  authed.get("/approval-drafts", (c) => c.json(listApprovalDrafts(deps.db, c.get("user"), c.req.query("status") || "pending")));
  authed.get("/approval-drafts/settings", (c) => c.json({ settings: draftSettings(deps.db, c.get("user")) }));
  authed.patch("/approval-drafts/settings", async (c) => c.json({ settings: updateDraftSettings(deps.db, c.get("user"), await readJson(c), deps.now()) }));
  authed.post("/approval-drafts/:id/approve", async (c) => c.json(await approveDraft(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/approval-drafts/:id/skip", (c) => c.json(skipDraft(deps, c.get("user"), c.req.param("id"))));

  authed.get("/dispatch/route", async (c) => c.json(await previewDispatchRoute(deps, c.get("user"), { date: c.req.query("date") ?? undefined, userId: c.req.query("userId") ?? undefined })));
  authed.post("/dispatch/route/apply", async (c) => c.json(await applyDispatchRoute(deps, c.get("user"), await readJson(c))));

  authed.get("/jobs/:id/tracking", (c) => c.json(trackingStatus(deps, c.get("user"), "job", c.req.param("id"))));
  authed.post("/jobs/:id/tracking/start", async (c) => c.json(startTracking(deps, c.get("user"), "job", c.req.param("id"), await readJson(c))));
  authed.post("/jobs/:id/tracking/location", async (c) => c.json(updateTracking(deps, c.get("user"), "job", c.req.param("id"), await readJson(c))));
  authed.post("/jobs/:id/tracking/status", async (c) => {
    const body = await readJson(c);
    return c.json(setTrackingStatus(deps, c.get("user"), "job", c.req.param("id"), String(body.status ?? "") as TrackStatus));
  });
  authed.get("/estimates/:id/tracking", (c) => c.json(trackingStatus(deps, c.get("user"), "estimate", c.req.param("id"))));
  authed.post("/estimates/:id/tracking/start", async (c) => c.json(startTracking(deps, c.get("user"), "estimate", c.req.param("id"), await readJson(c))));
  authed.post("/estimates/:id/tracking/location", async (c) => c.json(updateTracking(deps, c.get("user"), "estimate", c.req.param("id"), await readJson(c))));
  authed.post("/estimates/:id/tracking/status", async (c) => {
    const body = await readJson(c);
    return c.json(setTrackingStatus(deps, c.get("user"), "estimate", c.req.param("id"), String(body.status ?? "") as TrackStatus));
  });
  authed.get("/estimates/unopened", (c) => c.json(unopenedQueue(deps, c.get("user"))));
  authed.get("/settings/unopened-estimates", (c) => c.json({ settings: unopenedSettings(deps.db, c.get("user").companyId) }));
  authed.patch("/settings/unopened-estimates", async (c) => c.json({ settings: updateUnopenedSettings(deps.db, c.get("user"), await readJson(c)) }));
  authed.post("/estimates/:id/unopened-follow-up", async (c) => c.json(await sendUnopenedFollowUp(deps, c.get("user"), c.req.param("id"))));

  authed.get("/calendar", (c) => c.json(calendarPayload(deps.db, c.get("user"), deps.now())));

  authed.patch("/calendar/settings", async (c) => c.json({ settings: updateCalendarSettings(deps.db, c.get("user"), await readJson(c)) }));

  authed.post("/calendar/move", async (c) => {
    // Reassigning or rescheduling is editing the job/estimate: same "Add and edit jobs" switch as PATCH /jobs/:id.
    if (canDispatch(c.get("user").role)) assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    return c.json(moveCalendarItem(deps.db, c.get("user"), await readJson(c)));
  });

  authed.post("/events", async (c) => c.json({ event: createEvent(deps, c.get("user"), await readJson(c)) }, 201));

  authed.patch("/events/:id", async (c) => c.json({ event: updateEvent(deps.db, c.get("user"), c.req.param("id"), await readJson(c)) }));

  authed.get("/estimates", (c) => {
    const q = normalizeSearch(c.req.query("q"));
    const paged = pageOf(listEstimates(deps.db, c.get("user"), { q }), pageParams(c.req.query("limit"), c.req.query("offset")));
    return c.json(paged.page ? { estimates: paged.items, query: q || null, page: paged.page } : { estimates: paged.items, query: q || null });
  });

  authed.post("/estimates", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    return c.json({ estimate: createEstimate(deps, c.get("user"), await readJson(c)) }, 201);
  });

  // AI Floor / Job Visualizer. Photos stay on this company. Tests and DEMO_MODE use the local mock preview.
  authed.get("/settings/visualizer", (c) => c.json(visualizerSettings(deps.db, c.get("user"), publicWebUrl(deps))));
  authed.patch("/settings/visualizer", async (c) => c.json(updateVisualizerSettings(deps, c.get("user"), await readJson(c))));
  authed.get("/leads/:id/visualizer-design", (c) => c.json(leadVisualizerDesign(deps.db, c.get("user"), c.req.param("id"))));
  authed.get("/leads/:id/visualizer-design/preview", (c) => {
    const image = readLeadVisualizerPreview(deps.db, c.get("user"), c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(image.path)), 200, { "Content-Type": image.contentType, "Cache-Control": "private, max-age=3600" });
  });

  authed.get("/visualizer/swatches", (c) => c.json(listFloorSwatches(deps.db, c.get("user"), c.req.query("archived") === "1")));
  authed.post("/visualizer/swatches", async (c) => c.json(createFloorSwatch(deps, c.get("user"), await readJson(c)), 201));
  authed.patch("/visualizer/swatches/:id", async (c) => c.json(updateFloorSwatch(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/visualizer/generate", async (c) => c.json(await generateFloorPreview(deps, c.get("user"), await readJson(c)), 201));
  authed.post("/visualizer/segment-floor", async (c) => c.json(await segmentFloorPhoto(await readJson(c))));
  authed.get("/visualizer/:id", (c) => c.json(getVisualization(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/visualizer/:id/attach", async (c) => c.json(attachVisualization(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/visualizer/:id/detach", (c) => c.json(detachVisualization(deps, c.get("user"), c.req.param("id"))));
  authed.get("/estimates/:id/visualizations", (c) => c.json(listVisualizations(deps.db, c.get("user"), { estimateId: c.req.param("id") })));
  authed.get("/leads/:id/visualizations", (c) => c.json(listVisualizations(deps.db, c.get("user"), { leadId: c.req.param("id") })));
  authed.get("/jobs/:id/visualizations", (c) => c.json(listVisualizations(deps.db, c.get("user"), { jobId: c.req.param("id") })));

  // Estimate photos (site / measurement / issue) and the office's issue list. Nothing here texts or emails anyone.
  authed.get("/estimates/:id/photos", (c) => c.json({ photos: listEstimatePhotos(deps.db, c.get("user"), c.req.param("id")) }));
  authed.post("/estimates/:id/photos", async (c) => c.json({ photo: saveEstimatePhoto(deps, c.get("user"), c.req.param("id"), await readJson(c)) }, 201));
  authed.get("/estimate-photos/:id/content", (c) => {
    const photo = readEstimatePhoto(deps.db, c.get("user"), c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(photo.path)), 200, { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=3600" });
  });
  authed.get("/photo-issues", (c) => c.json(listPhotoIssues(deps.db, c.get("user"))));
  // Photo issues v2 (Dec 9 2026)
  authed.get("/photo-issue-records", (c) => c.json(listPhotoIssueRecords(deps, c.get("user"), c.req.query("status") ?? null)));
  authed.post("/photo-issue-records", async (c) => c.json(createPhotoIssue(deps, c.get("user"), await readJson(c)), 201));
  authed.get("/photo-issue-records/:id", (c) => c.json(getPhotoIssue(deps, c.get("user"), c.req.param("id"))));
  authed.post("/photo-issue-records/:id/resolve", async (c) => c.json(resolvePhotoIssueRecord(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  // Esri tiles for satellite measuring. Leaflet and the phone load images without an Authorization header,
  // so tiles use a short-lived signed media link; old app builds temporarily still use ?access_token=. The ArcGIS token never leaves the API.
  app.get("/maps/esri/:layer/:z/:y/:x", async (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    if (!esriImageryAllowed() || !satelliteMeasureOn()) return c.json({ error: { code: "ESRI_OFF", message: "Satellite imagery isn't available on this server." } }, 404);
    const layer = c.req.param("layer") === "labels" ? "labels" : c.req.param("layer") === "tile" || c.req.param("layer") === "imagery" ? "imagery" : null;
    if (!layer) return c.json({ error: { code: "NOT_FOUND", message: "Unknown imagery layer." } }, 404);
    const z = parseTileCoord(c.req.param("z"), 21);
    const y = parseTileCoord(c.req.param("y"), 2 ** 21);
    const x = parseTileCoord(c.req.param("x"), 2 ** 21);
    if (z === null || y === null || x === null) return c.json({ error: { code: "BAD_TILE", message: "Bad tile coordinates." } }, 400);
    const tile = await fetchEsriTile(layer, z, y, x);
    if (!tile) return c.json({ error: { code: "TILE_MISS", message: "That imagery tile didn't load." } }, 502);
    return c.body(new Uint8Array(tile.bytes), 200, { "Content-Type": tile.contentType, "Cache-Control": "private, max-age=86400" });
  });

  app.get("/photo-issue-images/:id/content", (c) => {
    const user = mediaUser(c);
    if (!user) return c.json({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }, 401);
    const image = readPhotoIssueImage(deps.db, user, c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(image.path)), 200, { "Content-Type": image.contentType, "Cache-Control": "private, max-age=3600" });
  });
  authed.post("/photo-issues/:kind/:id/resolve", (c) => {
    const kind = c.req.param("kind");
    if (kind !== "job" && kind !== "estimate") throw new ApiError(404, "NOT_FOUND", "Issue not found.");
    return c.json(resolvePhotoIssue(deps, c.get("user"), kind, c.req.param("id")));
  });

  // "Draft with AI": a proposal only (nothing saved or sent), then a save that creates an unsent estimate from the reviewed lines.
  authed.post("/estimates/ai-draft", async (c) => c.json({ proposal: await draftEstimateProposal(deps, c.get("user"), (await readJson(c)) as Parameters<typeof draftEstimateProposal>[2]) }));
  authed.post("/estimates/ai-draft/save", async (c) => c.json(saveEstimateProposal(deps, c.get("user"), (await readJson(c)) as Parameters<typeof saveEstimateProposal>[2]), 201));

  // Walk & Talk: record or paste a walkthrough, match this company's price book, then populate after review.
  authed.get("/estimates/walk-and-talk", (c) => {
    assertCanWalkAndTalk(deps, c.get("user"));
    return c.json({ audio: walkAndTalkAudioStatus(), canUse: true });
  });
  authed.post("/estimates/walk-and-talk/parse", async (c) => c.json({ proposal: await parseWalkAndTalk(deps, c.get("user"), await readJson(c)) }));
  authed.post("/estimates/walk-and-talk/audio", async (c) => c.json({ proposal: await parseWalkAndTalk(deps, c.get("user"), await readWalkAndTalkAudio(c)) }));
  authed.post("/estimates/walk-and-talk/apply", async (c) => c.json(await applyWalkAndTalk(deps, c.get("user"), await readJson(c))));

  authed.get("/estimates/:id", (c) => {
    const estimate = getEstimate(deps.db, c.get("user"), c.req.param("id"));
    // Route-based scheduling note (Phase 2, staff-only screen; never on customer pages).
    const route = aiFeaturesAvailable() ? parseRouteNote(one<{ route_note: string | null }>(deps.db, `SELECT route_note FROM estimates WHERE id = ? AND company_id = ?`, c.req.param("id"), c.get("user").companyId)?.route_note) : null;
    return c.json({ estimate: { ...estimate, route, routePlanning: aiFeaturesAvailable() && canDispatch(c.get("user").role) } });
  });

  authed.patch("/estimates/:id", async (c) => {
    assertUserPermission(c.get("user"), deps.db, "add_edit_jobs");
    const body = await readJson(c);
    if (ESTIMATE_PRICE_FIELDS.some((key) => body[key] !== undefined)) assertUserPermission(c.get("user"), deps.db, "see_prices");
    // Dropping a card into "Won Job" runs the same action as the "Mark as won job" buttons.
    if (body.pipelineStage === WON_STAGE) {
      await pausePipelineMove();
      const { pipelineStage: _stage, ...rest } = body;
      const won = markEstimateWon(deps, c.get("user"), c.req.param("id"));
      const estimate = Object.keys(rest).length ? updateEstimate(deps.db, c.get("user"), c.req.param("id"), rest) : won.estimate;
      return c.json({ ...won, estimate });
    }
    if (typeof body.pipelineStage === "string") {
      assertPipelineStage("estimates", body.pipelineStage);
      await pausePipelineMove();
    }
    return c.json({ estimate: updateEstimate(deps.db, c.get("user"), c.req.param("id"), body) });
  });

  authed.post("/estimates/:id/won", (c) => c.json(markEstimateWon(deps, c.get("user"), c.req.param("id"))));
  authed.post("/estimates/:id/won/undo", (c) => c.json(undoEstimateWon(deps, c.get("user"), c.req.param("id"))));

  authed.get("/estimates/:id/send-preview", (c) => c.json(previewEstimateSend(deps, c.get("user"), c.req.param("id"))));
  // Gap 10: "Show customer" opens the same approval page the customer gets (approve, e-sign, deposit) on the rep's phone.
  authed.get("/estimates/:id/customer-link", async (c) => {
    const estimate = getEstimate(deps.db, c.get("user"), c.req.param("id")) as { publicToken?: string | null };
    if (!estimate.publicToken) throw new ApiError(404, "NO_LINK", "This estimate has no customer link yet.");
    const url = estimateCustomerLink(deps, estimate.publicToken);
    return c.json({ url, qrSvg: await qrSvg(url) });
  });
  // Gaps 10/22: QR for our own customer links (estimate approval or invoice pay page), so the customer can open it on their phone.
  authed.get("/qr", async (c) => {
    const text = c.req.query("u") || "";
    const allowed = [publicWebUrl(deps), deps.publicApiUrl].map((base) => base.replace(/\/$/, "")).filter(Boolean);
    if (!allowed.some((base) => text.startsWith(`${base}/`))) throw new ApiError(400, "BAD_LINK", "QR codes are only made for this app's customer links.");
    return c.json({ svg: await qrSvg(text) });
  });
  // P2 gaps 11, 12, 13, 16, 17.
  authed.get("/estimate-templates", (c) => c.json(listEstimateTemplates(deps.db, c.get("user"))));
  authed.post("/estimates/:id/save-template", async (c) => c.json(saveEstimateTemplate(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.post("/estimates/:id/apply-template", async (c) => c.json(applyEstimateTemplate(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.delete("/estimate-templates/:id", (c) => c.json(deleteEstimateTemplate(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/addon-estimate", async (c) => c.json(createAddonEstimate(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.patch("/photos/:id/customer-visible", async (c) => c.json(setPhotoCustomerVisible(deps.db, c.get("user"), c.req.param("id"), Boolean((await readJson(c)).visible))));
  authed.get("/job-tags", (c) => c.json(companyJobTags(deps.db, c.get("user"))));
  authed.put("/jobs/:id/tags", async (c) => c.json(setJobTags(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/customers/:id/addresses", (c) => c.json(listCustomerAddresses(deps.db, c.get("user"), c.req.param("id"))));
  authed.post("/customers/:id/addresses", async (c) => c.json(addCustomerAddress(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.delete("/customers/:id/addresses/:addressId", (c) => c.json(deleteCustomerAddress(deps.db, c.get("user"), c.req.param("id"), c.req.param("addressId"))));
  authed.post("/jobs/:id/use-address", async (c) => c.json(useAddressOnJob(deps, c.get("user"), c.req.param("id"), await readJson(c))));

  authed.post("/estimates/:id/send", async (c) => c.json(await sendEstimate(deps, c.get("user"), c.req.param("id"), await readJson(c))));

  // Measure from satellite (and AR later): areas saved with the estimate, total applied to a line qty.
  authed.get("/estimates/:id/pin", (c) => c.json(getPin(deps.db, c.get("user"), c.req.param("id"))));
  authed.put("/estimates/:id/pin", async (c) => c.json(savePin(deps.db, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.delete("/estimates/:id/pin", (c) => c.json(clearPin(deps.db, c.get("user"), c.req.param("id"))));
  authed.get("/estimates/:id/measurements", (c) => c.json(listMeasurements(deps.db, c.get("user"), c.req.param("id"))));
  authed.put("/estimates/:id/measurements", async (c) => c.json(saveMeasurements(deps.db, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/estimates/:id/measurements/apply", async (c) => c.json(applyMeasurements(deps.db, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/estimates/:id/measurements/calc", (c) => c.json(estimateMaterialCalc(deps.db, c.get("user"), c.req.param("id"), { includePrimer: c.req.query("includePrimer") === "1", wasteFactorPct: c.req.query("wasteFactorPct"), sqFt: c.req.query("sqFt") })));
  authed.post("/estimates/:id/measurements/calc", async (c) => c.json(estimateMaterialCalc(deps.db, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/estimates/:id/measurements/apply-materials", async (c) => c.json(applyMaterialCalc(deps.db, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/jobs/:id/measurements", (c) => c.json(jobMeasurements(deps.db, c.get("user"), c.req.param("id"))));
  authed.get("/leads/:id/measurements", (c) => c.json(listLeadMeasurements(deps.db, c.get("user"), c.req.param("id"))));
  authed.put("/leads/:id/measurements", async (c) => c.json(saveLeadMeasurements(deps.db, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/measure-shares", async (c) => c.json(createMeasureShare(deps, c.get("user"), await readJson(c)), 201));
  authed.get("/measure-shares", (c) => c.json(listMeasureShares(deps, c.get("user"), { leadId: c.req.query("leadId"), estimateId: c.req.query("estimateId") })));
  authed.get("/jobs/:id/change-orders", (c) => c.json(listChangeOrders(deps, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/change-orders", async (c) => c.json(createChangeOrder(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));
  authed.patch("/change-orders/:id", async (c) => c.json(updateChangeOrder(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/change-orders/:id/send", (c) => c.json(sendChangeOrder(deps, c.get("user"), c.req.param("id"))));
  authed.post("/change-orders/:id/sign", async (c) => c.json(await signChangeOrderInPerson(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/change-orders/:id/document.pdf", async (c) => {
    const file = await changeOrderPdf(deps, c.get("user"), c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(file.path)), 200, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${file.number}.pdf"` });
  });
  authed.get("/settings/measure", (c) => c.json({ settings: companyMeasureSettings(deps.db, c.get("user").companyId) }));
  authed.patch("/settings/measure", async (c) => c.json({ settings: saveCompanyMeasureSettings(deps.db, c.get("user"), await readJson(c)) }));
  authed.get("/maps/esri/config", (c) => c.json({ allowed: esriImageryAllowed() && satelliteMeasureOn(), attribution: "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community" }));
  authed.post("/estimates/:id/copy", (c) => c.json(copyEstimateToJob(deps, c.get("user"), c.req.param("id"))));

  authed.get("/price-book", (c) => {
    // Prices are behind "Take payments and see prices" (on by default for everyone).
    assertUserPermission(c.get("user"), deps.db, "see_prices");
    return c.json(listPriceBook(deps.db, c.get("user"), c.req.query("archived") === "1"));
  });

  authed.post("/price-book/items", async (c) => c.json({ item: createPriceBookItem(deps.db, c.get("user"), await readJson(c)) }, 201));

  authed.patch("/price-book/items/:id", async (c) => c.json({ item: updatePriceBookItem(deps.db, c.get("user"), c.req.param("id"), await readJson(c)) }));

  authed.post("/price-book/reorder", async (c) => c.json(reorderPriceBook(deps.db, c.get("user"), await readJson(c))));

  authed.get("/price-book/sample.csv", (c) => {
    requireDispatch(c.get("user"));
    return c.body(SAMPLE_PRICE_BOOK_CSV, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=\"sample-price-book.csv\"" });
  });

  authed.get("/price-book/export.csv", (c) =>
    c.body(exportPriceBookCsv(deps.db, c.get("user")), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=\"price-book.csv\"" }),
  );

  authed.post("/price-book/bulk", async (c) => c.json(bulkPriceBook(deps.db, c.get("user"), await readJson(c))));

  authed.post("/price-book/import", async (c) => c.json(importPriceBook(deps.db, c.get("user"), await readJson(c))));

  authed.get("/invoices", (c) => c.json(listInvoices(deps.db, c.get("user"))));

  // The customer pay page link (card / bank with the company's fees) rides along so the phone can open it.
  const withPayUrl = <T extends { publicToken: string } | null>(invoice: T) => (invoice ? { ...invoice, payUrl: payLink(deps, invoice.publicToken), pdfUrl: invoicePdfLink(deps, invoice.publicToken) } : invoice);
  authed.get("/invoices/:id", (c) => c.json({ invoice: withPayUrl(getInvoice(deps.db, c.get("user"), c.req.param("id"))) }));
  authed.get("/invoices/:id/document.pdf", (c) => {
    const { bytes, filename } = renderInvoicePdfForUser(deps, c.get("user"), c.req.param("id"));
    return c.body(Buffer.from(bytes), 200, { "content-type": "application/pdf", "content-disposition": `inline; filename="${filename}"` });
  });

  authed.get("/invoices/:id/send-preview", (c) => c.json(previewInvoiceSend(deps, c.get("user"), c.req.param("id"))));
  authed.post("/invoices/:id/send", async (c) => c.json(await sendInvoice(deps, c.get("user"), c.req.param("id"), await readJson(c))));

  authed.post("/invoices/:id/payments", async (c) => {
    const user = c.get("user");
    const recorded = recordInvoicePayment(deps, user, c.req.param("id"), await readJson(c));
    return c.json({ invoice: withPayUrl(recorded.invoice), payment: recorded.invoice.payments.find((item) => item.id === recorded.paymentId) ?? { id: recorded.paymentId }, receipt: previewPaymentReceipt(deps, user, recorded.paymentId) }, 201);
  });

  authed.post("/estimates/:id/payments", async (c) => {
    const user = c.get("user");
    const recorded = recordDepositPayment(deps, user, c.req.param("id"), await readJson(c));
    return c.json({ estimate: recorded.estimate, paymentId: recorded.paymentId, receipt: previewPaymentReceipt(deps, user, recorded.paymentId) }, 201);
  });

  authed.get("/payments/:id/receipt", (c) => c.json({ receipt: previewPaymentReceipt(deps, c.get("user"), c.req.param("id")) }));
  authed.post("/payments/:id/receipt", async (c) => c.json(await sendPaymentReceipt(deps, c.get("user"), c.req.param("id"), await readJson(c))));

  authed.get("/jobs/:id/invoice", (c) => {
    const result = invoiceForJob(deps.db, c.get("user"), c.req.param("id"));
    return c.json({ ...result, invoice: withPayUrl(result.invoice) });
  });

  authed.get("/jobs/:id/balance-link", (c) => c.json(previewJobBalanceLink(deps, c.get("user"), c.req.param("id"))));
  authed.post("/jobs/:id/balance-link/send", async (c) => c.json(await sendJobBalanceLink(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/jobs/:id/invoice", (c) => c.json({ invoice: withPayUrl(createInvoiceForJob(deps, c.get("user"), c.req.param("id"))) }, 201));

  authed.get("/settings/payments", (c) => {
    requireDispatch(c.get("user")); // office only (was readable by any signed-in user)
    return c.json({ settings: presentPaymentSettings(deps.db, c.get("user")) });
  });

  authed.patch("/settings/payments", async (c) => c.json({ settings: updatePaymentSettings(deps, c.get("user"), await readJson(c)) }));

  authed.post("/settings/payments/connect-existing", async (c) => c.json(await startConnectExisting(deps, c.get("user"))));
  authed.post("/settings/payments/connect-existing/complete", async (c) => c.json(await completeConnectExisting(deps, c.get("user"), await readJson(c))));
  authed.post("/settings/payments/connect", async (c) => c.json(await connectPayments(deps, c.get("user"))));

  authed.post("/settings/payments/refresh", async (c) => c.json({ settings: await refreshPaymentAccount(deps, c.get("user")) }));

  authed.get("/team", (c) => {
    requireDispatch(c.get("user")); // names, emails, phones and permissions: office only (was readable by any signed-in user)
    return c.json({ members: listTeam(deps.db, c.get("user")) });
  });

  authed.patch("/team/:id", async (c) => c.json({ member: updateMemberAccess(deps.db, c.get("user"), c.req.param("id"), await readJson(c)) }));

  // GB-7 AI rep (demo / Phase 2 only) and Ask.
  authed.get("/ai/rep", (c) => c.json(aiRepOverview(deps, c.get("user"))));

  authed.patch("/ai/rep/settings", async (c) => c.json(updateAiSettings(deps, c.get("user"), await readJson(c))));

  authed.post("/ai/simulate-lead", async (c) => {
    const user = c.get("user");
    const body = await readJson(c);
    return c.json({ conversation: await simulateNewLead(deps, user, body, (input) => ingestLead(deps, user.companyId, input as Parameters<typeof ingestLead>[2], "webhook")) }, 201);
  });

  authed.get("/ai/conversations/:id", (c) => c.json({ conversation: getConversation(deps, c.get("user"), c.req.param("id")) }));

  authed.post("/ai/conversations/:id/takeover", (c) => c.json({ conversation: takeOver(deps, c.get("user"), c.req.param("id")) }));

  authed.post("/ai/conversations/:id/release", (c) => c.json({ conversation: releaseToAi(deps, c.get("user"), c.req.param("id")) }));

  authed.post("/ai/conversations/:id/reply", async (c) => c.json({ conversation: await staffReply(deps, c.get("user"), c.req.param("id"), String((await readJson(c)).body ?? "")) }));

  authed.post("/ai/conversations/:id/drafts/:messageId", async (c) => c.json({ conversation: await reviewDraft(deps, c.get("user"), c.req.param("id"), c.req.param("messageId"), await readJson(c)) }));
  authed.get("/ai/routing/suggest", (c) => {
    const settings = loadAiSettings(deps.db, c.get("user").companyId);
    return c.json(routeSuggestions(deps, c.get("user"), { estimateId: c.req.query("estimateId") ?? undefined, q: c.req.query("q") ?? undefined }, settings.booking, settings.estimatorUserId));
  });
  authed.get("/ai/routing/day", (c) => c.json(routeDay(deps, c.get("user"), { userId: c.req.query("userId") ?? undefined, date: c.req.query("date") ?? undefined, estimateId: c.req.query("estimateId") ?? undefined })));
  authed.post("/ai/routing/book/:estimateId", async (c) => c.json(routeBook(deps, c.get("user"), c.req.param("estimateId"), await readJson(c), loadAiSettings(deps.db, c.get("user").companyId).booking.slotMinutes)));
  authed.post("/ai/holds/:estimateId/:action", async (c) => c.json(await resolveHold(deps, c.get("user"), c.req.param("estimateId"), c.req.param("action"), await readJson(c))));
  authed.post("/ai/conversations/:id/simulate", async (c) => c.json({ conversation: await simulateLeadReply(deps, c.get("user"), c.req.param("id"), String((await readJson(c)).body ?? "")) }));

  authed.get("/ask", (c) => c.json({ available: askMode() !== "off", mode: askMode(), suggestions: askSuggestions(deps.db, c.get("user")), provider: aiProviderStatus(), ai: { ...assistStatus(deps.db, c.get("user"), deps.now()), canDraft: canDraftEstimate(deps, c.get("user")) } }));
  // Saves an Ask estimate draft (unsent) in the signed-in user's company. Rate-limited by the daily Ask cap.
  authed.post("/ask/estimate-draft", async (c) => {
    const body = await readJson(c);
    return c.json(await saveEstimateDraft(deps, c.get("user"), typeof body.notes === "string" ? body.notes : ""), 201);
  });

  authed.post("/ask", async (c) => {
    const body = await readJson(c);
    return c.json(await ask(deps, c.get("user"), typeof body.question === "string" ? body.question : "", typeof body.page === "string" ? body.page : null));
  });
  // Feedback from any signed-in role; only the owner (own company) or SPL admin can read it. No outbound.
  authed.post("/feedback", async (c) => c.json(createFeedback(deps, c.get("user"), await readJson(c)), 201));
  authed.get("/feedback", (c) => c.json(listFeedback(deps.db, c.get("user"), { scope: c.req.query("scope"), status: c.req.query("status") })));
  authed.patch("/feedback/:id", async (c) => c.json(updateFeedback(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.get("/feedback/:id/screenshot", (c) => {
    const shot = feedbackScreenshotForUser(deps.db, c.get("user"), c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(shot.path)), 200, { "Content-Type": shot.contentType, "Cache-Control": "private, no-store" });
  });
  // SPL admin poll (Dec 9 2026): all feedback, oldest first, after ?since=. Service token (Fly secret), not a user login.
  app.get("/admin/feedback", (c) => {
    checkAdminFeedbackToken({ authorization: c.req.header("authorization"), key: c.req.header("x-feedback-key") });
    return c.json(adminListFeedback(deps.db, c.req.query("since") ?? null, Number(c.req.query("limit") ?? 200) || 200));
  });
  app.get("/admin/feedback/:id/screenshot", (c) => {
    checkAdminFeedbackToken({ authorization: c.req.header("authorization"), key: c.req.header("x-feedback-key") });
    const shot = adminFeedbackScreenshot(deps.db, c.req.param("id"));
    return c.body(new Uint8Array(readFileSync(shot.path)), 200, { "Content-Type": shot.contentType, "Cache-Control": "private, no-store" });
  });

  // GB-9 time clock. Anyone clocks their own time; managers (owner/dispatcher) approve and edit; pay rates are owner-only.
  authed.get("/time/clock", (c) => c.json(clockStatus(deps, c.get("user"))));
  authed.post("/time/clock-in", async (c) => c.json(clockIn(deps, c.get("user"), await readJson(c))));
  authed.post("/time/clock-out", async (c) => c.json(clockOut(deps, c.get("user"), await readJson(c))));
  authed.post("/time/break/start", (c) => c.json(startBreak(deps, c.get("user"))));
  authed.post("/time/break/end", (c) => c.json(endBreak(deps, c.get("user"))));
  authed.get("/time/timesheet", (c) => c.json(timesheet(deps, c.get("user"), { week: c.req.query("week") ?? null, userId: c.req.query("userId") ?? null })));
  authed.post("/time/approve", async (c) => c.json(approveShifts(deps, c.get("user"), await readJson(c))));
  authed.post("/time/shifts", async (c) => c.json(managerAddShift(deps, c.get("user"), await readJson(c)), 201));
  authed.patch("/time/shifts/:id", async (c) => c.json(managerEditShift(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.post("/time/shifts/:id/unapprove", (c) => c.json(unapproveShift(deps, c.get("user"), c.req.param("id"))));
  authed.get("/time/shifts/:id/history", (c) => c.json(shiftHistory(deps, c.get("user"), c.req.param("id"))));
  authed.get("/time/requests", (c) => c.json(listEditRequests(deps, c.get("user"), { status: c.req.query("status") ?? null, from: null })));
  authed.post("/time/requests", async (c) => c.json(requestEdit(deps, c.get("user"), await readJson(c)), 201));
  authed.post("/time/requests/:id/review", async (c) => c.json(reviewEditRequest(deps, c.get("user"), c.req.param("id"), await readJson(c))));
  authed.patch("/time/pay/:userId", async (c) => c.json(setMemberPay(deps, c.get("user"), c.req.param("userId"), await readJson(c))));

  // GB-9 reporting. Office only; dollar amounts only for see_margins.
  // HCP-style Home and global search (office Home; search is scoped per role inside globalSearch).
  authed.get("/home", (c) => c.json(homeSummary(deps, c.get("user"))));
  authed.get("/search", (c) => c.json(globalSearch(deps, c.get("user"), c.req.query("q"))));
  authed.get("/reports", (c) => c.json(reports(deps, c.get("user"), c.req.query("period") ?? null)));

  // GB-8 profit, expenses, accounting connectors. Owner/admin only except logging your own expense.
  authed.get("/profit", (c) => c.json(profitReport(deps, c.get("user"), c.req.query("period") ?? null)));

  authed.get("/jobs/:id/profit", (c) => c.json(jobProfit(deps, c.get("user"), c.req.param("id"))));

  authed.post("/jobs/:id/costs", async (c) => c.json(addJobCost(deps, c.get("user"), c.req.param("id"), await readJson(c)), 201));

  authed.post("/jobs/:id/costs/from-estimate", (c) => c.json(importEstimateMaterials(deps, c.get("user"), c.req.param("id"))));

  authed.delete("/jobs/:id/costs/:costId", (c) => c.json(deleteJobCost(deps, c.get("user"), c.req.param("id"), c.req.param("costId"))));

  authed.get("/expenses", (c) =>
    c.json(listExpenses(deps, c.get("user"), { from: c.req.query("from") ?? null, to: c.req.query("to") ?? null, jobId: c.req.query("jobId") ?? null, category: c.req.query("category") ?? null })),
  );

  authed.post("/expenses", async (c) => c.json({ expense: createExpense(deps, c.get("user"), await readJson(c)) }, 201));

  authed.patch("/expenses/:id", async (c) => c.json({ expense: updateExpense(deps, c.get("user"), c.req.param("id"), await readJson(c)) }));

  authed.delete("/expenses/:id", (c) => c.json(trashRecord(deps.db, c.get("user"), "expense", c.req.param("id"))));

  authed.get("/accounting", (c) => c.json(listAccounting(deps, c.get("user"))));

  authed.get("/accounting/export.csv", (c) => {
    const file = exportCsv(deps, c.get("user"), { period: c.req.query("period"), type: c.req.query("type"), format: c.req.query("format") });
    return c.body(file.body, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file.filename}"`, "Cache-Control": "no-store" });
  });

  authed.post("/accounting/:provider/connect", (c) => c.json(connectAccounting(deps, c.get("user"), c.req.param("provider"))));

  authed.post("/accounting/:provider/disconnect", (c) => c.json(disconnectAccounting(deps, c.get("user"), c.req.param("provider"))));

  authed.post("/accounting/:provider/sync", async (c) => c.json(await syncAccounting(deps, c.get("user"), c.req.param("provider"))));
  authed.post("/accounting/:provider/retry", async (c) => c.json(await retryAccountingSync(deps, c.get("user"), c.req.param("provider"))));

  registerParityRoutes(authed, deps, readJson);
  registerRound2Routes(authed, deps, readJson);
  registerDealStewardRoutes(authed, deps);
  registerDealStewardPublic(app, deps);

  app.route("/", authed);
  return app;
}

function publicUser(user: SessionUser) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role as Role,
    officeId: user.officeId,
    notes: user.notes,
    crewIds: user.crewIds,
    mustChangePassword: user.mustChangePassword,
  };
}

const loginMisses = new LoginLimiter();
const passwordCheckMisses = new LoginLimiter();

/** Limit password guesses from an already signed-in session (company switching and password changes). */
function passwordAttempt(deps: AppDeps, userId: string, action: "switch" | "change"): () => void {
  const key = action + "|" + userId;
  const now = deps.now().getTime();
  const limit = 10;
  const recent = passwordCheckMisses.recent(key, now);
  if (recent.length >= limit) {
    throw new ApiError(429, "SLOW_DOWN", "Too many password attempts. Wait 15 minutes and try again.");
  }
  return () => passwordCheckMisses.record(key, [...passwordCheckMisses.recent(key, now), now], now, limit);
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  const out = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const tooLong = findOverlong(out, "");
  if (tooLong) throw new ApiError(400, "TOO_LONG", `"${tooLong}" is too long. Keep text fields under ${MAX_TEXT.toLocaleString("en-US")} characters.`);
  return out;
}

/** Ordinary text fields are capped; file/image payload fields (CSV text, receipts, signatures, logos) are not. */
const MAX_TEXT = 20_000;
const LONG_OK = new Set(["signature", "text", "csv", "content", "receipt", "signatureData", "logoDataUrl", "dataBase64", "dataUrl", "data", "image", "photo", "files", "audioBase64", "audio", "transcript", "photoBase64", "previewBase64"]);
function findOverlong(value: unknown, key: string, depth = 0): string | null {
  if (LONG_OK.has(key) || depth > 8) return null;
  if (typeof value === "string") return value.length > MAX_TEXT ? key || "text" : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findOverlong(item, key, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [child, item] of Object.entries(value)) {
      const hit = findOverlong(item, child, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** PATCH /estimates/:id fields that set prices: blocked when "Take payments and see prices" is off. */
const ESTIMATE_PRICE_FIELDS = ["lines", "taxRate", "discount", "discountName", "discountAmount", "discountPercent", "discountCap", "applyCompanyDiscount", "applyDiscountTypeId", "depositAmount", "depositPercent"];
const COST_SCRUB_PATHS = /^\/(estimates|pipeline|leads|calendar|ai|ask|customers|jobs|estimate-requests|invoices)(\/|$)/;
const COST_KEYS = new Set(["unitCost", "unit_cost"]);
/** Removes line unit costs everywhere, and cost/profit/margin from estimate-shaped objects. */
const PRICE_KEYS = new Set(["unitPrice", "unit_price", "monetaryValue", "monetary_value", "subtotal", "tax", "totals", "discountAmount", "discountFlatAmount", "depositAmount", "amount", "price", "balance", "amountDue", "amountPaid"]);
/**
 * Removes prices (lines, estimates, job values, calendar amounts, lead values) and/or customer phone + email
 * for people whose Team-page switches are off. `total` / `value` go only on price-shaped objects, so counts
 * like a checklist's `total` stay.
 */
export function scrubFields(value: unknown, hide: { prices: boolean; contact: boolean }, depth = 0): unknown {
  if (depth > 12) return value;
  if (Array.isArray(value)) return value.map((item) => scrubFields(item, hide, depth + 1));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const priceShaped = "unitPrice" in record || "options" in record || "subtotal" in record || "qty" in record || "monetaryValue" in record;
  const personShaped = "firstName" in record || "customerName" in record || "first_name" in record;
  const leadShaped = "firstName" in record && "status" in record && "value" in record;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (hide.prices && (PRICE_KEYS.has(key) || (key === "total" && priceShaped) || (key === "value" && leadShaped))) continue;
    if (hide.contact && personShaped && (key === "phone" || key === "email")) {
      out[key] = null;
      continue;
    }
    out[key] = scrubFields(item, hide, depth + 1);
  }
  return out;
}

export function scrubCosts(value: unknown, depth = 0): unknown {
  if (depth > 12) return value;
  if (Array.isArray(value)) return value.map((item) => scrubCosts(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const estimateShaped = "options" in record && ("profit" in record || "cost" in record);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (COST_KEYS.has(key)) continue;
    if (estimateShaped && (key === "cost" || key === "profit" || key === "margin")) continue;
    out[key] = scrubCosts(item, depth + 1);
  }
  return out;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

declare module "hono" {
  interface ContextVariableMap {
    user: SessionUser;
  }
}
