import { isHelpKeyword, isStopKeyword, normalizePhone } from "@serviceprolink/shared";
import { id, many, one, run } from "../db";
import { normalizeGhlWebhookPayload } from "../services/ghlWebhookPayload";
import type { AppDeps } from "../services/types";

type PartyHit = { id: string; deal_id: string; company_id: string };

/**
 * Records an inbound GoHighLevel text on the matching deal party.
 * Called only after the existing webhook handler has already accepted the delivery.
 * Writes deal tables only. Never creates jobs, customers, or contractor messages.
 */
export function routeDealStewardInbound(deps: AppDeps, raw: string, extras?: { locationId?: string | null }): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  const body = normalizeGhlWebhookPayload(parsed as Record<string, unknown>, extras?.locationId);
  const type = String(body.type ?? body.event ?? "").toLowerCase();
  if (!type.includes("inbound") && !type.includes("message")) return;
  const message = body.message && typeof body.message === "object" && !Array.isArray(body.message) ? (body.message as Record<string, unknown>) : {};
  const direction = String(message.direction ?? body.direction ?? "").toLowerCase();
  if (direction === "outbound" || type.includes("outbound")) return;
  const locationId = text(body.locationId) || text(body.location_id);
  if (!locationId) return;
  const connection = one<{ company_id: string }>(deps.db, `SELECT company_id FROM ghl_connections WHERE location_id = ? AND location_id != ''`, locationId);
  if (!connection) return;
  const contactId = text(body.contactId) || text(body.contact_id) || text(message.contactId) || "";
  const phone = normalizePhone(text(message.phone) || text(message.from) || text(body.phone) || text(body.from));
  const textBody = text(message.body) || text(message.text) || text(body.body) || text(body.message) || text(body.text);
  const providerId = text(message.id) || text(message.messageId) || text(body.messageId) || null;
  let parties: PartyHit[] = [];
  if (contactId) {
    parties = many<PartyHit>(deps.db, `SELECT id, deal_id, company_id FROM deal_parties WHERE company_id = ? AND ghl_contact_id = ?`, connection.company_id, contactId);
  }
  if (parties.length === 0 && phone) {
    parties = many<PartyHit>(deps.db, `SELECT id, deal_id, company_id FROM deal_parties WHERE company_id = ? AND phone = ?`, connection.company_id, phone);
  }
  if (parties.length === 0) return;
  const now = deps.now().toISOString();
  const stop = isStopKeyword(textBody) || body.dnd === true;
  for (const party of parties) {
    if (stop) {
      run(
        deps.db,
        `UPDATE deal_parties SET sms_consent_status = 'opted_out', sms_opted_out_at = ? WHERE id = ? AND company_id = ?`,
        now,
        party.id,
        party.company_id,
      );
      run(
        deps.db,
        `INSERT INTO deal_audit (id, company_id, deal_id, actor_id, action, detail_json, created_at) VALUES (?, ?, ?, NULL, 'sms.stop', ?, ?)`,
        id("daud"),
        party.company_id,
        party.deal_id,
        JSON.stringify({ partyId: party.id, providerId }),
        now,
      );
    }
    if (!textBody) continue;
    if (providerId && one(deps.db, `SELECT id FROM deal_messages WHERE company_id = ? AND party_id = ? AND provider_message_id = ?`, party.company_id, party.id, providerId)) {
      continue;
    }
    run(
      deps.db,
      `INSERT INTO deal_messages (
        id, company_id, deal_id, party_id, channel, direction, body, status, automated, ai_draft, provider_message_id, created_at
      ) VALUES (?, ?, ?, ?, 'sms', 'inbound', ?, 'received', 0, 0, ?, ?)`,
      id("dmsg"),
      party.company_id,
      party.deal_id,
      party.id,
      textBody,
      providerId,
      now,
    );
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
