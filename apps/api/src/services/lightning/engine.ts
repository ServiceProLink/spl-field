/**
 * Lightning & Storm Safety: company settings, today's job status, countdown, and team alerts.
 * Public weather (GLM flashes, NWS polygons) is cached globally. Job state and settings stay on company_id.
 */
import {
  DEFAULT_ALL_CLEAR_MINUTES,
  DEFAULT_LIGHTNING_RADIUS_MILES,
  LIGHTNING_DISCLAIMER,
  LIGHTNING_SAFETY_LINE,
  canDispatch,
  clampAllClearMinutes,
  clampRadiusMiles,
  coversDate,
  dateKeyInZone,
  evaluateJobStormStatus,
  stormStatusLabel,
  type LightningFlash,
  type NwsStormAlert,
  type StormStatus,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../../db";
import { jobAssigneeIds } from "../assignees";
import { assertJobAccess, requireDispatch } from "../access";
import { ApiError } from "../errors";
import { featureOn, requireFeature } from "../features";
import { geocodeAddress } from "../geocode";
import { notifyUsers } from "../push";
import type { AppDeps, SessionUser } from "../types";
import { lightningProviderId, stormDataProvider } from "./provider";

const FEATURE = "lightningStormSafety" as const;
const STALE_MS = 90_000;

type SettingsRow = { company_id: string; radius_miles: number; all_clear_minutes: number; updated_at: string };
type JobStateRow = {
  job_id: string;
  company_id: string;
  status: StormStatus;
  last_strike_at: string | null;
  all_clear_at: string | null;
  entered_stop_at: string | null;
  cleared_at: string | null;
  updated_at: string;
};

export type LightningJobStatus = {
  jobId: string;
  status: StormStatus;
  label: string;
  countdownSeconds: number | null;
  allClearAt: string | null;
  lastStrikeAt: string | null;
  nearestStrikeMiles: number | null;
  watchReasons: string[];
  radiusMiles: number;
  watchRadiusMiles: number;
  allClearMinutes: number;
  lat: number | null;
  lng: number | null;
};

function zoneOf(db: DB, companyId: string): string {
  return one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId)?.timezone || "America/Chicago";
}

export function lightningSettings(db: DB, companyId: string) {
  const row = one<SettingsRow>(db, `SELECT company_id, radius_miles, all_clear_minutes, updated_at FROM lightning_settings WHERE company_id = ?`, companyId);
  return {
    enabled: featureOn(db, companyId, FEATURE),
    radiusMiles: clampRadiusMiles(row?.radius_miles ?? DEFAULT_LIGHTNING_RADIUS_MILES),
    allClearMinutes: clampAllClearMinutes(row?.all_clear_minutes ?? DEFAULT_ALL_CLEAR_MINUTES),
    disclaimer: LIGHTNING_DISCLAIMER,
    safetyLine: LIGHTNING_SAFETY_LINE,
    provider: lightningProviderId(),
    updatedAt: row?.updated_at ?? null,
  };
}

export function presentLightningSettings(db: DB, user: SessionUser) {
  requireFeature(db, user.companyId, FEATURE);
  return { ...lightningSettings(db, user.companyId), canEdit: user.role === "owner" };
}

export function updateLightningSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, FEATURE);
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only the owner can change lightning safety settings.");
  const current = lightningSettings(deps.db, user.companyId);
  const radiusMiles = input.radiusMiles === undefined ? current.radiusMiles : clampRadiusMiles(Number(input.radiusMiles));
  const allClearMinutes = input.allClearMinutes === undefined ? current.allClearMinutes : clampAllClearMinutes(Number(input.allClearMinutes));
  if (input.radiusMiles !== undefined && (!Number.isFinite(Number(input.radiusMiles)) || Number(input.radiusMiles) < 1 || Number(input.radiusMiles) > 50)) {
    throw new ApiError(400, "BAD_RADIUS", "Radius must be between 1 and 50 miles.");
  }
  if (input.allClearMinutes !== undefined && (!Number.isFinite(Number(input.allClearMinutes)) || Number(input.allClearMinutes) < 10 || Number(input.allClearMinutes) > 60)) {
    throw new ApiError(400, "BAD_COUNTDOWN", "All-clear minutes must be between 10 and 60.");
  }
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO lightning_settings (company_id, radius_miles, all_clear_minutes, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET radius_miles = excluded.radius_miles, all_clear_minutes = excluded.all_clear_minutes, updated_at = excluded.updated_at`,
    user.companyId,
    radiusMiles,
    allClearMinutes,
    now,
  );
  return presentLightningSettings(deps.db, user);
}

function cachedFlashes(db: DB, sinceIso: string): LightningFlash[] {
  return many<{ id: string; lat: number; lng: number; observed_at: string; energy: number | null; source: string }>(
    db,
    `SELECT id, lat, lng, observed_at, energy, source FROM lightning_flashes WHERE observed_at >= ? ORDER BY observed_at`,
    sinceIso,
  ).map((row) => ({ id: row.id, lat: row.lat, lng: row.lng, observedAt: row.observed_at, energy: row.energy, source: row.source }));
}

function cachedNws(db: DB): NwsStormAlert[] {
  return many<{ id: string; event: string; headline: string | null; onset: string | null; ends: string | null; polygons_json: string }>(
    db,
    `SELECT id, event, headline, onset, ends, polygons_json FROM lightning_nws_alerts`,
  ).map((row) => {
    let polygons: number[][][] = [];
    try {
      polygons = JSON.parse(row.polygons_json) as number[][][];
    } catch {
      polygons = [];
    }
    return { id: row.id, event: row.event, headline: row.headline, onset: row.onset, ends: row.ends, polygons };
  });
}

function seenGlmKeys(db: DB): Set<string> {
  return new Set(many<{ key: string }>(db, `SELECT key FROM lightning_glm_files`).map((row) => row.key));
}

function cacheIsFresh(db: DB, now: Date): boolean {
  const row = one<{ fetched_at: string }>(db, `SELECT fetched_at FROM lightning_fetch_state WHERE id = 1`);
  if (!row) return false;
  return now.getTime() - Date.parse(row.fetched_at) < STALE_MS;
}

export async function refreshStormCache(deps: AppDeps, force = false): Promise<void> {
  const now = deps.now();
  if (!force && process.env.NODE_ENV !== "test" && cacheIsFresh(deps.db, now)) return;
  const enabled = many<{ id: string; features_json: string | null }>(deps.db, `SELECT id, features_json FROM companies`).some((row) => featureOn(deps.db, row.id, FEATURE));
  if (!enabled && process.env.NODE_ENV !== "test") return;
  const provider = stormDataProvider();
  const since = new Date(now.getTime() - 50 * 60_000);
  const snapshot = await provider.fetchSnapshot({ now, since, seenKeys: seenGlmKeys(deps.db) });
  const fetchedAt = now.toISOString();
  for (const flash of snapshot.flashes) {
    const flashId = flash.id || id("ltf");
    run(
      deps.db,
      `INSERT OR IGNORE INTO lightning_flashes (id, source, lat, lng, observed_at, energy, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      flashId,
      flash.source ?? snapshot.provider,
      flash.lat,
      flash.lng,
      flash.observedAt,
      flash.energy ?? null,
      fetchedAt,
    );
  }
  run(deps.db, `DELETE FROM lightning_nws_alerts`);
  for (const alert of snapshot.nwsAlerts) {
    run(
      deps.db,
      `INSERT INTO lightning_nws_alerts (id, event, headline, onset, ends, polygons_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      alert.id,
      alert.event,
      alert.headline,
      alert.onset,
      alert.ends,
      JSON.stringify(alert.polygons),
      fetchedAt,
    );
  }
  for (const key of snapshot.glmKeys) {
    run(deps.db, `INSERT OR IGNORE INTO lightning_glm_files (key, fetched_at) VALUES (?, ?)`, key, fetchedAt);
  }
  const keepAfter = new Date(now.getTime() - 2 * 3_600_000).toISOString();
  run(deps.db, `DELETE FROM lightning_flashes WHERE observed_at < ?`, keepAfter);
  run(deps.db, `DELETE FROM lightning_glm_files WHERE fetched_at < ?`, keepAfter);
  run(
    deps.db,
    `INSERT INTO lightning_fetch_state (id, provider, fetched_at, flash_count, alert_count) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, fetched_at = excluded.fetched_at, flash_count = excluded.flash_count, alert_count = excluded.alert_count`,
    snapshot.provider,
    fetchedAt,
    snapshot.flashes.length,
    snapshot.nwsAlerts.length,
  );
}

type TodayJob = {
  id: string;
  number: string;
  title: string;
  status: string;
  scheduled_start: string | null;
  scheduled_end: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  assignee_user_id: string | null;
  crew_id: string | null;
  first_name: string | null;
  last_name: string | null;
};

function todayJobs(db: DB, companyId: string, now: Date): TodayJob[] {
  const tz = zoneOf(db, companyId);
  const today = dateKeyInZone(now, tz);
  return many<TodayJob>(
    db,
    `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, j.scheduled_end, j.address1, j.city, j.state, j.postal_code,
            j.assignee_user_id, j.crew_id, c.first_name, c.last_name
       FROM jobs j JOIN customers c ON c.id = j.customer_id
      WHERE j.company_id = ? AND j.status NOT IN ('complete', 'canceled', 'cancelled') AND j.scheduled_start IS NOT NULL`,
    companyId,
  ).filter((job) => coversDate(job.scheduled_start, job.scheduled_end, today, tz));
}

async function jobPoint(db: DB, job: TodayJob): Promise<{ lat: number; lng: number } | null> {
  const query = [job.address1, job.city, job.state, job.postal_code].filter(Boolean).join(", ");
  if (!query) return null;
  const point = await geocodeAddress(db, query);
  return { lat: point.lat, lng: point.lng };
}

function recipients(db: DB, job: TodayJob): string[] {
  const ids = new Set<string>();
  if (job.assignee_user_id) ids.add(job.assignee_user_id);
  for (const personId of jobAssigneeIds(db, job.id)) ids.add(personId);
  if (job.crew_id) {
    for (const row of many<{ user_id: string }>(db, `SELECT m.user_id FROM crew_members m JOIN users u ON u.id = m.user_id WHERE m.crew_id = ? AND u.active = 1`, job.crew_id)) {
      ids.add(row.user_id);
    }
  }
  for (const row of many<{ id: string; role: string }>(db, `SELECT id, role FROM users WHERE company_id = ? AND active = 1`, jobCompany(db, job.id))) {
    if (canDispatch(row.role as never)) ids.add(row.id);
  }
  return [...ids];
}

function jobCompany(db: DB, jobId: string): string {
  return one<{ company_id: string }>(db, `SELECT company_id FROM jobs WHERE id = ?`, jobId)?.company_id ?? "";
}

function presentStatus(jobId: string, result: ReturnType<typeof evaluateJobStormStatus>, point: { lat: number; lng: number } | null): LightningJobStatus {
  return {
    jobId,
    status: result.status,
    label: stormStatusLabel(result.status),
    countdownSeconds: result.countdownSeconds,
    allClearAt: result.allClearAt,
    lastStrikeAt: result.lastStrikeAt,
    nearestStrikeMiles: result.nearestStrikeMiles,
    watchReasons: result.watchReasons,
    radiusMiles: result.radiusMiles,
    watchRadiusMiles: result.watchRadiusMiles,
    allClearMinutes: result.allClearMinutes,
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
  };
}

async function evaluateCompany(deps: AppDeps, companyId: string, persist: boolean): Promise<LightningJobStatus[]> {
  const settings = lightningSettings(deps.db, companyId);
  const now = deps.now();
  const flashes = cachedFlashes(deps.db, new Date(now.getTime() - Math.max(settings.allClearMinutes, 45) * 60_000).toISOString());
  const nwsAlerts = cachedNws(deps.db);
  const out: LightningJobStatus[] = [];
  for (const job of todayJobs(deps.db, companyId, now)) {
    const point = await jobPoint(deps.db, job);
    if (!point) {
      out.push({
        jobId: job.id,
        status: "clear",
        label: "Clear",
        countdownSeconds: null,
        allClearAt: null,
        lastStrikeAt: null,
        nearestStrikeMiles: null,
        watchReasons: [],
        radiusMiles: settings.radiusMiles,
        watchRadiusMiles: settings.radiusMiles * 2,
        allClearMinutes: settings.allClearMinutes,
        lat: null,
        lng: null,
      });
      continue;
    }
    const result = evaluateJobStormStatus({
      now,
      job: point,
      radiusMiles: settings.radiusMiles,
      allClearMinutes: settings.allClearMinutes,
      flashes,
      nwsAlerts,
    });
    const previous = persist ? one<JobStateRow>(deps.db, `SELECT * FROM lightning_job_state WHERE job_id = ? AND company_id = ?`, job.id, companyId) : undefined;
    const enteredStop = persist && result.status === "stop_work" && previous?.status !== "stop_work";
    const cleared = persist && previous?.status === "stop_work" && result.status !== "stop_work";
    const enteredAt = enteredStop ? now.toISOString() : previous?.entered_stop_at ?? (result.status === "stop_work" ? now.toISOString() : null);
    const clearedAt = cleared ? now.toISOString() : previous?.cleared_at ?? null;
    if (persist) {
      run(
        deps.db,
        `INSERT INTO lightning_job_state (job_id, company_id, status, last_strike_at, all_clear_at, entered_stop_at, cleared_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET company_id = excluded.company_id, status = excluded.status, last_strike_at = excluded.last_strike_at,
           all_clear_at = excluded.all_clear_at, entered_stop_at = excluded.entered_stop_at, cleared_at = excluded.cleared_at, updated_at = excluded.updated_at`,
        job.id,
        companyId,
        result.status,
        result.lastStrikeAt,
        result.allClearAt,
        enteredAt,
        clearedAt,
        now.toISOString(),
      );
    }
    if (enteredStop) {
      const who = `${job.first_name ?? ""} ${job.last_name ?? ""}`.trim() || job.title;
      await notifyUsers(deps, {
        companyId,
        userIds: recipients(deps.db, job),
        kind: "lightning_stop_work",
        refId: `${job.id}@stop@${enteredAt}`,
        title: `Stop Work: ${job.number}`,
        body: `Lightning within ${settings.radiusMiles} miles of ${who}. All-clear countdown ${settings.allClearMinutes} min. ${LIGHTNING_SAFETY_LINE} Supplemental alert only.`,
      });
    }
    if (cleared) {
      const who = `${job.first_name ?? ""} ${job.last_name ?? ""}`.trim() || job.title;
      await notifyUsers(deps, {
        companyId,
        userIds: recipients(deps.db, job),
        kind: "lightning_all_clear",
        refId: `${job.id}@clear@${clearedAt}`,
        title: `All clear: ${job.number}`,
        body: `No lightning within ${settings.radiusMiles} miles of ${who} for ${settings.allClearMinutes} minutes. Stay alert. ${LIGHTNING_SAFETY_LINE}`,
      });
    }
    out.push(presentStatus(job.id, result, point));
  }
  return out;
}

export async function runLightningWatch(deps: AppDeps, companyId?: string): Promise<number> {
  await refreshStormCache(deps, process.env.NODE_ENV === "test");
  const companies = companyId
    ? [{ id: companyId }]
    : many<{ id: string }>(deps.db, `SELECT id FROM companies WHERE status = 'active'`);
  let jobs = 0;
  for (const company of companies) {
    if (!featureOn(deps.db, company.id, FEATURE)) continue;
    jobs += (await evaluateCompany(deps, company.id, true)).length;
  }
  return jobs;
}

export async function lightningStatusForUser(deps: AppDeps, user: SessionUser, date?: string) {
  if (!featureOn(deps.db, user.companyId, FEATURE)) {
    return { enabled: false, disclaimer: LIGHTNING_DISCLAIMER, safetyLine: LIGHTNING_SAFETY_LINE, jobs: [] as LightningJobStatus[] };
  }
  await refreshStormCache(deps);
  const jobs = await evaluateCompany(deps, user.companyId, false);
  // Status reads never write job state. The background watch owns Stop Work / all-clear alerts.
  const visible = canDispatch(user.role)
    ? jobs
    : jobs.filter((job) => {
        const row = one<TodayJob>(
          deps.db,
          `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, j.scheduled_end, j.address1, j.city, j.state, j.postal_code, j.assignee_user_id, j.crew_id, NULL as first_name, NULL as last_name
             FROM jobs j WHERE j.id = ? AND j.company_id = ?`,
          job.jobId,
          user.companyId,
        );
        if (!row) return false;
        if (row.assignee_user_id === user.id) return true;
        if (jobAssigneeIds(deps.db, row.id).includes(user.id)) return true;
        if (row.crew_id && user.crewIds.includes(row.crew_id)) return true;
        return false;
      });
  void date;
  return {
    ...lightningSettings(deps.db, user.companyId),
    enabled: true,
    jobs: visible,
  };
}

export async function lightningForJob(deps: AppDeps, user: SessionUser, jobId: string) {
  requireFeature(deps.db, user.companyId, FEATURE);
  const job = one<TodayJob & { company_id: string }>(
    deps.db,
    `SELECT j.id, j.company_id, j.number, j.title, j.status, j.scheduled_start, j.scheduled_end, j.address1, j.city, j.state, j.postal_code, j.assignee_user_id, j.crew_id, c.first_name, c.last_name
       FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.id = ? AND j.company_id = ?`,
    jobId,
    user.companyId,
  );
  if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  assertJobAccess(deps.db, user, jobId);
  await refreshStormCache(deps);
  const settings = lightningSettings(deps.db, user.companyId);
  const point = await jobPoint(deps.db, job);
  const now = deps.now();
  const flashes = cachedFlashes(deps.db, new Date(now.getTime() - 45 * 60_000).toISOString());
  const nearby = point
    ? flashes
        .map((flash) => ({ ...flash, miles: Math.round(evaluateJobStormStatus({ now, job: point, radiusMiles: settings.radiusMiles, allClearMinutes: settings.allClearMinutes, flashes: [flash], nwsAlerts: [] }).nearestStrikeMiles! * 10) / 10 }))
        .filter((flash) => flash.miles <= settings.radiusMiles * 2 + 5)
        .slice(-80)
    : [];
  const status = point
    ? presentStatus(
        job.id,
        evaluateJobStormStatus({ now, job: point, radiusMiles: settings.radiusMiles, allClearMinutes: settings.allClearMinutes, flashes, nwsAlerts: cachedNws(deps.db) }),
        point,
      )
    : presentStatus(job.id, evaluateJobStormStatus({ now, job: { lat: 0, lng: 0 }, radiusMiles: settings.radiusMiles, allClearMinutes: settings.allClearMinutes, flashes: [], nwsAlerts: [] }), null);
  return {
    enabled: true,
    disclaimer: LIGHTNING_DISCLAIMER,
    safetyLine: LIGHTNING_SAFETY_LINE,
    settings,
    status,
    flashes: nearby.map((flash) => ({ lat: flash.lat, lng: flash.lng, observedAt: flash.observedAt, miles: flash.miles })),
    nwsAlerts: cachedNws(deps.db).map((alert) => ({ id: alert.id, event: alert.event, headline: alert.headline })),
  };
}

export function requireLightningOffice(user: SessionUser): void {
  requireDispatch(user);
}
