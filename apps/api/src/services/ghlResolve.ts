import { FORTRESS_GHL, GHL_CUSTOM_FIELDS, GHL_FIELD_KEYS, IN_PROGRESS_STAGE_NAME, ghlFieldKeyMatches, type GhlFieldIdMap, type GhlFieldKey } from "@serviceprolink/shared";
import { run } from "../db";
import type { GhlCustomField } from "../ghl/types";
import { loadConnection, logSync } from "./stageSync";
import { connectionFieldIds, stageIdReady, type AppDeps } from "./types";
import { ghlFor } from "./ghlConnect";

/** Only Fortress may fall back to its own known pipeline id; any other company with a blank id matches by pipeline name. */
const FORTRESS_COMPANY_ID = "co_fortress";

export type GhlResolveResult = {
  inProgressStageId: string;
  stageResolved: boolean;
  customFieldIds: GhlFieldIdMap;
  unresolved: { contact: GhlFieldKey[]; opportunity: GhlFieldKey[] };
  notice: string;
};

export function findInProgressStage(
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[],
  pipelineId: string,
): string | null {
  const pipeline = pipelines.find((item) => item.id === pipelineId) ?? pipelines.find((item) => item.name.trim().toLowerCase() === "field management");
  const stage = pipeline?.stages.find((item) => item.name.trim().toLowerCase() === IN_PROGRESS_STAGE_NAME.toLowerCase());
  return stage?.id?.trim() || null;
}

export function matchCustomFieldIds(fields: GhlCustomField[], model: "contact" | "opportunity"): Partial<Record<GhlFieldKey, string>> {
  const matched: Partial<Record<GhlFieldKey, string>> = {};
  for (const field of GHL_CUSTOM_FIELDS) {
    const hit = fields.find((item) => item.model === model && item.id && ghlFieldKeyMatches(item.fieldKey, field.key));
    if (hit) matched[field.key] = hit.id;
  }
  return matched;
}

function missingKeys(ids: Partial<Record<GhlFieldKey, string>>): GhlFieldKey[] {
  return GHL_FIELD_KEYS.filter((key) => !ids[key]);
}

/**
 * Fills a blank In Progress stage id and blank custom-field ids from the GHL
 * client. Does not create stages or fields, and does not send texts.
 * An id that is already saved is left alone.
 */
export async function resolveCompanyGhl(deps: AppDeps, companyId: string): Promise<GhlResolveResult> {
  const connection = loadConnection(deps.db, companyId);
  const now = deps.now();
  let stageId = connection.in_progress_stage_id.trim();
  let stageResolved = false;
  const notes: string[] = [];

  if (!stageIdReady(stageId)) {
    try {
      const pipelines = await ghlFor(deps, companyId).getPipelines({ locationId: connection.location_id });
      const found = findInProgressStage(pipelines, connection.pipeline_id || (companyId === FORTRESS_COMPANY_ID ? FORTRESS_GHL.pipelineId : ""));
      if (found) {
        stageId = found;
        stageResolved = true;
        run(deps.db, `UPDATE ghl_connections SET in_progress_stage_id = ?, updated_at = ? WHERE company_id = ?`, stageId, now.toISOString(), companyId);
        notes.push(`In Progress stage id ${stageId} came from the pipeline named "${IN_PROGRESS_STAGE_NAME}".`);
      } else {
        notes.push(`No stage named "${IN_PROGRESS_STAGE_NAME}" was in the pipeline response. The app did not create one.`);
      }
    } catch (error) {
      notes.push(error instanceof Error ? error.message : "Pipeline lookup failed.");
    }
  }

  const ids = connectionFieldIds(connection);
  for (const model of ["contact", "opportunity"] as const) {
    if (missingKeys(ids[model]).length === 0) continue;
    try {
      const fields = await ghlFor(deps, companyId).getCustomFields({ locationId: connection.location_id, model });
      const matched = matchCustomFieldIds(fields, model);
      for (const key of GHL_FIELD_KEYS) {
        if (!ids[model][key] && matched[key]) ids[model][key] = matched[key];
      }
    } catch (error) {
      notes.push(error instanceof Error ? error.message : `${model} custom field lookup failed.`);
    }
  }
  run(
    deps.db,
    `UPDATE ghl_connections SET custom_field_ids_json = ?, updated_at = ? WHERE company_id = ?`,
    JSON.stringify(ids),
    now.toISOString(),
    companyId,
  );
  const unresolved = { contact: missingKeys(ids.contact), opportunity: missingKeys(ids.opportunity) };
  if (unresolved.contact.length || unresolved.opportunity.length) {
    notes.push("Some Field App field ids are still blank. Live mode omits those fields until a lookup finds them.");
  } else {
    notes.push("Contact and opportunity field ids are saved separately.");
  }
  logSync(deps.db, {
    companyId,
    direction: "out",
    action: "ghl_lookup",
    status: stageId || unresolved.contact.length + unresolved.opportunity.length < GHL_FIELD_KEYS.length * 2 ? "ok" : "skipped",
    detail: { stageId: stageId || null, unresolved, mode: deps.ghl.mode },
    now,
  });
  return {
    inProgressStageId: stageId,
    stageResolved,
    customFieldIds: ids,
    unresolved,
    notice: notes.join(" "),
  };
}
