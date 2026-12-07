"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";

const KEYS = [
  ["add_edit_jobs", "Add and edit jobs"],
  ["delete_jobs", "Delete and cancel jobs"],
  ["see_prices", "Take payments and see prices"],
  ["see_contact", "See customer phone and email"],
  ["chat_customers", "Chat with customers"],
  ["edit_customers", "See and edit the customer list"],
  ["update_company", "Update company account info"],
  ["see_full_schedule", "Show the full schedule"],
  ["edit_footer", "Edit the message on an invoice"],
  ["see_margins", "See job costing margins"],
  ["manage_price_book", "View and manage the price book"],
  ["see_all_estimates", "See all estimates (sales estimators)"],
] as const;

type Member = { id: string; name: string; email: string; role: string; color: string | null; permissions: Record<string, boolean> };

const ROLE = [
  ["owner", "Admin / Owner"],
  ["dispatcher", "Office staff"],
  ["crew_member", "Field tech"],
] as const;

export default function RolesPage() {
  const [members, setMembers] = useState<Member[]>([]);
  const [current, setCurrent] = useState<Member | null>(null);
  const [message, setMessage] = useState("");

  function load() {
    api<{ members: Member[] }>("/team").then((data) => {
      setMembers(data.members);
      setCurrent((previous) => data.members.find((item) => item.id === previous?.id) ?? data.members[0] ?? null);
    }).catch(() => setMembers([]));
  }
  useEffect(() => { load(); }, []);

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="grid gap-3 lg:grid-cols-[220px_1fr]">
        <div className="rounded-lg border border-line bg-white">
          {members.map((member) => (
            <button key={member.id} className={`block w-full border-b border-line px-3 py-2 text-left text-[12px] ${current?.id === member.id ? "bg-tint" : ""}`} type="button" onClick={() => setCurrent(member)}>
              <span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: member.color ?? "#0057FF" }} />
              {member.name}
              <span className="block text-[10px] text-muted">{label(member.role)}</span>
            </button>
          ))}
        </div>
        {current ? (
          <form
            key={current.id}
            className="rounded-lg border border-line bg-white p-4"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const permissions = Object.fromEntries(KEYS.map(([key]) => [key, form.get(key) === "on"]));
              void api(`/team/${current.id}`, { method: "PATCH", body: JSON.stringify({ role: form.get("role"), permissions, color: form.get("color") }) })
                .then(() => { setMessage("Permissions saved for this company."); load(); })
                .catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't save."));
            }}
          >
            <h1 className="text-3xl">{current.name}</h1>
            <p className="text-xs text-muted">{current.email}</p>
            <label className="mt-3 flex items-center gap-2 text-[13px] font-semibold">Calendar color <input type="color" name="color" defaultValue={current.color ?? "#0057FF"} className="h-9 w-14 cursor-pointer rounded-lg border border-line bg-white p-1" /><span className="text-[12px] font-normal text-muted">Used for this person on the schedule.</span></label>
            <div className="mt-3 flex flex-wrap gap-3 text-[12px]">
              {ROLE.map(([value, text]) => (
                <label key={value}><input type="radio" name="role" value={value === "crew_member" && current.role === "crew_lead" ? "crew_lead" : value} defaultChecked={current.role === value || (value === "crew_member" && current.role === "crew_lead")} /> {text}</label>
              ))}
            </div>
            <div className="mt-4 grid gap-1 sm:grid-cols-2">
              {KEYS.map(([key, text]) => (
                <label key={key} className="flex items-center gap-2 text-[12px]"><input type="checkbox" name={key} defaultChecked={current.permissions[key]} /> {text}</label>
              ))}
            </div>
            {message ? <p className="mt-2 text-xs">{message}</p> : null}
            <Button className="mt-4" size="lg" type="submit">Save permissions</Button>
          </form>
        ) : null}
      </div>
    </div>
  );
}

function label(role: string) {
  if (role === "owner") return "Admin / Owner";
  if (role === "dispatcher") return "Office staff";
  return "Field tech";
}
