import { canSeeEveryDeal } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal, resolveAgent } from "./access";
import { brokerageZone, todayKey } from "./clock";
import { createDeal } from "./service";

export const LISTING_STATUSES = ["coming_soon", "active", "pending", "closed", "expired", "withdrawn"] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

const STATUS_FILTERS: Record<string, ListingStatus[]> = {
  all: [...LISTING_STATUSES],
  coming_soon: ["coming_soon"],
  active: ["active"],
  pending: ["pending"],
  closed: ["closed"],
  expired: ["expired", "withdrawn"],
};

type ListingRow = {
  id: string;
  company_id: string;
  deal_id: string | null;
  agent_id: string;
  property_address: string;
  status: string;
  list_price: number | null;
  listed_at: string | null;
  expires_at: string | null;
  closed_at: string | null;
  seller_name: string | null;
  seller_party_id: string | null;
  mls_number: string | null;
  beds: number | null;
  baths: number | null;
  created_at: string;
  updated_at: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isListingStatus(value: string): value is ListingStatus {
  return (LISTING_STATUSES as readonly string[]).includes(value);
}

function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from.slice(0, 10)}T12:00:00.000Z`);
  const end = Date.parse(`${to.slice(0, 10)}T12:00:00.000Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

function listingOrThrow(db: DB, user: SessionUser, listingId: string): ListingRow {
  const row = one<ListingRow>(db, `SELECT * FROM listings WHERE id = ? AND company_id = ?`, listingId, user.companyId);
  if (!row || (!canSeeEveryDeal(user.role) && row.agent_id !== user.id)) throw new ApiError(404, "NOT_FOUND", "Listing not found.");
  return row;
}

function agentName(db: DB, companyId: string, agentId: string): string {
  return one<{ name: string }>(db, `SELECT name FROM users WHERE id = ? AND company_id = ?`, agentId, companyId)?.name ?? "Unassigned";
}

function sellerNameForDeal(db: DB, companyId: string, dealId: string | null, fallback: string | null): string {
  if (fallback?.trim()) return fallback.trim();
  if (!dealId) return "Seller TBD";
  const party = one<{ name: string }>(db, `SELECT name FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role = 'seller' ORDER BY name LIMIT 1`, companyId, dealId);
  return party?.name?.trim() || "Seller TBD";
}

function showingSummary(db: DB, companyId: string, dealId: string | null) {
  if (!dealId) return { count: 0, latestFeedback: null as null | { interestLevel: string | null; notes: string | null; recordedAt: string } };
  const count = one<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM deal_events WHERE company_id = ? AND deal_id = ? AND event_type IN ('showing', 'open_house')`,
    companyId,
    dealId,
  )?.n ?? 0;
  const latest = one<{ interest_level: string | null; notes: string | null; recorded_at: string }>(
    db,
    `SELECT interest_level, notes, recorded_at FROM showing_feedback WHERE company_id = ? AND deal_id = ? ORDER BY recorded_at DESC LIMIT 1`,
    companyId,
    dealId,
  );
  return {
    count,
    latestFeedback: latest ? { interestLevel: latest.interest_level, notes: latest.notes, recordedAt: latest.recorded_at } : null,
  };
}

function priceHistory(db: DB, companyId: string, listingId: string) {
  return many<{ id: string; price: number; changed_at: string; note: string | null }>(
    db,
    `SELECT id, price, changed_at, note FROM listing_price_history WHERE company_id = ? AND listing_id = ? ORDER BY changed_at ASC`,
    companyId,
    listingId,
  ).map((row) => ({ id: row.id, price: row.price, changedAt: row.changed_at, note: row.note }));
}

function sellerUpdates(db: DB, companyId: string, listingId: string) {
  return many<{ id: string; body: string; created_by: string; created_at: string; name: string | null }>(
    db,
    `SELECT u.id, u.body, u.created_by, u.created_at, users.name
     FROM listing_seller_updates u
     LEFT JOIN users ON users.id = u.created_by
     WHERE u.company_id = ? AND u.listing_id = ?
     ORDER BY u.created_at DESC`,
    companyId,
    listingId,
  ).map((row) => ({ id: row.id, body: row.body, createdBy: row.created_by, createdByName: row.name ?? "Team", createdAt: row.created_at }));
}

function presentListing(db: DB, user: SessionUser, row: ListingRow, today: string, detail: boolean) {
  const end = (row.status === "closed" || row.status === "expired" || row.status === "withdrawn") && row.closed_at ? row.closed_at : today;
  const listed = row.listed_at && row.listed_at > today && row.status === "coming_soon" ? today : row.listed_at;
  const history = priceHistory(db, user.companyId, row.id);
  const showing = showingSummary(db, user.companyId, row.deal_id);
  return {
    id: row.id,
    dealId: row.deal_id,
    agentId: row.agent_id,
    agentName: agentName(db, user.companyId, row.agent_id),
    propertyAddress: row.property_address,
    status: row.status,
    listPrice: row.list_price,
    listedAt: row.listed_at,
    expiresAt: row.expires_at,
    closedAt: row.closed_at,
    daysOnMarket: listed ? daysBetween(listed, end) : 0,
    sellerName: sellerNameForDeal(db, user.companyId, row.deal_id, row.seller_name),
    mlsNumber: row.mls_number,
    beds: row.beds,
    baths: row.baths,
    showingCount: showing.count,
    latestFeedback: showing.latestFeedback,
    priceHistory: history,
    sellerUpdates: detail ? sellerUpdates(db, user.companyId, row.id) : sellerUpdates(db, user.companyId, row.id).slice(0, 1),
    updatedAt: row.updated_at,
  };
}

function statusFromDeal(stage: string): ListingStatus {
  if (stage === "closed") return "closed";
  if (stage === "under_contract" || stage === "inspection_financing" || stage === "clear_to_close") return "pending";
  if (stage === "lead") return "coming_soon";
  return "active";
}

/** Seller files that predate the Listings tab still show up, without touching other companies. */
export function ensureListingsFromSellerDeals(db: DB, companyId: string, now: Date): void {
  const deals = many<{ id: string; agent_id: string; property_address: string; stage: string; purchase_price: number | null; mls_number: string | null; created_at: string }>(
    db,
    `SELECT id, agent_id, property_address, stage, purchase_price, mls_number, created_at FROM deals WHERE company_id = ? AND side IN ('seller', 'dual') AND status = 'active'`,
    companyId,
  );
  for (const deal of deals) {
    if (!deal.property_address.trim()) continue;
    if (one(db, `SELECT id FROM listings WHERE company_id = ? AND deal_id = ?`, companyId, deal.id)) continue;
    const listingId = id("lst");
    const stamp = now.toISOString();
    run(
      db,
      `INSERT INTO listings (id, company_id, deal_id, agent_id, property_address, status, list_price, listed_at, seller_name, mls_number, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      listingId,
      companyId,
      deal.id,
      deal.agent_id,
      deal.property_address,
      statusFromDeal(deal.stage),
      deal.purchase_price,
      deal.created_at.slice(0, 10),
      sellerNameForDeal(db, companyId, deal.id, null),
      deal.mls_number,
      stamp,
      stamp,
    );
    if (deal.purchase_price != null) {
      run(
        db,
        `INSERT INTO listing_price_history (id, company_id, listing_id, price, changed_at, note) VALUES (?, ?, ?, ?, ?, ?)`,
        id("lph"),
        companyId,
        listingId,
        deal.purchase_price,
        stamp,
        "Opened from the seller file",
      );
    }
  }
}

export function ensureListingForDeal(deps: AppDeps, user: SessionUser, dealId: string, extras?: { sellerName?: string; listPrice?: number | null; status?: string }): string | null {
  const deal = one<{ id: string; agent_id: string; side: string; property_address: string; purchase_price: number | null; mls_number: string | null; stage: string }>(
    deps.db,
    `SELECT id, agent_id, side, property_address, purchase_price, mls_number, stage FROM deals WHERE id = ? AND company_id = ?`,
    dealId,
    user.companyId,
  );
  if (!deal || (deal.side !== "seller" && deal.side !== "dual") || !deal.property_address.trim()) return null;
  const existing = one<{ id: string }>(deps.db, `SELECT id FROM listings WHERE company_id = ? AND deal_id = ?`, user.companyId, dealId);
  if (existing) return existing.id;
  const now = deps.now();
  const listingId = id("lst");
  const price = extras?.listPrice ?? deal.purchase_price;
  const status = extras?.status && isListingStatus(extras.status) ? extras.status : statusFromDeal(deal.stage);
  run(
    deps.db,
    `INSERT INTO listings (id, company_id, deal_id, agent_id, property_address, status, list_price, listed_at, seller_name, mls_number, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    listingId,
    user.companyId,
    deal.id,
    deal.agent_id,
    deal.property_address,
    status,
    price,
    todayKey(now, brokerageZone(deps.db, user.companyId, user.id)),
    extras?.sellerName || sellerNameForDeal(deps.db, user.companyId, deal.id, null),
    deal.mls_number,
    now.toISOString(),
    now.toISOString(),
  );
  if (price != null) {
    run(
      deps.db,
      `INSERT INTO listing_price_history (id, company_id, listing_id, price, changed_at, note) VALUES (?, ?, ?, ?, ?, ?)`,
      id("lph"),
      user.companyId,
      listingId,
      price,
      now.toISOString(),
      "Listed",
    );
  }
  return listingId;
}

export function listListings(deps: AppDeps, user: SessionUser, statusRaw?: string | null) {
  ensureListingsFromSellerDeals(deps.db, user.companyId, deps.now());
  const filter = (statusRaw || "all").trim() || "all";
  const statuses = STATUS_FILTERS[filter];
  if (!statuses) throw new ApiError(400, "BAD_REQUEST", "Unknown listing status filter.");
  const mine = canSeeEveryDeal(user.role) ? "" : " AND agent_id = ?";
  const params: string[] = canSeeEveryDeal(user.role) ? [user.companyId] : [user.companyId, user.id];
  const rows = many<ListingRow>(
    deps.db,
    `SELECT * FROM listings WHERE company_id = ?${mine} AND status IN (${statuses.map(() => "?").join(",")})
     ORDER BY CASE status WHEN 'coming_soon' THEN 0 WHEN 'active' THEN 1 WHEN 'pending' THEN 2 WHEN 'closed' THEN 3 ELSE 4 END, updated_at DESC`,
    ...params,
    ...statuses,
  );
  const today = todayKey(deps.now(), brokerageZone(deps.db, user.companyId, user.id));
  const counts: Record<string, number> = { all: 0, coming_soon: 0, active: 0, pending: 0, closed: 0, expired: 0 };
  const allRows = many<ListingRow>(deps.db, `SELECT * FROM listings WHERE company_id = ?${mine}`, ...params);
  for (const row of allRows) {
    counts.all += 1;
    if (row.status === "coming_soon") counts.coming_soon += 1;
    else if (row.status === "active") counts.active += 1;
    else if (row.status === "pending") counts.pending += 1;
    else if (row.status === "closed") counts.closed += 1;
    else counts.expired += 1;
  }
  return { listings: rows.map((row) => presentListing(deps.db, user, row, today, false)), counts, statuses: LISTING_STATUSES };
}

export function getListing(deps: AppDeps, user: SessionUser, listingId: string) {
  const row = listingOrThrow(deps.db, user, listingId);
  const today = todayKey(deps.now(), brokerageZone(deps.db, user.companyId, user.id));
  return { listing: presentListing(deps.db, user, row, today, true) };
}

export function createListing(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const address = text(body.propertyAddress);
  if (!address) throw new ApiError(400, "BAD_REQUEST", "Property address is required.");
  const statusRaw = text(body.status) || "coming_soon";
  if (!isListingStatus(statusRaw)) throw new ApiError(400, "BAD_REQUEST", "Unknown listing status.");
  const agentId = resolveAgent(deps.db, user, body.agentId);
  const price = typeof body.listPrice === "number" ? body.listPrice : typeof body.purchasePrice === "number" ? body.purchasePrice : null;
  let dealId = text(body.dealId) || null;
  if (dealId) assertDeal(deps.db, user, dealId);
  else {
    const created = createDeal(deps, user, {
      side: "seller",
      stage: statusRaw === "coming_soon" ? "lead" : statusRaw === "pending" ? "under_contract" : statusRaw === "closed" ? "closed" : "showing",
      propertyAddress: address,
      agentId,
      purchasePrice: price ?? undefined,
      mlsNumber: text(body.mlsNumber) || undefined,
    });
    dealId = created.deal.id;
    const sellerName = text(body.sellerName);
    if (sellerName) {
      run(
        deps.db,
        `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status) VALUES (?, ?, ?, 'seller', ?, ?, ?, 'unknown')`,
        id("dpty"),
        dealId,
        user.companyId,
        sellerName,
        text(body.sellerEmail) || null,
        text(body.sellerPhone) || null,
      );
    }
  }
  const existing = dealId ? one<{ id: string }>(deps.db, `SELECT id FROM listings WHERE company_id = ? AND deal_id = ?`, user.companyId, dealId) : undefined;
  if (existing) return getListing(deps, user, existing.id);
  const now = deps.now();
  const listingId = id("lst");
  const listedAt = text(body.listedAt) || todayKey(now, brokerageZone(deps.db, user.companyId, user.id));
  run(
    deps.db,
    `INSERT INTO listings (id, company_id, deal_id, agent_id, property_address, status, list_price, listed_at, expires_at, seller_name, mls_number, beds, baths, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    listingId,
    user.companyId,
    dealId,
    agentId,
    address,
    statusRaw,
    price,
    listedAt,
    text(body.expiresAt) || null,
    text(body.sellerName) || sellerNameForDeal(deps.db, user.companyId, dealId, null),
    text(body.mlsNumber) || null,
    typeof body.beds === "number" ? body.beds : null,
    typeof body.baths === "number" ? body.baths : null,
    now.toISOString(),
    now.toISOString(),
  );
  if (price != null) {
    run(
      deps.db,
      `INSERT INTO listing_price_history (id, company_id, listing_id, price, changed_at, note) VALUES (?, ?, ?, ?, ?, ?)`,
      id("lph"),
      user.companyId,
      listingId,
      price,
      now.toISOString(),
      "Listed",
    );
  }
  return getListing(deps, user, listingId);
}

export function updateListing(deps: AppDeps, user: SessionUser, listingId: string, body: Record<string, unknown>) {
  const row = listingOrThrow(deps.db, user, listingId);
  const statusRaw = text(body.status) || row.status;
  if (!isListingStatus(statusRaw)) throw new ApiError(400, "BAD_REQUEST", "Unknown listing status.");
  const price = typeof body.listPrice === "number" ? body.listPrice : row.list_price;
  const now = deps.now();
  const closedAt = statusRaw === "closed" || statusRaw === "expired" || statusRaw === "withdrawn"
    ? (text(body.closedAt) || row.closed_at || todayKey(now, brokerageZone(deps.db, user.companyId, user.id)))
    : row.closed_at;
  run(
    deps.db,
    `UPDATE listings SET status = ?, list_price = ?, seller_name = ?, listed_at = ?, expires_at = ?, closed_at = ?, mls_number = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    statusRaw,
    price,
    text(body.sellerName) || row.seller_name,
    text(body.listedAt) || row.listed_at,
    text(body.expiresAt) || row.expires_at,
    closedAt,
    text(body.mlsNumber) || row.mls_number,
    now.toISOString(),
    listingId,
    user.companyId,
  );
  if (typeof body.listPrice === "number" && body.listPrice !== row.list_price) {
    run(
      deps.db,
      `INSERT INTO listing_price_history (id, company_id, listing_id, price, changed_at, note) VALUES (?, ?, ?, ?, ?, ?)`,
      id("lph"),
      user.companyId,
      listingId,
      body.listPrice,
      now.toISOString(),
      text(body.priceNote) || "Price change",
    );
  }
  return getListing(deps, user, listingId);
}

export function addListingPrice(deps: AppDeps, user: SessionUser, listingId: string, body: Record<string, unknown>) {
  listingOrThrow(deps.db, user, listingId);
  if (typeof body.price !== "number" || !Number.isFinite(body.price) || body.price <= 0) throw new ApiError(400, "BAD_REQUEST", "Enter the new list price.");
  return updateListing(deps, user, listingId, { listPrice: body.price, priceNote: text(body.note) || "Price change" });
}

export function addSellerUpdate(deps: AppDeps, user: SessionUser, listingId: string, body: Record<string, unknown>) {
  listingOrThrow(deps.db, user, listingId);
  const note = text(body.body) || text(body.note);
  if (!note) throw new ApiError(400, "BAD_REQUEST", "Write the seller update before saving it.");
  const now = deps.now();
  run(
    deps.db,
    `INSERT INTO listing_seller_updates (id, company_id, listing_id, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id("lsu"),
    user.companyId,
    listingId,
    note,
    user.id,
    now.toISOString(),
  );
  run(deps.db, `UPDATE listings SET updated_at = ? WHERE id = ? AND company_id = ?`, now.toISOString(), listingId, user.companyId);
  return getListing(deps, user, listingId);
}
