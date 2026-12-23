import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { addDaysKey, commissionSplit, dateKeyInZone, esignInvite, sellerNetSheet, showingFeedbackRequest, STARTER_COMPLIANCE_TEMPLATES, STARTER_DEAL_CHECKLIST } from "@serviceprolink/shared";
import { many, one, run, tx, type DB } from "../db";
import { hashPassword } from "../password";
import { defaultPermissions } from "../services/office";
import { ensureCompanyBasics, ensureSubscription } from "../services/platform";
import { extractContractRules } from "./aiFeatures";
import { applyPlaybooksForCompany, ensureStarterPlaybooks } from "./playbooks";
import { ensureDemoOnboardingLink } from "./onboarding";
import { placeKey } from "../services/housePoint";

/**
 * Dedicated sample brokerage for DealSteward. Every row uses company id co_ds_demo.
 * Reset deletes only that id. Fortress, the public contractor demo, and brokerages
 * created later are never read or written here.
 */
export const DEALSTEWARD_DEMO_COMPANY_ID = "co_ds_demo";
export const DEALSTEWARD_DEMO_OWNER_ID = "usr_ds_maya";
export const DEALSTEWARD_DEMO_COORDINATOR_ID = "usr_ds_taylor";
export const DEALSTEWARD_DEMO_AGENT_ID = "usr_ds_jordan";
export const DEALSTEWARD_DEMO_PRIYA_ID = "usr_ds_priya";
export const DEALSTEWARD_DEMO_LUIS_ID = "usr_ds_luis";

export const DEALSTEWARD_DEMO_PASSWORD = "HarborPine-demo";
export const DEALSTEWARD_DEMO_OWNER_EMAIL = "maya@harborpine-demo.example";
export const DEALSTEWARD_DEMO_COORDINATOR_EMAIL = "taylor@harborpine-demo.example";
export const DEALSTEWARD_DEMO_AGENT_EMAIL = "jordan@harborpine-demo.example";
export const DEALSTEWARD_DEMO_PRIYA_EMAIL = "priya@harborpine-demo.example";
export const DEALSTEWARD_DEMO_LUIS_EMAIL = "luis@harborpine-demo.example";

export const DEALSTEWARD_DEMO_PERSONAS = [
  { key: "maya", email: DEALSTEWARD_DEMO_OWNER_EMAIL, userId: DEALSTEWARD_DEMO_OWNER_ID, name: "Maya Chen", title: "Managing Broker" },
  { key: "taylor", email: DEALSTEWARD_DEMO_COORDINATOR_EMAIL, userId: DEALSTEWARD_DEMO_COORDINATOR_ID, name: "Taylor Brooks", title: "Transaction Coordinator" },
  { key: "jordan", email: DEALSTEWARD_DEMO_AGENT_EMAIL, userId: DEALSTEWARD_DEMO_AGENT_ID, name: "Jordan Hale", title: "Agent" },
  { key: "priya", email: DEALSTEWARD_DEMO_PRIYA_EMAIL, userId: DEALSTEWARD_DEMO_PRIYA_ID, name: "Priya Shah", title: "Agent" },
  { key: "luis", email: DEALSTEWARD_DEMO_LUIS_EMAIL, userId: DEALSTEWARD_DEMO_LUIS_ID, name: "Luis Ortega", title: "Agent" },
] as const;

export type DealStewardDemoPersona = (typeof DEALSTEWARD_DEMO_PERSONAS)[number];

/**
 * Resolves a sample-brokerage sign-in. Only the five Harbor & Pine people are
 * accepted. An empty request stays Maya Chen so older clients keep working.
 * Returns null when the name or email is not one of those people.
 */
export function resolveDealStewardDemoPersona(input: { persona?: unknown; email?: unknown }): DealStewardDemoPersona | null {
  if (input.persona != null && input.persona !== "" && typeof input.persona !== "string") return null;
  if (input.email != null && input.email !== "" && typeof input.email !== "string") return null;
  const persona = typeof input.persona === "string" ? input.persona.trim().toLowerCase() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!persona && !email) return DEALSTEWARD_DEMO_PERSONAS[0];
  const byPersona = persona ? DEALSTEWARD_DEMO_PERSONAS.find((item) => item.key === persona || item.email === persona) ?? null : null;
  const byEmail = email ? DEALSTEWARD_DEMO_PERSONAS.find((item) => item.email === email) ?? null : null;
  if (persona && !byPersona) return null;
  if (email && !byEmail) return null;
  if (byPersona && byEmail && byPersona.key !== byEmail.key) return null;
  return byPersona ?? byEmail;
}

export const DEALSTEWARD_DEMO_SIGN_TOKEN = "dsdemoHarborPineAda";
export const DEALSTEWARD_DEMO_TOUR_SLUG = "harbor-pine-lanai";

const CO = DEALSTEWARD_DEMO_COMPANY_ID;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

export function isDealStewardDemoCompany(companyId: string): boolean {
  return companyId === CO;
}

export function dealStewardDemoEnabled(): boolean {
  return process.env.DEALSTEWARD_DEMO !== "0";
}

export function dealStewardDemoPassword(): string {
  const fromEnv = process.env.DEALSTEWARD_DEMO_PASSWORD?.trim();
  return fromEnv && fromEnv.length >= 10 ? fromEnv : DEALSTEWARD_DEMO_PASSWORD;
}

function companyTables(db: DB): string[] {
  const tables = many<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'companies'");
  return tables
    .filter((table) => many<{ name: string }>(db, `PRAGMA table_info("${table.name.replace(/"/g, '""')}")`).some((col) => col.name === "company_id"))
    .map((table) => table.name);
}

function at(base: Date, days: number, hourUtc: number): string {
  const date = new Date(base.getTime() + days * 86_400_000);
  date.setUTCHours(hourUtc, 0, 0, 0);
  return date.toISOString();
}

function day(base: Date, days: number): string {
  return at(base, days, 16).slice(0, 10);
}

function pdfBytes(title: string): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<<>>\n%%EOF\n% ${title}\n`);
}

function seedRows(db: DB, now: Date, uploadDir: string | null): void {
  const stamp = now.toISOString();
  const passwordHash = hashPassword(dealStewardDemoPassword());
  run(
    db,
    `INSERT INTO companies (
      id, name, slug, timezone, shop_phone, legal_name, created_at, address1, city, state, postal_code,
      website, support_email, description, status, created_via, onboarding_json, trade
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'FL', ?, ?, ?, ?, 'active', 'dealsteward_demo', ?, 'general_service')`,
    CO,
    "Harbor & Pine Realty (Demo)",
    "harbor-pine-realty-demo",
    "America/New_York",
    "(904) 555-0140",
    "Harbor & Pine Realty (Demo)",
    stamp,
    "400 Sample Oak Street",
    "Jacksonville",
    "32202",
    "https://dealsteward.ai",
    DEALSTEWARD_DEMO_OWNER_EMAIL,
    "Made-up sample brokerage for DealSteward. Not a real office. Nothing here is texted or emailed.",
    JSON.stringify({ company: true, team: true }),
  );
  ensureCompanyBasics(db, CO, now);
  ensureSubscription(db, CO, "partner", "active", now);
  run(db, `UPDATE subscriptions SET free_note = 'DealSteward sample brokerage. Never billed.' WHERE company_id = ?`, CO);
  run(
    db,
    `UPDATE companies SET ghl_direct_send = 0, web_form_auto_reply_enabled = 0, inbound_email_enabled = 0, inbound_email_auto_reply_enabled = 0, lead_sms_alert_enabled = 0 WHERE id = ?`,
    CO,
  );
  const office = one<{ default_office_id: string }>(db, `SELECT default_office_id FROM companies WHERE id = ?`, CO)!.default_office_id;
  const people = [
    { id: DEALSTEWARD_DEMO_OWNER_ID, name: "Maya Chen", email: DEALSTEWARD_DEMO_OWNER_EMAIL, role: "owner", phone: "+19045550140" },
    { id: DEALSTEWARD_DEMO_COORDINATOR_ID, name: "Taylor Brooks", email: DEALSTEWARD_DEMO_COORDINATOR_EMAIL, role: "dispatcher", phone: "+19045550141" },
    { id: DEALSTEWARD_DEMO_AGENT_ID, name: "Jordan Hale", email: DEALSTEWARD_DEMO_AGENT_EMAIL, role: "crew_lead", phone: "+19045550142" },
  ] as const;
  for (const person of people) {
    run(
      db,
      `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'DealSteward sample brokerage. Not a real person.', ?, ?)`,
      person.id,
      CO,
      office,
      person.name,
      person.email,
      person.phone,
      person.role,
      passwordHash,
      stamp,
      JSON.stringify(defaultPermissions(person.role)),
    );
  }

  const checklist = [
    ...STARTER_DEAL_CHECKLIST,
    "Confirm the listing agreement is the brokerage's own form",
  ];
  run(
    db,
    `INSERT INTO realtor_settings (
      company_id, ai_tone, ai_rules, a2p_status, a2p_brand, a2p_campaign, a2p_notes, sms_timezone,
      compliance_docs_json, updated_at, display_name, tagline, checklist_json, compliance_templates_json
    ) VALUES (?, ?, ?, 'approved', ?, ?, ?, 'America/New_York', ?, ?, ?, ?, ?, ?)`,
    CO,
    "Warm, specific, and short. Sound like Maya or Jordan, not a script.",
    "Do not invent contract terms. Do not say you are an assistant or an AI. Use the property address the agent already entered.",
    "Harbor & Pine Realty",
    "Sample campaign",
    "Sample brokerage only. Approving a draft records it here and does not text or email anyone.",
    JSON.stringify(STARTER_COMPLIANCE_TEMPLATES.map((item, index) => ({ id: `cdoc_ds_${index + 1}`, name: item.name, note: item.note, fileUrl: null, createdAt: stamp }))),
    stamp,
    "Harbor & Pine Realty",
    "Jacksonville sample office",
    JSON.stringify(checklist),
    JSON.stringify(STARTER_COMPLIANCE_TEMPLATES),
  );
  run(
    db,
    `INSERT INTO mls_board_connections (id, company_id, board_name, board_code, status, notes, created_at) VALUES ('mls_ds_nefar', ?, 'Northeast Florida MLS', 'NEFAR', 'recorded', 'Board name on file. Live sync is not connected.', ?)`,
    CO,
    stamp,
  );

  const buyerEffective = day(now, -3);
  const buyerClosing = day(now, 21);
  const deals = [
    {
      id: "deal_ds_buyer",
      agent: DEALSTEWARD_DEMO_AGENT_ID,
      side: "buyer",
      address: "18 Seagrape Lane, Jacksonville, FL 32250",
      parcel: "012345-0000",
      mls: "HP184420",
      stage: "under_contract",
      price: 485000,
      effective: buyerEffective,
      closing: buyerClosing,
    },
    {
      id: "deal_ds_seller",
      agent: DEALSTEWARD_DEMO_OWNER_ID,
      side: "seller",
      address: "742 Oleander Avenue, Jacksonville, FL 32205",
      parcel: "998877-1000",
      mls: "HP190102",
      stage: "showing",
      price: 629000,
      effective: null,
      closing: null,
    },
    {
      id: "deal_ds_nophone",
      agent: DEALSTEWARD_DEMO_AGENT_ID,
      side: "buyer",
      address: "15 Cedar Key Court, Jacksonville, FL 32225",
      parcel: null,
      mls: null,
      stage: "lead",
      price: null,
      effective: null,
      closing: null,
    },
    {
      id: "deal_ds_noemail",
      agent: DEALSTEWARD_DEMO_COORDINATOR_ID,
      side: "seller",
      address: "9 River Birch Way, Jacksonville, FL 32207",
      parcel: null,
      mls: null,
      stage: "lead",
      price: null,
      effective: null,
      closing: null,
    },
  ] as const;
  for (const deal of deals) {
    run(
      db,
      `INSERT INTO deals (
        id, company_id, agent_id, side, property_address, parcel_id, mls_number, stage, purchase_price, effective_date, closing_date, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      deal.id,
      CO,
      deal.agent,
      deal.side,
      deal.address,
      deal.parcel,
      deal.mls,
      deal.stage,
      deal.price,
      deal.effective,
      deal.closing,
      stamp,
      stamp,
    );
    checklist.forEach((label, position) => {
      run(
        db,
        `INSERT INTO deal_checklist_items (id, deal_id, company_id, label, position, done) VALUES (?, ?, ?, ?, ?, 0)`,
        `${deal.id}_chk_${position}`,
        deal.id,
        CO,
        label,
        position,
      );
    });
  }
  if (buyerEffective && buyerClosing) {
    const deadlines = [
      ["escrow", day(now, 0), "3 days after the effective date"],
      ["inspection", day(now, 12), "15 days after the effective date"],
      ["financing", day(now, 27), "30 days after the effective date"],
      ["appraisal", day(now, 27), "30 days after the effective date"],
      ["title", day(now, 16), "5 days before closing"],
      ["closing", buyerClosing, "Closing date on the deal"],
    ] as const;
    for (const [type, due, basis] of deadlines) {
      run(
        db,
        `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis) VALUES (?, 'deal_ds_buyer', ?, ?, ?, 'pending', ?)`,
        `ddl_ds_${type}`,
        CO,
        type,
        due,
        basis,
      );
    }
  }

  const parties = [
    ["dpty_ds_ada", "deal_ds_buyer", "buyer", "Ada Morales", "ada.morales@example.com", "+19045550150", "granted", "Signed the showing sheet in the office"],
    ["dpty_ds_seller", "deal_ds_buyer", "seller", "Chris Dalton", "chris.dalton@example.com", "+19045550151", "unknown", null],
    ["dpty_ds_coop", "deal_ds_seller", "co_op_agent", "Casey Nguyen", "casey.nguyen@example.com", "+19045550152", "granted", "Texted yes after the open house"],
    ["dpty_ds_nophone", "deal_ds_nophone", "buyer", "Riley Nguyen", "riley.nguyen@example.com", null, "unknown", null],
    ["dpty_ds_noemail", "deal_ds_noemail", "seller", "Sam Ortega", null, "+19045550153", "unknown", null],
  ] as const;
  for (const [idValue, dealId, role, name, email, phone, consent, source] of parties) {
    run(
      db,
      `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status, sms_consent_source, sms_consent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      idValue,
      dealId,
      CO,
      role,
      name,
      email,
      phone,
      consent,
      source,
      consent === "granted" ? stamp : null,
    );
  }

  run(
    db,
    `INSERT INTO deal_messages (
      id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft, created_at
    ) VALUES ('dmsg_ds_follow', ?, 'deal_ds_buyer', 'dpty_ds_ada', 'sms', 'outbound', ?, NULL, 'draft', 1, 1, ?)`,
    CO,
    `Hi Ada, it's Jordan Hale. The inspection at 18 Seagrape Lane is set for Thursday at 9:00 AM. I'll be there and will text you when we're done.`,
    stamp,
  );

  const events = [
    ["devt_ds_show", "deal_ds_seller", DEALSTEWARD_DEMO_OWNER_ID, "showing", "Showing at 742 Oleander", at(now, 2, 18), at(now, 2, 19), "scheduled", '["dpty_ds_coop"]'],
    ["devt_ds_inspect", "deal_ds_buyer", DEALSTEWARD_DEMO_AGENT_ID, "inspection", "Inspection at Seagrape", at(now, 4, 17), at(now, 4, 19), "scheduled", '["dpty_ds_ada"]'],
    ["devt_ds_close", "deal_ds_buyer", DEALSTEWARD_DEMO_AGENT_ID, "closing", "Closing at Seagrape", at(now, 21, 18), at(now, 21, 19), "scheduled", '["dpty_ds_ada"]'],
    ["devt_ds_done", "deal_ds_seller", DEALSTEWARD_DEMO_OWNER_ID, "showing", "Yesterday's Oleander showing", at(now, -1, 18), at(now, -1, 19), "completed", '["dpty_ds_coop"]'],
  ] as const;
  for (const [idValue, dealId, agent, type, title, start, end, status, partyJson] of events) {
    run(
      db,
      `INSERT INTO deal_events (
        id, company_id, deal_id, agent_id, event_type, title, start_at, end_at, timezone, location, notes, party_ids_json, status, reminder_enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'America/New_York', ?, 'Sample appointment. Nothing is sent from this brokerage.', ?, ?, 1, ?, ?)`,
      idValue,
      CO,
      dealId,
      agent,
      type,
      title,
      start,
      end,
      title.includes("Oleander") ? "742 Oleander Avenue, Jacksonville, FL 32205" : "18 Seagrape Lane, Jacksonville, FL 32250",
      partyJson,
      status,
      stamp,
      stamp,
    );
  }
  run(
    db,
    `INSERT INTO showing_feedback (id, company_id, deal_id, event_id, interest_level, price_opinion, condition_rating, notes, recorded_by, recorded_at)
     VALUES ('sfb_ds_1', ?, 'deal_ds_seller', 'devt_ds_done', 'high', 'at asking', 'good', 'Loved the kitchen and the lanai. Asked about the roof age.', ?, ?)`,
    CO,
    DEALSTEWARD_DEMO_OWNER_ID,
    stamp,
  );
  run(
    db,
    `INSERT INTO deal_messages (
      id, company_id, deal_id, party_id, channel, direction, body, status, automated, ai_draft, created_at
    ) VALUES ('dmsg_ds_feedback', ?, 'deal_ds_seller', 'dpty_ds_coop', 'sms', 'outbound', ?, 'draft', 1, 1, ?)`,
    CO,
    showingFeedbackRequest({ partyName: "Casey Nguyen", property: "742 Oleander Avenue" }),
    stamp,
  );

  const netInput = {
    salePrice: 629000,
    mortgagePayoffs: [240000],
    miamiDade: false,
    titleFees: 1800,
    proratedTaxes: 2100,
    hoaFees: 450,
    sellerConcessions: 5000,
    listingCommissionPercent: 3,
    buyerBrokerPercent: 2.5,
  };
  const net = sellerNetSheet(netInput);
  const split = commissionSplit({ gross: net.listingCommission, agentSplitPercent: 70, transactionFee: 395, referralPercent: 0 });
  run(
    db,
    `INSERT INTO deal_net_sheets (id, company_id, deal_id, inputs_json, result_json, created_by, updated_at) VALUES ('ns_ds_1', ?, 'deal_ds_seller', ?, ?, ?, ?)`,
    CO,
    JSON.stringify(netInput),
    JSON.stringify({ sheet: net, split, summaryText: "Sample seller net sheet for 742 Oleander Avenue." }),
    DEALSTEWARD_DEMO_OWNER_ID,
    stamp,
  );

  run(
    db,
    `INSERT INTO listing_packs (
      id, deal_id, company_id, property_facts_json, photos_json, photo_order_json, public_remarks, broker_remarks, feature_highlights_json, mls_field_map_json, approval_status, created_at, updated_at
    ) VALUES ('lpk_ds_1', 'deal_ds_seller', ?, ?, '[]', ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    CO,
    JSON.stringify({ beds: 4, baths: 2, sqft: 2140, address: "742 Oleander Avenue, Jacksonville, FL 32205" }),
    JSON.stringify([{ room: "Kitchen", caption: "Kitchen", filename: "kitchen.png" }, { room: "Exterior", caption: "Front", filename: "front.png" }]),
    "4 bed, 2 bath on Oleander, with a screened lanai and an updated kitchen. Schedule a look this week.",
    "Roof 2016. HVAC 2019. Survey in the file.",
    JSON.stringify(["Updated kitchen", "Screened lanai", "Fenced yard"]),
    JSON.stringify({ beds: "4", baths: "2", sqft: "2140" }),
    stamp,
    stamp,
  );

  const folder = uploadDir ? path.join(uploadDir, "dealsteward", CO) : null;
  const disclosurePath = folder ? path.join(folder, "documents", "ddoc_ds_disclosure") : "";
  const contractPath = folder ? path.join(folder, "signatures", "sig_ds_buyer.pdf") : "";
  const scenePath = folder ? path.join(folder, "tours", "scene_ds_lanai") : "";
  if (folder) {
    mkdirSync(path.dirname(disclosurePath), { recursive: true });
    mkdirSync(path.dirname(contractPath), { recursive: true });
    mkdirSync(path.dirname(scenePath), { recursive: true });
    writeFileSync(disclosurePath, pdfBytes("Seller disclosure sample"));
    writeFileSync(contractPath, pdfBytes("Seagrape purchase contract sample"));
    writeFileSync(scenePath, PNG);
  }
  const disclosureHash = createHash("sha256").update(pdfBytes("Seller disclosure sample")).digest("hex");
  const contractHash = createHash("sha256").update(pdfBytes("Seagrape purchase contract sample")).digest("hex");
  run(
    db,
    `INSERT INTO deal_documents (
      id, company_id, deal_id, category, name, version, storage_path, file_url, sha256, content_type, uploaded_by, review_status, created_at
    ) VALUES ('ddoc_ds_disclosure', ?, 'deal_ds_seller', 'disclosure', 'Seller disclosure', 1, ?, '/dealsteward/documents/ddoc_ds_disclosure/file', ?, 'application/pdf', ?, 'pending_review', ?)`,
    CO,
    disclosurePath || "pending-file",
    disclosureHash,
    DEALSTEWARD_DEMO_OWNER_ID,
    stamp,
  );
  run(
    db,
    `INSERT INTO deal_compliance (deal_id, company_id, status) VALUES ('deal_ds_seller', ?, 'pending_review')`,
    CO,
  );
  run(
    db,
    `INSERT INTO signature_requests (
      id, company_id, deal_id, title, document_sha256, storage_path, status, created_by, created_at
    ) VALUES ('sig_ds_buyer', ?, 'deal_ds_buyer', 'Purchase contract for 18 Seagrape Lane', ?, ?, 'pending', ?, ?)`,
    CO,
    contractHash,
    contractPath || "pending-file",
    DEALSTEWARD_DEMO_AGENT_ID,
    stamp,
  );
  run(
    db,
    `INSERT INTO signature_signers (id, request_id, company_id, role, name, email, token, status) VALUES ('ssgn_ds_ada', 'sig_ds_buyer', ?, 'buyer', 'Ada Morales', 'ada.morales@example.com', ?, 'pending')`,
    CO,
    DEALSTEWARD_DEMO_SIGN_TOKEN,
  );
  run(
    db,
    `INSERT INTO deal_messages (
      id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft, created_at
    ) VALUES ('dmsg_ds_invite', ?, 'deal_ds_buyer', 'dpty_ds_ada', 'email', 'outbound', ?, 'Signature for 18 Seagrape Lane', 'draft', 1, 0, ?)`,
    CO,
    esignInvite({
      signerName: "Ada Morales",
      agentName: "Jordan Hale",
      brokerageName: "Harbor & Pine Realty",
      documentTitle: "The purchase contract for 18 Seagrape Lane",
    }),
    stamp,
  );
  run(
    db,
    `INSERT INTO virtual_tours (id, company_id, deal_id, title, public_slug, status, created_at, updated_at) VALUES ('tour_ds_1', ?, 'deal_ds_seller', '742 Oleander walk-through', ?, 'published', ?, ?)`,
    CO,
    DEALSTEWARD_DEMO_TOUR_SLUG,
    stamp,
    stamp,
  );
  run(
    db,
    `INSERT INTO virtual_tour_scenes (
      id, tour_id, company_id, name, room_type, image_url, storage_path, content_type, mode, sort_order, initial_yaw, initial_pitch
    ) VALUES ('scene_ds_lanai', 'tour_ds_1', ?, 'Lanai', 'Pool', '/tour/${DEALSTEWARD_DEMO_TOUR_SLUG}/scenes/scene_ds_lanai/image', ?, 'image/png', 'photo_2d', 1, 0, 0)`,
    CO,
    scenePath || "pending-file",
  );
  seedShowcaseDeals(db, now, uploadDir, checklist);
  seedConversations(db, now);
  seedVendors(db, now);
  seedHomeFacts(db);
  seedAiShowcase(db, now, uploadDir);
  seedDashboardBook(db, now);
  restoreSeagrapeReview(db);
  relabelDemoAi(db);
  ensureStarterPlaybooks(db, CO, now);
  applyPlaybooksForCompany(db, CO, now);
}

const SHOWCASE_AGENTS = [
  { id: DEALSTEWARD_DEMO_PRIYA_ID, name: "Priya Shah", email: DEALSTEWARD_DEMO_PRIYA_EMAIL, phone: "+19045550143" },
  { id: DEALSTEWARD_DEMO_LUIS_ID, name: "Luis Ortega", email: DEALSTEWARD_DEMO_LUIS_EMAIL, phone: "+19045550144" },
] as const;

function checklistForDemo(db: DB): string[] {
  const row = one<{ checklist_json: string | null }>(db, `SELECT checklist_json FROM realtor_settings WHERE company_id = ?`, CO);
  if (!row?.checklist_json) return [...STARTER_DEAL_CHECKLIST];
  try {
    const parsed = JSON.parse(row.checklist_json) as unknown;
    if (Array.isArray(parsed)) {
      const labels = parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      if (labels.length > 0) return labels;
    }
  } catch {
    /* starter list */
  }
  return [...STARTER_DEAL_CHECKLIST];
}

/**
 * Extra agents and files so a managing broker can see sign-off, missing documents,
 * a missed deadline, and a clean file on one screen. Safe to run more than once.
 */
function seedShowcaseDeals(db: DB, now: Date, uploadDir: string | null, checklist: string[]): void {
  const stamp = now.toISOString();
  const office = one<{ default_office_id: string }>(db, `SELECT default_office_id FROM companies WHERE id = ?`, CO)?.default_office_id;
  if (!office) return;
  let passwordHash: string | null = null;
  for (const person of SHOWCASE_AGENTS) {
    if (one(db, `SELECT id FROM users WHERE id = ?`, person.id)) continue;
    passwordHash ??= hashPassword(dealStewardDemoPassword());
    run(
      db,
      `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?, 'crew_lead', ?, 1, 0, 'DealSteward sample brokerage. Not a real person.', ?, ?)`,
      person.id,
      CO,
      office,
      person.name,
      person.email,
      person.phone,
      passwordHash,
      stamp,
      JSON.stringify(defaultPermissions("crew_lead")),
    );
  }

  const deals = [
    { id: "deal_ds_jasmine", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "55 Jasmine Court, Jacksonville, FL 32207", mls: "HP204410", stage: "offer", price: 389000, effective: null, closing: null },
    { id: "deal_ds_magnolia", agent: DEALSTEWARD_DEMO_PRIYA_ID, side: "buyer", address: "410 Magnolia Street, Jacksonville, FL 32205", mls: "HP204411", stage: "inspection_financing", price: 540000, effective: day(now, -8), closing: day(now, 32) },
    { id: "deal_ds_palmetto", agent: DEALSTEWARD_DEMO_LUIS_ID, side: "buyer", address: "88 Palmetto Drive, Jacksonville, FL 32211", mls: "HP204412", stage: "under_contract", price: 415000, effective: day(now, -20), closing: day(now, 28) },
    { id: "deal_ds_marsh", agent: DEALSTEWARD_DEMO_LUIS_ID, side: "seller", address: "220 Marsh View Lane, Jacksonville, FL 32225", mls: "HP204413", stage: "clear_to_close", price: 710000, effective: day(now, -40), closing: day(now, 36) },
    { id: "deal_ds_lighthouse", agent: DEALSTEWARD_DEMO_LUIS_ID, side: "seller", address: "12 Lighthouse Court, Jacksonville, FL 32233", mls: "HP204414", stage: "closed", price: 625000, effective: day(now, -60), closing: day(now, -12) },
  ] as const;
  for (const deal of deals) {
    if (one(db, `SELECT id FROM deals WHERE id = ?`, deal.id)) continue;
    run(
      db,
      `INSERT INTO deals (
        id, company_id, agent_id, side, property_address, parcel_id, mls_number, stage, purchase_price, effective_date, closing_date, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      deal.id,
      CO,
      deal.agent,
      deal.side,
      deal.address,
      deal.mls,
      deal.stage,
      deal.price,
      deal.effective,
      deal.closing,
      stamp,
      stamp,
    );
    checklist.forEach((label, position) => {
      run(
        db,
        `INSERT INTO deal_checklist_items (id, deal_id, company_id, label, position, done) VALUES (?, ?, ?, ?, ?, 0)`,
        `${deal.id}_chk_${position}`,
        deal.id,
        CO,
        label,
        position,
      );
    });
  }

  const parties = [
    ["dpty_ds_chris", "deal_ds_jasmine", "buyer", "Chris Adeyemi", "chris.adeyemi@example.com", "+19045550160"],
    ["dpty_ds_elena", "deal_ds_magnolia", "buyer", "Elena Vasquez", "elena.vasquez@example.com", "+19045550161"],
    ["dpty_ds_noah", "deal_ds_palmetto", "buyer", "Noah Brooks", "noah.brooks@example.com", "+19045550162"],
    ["dpty_ds_helen", "deal_ds_marsh", "seller", "Helen Marsh", "helen.marsh@example.com", "+19045550163"],
    ["dpty_ds_robin", "deal_ds_lighthouse", "seller", "Robin Hale", "robin.hale@example.com", "+19045550164"],
  ] as const;
  for (const [idValue, dealId, role, name, email, phone] of parties) {
    if (one(db, `SELECT id FROM deal_parties WHERE id = ?`, idValue)) continue;
    run(
      db,
      `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status) VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown')`,
      idValue,
      dealId,
      CO,
      role,
      name,
      email,
      phone,
    );
  }

  const deadlines = [
    ["ddl_ds_mag_fin", "deal_ds_magnolia", "financing", day(now, 18), "pending", "Financing deadline"],
    ["ddl_ds_palmetto_insp", "deal_ds_palmetto", "inspection", day(now, -2), "pending", "Inspection period"],
    ["ddl_ds_palmetto_close", "deal_ds_palmetto", "closing", day(now, 28), "pending", "Closing date on the deal"],
    ["ddl_ds_marsh_close", "deal_ds_marsh", "closing", day(now, 36), "pending", "Closing date on the deal"],
    ["ddl_ds_light_close", "deal_ds_lighthouse", "closing", day(now, -12), "done", "Closing already recorded"],
  ] as const;
  for (const [idValue, dealId, type, due, status, basis] of deadlines) {
    if (one(db, `SELECT id FROM deal_deadlines WHERE id = ?`, idValue)) continue;
    run(
      db,
      `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      idValue,
      dealId,
      CO,
      type,
      due,
      status,
      basis,
    );
  }

  const folder = uploadDir ? path.join(uploadDir, "dealsteward", CO, "documents") : null;
  if (folder) mkdirSync(folder, { recursive: true });
  const files = [
    ["ddoc_ds_mag_disc", "deal_ds_magnolia", "disclosure", "Agency disclosure", "pending_review", DEALSTEWARD_DEMO_PRIYA_ID],
    ["ddoc_ds_mag_contract", "deal_ds_magnolia", "contract", "Purchase contract", "pending_review", DEALSTEWARD_DEMO_PRIYA_ID],
    ["ddoc_ds_palmetto_disc", "deal_ds_palmetto", "disclosure", "Agency disclosure", "approved", DEALSTEWARD_DEMO_LUIS_ID],
    ["ddoc_ds_palmetto_contract", "deal_ds_palmetto", "contract", "Purchase contract", "approved", DEALSTEWARD_DEMO_LUIS_ID],
    ["ddoc_ds_marsh_disc", "deal_ds_marsh", "disclosure", "Agency disclosure", "approved", DEALSTEWARD_DEMO_LUIS_ID],
    ["ddoc_ds_marsh_contract", "deal_ds_marsh", "contract", "Listing contract", "approved", DEALSTEWARD_DEMO_LUIS_ID],
    ["ddoc_ds_light_disc", "deal_ds_lighthouse", "disclosure", "Agency disclosure", "approved", DEALSTEWARD_DEMO_LUIS_ID],
    ["ddoc_ds_light_contract", "deal_ds_lighthouse", "contract", "Listing contract", "approved", DEALSTEWARD_DEMO_LUIS_ID],
  ] as const;
  for (const [idValue, dealId, category, name, status, uploader] of files) {
    if (one(db, `SELECT id FROM deal_documents WHERE id = ?`, idValue)) continue;
    const bytes = pdfBytes(name);
    const storage = folder ? path.join(folder, idValue) : "pending-file";
    if (folder) writeFileSync(storage, bytes);
    const approved = status === "approved";
    run(
      db,
      `INSERT INTO deal_documents (
        id, company_id, deal_id, category, name, version, storage_path, file_url, sha256, content_type, uploaded_by, review_status, reviewed_by, reviewed_at, review_notes, created_at
      ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'application/pdf', ?, ?, ?, ?, ?, ?)`,
      idValue,
      CO,
      dealId,
      category,
      name,
      storage,
      `/dealsteward/documents/${idValue}/file`,
      createHash("sha256").update(bytes).digest("hex"),
      uploader,
      status,
      approved ? DEALSTEWARD_DEMO_OWNER_ID : null,
      approved ? stamp : null,
      approved ? "Accepted for the sample file." : null,
      stamp,
    );
  }

  const reviews = [
    ["deal_ds_magnolia", "pending_review", null],
    ["deal_ds_palmetto", "approved", "Signed off. The inspection date still needs a look."],
    ["deal_ds_marsh", "approved", "Signed off. The required documents are in the file."],
    ["deal_ds_lighthouse", "approved", "Signed off at closing."],
  ] as const;
  for (const [dealId, status, notes] of reviews) {
    if (one(db, `SELECT deal_id FROM deal_compliance WHERE deal_id = ?`, dealId)) continue;
    const approved = status === "approved";
    run(
      db,
      `INSERT INTO deal_compliance (deal_id, company_id, status, reviewed_by, reviewed_at, review_notes) VALUES (?, ?, ?, ?, ?, ?)`,
      dealId,
      CO,
      status,
      approved ? DEALSTEWARD_DEMO_OWNER_ID : null,
      approved ? stamp : null,
      notes,
    );
  }
}

/**
 * Sample texts, emails, notes, and drafts. Inserts rows only.
 * Nothing here calls a provider, and the demo company never delivers on approve.
 */
function seedConversations(db: DB, now: Date): void {
  const rows = [
    {
      id: "dmsg_ds_ada_sent",
      deal: "deal_ds_buyer",
      party: "dpty_ds_ada",
      channel: "sms",
      direction: "outbound",
      body: "Thursday at 9 works. I'll confirm with the inspector and text you the window.",
      subject: null as string | null,
      status: "sent",
      when: at(now, -2, 16),
      provider: "demo-history",
      readAt: at(now, -3, 15),
    },
    {
      id: "dmsg_ds_ada_in",
      deal: "deal_ds_buyer",
      party: "dpty_ds_ada",
      channel: "sms",
      direction: "inbound",
      body: "Jordan, can we walk through the inspection on Thursday morning? I can be there by 9.",
      subject: null,
      status: "received",
      when: at(now, -2, 14),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_elena_in",
      deal: "deal_ds_magnolia",
      party: "dpty_ds_elena",
      channel: "sms",
      direction: "inbound",
      body: "The lender asked for one more pay stub. Can you send what they need?",
      subject: null,
      status: "received",
      when: at(now, -1, 16),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_elena_draft",
      deal: "deal_ds_magnolia",
      party: "dpty_ds_elena",
      channel: "sms",
      direction: "outbound",
      body: "Hi Elena, it's Priya Shah. I'll send the extra pay stub to the lender today and confirm once they have it.",
      subject: null,
      status: "draft",
      when: at(now, 0, 14),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_noah_in",
      deal: "deal_ds_palmetto",
      party: "dpty_ds_noah",
      channel: "sms",
      direction: "inbound",
      body: "Is the inspection still past due, or did they get on the calendar?",
      subject: null,
      status: "received",
      when: at(now, -1, 19),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_noah_draft",
      deal: "deal_ds_palmetto",
      party: "dpty_ds_noah",
      channel: "sms",
      direction: "outbound",
      body: "Hi Noah, it's Luis Ortega. A reminder that closing for 88 Palmetto Drive is coming up. Call me if you want to walk through what's left.",
      subject: null,
      status: "draft",
      when: at(now, 0, 15),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_helen_note",
      deal: "deal_ds_marsh",
      party: "dpty_ds_helen",
      channel: "note",
      direction: "note",
      body: "Helen wants the closing disclosure walked through on a call before she signs.",
      subject: null,
      status: "saved",
      when: at(now, -2, 17),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_helen_draft",
      deal: "deal_ds_marsh",
      party: "dpty_ds_helen",
      channel: "email",
      direction: "outbound",
      body: "Hi Helen, it's Luis Ortega. The closing disclosure for 220 Marsh View Lane still needs your signature. Call me and we'll read it together.",
      subject: "Signature needed for 220 Marsh View Lane",
      status: "draft",
      when: at(now, 0, 16),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_casey_in",
      deal: "deal_ds_seller",
      party: "dpty_ds_coop",
      channel: "sms",
      direction: "inbound",
      body: "Buyers liked the lanai. They're talking about writing this week.",
      subject: null,
      status: "received",
      when: at(now, -1, 20),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_chris_draft",
      deal: "deal_ds_jasmine",
      party: "dpty_ds_chris",
      channel: "email",
      direction: "outbound",
      body: "Hi Chris, it's Jordan Hale. The offer paperwork for 55 Jasmine Court still needs your signature.",
      subject: "Signature needed for 55 Jasmine Court",
      status: "draft",
      when: at(now, 0, 13),
      provider: null,
      readAt: null,
    },
    {
      id: "dmsg_ds_robin_in",
      deal: "deal_ds_lighthouse",
      party: "dpty_ds_robin",
      channel: "sms",
      direction: "inbound",
      body: "Thanks for getting us to the closing table. The keys worked.",
      subject: null,
      status: "received",
      when: at(now, -10, 18),
      provider: null,
      readAt: at(now, -10, 19),
    },
  ] as const;
  for (const row of rows) {
    if (one(db, `SELECT id FROM deal_messages WHERE id = ?`, row.id)) continue;
    if (!one(db, `SELECT id FROM deal_parties WHERE id = ? AND company_id = ?`, row.party, CO)) continue;
    run(
      db,
      `INSERT INTO deal_messages (
        id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft,
        provider_message_id, read_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
      row.id,
      CO,
      row.deal,
      row.party,
      row.channel,
      row.direction,
      row.body,
      row.subject,
      row.status,
      row.provider,
      row.readAt,
      row.when,
    );
  }
  const questionAt = at(now, -2, 14);
  const replyAt = at(now, -2, 16);
  run(db, `UPDATE deal_messages SET body = ?, created_at = ?, read_at = NULL WHERE id = 'dmsg_ds_ada_in' AND company_id = ?`, "Jordan, can we walk through the inspection on Thursday morning? I can be there by 9.", questionAt, CO);
  run(db, `UPDATE deal_messages SET body = ?, created_at = ?, read_at = ? WHERE id = 'dmsg_ds_ada_sent' AND company_id = ?`, "Thursday at 9 works. I'll confirm with the inspector and text you the window.", replyAt, replyAt, CO);
  run(
    db,
    `UPDATE deal_messages SET body = ? WHERE id = 'dmsg_ds_follow' AND company_id = ?`,
    "Hi Ada, it's Jordan Hale. The inspection at 18 Seagrape Lane is set for Thursday at 9:00 AM. I'll be there and will text you when we're done.",
    CO,
  );
}

/** Fictional preferred professionals. Example.com and 555 only. Nothing here is a real business. */
function seedVendors(db: DB, now: Date): void {
  const stamp = now.toISOString();
  const rows: [string, string, string, string, string, string, string, string, string, string][] = [
    ["vnd_ds_title", "Harbor Sample Title", "Pat Sample", "(904) 555-0142", "pat.sample@example.com", "https://example.com/harbor-title", "title_escrow", "Duval County", "Sample closing desk. Not a real title company.", ""],
    ["vnd_ds_inspect", "Pine Sample Inspections", "Casey Sample", "(904) 555-0177", "casey.sample@example.com", "https://example.com/pine-inspect", "home_inspector", "Jacksonville", "Sample home inspector on the Seagrape file.", "HI-555001"],
    ["vnd_ds_wdo", "Coastal Sample Pest", "Riley Sample", "(904) 555-0133", "riley.sample@example.com", "https://example.com/coastal-pest", "wdo_termite", "Northeast Florida", "Sample WDO inspector.", ""],
    ["vnd_ds_wind", "Four Point Sample", "Quinn Sample", "(904) 555-0188", "quinn.sample@example.com", "https://example.com/four-point", "wind_mitigation", "Duval and St. Johns", "Sample wind mitigation and 4-point.", ""],
    ["vnd_ds_attorney", "Sample Closing Law", "Morgan Sample", "(904) 555-0160", "morgan.sample@example.com", "https://example.com/sample-closing", "closing_attorney", "Jacksonville", "Sample closing attorney.", ""],
    ["vnd_ds_lender", "Sample Mortgage Desk", "Avery Sample", "(904) 555-0119", "avery.sample@example.com", "https://example.com/sample-mortgage", "lender", "Florida", "Sample loan officer.", "NMLS-555000"],
    ["vnd_ds_roof", "Sample Roof Co", "Jamie Sample", "(904) 555-0124", "jamie.sample@example.com", "https://example.com/sample-roof", "roofer", "Duval County", "Sample roofer.", ""],
    ["vnd_ds_photo", "Sample Listing Photos", "Drew Sample", "(904) 555-0155", "drew.sample@example.com", "https://example.com/sample-photos", "photographer", "Jacksonville", "Sample photographer.", ""],
  ];
  for (const [vendorId, company, contact, phone, email, website, category, area, notes, license] of rows) {
    if (one(db, `SELECT id FROM deal_vendors WHERE id = ?`, vendorId)) continue;
    run(
      db,
      `INSERT INTO deal_vendors (
        id, company_id, owner_user_id, company, contact_name, phone, email, website, category, service_area, notes, preferred, license_number, created_by, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'usr_ds_maya', ?, ?)`,
      vendorId, CO, company, contact, phone, email, website, category, area, notes, license || null, stamp, stamp,
    );
  }
  if (!one(db, `SELECT id FROM deal_vendor_assignments WHERE id = 'dva_ds_buyer_inspect'`)) {
    run(db, `INSERT INTO deal_vendor_assignments (id, company_id, deal_id, vendor_id, created_at) VALUES ('dva_ds_buyer_inspect', ?, 'deal_ds_buyer', 'vnd_ds_inspect', ?)`, CO, stamp);
  }
}

/** Beds and baths for the sample files. Only fills a blank, so a later edit is kept. */
function seedHomeFacts(db: DB): void {
  const facts: Record<string, [number, number]> = {
    deal_ds_buyer: [3, 2],
    deal_ds_seller: [4, 2],
    deal_ds_jasmine: [3, 2],
    deal_ds_magnolia: [4, 2.5],
    deal_ds_palmetto: [3, 2],
    deal_ds_marsh: [4, 3],
    deal_ds_lighthouse: [3, 2],
  };
  for (const [idValue, [beds, baths]] of Object.entries(facts)) {
    run(db, `UPDATE deals SET beds = ?, baths = ? WHERE id = ? AND company_id = ? AND beds IS NULL`, beds, baths, idValue, CO);
  }
  seedMapPins(db);
}

/**
 * The sample streets are made up, so Census and Photon often have no house to photograph.
 * These pins are real spots in the matching Jacksonville neighborhoods. Street View still
 * needs GOOGLE_MAPS_API_KEY on the API; without it the photo is the satellite picture of this point.
 */
function seedMapPins(db: DB, now = new Date()): void {
  const pins: [string, number, number][] = [
    ["18 Seagrape Lane, Jacksonville, FL 32250", 30.2864, -81.3934],
    ["742 Oleander Avenue, Jacksonville, FL 32205", 30.3156, -81.6912],
    ["15 Cedar Key Court, Jacksonville, FL 32225", 30.3482, -81.5194],
    ["9 River Birch Way, Jacksonville, FL 32207", 30.3074, -81.6491],
    ["55 Jasmine Court, Jacksonville, FL 32207", 30.3044, -81.6552],
    ["410 Magnolia Street, Jacksonville, FL 32205", 30.3124, -81.6784],
    ["88 Palmetto Drive, Jacksonville, FL 32211", 30.3316, -81.5982],
    ["220 Marsh View Lane, Jacksonville, FL 32225", 30.3552, -81.5062],
    ["12 Lighthouse Court, Jacksonville, FL 32233", 30.2914, -81.3914],
    ["8 Dune Lane, Atlantic Beach, FL", 30.3364, -81.3986],
    ["77 Listing Street, Jacksonville, FL", 30.3286, -81.6552],
    ["200 Offer Avenue, Jacksonville, FL", 30.3204, -81.6624],
    ["41 Palms Court, Jacksonville, FL", 30.3186, -81.6702],
    ["100 Demo Dock Street, Jacksonville, FL", 30.3252, -81.6486],
  ];
  const stamp = now.toISOString();
  for (const [address, lat, lng] of pins) {
    const key = placeKey(address);
    if (key && !one(db, `SELECT query FROM geocodes WHERE query = ?`, key)) {
      run(db, `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, 'seed:address', ?)`, key, lat, lng, stamp);
    }
    const locate = `locate:${address.replace(/\s+/g, " ").trim().toLowerCase()}`;
    if (!one(db, `SELECT query FROM geocodes WHERE query = ?`, locate)) {
      run(db, `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, 'seed:address', ?)`, locate, lat, lng, stamp);
    }
  }
}

/** Inserts the sample brokerage when it is missing. Returns true when it inserted. */
const SAMPLE_CONTRACT = `--- page 1 ---
Buyer: Ada Morales
Seller: Chris Dalton
Property: 55 Jasmine Court, Jacksonville, FL 32207
Purchase price: $389,000
Escrow deposit: $7,500
Deposit due: 3 days after Effective Date
Effective Date: 2026-12-01
Binding date: 2026-12-01
Buyer's agent: Jordan Hale, Harbor & Pine Realty
Seller's agent: Morgan Ellis, Sample Coast Realty
Lender: Harbor Sample Mortgage
Title company: Harbor Sample Title
--- page 2 ---
Inspection period: 10 days after Effective Date
Financing and loan approval deadline: 21 days after Effective Date
Appraisal: 17 days after Effective Date
Title evidence: 15 days after Effective Date
Closing date: 2027-01-20
`;

const SAMPLE_INSPECTION = `MATERIAL: Roof leak at the north valley. Cost: $1,800 to $2,400.
MODERATE: GFCI outlet missing in the garage.
MINOR: Loose cabinet hinge in the kitchen.
`;

function monthEnd(now: Date, zone = "America/New_York"): string {
  const today = dateKeyInZone(now, zone);
  const [year, month] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** Fictional Harbor & Pine examples for the AI screens. Nothing here is a licensed form. */
function seedAiShowcase(db: DB, now: Date, uploadDir: string | null): void {
  const stamp = now.toISOString();
  const today = stamp.slice(0, 10);
  const close = monthEnd(now);
  run(db, `UPDATE deals SET closing_date = ? WHERE id = 'deal_ds_jasmine' AND company_id = ? AND (closing_date IS NULL OR closing_date = '')`, close, CO);
  if (!one(db, `SELECT id FROM deal_deadlines WHERE id = 'ddl_ds_jasmine_close'`)) {
    run(db, `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis, origin) VALUES ('ddl_ds_jasmine_close', 'deal_ds_jasmine', ?, 'closing', ?, 'pending', 'Sample closing this month', 'manual')`, CO, close);
  }
  if (!one(db, `SELECT id FROM deal_contract_reads WHERE id = 'crd_ds_jasmine'`)) {
    const read = extractContractRules(SAMPLE_CONTRACT);
    run(
      db,
      `INSERT INTO deal_contract_reads (id, company_id, deal_id, fields_json, status, created_by, created_at) VALUES ('crd_ds_jasmine', ?, 'deal_ds_jasmine', ?, 'pending', ?, ?)`,
      CO,
      JSON.stringify({ ...read.fields, extractions: read.extractions, parties: read.parties, dayCounts: read.dayCounts, bindingDate: read.bindingDate, sourceLabel: "Rule-based — the demo stays on built-in rules" }),
      DEALSTEWARD_DEMO_AGENT_ID,
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM deal_parties WHERE id = 'dpty_ds_morgan'`)) {
    run(db, `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status) VALUES ('dpty_ds_morgan', 'deal_ds_buyer', ?, 'co_op_agent', 'Morgan Ellis', 'morgan.ellis@example.com', '+19045550170', 'unknown')`, CO);
  }
  if (!one(db, `SELECT id FROM deal_events WHERE id = 'devt_ds_show_sample'`)) {
    run(
      db,
      `INSERT INTO deal_events (
        id, company_id, deal_id, agent_id, event_type, title, start_at, end_at, timezone, party_ids_json, status, reminder_enabled, reminder_minutes_before, created_at, updated_at
      ) VALUES ('devt_ds_show_sample', ?, 'deal_ds_buyer', ?, 'showing', 'Showing at Seagrape', ?, ?, 'America/New_York', '["dpty_ds_morgan"]', 'completed', 0, 60, ?, ?)`,
      CO,
      DEALSTEWARD_DEMO_AGENT_ID,
      addDaysKey(today, -1) + "T18:00:00.000Z",
      addDaysKey(today, -1) + "T18:30:00.000Z",
      stamp,
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM showing_feedback WHERE id = 'sfb_ds_sea_1'`)) {
    run(db, `INSERT INTO showing_feedback (id, company_id, deal_id, event_id, interest_level, price_opinion, condition_rating, notes, recorded_by, recorded_at, via_token) VALUES ('sfb_ds_sea_1', ?, 'deal_ds_buyer', 'devt_ds_show_sample', 'high', 'a little high', 'good', 'Loved the kitchen. Thought the price was a little high.', ?, ?, 1)`, CO, DEALSTEWARD_DEMO_AGENT_ID, stamp);
    run(db, `INSERT INTO showing_feedback (id, company_id, deal_id, event_id, interest_level, price_opinion, condition_rating, notes, recorded_by, recorded_at, via_token) VALUES ('sfb_ds_sea_2', ?, 'deal_ds_buyer', 'devt_ds_show_sample', 'medium', 'under asking', 'good', 'Bright rooms. Would offer under asking.', ?, ?, 1)`, CO, DEALSTEWARD_DEMO_AGENT_ID, stamp);
  }
  if (!one(db, `SELECT token FROM showing_feedback_links WHERE token = 'dsdemo-showing-seagrape'`)) {
    run(db, `INSERT INTO showing_feedback_links (token, company_id, deal_id, event_id, created_by, created_at) VALUES ('dsdemo-showing-seagrape', ?, 'deal_ds_buyer', 'devt_ds_show_sample', ?, ?)`, CO, DEALSTEWARD_DEMO_AGENT_ID, stamp);
  }
  if (!one(db, `SELECT id FROM deal_messages WHERE id = 'dmsg_ds_show_ask'`)) {
    run(
      db,
      `INSERT INTO deal_messages (id, company_id, deal_id, party_id, channel, direction, body, status, automated, ai_draft, created_at) VALUES ('dmsg_ds_show_ask', ?, 'deal_ds_buyer', 'dpty_ds_morgan', 'sms', 'outbound', ?, 'draft', 1, 1, ?)`,
      CO,
      "Hi Morgan, it's Jordan Hale. When you have a minute, how did the showing at 18 Seagrape Lane go? This text stays a draft until you approve it.",
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM deal_ai_artifacts WHERE id = 'art_ds_inspect'`)) {
    const issues = [
      { title: "Roof leak at the north valley", severity: "material", costRange: "$1,800 to $2,400", quote: "MATERIAL: Roof leak at the north valley. Cost: $1,800 to $2,400." },
      { title: "GFCI outlet missing in the garage", severity: "moderate", costRange: null, quote: "MODERATE: GFCI outlet missing in the garage." },
      { title: "Loose cabinet hinge in the kitchen", severity: "minor", costRange: null, quote: "MINOR: Loose cabinet hinge in the kitchen." },
    ];
    run(
      db,
      `INSERT INTO deal_ai_artifacts (id, company_id, deal_id, user_id, kind, payload_json, source_label, status, created_at, updated_at) VALUES ('art_ds_inspect', ?, 'deal_ds_buyer', ?, 'inspection', ?, 'Rule-based — the demo stays on built-in rules', 'draft', ?, ?)`,
      CO,
      DEALSTEWARD_DEMO_AGENT_ID,
      JSON.stringify({
        issues,
        address: "18 Seagrape Lane, Jacksonville, FL 32250",
        repairRequest: "Repair request notes for 18 Seagrape Lane.\nThis is DealSteward's own summary for the agent to edit. It is not a licensed form.\n- Roof leak at the north valley (cost stated in the report: $1,800 to $2,400)\n- GFCI outlet missing in the garage (cost not stated in the report)",
        reportText: SAMPLE_INSPECTION,
      }),
      stamp,
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM deal_documents WHERE id = 'ddoc_ds_inspect_sum'`)) {
    const bytes = pdfBytes("Inspection summary for 18 Seagrape Lane. DealSteward notes. Not a licensed form.");
    const folder = uploadDir ? path.join(uploadDir, "dealsteward", CO, "documents") : null;
    if (folder) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "ddoc_ds_inspect_sum"), bytes);
    }
    run(
      db,
      `INSERT INTO deal_documents (
        id, company_id, deal_id, category, name, version, storage_path, file_url, sha256, content_type, uploaded_by, review_status, created_at
      ) VALUES ('ddoc_ds_inspect_sum', ?, 'deal_ds_buyer', 'inspection_report', 'Inspection summary', 1, ?, '/dealsteward/documents/ddoc_ds_inspect_sum/file', ?, 'application/pdf', ?, 'pending_review', ?)`,
      CO,
      folder ? path.join(folder, "ddoc_ds_inspect_sum") : "pending-file",
      createHash("sha256").update(bytes).digest("hex"),
      DEALSTEWARD_DEMO_AGENT_ID,
      stamp,
    );
  }
  if (!one(db, `SELECT deal_id FROM deal_ai_settings WHERE deal_id = 'deal_ds_buyer'`)) {
    run(db, `INSERT INTO deal_ai_settings (deal_id, company_id, weekly_status, quiet_days, updated_at) VALUES ('deal_ds_buyer', ?, 1, 7, ?)`, CO, stamp);
  }
  if (!one(db, `SELECT id FROM deal_messages WHERE id = 'dmsg_ds_status'`)) {
    run(
      db,
      `INSERT INTO deal_messages (id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft, provider_message_id, created_at) VALUES ('dmsg_ds_status', ?, 'deal_ds_buyer', 'dpty_ds_ada', 'email', 'outbound', ?, 'Where 18 Seagrape Lane stands', 'draft', 1, 1, 'status:deal_ds_buyer:sample', ?)`,
      CO,
      "Hi Ada, it's Jordan Hale. Here is where 18 Seagrape Lane stands. The file is under contract. This note is a draft until you approve it.",
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM deal_ai_artifacts WHERE id = 'art_ds_voice'`)) {
    run(
      db,
      `INSERT INTO deal_ai_artifacts (id, company_id, deal_id, user_id, kind, payload_json, source_label, status, created_at, updated_at) VALUES ('art_ds_voice', ?, 'deal_ds_buyer', ?, 'voice_sample', ?, 'Rule-based — the demo stays on built-in rules. Paste the note.', 'pending', ?, ?)`,
      CO,
      DEALSTEWARD_DEMO_AGENT_ID,
      JSON.stringify({
        transcript: "Call Ada tomorrow about the inspection. Order the roof quote in 3 days. Follow up with the lender on Friday.",
        notes: "Call Ada tomorrow about the inspection. Order the roof quote in 3 days. Follow up with the lender on Friday.",
        tasks: [
          { title: "Call Ada tomorrow about the inspection", dueDate: addDaysKey(today, 1), quote: "Call Ada tomorrow about the inspection" },
          { title: "Order the roof quote in 3 days", dueDate: addDaysKey(today, 3), quote: "Order the roof quote in 3 days" },
        ],
        followUp: { partyId: "dpty_ds_ada", channel: "sms", body: "Hi Ada, it's Jordan Hale. Following up on 18 Seagrape Lane. I'm tracking the inspection call." },
        needsTranscript: false,
      }),
      stamp,
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM deal_ai_artifacts WHERE id = 'art_ds_lead'`)) {
    run(
      db,
      `INSERT INTO deal_ai_artifacts (id, company_id, deal_id, user_id, kind, payload_json, source_label, status, created_at, updated_at) VALUES ('art_ds_lead', ?, 'deal_ds_nophone', ?, 'lead_score', ?, 'Rule-based — no model configured', 'draft', ?, ?)`,
      CO,
      DEALSTEWARD_DEMO_AGENT_ID,
      JSON.stringify({ score: "cold", reasons: ["The note does not show a near-term plan."], draftId: "dmsg_ds_lead_reply", reply: "Hi Riley, it's Jordan Hale. Thanks for reaching out about 15 Cedar Key Court. I can help with the next step. What timing are you hoping for?" }),
      stamp,
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM deal_messages WHERE id = 'dmsg_ds_lead_reply'`)) {
    run(
      db,
      `INSERT INTO deal_messages (id, company_id, deal_id, party_id, channel, direction, body, status, automated, ai_draft, provider_message_id, created_at) VALUES ('dmsg_ds_lead_reply', ?, 'deal_ds_nophone', 'dpty_ds_nophone', 'sms', 'outbound', ?, 'draft', 1, 1, 'lead:deal_ds_nophone', ?)`,
      CO,
      "Hi Riley, it's Jordan Hale. Thanks for reaching out about 15 Cedar Key Court. I can help with the next step. What timing are you hoping for?",
      stamp,
    );
  }
  if (!one(db, `SELECT id FROM listing_packs WHERE id = 'lpk_ds_seagrape'`)) {
    const kit = {
      mlsRemarks: "18 Seagrape Lane. 3 bedroom, 2 bathroom. Schedule a look this week.",
      posts: [
        { network: "facebook", text: "18 Seagrape Lane — 3 bd, 2 ba. Message me to set a time to see it." },
        { network: "instagram", text: "New listing: 18 Seagrape Lane. 3 bd, 2 ba. Ask me for the details." },
        { network: "facebook", text: "I'm scheduling showings at 18 Seagrape Lane. Tell me what day works." },
      ],
      flyer: "18 Seagrape Lane\n3 bd, 2 ba\nPrivate showings by appointment.\nDraft line held for review: perfect for families.",
      openHouseInvite: "You're invited to see 18 Seagrape Lane. Reply with a time and I will confirm. This message stays a draft until you approve it.",
      flags: [{ phrase: "perfect for families", reason: "Familial status or steering" }],
      sourceLabel: "Rule-based — the demo stays on built-in rules",
    };
    run(
      db,
      `INSERT INTO listing_packs (
        id, deal_id, company_id, property_facts_json, photos_json, photo_order_json, public_remarks, broker_remarks, feature_highlights_json, mls_field_map_json, kit_json, approval_status, created_at, updated_at
      ) VALUES ('lpk_ds_seagrape', 'deal_ds_buyer', ?, ?, '[]', '[]', ?, 'Sample remarks. Not sent to a board.', '[]', '{}', ?, 'draft', ?, ?)`,
      CO,
      JSON.stringify({ beds: 3, baths: 2, address: "18 Seagrape Lane, Jacksonville, FL 32250" }),
      kit.mlsRemarks,
      JSON.stringify(kit),
      stamp,
      stamp,
    );
  }
}

const BOOK_AGENTS = [
  { id: "usr_ds_avery", name: "Avery Cole", email: "avery@harborpine-demo.example", phone: "+19045550143" },
  { id: "usr_ds_samir", name: "Samir Patel", email: "samir@harborpine-demo.example", phone: "+19045550144" },
] as const;

const DEMO_RULES_LABEL = "Rule-based — the demo stays on built-in rules";

/** Saved demo rows keep the demo label, not "no model configured". */
function relabelDemoAi(db: DB): void {
  run(
    db,
    `UPDATE deal_ai_artifacts SET source_label = ? WHERE company_id = ? AND source_label LIKE '%no model configured%'`,
    DEMO_RULES_LABEL,
    CO,
  );
  run(
    db,
    `UPDATE deal_contract_reads SET fields_json = json_set(fields_json, '$.sourceLabel', ?) WHERE company_id = ? AND fields_json LIKE '%no model configured%'`,
    DEMO_RULES_LABEL,
    CO,
  );
  const packs = many<{ id: string; kit_json: string }>(db, `SELECT id, kit_json FROM listing_packs WHERE company_id = ? AND kit_json LIKE '%no model configured%'`, CO);
  for (const pack of packs) {
    const kit = JSON.parse(pack.kit_json) as { sourceLabel?: string };
    kit.sourceLabel = DEMO_RULES_LABEL;
    run(db, `UPDATE listing_packs SET kit_json = ? WHERE id = ? AND company_id = ?`, JSON.stringify(kit), pack.id, CO);
  }
}

/** Puts 18 Seagrape back to "not submitted" and drops a sample AS IS contract attached during testing. */
function restoreSeagrapeReview(db: DB): void {
  run(db, `DELETE FROM deal_file_reviews WHERE company_id = ? AND deal_id = 'deal_ds_buyer'`, CO);
  run(
    db,
    `DELETE FROM deal_documents WHERE company_id = ? AND deal_id = 'deal_ds_buyer' AND id != 'ddoc_ds_inspect_sum'
      AND (category = 'contract' OR lower(name) LIKE '%as is%' OR lower(name) LIKE '%as-is%')`,
    CO,
  );
}

/**
 * Fictional 2026 closings so the agent and team dashboards are not empty.
 * Sign-in stays the original five people. Avery and Samir are on the team list only.
 */
function seedDashboardBook(db: DB, now: Date): void {
  const stamp = now.toISOString();
  const today = dateKeyInZone(now, "America/New_York");
  const office = one<{ default_office_id: string }>(db, `SELECT default_office_id FROM companies WHERE id = ?`, CO)?.default_office_id;
  if (!office) return;
  let passwordHash: string | null = null;
  for (const person of BOOK_AGENTS) {
    if (one(db, `SELECT id FROM users WHERE id = ?`, person.id)) continue;
    passwordHash ??= hashPassword(dealStewardDemoPassword());
    run(
      db,
      `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?, 'crew_lead', ?, 1, 0, 'DealSteward sample brokerage. Not a real person.', ?, ?)`,
      person.id, CO, office, person.name, person.email, person.phone, passwordHash, stamp, JSON.stringify(defaultPermissions("crew_lead")),
    );
  }

  const soon = (days: number) => day(now, days);
  const rows: { id: string; agent: string; side: string; address: string; price: number; closing: string; source: string; stage?: string; commission: boolean; approved: boolean }[] = [
    { id: "deal_ds_book_j1", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "14 Sample Palm Court, Jacksonville, FL 32207", price: 425000, closing: "2026-01-16", source: "Zillow", commission: true, approved: true },
    { id: "deal_ds_book_j2", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "88 Fictional Oak Drive, Jacksonville, FL 32205", price: 510000, closing: "2026-03-04", source: "Realtor.com", commission: true, approved: true },
    { id: "deal_ds_book_j3", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "seller", address: "3 Made Up Lane, Jacksonville, FL 32225", price: 380000, closing: "2026-05-22", source: "Sphere", commission: true, approved: true },
    { id: "deal_ds_book_j4", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "19 Storybook Way, Jacksonville, FL 32233", price: 640000, closing: "2026-08-11", source: "Open house", commission: true, approved: true },
    { id: "deal_ds_book_j5", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "seller", address: "7 Invented Harbor Road, Jacksonville, FL 32250", price: 455000, closing: "2026-09-18", source: "Zillow", commission: true, approved: true },
    { id: "deal_ds_book_j10", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "16 October Sample Court, Jacksonville, FL 32216", price: 430000, closing: "2026-10-28", source: "Sphere", commission: true, approved: true },
    { id: "deal_ds_book_j11", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "seller", address: "27 November Sample Lane, Jacksonville, FL 32224", price: 505000, closing: "2026-11-18", source: "Open house", commission: true, approved: true },
    { id: "deal_ds_book_j6", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "22 Pending Sample Street, Jacksonville, FL 32211", price: 490000, closing: soon(18), source: "Google Ads", stage: "under_contract", commission: true, approved: false },
    { id: "deal_ds_book_j7", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "5 Forecast Court, Jacksonville, FL 32216", price: 530000, closing: soon(48), source: "Realtor.com", stage: "inspection_financing", commission: true, approved: false },
    { id: "deal_ds_book_j8", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "seller", address: "61 Later Sample Drive, Jacksonville, FL 32224", price: 610000, closing: soon(76), source: "Sphere", stage: "clear_to_close", commission: true, approved: false },
    { id: "deal_ds_book_j9", agent: DEALSTEWARD_DEMO_AGENT_ID, side: "buyer", address: "4 No Commission Place, Jacksonville, FL 32210", price: 365000, closing: soon(12), source: "Zillow", stage: "under_contract", commission: false, approved: false },
    { id: "deal_ds_book_p1", agent: DEALSTEWARD_DEMO_PRIYA_ID, side: "seller", address: "210 Sample Magnolia Court, Jacksonville, FL 32205", price: 560000, closing: "2026-02-12", source: "Sphere", commission: true, approved: true },
    { id: "deal_ds_book_p2", agent: DEALSTEWARD_DEMO_PRIYA_ID, side: "buyer", address: "18 Fictional Azalea Street, Jacksonville, FL 32207", price: 490000, closing: "2026-06-09", source: "Zillow", commission: true, approved: true },
    { id: "deal_ds_book_p3", agent: DEALSTEWARD_DEMO_PRIYA_ID, side: "buyer", address: "9 Priya Sample Way, Jacksonville, FL 32216", price: 445000, closing: soon(25), source: "Open house", stage: "under_contract", commission: true, approved: false },
    { id: "deal_ds_book_l1", agent: DEALSTEWARD_DEMO_LUIS_ID, side: "buyer", address: "44 Luis Sample Boulevard, Jacksonville, FL 32211", price: 710000, closing: "2026-04-02", source: "Realtor.com", commission: true, approved: true },
    { id: "deal_ds_book_l2", agent: DEALSTEWARD_DEMO_LUIS_ID, side: "seller", address: "12 Ortega Fiction Lane, Jacksonville, FL 32210", price: 530000, closing: "2026-07-28", source: "Sphere", commission: true, approved: true },
    { id: "deal_ds_book_a1", agent: "usr_ds_avery", side: "buyer", address: "6 Avery Sample Court, Jacksonville, FL 32207", price: 395000, closing: "2026-01-28", source: "Zillow", commission: true, approved: true },
    { id: "deal_ds_book_a2", agent: "usr_ds_avery", side: "seller", address: "31 Cole Fiction Street, Jacksonville, FL 32205", price: 475000, closing: "2026-04-19", source: "Google Ads", commission: true, approved: true },
    { id: "deal_ds_book_a3", agent: "usr_ds_avery", side: "buyer", address: "80 Summer Sample Drive, Jacksonville, FL 32225", price: 620000, closing: "2026-08-03", source: "Open house", commission: true, approved: true },
    { id: "deal_ds_book_a4", agent: "usr_ds_avery", side: "buyer", address: "2 Avery Pending Place, Jacksonville, FL 32233", price: 410000, closing: soon(14), source: "Zillow", stage: "under_contract", commission: true, approved: false },
    { id: "deal_ds_book_s1", agent: "usr_ds_samir", side: "seller", address: "15 Patel Sample Road, Jacksonville, FL 32216", price: 580000, closing: "2026-02-20", source: "Sphere", commission: true, approved: true },
    { id: "deal_ds_book_s2", agent: "usr_ds_samir", side: "buyer", address: "27 Fictional Cedar Court, Jacksonville, FL 32224", price: 350000, closing: "2026-05-08", source: "Realtor.com", commission: true, approved: true },
    { id: "deal_ds_book_s3", agent: "usr_ds_samir", side: "seller", address: "90 Samir Listing Lane, Jacksonville, FL 32250", price: 699000, closing: "2026-09-02", source: "Zillow", commission: true, approved: true },
    { id: "deal_ds_book_s4", agent: "usr_ds_samir", side: "seller", address: "11 Active Sample Listing, Jacksonville, FL 32205", price: 525000, closing: soon(40), source: "Open house", stage: "showing", commission: false, approved: false },
    { id: "deal_ds_book_m1", agent: DEALSTEWARD_DEMO_OWNER_ID, side: "seller", address: "400 Broker Sample Avenue, Jacksonville, FL 32202", price: 810000, closing: "2026-03-30", source: "Sphere", commission: true, approved: true },
    { id: "deal_ds_book_m2", agent: DEALSTEWARD_DEMO_OWNER_ID, side: "buyer", address: "8 Maya Pipeline Court, Jacksonville, FL 32207", price: 470000, closing: soon(36), source: "Realtor.com", stage: "under_contract", commission: true, approved: true },
  ];

  for (const deal of rows) {
    if (one(db, `SELECT id FROM deals WHERE id = ?`, deal.id)) continue;
    const past = deal.closing <= today;
    const stage = deal.stage ?? (past ? "closed" : "under_contract");
    const createdAt = past ? `${deal.closing}T15:00:00.000Z` : stamp;
    run(
      db,
      `INSERT INTO deals (
        id, company_id, agent_id, side, property_address, parcel_id, mls_number, stage, purchase_price, effective_date, closing_date, status, lead_source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      deal.id, CO, deal.agent, deal.side, deal.address, stage, deal.price, past ? "2026-01-02" : today, deal.closing, deal.source, createdAt, stamp,
    );
    run(
      db,
      `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status) VALUES (?, ?, ?, ?, ?, ?, '+19045550999', 'unknown')`,
      `${deal.id}_party`, deal.id, CO, deal.side === "seller" ? "seller" : "buyer", "Sample Client", `${deal.id}@example.com`,
    );
    if (!deal.commission) continue;
    const approved = deal.approved && past;
    run(
      db,
      `INSERT INTO deal_commissions (
        deal_id, company_id, agent_id, mode, gross_percent, gross_flat, sale_price, agent_split_percent, referral_percent, referral_flat, franchise_fee, transaction_fee, cap_amount, approved_by, approved_at, updated_at
      ) VALUES (?, ?, ?, 'percent', 3, NULL, ?, 70, 0, 0, 250, 395, 120000, ?, ?, ?)`,
      deal.id, CO, deal.agent, deal.price, approved ? DEALSTEWARD_DEMO_OWNER_ID : null, approved ? `${deal.closing}T18:00:00.000Z` : null, stamp,
    );
  }

  const leads = [
    { id: "deal_ds_lead_hot", agent: DEALSTEWARD_DEMO_AGENT_ID, name: "Hot Sample Lead", source: "Zillow", score: "hot", notes: "Pre-approved and ready to write this week." },
    { id: "deal_ds_lead_warm", agent: DEALSTEWARD_DEMO_AGENT_ID, name: "Warm Sample Lead", source: "Realtor.com", score: "warm", notes: "Looking at a few houses this month." },
    { id: "deal_ds_lead_cold", agent: DEALSTEWARD_DEMO_AGENT_ID, name: "Cold Sample Lead", source: "Google Ads", score: "cold", notes: "Just looking, maybe next year." },
  ];
  for (const lead of leads) {
    if (one(db, `SELECT id FROM deals WHERE id = ?`, lead.id)) continue;
    run(
      db,
      `INSERT INTO deals (
        id, company_id, agent_id, side, property_address, stage, purchase_price, status, lead_source, created_at, updated_at
      ) VALUES (?, ?, ?, 'buyer', '', 'lead', NULL, 'active', ?, ?, ?)`,
      lead.id, CO, lead.agent, lead.source, stamp, stamp,
    );
    run(
      db,
      `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, sms_consent_status) VALUES (?, ?, ?, 'buyer', ?, ?, 'unknown')`,
      `${lead.id}_party`, lead.id, CO, lead.name, `${lead.id}@example.com`,
    );
    run(
      db,
      `INSERT INTO deal_ai_artifacts (id, company_id, deal_id, user_id, kind, payload_json, source_label, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'lead_score', ?, 'Rule-based — the demo stays on built-in rules', 'draft', ?, ?)`,
      `${lead.id}_score`, CO, lead.id, lead.agent, JSON.stringify({ score: lead.score, reasons: [lead.notes], reply: `Hi ${lead.name}, it's Jordan Hale. Thanks for reaching out. What timing are you hoping for?` }), stamp, stamp,
    );
  }

  if (!one(db, `SELECT id FROM deal_events WHERE id = 'devt_ds_book_show'`)) {
    run(
      db,
      `INSERT INTO deal_events (
        id, company_id, deal_id, agent_id, event_type, title, start_at, end_at, timezone, party_ids_json, status, reminder_enabled, created_at, updated_at
      ) VALUES ('devt_ds_book_show', ?, 'deal_ds_buyer', ?, 'showing', 'Showing at a sample listing', ?, ?, 'America/New_York', '[]', 'completed', 0, ?, ?)`,
      CO, DEALSTEWARD_DEMO_AGENT_ID, at(now, -2, 18), at(now, -2, 19), stamp, stamp,
    );
  }

  const goals = [
    [DEALSTEWARD_DEMO_AGENT_ID, 180000, 18],
    [DEALSTEWARD_DEMO_PRIYA_ID, 140000, 12],
    [DEALSTEWARD_DEMO_LUIS_ID, 160000, 14],
    ["usr_ds_avery", 120000, 10],
    ["usr_ds_samir", 100000, 8],
    [DEALSTEWARD_DEMO_OWNER_ID, 200000, 16],
  ] as const;
  const year = Number(today.slice(0, 4));
  for (const [userId, gci, closings] of goals) {
    if (one(db, `SELECT user_id FROM dealsteward_agent_goals WHERE user_id = ? AND year = ?`, userId, year)) continue;
    run(
      db,
      `INSERT INTO dealsteward_agent_goals (user_id, company_id, year, gci_goal, closings_goal, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      userId, CO, year, gci, closings, stamp,
    );
  }
}

export function ensureDealStewardDemo(db: DB, now = new Date(), uploadDir: string | null = null): boolean {
  if (one(db, `SELECT id FROM companies WHERE id = ?`, CO)) {
    tx(db, () => {
      seedShowcaseDeals(db, now, uploadDir, checklistForDemo(db));
      seedConversations(db, now);
      seedVendors(db, now);
      seedHomeFacts(db);
      seedAiShowcase(db, now, uploadDir);
      seedDashboardBook(db, now);
      restoreSeagrapeReview(db);
      relabelDemoAi(db);
      ensureStarterPlaybooks(db, CO, now);
      applyPlaybooksForCompany(db, CO, now);
      seedListings(db, now);
      ensureDemoOnboardingLink(db, now);
    });
    return false;
  }
  tx(db, () => {
    seedRows(db, now, uploadDir);
    seedListings(db, now);
    ensureDemoOnboardingLink(db, now);
  });
  return true;
}

function seedListings(db: DB, now: Date): void {
  const stamp = now.toISOString();
  const listings = [
    { id: "lst_ds_coming", deal: null as string | null, agent: DEALSTEWARD_DEMO_AGENT_ID, address: "64 Coming Soon Court, Jacksonville, FL 32207", status: "coming_soon", price: 459000, listed: day(now, 5), seller: "Nora Pine", mls: "HP210101", beds: 3, baths: 2 },
    { id: "lst_ds_oleander", deal: "deal_ds_seller", agent: DEALSTEWARD_DEMO_OWNER_ID, address: "742 Oleander Avenue, Jacksonville, FL 32205", status: "active", price: 629000, listed: day(now, -28), seller: "Patrice Lang", mls: "HP190102", beds: 4, baths: 3 },
    { id: "lst_ds_river", deal: "deal_ds_noemail", agent: DEALSTEWARD_DEMO_COORDINATOR_ID, address: "9 River Birch Way, Jacksonville, FL 32207", status: "coming_soon", price: 375000, listed: day(now, 3), seller: "Sam Ortega", mls: null, beds: 3, baths: 2 },
    { id: "lst_ds_marsh", deal: "deal_ds_marsh", agent: DEALSTEWARD_DEMO_LUIS_ID, address: "220 Marsh View Lane, Jacksonville, FL 32225", status: "pending", price: 710000, listed: day(now, -46), seller: "Helen Marsh", mls: "HP204413", beds: 4, baths: 3 },
    { id: "lst_ds_lighthouse", deal: "deal_ds_lighthouse", agent: DEALSTEWARD_DEMO_LUIS_ID, address: "12 Lighthouse Court, Jacksonville, FL 32233", status: "closed", price: 625000, listed: day(now, -72), seller: "Robin Hale", mls: "HP204414", beds: 3, baths: 2, closed: day(now, -12) },
    { id: "lst_ds_expired", deal: null as string | null, agent: DEALSTEWARD_DEMO_PRIYA_ID, address: "19 Withdrawn Way, Jacksonville, FL 32216", status: "expired", price: 389000, listed: day(now, -120), seller: "Owen Hale", mls: "HP188201", beds: 3, baths: 2, closed: day(now, -8) },
    { id: "lst_ds_sample", deal: "deal_ds_book_s4", agent: "usr_ds_samir", address: "11 Active Sample Listing, Jacksonville, FL 32205", status: "active", price: 525000, listed: day(now, -11), seller: "Sample Client", mls: null, beds: 3, baths: 2 },
  ];
  for (const listing of listings) {
    if (one(db, `SELECT id FROM listings WHERE id = ?`, listing.id)) continue;
    if (listing.deal && !one(db, `SELECT id FROM deals WHERE id = ? AND company_id = ?`, listing.deal, CO)) continue;
    if (!one(db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, listing.agent, CO)) continue;
    run(
      db,
      `INSERT INTO listings (id, company_id, deal_id, agent_id, property_address, status, list_price, listed_at, closed_at, seller_name, mls_number, beds, baths, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      listing.id, CO, listing.deal, listing.agent, listing.address, listing.status, listing.price, listing.listed, listing.closed ?? null, listing.seller, listing.mls, listing.beds, listing.baths, stamp, stamp,
    );
  }
  const prices = [
    ["lph_ds_oleander_1", "lst_ds_oleander", 649000, `${day(now, -28)}T15:00:00.000Z`, "Listed"],
    ["lph_ds_oleander_2", "lst_ds_oleander", 629000, `${day(now, -9)}T15:00:00.000Z`, "Price improvement after two weekends of showings"],
    ["lph_ds_coming_1", "lst_ds_coming", 459000, stamp, "Coming soon price"],
    ["lph_ds_marsh_1", "lst_ds_marsh", 725000, `${day(now, -46)}T15:00:00.000Z`, "Listed"],
    ["lph_ds_marsh_2", "lst_ds_marsh", 710000, `${day(now, -40)}T15:00:00.000Z`, "Accepted offer"],
    ["lph_ds_light_1", "lst_ds_lighthouse", 625000, `${day(now, -72)}T15:00:00.000Z`, "Listed"],
    ["lph_ds_expired_1", "lst_ds_expired", 399000, `${day(now, -120)}T15:00:00.000Z`, "Listed"],
    ["lph_ds_expired_2", "lst_ds_expired", 389000, `${day(now, -40)}T15:00:00.000Z`, "Price change before expiration"],
  ] as const;
  for (const [idValue, listingId, price, changed, note] of prices) {
    if (one(db, `SELECT id FROM listing_price_history WHERE id = ?`, idValue)) continue;
    if (!one(db, `SELECT id FROM listings WHERE id = ?`, listingId)) continue;
    run(db, `INSERT INTO listing_price_history (id, company_id, listing_id, price, changed_at, note) VALUES (?, ?, ?, ?, ?, ?)`, idValue, CO, listingId, price, changed, note);
  }
  const updates = [
    ["lsu_ds_oleander_1", "lst_ds_oleander", DEALSTEWARD_DEMO_OWNER_ID, "Told Patrice the first weekend brought six showings. Two buyers asked about the roof age.", at(now, -12, 20)],
    ["lsu_ds_oleander_2", "lst_ds_oleander", DEALSTEWARD_DEMO_OWNER_ID, "Price improvement is live. Next seller update is Friday after the open house.", at(now, -8, 19)],
    ["lsu_ds_marsh_1", "lst_ds_marsh", DEALSTEWARD_DEMO_LUIS_ID, "Helen knows we are clear to close. Appraisal came in at contract price.", at(now, -4, 18)],
    ["lsu_ds_coming_1", "lst_ds_coming", DEALSTEWARD_DEMO_AGENT_ID, "Nora approved the coming-soon photos. Go-live is next week.", at(now, -1, 17)],
  ] as const;
  for (const [idValue, listingId, userId, body, created] of updates) {
    if (one(db, `SELECT id FROM listing_seller_updates WHERE id = ?`, idValue)) continue;
    if (!one(db, `SELECT id FROM listings WHERE id = ?`, listingId)) continue;
    run(db, `INSERT INTO listing_seller_updates (id, company_id, listing_id, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`, idValue, CO, listingId, body, userId, created);
  }
  if (!one(db, `SELECT id FROM deal_parties WHERE id = 'dpty_ds_oleander_seller'`)) {
    run(
      db,
      `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status) VALUES ('dpty_ds_oleander_seller', 'deal_ds_seller', ?, 'seller', 'Patrice Lang', 'patrice.lang@example.com', '+19045550165', 'unknown')`,
      CO,
    );
  }
}

/**
 * Deletes only co_ds_demo and seeds it again. Refuses any other company id.
 * Safe to run more than once.
 */
export function resetDealStewardDemo(db: DB, now = new Date(), uploadDir: string | null = null): { companyId: string; seededAt: string } {
  if (CO !== "co_ds_demo") throw new Error("DealSteward demo id changed; refusing to reset.");
  const tables = companyTables(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("PRAGMA defer_foreign_keys = ON");
    const users = `SELECT id FROM users WHERE company_id = '${CO}'`;
    const jobs = `SELECT id FROM jobs WHERE company_id = '${CO}'`;
    for (const sql of [
      `DELETE FROM job_assignees WHERE job_id IN (${jobs})`,
      `DELETE FROM inbox_reads WHERE user_id IN (${users}) OR job_id IN (${jobs})`,
      `DELETE FROM customer_reads WHERE user_id IN (${users})`,
      `DELETE FROM team_reads WHERE user_id IN (${users})`,
    ]) {
      db.prepare(sql).run();
    }
    for (const table of tables) {
      db.prepare(`DELETE FROM "${table.replace(/"/g, '""')}" WHERE company_id = ?`).run(CO);
    }
    db.prepare("DELETE FROM companies WHERE id = ?").run(CO);
    seedRows(db, now, uploadDir);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* already rolled back */
    }
    throw error;
  }
  return { companyId: CO, seededAt: now.toISOString() };
}
