"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, BellRing, Download, Share } from "lucide-react";
import { api } from "@/lib/api";
import type { PwaStatus } from "@/lib/pwa";
import { captureInstallPrompt, currentSubscription, disablePush, enablePush, getCapturedInstallPrompt, isIos, isStandalone, onInstallPromptChange, promptInstall, pushSupported, registerServiceWorker, syncSubscriptionOwner, watchPwaStatus } from "@/lib/pwa";

type Settings = { enabled: boolean; quietHoursEnabled: boolean; quietStart: string; quietEnd: string; timeZone: string };
type SettingsResponse = { settings: Settings; devices: number; pushConfigured: boolean; vapidPublicKey: string | null };

export default function NotificationSettingsPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [supported, setSupported] = useState(true);
  const [iosNeedsInstall, setIosNeedsInstall] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [installEvent, setInstallEvent] = useState<(Event & { prompt: () => Promise<void> }) | null>(null);
  const [statusUnknown, setStatusUnknown] = useState(false);
  const [statusWatch, setStatusWatch] = useState<{ retry: () => void } | null>(null);
  const retryStatus = () => statusWatch?.retry();

  useEffect(() => {
    captureInstallPrompt();
    setInstallEvent(getCapturedInstallPrompt());
    let alive = true;
    const load = async (s: PwaStatus) => {
      if (!alive) return;
      if (s.enabled === null) {
        setStatusUnknown(true);
        return;
      }
      setStatusUnknown(false);
      setEnabled(s.enabled);
      if (!s.enabled) return;
      await registerServiceWorker();
      setSupported(pushSupported());
      setIosNeedsInstall(isIos() && !isStandalone());
      const hasSub = Boolean(await currentSubscription());
      // Re-save this phone for the signed-in agent, so a phone someone else used stops alerting them.
      setSubscribed(hasSub ? await syncSubscriptionOwner(s.vapidPublicKey, { force: true }) : false);
      try {
        setData(await api<SettingsResponse>("/dealsteward/pwa/push/settings"));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load settings.");
      }
    };
    const watch = watchPwaStatus((s) => void load(s));
    setStatusWatch(watch);
    const off = onInstallPromptChange(() => setInstallEvent(getCapturedInstallPrompt()));
    return () => {
      alive = false;
      watch.stop();
      off();
    };
  }, []);

  async function save(patch: Partial<Settings>) {
    setError("");
    try {
      setData(await api<SettingsResponse>("/dealsteward/pwa/push/settings", { method: "PUT", body: JSON.stringify(patch) }));
      setMessage("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    }
  }

  async function turnOn() {
    if (!data?.vapidPublicKey) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await enablePush(data.vapidPublicKey);
      setSubscribed(true);
      setData(await api<SettingsResponse>("/dealsteward/pwa/push/settings"));
      setMessage("Lead alerts are on for this phone.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn on alerts.");
    } finally {
      setBusy(false);
    }
  }

  async function turnOffDevice() {
    setBusy(true);
    setError("");
    try {
      await disablePush();
      setSubscribed(false);
      setData(await api<SettingsResponse>("/dealsteward/pwa/push/settings"));
      setMessage("This phone will not get lead alerts.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn off alerts.");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setError("");
    setMessage("");
    try {
      const r = await api<{ sent: number }>("/dealsteward/pwa/push/test", { method: "POST" });
      setMessage(r.sent > 0 ? "Test alert sent." : "No device received the test alert.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a test alert.");
    }
  }

  if (enabled === false) return <p className="mx-auto mt-8 max-w-md text-center text-sm text-muted" data-testid="pwa-off">The DealSteward phone app is not turned on yet.</p>;
  if (statusUnknown && enabled === null) return <div className="mx-auto mt-8 max-w-md text-center" data-testid="pwa-unknown">
        <p className="text-sm text-muted">Could not reach DealSteward. Check your connection and try again.</p>
        <button type="button" onClick={retryStatus} className="mt-3 rounded-xl bg-teal px-5 py-2.5 text-[14px] font-semibold text-white" data-testid="pwa-retry">Try again</button>
      </div>;
  const s = data?.settings;

  return (
    <div className="mx-auto w-full min-w-0 max-w-xl pb-6" data-testid="notification-settings">
      <div className="flex items-center gap-2 pt-4">
        <Link href="/m/leads" className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-panel" aria-label="Back to leads"><ArrowLeft size={18} /></Link>
        <span className="text-[14px] font-medium text-muted">Leads</span>
      </div>
      <h1 className="mt-4 text-[22px] font-semibold tracking-[-0.02em] text-ink">Lead alerts</h1>
      <p className="mt-1 text-[13px] text-muted">Get a phone notification when a new seller lead comes in from any of your seller tools.</p>

      {error ? <p className="mt-3 text-sm text-coral" data-testid="alert-error">{error}</p> : null}
      {message ? <p className="mt-3 text-sm text-teal" data-testid="alert-message">{message}</p> : null}

      <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="device-alerts">
        <p className="text-[15px] font-semibold text-ink">This phone</p>
        {iosNeedsInstall ? (
          <p className="mt-1 text-[13px] leading-5 text-muted" data-testid="ios-install-note">
            On iPhone and iPad, alerts only work after DealSteward is added to the Home Screen (iOS 16.4 or newer). Tap <Share size={14} className="inline align-[-2px]" aria-label="Share" /> Share, then Add to Home Screen, and open DealSteward from there.
          </p>
        ) : null}
        {!supported && !iosNeedsInstall ? <p className="mt-1 text-[13px] text-muted">This browser does not support push notifications.</p> : null}
        {data && !data.pushConfigured ? <p className="mt-1 text-[13px] text-muted" data-testid="push-not-configured">Push alerts are not set up on the server yet.</p> : null}
        <p className="mt-1 text-[13px] text-muted" data-testid="device-state">
          {subscribed ? "Alerts are on for this phone." : "Alerts are off for this phone."}
          {data ? ` ${data.devices} device${data.devices === 1 ? "" : "s"} saved.` : ""}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {subscribed ? (
            <>
              <button type="button" onClick={() => void sendTest()} className="flex items-center gap-2 rounded-xl bg-teal px-4 py-2.5 text-[14px] font-semibold text-white" data-testid="send-test-alert"><BellRing size={16} /> Send test alert</button>
              <button type="button" onClick={() => void turnOffDevice()} disabled={busy} className="rounded-xl border border-line px-4 py-2.5 text-[14px] font-medium text-ink" data-testid="disable-device-alerts">Turn off on this phone</button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void turnOn()}
              disabled={busy || !supported || !data?.pushConfigured || iosNeedsInstall}
              className="flex items-center gap-2 rounded-xl bg-teal px-4 py-2.5 text-[14px] font-semibold text-white disabled:opacity-50"
              data-testid="enable-device-alerts"
            >
              <BellRing size={16} /> Turn on lead alerts
            </button>
          )}
        </div>
      </section>

      {s ? (
        <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="alert-preferences">
          <label className="flex items-center justify-between gap-3">
            <span>
              <span className="block text-[15px] font-semibold text-ink">New seller lead alerts</span>
              <span className="block text-[12px] text-muted">Applies to all your phones.</span>
            </span>
            <input type="checkbox" role="switch" checked={s.enabled} onChange={(e) => void save({ enabled: e.target.checked })} className="h-6 w-6 accent-[#0f6e62]" data-testid="alerts-enabled" />
          </label>

          <div className="mt-4 border-t border-line pt-4">
            <label className="flex items-center justify-between gap-3">
              <span>
                <span className="block text-[15px] font-semibold text-ink">Quiet hours</span>
                <span className="block text-[12px] text-muted">No lead alerts during these hours ({s.timeZone.replace("_", " ")}).</span>
              </span>
              <input type="checkbox" role="switch" checked={s.quietHoursEnabled} onChange={(e) => void save({ quietHoursEnabled: e.target.checked })} className="h-6 w-6 accent-[#0f6e62]" data-testid="quiet-enabled" />
            </label>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className="text-[13px] text-muted">
                From
                <input type="time" value={s.quietStart} disabled={!s.quietHoursEnabled} onChange={(e) => e.target.value && void save({ quietStart: e.target.value })} className="mt-1 block w-full rounded-xl border border-line bg-paper px-3 py-2 text-[15px] text-ink disabled:opacity-50" data-testid="quiet-start" />
              </label>
              <label className="text-[13px] text-muted">
                Until
                <input type="time" value={s.quietEnd} disabled={!s.quietHoursEnabled} onChange={(e) => e.target.value && void save({ quietEnd: e.target.value })} className="mt-1 block w-full rounded-xl border border-line bg-paper px-3 py-2 text-[15px] text-ink disabled:opacity-50" data-testid="quiet-end" />
              </label>
            </div>
            <p className="mt-2 text-[12px] text-muted">Leads that come in during quiet hours still appear in your lead inbox.</p>
          </div>
        </section>
      ) : null}

      <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="install-section">
        <p className="text-[15px] font-semibold text-ink">Install DealSteward</p>
        {isStandalone() ? (
          <p className="mt-1 text-[13px] text-muted">You are using the installed app.</p>
        ) : isIos() ? (
          <p className="mt-1 text-[13px] leading-5 text-muted">Tap <Share size={14} className="inline align-[-2px]" aria-label="Share" /> Share, then <strong>Add to Home Screen</strong>.</p>
        ) : installEvent ? (
          <button type="button" onClick={() => void promptInstall()} className="mt-2 flex items-center gap-2 rounded-xl border border-teal px-4 py-2.5 text-[14px] font-semibold text-teal" data-testid="settings-install-button"><Download size={16} /> Install app</button>
        ) : (
          <p className="mt-1 text-[13px] text-muted">Use your browser menu and choose Install app or Add to Home screen.</p>
        )}
      </section>
    </div>
  );
}
