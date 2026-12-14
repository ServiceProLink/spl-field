import { randomBytes, timingSafeEqual } from "node:crypto";
import { normalizePhone } from "@serviceprolink/shared";
import { one, run } from "../db";
import { ApiError } from "../services/errors";
import { loadUser } from "../services/access";
import type { AppDeps, SessionUser } from "../services/types";
import { officeOnly } from "./access";
import { ingestInboundLead } from "./integrations";
import { saveDealNote } from "./service";

const CONTACT = "Contact admin@serviceprolink.io or call (844) 484-3800.";

export function inboundEmailConfigured(): boolean {
  return Boolean(process.env.DEALSTEWARD_INBOUND_EMAIL_DOMAIN?.trim());
}

function tokenFor(deps: AppDeps, companyId: string): string {
  const existing = one<{ token: string }>(deps.db, `SELECT token FROM dealsteward_lead_inbox WHERE company_id = ?`, companyId);
  if (existing) return existing.token;
  const token = randomBytes(18).toString("base64url");
  run(deps.db, `INSERT INTO dealsteward_lead_inbox (company_id, token, created_at) VALUES (?, ?, ?)`, companyId, token, deps.now().toISOString());
  return token;
}

export function leadEmailSettings(deps: AppDeps, user: SessionUser) {
  officeOnly(user);
  const domain = process.env.DEALSTEWARD_INBOUND_EMAIL_DOMAIN?.trim() || "";
  if (!domain) {
    return { configured: false, address: null as string | null, instructions: "Not set up yet. " + CONTACT };
  }
  const token = tokenFor(deps, user.companyId);
  return {
    configured: true,
    address: `${token}@${domain}`,
    instructions: "Forward your Zillow, Realtor.com, or Google lead emails here.",
  };
}

function sameToken(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function ingestLeadEmail(deps: AppDeps, companyId: string, token: string, body: Record<string, unknown>) {
  const row = one<{ token: string }>(deps.db, `SELECT token FROM dealsteward_lead_inbox WHERE company_id = ?`, companyId);
  if (!row || !token || !sameToken(row.token, token)) throw new ApiError(401, "UNAUTHORIZED", "That lead inbox is not valid.");
  const ownerId = one<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 ORDER BY created_at LIMIT 1`, companyId)?.id;
  const user = ownerId ? loadUser(deps.db, ownerId) : null;
  if (!user) throw new ApiError(404, "NOT_FOUND", "That lead inbox is not valid.");
  const parsed = parseLeadEmail(body);
  if (!parsed.name && !parsed.phone && !parsed.email) throw new ApiError(400, "BAD_REQUEST", "That email did not include a name, phone, or email.");
  const existing = duplicateLead(deps, user, parsed.phone, parsed.email);
  if (existing) return { dealId: existing, deduped: true, leadSource: parsed.source };
  const created = await ingestInboundLead(deps, user, {
    name: parsed.name,
    phone: parsed.phone,
    email: parsed.email,
    propertyAddress: parsed.address,
    source: parsed.source,
    notes: parsed.notes,
    side: "buyer",
  });
  if (parsed.notes) saveDealNote(deps, user, created.partyId, parsed.notes);
  return { dealId: created.dealId, deduped: false, leadSource: parsed.source };
}

function duplicateLead(deps: AppDeps, user: SessionUser, phone: string, email: string): string | null {
  if (!phone && !email) return null;
  const since = new Date(deps.now().getTime() - 24 * 60 * 60 * 1000).toISOString();
  const normalized = normalizePhone(phone) || "";
  const row = one<{ id: string }>(
    deps.db,
    `SELECT d.id FROM deals d
     JOIN deal_parties p ON p.deal_id = d.id AND p.company_id = d.company_id
     WHERE d.company_id = ? AND d.created_at >= ?
       AND ((? != '' AND lower(COALESCE(p.email, '')) = lower(?)) OR (? != '' AND p.phone = ?))
     LIMIT 1`,
    user.companyId,
    since,
    email,
    email,
    normalized,
    normalized,
  );
  return row?.id ?? null;
}

export type ParsedLeadEmail = { name: string; phone: string; email: string; address: string; notes: string; source: string };

export function parseLeadEmail(body: Record<string, unknown>): ParsedLeadEmail {
  const subject = str(body.subject);
  const text = str(body.text) || str(body["body-plain"]) || str(body.stripped_text) || stripHtml(str(body.html));
  const fromEmail = str(body.from_email) || emailIn(str(body.from));
  const fromName = str(body.from_name) || nameIn(str(body.from));
  const blob = `${subject}\n${text}\n${str(body.from)}`;
  const source = sourceOf(blob);
  const labeled = source === "Zillow" ? readZillow(text) : source === "Realtor.com" ? readRealtor(text) : readGeneric(text);
  return {
    name: labeled.name || fromName,
    phone: labeled.phone ?? "",
    email: labeled.email || (isLeadMailbox(fromEmail) ? "" : fromEmail),
    address: labeled.address ?? "",
    notes: labeled.notes || text.slice(0, 2000),
    source,
  };
}

function sourceOf(blob: string): string {
  const lower = blob.toLowerCase();
  if (lower.includes("zillow")) return "Zillow";
  if (lower.includes("realtor.com")) return "Realtor.com";
  if (lower.includes("google ads") || lower.includes("google lead")) return "Google Ads";
  return "Email";
}

function readZillow(text: string): Partial<ParsedLeadEmail> {
  return {
    name: field(text, ["name", "contact"]),
    phone: field(text, ["phone", "phone number"]),
    email: field(text, ["email", "email address"]),
    address: field(text, ["property", "property address", "listing"]),
    notes: field(text, ["message", "comments", "question"]),
  };
}

function readRealtor(text: string): Partial<ParsedLeadEmail> {
  return {
    name: field(text, ["lead name", "name"]),
    phone: field(text, ["lead phone", "phone"]),
    email: field(text, ["lead email", "email"]),
    address: field(text, ["property address", "property", "listing"]),
    notes: field(text, ["comments", "message", "question"]),
  };
}

function readGeneric(text: string): Partial<ParsedLeadEmail> {
  return {
    name: field(text, ["name", "lead name"]),
    phone: field(text, ["phone", "lead phone"]) || phoneIn(text),
    email: field(text, ["email", "lead email"]),
    address: field(text, ["property address", "address", "property"]),
    notes: text.slice(0, 2000),
  };
}

function field(text: string, labels: string[]): string {
  for (const label of labels) {
    const match = text.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*[:\\-]\\s*(.+)`, "i"));
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return "";
}

function phoneIn(text: string): string {
  return text.match(/\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/)?.[0] ?? "";
}

function emailIn(value: string): string {
  return value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? "";
}

function nameIn(value: string): string {
  const name = value.split("<")[0]?.replace(/["']/g, "").trim();
  return name && !name.includes("@") ? name : "";
}

function isLeadMailbox(email: string): boolean {
  return /noreply|no-reply|zillow|realtor\.com|google/i.test(email);
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
