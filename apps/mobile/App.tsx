import { Barlow_700Bold } from "@expo-google-fonts/barlow/700Bold";
import { Barlow_800ExtraBold } from "@expo-google-fonts/barlow/800ExtraBold";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, AppState, Linking, Pressable, Share, StyleSheet, View } from "react-native";
import { Text } from "./src/i18n";
import { SystemSafeArea } from "./src/components/SystemSafeArea";
import { PUBLIC_DEMO_SIGNUP_URL, api, clearDeviceData, companyTimeZone, getToken, isDemoSession, isPublicDemoSession, loadSessionMode, rememberLocalDataOwner, onSessionEnded, rememberCompanyTimeZone, setToken } from "./src/api";
import { dateKeyInZone, MOBILE_TAB_LABEL, mobileAccess, quickAddKinds, type MobileAccess, type MobileAccessInput, type MobileTab, type QuickAddKind } from "@serviceprolink/shared";
import { flushQueue, queue } from "./src/offline";
import { AccountScreen } from "./src/screens/Account";
import { AiDraftEstimateScreen } from "./src/screens/AiDraftEstimate";
import { AskScreen } from "./src/screens/Ask";
import { FieldEstimateScreen, FieldEstimatesScreen } from "./src/screens/FieldEstimates";
import { PhotoIssuesScreen } from "./src/screens/PhotoIssues";
import { ChecklistScreen } from "./src/screens/Checklist";
import { CustomerDetailScreen, CustomersScreen } from "./src/screens/Customers";
import { CustomerFormScreen, type CustomerProfile } from "./src/screens/CustomerForm";
import { HomeScreen, type CreateAccess } from "./src/screens/Home";
import { NewPipelineItemScreen } from "./src/screens/NewPipelineItem";
import { SearchScreen } from "./src/screens/Search";
import { QuickAddButton, QuickAddSheet, type SlotPrefill } from "./src/office/QuickAdd";
import { EventSheet } from "./src/office/EventSheet";
import { FeedbackSheet, screenLabel } from "./src/office/FeedbackSheet";
import { EstimateDetailScreen } from "./src/screens/EstimateDetail";
import { EstimatesScreen } from "./src/screens/Estimates";
import { NewEstimateScreen } from "./src/screens/NewEstimate";
import { MoreScreen } from "./src/screens/More";
import { AboutScreen, CaPrivacyScreen, LegalScreen, LicensesScreen } from "./src/screens/Legal";
import type { RowSpec } from "./src/office/ListRows";
import { PipelineScreen } from "./src/screens/Pipeline";
import { JobDetailScreen } from "./src/screens/Detail";
import { JobListScreen } from "./src/screens/Jobs";
import { LoginScreen } from "./src/screens/Login";
import { InboxScreen, NewMessagePicker } from "./src/screens/Inbox";
import { ConversationScreen } from "./src/screens/Conversation";
import { PasswordScreen } from "./src/screens/Password";
import { ScheduleScreen } from "./src/screens/Schedule";
import { DispatchScreen } from "./src/screens/Dispatch";
import { TeamScreen } from "./src/screens/Team";
import { InvoiceScreen, InvoicesScreen } from "./src/screens/Invoices";
import { PriceBookScreen } from "./src/screens/PriceBook";
import { CompanySettingsScreen } from "./src/screens/CompanySettings";
import { MarketingScreen } from "./src/screens/Marketing";
import { FollowUpsScreen } from "./src/screens/FollowUps";
import { TimeClockScreen } from "./src/screens/TimeClock";
import { AlertsScreen } from "./src/screens/Alerts";
import { FeaturesScreen } from "./src/screens/Features";
import { ChecklistEditorScreen } from "./src/screens/ChecklistEditor";
import { TasksScreen } from "./src/screens/Tasks";
import { TeamChatScreen } from "./src/screens/TeamChat";
import { ServicePlansScreen } from "./src/screens/ServicePlans";
import { TeamLocationsScreen } from "./src/screens/TeamLocations";
import { JobFieldsSettingsScreen, LateFeesScreen, LeaderboardScreen, ReportsScreen, TeamScheduleScreen } from "./src/screens/Round2Screens";
import { loadSavedLanguage, setLanguage } from "./src/i18n";
import { biometricEnabled, unlockWithBiometric } from "./src/biometric";
import { setCompanyFeatures, useFeatures } from "./src/features";
import { registerForPush } from "./src/push";
import { onPushReceived, onPushTap, setAppBadge } from "./src/pushNative";
import { colors, fonts, MAX_CONTENT_WIDTH } from "./src/theme";
import { TabIcon } from "./src/TabIcon";

type Tab = MobileTab;
/** Which list a job was opened from, so "back" returns there. */
type From = "jobs" | "schedule" | "customers" | "pipeline" | "inbox";
type Route =
  | { name: "home" }
  | { name: "search" }
  | { name: "customerForm"; customer?: CustomerProfile }
  // prefill: opened from an empty schedule slot or the + button; back: the tab it was started from (Home when absent).
  | { name: "create"; kind: "job" | "estimate" | "lead"; prefill?: SlotPrefill; back?: "home" | "schedule" | "inbox" | "pipeline" }
  | { name: "jobs" }
  | { name: "schedule" }
  | { name: "job"; jobId: string; from: From }
  | { name: "checklist"; jobId: string; from: From }
  // Customer message center (Dec 8 2026): the Inbox tab, one thread per customer, and the pencil "New message" picker.
  | { name: "inbox" }
  | { name: "newMessage" }
  | { name: "conversation"; customerId: string; jobId?: string; estimateId?: string; back: Route }
  | { name: "account" }
  | { name: "accountDetails" }
  | { name: "about" }
  | { name: "legal" }
  | { name: "legalDoc"; doc: "ca" | "licenses" }
  // Ask SPL: every role (the API scopes the answers). Office reaches it from More, field techs from Account.
  | { name: "ask"; from: "more" | "account" }
  | { name: "aiDraft"; customerId?: string }
  | { name: "issues" }
  // Field techs / estimators: the estimates assigned to them, with photos (read-only otherwise).
  | { name: "myEstimates" }
  | { name: "myEstimate"; estimateId: string }
  // Office only (owner / dispatcher). The API enforces the same rules; these routes are just never offered to crew.
  | { name: "estimates" }
  | { name: "estimate"; estimateId: string; from: "estimates" | "customer" | "pipeline" | "schedule"; customerId?: string }
  | { name: "team" }
  | { name: "pipeline" }
  | { name: "more" }
  | { name: "newEstimate"; customerId?: string }
  | { name: "customers" }
  | { name: "customer"; customerId: string }
  | { name: "invoices" }
  | { name: "priceBook" }
  | { name: "companySettings" }
  | { name: "marketing" }
  | { name: "followUps" }
  // Every role: own clock and timesheet (managers also approve). Only when the install has the time clock on.
  | { name: "timeClock" }
  | { name: "alerts" }
  // HCP parity (Dec 9 2026). Each is also behind a company feature switch.
  | { name: "features" }
  | { name: "checklistEditor" }
  | { name: "tasks" }
  | { name: "teamChat" }
  | { name: "servicePlans" }
  | { name: "teamLocations" }
  // HCP gaps round 2 (Dec 9 2026 afternoon).
  | { name: "jobFields" }
  | { name: "lateFees" }
  | { name: "reports" }
  | { name: "leaderboard" }
  | { name: "teamSchedule" }
  // Not office-only: a field tech opens their own job's invoice (the API checks the job is theirs).
  | { name: "invoice"; invoiceId?: string; jobId?: string; from: "invoices" | "job"; jobFrom?: From };

const OFFICE_ROUTES = new Set<Route["name"]>(["jobFields", "lateFees", "reports", "features", "checklistEditor", "servicePlans", "teamLocations", "home", "search", "customerForm", "create", "aiDraft", "estimates", "estimate", "newEstimate", "customers", "customer", "pipeline", "more", "team", "invoices", "priceBook", "companySettings", "marketing", "followUps"]);

/** Field view until /auth/me says otherwise (fail closed). Crew keep exactly the build 6 tabs: Jobs, Schedule, Account. */
const FIELD_ACCESS = mobileAccess({ role: null });

type Me = {
  user: { id?: string; role?: string; name?: string; mustChangePassword?: boolean };
  company?: { timezone?: string };
  features?: { office?: boolean; finance?: boolean; phase2?: boolean };
  permissions?: MobileAccessInput["permissions"];
  companyFeatures?: Record<string, boolean>;
  language?: string;
};
const ROLE_LABEL: Record<string, string> = { owner: "Admin / Owner", dispatcher: "Office staff", crew_lead: "Field tech", crew_member: "Field tech" };

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    Barlow_700Bold,
    Barlow_800ExtraBold,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [route, setRoute] = useState<Route>({ name: "jobs" });
  const [pending, setPending] = useState(0);
  const [syncNote, setSyncNote] = useState("");
  const [access, setAccess] = useState<MobileAccess>(FIELD_ACCESS);
  const [roleLabel, setRoleLabel] = useState("");
  const [me, setMe] = useState<{ id: string | null; role: string | null }>({ id: null, role: null });
  const [firstName, setFirstName] = useState("");
  const [issueCount, setIssueCount] = useState(0);
  const [inboxUnread, setInboxUnread] = useState(0);
  // Real counts for the tab bar. Nothing is shown when a count is zero or couldn't be loaded.
  const [todayJobs, setTodayJobs] = useState(0);
  const [newLeads, setNewLeads] = useState(0);
  const [followUpCount, setFollowUpCount] = useState(0);
  const [timeClockOn, setTimeClockOn] = useState(false);
  const [alertCount, setAlertCount] = useState(0);
  const [teamUnread, setTeamUnread] = useState(0);
  const features = useFeatures();
  // Quick-add (+): the Job / Estimate / Event / Customer chooser, and the New event sheet.
  const [quick, setQuick] = useState<{ prefill: SlotPrefill | null } | null>(null);
  // In-app feedback: remembers the screen the person was on when they opened it.
  const [feedback, setFeedback] = useState<{ screen: string; source: string } | null>(null);
  const [eventSheet, setEventSheet] = useState<{ prefill: SlotPrefill | null } | null>(null);
  // Bumped after an event is added so the Schedule reloads and opens on that day.
  const [scheduleKey, setScheduleKey] = useState(0);
  const [scheduleFocus, setScheduleFocus] = useState<{ day: string | null; message: string }>({ day: null, message: "" });

  function adoptMe(me: Me) {
    rememberCompanyTimeZone(me.company?.timezone);
    setCompanyFeatures(me.companyFeatures);
    setLanguage(me.language === "es" && me.companyFeatures?.spanish !== false ? "es" : "en");
    setTimeClockOn(Boolean(me.features?.phase2));
    void registerForPush();
    setAccess(mobileAccess({ role: me.user.role, features: me.features, permissions: me.permissions }));
    setRoleLabel(ROLE_LABEL[me.user.role ?? ""] ?? "");
    setMe({ id: me.user.id ?? null, role: me.user.role ?? null });
    setFirstName((me.user.name ?? "").trim().split(/\s+/)[0] ?? "");
    // Office starts on Home (HCP-style); field techs keep Jobs.
    const next = mobileAccess({ role: me.user.role, features: me.features, permissions: me.permissions });
    setRoute((current) => (next.view === "office" && current.name === "jobs" ? { name: "home" } : current));
  }

  async function refreshFollowUps() {
    try {
      const data = await api<{ pending: number }>("/approval-drafts");
      setFollowUpCount(data.pending);
    } catch {
      setFollowUpCount(0);
    }
  }

  const refreshInboxUnread = useCallback(async () => {
    try {
      const data = await api<{ unreadTotal: number }>("/conversations");
      setInboxUnread(data.unreadTotal);
    } catch {
      // Keep the last count.
    }
  }, []);

  async function refreshPending() {
    setPending(await queue.count());
  }

  // Fingerprint / face unlock: locked at start and whenever the app comes back from the background (when turned on).
  const [locked, setLocked] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  async function tryUnlock() {
    setUnlockError("");
    if (await unlockWithBiometric()) setLocked(false);
    else setUnlockError("Didn't unlock. Try again.");
  }
  useEffect(() => {
    if (!signedIn || !features.biometric_unlock) return;
    void biometricEnabled().then((on) => { if (on) { setLocked(true); void tryUnlock(); } });
    let wasBackground = false;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") wasBackground = true;
      else if (state === "active" && wasBackground) {
        wasBackground = false;
        void biometricEnabled().then((on) => { if (on) { setLocked(true); void tryUnlock(); } });
      }
    });
    return () => sub.remove();
  }, [signedIn, features.biometric_unlock]);

  useEffect(() => {
    void loadSavedLanguage();
    loadSessionMode().then(() => getToken()).then(async (token) => {
      if (!token) {
        setReady(true);
        return;
      }
      try {
        await rememberLocalDataOwner();
        const me = await api<Me>("/auth/me");
        adoptMe(me);
        setMustChangePassword(Boolean(me.user.mustChangePassword));
        setSignedIn(true);
      } catch {
        await setToken(null);
      } finally {
        setReady(true);
      }
    });
  }, []);

  useEffect(() => {
    return onSessionEnded(() => {
      setSignedIn(false);
      setMustChangePassword(false);
      setLocked(false);
      setQuick(null);
      setEventSheet(null);
      setFeedback(null);
      setAccess(FIELD_ACCESS);
      setMe({ id: null, role: null });
      setFirstName("");
      setIssueCount(0);
      setInboxUnread(0);
      setAlertCount(0);
      setTeamUnread(0);
      setTodayJobs(0);
      setNewLeads(0);
      setRoute({ name: "jobs" });
    });
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    void refreshPending();
    void flushQueue().then(() => refreshPending());
  }, [signedIn, route.name]);

  // Office / owner: how many issue photos are waiting (the badge on Jobs and More, and the banner on the job list).
  useEffect(() => {
    if (!signedIn || access.view !== "office") {
      setIssueCount(0);
      if (!signedIn) setInboxUnread(0);
    } else {
      if (features.photo_issues) api<{ count: number }>("/photo-issues").then((data) => setIssueCount(data.count)).catch(() => undefined);
      else setIssueCount(0);
    }
    if (signedIn && access.canChat) {
      void refreshInboxUnread();
    } else if (!signedIn) {
      setInboxUnread(0);
    }
  }, [signedIn, access.view, access.canChat, route.name]);

  // Inbox badge: refresh every 30 seconds and the moment a push arrives while the app is open; mirror it on the app icon.
  useEffect(() => {
    if (!signedIn || !access.canChat) return;
    const timer = setInterval(() => void refreshInboxUnread(), 30_000);
    const unsubscribe = onPushReceived((data) => {
      if (data.kind === "customer_message") void refreshInboxUnread();
    });
    return () => { clearInterval(timer); unsubscribe(); };
  }, [signedIn, access.canChat]);
  useEffect(() => { setAppBadge(signedIn ? inboxUnread : 0); }, [signedIn, inboxUnread]);

  // Tapping a push opens the right screen: a customer's text opens their thread; job alerts open the job.
  useEffect(() => {
    if (!signedIn) return;
    return onPushTap((data) => {
      const customerId = typeof data.customerId === "string" ? data.customerId : "";
      const refId = typeof data.refId === "string" ? data.refId : "";
      if (data.kind === "customer_message" && customerId) setRoute({ name: "conversation", customerId, back: { name: "inbox" } });
      else if ((data.kind === "job_assigned" || data.kind === "job_rescheduled" || data.kind === "job_soon") && refId) setRoute({ name: "job", jobId: refId, from: "jobs" });
      else if (data.kind === "task_assigned" || data.kind === "task_due") setRoute({ name: "tasks" });
      else if (data.kind === "team_message") setRoute({ name: "teamChat" });
      else if (data.kind === "delivery_failed" && customerId) setRoute({ name: "conversation", customerId, back: { name: "inbox" } });
      else if (data.kind) setRoute({ name: "alerts" });
    });
  }, [signedIn]);

  // Field techs: today's jobs that aren't finished. Office: leads still in New Lead on the pipeline.
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    api<{ unread: number }>("/alerts").then((data) => live && setAlertCount(data.unread)).catch(() => undefined);
    if (features.team_chat) api<{ unread: number }>("/team-chat/unread").then((data) => live && setTeamUnread(data.unread)).catch(() => undefined);
    if (access.view === "office") {
      setTodayJobs(0);
      void refreshFollowUps();
      if (access.canUsePipeline) api<{ leads: { status: string }[] }>("/leads").then((data) => live && setNewLeads(data.leads.filter((lead) => lead.status === "New Lead").length)).catch(() => undefined);
    } else {
      setNewLeads(0);
      void companyTimeZone().then((zone) => api<{ jobs: { status: string }[] }>(`/jobs?mine=1&date=${dateKeyInZone(new Date(), zone)}`)).then((data) => live && setTodayJobs(data.jobs.filter((job) => job.status !== "complete").length)).catch(() => undefined);
    }
    return () => { live = false; };
  }, [signedIn, access.view, access.canUsePipeline, pending, features.team_chat]);

  // Keep the tab badges fresh without reloading the whole pipeline on every screen change.
  useEffect(() => {
    if (!signedIn) return;
    const timer = setInterval(() => {
      api<{ unread: number }>("/alerts").then((data) => setAlertCount(data.unread)).catch(() => undefined);
      if (features.team_chat) api<{ unread: number }>("/team-chat/unread").then((data) => setTeamUnread(data.unread)).catch(() => undefined);
      if (access.view === "office" && access.canUsePipeline) {
        api<{ leads: { status: string }[] }>("/leads").then((data) => setNewLeads(data.leads.filter((lead) => lead.status === "New Lead").length)).catch(() => undefined);
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [signedIn, access.view, access.canUsePipeline, features.team_chat]);

  async function syncNow(): Promise<void> {
    setSyncNote("Syncing…");
    const result = await flushQueue();
    await refreshPending();
    setSyncNote(result.kept ? result.error || "Some changes are still on this phone." : result.sent ? "Synced." : "Nothing waiting.");
  }

  /** Sign-out and account deletion both wipe this phone's copy of jobs, user and queue. */
  async function signOut() {
    await queue.clear();
    await clearDeviceData();
    await setToken(null);
    setPending(0);
    setSyncNote("");
    setSignedIn(false);
    setMustChangePassword(false);
    setAccess(FIELD_ACCESS);
    setIssueCount(0);
    setInboxUnread(0);
    setTodayJobs(0);
    setNewLeads(0);
    setRoute({ name: "jobs" });
  }

  // Fonts are bundled, so this is a split second. If they ever fail, carry on with system fonts.
  if (!ready || (!fontsLoaded && !fontError)) {
    return (
      <SystemSafeArea style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </SystemSafeArea>
    );
  }

  if (!signedIn) {
    return (
      <SystemSafeArea style={styles.screen}>
        <StatusBar style="dark" />
        <LoginScreen
          onSignedIn={async (token, mustChange) => {
            await setToken(token);
            setMustChangePassword(mustChange);
            // Role decides the tabs; if this fails the app stays on the crew view.
            await api<Me>("/auth/me").then(adoptMe).catch(() => setAccess(FIELD_ACCESS));
            setSignedIn(true);
          }}
        />
      </SystemSafeArea>
    );
  }

  if (mustChangePassword) {
    return (
      <SystemSafeArea style={styles.screen}>
        <StatusBar style="dark" />
        <PasswordScreen onChanged={() => { setMustChangePassword(false); void api<Me>("/auth/me").then(adoptMe).catch(() => undefined); }} />
      </SystemSafeArea>
    );
  }

  // Never render an office screen for a field user, even if a stale route asked for one.
  const safeRoute: Route = access.view === "office" || !OFFICE_ROUTES.has(route.name) ? route : { name: "jobs" };
  const office = access.view === "office";
  const fromOf = "from" in safeRoute ? safeRoute.from : null;
  const inboxRoute = safeRoute.name === "inbox" || safeRoute.name === "newMessage" || (safeRoute.name === "conversation" && (safeRoute.back.name === "inbox" || !access.tabs.includes("more"))) || fromOf === "inbox";
  const activeTab: Tab = inboxRoute && access.tabs.includes("inbox")
    ? "inbox"
    : safeRoute.name === "conversation"
      ? (safeRoute.back.name === "job" ? (office ? "home" : "jobs") : safeRoute.back.name === "estimate" ? "estimates" : office ? "more" : "account")
      : safeRoute.name === "account" || safeRoute.name === "accountDetails" || safeRoute.name === "about" || safeRoute.name === "legal" || safeRoute.name === "legalDoc" || safeRoute.name === "ask" || safeRoute.name === "myEstimates" || safeRoute.name === "myEstimate" || safeRoute.name === "timeClock" || safeRoute.name === "alerts" || (!office && (safeRoute.name === "tasks" || safeRoute.name === "teamChat" || safeRoute.name === "leaderboard" || safeRoute.name === "teamSchedule")) || (!office && (safeRoute.name === "inbox" || fromOf === "inbox"))
      ? office ? "more" : "account"
      : safeRoute.name === "more" || safeRoute.name === "inbox" || fromOf === "inbox" || safeRoute.name === "issues" || safeRoute.name === "features" || safeRoute.name === "checklistEditor" || safeRoute.name === "servicePlans" || safeRoute.name === "teamLocations" || safeRoute.name === "tasks" || safeRoute.name === "teamChat" || safeRoute.name === "team" || safeRoute.name === "invoices" || safeRoute.name === "priceBook" || safeRoute.name === "companySettings" || safeRoute.name === "marketing" || safeRoute.name === "followUps" || (safeRoute.name === "invoice" && safeRoute.from === "invoices") || safeRoute.name === "customers" || safeRoute.name === "customer" || (safeRoute.name === "aiDraft" && Boolean(safeRoute.customerId)) || fromOf === "customers" || fromOf === "customer"
        ? "more"
        : safeRoute.name === "pipeline" || fromOf === "pipeline"
          ? "pipeline"
          : safeRoute.name === "estimate" && safeRoute.from === "schedule"
            ? "schedule"
          : safeRoute.name === "estimates" || safeRoute.name === "estimate" || safeRoute.name === "newEstimate" || safeRoute.name === "aiDraft"
            ? "estimates"
            : safeRoute.name === "schedule" || fromOf === "schedule"
              ? "schedule"
              : "jobs";
  const createBack = safeRoute.name === "create" ? safeRoute.back : undefined;
  const activeTabShown: Tab = office && createBack && createBack !== "home" && access.tabs.includes(createBack) ? createBack : office && (activeTab === "jobs" || safeRoute.name === "home" || safeRoute.name === "search" || safeRoute.name === "create") ? "home" : office && safeRoute.name === "customerForm" ? "more" : activeTab;
  const onListHome = safeRoute.name === "home" || safeRoute.name === "invoices" || safeRoute.name === "jobs" || safeRoute.name === "schedule" || safeRoute.name === "estimates" || safeRoute.name === "customers" || safeRoute.name === "pipeline";
  const backLabelFor = (from: From) => (from === "schedule" ? "Schedule" : from === "customers" ? "Customers" : from === "pipeline" ? "Pipeline" : from === "inbox" ? "Inbox" : "Jobs");

  /** BUSINESS rows on More / Account. Each exists only for roles allowed to use it (the API enforces the same rules). */
  async function shareCalendarLink() {
    try {
      const data = await api<{ url: string }>("/me/calendar-link", { method: "POST", body: JSON.stringify({}) });
      await Share.share({ message: `Add this link to Google Calendar ("From URL") or your phone calendar to see your SPL Field jobs: ${data.url}` });
    } catch (err) {
      Alert.alert("Calendar link", err instanceof Error ? err.message : "The link didn't load.");
    }
  }
  const tasksRow: RowSpec[] = features.tasks ? [{ key: "tasks", icon: "checkbox-outline" as const, label: "Tasks", sub: "To-dos and reminders for you and the team", onPress: () => setRoute({ name: "tasks" }), testID: "row-tasks" }] : [];
  const chatRow: RowSpec[] = features.team_chat ? [{ key: "teamChat", icon: "chatbubbles-outline" as const, label: "Team chat", sub: teamUnread ? `${teamUnread} new` : "Message the whole team", badge: teamUnread, onPress: () => setRoute({ name: "teamChat" }), testID: "row-teamchat" }] : [];
  const calendarRow: RowSpec[] = features.calendar_sync ? [{ key: "calendar", icon: "calendar-number-outline" as const, label: "Calendar sync", sub: "Show your jobs in Google or phone calendar", onPress: () => void shareCalendarLink(), testID: "row-calendar" }] : [];
  const businessRows: RowSpec[] = office
    ? [
        { key: "jobs", icon: "construct-outline" as const, label: "Jobs", sub: "Every job: today, scheduled, in progress, completed", onPress: () => setRoute({ name: "jobs" }), testID: "more-jobs" },
        ...(access.canManageInvoices ? [{ key: "invoices", icon: "cash-outline" as const, label: "Invoices & payments", sub: "Create, send, and record payments", onPress: () => setRoute({ name: "invoices" }), testID: "more-invoices" }] : []),
        ...(access.canEditPriceBook && access.canSeePrices ? [{ key: "pricebook", icon: "pricetags-outline" as const, label: "Price book", sub: "Services, materials and prices", onPress: () => setRoute({ name: "priceBook" }), testID: "more-pricebook" }] : []),
        ...(access.canUsePipeline ? [{ key: "pipeline", icon: "funnel-outline" as const, label: "Pipeline", sub: "Leads, estimates and jobs", badge: newLeads, onPress: () => setRoute({ name: "pipeline" }), testID: "more-pipeline" }] : []),
        { key: "alerts", icon: "notifications-outline" as const, label: "Alerts", sub: alertCount ? `${alertCount} new` : "New jobs, schedule changes, approvals, payments", badge: alertCount, onPress: () => setRoute({ name: "alerts" }), testID: "more-alerts" },
        ...(timeClockOn ? [{ key: "time", icon: "time-outline" as const, label: "Time clock", sub: "Clock in, breaks, timesheets and approvals", onPress: () => setRoute({ name: "timeClock" }), testID: "more-timeclock" }] : []),
        { key: "customers", icon: "people-outline" as const, label: "Customers", sub: "Search, call, text, and start an estimate", onPress: () => setRoute({ name: "customers" }), testID: "more-customers" },
        ...(office ? [{ key: "followups", icon: "paper-plane-outline" as const, label: "Follow-ups", sub: followUpCount ? `${followUpCount} waiting for approval` : "Estimate follow-ups and invoice reminders", badge: followUpCount, onPress: () => setRoute({ name: "followUps" }), testID: "more-followups" }] : []),
        { key: "marketing", icon: "megaphone-outline" as const, label: "Marketing", sub: "Reviews, campaigns, booking, website and lead sources", onPress: () => setRoute({ name: "marketing" }), testID: "more-marketing" },
        ...tasksRow,
        ...chatRow,
        ...(features.service_plans && access.canManageInvoices ? [{ key: "plans", icon: "repeat-outline" as const, label: "Service plans", sub: "Maintenance plans, visits and billing", onPress: () => setRoute({ name: "servicePlans" }), testID: "more-plans" }] : []),
        ...(features.mobile_reports ? [{ key: "reports", icon: "stats-chart-outline" as const, label: "Reports", sub: access.canSeeCosts ? "Sales, cost and profit, and the team leaderboard" : "Jobs, leads and win rate", onPress: () => setRoute({ name: "reports" }), testID: "more-reports" }] : []),
        ...(features.job_fields && access.canEditSettings ? [{ key: "jobFields", icon: "list-outline" as const, label: "Job fields", sub: "Your own questions on every job", onPress: () => setRoute({ name: "jobFields" }), testID: "more-jobfields" }] : []),
        ...(features.late_fees && access.canManageInvoices ? [{ key: "lateFees", icon: "alarm-outline" as const, label: "Late fees", sub: "Fee added to overdue invoices", onPress: () => setRoute({ name: "lateFees" }), testID: "more-latefees" }] : []),
        ...(features.gps_stamps && access.canEditTeam ? [{ key: "locations", icon: "location-outline" as const, label: "Team locations", sub: "Where each person last clocked in or started a job", onPress: () => setRoute({ name: "teamLocations" }), testID: "more-locations" }] : []),
        ...calendarRow,
        ...(features.photo_issues ? [{ key: "issues", icon: "alert-circle-outline" as const, label: "Photo issues", sub: "Report and track problems on jobs with photos", badge: issueCount, onPress: () => setRoute({ name: "issues" }), testID: "more-issues" }] : []),
        { key: "feedback", icon: "chatbox-ellipses-outline" as const, label: "Send feedback", sub: "Report a bug, share an idea or ask a question", onPress: () => setFeedback({ screen: screenLabel(safeRoute.name), source: "More" }), testID: "more-feedback" },
        ...(access.canEditSettings ? [{ key: "settings", icon: "settings-outline" as const, label: "Company settings", sub: "Business info, default deposit, discount types", onPress: () => setRoute({ name: "companySettings" }), testID: "more-settings" }] : []),
        ...(access.canEditSettings ? [{ key: "features", icon: "toggle-outline" as const, label: "Features", sub: "Turn app features on or off for your company", onPress: () => setRoute({ name: "features" }), testID: "more-features" }] : []),
        ...(access.canEditSettings ? [{ key: "checklistEditor", icon: "checkbox-outline" as const, label: "Job checklist", sub: "Edit the steps and choose if techs must finish them", onPress: () => setRoute({ name: "checklistEditor" }), testID: "more-checklist" }] : []),
        ...(access.canEditTeam ? [{ key: "team", icon: "people-circle-outline" as const, label: "Team", sub: "Change roles and what each person can see", onPress: () => setRoute({ name: "team" }), testID: "more-team" }] : []),
      ]
    : [
        { key: "alerts", icon: "notifications-outline" as const, label: "Alerts", sub: alertCount ? `${alertCount} new` : "New jobs and schedule changes", badge: alertCount, onPress: () => setRoute({ name: "alerts" }), testID: "account-alerts" },
        ...(timeClockOn ? [{ key: "time", icon: "time-outline" as const, label: "Time clock", sub: "Clock in and out, breaks and your timesheet", onPress: () => setRoute({ name: "timeClock" }), testID: "account-timeclock" }] : []),
        { key: "myEstimates", icon: "document-text-outline" as const, label: "My estimates", sub: "Estimates assigned to you. Add site photos and measurements", onPress: () => setRoute({ name: "myEstimates" }), testID: "account-estimates" },
        ...tasksRow,
        ...chatRow,
        ...calendarRow,
        ...(features.techs_full_schedule ? [{ key: "teamSchedule", icon: "calendar-outline" as const, label: "Team schedule", sub: "Who's on what this week", onPress: () => setRoute({ name: "teamSchedule" }), testID: "account-teamschedule" }] : []),
        ...(features.tech_leaderboard ? [{ key: "leaderboard", icon: "trophy-outline" as const, label: "Leaderboard", sub: "Jobs finished and hours, by person", onPress: () => setRoute({ name: "leaderboard" }), testID: "account-leaderboard" }] : []),
        ...(features.photo_issues ? [{ key: "issues", icon: "alert-circle-outline" as const, label: "Photo issues", sub: "Report a problem on a job with photos, and see if it's fixed", onPress: () => setRoute({ name: "issues" }), testID: "account-issues" }] : []),
        { key: "feedback", icon: "chatbox-ellipses-outline" as const, label: "Send feedback", sub: "Report a bug, share an idea or ask a question", onPress: () => setFeedback({ screen: screenLabel(safeRoute.name), source: "Account" }), testID: "account-feedback" },
      ];

  /** "Text" on a job opens that customer's thread (HCP-style: one thread per customer), tied to this job. */
  async function openJobThread(jobId: string, back: Route) {
    try {
      const detail = await api<{ job: { customer: { id?: string } } }>(`/jobs/${jobId}`);
      if (detail.job.customer.id) setRoute({ name: "conversation", customerId: detail.job.customer.id, jobId, back });
    } catch {
      // Offline: stay on the job.
    }
  }

  const createAccess: CreateAccess = { job: access.canCreateEstimates, estimate: access.canCreateEstimates, lead: access.canUsePipeline, customer: access.canEditCustomers };

  /** Where an Ask link goes on the phone. Null means it only exists on the web app, so the button is hidden. */
  const resolveHref = (href: string): (() => void) | null => {
    const go = (next: Route) => () => setRoute(next);
    const path = href.split(/[?#]/)[0];
    const job = path.match(/^\/jobs\/([^/]+)$/);
    if (job) return go({ name: "job", jobId: job[1], from: "jobs" });
    if (path === "/schedule") return go({ name: "schedule" });
    if (path === "/account") return go({ name: "accountDetails" });
    if (!office) return null;
    const estimate = path.match(/^\/estimates\/([^/]+)$/);
    if (estimate) return go({ name: "estimate", estimateId: estimate[1], from: "estimates" });
    const customer = path.match(/^\/customers\/([^/]+)$/);
    if (customer) return go({ name: "customer", customerId: customer[1] });
    const invoice = path.match(/^\/invoices\/([^/]+)$/);
    if (invoice) return access.canManageInvoices ? go({ name: "invoice", invoiceId: invoice[1], from: "invoices" }) : null;
    if (path === "/invoices") return access.canManageInvoices ? go({ name: "invoices" }) : null;
    if (path === "/pipeline" || path === "/leads") return go({ name: "pipeline" });
    if (path === "/team") return access.canEditTeam ? go({ name: "team" }) : null;
    if (path === "/price-book") return access.canEditPriceBook && access.canSeePrices ? go({ name: "priceBook" }) : null;
    if (path === "/settings") return access.canEditSettings ? go({ name: "companySettings" }) : null;
    if (path === "/marketing" || path === "/booking") return go({ name: "marketing" });
    return null;
  };

  // Global + (HCP style). Only on Home, Schedule, Inbox and Pipeline, and only for people who may add something.
  const quickKinds = quickAddKinds(access);
  const showQuickAdd = quickKinds.length > 0 && !quick && !eventSheet && (safeRoute.name === "home" || safeRoute.name === "inbox" || (safeRoute.name === "schedule" && access.canDispatch) || safeRoute.name === "pipeline");
  const addFrom: "home" | "schedule" | "inbox" | "pipeline" = safeRoute.name === "schedule" ? "schedule" : safeRoute.name === "inbox" ? "inbox" : safeRoute.name === "pipeline" ? "pipeline" : "home";
  function pickQuickAdd(kind: QuickAddKind) {
    const prefill = quick?.prefill ?? null;
    setQuick(null);
    // The slot chooser is only opened from the schedule, so it goes back there.
    const back = prefill?.day ? "schedule" : addFrom;
    if (kind === "event") setEventSheet({ prefill });
    else if (kind === "customer") setRoute({ name: "customerForm" });
    else setRoute({ name: "create", kind, prefill: prefill ?? undefined, back });
  }

  if (locked) {
    return (
      <SystemSafeArea style={[styles.center, { backgroundColor: colors.navy, padding: 24 }]}>
        <StatusBar style="light" />
        <Text style={{ color: colors.white, fontFamily: fonts.display, fontSize: 28 }}>SPL Field</Text>
        <Text style={{ color: colors.navyMuted, fontFamily: fonts.body, marginTop: 8, textAlign: "center" }}>Use fingerprint or face to open the app.</Text>
        <Pressable onPress={() => void tryUnlock()} style={{ backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 14, paddingHorizontal: 32, marginTop: 24 }} testID="unlock">
          <Text style={{ color: colors.onAccent, fontFamily: fonts.bold, fontSize: 16 }}>Unlock</Text>
        </Pressable>
        {unlockError ? <Text style={{ color: colors.white, marginTop: 12 }}>{unlockError}</Text> : null}
        <Pressable onPress={() => { setLocked(false); void signOut(); }} style={{ marginTop: 28 }}>
          <Text style={{ color: colors.navyMuted, fontFamily: fonts.semibold }}>Sign out instead</Text>
        </Pressable>
      </SystemSafeArea>
    );
  }

  return (
    <SystemSafeArea style={styles.shell}>
      <StatusBar style="light" />
      {isPublicDemoSession() ? (
        <View style={styles.demoBar} testID="public-demo-bar">
          <Text style={styles.demoBarText} numberOfLines={2}>Public Demo · resets nightly · SMS & email off</Text>
          <Pressable onPress={() => void Linking.openURL(PUBLIC_DEMO_SIGNUP_URL)} style={styles.demoExit} accessibilityRole="link" testID="public-demo-get">
            <Text style={styles.demoExitText}>Get this</Text>
          </Pressable>
          <Pressable onPress={() => void signOut()} style={styles.demoExit} accessibilityRole="button" testID="exit-public-demo">
            <Text style={styles.demoExitText}>Exit demo</Text>
          </Pressable>
        </View>
      ) : null}
      {isDemoSession() ? (
        <View style={styles.demoBar} testID="demo-bar">
          <Text style={styles.demoBarText} numberOfLines={2}>Demo: sample data, nothing is sent</Text>
          <Pressable onPress={() => void signOut()} style={styles.demoExit} accessibilityRole="button" testID="exit-demo">
            <Text style={styles.demoExitText}>Exit demo</Text>
          </Pressable>
        </View>
      ) : null}
      {pending > 0 || syncNote ? (
        <Pressable style={styles.banner} onPress={() => void syncNow()} accessibilityRole="button">
          <Text style={styles.bannerText}>
            {pending > 0 ? `${pending} change${pending === 1 ? "" : "s"} saved on this phone. Tap to sync.` : syncNote}
          </Text>
        </Pressable>
      ) : null}
      <View style={styles.body}>
        <View style={onListHome ? styles.fill : styles.content}>
          {safeRoute.name === "home" ? (
            <HomeScreen
              firstName={firstName}
              createAccess={createAccess}
              onSearch={() => setRoute({ name: "search" })}
              onCreate={(kind) => setRoute(kind === "customer" ? { name: "customerForm" } : { name: "create", kind, back: "home" })}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })}
              onOpenEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: "estimates" })}
              onAllJobs={() => setRoute({ name: "jobs" })}
              onEstimates={() => setRoute({ name: "estimates" })}
              onInvoices={access.canManageInvoices ? () => setRoute({ name: "invoices" }) : undefined}
            />
          ) : null}
          {safeRoute.name === "search" ? (
            <SearchScreen
              onBack={() => setRoute({ name: "home" })}
              onOpenCustomer={(customerId) => setRoute({ name: "customer", customerId })}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })}
              onOpenEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: "estimates" })}
              onOpenInvoice={access.canManageInvoices ? (invoiceId) => setRoute({ name: "invoice", invoiceId, from: "invoices" }) : undefined}
            />
          ) : null}
          {safeRoute.name === "create" ? (
            <NewPipelineItemScreen
              kind={safeRoute.kind}
              prefill={safeRoute.prefill}
              backLabel={MOBILE_TAB_LABEL[safeRoute.back ?? "home"]}
              onBack={() => setRoute((safeRoute.back ?? "home") === "home" ? { name: "home" } : safeRoute.back === "schedule" ? { name: "schedule" } : safeRoute.back === "inbox" ? { name: "inbox" } : { name: "pipeline" })}
              onAiDraft={() => setRoute({ name: "aiDraft" })}
              onCreatedLead={() => setRoute({ name: "pipeline" })}
              onCreatedEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: safeRoute.back === "schedule" ? "schedule" : "estimates" })}
              onCreatedJob={(jobId) => setRoute({ name: "job", jobId, from: safeRoute.back === "schedule" ? "schedule" : "jobs" })}
            />
          ) : null}
          {safeRoute.name === "customerForm" && access.canEditCustomers ? (
            <CustomerFormScreen
              customer={safeRoute.customer}
              onBack={() => setRoute(safeRoute.customer ? { name: "customer", customerId: safeRoute.customer.id } : { name: "customers" })}
              onSaved={(customerId) => setRoute({ name: "customer", customerId })}
            />
          ) : null}
          {safeRoute.name === "jobs" ? <JobListScreen everyone={access.view === "office"} issueBanner={office ? { count: issueCount, onOpen: () => setRoute({ name: "issues" }) } : undefined} onOpen={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })} /> : null}
          {safeRoute.name === "schedule" && access.canDispatch ? (
            <DispatchScreen
              key={`dispatch-${scheduleKey}`}
              focusDay={scheduleFocus.day}
              flash={scheduleFocus.message}
              onAdd={(prefill) => setQuick({ prefill })}
              canText={access.canChat}
              canEditJobs={access.canEditEstimates}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "schedule" })}
              onOpenEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: "schedule" })}
            />
          ) : null}
          {safeRoute.name === "schedule" && !access.canDispatch ? <ScheduleScreen everyone={access.view === "office"} onOpen={(jobId) => setRoute({ name: "job", jobId, from: "schedule" })} /> : null}
          {safeRoute.name === "job" ? (
            <JobDetailScreen
              canSchedule={office}
              canEditJobs={access.canEditEstimates}
              onOpenEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: "estimates" })}
              jobId={safeRoute.jobId}
              backLabel={backLabelFor(safeRoute.from)}
              onBack={() => setRoute({ name: safeRoute.from } as Route)}
              onChecklist={() => setRoute({ name: "checklist", jobId: safeRoute.jobId, from: safeRoute.from })}
              onMessages={access.canChat ? () => void openJobThread(safeRoute.jobId, safeRoute) : undefined}
              onInvoice={access.canTakePayments ? () => setRoute({ name: "invoice", jobId: safeRoute.jobId, from: "job", jobFrom: safeRoute.from }) : undefined}
              canText={access.canChat}
              canSeeCosts={access.canSeeCosts}
              canSeePrices={access.canSeePrices}
              canSeeContact={access.canSeeContact}
              onQueued={() => void refreshPending()}
            />
          ) : null}
          {safeRoute.name === "checklist" ? (
            <ChecklistScreen jobId={safeRoute.jobId} onBack={() => setRoute({ name: "job", jobId: safeRoute.jobId, from: safeRoute.from })} onQueued={() => void refreshPending()} />
          ) : null}
          {safeRoute.name === "account" && !office ? (
            <MoreScreen
              roleLabel={roleLabel}
              business={businessRows}
              unsynced={pending}
              onSync={syncNow}
              syncNote={syncNote}
              onHelp={features.ai_helper ? () => setRoute({ name: "ask", from: "account" }) : undefined}
              onAbout={() => setRoute({ name: "about" })}
              onLegal={() => setRoute({ name: "legal" })}
              onAccount={() => setRoute({ name: "accountDetails" })}
              onLogout={() => void signOut()}
            />
          ) : null}
          {safeRoute.name === "accountDetails" ? (
            <AccountScreen
              unsynced={pending}
              backLabel={office ? "More" : "Account"}
              onBack={() => setRoute(office ? { name: "more" } : { name: "account" })}
              onDeleted={() => void signOut()}
              onSignOut={() => void signOut()}
            />
          ) : null}
          {safeRoute.name === "about" ? <AboutScreen onBack={() => setRoute(office ? { name: "more" } : { name: "account" })} /> : null}
          {safeRoute.name === "legal" ? <LegalScreen onBack={() => setRoute(office ? { name: "more" } : { name: "account" })} onOpenDoc={(doc) => setRoute({ name: "legalDoc", doc })} /> : null}
          {safeRoute.name === "legalDoc" && safeRoute.doc === "ca" ? <CaPrivacyScreen onBack={() => setRoute({ name: "legal" })} /> : null}
          {safeRoute.name === "legalDoc" && safeRoute.doc === "licenses" ? <LicensesScreen onBack={() => setRoute({ name: "legal" })} /> : null}
          {safeRoute.name === "ask" ? (
            <AskScreen
              backLabel={safeRoute.from === "more" ? "More" : "Account"}
              onBack={() => setRoute(safeRoute.from === "more" ? { name: "more" } : { name: "account" })}
              resolveHref={resolveHref}
            />
          ) : null}
          {safeRoute.name === "aiDraft" ? (
            <AiDraftEstimateScreen
              customerId={safeRoute.customerId}
              backLabel={safeRoute.customerId ? "Customer" : "New estimate"}
              onBack={() => setRoute(safeRoute.customerId ? { name: "customer", customerId: safeRoute.customerId } : { name: "newEstimate" })}
              onSaved={(estimateId) => setRoute(safeRoute.customerId ? { name: "estimate", estimateId, from: "customer", customerId: safeRoute.customerId } : { name: "estimate", estimateId, from: "estimates" })}
            />
          ) : null}
          {safeRoute.name === "issues" ? (
            <PhotoIssuesScreen
              onBack={() => setRoute(office ? { name: "more" } : { name: "account" })}
              onChanged={setIssueCount}
              backLabel={office ? "More" : "Account"}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })}
            />
          ) : null}
          {safeRoute.name === "myEstimates" ? <FieldEstimatesScreen onBack={() => setRoute({ name: "account" })} onOpen={(estimateId) => setRoute({ name: "myEstimate", estimateId })} /> : null}
          {safeRoute.name === "myEstimate" ? <FieldEstimateScreen estimateId={safeRoute.estimateId} onBack={() => setRoute({ name: "myEstimates" })} onQueued={() => void refreshPending()} /> : null}
          {safeRoute.name === "estimates" ? (
            <EstimatesScreen onOpen={(estimateId) => setRoute({ name: "estimate", estimateId, from: "estimates" })} onNew={() => setRoute({ name: "newEstimate" })} />
          ) : null}
          {safeRoute.name === "newEstimate" ? (
            <NewEstimateScreen
              customerId={safeRoute.customerId}
              onBack={() => setRoute(safeRoute.customerId ? { name: "customer", customerId: safeRoute.customerId } : { name: "estimates" })}
              onCreated={(estimateId) => setRoute(safeRoute.customerId ? { name: "estimate", estimateId, from: "customer", customerId: safeRoute.customerId } : { name: "estimate", estimateId, from: "estimates" })}
              onAiDraft={(customerId) => setRoute({ name: "aiDraft", customerId: customerId ?? undefined })}
            />
          ) : null}
          {safeRoute.name === "estimate" ? (
            <EstimateDetailScreen
              estimateId={safeRoute.estimateId}
              canSchedule={office}
              canEditJobs={access.canEditEstimates}
              canSeePrices={access.canSeePrices}
              canSeeCosts={access.canSeeCosts}
              onQueued={() => void refreshPending()}
              backLabel={safeRoute.from === "customer" ? "Customer" : safeRoute.from === "pipeline" ? "Pipeline" : safeRoute.from === "schedule" ? "Schedule" : "Estimates"}
              onBack={() => setRoute(safeRoute.from === "customer" && safeRoute.customerId ? { name: "customer", customerId: safeRoute.customerId } : safeRoute.from === "pipeline" ? { name: "pipeline" } : safeRoute.from === "schedule" ? { name: "schedule" } : { name: "estimates" })}
              onMessage={access.canChat ? (customerId) => setRoute({ name: "conversation", customerId, estimateId: safeRoute.estimateId, back: safeRoute }) : undefined}
            />
          ) : null}
          {safeRoute.name === "pipeline" ? (
            <PipelineScreen
              canSchedule={office}
              canSeePrices={access.canSeePrices}
              onOpenEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: "pipeline" })}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "pipeline" })}
            />
          ) : null}
          {safeRoute.name === "more" ? (
            <MoreScreen
              roleLabel={roleLabel}
              business={businessRows}
              unsynced={pending}
              onSync={syncNow}
              syncNote={syncNote}
              onHelp={features.ai_helper ? () => setRoute({ name: "ask", from: "more" }) : undefined}
              onAbout={() => setRoute({ name: "about" })}
              onLegal={() => setRoute({ name: "legal" })}
              onAccount={() => setRoute({ name: "accountDetails" })}
              onLogout={() => void signOut()}
            />
          ) : null}
          {safeRoute.name === "priceBook" && access.canEditPriceBook && access.canSeePrices ? <PriceBookScreen canSeeCosts={access.canSeeCosts} canEditSettings={access.canEditSettings} onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "companySettings" && access.canEditSettings ? <CompanySettingsScreen onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "marketing" ? <MarketingScreen onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "alerts" ? (
            <AlertsScreen
              backLabel={office ? "More" : "Account"}
              onBack={() => { setAlertCount(0); setRoute(office ? { name: "more" } : { name: "account" }); }}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })}
              onOpenEstimate={office ? (estimateId) => setRoute({ name: "estimate", estimateId, from: "estimates" }) : undefined}
            />
          ) : null}
          {safeRoute.name === "timeClock" && timeClockOn ? <TimeClockScreen meId={me.id} backLabel={office ? "More" : "Account"} onBack={() => setRoute(office ? { name: "more" } : { name: "account" })} /> : null}
          {safeRoute.name === "followUps" ? (
            <FollowUpsScreen
              onBack={() => { setRoute({ name: "more" }); void refreshFollowUps(); }}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })}
              onOpenEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: "estimates" })}
              onOpenInvoice={access.canManageInvoices ? (invoiceId) => setRoute({ name: "invoice", invoiceId, from: "invoices" }) : undefined}
            />
          ) : null}
          {safeRoute.name === "invoices" && access.canManageInvoices ? (
            <InvoicesScreen
              onBack={() => setRoute({ name: "more" })}
              onOpen={(invoiceId) => setRoute({ name: "invoice", invoiceId, from: "invoices" })}
              onOpenJobInvoice={(jobId) => setRoute({ name: "invoice", jobId, from: "invoices" })}
            />
          ) : null}
          {safeRoute.name === "invoice" && access.canTakePayments ? (
            <InvoiceScreen
              key={`${safeRoute.invoiceId ?? ""}:${safeRoute.jobId ?? ""}`}
              invoiceId={safeRoute.invoiceId}
              jobId={safeRoute.jobId}
              canManage={access.canManageInvoices}
              backLabel={safeRoute.from === "invoices" ? "Invoices" : "Job"}
              onBack={() => setRoute(safeRoute.from === "invoices" || !safeRoute.jobId ? { name: "invoices" } : { name: "job", jobId: safeRoute.jobId, from: safeRoute.jobFrom ?? "jobs" })}
            />
          ) : null}
          {safeRoute.name === "features" && access.canEditSettings ? <FeaturesScreen onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "checklistEditor" && access.canEditSettings ? <ChecklistEditorScreen onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "tasks" && features.tasks ? <TasksScreen office={office} meId={me.id} backLabel={office ? "More" : "Account"} onBack={() => setRoute(office ? { name: "more" } : { name: "account" })} onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })} /> : null}
          {safeRoute.name === "teamChat" && features.team_chat ? <TeamChatScreen canModerate={access.canEditTeam} backLabel={office ? "More" : "Account"} onBack={() => { setTeamUnread(0); setRoute(office ? { name: "more" } : { name: "account" }); }} /> : null}
          {safeRoute.name === "servicePlans" && features.service_plans ? <ServicePlansScreen onBack={() => setRoute({ name: "more" })} onOpenCustomer={(customerId) => setRoute({ name: "customer", customerId })} /> : null}
          {safeRoute.name === "jobFields" && features.job_fields && access.canEditSettings ? <JobFieldsSettingsScreen onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "lateFees" && features.late_fees ? <LateFeesScreen onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "reports" && features.mobile_reports ? <ReportsScreen canSeeCosts={access.canSeeCosts} leaderboardOn={features.tech_leaderboard} onBack={() => setRoute({ name: "more" })} onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })} /> : null}
          {safeRoute.name === "leaderboard" && features.tech_leaderboard ? <LeaderboardScreen backLabel={office ? "More" : "Account"} onBack={() => setRoute(office ? { name: "more" } : { name: "account" })} /> : null}
          {safeRoute.name === "teamSchedule" && features.techs_full_schedule ? <TeamScheduleScreen backLabel={office ? "More" : "Account"} onBack={() => setRoute(office ? { name: "more" } : { name: "account" })} onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "schedule" })} /> : null}
          {safeRoute.name === "teamLocations" && features.gps_stamps ? <TeamLocationsScreen onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "team" && access.canEditTeam ? <TeamScreen meId={me.id} isOwner={access.canGrantOwnerOnly} onBack={() => setRoute({ name: "more" })} /> : null}
          {safeRoute.name === "customers" ? <CustomersScreen onOpen={(customerId) => setRoute({ name: "customer", customerId })} onNew={access.canEditCustomers ? () => setRoute({ name: "customerForm" }) : undefined} /> : null}
          {safeRoute.name === "customer" ? (
            <CustomerDetailScreen
              customerId={safeRoute.customerId}
              onBack={() => setRoute({ name: "customers" })}
              onOpenEstimate={(estimateId) => setRoute({ name: "estimate", estimateId, from: "customer", customerId: safeRoute.customerId })}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "customers" })}
              onNewEstimate={(customerId) => setRoute({ name: "newEstimate", customerId })}
              onAiDraft={(customerId) => setRoute({ name: "aiDraft", customerId })}
              canEdit={access.canEditCustomers}
              onEdit={(customer) => setRoute({ name: "customerForm", customer })}
              onMessage={access.canChat ? () => setRoute({ name: "conversation", customerId: safeRoute.customerId, back: safeRoute }) : undefined}
              onOpenInvoice={access.canManageInvoices ? (invoiceId) => setRoute({ name: "invoice", invoiceId, from: "invoices" }) : undefined}
            />
          ) : null}
          {safeRoute.name === "inbox" && access.canChat ? (
            <InboxScreen
              onOpen={(customerId) => setRoute({ name: "conversation", customerId, back: { name: "inbox" } })}
              onUnread={setInboxUnread}
              onNew={() => setRoute({ name: "newMessage" })}
            />
          ) : null}
          {safeRoute.name === "newMessage" && access.canChat ? (
            <NewMessagePicker onBack={() => setRoute({ name: "inbox" })} onPick={(customerId) => setRoute({ name: "conversation", customerId, back: { name: "inbox" } })} />
          ) : null}
          {safeRoute.name === "conversation" && access.canChat ? (
            <ConversationScreen
              key={safeRoute.customerId}
              customerId={safeRoute.customerId}
              jobId={safeRoute.jobId}
              estimateId={safeRoute.estimateId}
              backLabel={safeRoute.back.name === "inbox" ? "Inbox" : safeRoute.back.name === "job" ? "Job" : safeRoute.back.name === "estimate" ? "Estimate" : safeRoute.back.name === "customer" ? "Customer" : "Back"}
              onBack={() => setRoute(safeRoute.back)}
              onOpenJob={(jobId) => setRoute({ name: "job", jobId, from: "inbox" })}
              onOpenCustomer={(customerId) => setRoute({ name: "customer", customerId })}
              onChanged={() => void refreshInboxUnread()}
              onDeleted={() => { void refreshInboxUnread(); setRoute(safeRoute.back.name === "inbox" ? { name: "inbox" } : safeRoute.back); }}
            />
          ) : null}
        </View>
        {showQuickAdd ? <QuickAddButton onPress={() => setQuick({ prefill: null })} /> : null}
      </View>
      <QuickAddSheet visible={Boolean(quick)} kinds={quickKinds} prefill={quick?.prefill ?? null} onClose={() => setQuick(null)} onPick={pickQuickAdd} onFeedback={() => { setQuick(null); setFeedback({ screen: screenLabel(safeRoute.name), source: "+ button" }); }} />
      <FeedbackSheet visible={Boolean(feedback)} screen={feedback?.screen ?? ""} source={feedback?.source ?? ""} me={roleLabel ? { name: firstName || roleLabel, role: roleLabel } : null} onClose={() => setFeedback(null)} />
      {eventSheet ? (
        <EventSheet
          visible
          prefill={eventSheet.prefill}
          onClose={() => setEventSheet(null)}
          onDone={(message, day) => {
            setEventSheet(null);
            setScheduleFocus({ day, message });
            setScheduleKey((key) => key + 1);
            setRoute({ name: "schedule" });
          }}
        />
      ) : null}
      <View style={styles.tabBar}>
        <View style={styles.tabRow} accessibilityRole="tablist">
        {access.tabs.map((key) => {
          const tab = { key, label: MOBILE_TAB_LABEL[key] };
          const on = activeTabShown === tab.key;
          return (
            <Pressable
              key={tab.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              style={styles.tab}
              onPress={() => setRoute({ name: tab.key } as Route)}
              testID={`tab-${tab.key}`}
            >
              <TabIcon tab={key} active={on} badge={key === "jobs" ? todayJobs : key === "inbox" ? inboxUnread : key === "pipeline" ? newLeads : key === "more" ? issueCount : null} />
              <Text style={[styles.tabText, on && styles.tabTextOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{tab.label}</Text>
            </Pressable>
          );
        })}
        </View>
      </View>
    </SystemSafeArea>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  shell: { flex: 1, backgroundColor: colors.navy },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.paper },
  body: { flex: 1, backgroundColor: colors.paper },
  fill: { flex: 1 },
  content: { flex: 1, width: "100%", maxWidth: MAX_CONTENT_WIDTH, alignSelf: "center" },
  banner: { backgroundColor: colors.accent, paddingHorizontal: 16, paddingVertical: 10 },
  demoBar: { flexDirection: "row", alignItems: "center", backgroundColor: colors.navySoft, paddingHorizontal: 16, paddingVertical: 8, gap: 12 },
  demoBarText: { flex: 1, color: "#ffffff", fontFamily: fonts.bold, fontSize: 13 },
  demoExit: { backgroundColor: colors.accent, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 },
  demoExitText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 13 },
  bannerText: { color: colors.onAccent, fontFamily: fonts.bold, textAlign: "center" },
  tabBar: { backgroundColor: colors.navy, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.12)" },
  tabRow: { flexDirection: "row", width: "100%", maxWidth: 520, alignSelf: "center" },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 8, paddingBottom: 8, minHeight: 62, gap: 3 },
  tabMark: { height: 3, width: 36, borderRadius: 2, backgroundColor: "transparent", marginBottom: 9 },
  tabMarkOn: { backgroundColor: colors.accent },
  tabText: { color: colors.navyMuted, fontFamily: fonts.semibold, fontSize: 12, maxWidth: "100%", paddingHorizontal: 2 },
  tabTextOn: { color: colors.white, fontFamily: fonts.bold },
});
