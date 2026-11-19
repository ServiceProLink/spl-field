import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("production seeding requires PILOT_SEED_PASSWORD", () => {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", "--experimental-sqlite", "-e", `
      import { LOCAL_DEMO_PASSWORD, resolveSeedPassword } from "./src/seed.ts";
      import assert from "node:assert/strict";
      delete process.env.PILOT_SEED_PASSWORD;
      assert.throws(() => resolveSeedPassword(), /PILOT_SEED_PASSWORD/);
      process.env.PILOT_SEED_PASSWORD = "hosted-pilot-secret";
      const hosted = resolveSeedPassword();
      assert.equal(hosted.password, "hosted-pilot-secret");
      assert.equal(hosted.mustChangePassword, true);
      assert.notEqual(hosted.password, LOCAL_DEMO_PASSWORD);
    `],
    {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, NODE_ENV: "production" },
      encoding: "utf8",
    },
  );
  assert.equal(child.status, 0, child.stderr || child.stdout);
});
