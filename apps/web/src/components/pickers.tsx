"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export type LeadSource = { id: string; name: string; archived: boolean; position: number };
type SourcesPayload = { sources: LeadSource[]; serviceTypes: string[] };
type Member = { id: string; name: string; role: string; active: boolean };

let sourcesCache: Promise<SourcesPayload> | null = null;
let teamCache: Promise<Member[]> | null = null;

/** Lead sources from Settings > Lead sources (active only), plus the service type list. */
export function useLeadSources(): SourcesPayload {
  const [data, setData] = useState<SourcesPayload>({ sources: [], serviceTypes: [] });
  useEffect(() => {
    sourcesCache ??= api<SourcesPayload>("/lead-sources").catch(() => ({ sources: [], serviceTypes: [] }));
    void sourcesCache.then(setData);
  }, []);
  return data;
}

export function refreshLeadSources() {
  sourcesCache = null;
}

/** Active team members (office only; others get an empty list). */
export function useTeamMembers(): Member[] {
  const [members, setMembers] = useState<Member[]>([]);
  useEffect(() => {
    // GET /users is office-only; field crew skip the call so the page doesn't log a 403 (QA R20).
    teamCache ??= api<{ features?: { office?: boolean } }>("/auth/me")
      .then((me) => (me.features?.office === false ? { users: [] as Member[] } : api<{ users: Member[] }>("/users")))
      .then((data) => data.users.filter((user) => user.active))
      .catch(() => []);
    void teamCache.then(setMembers);
  }, []);
  return members;
}

type SelectProps = { value: string | null | undefined; onChange: (value: string) => void; label?: string; className?: string; disabled?: boolean; emptyLabel?: string };

const BASE = "h-8 rounded border border-line bg-white px-2 text-[12px]";

export function SourceSelect({ value, onChange, label = "Lead source", className = BASE, disabled, emptyLabel = "No source" }: SelectProps) {
  const { sources } = useLeadSources();
  const current = value ?? "";
  const known = sources.some((source) => source.name === current);
  return (
    <select aria-label={label} className={className} value={current} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">{emptyLabel}</option>
      {current && !known ? <option value={current}>{current} (not on list)</option> : null}
      {sources.map((source) => <option key={source.id} value={source.name}>{source.name}</option>)}
    </select>
  );
}

export function ServiceTypeSelect({ value, onChange, label = "Service type", className = BASE, disabled }: SelectProps) {
  const { serviceTypes } = useLeadSources();
  return (
    <select aria-label={label} className={className} value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">Automatic</option>
      {value && !serviceTypes.includes(value) ? <option value={value}>{value} (not on list)</option> : null}
      {serviceTypes.map((type) => <option key={type} value={type}>{type}</option>)}
    </select>
  );
}

export function MemberSelect({ value, onChange, label = "Team member", className = BASE, disabled, emptyLabel = "Unassigned" }: SelectProps) {
  const members = useTeamMembers();
  return (
    <select aria-label={label} className={className} value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">{emptyLabel}</option>
      {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
    </select>
  );
}

/** Pick several team members (tap to toggle). "Unassigned" clears the list. */
export function MemberMultiSelect({ value, onChange, disabled, label = "Assigned to" }: { value: string[]; onChange: (ids: string[]) => void; disabled?: boolean; label?: string }) {
  const members = useTeamMembers();
  const chip = (text: string, on: boolean, onClick: () => void, key: string) => (
    <button key={key} type="button" disabled={disabled} aria-pressed={on} onClick={onClick} className={`rounded-full border px-3 py-1 text-[12px] ${on ? "border-accent bg-accent text-white" : "border-line bg-white text-ink"}`}>{text}</button>
  );
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {chip("Unassigned", value.length === 0, () => onChange([]), "none")}
      {members.map((member) => chip(member.name, value.includes(member.id), () => onChange(value.includes(member.id) ? value.filter((id) => id !== member.id) : [...value, member.id]), member.id))}
    </div>
  );
}
