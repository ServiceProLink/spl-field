"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { AddTeamMember } from "@/components/add-team-member";
import { OptionPicker } from "@/components/option-picker";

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

export function refreshTeamMembers() {
  teamCache = null;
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
  const options = [
    ...(current && !known ? [{ id: current, label: `${current} (not on list)` }] : []),
    ...sources.map((source) => ({ id: source.name, label: source.name })),
  ];
  if (options.length <= 4) {
    return (
      <select aria-label={label} className={className} value={current} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="">{emptyLabel}</option>
        {options.map((source) => <option key={source.id} value={source.id}>{source.label}</option>)}
      </select>
    );
  }
  return <OptionPicker label={label} options={options} value={current || null} onChange={onChange} emptyLabel={emptyLabel} disabled={disabled} searchable testId="lead-source" />;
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
  const [extra, setExtra] = useState<Member[]>([]);
  const list = [...members, ...extra.filter((person) => !members.some((member) => member.id === person.id))];
  return (
    <div className={className.includes("w-full") ? "w-full" : undefined}>
      <OptionPicker
        label={label}
        options={list.map((member) => ({ id: member.id, label: member.name }))}
        value={value || null}
        onChange={onChange}
        emptyLabel={emptyLabel}
        disabled={disabled}
        searchable
        testId={`member-${label.toLowerCase().replace(/\s+/g, "-")}`}
        footer={<AddTeamMember onAdded={(person) => { refreshTeamMembers(); setExtra((current) => [...current, { id: person.id, name: person.name, role: "crew_member", active: true }]); onChange(person.id); }} />}
      />
    </div>
  );
}

/** Pick several team members. "Unassigned" clears the list. */
export function MemberMultiSelect({ value, onChange, disabled, label = "Assigned to" }: { value: string[]; onChange: (ids: string[]) => void; disabled?: boolean; label?: string }) {
  const members = useTeamMembers();
  const [extra, setExtra] = useState<Member[]>([]);
  const list = [...members, ...extra.filter((person) => !members.some((member) => member.id === person.id))];
  return (
    <div>
      <OptionPicker
        label={label}
        multiple
        options={list.map((member) => ({ id: member.id, label: member.name }))}
        values={value}
        onChangeMany={onChange}
        emptyLabel="Unassigned"
        disabled={disabled}
        searchable
        testId="member-multi"
        footer={<AddTeamMember testId="add-team-member-multi" onAdded={(person) => { refreshTeamMembers(); setExtra((current) => [...current, { id: person.id, name: person.name, role: "crew_member", active: true }]); onChange([...value, person.id]); }} />}
      />
    </div>
  );
}
