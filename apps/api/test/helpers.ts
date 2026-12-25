import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { createApp } from "../src/app";
import { grantCoatingVisualizerAccess, migrate, one, openDatabase, type DB } from "../src/db";
import { MockGhlClient } from "../src/ghl/mock";
import type { GhlClient } from "../src/ghl/types";
import { DAWN_EMAIL, IDS, LOCAL_DEMO_PASSWORD, seedFortress } from "../src/seed";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function createContext(options?: { inProgressStageId?: string; corsOrigins?: string[]; ghl?: GhlClient }) {
  const db = openDatabase(":memory:");
  migrate(db);
  const now = { value: new Date("2026-10-22T15:00:00.000Z") };
  seedFortress(db, {
    inProgressStageId: options?.inProgressStageId ?? "stage_in_progress_test",
    now: now.value,
    webhookSecret: "test-webhook-secret",
  });
  grantCoatingVisualizerAccess(db);
  // Existing tests turn on AI / auto-reply / automations. Production companies must certify first.
  db.prepare(`UPDATE companies SET consent_basis_certified = 1, consent_basis_certified_at = ? WHERE id = 'co_fortress'`).run(now.value.toISOString());
  // Custom clients are only for tests that talk to the app over HTTP. Callers that read
  // ghl.calls / ghl.messages use the default mock, so the return type stays MockGhlClient.
  const ghl = (options?.ghl ?? new MockGhlClient()) as MockGhlClient;
  const uploadDir = mkdtempSync(path.join(tmpdir(), "spl-"));
  const app = createApp({
    db,
    ghl,
    now: () => now.value,
    uploadDir,
    authSecret: "test-secret",
    publicApiUrl: "http://api.test",
    publicWebUrl: "http://web.test",
    corsOrigins: options?.corsOrigins,
  });
  return { db, ghl, app, now, uploadDir };
}

export async function login(app: ReturnType<typeof createApp>, email: string) {
  const response = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: LOCAL_DEMO_PASSWORD }),
  });
  const body = (await response.json()) as { token: string; mustChangePassword?: boolean; user: { id: string; role: string; crewIds: string[]; mustChangePassword?: boolean } };
  if (response.status !== 200) throw new Error(`login failed ${response.status} ${JSON.stringify(body)}`);
  return body;
}

export function auth(token: string, extra?: Record<string, string>): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json", ...extra };
}

export async function postWebhook(app: ReturnType<typeof createApp>, payload: unknown, secret = "test-webhook-secret") {
  return app.request("/webhooks/ghl", {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-secret": secret },
    body: JSON.stringify(payload),
  });
}

export function scheduledPayload(overrides?: Record<string, unknown>) {
  return {
    type: "OpportunityStageUpdate",
    locationId: FORTRESS_GHL.locationId,
    pipelineId: FORTRESS_GHL.pipelineId,
    pipelineStageId: FORTRESS_GHL.jobScheduledStageId,
    opportunity: {
      id: "opp_sam",
      name: "Sam garage",
      pipelineId: FORTRESS_GHL.pipelineId,
      pipelineStageId: FORTRESS_GHL.jobScheduledStageId,
      monetaryValue: 4800,
      contactId: "contact_sam",
    },
    contact: {
      id: "contact_sam",
      firstName: "Sam",
      lastName: "Rivera",
      phone: "(850) 555-0144",
      email: "sam@example.com",
      address1: "18 Palmetto Drive",
      city: "Gulf Breeze",
      state: "FL",
      postalCode: "32563",
    },
    customFields: {
      areaType: "Garage",
      squareFootage: 500,
      color: "Domino",
      gateCode: "4455",
      salesNotes: "Dog in the backyard.",
    },
    appointment: { id: "appt_sam", startTime: "2026-11-04T14:00:00.000Z", endTime: "2026-11-04T18:00:00.000Z" },
    ...overrides,
  };
}

export async function createAssignedJob(ctx: ReturnType<typeof createContext>) {
  const created = await postWebhook(ctx.app, scheduledPayload());
  const createdBody = (await created.json()) as { jobId: string; created: boolean };
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const patched = await ctx.app.request(`/jobs/${createdBody.jobId}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ crewId: IDS.crew }),
  });
  if (patched.status !== 200) throw new Error(await patched.text());
  return { jobId: createdBody.jobId, dawnToken: dawn.token, created: createdBody };
}

export async function fillChecklist(app: ReturnType<typeof createApp>, token: string, jobId: string) {
  const detail = await app.request(`/jobs/${jobId}`, { headers: auth(token) });
  const body = (await detail.json()) as {
    job: { checklistItems: { id: string; requirePhoto: boolean; requireReading: boolean }[] };
  };
  for (const item of body.job.checklistItems) {
    if (item.requirePhoto) {
      const photo = await app.request(`/jobs/${jobId}/photos`, {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, checklistItemId: item.id }),
      });
      if (photo.status !== 201) throw new Error(await photo.text());
    }
    const saved = await app.request(`/jobs/${jobId}/checklist/${item.id}`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ completed: true, reading: item.requireReading ? "3.2" : null }),
    });
    if (saved.status !== 200) throw new Error(await saved.text());
  }
}

export function messageRows(db: DB, jobId: string) {
  return db.prepare(`SELECT status, body, template_key, automated FROM messages WHERE job_id = ? ORDER BY created_at`).all(jobId) as {
    status: string;
    body: string;
    template_key: string | null;
    automated: number;
  }[];
}

export function jobStatus(db: DB, jobId: string) {
  return one<{ status: string; number: string }>(db, `SELECT status, number FROM jobs WHERE id = ?`, jobId);
}
