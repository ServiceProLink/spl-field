/** HCP import: who may run it, which company it targets, the encrypted API key, and the request glue. */
import { many, one, run, type DB } from "../../db";
import { ApiError } from "../errors";
import { decryptSecret, encryptSecret } from "../ghlConnect";
import { isPlatformAdmin } from "../platform";
import type { SessionUser } from "../types";
import { readHcpApi, testHcpKey } from "./api";
import { applyMapping, inspectCsv, readHcpCsv, type CsvFile } from "./csv";
import { listImportBatches, rollbackHcpBatch, runHcpImport } from "./importer";
import type { HcpDataset, HcpKind } from "./types";

const MAX_CSV_BYTES = 25 * 1024 * 1024;
const KINDS: HcpKind[] = ["customers", "jobs", "estimates", "invoices"];

/** Owners import into their own company; platform admins may pick any company (e.g. Fortress). */
export function importTarget(db: DB, user: SessionUser, requested: unknown): { companyId: string; companyName: string; timeZone: string } {
  const admin = isPlatformAdmin(db, user.id);
  if (user.role !== "owner" && !admin) throw new ApiError(403, "FORBIDDEN", "Only an owner or a ServiceProLink admin can import data.");
  const companyId = typeof requested === "string" && requested && admin ? requested : user.companyId;
  if (companyId !== user.companyId && !admin) throw new ApiError(403, "FORBIDDEN", "You can only import into your own company.");
  const company = one<{ id: string; name: string; timezone: string | null }>(db, `SELECT id, name, timezone FROM companies WHERE id = ? AND status != 'closed'`, companyId);
  if (!company) throw new ApiError(404, "NOT_FOUND", "That company isn't available.");
  return { companyId: company.id, companyName: company.name, timeZone: company.timezone || "America/Chicago" };
}

export function importOverview(db: DB, user: SessionUser, requested: unknown) {
  const target = importTarget(db, user, requested);
  const key = one<{ key_hint: string; created_at: string; last_test_at: string | null; last_test_result: string | null }>(
    db,
    `SELECT key_hint, created_at, last_test_at, last_test_result FROM import_credentials WHERE company_id = ? AND provider = 'hcp'`,
    target.companyId,
  );
  const admin = isPlatformAdmin(db, user.id);
  return {
    target,
    companies: admin ? many<{ id: string; name: string }>(db, `SELECT id, name FROM companies WHERE status != 'closed' ORDER BY name`) : [{ id: target.companyId, name: target.companyName }],
    apiKey: key ? { saved: true, hint: key.key_hint, savedAt: key.created_at, lastTestAt: key.last_test_at, lastTestResult: key.last_test_result } : { saved: false },
    users: many<{ id: string; name: string; role: string }>(db, `SELECT id, name, role FROM users WHERE company_id = ? AND active = 1 AND deleted_at IS NULL ORDER BY name`, target.companyId),
    batches: listImportBatches(db, target.companyId),
  };
}

export function saveHcpKey(db: DB, user: SessionUser, body: Record<string, unknown>, now: Date) {
  const target = importTarget(db, user, body.companyId);
  const key = String(body.apiKey ?? "").trim();
  if (key.length < 12 || /\s/.test(key)) throw new ApiError(400, "BAD_KEY", "Paste the full Housecall Pro API key.");
  run(
    db,
    `INSERT INTO import_credentials (company_id, provider, key_ciphertext, key_hint, created_by, created_at) VALUES (?, 'hcp', ?, ?, ?, ?)
     ON CONFLICT(company_id, provider) DO UPDATE SET key_ciphertext = excluded.key_ciphertext, key_hint = excluded.key_hint, created_by = excluded.created_by, created_at = excluded.created_at, last_test_at = NULL, last_test_result = NULL`,
    target.companyId,
    encryptSecret(key),
    `••••${key.slice(-4)}`,
    user.id,
    now.toISOString(),
  );
  apiCache.delete(target.companyId);
  return importOverview(db, user, target.companyId);
}

export function deleteHcpKey(db: DB, user: SessionUser, requested: unknown) {
  const target = importTarget(db, user, requested);
  run(db, `DELETE FROM import_credentials WHERE company_id = ? AND provider = 'hcp'`, target.companyId);
  apiCache.delete(target.companyId);
  return importOverview(db, user, target.companyId);
}

function storedKey(db: DB, companyId: string): string {
  const row = one<{ key_ciphertext: string }>(db, `SELECT key_ciphertext FROM import_credentials WHERE company_id = ? AND provider = 'hcp'`, companyId);
  if (!row) throw new ApiError(400, "NO_KEY", "Save a Housecall Pro API key first, or upload CSV exports.");
  return decryptSecret(row.key_ciphertext);
}

export async function testStoredHcpKey(db: DB, user: SessionUser, requested: unknown, now: Date) {
  const target = importTarget(db, user, requested);
  const result = await testHcpKey(storedKey(db, target.companyId));
  run(db, `UPDATE import_credentials SET last_test_at = ?, last_test_result = ? WHERE company_id = ? AND provider = 'hcp'`, now.toISOString(), result.message, target.companyId);
  return { ...result, overview: importOverview(db, user, target.companyId) };
}

/** API pulls are cached per company for 30 minutes so preview and import use the same snapshot. */
const apiCache = new Map<string, { at: number; data: HcpDataset }>();

async function dataset(db: DB, companyId: string, timeZone: string, body: Record<string, unknown>): Promise<HcpDataset> {
  if (body.source === "api") {
    const cached = apiCache.get(companyId);
    if (cached && Date.now() - cached.at < 30 * 60 * 1000 && body.refresh !== true) return structuredClone(cached.data);
    const data = await readHcpApi(storedKey(db, companyId));
    apiCache.set(companyId, { at: Date.now(), data });
    return structuredClone(data);
  }
  const files = Array.isArray(body.files) ? (body.files as Record<string, unknown>[]) : [];
  if (!files.length) throw new ApiError(400, "NO_FILES", "Add at least one CSV file.");
  if (body.source === "generic") {
    // Any other tool: each file has a type and the user's column mapping.
    const label = `${String(body.sourceName ?? "").trim().slice(0, 40) || "CSV"} (CSV)`;
    let total = 0;
    const mapped: CsvFile[] = files.map((file) => {
      const kind = file.kind as HcpKind;
      if (!KINDS.includes(kind)) throw new ApiError(400, "NO_KIND", `Pick what ${String(file.name ?? "the file")} holds: customers, jobs, estimates or invoices.`);
      const text = String(file.text ?? "");
      total += text.length;
      const mapping = file.mapping && typeof file.mapping === "object" ? (file.mapping as Record<string, string | null>) : {};
      return { name: String(file.name ?? "file.csv").slice(0, 120), text: applyMapping(text, kind, mapping), kind, invoiceRowsAreJobs: false };
    });
    if (total > MAX_CSV_BYTES) throw new ApiError(413, "TOO_LARGE", "Those files are over 25 MB. Use the CLI importer for very large books.");
    return readHcpCsv(mapped, timeZone, "csv", label);
  }
  let bytes = 0;
  const csv: CsvFile[] = files.map((file) => {
    const text = String(file.text ?? "");
    bytes += text.length;
    const kind = KINDS.includes(file.kind as HcpKind) ? (file.kind as HcpKind) : null;
    return { name: String(file.name ?? "file.csv").slice(0, 120), text, kind };
  });
  if (bytes > MAX_CSV_BYTES) throw new ApiError(413, "TOO_LARGE", "Those files are over 25 MB. Use the CLI importer for very large books.");
  return readHcpCsv(csv, timeZone);
}

function techMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, userId]) => typeof userId === "string" && userId).map(([name, userId]) => [name, String(userId)]));
}

export async function previewOrImport(db: DB, user: SessionUser, body: Record<string, unknown>, now: Date, dryRun: boolean) {
  const target = importTarget(db, user, body.companyId);
  const data = await dataset(db, target.companyId, target.timeZone, body);
  const report = runHcpImport(db, { companyId: target.companyId, dataset: data, dryRun, actorId: user.id, now, techMap: techMap(body.techMap), includeCanceled: body.includeCanceled === true });
  return { target, report, batches: listImportBatches(db, target.companyId) };
}

export function rollbackImport(db: DB, user: SessionUser, batchId: string, requested: unknown, now: Date) {
  const target = importTarget(db, user, requested);
  const result = rollbackHcpBatch(db, target.companyId, batchId, now);
  if (!result.ok) throw new ApiError(400, "ROLLBACK_FAILED", result.message);
  return { ...result, batches: listImportBatches(db, target.companyId) };
}

/** Column-mapping screen: headers, a 3-row sample, the detected type and suggested mappings for every type. */
export function inspectImportCsv(db: DB, user: SessionUser, body: Record<string, unknown>) {
  importTarget(db, user, body.companyId);
  const text = String(body.text ?? "");
  if (text.length > MAX_CSV_BYTES) throw new ApiError(413, "TOO_LARGE", "That file is over 25 MB.");
  return inspectCsv(text);
}
