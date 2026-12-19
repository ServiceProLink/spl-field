import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { one, run, type DB } from "./db";
import { IDS } from "./seed";
import { loadUser } from "./services/access";
import { ensureAiSettings, receiveLeadMessage, resolveHold, startAiConversation, takeOver, staffReply, queueReviewRequests } from "./services/ai/rep";
import { ingestLead } from "./services/leads";
import { copyEstimateToJob, createEstimate } from "./services/office";
import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import type { AppDeps } from "./services/types";

/**
 * DEMO_MODE only. Made-up expenses, job costs and AI rep conversations so the GB-7 / GB-8
 * screens have something to show. Every name, number and receipt is fake. The AI rep
 * conversations run through the real engine; every outbound message lands in the outbox as blocked.
 */

const EXPENSES: [string, number, string | null, string, string, number, string, string | null][] = [
  // id, day offset, job, vendor, category, amount, description, receipt
  ["exp_demo_01", -3, "job_board_5", "Coatings Supply Co (sample)", "Materials", 461.5, "Polyaspartic, flake, grinder pads", "receipt-materials.png"],
  ["exp_demo_02", -6, "job_board_6", "Coatings Supply Co (sample)", "Materials", 612.4, "Patio base coat and topcoat", null],
  ["exp_demo_03", -10, "job_board_7", "Coatings Supply Co (sample)", "Materials", 538.2, "Flake system, 450 sq ft", null],
  ["exp_demo_04", -2, null, "Gulf Fuel Stop (sample)", "Fuel", 68.43, "Truck fuel", "receipt-fuel.png"],
  ["exp_demo_05", -9, null, "Gulf Fuel Stop (sample)", "Fuel", 74.1, "Truck fuel", null],
  ["exp_demo_06", -5, "job_board_6", "Equipment Rentals (sample)", "Equipment rental", 185, "Dust shroud grinder, 1 day", null],
  ["exp_demo_07", -12, null, "Sample Insurance Agency", "Insurance", 410, "Monthly general liability", null],
  ["exp_demo_08", -14, null, "Local Ads (sample)", "Marketing", 250, "Yard signs and door hangers", null],
  ["exp_demo_09", -1, null, "Software Co (sample)", "Software", 49, "Monthly software", null],
  ["exp_demo_10", -35, null, "Sample Insurance Agency", "Insurance", 410, "Monthly general liability", null],
  ["exp_demo_11", -38, null, "Coatings Supply Co (sample)", "Materials", 920, "Stock order: base coat, flake", null],
  ["exp_demo_12", -41, null, "Gulf Fuel Stop (sample)", "Fuel", 131.75, "Truck fuel", null],
  ["exp_demo_13", -44, null, "Tool Depot (sample)", "Tools", 289.99, "Replacement squeegees and rollers", null],
  ["exp_demo_14", -66, null, "Sample Insurance Agency", "Insurance", 410, "Monthly general liability", null],
  ["exp_demo_15", -70, null, "Local Ads (sample)", "Marketing", 600, "Home show booth", null],
];

const JOB_COSTS: [string, string, "materials" | "labor", string, number, number][] = [
  ["jc_demo_04", "job_board_7", "materials", "Shop stock: crack filler", 2, 22.5],
];

// Older finished jobs so the monthly profit chart has history. Revenue = job value (no invoice).
const HISTORY: [string, string, string, number, number, string, number, number][] = [
  // id, number, customer, day offset, value, title, materials, labor hours
  ["job_hist_1", "FT-0951", "cus_demo_1", -33, 3600, "Garage flake floor", 690, 16],
  ["job_hist_2", "FT-0952", "cus_demo_2", -39, 2450, "Patio coating", 520, 14],
  ["job_hist_3", "FT-0953", "cus_demo_3", -47, 5200, "Commercial bay coating", 1310, 30],
  ["job_hist_4", "FT-0941", "cus_demo_4", -62, 4100, "3-car garage metallic", 980, 22],
  ["job_hist_5", "FT-0942", "cus_demo_1", -71, 1850, "Porch coating", 380, 10],
  ["job_hist_6", "FT-0931", "cus_demo_2", -95, 3300, "Garage flake floor", 640, 16],
  ["job_hist_7", "FT-0921", "cus_demo_3", -120, 2900, "Pool deck reseal", 560, 15],
  ["job_hist_8", "FT-0911", "cus_demo_4", -150, 4400, "Garage flake floor", 900, 20],
];

const COMPLETED: [string, number][] = [
  ["job_board_5", -2],
  ["job_board_6", -5],
  ["job_board_7", -9],
];

export function seedDemoProfit(db: DB, now: Date, uploadDir: string): void {
  const day = (offset: number) => {
    const value = new Date(now);
    value.setUTCDate(value.getUTCDate() + offset);
    return value.toISOString();
  };
  for (const [jobId, offset] of COMPLETED) {
    run(db, `UPDATE jobs SET completed_at = ?, started_at = COALESCE(started_at, ?) WHERE id = ? AND company_id = ? AND status = 'complete'`, day(offset), day(offset), jobId, IDS.company);
  }
  for (const [id, number, customerId, offset, value, title, materials, hours] of HISTORY) {
    const customer = one<{ address1: string | null; city: string | null; postal_code: string | null }>(db, `SELECT address1, city, postal_code FROM customers WHERE id = ?`, customerId);
    if (!customer) continue;
    run(
      db,
      `INSERT INTO jobs (id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, monetary_value, address1, city, state, postal_code,
         scheduled_start, scheduled_end, started_at, completed_at, pipeline_stage, source, sales_notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'complete', 'install', ?, ?, ?, 'FL', ?, ?, ?, ?, ?, 'Paid', 'Website', 'Sample past job. Not a real customer.', ?, ?)
       ON CONFLICT(id) DO UPDATE SET scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end, started_at = excluded.started_at, completed_at = excluded.completed_at`,
      id, IDS.company, number, customerId, IDS.gulf, IDS.crew, IDS.adam, title, value, customer.address1, customer.city, customer.postal_code,
      day(offset), day(offset), day(offset), day(offset), day(offset - 7), day(offset),
    );
    run(db, `INSERT INTO job_costs (id, company_id, job_id, kind, description, qty, unit_cost, amount, created_by, created_at) VALUES (?, ?, ?, 'materials', 'Coating materials (sample)', 1, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`, `jcm_${id}`, IDS.company, id, materials, materials, IDS.rick, day(offset));
    run(db, `INSERT INTO job_costs (id, company_id, job_id, kind, description, qty, unit_cost, amount, created_by, created_at) VALUES (?, ?, ?, 'labor', 'Crew labor (sample)', ?, 30, ?, ?, ?) ON CONFLICT(id) DO NOTHING`, `jcl_${id}`, IDS.company, id, hours, hours * 30, IDS.rick, day(offset));
  }
  const receiptDir = path.join(uploadDir, IDS.company, "receipts");
  mkdirSync(receiptDir, { recursive: true });
  for (const [id, offset, jobId, vendor, category, amount, description, receipt] of EXPENSES) {
    if (jobId && !one(db, `SELECT id FROM jobs WHERE id = ?`, jobId)) continue;
    let receiptPath: string | null = null;
    if (receipt) {
      receiptPath = path.join(receiptDir, `${id}.png`);
      try {
        copyFileSync(new URL(`./demo-assets/${receipt}`, import.meta.url), receiptPath);
      } catch {
        receiptPath = null;
      }
    }
    run(
      db,
      `INSERT INTO expenses (id, company_id, job_id, spent_on, vendor, category, amount, description, payment_method, receipt_path, receipt_content_type, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Card', ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET spent_on = excluded.spent_on, receipt_path = excluded.receipt_path`,
      id,
      IDS.company,
      jobId,
      day(offset).slice(0, 10),
      vendor,
      category,
      amount,
      `${description}. Sample expense.`,
      receiptPath,
      receiptPath ? "image/png" : null,
      IDS.dawn,
      day(offset),
      day(offset),
    );
  }
  for (const [id, jobId, kind, description, qty, unitCost] of JOB_COSTS) {
    if (!one(db, `SELECT id FROM jobs WHERE id = ?`, jobId)) continue;
    run(
      db,
      `INSERT INTO job_costs (id, company_id, job_id, kind, description, qty, unit_cost, amount, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      id,
      IDS.company,
      jobId,
      kind,
      description,
      qty,
      unitCost,
      Math.round(qty * unitCost * 100) / 100,
      IDS.rick,
      day(-2),
    );
  }
}

type Script = { key: string; first: string; last: string; source: string; channel: "text" | "email" | "chat" | "dm" | "call"; city?: string; postal?: string; notes?: string; replies: string[] };

const SCRIPTS: Script[] = [
  { key: "booked", first: "Jordan", last: "Testlead", source: "Website", channel: "text", city: "Gulf Breeze", postal: "32563", notes: "Looking to get my garage floor done with the flake look", replies: ["It's a 2-car garage", "Next couple weeks", "2"] },
  { key: "active", first: "Casey", last: "Testlead", source: "Facebook", channel: "dm", notes: "How much for a pool deck?", replies: ["Around 600 sq ft", "Pensacola 32503"] },
  { key: "outside", first: "Drew", last: "Testlead", source: "Website", channel: "chat", notes: "Need my shop floor coated", replies: ["About 1500 sq ft", "Mobile, AL 36602"] },
  { key: "human", first: "Taylor", last: "Testlead", source: "Phone call", channel: "call", replies: ["Garage and a patio. Can a person call me back?"] },
  { key: "reviewed", first: "Riley", last: "Testlead", source: "Email", channel: "email", city: "Navarre", postal: "32566", notes: "Want a metallic floor in my 3 car garage", replies: ["ASAP", "1"] },
  // Route-based scheduling: a Pace lead the AI routes to Kelly (already in Pace that day). Stays a pending hold.
  { key: "routed", first: "Quinn", last: "Testlead", source: "Website", channel: "text", city: "Pace", postal: "32571", notes: "Looking for a flake floor in my 2 car garage", replies: ["Next couple weeks", "1"] },
];

/** Leads that arrive after the demo switches to "Office approves each reply": their first AI reply is a pending draft. */
const APPROVE_SCRIPTS: Script[] = [
  { key: "draft", first: "Morgan", last: "Testlead", source: "Website", channel: "text", city: "Pace", postal: "32571", notes: "Hi, can I get a quote for a 2 car garage floor?", replies: [] },
];

/** Runs the real AI rep engine on fake leads. Idempotent: skips once the seed leads exist. */
export async function seedDemoAi(deps: AppDeps): Promise<void> {
  ensureAiSettings(deps.db, IDS.company);
  run(deps.db, `UPDATE ai_rep_settings SET enabled = 1, review_after_complete = 1, estimator_user_id = COALESCE(estimator_user_id, ?), agent_name = 'Avery' WHERE company_id = ?`, IDS.rick, IDS.company);
  // Route-based scheduling: two estimators with home bases and territories (fake).
  run(
    deps.db,
    `UPDATE ai_rep_settings SET routing_json = ? WHERE company_id = ? AND routing_json IS NULL`,
    JSON.stringify({
      enabled: true,
      maxDriveMiles: 40,
      estimators: [
        { userId: IDS.rick, homeBase: "Gulf Breeze 32561", territory: ["Gulf Breeze", "Pensacola Beach", "Pensacola"], maxDriveMiles: null },
        { userId: "usr_kyle", homeBase: "Milton 32570", territory: ["Milton", "Pace", "Navarre"], maxDriveMiles: null },
      ],
    }),
    IDS.company,
  );
  if (one(deps.db, `SELECT id FROM leads WHERE company_id = ? AND external_id = 'demo-ai-seed-booked'`, IDS.company)) return;
  const owner = loadUser(deps.db, IDS.rick);
  if (owner) seedRouteAnchors(deps, owner);
  const dawn = loadUser(deps.db, IDS.dawn);
  // History runs in auto-send mode; the demo then switches to "Office approves each reply" (below).
  run(deps.db, `UPDATE ai_rep_settings SET reply_mode = 'auto' WHERE company_id = ?`, IDS.company);
  const ids: Record<string, string> = {};
  for (const script of [...SCRIPTS, ...APPROVE_SCRIPTS]) {
    if (script === APPROVE_SCRIPTS[0]) {
      run(deps.db, `UPDATE ai_rep_settings SET reply_mode = 'approve' WHERE company_id = ?`, IDS.company);
      // Casey answers the timeline question; the AI's slot offer now waits for the office as a draft.
      if (ids.active) await receiveLeadMessage(deps, IDS.company, ids.active, "Sometime next month");
    }
    const { leadId } = ingestLead(
      deps,
      IDS.company,
      {
        firstName: script.first,
        lastName: script.last,
        phone: script.channel === "email" ? null : `+18505550${String(170 + SCRIPTS.indexOf(script)).padStart(3, "0")}`,
        email: `${script.first.toLowerCase()}.${script.key}@example.com`,
        city: script.city ?? null,
        postalCode: script.postal ?? null,
        source: script.source,
        notes: script.notes ?? null,
        externalId: `demo-ai-seed-${script.key}`,
      },
      "webhook",
    );
    const conversationId = await startAiConversation(deps, IDS.company, leadId, script.channel);
    if (!conversationId) continue;
    ids[script.key] = conversationId;
    for (const reply of script.replies) await receiveLeadMessage(deps, IDS.company, conversationId, reply);
    if (script.key === "human" && dawn) {
      takeOver(deps, dawn, conversationId);
      await staffReply(deps, dawn, conversationId, "Hi Taylor, this is the office. I can call you at 2:30 today to talk through the garage and patio. Does that work?");
    }
    if (script.key === "reviewed" && owner) {
      const estimate = one<{ estimate_id: string | null }>(deps.db, `SELECT estimate_id FROM ai_conversations WHERE id = ?`, conversationId);
      if (estimate?.estimate_id) {
        // The office confirmed the AI's hold, then the job ran.
        await resolveHold(deps, dawn ?? owner, estimate.estimate_id, "confirm", {});
        const { jobId } = copyEstimateToJob(deps, owner, estimate.estimate_id) as { jobId: string };
        const stamp = deps.now().toISOString();
        run(deps.db, `INSERT INTO job_costs (id, company_id, job_id, kind, description, qty, unit_cost, amount, created_by, created_at) VALUES ('jc_demo_ai_m', ?, ?, 'materials', 'Metallic system, 650 sq ft (sample)', 1, 1480, 1480, ?, ?) ON CONFLICT(id) DO NOTHING`, IDS.company, jobId, IDS.rick, deps.now().toISOString());
        run(deps.db, `INSERT INTO job_costs (id, company_id, job_id, kind, description, qty, unit_cost, amount, created_by, created_at) VALUES ('jc_demo_ai_l', ?, ?, 'labor', 'Crew labor, 3 techs x 10 h (sample)', 30, 30, 900, ?, ?) ON CONFLICT(id) DO NOTHING`, IDS.company, jobId, IDS.rick, deps.now().toISOString());
        run(deps.db, `UPDATE jobs SET status = 'complete', pipeline_stage = 'Completed', monetary_value = 5850, started_at = ?, completed_at = ?, updated_at = ? WHERE id = ?`, stamp, stamp, stamp, jobId);
        queueReviewRequests(deps, IDS.company);
      }
    }
  }
}

/** Kelly's estimates out east (Navarre, Pace) on the next business days, so the AI can route Navarre/Pace leads to her. */
function seedRouteAnchors(deps: AppDeps, owner: NonNullable<ReturnType<typeof loadUser>>): void {
  const zone = "America/Chicago";
  const today = dateKeyInZone(deps.now(), zone).split("-").map(Number);
  const businessDays: { year: number; month: number; day: number }[] = [];
  for (let offset = 2; businessDays.length < 4 && offset < 14; offset += 1) {
    const date = new Date(Date.UTC(today[0], today[1] - 1, today[2] + offset));
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
    businessDays.push({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
  }
  const anchors: [number, number, string, string, string, string][] = [
    // business day index, hour, first, street, town, ZIP
    [0, 10, "Pat", "12 Sample Rd", "Navarre", "32566"],
    [1, 13, "Lee", "48 Example Ave", "Pace", "32571"],
    [2, 9, "Robin", "7 Demo Ct", "Milton", "32570"],
  ];
  for (const [index, hour, first, street, town, zip] of anchors) {
    const day = businessDays[index];
    if (!day) continue;
    const start = zonedTimeToUtc({ ...day, hour, minute: 0, second: 0 }, zone);
    createEstimate(deps, owner, {
      firstName: first,
      lastName: "Routesample",
      phone: null,
      email: `${first.toLowerCase()}.route@example.com`,
      address1: street,
      city: town,
      state: "FL",
      postalCode: zip,
      scheduledStart: start.toISOString(),
      scheduledEnd: new Date(start.getTime() + 3600_000).toISOString(),
      assigneeUserId: "usr_kyle",
      summary: "Garage floor estimate (sample, for route scheduling).",
      leadSource: "Website",
    });
  }
}
