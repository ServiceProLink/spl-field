/**
 * Housecall Pro -> ServiceProLink Field importer, command line.
 *
 *   npm run hcp:import -w @serviceprolink/api -- --company co_fortress --csv customers.csv jobs.csv report.csv --dry-run
 *   npm run hcp:import -w @serviceprolink/api -- --company co_fortress --api --dry-run      (key: HCP_API_KEY env or the key saved in the app)
 *   npm run hcp:import -w @serviceprolink/api -- --company co_fortress --rollback imp_xxx
 *   npm run hcp:import -w @serviceprolink/api -- --company co_fortress --batches
 *
 * Uses DATABASE_PATH (same as the API). Housecall Pro is only read (GET). The key is never printed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { migrate, one, openDatabase } from "./db";
import { decryptSecret } from "./services/ghlConnect";
import { readHcpApi } from "./services/hcp/api";
import { readHcpCsv } from "./services/hcp/csv";
import { listImportBatches, rollbackHcpBatch, runHcpImport, type ImportReport } from "./services/hcp/importer";

function args(argv: string[]) {
  const out: { company?: string; csv: string[]; api: boolean; dryRun: boolean; rollback?: string; batches: boolean; json: boolean; tech: Record<string, string>; includeCanceled: boolean } = {
    csv: [],
    api: false,
    dryRun: false,
    batches: false,
    json: false,
    tech: {},
    includeCanceled: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--company") out.company = argv[++i];
    else if (arg === "--csv") while (argv[i + 1] && !argv[i + 1].startsWith("--")) out.csv.push(argv[++i]);
    else if (arg === "--api") out.api = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--rollback") out.rollback = argv[++i];
    else if (arg === "--batches") out.batches = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--include-canceled") out.includeCanceled = true;
    else if (arg === "--tech") {
      const [name, userId] = (argv[++i] ?? "").split("=");
      if (name && userId) out.tech[name] = userId;
    } else throw new Error(`Unknown option ${arg}`);
  }
  return out;
}

function print(report: ImportReport) {
  const c = report.counts;
  console.log(`${report.dryRun ? "DRY RUN (nothing saved)" : `Imported as batch ${report.batchId}`} into ${report.companyId} from ${report.source.toUpperCase()}`);
  for (const file of report.files) console.log(`  file: ${file.name} -> ${file.kind} (${file.rows} rows)`);
  console.log(`  customers: ${c.customers.create} new, ${c.customers.update} updated, ${c.customers.matchedExisting} matched existing, ${c.customers.duplicatesInFile} duplicates merged, ${c.customers.createdFromRecords} created from jobs/estimates/invoices`);
  console.log(`  jobs: ${c.jobs.create} new, ${c.jobs.update} updated, ${c.jobs.canceled} canceled skipped, ${c.jobs.deleted} deleted skipped`);
  console.log(`  estimates: ${c.estimates.create} new, ${c.estimates.update} updated`);
  console.log(`  invoices: ${c.invoices.create} new, ${c.invoices.update} updated; payments ${c.payments}; notes ${c.notes}; new lead sources ${c.leadSources}`);
  console.log(`  money: invoiced $${report.totals.invoiced.toFixed(2)}, paid $${report.totals.paid.toFixed(2)}, open $${report.totals.open.toFixed(2)}`);
  console.log(`  techs matched: ${report.techs.matched.map((t) => `${t.hcp} -> ${t.user} (${t.by})`).join("; ") || "none"}`);
  console.log(`  techs NOT matched: ${report.techs.unmatched.map((t) => `${t.hcp} (${t.records})`).join("; ") || "none"}`);
  for (const status of report.statuses) console.log(`  status ${status.kind}: "${status.hcp}" -> ${status.app} x${status.count}`);
  for (const [kind, columns] of Object.entries(report.unmapped)) if (columns?.length) console.log(`  unmapped ${kind} columns: ${columns.join(", ")}`);
  console.log(`  attachments: ${report.attachments.note}`);
  for (const warning of report.warnings) console.log(`  warning: ${warning}`);
  for (const error of report.errors) console.log(`  ERROR ${error.entity} ${error.ref}: ${error.message}`);
}

async function main() {
  const opts = args(process.argv.slice(2));
  if (!opts.company) throw new Error("--company <company_id> is required.");
  const db = openDatabase(process.env.DATABASE_PATH || path.join(process.cwd(), "data", "serviceprolink.sqlite"));
  migrate(db);
  const company = one<{ id: string; timezone: string | null }>(db, `SELECT id, timezone FROM companies WHERE id = ?`, opts.company);
  if (!company) throw new Error(`No company ${opts.company}.`);
  if (opts.batches) {
    console.log(JSON.stringify(listImportBatches(db, company.id), null, 2));
    return;
  }
  if (opts.rollback) {
    console.log(JSON.stringify(rollbackHcpBatch(db, company.id, opts.rollback, new Date()), null, 2));
    return;
  }
  let dataset;
  if (opts.api) {
    const stored = one<{ key_ciphertext: string }>(db, `SELECT key_ciphertext FROM import_credentials WHERE company_id = ? AND provider = 'hcp'`, company.id);
    const key = process.env.HCP_API_KEY?.trim() || (stored ? decryptSecret(stored.key_ciphertext) : "");
    if (!key) throw new Error("Set HCP_API_KEY or save a key on the Import page first.");
    dataset = await readHcpApi(key);
  } else {
    if (!opts.csv.length) throw new Error("Give --csv <files...> or --api.");
    dataset = readHcpCsv(opts.csv.map((file) => ({ name: path.basename(file), text: readFileSync(file, "utf8") })), company.timezone || "America/Chicago");
  }
  const report = runHcpImport(db, { companyId: company.id, dataset, dryRun: opts.dryRun, actorId: null, now: new Date(), techMap: opts.tech, includeCanceled: opts.includeCanceled });
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else print(report);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
