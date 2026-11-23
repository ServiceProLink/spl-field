import type { JobStatus } from "@serviceprolink/shared";

export const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4310";
/** Public demo build only. Live images build with this unset. */
export const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === "1";

export async function enterDemo(as?: string | null): Promise<string> {
  const role = as === "dispatcher" || as === "crew" ? `?as=${as}` : "";
  const response = await fetch(`${API_URL}/auth/demo${role}`, { method: "POST" });
  const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
  if (!response.ok || !data.token) throw new Error(data.error?.message || "The demo is not available right now.");
  localStorage.setItem("spl.token", data.token);
  return data.token;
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

export type Access = { mode: "full" | "read_only" | "closed"; reason: string | null; code: string | null };
export type Membership = { companyId: string; companyName: string; role: string; current?: boolean };

export type Session = {
  token: string;
  user: { id: string; name: string; email: string; role: string; mustChangePassword?: boolean };
  company: { id?: string; name: string; timezone: string };
  ghlMode: "mock" | "live";
  features?: { ai: boolean; phase2?: boolean; finance: boolean; office: boolean; platformAdmin?: boolean; feedbackInbox?: boolean };
  access?: Access;
  memberships?: Membership[];
  onboarding?: { steps: { key: string; done: boolean; skipped: boolean; optional?: boolean }[]; done: boolean; selfServe: boolean } | null;
};

/** Demo only: enter one of the sample companies as its owner. */
export async function enterDemoCompany(companyId: string): Promise<string> {
  const response = await fetch(`${API_URL}/auth/demo?company=${encodeURIComponent(companyId)}`, { method: "POST" });
  const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
  if (!response.ok || !data.token) throw new Error(data.error?.message || "That sample company isn't available.");
  localStorage.setItem("spl.token", data.token);
  return data.token;
}

/** Paths that render without the signed-in shell. */
export function isPublicPath(path: string): boolean {
  return (
    path === "/login" ||
    path === "/privacy" ||
    path === "/terms" ||
    path === "/signup" ||
    path === "/delete-account" ||
    path.startsWith("/invite/") ||
    path.startsWith("/e/") ||
    path.startsWith("/pay/") ||
    path.startsWith("/terms/")
  );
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

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init?.headers || {}),
      },
    });
  } catch {
    throw new ApiError("Can't reach the ServiceProLink API. Start it and try again.", 0);
  }
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  if (response.status === 401 && !path.startsWith("/auth/login")) {
    localStorage.removeItem("spl.token");
    if (window.location.pathname !== "/login") window.location.href = "/login";
  }
  if (!response.ok) throw new ApiError(data.error?.message || "Request failed.", response.status);
  return data as T;
}
