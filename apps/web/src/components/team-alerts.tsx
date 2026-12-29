"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Alert = { id: string; kind: string; refId: string | null; title: string; body: string; createdAt: string; read: boolean };

export function TeamAlertsBell() {
  const [open, setOpen] = useState(false);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let live = true;
    const load = () => {
      api<{ alerts: Alert[]; unread: number }>("/alerts")
        .then((data) => {
          if (!live) return;
          setAlerts(data.alerts);
          setUnread(data.unread);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div className="relative">
      <button
        type="button"
        className="relative rounded-full border border-line px-3 py-1.5 text-[11px] font-semibold"
        data-testid="team-alerts-bell"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
          if (!open && unread) void api("/alerts/read", { method: "POST", body: "{}" }).then(() => setUnread(0)).catch(() => undefined);
        }}
      >
        Alerts
        {unread ? <span className="ml-1 rounded-full bg-accent px-1.5 text-[10px] text-white">{unread}</span> : null}
      </button>
      {open ? (
        <div className="fixed right-4 top-14 z-50 w-80 rounded-lg border border-line bg-white p-2 shadow-lg" data-testid="team-alerts-panel">
          <p className="px-2 py-1 text-[10px] font-semibold uppercase text-muted">Team alerts</p>
          {alerts.length === 0 ? <p className="px-2 py-3 text-xs text-muted">No alerts yet.</p> : null}
          <ul className="max-h-[70vh] overflow-y-auto">
            {alerts.slice(0, 12).map((alert) => (
              <li key={alert.id} className="border-t border-line px-2 py-2 text-xs" data-testid={`team-alert-${alert.kind}`}>
                <p className="font-semibold">{alert.title}</p>
                <p className="text-muted">{alert.body}</p>
                {alert.refId && (alert.kind === "lightning_stop_work" || alert.kind === "lightning_all_clear" || alert.kind.startsWith("job_")) ? (
                  <Link href={`/jobs/${alert.refId}`} className="font-semibold text-accent">Open job</Link>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
