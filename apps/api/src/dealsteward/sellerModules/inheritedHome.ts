import { id, many, one, run } from "../../db";
import { ApiError } from "../../services/errors";
import type { AppDeps, SessionUser } from "../../services/types";
import {
  agentScopeSql,
  buildSmsConsentText,
  checkPublicRateLimit,
  COMPLIANCE_NOTES,
  createSellerModuleLead,
  getOrCreateModuleLink,
  hashSecretToken,
  isHoneypotTripped,
  presentLink,
  presentPublicBranding,
  publicLinkByCode,
  randomCode,
  text,
  updateModuleLink,
} from "./shared";

export const INHERITED_DISCLAIMERS = [
  "Educational planning checklist only — NOT legal, probate, estate-planning, or tax advice. Consult a licensed Florida probate attorney and CPA before making title, court, or tax decisions.",
  "Florida probate and homestead statutes change periodically; verify current requirements with your attorney and county Clerk of Court.",
  COMPLIANCE_NOTES.estimatesNotAppraisals,
];

export const FLORIDA_PROBATE_STARTER_ITEMS = [
  {
    category: "Documents",
    title: "Order certified copies of the death certificate",
    detail: "Title companies, courts, mortgage servicers, and banks generally require certified copies (often without cause of death for real estate recording).",
    sourceLabel: "Florida Dept. of Health — Bureau of Vital Statistics",
    sourceUrl: "https://www.floridahealth.gov/certificates/certificates/death/index.html",
  },
  {
    category: "Documents",
    title: "Locate the original will, trust documents, and recorded deed",
    detail: "Check how title is held (sole name, joint tenants with right of survivorship, enhanced life estate / Lady Bird deed, or revocable trust). Florida law requires depositing an original will with the Clerk of Court within 10 days of receiving notice of death.",
    sourceLabel: "Florida Statutes § 732.901 (Production of Wills)",
    sourceUrl: "https://www.leg.state.fl.us/statutes/index.cfm?App_mode=Display_Statute&URL=0700-0799/0732/Sections/0732.901.html",
  },
  {
    category: "Probate",
    title: "Ask a Florida probate attorney about Formal vs. Summary Administration",
    detail: "If the home passes through probate, Florida offers Formal Administration (Ch. 733) and Summary Administration (Ch. 735, generally for smaller non-exempt estates or when more than 2 years have passed since death). Most Florida probate cases require an attorney.",
    sourceLabel: "Florida Courts — Probate Self-Help & Fla. Stat. Ch. 733 / Ch. 735",
    sourceUrl: "https://www.flcourts.org/Resources-Services/Office-of-Family-Courts/Self-Help-Information/Probate",
  },
  {
    category: "Homestead",
    title: "Confirm Florida Constitutional Homestead status before listing",
    detail: "Florida's Constitution (Art. X, § 4) provides special creditor protections and descent rules for a decedent's homestead. A Petition to Determine Homestead Status is commonly needed for clear marketable title.",
    sourceLabel: "Florida Constitution Art. X, § 4 & Fla. Stat. § 732.401",
    sourceUrl: "https://www.leg.state.fl.us/statutes/index.cfm?App_mode=Display_Statute&URL=0700-0799/0732/Sections/0732.401.html",
  },
  {
    category: "Property Protection",
    title: "Notify the homeowner's insurer if the home is vacant",
    detail: "Many standard Florida homeowner policies restrict or exclude coverage if a home sits unoccupied for 30–60 days. Ask the insurer about an estate or vacant-home endorsement.",
    sourceLabel: "Florida Office of Insurance Regulation (FLOIR)",
    sourceUrl: "https://www.floir.com/",
  },
  {
    category: "Property Protection",
    title: "Maintain utilities, lawn/pool care, HOA dues, and mortgage/tax payments",
    detail: "Keeping climate control active prevents Gulf Coast humidity/mold damage, and tracking county property taxes and mortgage payments prevents avoidable late fees or liens.",
    sourceLabel: "Florida Dept. of Revenue — Property Tax Calendar",
    sourceUrl: "https://floridarevenue.com/property/Pages/Taxpayers.aspx",
  },
  {
    category: "Family Decisions",
    title: "Document personal belongings and align co-heirs on next steps",
    detail: "Walk the home together or share photos in this workspace to agree on heirlooms, cleanout/estate-sale help, and whether to sell as-is, prep & list, rent, or arrange a family buyout.",
    sourceLabel: "DealSteward Family Planning Guide (Educational)",
    sourceUrl: "https://dealsteward.ai",
  },
] as const;

const VALID_OPTIONS = new Set(["undecided", "sell_as_is", "prep_and_list", "rent", "keep"]);

type WorkspaceRow = {
  id: string;
  company_id: string;
  agent_id: string;
  link_id: string;
  token_hash: string;
  property_address: string;
  county: string | null;
  family_label: string;
  preferred_option: string;
  shared_with_agent: number;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  sms_consent_granted: number;
  deal_id: string | null;
  listing_id: string | null;
  created_at: string;
  updated_at: string;
};

type ItemRow = {
  id: string;
  category: string;
  title: string;
  detail: string;
  source_label: string;
  source_url: string;
  position: number;
  done: number;
  done_by: string | null;
  done_at: string | null;
};

type NoteRow = {
  id: string;
  author_name: string;
  option_vote: string | null;
  body: string;
  created_at: string;
};

function workspacePayload(deps: AppDeps, row: WorkspaceRow) {
  const items = many<ItemRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_inherited_items WHERE workspace_id = ? ORDER BY position ASC`,
    row.id,
  );
  const notes = many<NoteRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_inherited_notes WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`,
    row.id,
  );
  return {
    workspace: {
      id: row.id,
      propertyAddress: row.property_address,
      county: row.county,
      familyLabel: row.family_label,
      preferredOption: row.preferred_option,
      sharedWithAgent: row.shared_with_agent === 1,
      dealId: row.deal_id,
      listingId: row.listing_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    items: items.map((i) => ({
      id: i.id,
      category: i.category,
      title: i.title,
      detail: i.detail,
      sourceLabel: i.source_label,
      sourceUrl: i.source_url,
      done: i.done === 1,
      doneBy: i.done_by,
      doneAt: i.done_at,
    })),
    notes: notes.map((n) => ({
      id: n.id,
      authorName: n.author_name,
      optionVote: n.option_vote,
      body: n.body,
      createdAt: n.created_at,
    })),
    disclaimers: INHERITED_DISCLAIMERS,
  };
}

export async function getInheritedHomeAgentSettings(deps: AppDeps, user: SessionUser) {
  const link = getOrCreateModuleLink(deps, user, "inherited_home");
  // Agents ONLY see workspaces that a family explicitly chose to share with the agent
  const scope = agentScopeSql(user);
  const shared = many<WorkspaceRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_inherited_workspaces WHERE company_id = ? AND shared_with_agent = 1${scope.sql} ORDER BY updated_at DESC LIMIT 50`,
    user.companyId,
    ...scope.params,
  );
  return {
    link: await presentLink(link),
    sharedWorkspaces: shared.map((w) => ({
      id: w.id,
      propertyAddress: w.property_address,
      county: w.county,
      familyLabel: w.family_label,
      preferredOption: w.preferred_option,
      contactName: w.contact_name,
      contactEmail: w.contact_email,
      contactPhone: w.contact_phone,
      smsConsentGranted: w.sms_consent_granted === 1,
      dealId: w.deal_id,
      listingId: w.listing_id,
      updatedAt: w.updated_at,
    })),
  };
}

export async function saveInheritedHomeAgentSettings(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const updated = updateModuleLink(deps, user, "inherited_home", body);
  return { link: await presentLink(updated) };
}

export function getPublicInheritedHomeBranding(deps: AppDeps, code: string) {
  const link = publicLinkByCode(deps.db, "inherited_home", code);
  return {
    branding: presentPublicBranding(link),
    starterItems: FLORIDA_PROBATE_STARTER_ITEMS,
    disclaimers: INHERITED_DISCLAIMERS,
  };
}

export function createPublicInheritedWorkspace(
  deps: AppDeps,
  code: string,
  body: Record<string, unknown>,
  ipKey: string,
) {
  checkPublicRateLimit(`inherited_create:${ipKey}`);
  const link = publicLinkByCode(deps.db, "inherited_home", code);
  if (isHoneypotTripped(body)) {
    return { accepted: true, workspaceToken: null, workspacePath: null };
  }
  const propertyAddress = text(body.propertyAddress, 240);
  if (!propertyAddress) throw new ApiError(400, "BAD_REQUEST", "Property address is required.");
  const familyLabel = text(body.familyLabel, 120) || "Family Workspace";
  const county = text(body.county, 80) || null;
  const now = deps.now().toISOString();

  const workspaceId = id("dsmiw");
  const rawToken = randomCode(18);
  const tokenHash = hashSecretToken("inherited_home", rawToken);

  run(
    deps.db,
    `INSERT INTO dealsteward_sm_inherited_workspaces (
      id, company_id, agent_id, link_id, token_hash, property_address, county, family_label,
      preferred_option, shared_with_agent, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'undecided', 0, ?, ?)`,
    workspaceId,
    link.company_id,
    link.agent_id,
    link.id,
    tokenHash,
    propertyAddress,
    county,
    familyLabel,
    now,
    now,
  );

  FLORIDA_PROBATE_STARTER_ITEMS.forEach((item, idx) => {
    run(
      deps.db,
      `INSERT INTO dealsteward_sm_inherited_items (
        id, company_id, workspace_id, category, title, detail, source_label, source_url, position, done
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      id("dsmii"),
      link.company_id,
      workspaceId,
      item.category,
      item.title,
      item.detail,
      item.sourceLabel,
      item.sourceUrl,
      idx,
    );
  });

  const row = one<WorkspaceRow>(deps.db, `SELECT * FROM dealsteward_sm_inherited_workspaces WHERE id = ?`, workspaceId)!;
  return {
    workspaceToken: rawToken,
    workspacePath: `/inherited-home/workspace/${rawToken}`,
    ...workspacePayload(deps, row),
  };
}

function workspaceByToken(deps: AppDeps, token: string): WorkspaceRow {
  const cleaned = text(token, 120);
  if (!cleaned) throw new ApiError(404, "NOT_FOUND", "Workspace not found.");
  const row = one<WorkspaceRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_inherited_workspaces WHERE token_hash = ?`,
    hashSecretToken("inherited_home", cleaned),
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Workspace not found.");
  return row;
}

export function getPublicInheritedWorkspace(deps: AppDeps, token: string) {
  const row = workspaceByToken(deps, token);
  const link = one<{ display_name: string; brokerage_name: string | null; brand_color: string; code: string }>(
    deps.db,
    `SELECT display_name, brokerage_name, brand_color, code FROM dealsteward_sm_links WHERE id = ?`,
    row.link_id,
  );
  return {
    ...workspacePayload(deps, row),
    agent: link
      ? {
          displayName: link.display_name,
          brokerageName: link.brokerage_name,
          brandColor: link.brand_color,
          smsConsentText: buildSmsConsentText(link.brokerage_name || link.display_name),
        }
      : null,
  };
}

export function toggleInheritedChecklistItem(
  deps: AppDeps,
  token: string,
  itemId: string,
  body: Record<string, unknown>,
) {
  const row = workspaceByToken(deps, token);
  const item = one<ItemRow>(
    deps.db,
    `SELECT * FROM dealsteward_sm_inherited_items WHERE id = ? AND workspace_id = ?`,
    itemId,
    row.id,
  );
  if (!item) throw new ApiError(404, "NOT_FOUND", "Checklist item not found.");
  const done = body.done === true;
  const doneBy = text(body.doneBy, 100) || "Family member";
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE dealsteward_sm_inherited_items SET done = ?, done_by = ?, done_at = ? WHERE id = ? AND company_id = ?`,
    done ? 1 : 0,
    done ? doneBy : null,
    done ? now : null,
    item.id, row.company_id,
  );
  run(deps.db, `UPDATE dealsteward_sm_inherited_workspaces SET updated_at = ? WHERE id = ? AND company_id = ?`, now, row.id, row.company_id);
  return workspacePayload(deps, one<WorkspaceRow>(deps.db, `SELECT * FROM dealsteward_sm_inherited_workspaces WHERE id = ?`, row.id)!);
}

export function addInheritedFamilyNote(deps: AppDeps, token: string, body: Record<string, unknown>) {
  const row = workspaceByToken(deps, token);
  const authorName = text(body.authorName, 100);
  const noteBody = text(body.body, 1500);
  if (!authorName || !noteBody) throw new ApiError(400, "BAD_REQUEST", "Name and note are required.");
  const voteRaw = text(body.optionVote, 40);
  const optionVote = VALID_OPTIONS.has(voteRaw) ? voteRaw : null;
  const now = deps.now().toISOString();

  run(
    deps.db,
    `INSERT INTO dealsteward_sm_inherited_notes (id, company_id, workspace_id, author_name, option_vote, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id("dsmin"),
    row.company_id,
    row.id,
    authorName,
    optionVote,
    noteBody,
    now,
  );
  if (optionVote) {
    run(
      deps.db,
      `UPDATE dealsteward_sm_inherited_workspaces SET preferred_option = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
      optionVote,
      now,
      row.id, row.company_id,
    );
  }
  return workspacePayload(deps, one<WorkspaceRow>(deps.db, `SELECT * FROM dealsteward_sm_inherited_workspaces WHERE id = ?`, row.id)!);
}

export function shareInheritedWorkspaceWithAgent(deps: AppDeps, token: string, body: Record<string, unknown>, ipKey: string) {
  checkPublicRateLimit(`inherited_share:${ipKey}`);
  const row = workspaceByToken(deps, token);
  const contactName = text(body.contactName, 140);
  const contactEmail = text(body.contactEmail, 160);
  const contactPhone = text(body.contactPhone, 40);
  if (!contactName && !contactEmail && !contactPhone) {
    throw new ApiError(400, "BAD_REQUEST", "Provide at least a name, email, or phone number to share with the agent.");
  }

  const link = one<{ display_name: string; brokerage_name: string | null; code: string }>(
    deps.db,
    `SELECT display_name, brokerage_name, code FROM dealsteward_sm_links WHERE id = ?`,
    row.link_id,
  );
  const smsConsentGranted = body.smsConsentGranted === true && Boolean(contactPhone);
  const consentText = buildSmsConsentText(link?.brokerage_name || link?.display_name || "DealSteward Brokerage");
  const now = deps.now().toISOString();

  const completedCount = one<{ c: number }>(
    deps.db,
    `SELECT COUNT(*) AS c FROM dealsteward_sm_inherited_items WHERE workspace_id = ? AND done = 1`,
    row.id,
  )?.c ?? 0;

  let dealId = row.deal_id;
  let listingId = row.listing_id;

  if (!dealId) {
    const handoff = createSellerModuleLead(deps, {
      companyId: row.company_id,
      agentId: row.agent_id,
      moduleKey: "inherited_home",
      propertyAddress: row.property_address,
      homeownerName: contactName || contactEmail || row.family_label,
      homeownerEmail: contactEmail || null,
      homeownerPhone: contactPhone || null,
      smsConsentGranted,
      smsConsentSource: `Inherited Home Navigator workspace (${row.id})`,
      summaryNote: `Inherited Home Navigator shared by family (${row.family_label}). County: ${row.county || "FL"}. Preferred option: ${row.preferred_option}. Checklist items completed: ${completedCount}/${FLORIDA_PROBATE_STARTER_ITEMS.length}.`,
    });
    dealId = handoff.dealId;
    listingId = handoff.listingId;
  }

  run(
    deps.db,
    `UPDATE dealsteward_sm_inherited_workspaces
     SET shared_with_agent = 1, contact_name = ?, contact_email = ?, contact_phone = ?,
         sms_consent_granted = ?, sms_consent_text = ?, sms_consent_at = ?,
         deal_id = ?, listing_id = ?, updated_at = ?
     WHERE id = ? AND company_id = ?`,
    contactName || null,
    contactEmail || null,
    contactPhone || null,
    smsConsentGranted ? 1 : 0,
    smsConsentGranted ? consentText : null,
    smsConsentGranted ? now : null,
    dealId,
    listingId,
    now,
    row.id, row.company_id,
  );

  return {
    sharedWithAgent: true,
    dealId,
    listingId,
    ...workspacePayload(deps, one<WorkspaceRow>(deps.db, `SELECT * FROM dealsteward_sm_inherited_workspaces WHERE id = ?`, row.id)!),
  };
}
