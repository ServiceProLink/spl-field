"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";

type Note = { key: string; channel: string; name: string; group: string; enabled: boolean; locked: boolean; subject: string | null; body: string };

export default function NotificationsPage() {
  const [rows, setRows] = useState<Note[]>([]);
  const [editing, setEditing] = useState<Note | null>(null);
  const [message, setMessage] = useState("");

  function load() {
    api<{ notifications: Note[] }>("/settings/notifications").then((data) => setRows(data.notifications)).catch(() => setRows([]));
  }
  useEffect(() => { load(); }, []);

  const groups = ["Jobs", "Estimates", "Invoices", "Reviews", "Team"];
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <h1 className="text-2xl font-medium">Notifications</h1>
        <p className="text-xs text-muted">Customer messages stay in the outbox while outbound is off. Nothing is texted or emailed.</p>
        {groups.map((group) => (
          <section key={group} className="mt-4 rounded-lg border border-line bg-white">
            <h2 className="border-b border-line px-3 py-2 text-sm font-medium">{group}</h2>
            {rows.filter((row) => row.group === group).map((row) => (
              <div key={`${row.key}-${row.channel}`} className="flex items-center justify-between gap-3 border-b border-line px-3 py-2 last:border-0">
                <div>
                  <p className="text-[12px] font-medium">{row.name} · {row.channel}</p>
                  <p className="text-[11px] text-muted">{row.body}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    className={`h-5 w-9 rounded-full ${row.enabled ? "bg-accent" : "bg-line"} ${row.locked ? "opacity-70" : ""}`}
                    type="button"
                    aria-label={`${row.name} ${row.channel}`}
                    onClick={() => {
                      if (row.locked && row.enabled) return;
                      void api(`/settings/notifications/${row.key}/${row.channel}`, { method: "PATCH", body: JSON.stringify({ enabled: !row.enabled }) }).then(load);
                    }}
                  />
                  <button className="text-[11px] text-accent" type="button" onClick={() => setEditing(row)}>Edit</button>
                </div>
              </div>
            ))}
          </section>
        ))}
        {editing ? (
          <form
            className="mt-4 rounded-lg border border-line bg-white p-4"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void api(`/settings/notifications/${editing.key}/${editing.channel}`, {
                method: "PATCH",
                body: JSON.stringify({ subject: form.get("subject"), body: form.get("body") }),
              }).then(() => { setMessage("Template saved. Customer sends still wait on the outbound guard."); setEditing(null); load(); });
            }}
          >
            <h2 className="text-sm font-medium">Edit {editing.name}</h2>
            <p className="text-[11px] text-muted">Variables: {"{Company Name}"} {"{Company Phone}"} {"{Customer First Name}"} {"{Estimate Number}"} {"{Technician First Name}"} {"{Appointment Date}"} {"{Arrival Window}"} {"{Service Address}"} {"{Job Date}"} {"{Job Time}"}. Reminder send times are in Appointment reminders.</p>
            {editing.subject !== null ? <input name="subject" className="mt-2 h-8 w-full rounded-full border border-line px-3 text-xs" defaultValue={editing.subject ?? ""} /> : null}
            <textarea name="body" className="mt-2 min-h-24 w-full rounded-md border border-line p-2 text-xs" defaultValue={editing.body} />
            <Button className="mt-2" type="submit">Save</Button>
            {message ? <p className="mt-2 text-xs">{message}</p> : null}
          </form>
        ) : null}
      </div>
    </div>
  );
}
