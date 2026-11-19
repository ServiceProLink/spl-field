import { mkdirSync } from "node:fs";
import path from "node:path";
import { migrate, one, openDatabase } from "./db";
import { createGhlClient } from "./ghl/factory";
import { IDS, seedFortress } from "./seed";
import { resolveCompanyGhl } from "./services/ghlResolve";

const databasePath = process.env.DATABASE_PATH || path.join(process.cwd(), "data", "serviceprolink.sqlite");
const uploadDir = process.env.UPLOAD_DIR || path.join(process.cwd(), "data", "uploads");
mkdirSync(path.dirname(databasePath), { recursive: true });
mkdirSync(uploadDir, { recursive: true });
const db = openDatabase(databasePath);
migrate(db);
if (!one(db, `SELECT id FROM companies LIMIT 1`)) seedFortress(db);

const result = await resolveCompanyGhl(
  {
    db,
    ghl: createGhlClient(),
    now: () => new Date(),
    uploadDir,
    authSecret: process.env.AUTH_SECRET || "dev-auth-secret-change-me",
    publicApiUrl: process.env.PUBLIC_API_URL || "http://127.0.0.1:4310",
  },
  IDS.company,
);

console.log(JSON.stringify({ mode: process.env.GHL_MODE || "mock", ...result }, null, 2));
