"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { addDaysKey, dateKeyInZone, formatTimeInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { blockOnColumn, blocksOnDay, dayBlocksSorted, hourOfIso, indexScheduleBlocks, peopleOn, shiftScheduleDate, type ScheduleIndex } from "@/lib/scheduleBoard";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { colorForName, initials, money, prettyDate } from "@/lib/palette";
import { DispatchTimeline, timelineDays, type TimelineColorBy } from "@/components/dispatch-timeline";
import { NotifyCustomerPrompt } from "@/components/notify-customer-prompt";
import { companyTz, useCompanyTimeZone, zoneName } from "@/lib/company-tz";
import { useMyAccess } from "@/lib/my-access";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";
import { LightningBadge } from "@/components/lightning-badge";
import { statusForJob, useLightningBoard } from "@/lib/lightning";

type View = "timeline" | "schedule" | "dispatch" | "day" | "workweek" | "week" | "month" | "list" | "threeday" | "scheduleweek";
const VIEWS: { id: View; label: string }[] = [
  { id: "timeline", label: "Dispatch timeline (hourly)" },
  { id: "schedule", label: "Schedule" },
  { id: "dispatch", label: "Dispatch" },
  { id: "day", label: "Day" },
  { id: "workweek", label: "Work week" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "list", label: "List" },
  { id: "threeday", label: "3-day" },
  { id: "scheduleweek", label: "Schedule week" },
];
type Person = { id: string; name: string; color: string | null };
type Block = {
  id: string;
  kind: "job" | "estimate" | "event";
  href: string;
  name: string;
  number?: string;
  assigneeUserId: string | null;
  assigneeUserIds?: string[];
  start: string | null;
  end: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  postal?: string | null;
  phone?: string | null;
  amount?: number | null;
  description?: string | null;
  area?: string | null;
  recurrence?: string | null;
  status?: string;
  hold?: boolean;
};
type Settings = {
  businessHoursOnly: boolean;
  showHolidays: boolean;
  showCapacity: boolean;
  colorBy: string;
  fields: Record<string, boolean>;
};
type Hours = Record<string, { open: string; close: string; closed: boolean }>;

const HOLIDAYS: Record<string, string> = {
  "2026-01-01": "New Year's Day",
  "2026-01-19": "Martin Luther King Jr. Day",
  "2026-02-16": "Presidents Day",
  "2026-05-25": "Memorial Day",
  "2026-06-19": "Juneteenth",
  "2026-07-03": "Independence Day observed",
  "2026-09-07": "Labor Day",
  "2026-11-26": "Thanksgiving",
  "2026-12-25": "Christmas",
};
const FIELD_OPTIONS = [
  ["amount", "Amount"],
  ["arrivalWindow", "Arrival window"],
  ["cityState", "City, State"],
  ["customer", "Customer"],
  ["description", "Description"],
  ["jobName", "Job name"],
  ["jobNumber", "Job number"],
  ["jobTags", "Job tags"],
  ["phone", "Phone number"],
  ["schedule", "Schedule"],
  ["street", "Street"],
  ["team", "Team"],
  ["zip", "Zip code"],
];

function hourRange(hours: Hours | null, onlyBusiness: boolean) {
  if (!hours || !onlyBusiness) return Array.from({ length: 15 }, (_, index) => index + 6);
  return Array.from({ length: 10 }, (_, index) => index + 7);
}

function at(dateKey: string, hour: number, minute = 0) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return zonedTimeToUtc({ year, month, day, hour, minute, second: 0 }, companyTz()).toISOString();
}

function hourOf(iso: string | null) {
  return hourOfIso(iso, companyTz());
}

export function ScheduleBoard() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const companyFeatures = useCompanyFeatures();
  const router = useRouter();
  const [date, setDate] = useState("");
  const [view, setView] = useState<View>("schedule");
  const [surface, setSurface] = useState<"calendar" | "map">("calendar");
  const [picker, setPicker] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulk, setBulk] = useState(false);
  const [optimize, setOptimize] = useState(false);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hours, setHours] = useState<Hours | null>(null);
  const [areas, setAreas] = useState<{ name: string; color: string }[]>([]);
  const [panel, setPanel] = useState(false);
  const [tray, setTray] = useState(false);
  const [gear, setGear] = useState(false);
  const [filter, setFilter] = useState("");
  const [slot, setSlot] = useState<{ personId: string; hour: number; day: string; x: number; y: number } | null>(null);
  // HCP-style Notify customer / Don't notify after a job is moved on the schedule.
  const [notifyJob, setNotifyJob] = useState<{ id: string; label: string } | null>(null);
  const [returnOpen, setReturnOpen] = useState(false);
  const [error, setError] = useState("");
  const [role, setRole] = useState<string>("");
  const [span, setSpan] = useState<1 | 3 | 7>(1);
  const [timelineColor, setTimelineColor] = useState<TimelineColorBy>("employee");
  const [compact, setCompact] = useState(false);
  // Must run on every render: it used to sit below the "Loading the schedule…" return, which crashed /schedule (React #310).
  const myAccess = useMyAccess();
  const lightning = useLightningBoard();

  async function load() {
    try {
      const data = await api<{
        people: Person[];
        jobs: { id: string; number: string; title: string; status: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null; assigneeUserIds?: string[]; areaType: string | null; address1?: string | null; city: string | null; state: string | null; postalCode?: string | null; phone?: string | null; amount?: number | null; description?: string | null; recurrence: string | null; customerName: string; visitLabel?: string | null; visitOf?: string | null }[];
        estimates: { id: string; number: string; status: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null; customerName: string; address1?: string | null; city: string | null; state: string | null; postalCode?: string | null; amount?: number | null; hold?: boolean }[];
        events: { id: string; name: string; startsAt: string; endsAt: string; assigneeUserId: string | null; location: string | null }[];
        settings: Settings;
        businessHours: Hours;
        areas: { name: string; color: string }[];
      }>("/calendar");
      setPeople(data.people);
      setSettings(data.settings);
      setHours(data.businessHours);
      setAreas(data.areas);
      setBlocks([
        ...data.jobs.map((job) => ({ id: job.id, kind: "job" as const, href: `/jobs/${job.id.split("~")[0]}`, name: job.customerName, number: job.visitLabel ? `${job.number} · ${job.visitLabel}` : job.number, assigneeUserId: job.assigneeUserId, assigneeUserIds: job.assigneeUserIds, start: job.scheduledStart, end: job.scheduledEnd, address: job.address1, city: job.city, state: job.state, postal: job.postalCode, phone: job.phone, amount: job.amount, description: job.description, area: job.areaType, recurrence: job.recurrence, status: job.status })),
        ...data.estimates.map((estimate) => ({ id: estimate.id, kind: "estimate" as const, href: `/estimates/${estimate.id}`, name: estimate.customerName, number: estimate.number, assigneeUserId: estimate.assigneeUserId, start: estimate.scheduledStart, end: estimate.scheduledEnd, address: estimate.address1, city: estimate.city, state: estimate.state, postal: estimate.postalCode, amount: estimate.amount, status: estimate.hold ? "Pending confirmation" : estimate.status, hold: Boolean(estimate.hold) })),
        ...data.events.map((event) => ({ id: event.id, kind: "event" as const, href: `/events/${event.id}`, name: event.name, assigneeUserId: event.assigneeUserId, start: event.startsAt, end: event.endsAt, city: event.location })),
      ]);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Schedule didn't load.");
    }
  }

  useEffect(() => {
    setDate(dateKeyInZone(new Date(), companyTz()));
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("view") as View | null;
    const saved = fromUrl && VIEWS.some((item) => item.id === fromUrl) ? fromUrl : (window.localStorage.getItem("spl.scheduleView") as View | null);
    if (saved && VIEWS.some((item) => item.id === saved)) setView(saved);
    const savedSpan = Number(params.get("days") || window.localStorage.getItem("spl.timelineSpan"));
    if (savedSpan === 1 || savedSpan === 3 || savedSpan === 7) setSpan(savedSpan);
    const savedColor = window.localStorage.getItem("spl.timelineColor");
    if (savedColor === "employee" || savedColor === "type" || savedColor === "status") setTimelineColor(savedColor);
    setCompact(window.innerWidth < 768);
    void api<{ user: { role: string } }>("/auth/me").then((session) => {
      setRole(session.user.role);
      // Office users land on the hourly dispatch timeline unless they picked another view before.
      if (!saved && (session.user.role === "owner" || session.user.role === "dispatcher")) setView("timeline");
    }).catch(() => undefined);
    const savedSurface = window.localStorage.getItem("spl.scheduleSurface");
    if (savedSurface === "map" || savedSurface === "calendar") setSurface(savedSurface);
    void load();
  }, []);

  function chooseView(next: View) {
    setView(next);
    window.localStorage.setItem("spl.scheduleView", next);
  }

  const hoursShown = hourRange(hours, settings?.businessHoursOnly ?? true);
  const tz = companyTz();
  const visiblePeople = useMemo(
    () => people.filter((person) => !hidden.includes(person.id) && `${person.name}`.toLowerCase().includes(filter.trim().toLowerCase())),
    [people, hidden, filter],
  );
  const index = useMemo(() => indexScheduleBlocks(blocks, tz), [blocks, tz]);
  const unscheduled = index.unscheduled;
  const week = date ? Array.from({ length: 7 }, (_, index) => addDaysKey(date, index - new Date(`${date}T12:00:00`).getDay())) : [];

  function color(block: Block, person?: Person) {
    if (settings?.colorBy === "area") {
      const area = areas.find((item) => item.name.toLowerCase().includes((block.area ?? "").toLowerCase()));
      return area?.color ?? "#0057FF";
    }
    return person?.color || colorForName(person?.name ?? block.name);
  }


  async function move(block: Block, day: string, personId: string | null, hour: number, duration = 1) {
    await api("/calendar/move", {
      method: "POST",
      body: JSON.stringify({
        kind: block.kind,
        id: block.id,
        assigneeUserId: personId,
        startsAt: at(day, hour),
        endsAt: at(day, hour + duration),
      }),
    });
    setSlot(null);
    await load();
    if (block.kind === "job") setNotifyJob({ id: block.id, label: block.name });
  }

  function openCreate(kind: string) {
    if (!slot) return;
    const params = new URLSearchParams({ start: at(slot.day, slot.hour), end: at(slot.day, slot.hour + 1), assignee: slot.personId });
    const path = kind === "job" ? "/jobs/new" : kind === "recurring" ? "/jobs/new" : kind === "estimate" ? "/estimates/new" : "/events/new";
    if (kind === "recurring") params.set("recurring", "weekly");
    router.push(`${path}?${params.toString()}`);
  }

  if (!date || !settings) return <p className="text-xs text-muted">Loading the schedule…</p>;
  // Dragging a block calls /calendar/move, which needs "Add and edit jobs" (Dec 10 2026).
  const officeRole = role === "owner" || role === "dispatcher";
  const canPlan = officeRole && (myAccess?.canEditEstimates ?? true);
  const nowHour = hourOf(new Date().toISOString());
  const columns = view === "dispatch" ? visiblePeople : view === "week" || view === "month" ? [] : [{ id: "unassigned", name: "Unassigned", color: "#94a3b8" }, ...visiblePeople];
  const dayBlocks = blocksOnDay(index, date);
  const gridView = surface !== "map" && view === "schedule";
  const placed = new Map<string, { lane: number; lanes: number }>();
  if (gridView) {
    for (const person of columns) {
      for (const [id, value] of laneMap(dayBlocks, person)) placed.set(`${person.id}:${id}`, value);
    }
  }

  return (
    <div>
      {notifyJob ? <NotifyCustomerPrompt jobId={notifyJob.id.split("~")[0]} label={notifyJob.label} onClose={() => setNotifyJob(null)} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <IconButton label="Calendar menu" onClick={() => setPanel((value) => !value)}><MenuIcon /></IconButton>
          <Button variant="outline" size="sm" type="button" onClick={() => setBulk(true)}>Bulk actions{selected.length ? ` ${selected.length}` : ""}</Button>
          {companyFeatureOn(companyFeatures, "routeDispatchTracker") ? <Button variant="outline" size="sm" type="button" onClick={() => setOptimize(true)} data-testid="optimize-route">Optimize Route</Button> : null}
          <Button variant="outline" size="sm" type="button" onClick={() => setTray((value) => !value)}>Unscheduled {unscheduled.length}</Button>
          <Button variant="outline" size="sm" type="button" onClick={() => setDate(dateKeyInZone(new Date(), companyTz()))}>Today</Button>
          <IconButton label="Previous" onClick={() => setDate(shiftScheduleDate(date, view, span, -1))}><Chevron dir="left" /></IconButton>
          <IconButton label="Next" onClick={() => setDate(shiftScheduleDate(date, view, span, 1))}><Chevron dir="right" /></IconButton>
          <button className="text-sm font-semibold" type="button" onClick={() => setPicker((value) => !value)}>{view === "timeline" ? timelineTitle(timelineDays(date, span)) : rangeTitle(view, date, week)}</button>
          {picker ? <input className="h-8 rounded-full border border-line px-2 text-xs" type="date" value={date} onChange={(event) => { setDate(event.target.value); setPicker(false); }} /> : null}
          {settings.showHolidays && HOLIDAYS[date] ? <span className="rounded-full bg-tint px-2 py-0.5 text-[10px]">{HOLIDAYS[date]}</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-full border border-line bg-white p-0.5 text-[11px]">
            {(["calendar", "map"] as const).map((item) => (
              <button key={item} className={`rounded-full px-3 py-1 ${surface === item ? "bg-accent text-white" : ""}`} type="button" onClick={() => { setSurface(item); window.localStorage.setItem("spl.scheduleSurface", item); }}>{item === "calendar" ? "Calendar" : "Map"}</button>
            ))}
          </div>
          {view === "timeline" ? (
            <>
              <div className="flex rounded-full border border-line bg-white p-0.5 text-[11px]" role="group" aria-label="Timeline range">
                {([1, 3, 7] as const).map((item) => (
                  <button key={item} className={`rounded-full px-3 py-1 ${span === item ? "bg-accent text-white" : ""}`} type="button" onClick={() => { setSpan(item); window.localStorage.setItem("spl.timelineSpan", String(item)); }}>{item === 1 ? "Day" : item === 3 ? "3 days" : "Week"}</button>
                ))}
              </div>
              <label className="text-[11px] text-muted">Color by
                <select className="ml-1 h-7 rounded-full border border-line bg-white px-2" aria-label="Timeline color" value={timelineColor} onChange={(event) => { const next = event.target.value as TimelineColorBy; setTimelineColor(next); window.localStorage.setItem("spl.timelineColor", next); }}>
                  <option value="employee">Employee</option>
                  <option value="type">Job or estimate</option>
                  <option value="status">Status</option>
                </select>
              </label>
            </>
          ) : (
          <label className="text-[11px] text-muted">Color by
            <select className="ml-1 h-7 rounded-full border border-line bg-white px-2" value={settings.colorBy} onChange={(event) => void api("/calendar/settings", { method: "PATCH", body: JSON.stringify({ colorBy: event.target.value }) }).then(load)}>
              <option value="employee">Employee</option>
              <option value="area">Area</option>
            </select>
          </label>
          )}
          <select className="h-8 rounded-full border border-line bg-white px-3 text-[11px]" aria-label="Calendar view" value={view} onChange={(event) => chooseView(event.target.value as View)}>
            {VIEWS.filter((item) => item.id !== "timeline" || officeRole).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <IconButton label="Calendar settings" onClick={() => setGear(true)}><GearIcon /></IconButton>
        </div>
      </div>
      {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
      <div className="mt-3 flex gap-3">
        {panel ? (
          <aside className="w-52 shrink-0 rounded-lg border border-line bg-white p-3">
            <MiniMonth date={date} onPick={setDate} />
            <p className="mt-3 text-[10px] font-semibold uppercase text-muted">Areas</p>
            {areas.map((area) => <p key={area.name} className="mt-1 text-[11px]"><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: area.color }} />{area.name}</p>)}
            <input className="mt-3 h-8 w-full rounded-full border border-line px-3 text-[11px]" placeholder="Filter by name or tag" value={filter} onChange={(event) => setFilter(event.target.value)} />
            <p className="mt-3 text-[10px] font-semibold uppercase text-muted">Team calendars</p>
            {people.map((person) => (
              <label key={person.id} className="mt-1 flex items-center gap-2 text-[11px]">
                <input type="checkbox" checked={!hidden.includes(person.id)} onChange={() => setHidden((current) => current.includes(person.id) ? current.filter((id) => id !== person.id) : [...current, person.id])} />
                <span className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[9px] text-white" style={{ background: person.color || colorForName(person.name) }}>{initials(person.name)}</span>
                {person.name}
              </label>
            ))}
          </aside>
        ) : null}
        <div className="min-w-0 flex-1">
          {tray ? (
            <div className="mb-3 rounded-lg border border-line bg-white p-3" onDragOver={(event) => event.preventDefault()}>
              <p className="text-[10px] font-semibold uppercase text-muted">Drag and drop on the calendar</p>
              <div className="mt-2 flex gap-2 overflow-x-auto">
                {unscheduled.map((block) => (
                  <button key={block.id} draggable={canPlan} className="rounded-md border border-line bg-paper px-2 py-1 text-left text-[11px]" type="button" onDragStart={(event) => event.dataTransfer.setData("text/plain", `${block.kind}:${block.id}`)}>
                    <strong>{block.name}</strong>
                    <span className="block text-muted">{block.kind}</span>
                  </button>
                ))}
                {unscheduled.length === 0 ? <p className="text-xs text-muted">Nothing unscheduled.</p> : null}
              </div>
            </div>
          ) : null}
          {surface === "map" ? <MapView date={date} index={index} people={people} /> : view === "timeline" && !role ? <p className="text-xs text-muted">Loading the timeline…</p> : view === "timeline" && canPlan ? (
            <DispatchTimeline
              people={visiblePeople}
              blocks={blocks}
              days={timelineDays(date, span)}
              tz={companyTz()}
              hours={hours}
              colorBy={timelineColor}
              canEdit={canPlan}
              hourWidth={compact ? (span === 1 ? 72 : 48) : span === 1 ? 120 : span === 3 ? 72 : 52}
              onMove={async (block, personId, startsAt, endsAt, fromPersonId) => {
                const result = await api<{ ok: boolean; conflicts?: { name: string; start: string; end: string }[] }>("/calendar/move", { method: "POST", body: JSON.stringify({ kind: block.kind, id: block.id, assigneeUserId: personId, ...(fromPersonId ? { fromAssigneeUserId: fromPersonId } : {}), startsAt, endsAt }) });
                await load();
                if (block.kind === "job") setNotifyJob({ id: block.id, label: block.name });
                const who = personId ? people.find((person) => person.id === personId)?.name ?? "them" : "Unassigned";
                const when = `${prettyDate(dateKeyInZone(new Date(startsAt), companyTz()))} ${formatTimeInZone(new Date(startsAt), companyTz())}`;
                const clash = result.conflicts?.length ? ` Heads up: this overlaps ${result.conflicts.map((item) => `${item.name} (${formatTimeInZone(new Date(item.start), companyTz())})`).join(", ")}.` : "";
                return `Moved ${block.name} to ${who}, ${when}. The customer was not texted.${clash}`;
              }}
            />
          ) : view === "month" ? <MonthGrid date={date} index={index} /> : view === "week" ? <WeekGrid days={week} index={index} /> : view === "workweek" ? <WorkWeek date={date} index={index} people={people} /> : view === "list" ? <Agenda days={week} index={index} people={people} /> : view === "scheduleweek" ? <ScheduleWeek days={week} index={index} people={visiblePeople} /> : view === "threeday" ? <ThreeDay date={date} index={index} people={visiblePeople} /> : view === "dispatch" ? <DispatchRows people={visiblePeople} hours={hoursShown} date={date} blocks={dayBlocks} nowHour={nowHour} /> : view === "day" ? <DayList date={date} index={index} /> : (
            <div className="overflow-x-auto rounded-lg border border-line bg-white">
              <div className="grid min-w-[900px]" style={{ gridTemplateColumns: `64px repeat(${Math.max(columns.length, 1)}, minmax(120px, 1fr))` }}>
                <div />
                {columns.map((person) => (
                  <div key={person.id} className="border-b border-l border-line px-2 py-2 text-center text-[11px]">
                    <span className="mx-auto flex h-6 w-6 items-center justify-center rounded-full text-[9px] text-white" style={{ background: person.color || "#94a3b8" }}>{initials(person.name)}</span>
                    {person.name}
                  </div>
                ))}
                {hoursShown.map((hour) => (
                  <HourRow key={hour} hour={hour} columns={columns} date={date} blocks={dayBlocks} lookup={blocks} nowHour={nowHour} settings={settings} color={color} placed={placed} onSlot={canPlan ? setSlot : () => undefined} onMove={move} canEdit={canPlan} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {slot ? (
        <div className="fixed z-30 w-44 rounded-lg border border-line bg-white p-1 shadow-lg" style={{ left: Math.min(slot.x, 1100), top: Math.min(slot.y, 640) }}>
          <p className="px-2 py-1 text-[10px] text-muted">{clockLabel(slot.hour)} – {clockLabel(slot.hour + 1)}</p>
          {[["job", "Job"], ["recurring", "Recurring job"], ["estimate", "Estimate"], ["event", "Event"]].map(([kind, label]) => (
            <button key={kind} className="block w-full rounded px-2 py-1.5 text-left text-[12px] hover:bg-tint" type="button" onClick={() => openCreate(kind)}>{label}</button>
          ))}
          <button className="block w-full rounded px-2 py-1.5 text-left text-[12px] font-semibold hover:bg-tint" type="button" onClick={() => setReturnOpen(true)}>Return visit or fix</button>
          <button className="block w-full px-2 py-1 text-left text-[11px] text-muted" type="button" onClick={() => setSlot(null)}>Close</button>
        </div>
      ) : null}
      {slot ? <div className="pointer-events-none fixed z-20 h-12 w-36 rounded border border-dashed border-ink/30 bg-white/80 p-2 text-[10px] text-muted" style={{ left: Math.max(80, slot.x - 280), top: slot.y }}>{clockLabel(slot.hour)} – {clockLabel(slot.hour + 1)}</div> : null}
      {returnOpen && slot ? <ReturnVisit slot={slot} onClose={() => setReturnOpen(false)} onBooked={async () => { setReturnOpen(false); setSlot(null); await load(); }} /> : null}
      {gear ? <Gear settings={settings} onClose={() => setGear(false)} onSave={async (next) => { await api("/calendar/settings", { method: "PATCH", body: JSON.stringify(next) }); setGear(false); await load(); }} /> : null}
      {bulk ? <BulkPanel people={people} count={selected.length} onClose={() => setBulk(false)} onApply={async (personId, day, hour) => { for (const key of selected) { const [kind, id] = key.split(":"); const block = blocks.find((item) => item.kind === kind && item.id === id); if (block) await move(block, day, personId, hour); } setSelected([]); setBulk(false); }} /> : null}
      {optimize ? <OptimizePreview date={date} people={people} onClose={() => setOptimize(false)} onApplied={() => { setOptimize(false); void load(); }} /> : null}
    </div>
  );
}

function timelineTitle(days: string[]) {
  if (days.length === 1) return prettyDate(days[0]);
  return `${prettyDate(days[0]).replace(/, \d{4}$/, "")} – ${prettyDate(days[days.length - 1])}`;
}

function clockLabel(hour: number) {
  const suffix = hour >= 12 ? "PM" : "AM";
  const face = hour % 12 || 12;
  return `${face}:00 ${suffix}`;
}

function rangeTitle(view: View, date: string, week: string[]) {
  if (view === "month") {
    const [year, month] = date.split("-").map(Number);
    return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
  }
  if ((view === "week" || view === "scheduleweek" || view === "list") && week.length) return `${prettyDate(week[0])} – ${prettyDate(week[6])}`;
  if (view === "workweek") {
    const mondayOffset = (new Date(`${date}T12:00:00`).getDay() + 6) % 7;
    const start = addDaysKey(date, -mondayOffset);
    return `${prettyDate(start)} – ${prettyDate(addDaysKey(start, 4))}`;
  }
  if (view === "threeday") return `${prettyDate(date)} – ${prettyDate(addDaysKey(date, 2))}`;
  return prettyDate(date);
}

function laneMap(blocks: Block[], person: Person) {
  const mine = blocks.filter((block) => blockOnColumn(block, person.id)).sort((a, b) => (hourOf(a.start) ?? 0) - (hourOf(b.start) ?? 0));
  const result = new Map<string, { lane: number; lanes: number }>();
  let cluster: Block[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const laneEnds: number[] = [];
    const assigned: { id: string; lane: number }[] = [];
    for (const block of cluster) {
      const start = hourOf(block.start) ?? 0;
      const end = Math.max(hourOf(block.end) ?? start + 1, start + 1);
      let lane = laneEnds.findIndex((value) => value <= start);
      if (lane < 0) {
        lane = laneEnds.length;
        laneEnds.push(end);
      } else laneEnds[lane] = end;
      assigned.push({ id: block.id, lane });
    }
    for (const item of assigned) result.set(item.id, { lane: item.lane, lanes: Math.max(1, laneEnds.length) });
    cluster = [];
    clusterEnd = -1;
  };
  for (const block of mine) {
    const start = hourOf(block.start) ?? 0;
    const end = Math.max(hourOf(block.end) ?? start + 1, start + 1);
    if (cluster.length && start < clusterEnd) {
      cluster.push(block);
      clusterEnd = Math.max(clusterEnd, end);
    } else {
      flush();
      cluster = [block];
      clusterEnd = end;
    }
  }
  flush();
  return result;
}

function ReturnVisit({ slot, onClose, onBooked }: { slot: { personId: string; hour: number; day: string }; onClose: () => void; onBooked: () => Promise<void> }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [customers, setCustomers] = useState<{ id: string; firstName: string; lastName: string; address1: string | null; city: string | null; state: string | null; postalCode: string | null }[]>([]);
  const [picked, setPicked] = useState("");
  const [kind, setKind] = useState<"job" | "estimate">("job");
  const [purpose, setPurpose] = useState<"return" | "fix">("return");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void api<{ customers: typeof customers }>(`/customers?q=${encodeURIComponent(query)}`).then((data) => setCustomers(data.customers.slice(0, 8))).catch(() => setCustomers([]));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  async function book() {
    const customer = customers.find((item) => item.id === picked);
    if (!customer) { setError("Type a name and pick the customer."); return; }
    setBusy(true);
    setError("");
    const start = at(slot.day, slot.hour);
    const end = at(slot.day, slot.hour + 1);
    const title = purpose === "fix" ? "Fix" : "Return visit";
    try {
      if (kind === "job") {
        const result = await api<{ job: { id: string } }>("/jobs", { method: "POST", body: JSON.stringify({ customerId: customer.id, title: `${title} · ${customer.firstName} ${customer.lastName}`, workType: purpose === "fix" ? "repair" : "install", scheduledStart: start, scheduledEnd: end, assigneeUserId: slot.personId || null, address1: customer.address1, city: customer.city, state: customer.state, postalCode: customer.postalCode }) });
        await onBooked();
        router.push(`/jobs/${result.job.id}`);
      } else {
        const result = await api<{ estimate: { id: string } }>("/estimates", { method: "POST", body: JSON.stringify({ customerId: customer.id, firstName: customer.firstName, lastName: customer.lastName, summary: title, scheduledStart: start, scheduledEnd: end, assigneeUserId: slot.personId || null }) });
        await onBooked();
        router.push(`/estimates/${result.estimate.id}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That booking didn't save.");
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4" role="dialog" aria-modal="true" aria-labelledby="return-visit-title">
      <div className="w-full max-w-md rounded-lg bg-white p-4 shadow-xl">
        <h2 id="return-visit-title" className="text-lg font-medium">Book a return visit or fix</h2>
        <p className="mt-1 text-[12px] text-muted">{clockLabel(slot.hour)} – {clockLabel(slot.hour + 1)} · {slot.day}. The customer is not texted.</p>
        <label className="mt-3 block text-[12px]">Customer name
          <input className="mt-1 h-8 w-full rounded-full border border-line px-3" value={query} onChange={(event) => { setQuery(event.target.value); setPicked(""); }} placeholder="Search existing customers" />
        </label>
        <ul className="mt-2 max-h-40 overflow-auto rounded border border-line">
          {customers.map((customer) => (
            <li key={customer.id}>
              <button type="button" className={`block w-full px-3 py-1.5 text-left text-[12px] ${picked === customer.id ? "bg-tint font-semibold" : "hover:bg-paper"}`} onClick={() => setPicked(customer.id)}>
                {customer.firstName} {customer.lastName}
                <span className="block text-[10px] text-muted">{[customer.address1, customer.city].filter(Boolean).join(", ") || "No address on file"}</span>
              </button>
            </li>
          ))}
          {customers.length === 0 ? <li className="px-3 py-2 text-[12px] text-muted">No matching customers.</li> : null}
        </ul>
        <div className="mt-3 flex flex-wrap gap-3 text-[12px]">
          <label><input type="radio" name="return-kind" checked={kind === "job"} onChange={() => setKind("job")} /> Job</label>
          <label><input type="radio" name="return-kind" checked={kind === "estimate"} onChange={() => setKind("estimate")} /> Estimate</label>
          <label><input type="radio" name="return-purpose" checked={purpose === "return"} onChange={() => setPurpose("return")} /> Return visit</label>
          <label><input type="radio" name="return-purpose" checked={purpose === "fix"} onChange={() => setPurpose("fix")} /> Fix</label>
        </div>
        {error ? <p className="mt-2 text-[12px] text-attention" role="alert">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy} onClick={() => void book()}>{busy ? "Booking…" : "Book this time"}</Button>
        </div>
      </div>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button className="grid h-8 w-8 place-items-center rounded-full border border-line bg-white text-ink" type="button" aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d={dir === "left" ? "M10 3 L5 8 L10 13" : "M6 3 L11 8 L6 13"} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MenuIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function HourRow({ hour, columns, date, blocks, lookup, nowHour, settings, color, placed, onSlot, onMove, canEdit = true }: {
  canEdit?: boolean;
  hour: number;
  columns: Person[];
  date: string;
  blocks: Block[];
  lookup: Block[];
  nowHour: number | null;
  settings: Settings;
  color: (block: Block, person?: Person) => string;
  placed: Map<string, { lane: number; lanes: number }>;
  onSlot: (slot: { personId: string; hour: number; day: string; x: number; y: number }) => void;
  onMove: (block: Block, day: string, personId: string | null, hour: number, duration?: number) => Promise<void>;
}) {
  const lightning = useLightningBoard();
  const label = hour === 12 ? "12p" : hour > 12 ? `${hour - 12}p` : `${hour}a`;
  const outside = hour < 7 || hour >= 17;
  return (
    <>
      <div className={`relative border-t border-line px-1 py-3 text-[10px] text-muted ${outside ? "bg-paper" : ""}`}>
        {label}
        {nowHour === hour ? <span className="absolute left-0 right-0 top-1/2 h-px bg-red-500" /> : null}
      </div>
      {columns.map((person) => {
        const here = blocks.filter((block) => blockOnColumn(block, person.id) && hourOf(block.start) === hour);
        return (
          <div
            key={`${person.id}-${hour}`}
            className={`relative min-h-12 border-l border-t border-line ${outside ? "bg-paper" : ""}`}
            onClick={(event) => onSlot({ personId: person.id === "unassigned" ? "" : person.id, hour, day: date, x: event.clientX, y: event.clientY })}
            onDragOver={(event) => { if (canEdit) event.preventDefault(); }}
            onDrop={(event) => {
              if (!canEdit) return;
              const raw = event.dataTransfer.getData("text/plain");
              const [kind, id] = raw.split(":");
              const block = lookup.find((item) => item.kind === kind && item.id === id);
              if (block) void onMove(block, date, person.id === "unassigned" ? null : person.id, hour, Math.max(1, (hourOf(block.end) ?? hour + 1) - (hourOf(block.start) ?? hour)));
            }}
          >
            {nowHour === hour ? <span className="absolute left-0 right-0 top-1/2 z-10 h-px bg-red-500" /> : null}
            {here.map((block) => {
              const span = Math.max(1, (hourOf(block.end) ?? hour + 1) - hour);
              const tint = color(block, person.id === "unassigned" ? undefined : person);
              const place = placed.get(`${person.id}:${block.id}`) ?? { lane: 0, lanes: 1 };
              const width = 100 / place.lanes;
              const windowText = block.start ? `${formatTimeInZone(new Date(block.start), companyTz())} – ${block.end ? formatTimeInZone(new Date(block.end), companyTz()) : ""}` : "";
              return (
                <Link
                  key={block.id}
                  href={block.href}
                  draggable={canEdit}
                  title={block.hold ? `${block.name}: pending confirmation (AI hold, office to confirm)` : block.name}
                  onDragStart={(event) => event.dataTransfer.setData("text/plain", `${block.kind}:${block.id}`)}
                  onClick={(event) => event.stopPropagation()}
                  className="absolute z-20 overflow-hidden rounded px-1 py-0.5 text-[10px] leading-tight"
                  style={{
                    top: 2,
                    left: `calc(${place.lane * width}% + 2px)`,
                    width: `calc(${width}% - 4px)`,
                    height: span * 48 - 6,
                    background: block.hold ? "repeating-linear-gradient(135deg,#fffbea 0 6px,#fff3c4 6px 12px)" : block.kind === "estimate" ? "#fff" : block.kind === "event" ? "#e8f5e9" : tint,
                    color: block.kind === "job" ? "#fff" : "#1c2430",
                    border: block.hold ? "2px dashed #c98a00" : block.kind === "estimate" ? `1px solid ${tint}` : "0",
                  }}
                >
                  {block.hold ? <span className="block truncate font-semibold uppercase text-[#8a4b00]">Pending confirmation</span> : null}
                  <span className="block truncate">{settings.fields.customer !== false ? block.name : block.kind}</span>
                  {block.kind === "job" ? <LightningBadge status={statusForJob(lightning, block.id)} compact /> : null}
                  {settings.fields.arrivalWindow ? <span className="block truncate opacity-80">{windowText}</span> : null}
                  {settings.fields.cityState && block.city ? <span className="block truncate">{block.city}{block.state ? `, ${block.state}` : ""}</span> : null}
                  <span
                    className="absolute bottom-0 left-0 right-0 h-1.5 cursor-ns-resize"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      const startY = event.clientY;
                      const grow = (move: MouseEvent) => {
                        const extra = Math.round((move.clientY - startY) / 48);
                        void onMove(block, date, person.id === "unassigned" ? null : person.id, hour, Math.max(1, span + extra));
                      };
                      const up = (move: MouseEvent) => {
                        window.removeEventListener("mouseup", up);
                        grow(move);
                      };
                      window.addEventListener("mouseup", up);
                    }}
                  />
                </Link>
              );
            })}
          </div>
        );
      })}
    </>
  );
}


function DispatchRows({ people, hours, date, blocks, nowHour }: { people: Person[]; hours: number[]; date: string; blocks: Block[]; nowHour: number | null }) {
  const lightning = useLightningBoard();
  return (
    <div className="spl-table-wrap overflow-x-auto rounded-lg border border-line bg-white">
      <table className="min-w-[900px] border-collapse text-[11px]">
        <thead>
          <tr>
            <th className="w-36 p-2 text-left">Employee</th>
            {hours.map((hour) => <th key={hour} className="border-l border-line p-1 font-normal text-muted">{hour > 12 ? hour - 12 : hour}</th>)}
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.id}>
              <td className="border-t border-line p-2">{person.name}</td>
              {hours.map((hour) => (
                <td key={hour} className={`relative h-10 border-l border-t border-line ${hour < 7 || hour >= 17 ? "bg-paper" : ""}`}>
                  {nowHour === hour ? <span className="absolute inset-x-0 top-1/2 h-px bg-red-500" /> : null}
                  {blocks.filter((block) => peopleOn(block).includes(person.id) && hourOf(block.start) === hour).map((block, index, list) => (
                    <Link key={block.id} href={block.href} title={block.name} className="absolute top-1 z-10 truncate rounded px-1 text-[10px] text-white" style={{ background: person.color || "#0057FF", left: `calc(${(index * 100) / list.length}% + 2px)`, width: `calc(${100 / list.length}% - 4px)`, height: 28 }}>{block.name}{block.kind === "job" && statusForJob(lightning, block.id)?.status === "stop_work" ? " · Stop" : block.kind === "job" && statusForJob(lightning, block.id)?.status === "watch" ? " · Watch" : ""}</Link>
                  ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DayList({ date, index }: { date: string; index: ScheduleIndex<Block> }) {
  const items = dayBlocksSorted(index, date);
  const lightning = useLightningBoard();
  return (
    <div className="rounded-lg border border-line bg-white">
      {items.map((block) => (
        <Link key={block.id} href={block.href} className="flex items-center justify-between border-b border-line px-3 py-2 text-[12px]">
          <span className="flex items-center gap-2">{block.name}{block.kind === "job" ? <LightningBadge status={statusForJob(lightning, block.id)} compact /> : null}</span>
          <span className="text-muted">{block.start ? formatTimeInZone(new Date(block.start), companyTz()) : ""} · {block.kind}</span>
        </Link>
      ))}
      {items.length === 0 ? <p className="p-3 text-xs text-muted">Nothing on this day.</p> : null}
    </div>
  );
}

function WeekGrid({ days, index }: { days: string[]; index: ScheduleIndex<Block> }) {
  return (
    <div className="grid grid-cols-7 gap-2">
      {days.map((day) => {
        const items = blocksOnDay(index, day);
        return (
        <div key={day} className="min-h-40 rounded-lg border border-line bg-white p-2">
          <p className="text-[10px] text-muted">{prettyDate(day).replace(/, \d{4}$/, "")}</p>
          {items.map((block) => (
            <Link key={block.id} href={block.href} title={block.name} className="mt-1 block truncate rounded bg-tint px-1 py-0.5 text-[10px]">{block.name}</Link>
          ))}
          {items.length === 0 ? <p className="mt-3 text-[10px] text-muted">Nothing scheduled</p> : null}
        </div>
        );
      })}
    </div>
  );
}

function MonthGrid({ date, index }: { date: string; index: ScheduleIndex<Block> }) {
  const [year, month] = date.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const startPad = first.getUTCDay();
  const days = Array.from({ length: 42 }, (_, index) => {
    const stamp = new Date(Date.UTC(year, month - 1, index - startPad + 1));
    return stamp.toISOString().slice(0, 10);
  });
  return (
    <div className="grid grid-cols-7 gap-1">
      {days.map((day) => (
        <div key={day} className={`min-h-20 rounded border border-line bg-white p-1 ${day.slice(5, 7) === date.slice(5, 7) ? "" : "opacity-50"}`}>
          <p className="text-[10px] text-muted">{Number(day.slice(8))}</p>
          {blocksOnDay(index, day).slice(0, 3).map((block) => (
            <Link key={block.id} href={block.href} className="block truncate text-[10px] text-accent">{block.name}</Link>
          ))}
        </div>
      ))}
    </div>
  );
}

function MiniMonth({ date, onPick }: { date: string; onPick: (day: string) => void }) {
  const [year, month] = date.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const cells = Array.from({ length: 42 }, (_, index) => {
    const stamp = new Date(Date.UTC(year, month - 1, index - first + 1));
    return stamp.toISOString().slice(0, 10);
  });
  return (
    <div>
      <p className="text-[11px] font-semibold">{rangeTitle("month", date, [])}</p>
      <div className="mt-1 grid grid-cols-7 gap-0.5 text-center text-[10px]">
        {cells.map((day) => (
          <button key={day} className={`rounded ${day === date ? "bg-accent text-white" : ""}`} type="button" onClick={() => onPick(day)}>{Number(day.slice(8))}</button>
        ))}
      </div>
    </div>
  );
}

function Gear({ settings, onClose, onSave }: { settings: Settings; onClose: () => void; onSave: (next: Record<string, unknown>) => Promise<void> }) {
  const [fields, setFields] = useState(settings.fields);
  const [businessHoursOnly, setBusinessHoursOnly] = useState(settings.businessHoursOnly);
  const [showHolidays, setShowHolidays] = useState(settings.showHolidays);
  const [showCapacity, setShowCapacity] = useState(settings.showCapacity);
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4">
      <form
        className="w-full max-w-lg rounded-lg bg-white p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave({ businessHoursOnly, showHolidays, showCapacity, fields });
        }}
      >
        <h2 className="text-lg font-medium">Calendar settings</h2>
        <p className="mt-1 text-[11px] text-muted">Time zone: {zoneName(companyTz())}. Start and end hours come from company business hours.</p>
        <label className="mt-3 flex items-center gap-2 text-[12px]"><input type="checkbox" checked={businessHoursOnly} onChange={(event) => setBusinessHoursOnly(event.target.checked)} /> Only display business hours</label>
        <label className="mt-2 flex items-center gap-2 text-[12px]"><input type="checkbox" checked={showHolidays} onChange={(event) => setShowHolidays(event.target.checked)} /> Display US holidays</label>
        <label className="mt-2 flex items-center gap-2 text-[12px]"><input type="checkbox" checked={showCapacity} onChange={(event) => setShowCapacity(event.target.checked)} /> Display capacity information</label>
        <p className="mt-4 text-[11px] font-semibold">Calendar items options</p>
        <div className="mt-2 grid grid-cols-2 gap-1">
          {FIELD_OPTIONS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-[11px]">
              <input type="checkbox" checked={Boolean(fields[key])} onChange={(event) => setFields({ ...fields, [key]: event.target.checked })} /> {label}
            </label>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit">Done</Button>
        </div>
      </form>
    </div>
  );
}

function WorkWeek({ date, index, people }: { date: string; index: ScheduleIndex<Block>; people: Person[] }) {
  const mondayOffset = (new Date(`${date}T12:00:00`).getDay() + 6) % 7;
  const days = Array.from({ length: 5 }, (_, offset) => addDaysKey(date, offset - mondayOffset));
  return (
    <div className="grid grid-cols-5 gap-2">
      {days.map((day) => {
        const items = dayBlocksSorted(index, day);
        return (
        <section key={day} className="min-h-48 rounded-lg border border-line bg-white p-2">
          <p className="text-[11px] font-semibold">{prettyDate(day).replace(/, \d{4}$/, "")}</p>
          {items.map((block) => (
            <Link key={block.id} href={block.href} className="mt-1 block truncate rounded px-1 py-1 text-[10px] text-white" style={{ background: people.find((person) => person.id === block.assigneeUserId)?.color || "#0057FF" }}>{formatTimeInZone(new Date(block.start!), companyTz())} {block.name}</Link>
          ))}
          {items.length === 0 ? <p className="mt-3 text-[10px] text-muted">Nothing scheduled</p> : null}
        </section>
        );
      })}
    </div>
  );
}

function Agenda({ days, index, people }: { days: string[]; index: ScheduleIndex<Block>; people: Person[] }) {
  const lightning = useLightningBoard();
  return (
    <div className="space-y-3">
      {days.map((day) => {
        const items = dayBlocksSorted(index, day);
        return (
        <section key={day} className="rounded-lg border border-line bg-white">
          <h2 className="border-b border-line px-3 py-2 text-[12px] font-semibold">{prettyDate(day)}</h2>
          {items.map((block) => (
            <Link key={block.id} href={block.href} className="grid grid-cols-6 gap-2 border-b border-line px-3 py-2 text-[12px] last:border-0">
              <span>{block.start ? formatTimeInZone(new Date(block.start), companyTz()) : ""}</span>
              <span className="truncate">{block.name} {block.kind === "job" ? <LightningBadge status={statusForJob(lightning, block.id)} compact /> : null}</span>
              <span className="truncate text-muted">{[block.address, block.city].filter(Boolean).join(", ") || "No address"}</span>
              <span className="truncate">{peopleOn(block).map((id) => people.find((person) => person.id === id)?.name).filter(Boolean).join(", ") || "Unassigned"}</span>
              <span>{block.status || block.kind}</span>
              <span className="text-right">{money(block.amount)}</span>
            </Link>
          ))}
          {items.length === 0 ? <p className="px-3 py-3 text-[12px] text-muted">Nothing scheduled</p> : null}
        </section>
        );
      })}
    </div>
  );
}

function ScheduleWeek({ days, index, people }: { days: string[]; index: ScheduleIndex<Block>; people: Person[] }) {
  return (
    <div className="spl-table-wrap overflow-x-auto rounded-lg border border-line bg-white">
      <table className="min-w-full text-left text-[11px]">
        <thead><tr><th className="p-2">Employee</th>{days.map((day) => <th key={day} className="p-2 font-normal">{prettyDate(day).replace(/, \d{4}$/, "")}</th>)}</tr></thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.id} className="border-t border-line">
              <td className="p-2">{person.name}</td>
              {days.map((day) => (
                <td key={day} className="p-1 align-top">
                  {blocksOnDay(index, day).filter((block) => peopleOn(block).includes(person.id)).map((block) => (
                    <Link key={block.id} href={block.href} className="mb-1 block truncate rounded px-1 text-[10px] text-white" style={{ background: person.color || "#0057FF" }}>{block.name}</Link>
                  ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ThreeDay({ date, index, people }: { date: string; index: ScheduleIndex<Block>; people: Person[] }) {
  const days = [date, addDaysKey(date, 1), addDaysKey(date, 2)];
  return (
    <div className="space-y-3">
      {days.map((day) => (
        <section key={day}>
          <h2 className="mb-1 text-[12px] font-semibold">{prettyDate(day)}</h2>
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(people.length, 1)}, minmax(90px, 1fr))` }}>
            {people.map((person) => (
              <div key={person.id} className="min-h-16 rounded border border-line bg-white p-1">
                <p className="truncate text-[10px] text-muted">{person.name}</p>
                {blocksOnDay(index, day).filter((block) => peopleOn(block).includes(person.id)).map((block) => (
                  <Link key={block.id} href={block.href} className="mt-1 block truncate rounded px-1 text-[10px] text-white" style={{ background: person.color || "#0057FF" }}>{block.name}</Link>
                ))}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function MapView({ date, index, people }: { date: string; index: ScheduleIndex<Block>; people: Person[] }) {
  const [pins, setPins] = useState<{ block: Block; lat: number; lng: number; order: number }[]>([]);
  const [tileNote, setTileNote] = useState("");
  const host = useRef<HTMLDivElement | null>(null);
  const visits = useMemo(() => dayBlocksSorted(index, date).filter((block) => block.address), [index, date]);
  useEffect(() => {
    let cancel = false;
    void Promise.all(visits.map(async (block, order) => {
      const query = [block.address, block.city, block.state, block.postal].filter(Boolean).join(", ");
      const point = await api<{ lat: number; lng: number }>(`/geocode?q=${encodeURIComponent(query)}`);
      return { block, lat: point.lat, lng: point.lng, order: order + 1 };
    })).then((rows) => { if (!cancel) setPins(rows); }).catch(() => { if (!cancel) setPins([]); });
    return () => { cancel = true; };
  }, [date, visits]);
  useEffect(() => {
    const node = host.current;
    if (!node || pins.length === 0) return;
    let map: { remove: () => void } | null = null;
    let cancelled = false;
    void loadLeaflet().then((L) => {
      if (cancelled || !host.current) return;
      const view = L.map(host.current).setView([pins[0].lat, pins[0].lng], 11);
      map = view;
      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap", maxZoom: 18 });
      let failed = 0;
      tiles.on("tileerror", () => {
        failed += 1;
        if (failed === 1) setTileNote("Map tiles did not load. Pins stay on the local base layer.");
      });
      tiles.on("tileload", () => setTileNote(""));
      tiles.addTo(view);
      const groups = new Map<string, [number, number][]>();
      for (const pin of pins) {
        const color = people.find((person) => person.id === pin.block.assigneeUserId)?.color || "#0057FF";
        const marker = L.marker([pin.lat, pin.lng], {
          icon: L.divIcon({
            className: "",
            html: `<span style="display:grid;place-items:center;width:22px;height:22px;border-radius:999px;background:${color};color:#fff;font:600 11px Inter,sans-serif;border:2px solid #fff">${pin.order}</span>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11],
          }),
        });
        const when = pin.block.start ? formatTimeInZone(new Date(pin.block.start), companyTz()) : "";
        marker.bindPopup(`<strong>${pin.block.name}</strong><br>${when}<br>${[pin.block.address, pin.block.city].filter(Boolean).join(", ")}<br><a href="${pin.block.href}">Open record</a>`);
        marker.addTo(view);
        const key = pin.block.assigneeUserId || "none";
        const list = groups.get(key) ?? [];
        list.push([pin.lat, pin.lng]);
        groups.set(key, list);
      }
      for (const [key, line] of groups) {
        const color = people.find((person) => person.id === key)?.color || "#0057FF";
        L.polyline(line, { color, weight: 3 }).addTo(view);
      }
      if (pins.length > 1) view.fitBounds(pins.map((pin) => [pin.lat, pin.lng]), { padding: [30, 30] });
    }).catch(() => setTileNote("Map library did not load. Pins are listed beside the base."));
    return () => { cancelled = true; map?.remove(); };
  }, [pins, people]);
  return (
    <div className="relative h-[calc(100vh-12rem)] min-h-[560px] overflow-hidden rounded-lg border border-line bg-[#e7efe4]" style={{ backgroundImage: "linear-gradient(#d5e0d0 1px, transparent 1px), linear-gradient(90deg, #d5e0d0 1px, transparent 1px)", backgroundSize: "48px 48px" }}>
      <div ref={host} className="h-full w-full" />
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
      {tileNote ? <p className="absolute bottom-2 left-2 rounded bg-white px-2 py-1 text-[11px] shadow">{tileNote}</p> : null}
      {pins.length === 0 ? <p className="absolute left-3 top-3 rounded bg-white p-3 text-xs text-muted">No visits with an address on this day.</p> : null}
    </div>
  );
}

function loadLeaflet(): Promise<LeafletApi> {
  const existing = (window as unknown as { L?: LeafletApi }).L;
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.onload = () => resolve((window as unknown as { L: LeafletApi }).L);
    script.onerror = () => reject(new Error("leaflet"));
    document.body.appendChild(script);
  });
}

type LeafletApi = {
  map: (el: HTMLElement) => LeafletMap;
  tileLayer: (url: string, options: { attribution: string; maxZoom: number }) => { addTo: (map: LeafletMap) => void; on: (event: string, fn: () => void) => void };
  marker: (latlng: [number, number], options: { icon: unknown }) => { addTo: (map: LeafletMap) => void; bindPopup: (html: string) => void };
  divIcon: (options: { className: string; html: string; iconSize: number[]; iconAnchor: number[] }) => unknown;
  polyline: (latlngs: [number, number][], options: { color: string; weight: number }) => { addTo: (map: LeafletMap) => void };
};

type LeafletMap = {
  remove: () => void;
  setView: (center: [number, number], zoom: number) => LeafletMap;
  fitBounds: (bounds: [number, number][], options: { padding: number[] }) => void;
};

function BulkPanel({ people, count, onClose, onApply }: { people: Person[]; count: number; onClose: () => void; onApply: (personId: string, day: string, hour: number) => Promise<void> }) {
  return (
    <form className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4" onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); void onApply(String(form.get("person")), String(form.get("day")), Number(form.get("hour"))); }}>
      <div className="w-full max-w-md rounded-lg bg-white p-4">
        <h2 className="text-lg font-medium">Bulk actions</h2>
        <p className="text-xs text-muted">{count || "No"} visits selected. Reassigning does not text the customer.</p>
        <select name="person" className="mt-3 h-8 w-full rounded-full border border-line px-3 text-xs">{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
        <input name="day" type="date" className="mt-2 h-8 w-full rounded-full border border-line px-3 text-xs" required />
        <input name="hour" type="number" min={7} max={17} defaultValue={8} className="mt-2 h-8 w-full rounded-full border border-line px-3 text-xs" />
        <div className="mt-3 flex justify-end gap-2"><Button variant="outline" type="button" onClick={onClose}>Cancel</Button><Button type="submit">Apply</Button></div>
      </div>
    </form>
  );
}

function OptimizePreview({ date, people, onClose, onApplied }: { date: string; people: Person[]; onClose: () => void; onApplied: () => void }) {
  const [userId, setUserId] = useState(people[0]?.id ?? "");
  const [preview, setPreview] = useState<{ engine: string; totalMiles: number; totalMinutes: number; note: string; stops: { id: string; kind: string; number: string; name: string; address: string | null; order: number }[]; skipped: { number: string; reason: string }[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!userId) return;
    setPreview(null);
    setError("");
    api<typeof preview>(`/dispatch/route?date=${encodeURIComponent(date)}&userId=${encodeURIComponent(userId)}`)
      .then(setPreview)
      .catch((err) => setError(err instanceof ApiError ? err.message : "The route didn't load."));
  }, [date, userId]);

  async function apply() {
    if (!preview) return;
    setBusy(true);
    try {
      await api("/dispatch/route/apply", { method: "POST", body: JSON.stringify({ date, userId, stops: preview.stops.map((stop) => ({ id: stop.id, kind: stop.kind })) }) });
      onApplied();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The order didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4">
      <div className="w-full max-w-md rounded-lg bg-white p-4" data-testid="optimize-route-dialog">
        <h2 className="text-lg font-medium">Optimize Route</h2>
        <p className="text-xs text-muted">{prettyDate(date)}. Stops are ordered to cut drive time. Appointment times stay the same until you apply the stop order.</p>
        <label className="mt-3 grid gap-1 text-[12px]">Crew or estimator
          <select className="h-8 rounded border border-line px-2" value={userId} onChange={(event) => setUserId(event.target.value)} data-testid="optimize-assignee">
            {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </label>
        {preview ? (
          <>
            <p className="mt-3 text-[12px]"><b>{preview.totalMiles} mi</b> · about <b>{preview.totalMinutes} min</b> drive · {preview.engine === "google_routes" ? "Google Routes" : "SPL Field estimator"}</p>
            <p className="text-[11px] text-muted">{preview.note}</p>
            <ol className="mt-3 space-y-1 text-[12px]">{preview.stops.map((stop) => <li key={`${stop.kind}:${stop.id}`}>{stop.order}. {stop.name} · {stop.number}{stop.address ? ` · ${stop.address}` : ""}</li>)}</ol>
            {preview.stops.length === 0 ? <p className="mt-3 text-xs text-muted">No located visits for this person on this day.</p> : null}
            {preview.skipped.length ? <p className="mt-2 text-[11px] text-muted">Skipped: {preview.skipped.map((item) => item.number).join(", ")}</p> : null}
          </>
        ) : !error ? <p className="mt-3 text-xs text-muted">Building the route…</p> : null}
        {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy || !preview?.stops.length} onClick={() => void apply()} data-testid="apply-route-order">Apply Order</Button>
        </div>
      </div>
    </div>
  );
}
