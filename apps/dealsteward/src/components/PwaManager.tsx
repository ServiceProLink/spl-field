"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Download, Share, X } from "lucide-react";
import { getToken } from "@/lib/api";
import { captureInstallPrompt, getCapturedInstallPrompt, getPwaStatus, isIos, isStandalone, onInstallPromptChange, promptInstall, registerServiceWorker, syncSubscriptionOwner, type InstallPromptEvent } from "@/lib/pwa";


const DISMISS_KEY = "dealsteward_install_dismissed_at";
const DISMISS_DAYS = 14;

function recentlyDismissed(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

/**
 * Registers the service worker and shows the "Install app" prompt when DEALSTEWARD_PWA is on.
 * Android/Chrome: uses beforeinstallprompt. iPhone/iPad: shows Add to Home Screen steps.
 */
export function PwaManager() {
  const path = usePathname();
  const [enabled, setEnabled] = useState(false);
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null);
  const [iosHelp, setIosHelp] = useState(false);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    let cancelled = false;
    captureInstallPrompt();
    getPwaStatus().then((status) => {
      if (cancelled) return;
      if (status.enabled === false) {
        // The server says the flag is off: remove any service worker left from earlier testing.
        setEnabled(false);
        if ("serviceWorker" in navigator) {
          navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => { if (r.active?.scriptURL.endsWith("/sw.js")) void r.unregister(); })).catch(() => undefined);
        }
        return;
      }
      // Unknown (offline or signed out): leave the service worker and its push subscription alone.
      if (status.enabled !== true) return;
      setEnabled(true);
      void registerServiceWorker().then(() => syncSubscriptionOwner(status.vapidPublicKey));
      setHidden(recentlyDismissed() || isStandalone());
      setIosHelp(isIos() && !isStandalone());
    });
    setDeferred(getCapturedInstallPrompt());
    const off = onInstallPromptChange(() => setDeferred(getCapturedInstallPrompt()));
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type === "dealsteward-push-subscription-changed") void getPwaStatus().then((s) => syncSubscriptionOwner(s.vapidPublicKey, { force: true }));
    };
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      off();
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("message", onMessage);
    };
    // Re-check after sign-in, which moves from /login without reloading the layout.
  }, [path]);

  if (!enabled || hidden || isStandalone()) return null;
  if (!getToken() || path === "/login") return null;
  const canPrompt = Boolean(deferred);
  if (!canPrompt && !iosHelp) return null;
  // The alert settings page has its own install section.
  if (path.startsWith("/m/notifications")) return null;
  // Keep public homeowner pages free of agent install prompts.
  if (/^\/(seller-readiness|military-move|cash-offer|homeowner-portal|inherited-home|prep-planner|farm-qr)\//.test(path) || /^\/(cash-offer|homeowner-portal|inherited-home|prep-planner|farm-qr)/.test(path)) return null;

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* ignore */ }
    setHidden(true);
  };

  return (
    <div className="fixed inset-x-3 z-40 mx-auto max-w-md rounded-2xl border border-line bg-panel p-4 shadow-[0_12px_32px_rgba(16,20,24,0.18)] md:hidden" style={{ bottom: "calc(8.6rem + env(safe-area-inset-bottom))" }} role="dialog" aria-label="Install DealSteward" data-testid="install-prompt">
      <div className="flex items-start gap-3">
        <img src="/icons/icon-192.png" alt="" width={44} height={44} className="h-11 w-11 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold text-ink">Install DealSteward</p>
          {canPrompt ? (
            <p className="mt-0.5 text-[13px] leading-5 text-muted">Add it to your home screen to open your leads in one tap and get alerts for new seller leads.</p>
          ) : (
            <p className="mt-0.5 text-[13px] leading-5 text-muted" data-testid="install-ios-steps">
              On iPhone or iPad, tap <Share size={14} className="inline align-[-2px]" aria-label="Share" /> <strong>Share</strong>, then <strong>Add to Home Screen</strong>. Open it from the home screen to turn on lead alerts.
            </p>
          )}
        </div>
        <button type="button" onClick={dismiss} aria-label="Not now" className="-mr-1 -mt-1 rounded-md p-1 text-muted" data-testid="install-dismiss"><X size={18} /></button>
      </div>
      {canPrompt ? (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            data-testid="install-button"
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-teal px-4 py-2.5 text-[14px] font-semibold text-white"
            onClick={async () => {
              if (!deferred) return;
              const outcome = await promptInstall();
              setDeferred(null);
              if (outcome === "accepted") setHidden(true);
            }}
          >
            <Download size={16} /> Install app
          </button>
          <button type="button" onClick={dismiss} className="rounded-xl border border-line px-4 py-2.5 text-[14px] font-medium text-ink">Not now</button>
        </div>
      ) : null}
    </div>
  );
}
