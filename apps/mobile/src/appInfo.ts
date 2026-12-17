import Constants from "expo-constants";
import { Platform } from "react-native";

/** App details shown in More → About and the footer. Nothing here is invented: version and build come from app.json at build time. */
export const APP_NAME = "SPL Field";
export const COMPANY_LEGAL_NAME = "Service Pro Link LLC";
/** Dec 16, 2026: the web app pages, built from the same shared legal text as the app (packages/shared/src/legal.ts). */
export const PRIVACY_URL = "https://serviceprolink-web.fly.dev/privacy";
export const TERMS_URL = "https://serviceprolink-web.fly.dev/terms";

type Extra = { supportEmail?: string; supportPhone?: string };
const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

/** The support email already used on the web app. */
export const SUPPORT_EMAIL = extra.supportEmail || "admin@serviceprolink.io";
/** SPL support line, confirmed by Michael Dec 7, 2026. If it is ever blank, the app hides "Call support" and keeps "Email support". */
export const SUPPORT_PHONE = (extra.supportPhone ?? "(844) 484-3800").trim();
export const supportTel = () => `tel:${SUPPORT_PHONE.replace(/[^\d+]/g, "")}`;

export const DEMO_BUILD = process.env.EXPO_PUBLIC_DEMO_MODE === "1";

export function appVersion(): string {
  return Constants.expoConfig?.version || "1.0.0";
}

export function buildNumber(): string {
  const cfg = Constants.expoConfig;
  if (Platform.OS === "ios") return String(cfg?.ios?.buildNumber ?? "");
  if (Platform.OS === "android") return String(cfg?.android?.versionCode ?? "");
  return "";
}

const ANDROID_RELEASE: Record<number, string> = { 29: "10", 30: "11", 31: "12", 32: "12L", 33: "13", 34: "14", 35: "15", 36: "16" };

export function osLabel(): string {
  if (Platform.OS === "ios") return `iOS ${String(Platform.Version)}`;
  if (Platform.OS === "android") {
    const api = Number(Platform.Version);
    return ANDROID_RELEASE[api] ? `Android ${ANDROID_RELEASE[api]}` : `Android (API ${api})`;
  }
  return "Web";
}

export const footerLine = () => `${APP_NAME} v${appVersion()} | ${osLabel()}`;
