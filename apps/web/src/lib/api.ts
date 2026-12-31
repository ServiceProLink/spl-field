import type { JobStatus } from "@serviceprolink/shared";
import { markDemoSignedOut } from "@/lib/demo-sign-out";
import { isCustomVisualizerHostname } from "@/lib/public-visualizer-host";

export const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4310";
/** Public demo build only. Live images build with this unset. */
export const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === "1";

/** fetch that gives up after `ms` instead of spinning forever when the server is asleep or stuck. */
export async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 20000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: init.signal ?? controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const WAKE_MESSAGE = "The server didn't answer in time (it may be waking up). Wait a few seconds and try again.";

export async function enterDemo(as?: string | null): Promise<string> {
  const role = as === "dispatcher" || as === "crew" ? `?as=${as}` : "";
  let lastError: Error | null = null;
  // The demo server can take a little while to wake; retry a few times before showing an error.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetchWithTimeout(`${API_URL}/auth/demo${role}`, { method: "POST" }, 20000);
      const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
      if (response.ok && data.token) {
        localStorage.setItem("spl.token", data.token);
        return data.token;
      }
      lastError = new Error(data.error?.message || "The demo is not available right now.");
      if (response.status < 500) break;
    } catch {
      lastError = new Error(WAKE_MESSAGE);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw lastError ?? new Error(WAKE_MESSAGE);
}

/** Public no-signup demo company (GB-118) facts from POST /auth/public-demo and GET /auth/me. */
export type PublicDemoInfo = { companyName: string; resetsNightly: boolean; resetTime: string; textingAndEmailOff: boolean; signupUrl: string; aiDailyCap: number };
export const PUBLIC_DEMO_SIGNUP_URL = "https://joinserviceprolink.com";

/** Live site: enter the public sample company (no email, phone or password). Retries while the API wakes. */
export async function enterPublicDemo(): Promise<string> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetchWithTimeout(`${API_URL}/auth/public-demo`, { method: "POST" }, 20000);
      const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
      if (response.ok && data.token) {
        localStorage.setItem("spl.token", data.token);
        return data.token;
      }
      lastError = new Error(data.error?.message || "The demo is not available right now.");
      if (response.status < 500) break;
    } catch {
      lastError = new Error(WAKE_MESSAGE);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw lastError ?? new Error(WAKE_MESSAGE);
}

export type Job = {
  id: string;
  number: string;
  title: string;
  status: JobStatus;
  workType: string;
  areaType: string | null;
  squareFootage: number | null;
  color: string | null;
  salesNotes: string | null;
  gateCode: string | null;
  monetaryValue: number | null;
  pipelineStage?: string | null;
  assigneeName?: string | null;
  assigneeUserId?: string | null;
  assigneeUserIds?: string[];
  assignees?: { id: string; name: string }[];
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  startedAt: string | null;
  completedAt: string | null;
  source: string;
  leadSource?: string | null;
  serviceType?: string | null;
  needsAttentionReason: string | null;
  ghlOpportunityId: string | null;
  ghlAppointmentId: string | null;
  customer: {
    id: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    email: string | null;
    smsOptedOut: boolean;
    ghlContactId: string | null;
  };
  crew: { id: string; name: string } | null;
  office: { id: string; name: string } | null;
  checklist: { total: number; complete: number };
  updatedAt: string;
};

export type Crew = {
  id: string;
  name: string;
  officeName: string | null;
  leadName: string | null;
  members: { id: string; name: string; role: string }[];
};

/** Present when a list was asked for with ?limit= (see the API pageOf helper). */
export type ListPage = { total: number; limit: number; offset: number; nextOffset: number | null };

export type Access = { mode: "full" | "read_only" | "closed"; reason: string | null; code: string | null };
export type Membership = { companyId: string; companyName: string; role: string; current?: boolean };

export type Session = {
  token: string;
  user: { id: string; name: string; email: string; role: string; mustChangePassword?: boolean };
  company: { id?: string; name: string; timezone: string };
  ghlMode: "mock" | "live";
  features?: { ai: boolean; ask?: boolean; askMode?: "full" | "help" | "off"; phase2?: boolean; finance: boolean; office: boolean; platformAdmin?: boolean; feedbackInbox?: boolean };
  /** The signed-in person's Team-page switches (from GET /auth/me). Used only to hide what the API would refuse. */
  permissions?: Partial<Record<import("@serviceprolink/shared").MobilePermissionKey, boolean>>;
  access?: Access;
  /** Office roles only, while the company is on the free trial. */
  trial?: { started: boolean; active: boolean; daysLeft: number; endsAt: string | null; cardRequired: boolean; cardOnFile: boolean; cancelScheduled: boolean } | null;
  memberships?: Membership[];
  onboarding?: { steps: { key: string; done: boolean; skipped: boolean; optional?: boolean }[]; done: boolean; selfServe: boolean } | null;
  /** Owner only. show = the "Set up payments" reminder is due (Stripe not ready yet). */
  payments?: { mode: "demo" | "stripe" | "off"; connected: boolean; ready: boolean; show: boolean; pendingVerification: boolean } | null;
  /** Set only inside the public no-signup demo company: show the demo bar. */
  publicDemo?: PublicDemoInfo | null;
};

/** Demo only: enter one of the sample companies as its owner. */
export async function enterDemoCompany(companyId: string): Promise<string> {
  const response = await fetchWithTimeout(`${API_URL}/auth/demo?company=${encodeURIComponent(companyId)}`, { method: "POST" });
  const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
  if (!response.ok || !data.token) throw new Error(data.error?.message || "That sample company isn't available.");
  localStorage.setItem("spl.token", data.token);
  return data.token;
}

/** Paths that render without the signed-in shell. Custom visualizer hosts rewrite `/` to `/v/<slug>`, so `/` stays public there. */
export function isPublicPath(path: string, host?: string | null): boolean {
  const pathname = (path.split("?")[0] || "/").replace(/\/+$/, "") || "/";
  if (isCustomVisualizerHostname(host) && (pathname === "/" || pathname.startsWith("/v/"))) return true;
  return (
    pathname === "/login" ||
    pathname === "/demo" ||
    pathname === "/privacy" ||
    pathname.startsWith("/privacy/") ||
    pathname === "/terms" ||
    pathname === "/signup" ||
    pathname === "/delete-account" ||
    pathname.startsWith("/invite/") ||
    pathname.startsWith("/e/") ||
    pathname.startsWith("/portal/") ||
    pathname.startsWith("/pay/") ||
    pathname.startsWith("/track/") ||
    pathname.startsWith("/terms/") ||
    pathname.startsWith("/v/") ||
    pathname.startsWith("/m/") ||
    pathname.startsWith("/co/") ||
    pathname.startsWith("/unsubscribe/")
  );
}

export function browserPublicHost(): string | null {
  if (typeof window === "undefined") return null;
  return window.location.hostname;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("spl.token");
}

const inflight = new Map<string, Promise<unknown>>();
const pendingPasswordChanges = new Map<string, Promise<void>>();

export function clearApiCache(): void {
  inflight.clear();
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const token = getToken();
  const cacheKey = `${token ?? ""}|${path}`;
  if (method === "GET") {
    const pending = inflight.get(cacheKey);
    if (pending) return pending as Promise<T>;
  } else if (path !== "/media/signed-urls") {
    clearApiCache();
  }
  const passwordChange = method === "POST" && path === "/auth/password" && token;
  let finishPasswordChange: () => void = () => {};
  if (passwordChange) {
    pendingPasswordChanges.set(token, new Promise<void>((resolve) => { finishPasswordChange = resolve; }));
  }
  const request = (async () => {
    let response: Response;
    try {
      response = await fetchWithTimeout(`${API_URL}${path}`, {
        ...init,
        headers: {
          ...(init?.body ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(init?.headers || {}),
        },
      }, 45000);
    } catch {
      throw new ApiError(DEMO_MODE ? WAKE_MESSAGE : "Can't reach the ServiceProLink API. Check your connection and try again.", 0);
    }
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string; code?: string }; token?: string };
    if (response.ok && path === "/auth/password" && method === "POST" && typeof data?.token === "string" && data.token) {
      // Keep the session that changed the password signed in, unless another tab has since changed sessions.
      if (token && localStorage.getItem("spl.token") === token) {
        localStorage.setItem("spl.token", data.token);
        clearApiCache();
      }
    }
    const wrongPassword = data.error?.code === "BAD_LOGIN" || data.error?.code === "BAD_PASSWORD";
    if (response.status === 401 && token && !passwordChange && !wrongPassword) {
      const pending = pendingPasswordChanges.get(token);
      if (pending) await pending;
    }
    const currentToken = typeof window === "undefined" ? null : localStorage.getItem("spl.token");
    const replaced = Boolean(token && currentToken && currentToken !== token);
    if (response.status === 401 && !path.startsWith("/auth/login") && !replaced && !wrongPassword) {
      localStorage.removeItem("spl.token");
      clearApiCache();
      // Demo: a dead session must not bounce straight back into the demo from /login.
      if (DEMO_MODE) markDemoSignedOut();
      if (!isPublicPath(window.location.pathname, window.location.hostname) && window.location.pathname !== "/login") {
        window.location.href = DEMO_MODE ? "/login?signedout=1" : "/login";
      }
    }
    if (!response.ok) throw new ApiError(data.error?.message || "Request failed.", response.status);
    return data as T;
  })();
  if (method === "GET") inflight.set(cacheKey, request);
  try {
    return await request;
  } finally {
    if (method === "GET") inflight.delete(cacheKey);
    if (passwordChange) {
      pendingPasswordChanges.delete(token);
      finishPasswordChange();
    }
  }
}

/** Whether public self-serve signup is open (API /public/plans). Live is invite-only; the demo is open. null while loading. */
export const SIGNUP_CLOSED_TEXT = "ServiceProLink is invite-only right now. To get started, contact us at";
export const SUPPORT_EMAIL = "admin@serviceprolink.io";
export const SUPPORT_PHONE = "(844) 484-3800";
export const SUPPORT_PHONE_TEL = "+18444843800";
export const DEMO_WEB_URL = process.env.NEXT_PUBLIC_DEMO_WEB_URL || "https://spl-field-demo-web.fly.dev/login";
export async function fetchSignupOpen(): Promise<boolean> {
  try {
    const response = await fetch(`${API_URL}/public/plans`);
    const data = (await response.json()) as { signupOpen?: boolean };
    return data.signupOpen !== false;
  } catch {
    return DEMO_MODE;
  }
}
