import {
  DEFAULT_CHECKLIST,
  FORTRESS_GHL,
  FORTRESS_WISETACK_PREQUAL_URL,
  PILOT_COMPANY_NAME,
  TEMPLATE_SEEDS,
  dateKeyInZone,
  zonedTimeToUtc,
} from "@serviceprolink/shared";
import { id, run, tx, type DB } from "./db";
import { seedOfficeLayer } from "./seedOffice";
import { hashPassword } from "./password";

/** Local and test seed password only. Production must set PILOT_SEED_PASSWORD. */
export const LOCAL_DEMO_PASSWORD = "pilot-demo";
export const DAWN_EMAIL = "dmenke2222@gmail.com";

export function fortressFromNumber(): string {
  const configured = process.env.FORTRESS_FROM_NUMBER?.trim();
  return configured || FORTRESS_GHL.smsFromNumber;
}

export function resolveSeedPassword(options?: { password?: string; mustChangePassword?: boolean }): { password: string; mustChangePassword: boolean } {
  const configured = options?.password?.trim() || process.env.PILOT_SEED_PASSWORD?.trim() || "";
  if (!configured) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Set PILOT_SEED_PASSWORD before seeding in production. The local demo password is not used.");
    }
    return {
      password: LOCAL_DEMO_PASSWORD,
      mustChangePassword: options?.mustChangePassword ?? process.env.NODE_ENV !== "test",
    };
  }
  if (configured.length < 8) throw new Error("PILOT_SEED_PASSWORD must be at least 8 characters.");
  return {
    password: configured,
    mustChangePassword: options?.mustChangePassword ?? process.env.NODE_ENV === "production",
  };
}

export const IDS = {
  company: "co_fortress",
  gulf: "off_gulf_breeze",
  pensacola: "off_pensacola",
  panama: "off_panama_city",
  crew: "crew_gulf_breeze",
  template: "tpl_floor_default",
  rick: "usr_rick",
  adam: "usr_adam",
  dawn: "usr_dawn",
  julia: "usr_julia",
  justin: "usr_justin",
} as const;

type SeedUser = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: "owner" | "dispatcher" | "crew_lead" | "crew_member";
  notes: string;
};

const TEAM: SeedUser[] = [
  {
    id: IDS.rick,
    name: "Rick Mauro",
    email: "rickmauro1@hotmail.com",
    phone: "+18507911783",
    role: "owner",
    notes: "Owner. Also on the Gulf Breeze pilot crew. Admin in the Housecall Pro export.",
  },
  {
    id: IDS.adam,
    name: "Adam Keenum",
    email: "lukekeenum@gmail.com",
    phone: "+12052944356",
    role: "crew_lead",
    notes: "Gulf Breeze crew lead.",
  },
  {
    id: IDS.dawn,
    name: "Dawn Menke",
    email: DAWN_EMAIL,
    phone: "+18507123167",
    role: "dispatcher",
    notes: "Dispatcher for the Fortress pilot. Listed as Admin in Housecall Pro.",
  },
  {
    id: IDS.julia,
    name: "Julia",
    email: "julia@placeholder.serviceprolink.local",
    phone: null,
    role: "dispatcher",
    notes: "Dispatcher. Contact info TBD — replace email and phone before relying on this login.",
  },
  {
    id: IDS.justin,
    name: "Justin Brown",
    email: "concrete0079@gmail.com",
    phone: "+18502859507",
    role: "crew_member",
    notes: "Field tech in Housecall Pro. Not on the Gulf Breeze pilot crew yet.",
  },
  {
    id: "usr_dillon",
    name: "Dillon Warren",
    email: "dillonwarren1982@yahoo.com",
    phone: "+18502096423",
    role: "crew_member",
    notes: "Field tech in Housecall Pro. Not on the Gulf Breeze pilot crew yet.",
  },
  {
    id: "usr_daydrian",
    name: "Daydrian Lipford",
    email: "daydrain@gmail.com",
    phone: "+18505573414",
    role: "crew_member",
    notes: "Field tech in Housecall Pro. Not on the Gulf Breeze pilot crew yet.",
  },
  {
    id: "usr_kyle",
    name: "Kyle Overstreet",
    email: "kyle.a.overstreet21@gmail.com",
    phone: "+13378027494",
    role: "dispatcher",
    notes: "Office staff in Housecall Pro. Seeded as dispatcher.",
  },
  {
    id: "usr_sergio",
    name: "Sergio Reyes",
    email: "sergio@goldsharksolutions.com",
    phone: "+18135414317",
    role: "owner",
    notes: "Admin in Housecall Pro. Seeded as owner.",
  },
  {
    id: "usr_leo",
    name: "Leo Duro",
    email: "leo@serviceprolink.io",
    phone: "+18505160304",
    role: "owner",
    notes: "Admin in Housecall Pro. Seeded as owner.",
  },
  {
    id: "usr_thomas",
    name: "Thomas Craze",
    email: "craze.thomas@gmail.com",
    phone: "+18504617426",
    role: "crew_member",
    notes: "Field tech in Housecall Pro. Not on the Gulf Breeze pilot crew yet.",
  },
  {
    id: "usr_keith",
    name: "Keith Kirkland",
    email: "kirkland909@gmail.com",
    phone: "+12565537503",
    role: "crew_member",
    notes: "Field tech in Housecall Pro. Not on the Gulf Breeze pilot crew yet.",
  },
];

const EMPTY_FIELDS = { contact: {}, opportunity: {} };

export function seedFortress(db: DB, options?: { inProgressStageId?: string; now?: Date; webhookSecret?: string; password?: string; mustChangePassword?: boolean }): void {
  const now = options?.now ?? new Date();
  const inProgress = options?.inProgressStageId ?? process.env.GHL_IN_PROGRESS_STAGE_ID ?? "";
  const webhookSecret = options?.webhookSecret ?? (process.env.GHL_WEBHOOK_SECRET || "dev-webhook-secret");
  const seedPassword = resolveSeedPassword(options);
  const passwordHash = hashPassword(seedPassword.password);
  const mustChangePassword = seedPassword.mustChangePassword ? 1 : 0;
  const createdAt = now.toISOString();

  tx(db, () => {
    run(
      db,
      `INSERT INTO companies (id, name, slug, timezone, shop_phone, legal_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      IDS.company,
      PILOT_COMPANY_NAME,
      "fortress",
      FORTRESS_GHL.timezone,
      "(850) 860-1181",
      "Air Duct Cleaning of NWFL, LLC",
      createdAt,
    );
    run(db, `INSERT INTO offices (id, company_id, name, address, city, state, postal_code) VALUES (?, ?, ?, ?, ?, ?, ?)`, IDS.gulf, IDS.company, "Gulf Breeze", "3106 Gulf Breeze Pkwy", "Gulf Breeze", "FL", "32563");
    run(db, `UPDATE companies SET default_office_id = ?, job_prefix = 'FT' WHERE id = ?`, IDS.gulf, IDS.company);
    run(
      db,
      `UPDATE companies SET financing_enabled = 1, financing_provider = 'wisetack', financing_url = ?, financing_apply_url = ?, financing_min_amount = 500 WHERE id = ?`,
      FORTRESS_WISETACK_PREQUAL_URL,
      FORTRESS_WISETACK_PREQUAL_URL,
      IDS.company,
    );
    run(db, `INSERT INTO offices (id, company_id, name, address, city, state, postal_code) VALUES (?, ?, ?, ?, ?, ?, ?)`, IDS.pensacola, IDS.company, "Pensacola", null, "Pensacola", "FL", null);
    run(db, `INSERT INTO offices (id, company_id, name, address, city, state, postal_code) VALUES (?, ?, ?, ?, ?, ?, ?)`, IDS.panama, IDS.company, "Panama City", null, "Panama City", "FL", null);

    for (const user of TEAM) {
      run(
        db,
        `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        user.id,
        IDS.company,
        IDS.gulf,
        user.name,
        user.email,
        user.phone,
        user.role,
        passwordHash,
        mustChangePassword,
        user.notes,
        createdAt,
      );
    }

    run(
      db,
      `INSERT INTO crews (id, company_id, office_id, name, lead_user_id) VALUES (?, ?, ?, ?, ?)`,
      IDS.crew,
      IDS.company,
      IDS.gulf,
      "Gulf Breeze",
      IDS.adam,
    );
    run(db, `INSERT INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, IDS.adam);
    run(db, `INSERT INTO crew_members (crew_id, user_id) VALUES (?, ?)`, IDS.crew, IDS.rick);

    run(
      db,
      `INSERT INTO ghl_connections (
        company_id, location_id, pipeline_id, pipeline_name, job_scheduled_stage_id, job_scheduled_stage_name,
        in_progress_stage_id, in_progress_stage_name, job_completed_stage_id, job_completed_stage_name,
        sms_from_number, timezone, quiet_start_hour, quiet_end_hour, webhook_secret, custom_field_ids_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      IDS.company,
      FORTRESS_GHL.locationId,
      FORTRESS_GHL.pipelineId,
      FORTRESS_GHL.pipelineName,
      FORTRESS_GHL.jobScheduledStageId,
      FORTRESS_GHL.jobScheduledStageName,
      inProgress,
      FORTRESS_GHL.inProgressStageName,
      FORTRESS_GHL.jobCompletedStageId,
      FORTRESS_GHL.jobCompletedStageName,
      fortressFromNumber(),
      FORTRESS_GHL.timezone,
      FORTRESS_GHL.quietStartHour,
      FORTRESS_GHL.quietEndHour,
      webhookSecret,
      JSON.stringify(EMPTY_FIELDS),
      createdAt,
    );
    run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'job', 1000)`, IDS.company);
    run(
      db,
      `INSERT INTO booking_channel_preferences (company_id, google_ai_mode_enabled, updated_at, updated_by) VALUES (?, 0, ?, NULL)`,
      IDS.company,
      createdAt,
    );

    run(
      db,
      `INSERT INTO checklist_templates (id, company_id, name, job_type, is_default, updated_at) VALUES (?, ?, ?, ?, 1, ?)`,
      IDS.template,
      IDS.company,
      "Floor coating",
      null,
      createdAt,
    );
    DEFAULT_CHECKLIST.forEach((step, index) => {
      run(
        db,
        `INSERT INTO checklist_template_items (
          id, template_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        `titem_${step.key}`,
        IDS.template,
        index + 1,
        step.key,
        step.label,
        step.instructions,
        step.requirePhoto ? 1 : 0,
        step.requireReading ? 1 : 0,
        step.readingLabel ?? null,
        step.readingUnit ?? null,
      );
    });

    for (const template of TEMPLATE_SEEDS) {
      run(
        db,
        `INSERT INTO message_templates (id, company_id, key, name, body, automated, send_local_time) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        `mt_${template.key}`,
        IDS.company,
        template.key,
        template.name,
        template.body,
        template.automated ? 1 : 0,
        template.sendLocalTime,
      );
    }

    const todayKey = dateKeyInZone(now, FORTRESS_GHL.timezone);
    const [year, month, day] = todayKey.split("-").map(Number);
    const start = zonedTimeToUtc({ year, month, day, hour: 10, minute: 0, second: 0 }, FORTRESS_GHL.timezone);
    const end = zonedTimeToUtc({ year, month, day, hour: 14, minute: 0, second: 0 }, FORTRESS_GHL.timezone);
    insertSample(db, {
      customerId: "cus_sample_garage",
      jobId: "job_sample_garage",
      opportunityId: "sample-opportunity-garage",
      contactId: "sample-contact-garage",
      first: "Pat",
      last: "Sample",
      phone: "+18505550100",
      address: "100 Sample Court",
      title: "Sample garage coat",
      area: "garage",
      sqft: 480,
      color: "Domino",
      gate: "0000",
      notes: "Sample job for crew training. Not a real customer. Live GHL will not text or move this record.",
      crewId: IDS.crew,
      start: start.toISOString(),
      end: end.toISOString(),
      now,
    });
    insertSample(db, {
      customerId: "cus_sample_patio",
      jobId: "job_sample_patio",
      opportunityId: "sample-opportunity-patio",
      contactId: "sample-contact-patio",
      first: "Jordan",
      last: "Sample",
      phone: "+18505550101",
      address: "200 Sample Court",
      title: "Sample patio — unassigned",
      area: "patio",
      sqft: 220,
      color: "Tan",
      gate: null,
      notes: "Sample unscheduled job so the office can practice assign and schedule. Not a real customer.",
      crewId: null,
      start: null,
      end: null,
      now,
    });
  });
  seedOfficeLayer(db, now);
}

function insertSample(
  db: DB,
  sample: {
    customerId: string;
    jobId: string;
    opportunityId: string;
    contactId: string;
    first: string;
    last: string;
    phone: string;
    address: string;
    title: string;
    area: string;
    sqft: number;
    color: string;
    gate: string | null;
    notes: string;
    crewId: string | null;
    start: string | null;
    end: string | null;
    now: Date;
  },
): void {
  const stamp = sample.now.toISOString();
  run(
    db,
    `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    sample.customerId,
    IDS.company,
    sample.contactId,
    sample.first,
    sample.last,
    sample.phone,
    null,
    sample.address,
    "Gulf Breeze",
    "FL",
    "32561",
    stamp,
  );
  const number = nextNumber(db, IDS.company);
  run(
    db,
    `INSERT INTO jobs (
      id, company_id, number, customer_id, office_id, crew_id, ghl_opportunity_id, ghl_appointment_id, title, status,
      work_type, area_type, square_footage, color, sales_notes, gate_code, monetary_value, address1, city, state, postal_code,
      scheduled_start, scheduled_end, started_at, completed_at, source, needs_attention_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'scheduled', 'install', ?, ?, ?, ?, ?, NULL, ?, 'Gulf Breeze', 'FL', '32561', ?, ?, NULL, NULL, 'sample', NULL, ?, ?)`,
    sample.jobId,
    IDS.company,
    number,
    sample.customerId,
    IDS.gulf,
    sample.crewId,
    sample.opportunityId,
    sample.title,
    sample.area,
    sample.sqft,
    sample.color,
    sample.notes,
    sample.gate,
    sample.address,
    sample.start,
    sample.end,
    stamp,
    stamp,
  );
  copyDefaultChecklist(db, sample.jobId);
}

export function nextNumber(db: DB, companyId: string): string {
  const prefix = (db.prepare(`SELECT job_prefix FROM companies WHERE id = ?`).get(companyId) as { job_prefix: string | null } | undefined)?.job_prefix || "JOB";
  run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'job', 1000) ON CONFLICT(company_id, name) DO NOTHING`, companyId);
  // Skip numbers already taken (seeded/demo rows or a prefix change), instead of failing the insert with a 500.
  for (;;) {
    run(db, `UPDATE counters SET value = value + 1 WHERE company_id = ? AND name = 'job'`, companyId);
    const row = db.prepare(`SELECT value FROM counters WHERE company_id = ? AND name = 'job'`).get(companyId) as { value: number };
    const number = `${prefix}-${row.value}`;
    if (!db.prepare(`SELECT 1 FROM jobs WHERE company_id = ? AND number = ?`).get(companyId, number)) return number;
  }
}

export function copyDefaultChecklist(db: DB, jobId: string, areaType?: string | null): void {
  const company = db.prepare(`SELECT company_id FROM jobs WHERE id = ?`).get(jobId) as { company_id: string };
  const specific = areaType
    ? (db.prepare(`SELECT id FROM checklist_templates WHERE company_id = ? AND job_type = ? ORDER BY updated_at DESC LIMIT 1`).get(company.company_id, areaType) as { id: string } | undefined)
    : undefined;
  const template =
    specific ??
    (db.prepare(`SELECT id FROM checklist_templates WHERE company_id = ? AND is_default = 1 LIMIT 1`).get(company.company_id) as { id: string } | undefined);
  // A contractor company without a checklist template still gets its job; it just starts with no checklist.
  if (!template) return;
  const items = db
    .prepare(
      `SELECT step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit, position, item_type, required, options_json, section
       FROM checklist_template_items WHERE template_id = ? ORDER BY position`,
    )
    .all(template.id) as {
    step_key: string;
    label: string;
    instructions: string;
    require_photo: number;
    require_reading: number;
    reading_label: string | null;
    reading_unit: string | null;
    position: number;
    item_type: string | null;
    required: number | null;
    options_json: string | null;
    section: string | null;
  }[];
  for (const item of items) {
    run(
      db,
      `INSERT INTO job_checklist_items (
        id, job_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit, completed, item_type, required, options_json, section
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      id("chk"),
      jobId,
      item.position,
      item.step_key,
      item.label,
      item.instructions,
      item.require_photo,
      item.require_reading,
      item.reading_label,
      item.reading_unit,
      item.item_type ?? "check",
      item.required ?? 1,
      item.options_json ?? null,
      item.section ?? null,
    );
  }
}
