const PRODUCTION_API_URL = "https://serviceprolink-api.fly.dev";
const configuredApi = process.env.NEXT_PUBLIC_API_URL?.trim() ?? "";
const loopback = !configuredApi || configuredApi.includes("localhost") || configuredApi.includes("127.0.0.1");
export const API_URL = process.env.NODE_ENV === "production"
  ? (loopback ? PRODUCTION_API_URL : configuredApi)
  : (configuredApi || "http://127.0.0.1:4310");

const TOKEN_KEY = "dealsteward_token";

export function getToken(): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const token = getToken();
  if (token) headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(`${API_URL}${path}`, { ...init, headers });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!response.ok) {
    const message = (data as { error?: { message?: string } } | null)?.error?.message || response.statusText;
    throw new ApiError(message, response.status);
  }
  return data as T;
}

/** Fetches a deal PDF with the session token and returns a blob URL the browser can show. */
export async function fetchPdfBlob(path: string): Promise<string> {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(`${API_URL}${path}`, { headers });
  if (!response.ok) throw new Error("Could not open that file.");
  const bytes = await response.arrayBuffer();
  return URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || "");
      resolve(value.slice(value.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export type Deal = {
  id: string;
  side: string;
  propertyAddress: string;
  parcelId: string | null;
  mlsNumber: string | null;
  stage: string;
  purchasePrice: number | null;
  effectiveDate: string | null;
  closingDate: string | null;
  beds?: number | null;
  baths?: number | null;
  status: string;
  fileReview?: string;
  leadSource?: string | null;
};

export type Party = {
  id: string;
  role: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  smsConsentStatus: string;
  smsConsentSource: string | null;
  smsConsentAt: string | null;
  smsOptedOutAt: string | null;
  followUp?: { missingPhone: boolean; missingEmail: boolean; label: string | null };
};

export type Deadline = { id: string; type: string; dueDate: string; status: string; basis: string | null; reminderSentAt: string | null };
export type CheckItem = { id: string; label: string; done: boolean };
export type Warning = { code: string; message: string; field?: string; addendum?: string };
export type Contract = {
  id: string;
  version: number;
  extractedFields: Record<string, string>;
  warnings: Warning[];
  approvalStatus: string;
  renderedPdfUrl: string | null;
  approvedAt: string | null;
};
export type Template = { id: string; name: string; formVersion: string | null; active: boolean; fieldSchema: { name: string; type: string; required: boolean }[] };
export type Pack = {
  id: string;
  publicRemarks: string | null;
  brokerRemarks: string | null;
  featureHighlights: string[];
  photoOrder: { room: string; caption: string; filename: string }[];
  mlsFieldMap: Record<string, string>;
  approvalStatus: string;
  kit?: { mlsRemarks: string; posts: { network: string; text: string }[]; flyer: string; openHouseInvite: string; flags: { phrase: string; reason: string }[]; sourceLabel: string } | null;
};
export type Thread = { party: Party; messages: { id: string; direction: string; channel: string; body: string; status: string; aiDraft: boolean; createdAt: string }[] };
