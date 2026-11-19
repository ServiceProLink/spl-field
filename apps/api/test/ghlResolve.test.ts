import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL, GHL_FIELD_KEYS } from "@serviceprolink/shared";
import { one } from "../src/db";
import { LiveGhlClient } from "../src/ghl/live";
import { IDS } from "../src/seed";
import { resolveCompanyGhl } from "../src/services/ghlResolve";
import { auth, createContext, login } from "./helpers";

const STAGE_ID = "stage_in_progress_from_name";

function field(model: "contact" | "opportunity", key: string, id: string) {
  return { id, name: key, fieldKey: `${model}.${key}`, model, dataType: key === "square_footage" || key === "total_crew_hours" ? "NUMERICAL" : "TEXT" };
}

test("lookup stores the In Progress stage and separate contact and opportunity field ids", async () => {
  const ctx = createContext({ inProgressStageId: "" });
  ctx.ghl.pipelines = [
    {
      id: FORTRESS_GHL.pipelineId,
      name: "Field Management",
      stages: [
        { id: FORTRESS_GHL.jobScheduledStageId, name: "Job Scheduled" },
        { id: STAGE_ID, name: "In Progress" },
        { id: FORTRESS_GHL.jobCompletedStageId, name: "Job Completed" },
      ],
    },
  ];
  ctx.ghl.customFields = {
    contact: GHL_FIELD_KEYS.map((key, index) => field("contact", key, `contact_${index}`)),
    opportunity: GHL_FIELD_KEYS.map((key, index) => field("opportunity", key, `opp_${index}`)),
  };

  const result = await resolveCompanyGhl(
    { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" },
    IDS.company,
  );
  assert.equal(result.inProgressStageId, STAGE_ID);
  assert.equal(result.stageResolved, true);
  assert.deepEqual(result.unresolved.contact, []);
  assert.deepEqual(result.unresolved.opportunity, []);
  assert.equal(result.customFieldIds.contact.field_app_job_id, "contact_0");
  assert.equal(result.customFieldIds.opportunity.field_app_job_id, "opp_0");
  assert.notEqual(result.customFieldIds.contact.square_footage, result.customFieldIds.opportunity.square_footage);
  const row = one<{ in_progress_stage_id: string; custom_field_ids_json: string }>(
    ctx.db,
    `SELECT in_progress_stage_id, custom_field_ids_json FROM ghl_connections WHERE company_id = ?`,
    IDS.company,
  );
  assert.equal(row?.in_progress_stage_id, STAGE_ID);
  const saved = JSON.parse(row?.custom_field_ids_json ?? "{}") as { contact: { job_status: string }; opportunity: { job_status: string } };
  assert.equal(saved.contact.job_status, "contact_1");
  assert.equal(saved.opportunity.job_status, "opp_1");
  assert.equal(JSON.stringify(ctx.ghl.calls).includes("createStage"), false);
  assert.equal(ctx.ghl.messages.length, 0);

  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const looked = await ctx.app.request("/settings/ghl-lookup", { method: "POST", headers: auth(dawn.token) });
  assert.equal(looked.status, 200);
  const body = (await looked.json()) as { inProgressStageId: string; customFieldIds: { contact: { field_app_job_id: string } } };
  assert.equal(body.inProgressStageId, STAGE_ID);
  assert.equal(body.customFieldIds.contact.field_app_job_id, "contact_0");
});

test("a saved stage id and saved field id are not replaced by the lookup", async () => {
  const ctx = createContext({ inProgressStageId: "already_set" });
  ctx.ghl.pipelines = [
    {
      id: FORTRESS_GHL.pipelineId,
      name: "Field Management",
      stages: [{ id: STAGE_ID, name: "In Progress" }],
    },
  ];
  ctx.ghl.customFields = {
    contact: [field("contact", "field_app_job_id", "new_contact")],
    opportunity: [field("opportunity", "field_app_job_id", "new_opp")],
  };
  ctx.db
    .prepare(`UPDATE ghl_connections SET custom_field_ids_json = ? WHERE company_id = ?`)
    .run(JSON.stringify({ contact: { field_app_job_id: "keep_contact" }, opportunity: { field_app_job_id: "keep_opp" } }), IDS.company);

  const result = await resolveCompanyGhl(
    { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" },
    IDS.company,
  );
  assert.equal(result.stageResolved, false);
  assert.equal(result.inProgressStageId, "already_set");
  assert.equal(result.customFieldIds.contact.field_app_job_id, "keep_contact");
  assert.equal(result.customFieldIds.opportunity.field_app_job_id, "keep_opp");
  assert.equal(result.unresolved.contact.includes("job_status"), true);
});

test("live client reads pipeline stages and custom fields from mocked HTTP", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/customFields")) {
      const model = new URL(url).searchParams.get("model");
      return new Response(
        JSON.stringify({
          customFields: [
            { id: `${model}_job`, name: "Field App Job Id", fieldKey: `${model}.field_app_job_id`, dataType: "TEXT", model },
            { id: `${model}_sqft`, name: "Square Footage", fieldKey: `${model}.square_footage`, dataType: "NUMERICAL", model },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        pipelines: [
          {
            id: FORTRESS_GHL.pipelineId,
            name: "Field Management",
            stages: [
              { id: FORTRESS_GHL.jobScheduledStageId, name: "Job Scheduled" },
              { id: STAGE_ID, name: "In Progress" },
            ],
          },
        ],
      }),
      { status: 200 },
    );
  };
  const client = new LiveGhlClient({ token: "test-token", locationId: "loc_test", fetchImpl, sleepImpl: async () => {} });
  const pipelines = await client.getPipelines({ locationId: "loc_test" });
  const contactFields = await client.getCustomFields({ locationId: "loc_test", model: "contact" });
  const opportunityFields = await client.getCustomFields({ locationId: "loc_test", model: "opportunity" });
  assert.equal(pipelines[0]?.stages.find((stage) => stage.name === "In Progress")?.id, STAGE_ID);
  assert.equal(contactFields[0]?.fieldKey, "contact.field_app_job_id");
  assert.equal(opportunityFields.find((field) => field.fieldKey.endsWith("square_footage"))?.id, "opportunity_sqft");
  assert.equal(calls.some((url) => url.includes("/locations/loc_test/customFields?model=contact")), true);
  assert.equal(calls.some((url) => url.includes("/locations/loc_test/customFields?model=opportunity")), true);
  assert.equal(calls.some((url) => url.includes("create")), false);
});
