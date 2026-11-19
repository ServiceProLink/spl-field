import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("production office seeding adds no demo tenants or fake practice data", () => {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", "--experimental-sqlite", "-e", `
      import assert from "node:assert/strict";
      import { migrate, openDatabase } from "./src/db.ts";
      import { FORTRESS_LOGO } from "./src/fortressLogo.ts";
      import { seedFortress } from "./src/seed.ts";

      const db = openDatabase(":memory:");
      migrate(db);
      seedFortress(db, { password: "hosted-pilot-secret", mustChangePassword: true });

      const companies = db.prepare("SELECT id, name, slug, website, support_email, license_number, address1, logo_data_url, terms_text, business_hours_json FROM companies").all();
      assert.deepEqual(companies.map((row) => row.slug).sort(), ["fortress"]);
      const fortress = companies[0];
      assert.equal(fortress.website, null);
      assert.equal(fortress.support_email, null);
      assert.equal(fortress.license_number, null);
      assert.equal(fortress.address1, null);
      assert.equal(fortress.logo_data_url, FORTRESS_LOGO);
      assert.match(fortress.terms_text, /Return to use/);
      assert.match(fortress.business_hours_json, /07:00/);

      const demoLogins = db.prepare("SELECT email FROM users WHERE email LIKE '%samplecoatings.example' OR email LIKE '%demofloors.example'").all();
      assert.equal(demoLogins.length, 0);
      const dawn = db.prepare("SELECT color, permissions_json FROM users WHERE id = 'usr_dawn'").get();
      assert.equal(dawn.color, "#E91E63");
      assert.match(dawn.permissions_json, /update_company/);

      const areas = db.prepare("SELECT name FROM areas WHERE company_id = 'co_fortress' ORDER BY name").all().map((row) => row.name);
      assert.deepEqual(areas, ["Gulf Breeze", "Pensacola"]);
      const notes = db.prepare("SELECT COUNT(*) AS n FROM notification_settings WHERE company_id = 'co_fortress'").get();
      assert.ok(notes.n > 0);

      const practice = db.prepare("SELECT id FROM estimates WHERE id = 'est_pat' OR summary LIKE '%Practice estimate%'").all();
      assert.equal(practice.length, 0);
      const training = db.prepare("SELECT id FROM calendar_events WHERE name = 'Training block'").all();
      assert.equal(training.length, 0);
      const demoLeads = db.prepare("SELECT COUNT(*) AS n FROM leads").get();
      assert.equal(demoLeads.n, 0);
      const boardJobs = db.prepare("SELECT id FROM jobs WHERE id LIKE 'job_board_%'").all();
      assert.equal(boardJobs.length, 0);
      const fake = JSON.stringify(companies);
      assert.equal(fake.includes("fortressfloorcoatings.example"), false);
      assert.equal(fake.includes("FF-860"), false);
      assert.equal(fake.includes("Sample Coatings"), false);
      assert.equal(fake.includes("Demo Floors"), false);
    `],
    {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, NODE_ENV: "production", PILOT_SEED_PASSWORD: "hosted-pilot-secret" },
      encoding: "utf8",
    },
  );
  assert.equal(child.status, 0, child.stderr || child.stdout);
});
