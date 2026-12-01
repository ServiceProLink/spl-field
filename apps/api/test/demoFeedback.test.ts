import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { auth, createContext, login } from "./helpers";
import { DAWN_EMAIL } from "../src/seed";

test("demo feedback: off outside the demo; in the demo anyone can send, only the key can read/export/delete", async () => {
  const saved = { DEMO_MODE: process.env.DEMO_MODE, DEMO_FEEDBACK_KEY: process.env.DEMO_FEEDBACK_KEY, DEMO_FEEDBACK_DB: process.env.DEMO_FEEDBACK_DB };
  try {
    delete process.env.DEMO_MODE;
    const live = createContext();
    const offLive = await live.app.request("/demo-feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "hello there" }) });
    assert.notEqual(offLive.status, 201, "not available outside the demo");

    process.env.DEMO_MODE = "1";
    process.env.DEMO_FEEDBACK_KEY = "k".repeat(32);
    process.env.DEMO_FEEDBACK_DB = path.join(mkdtempSync(path.join(tmpdir(), "spl-fb-")), "fb.sqlite");
    const { app } = createContext();
    const json = { "content-type": "application/json" };
    assert.equal((await app.request("/demo-feedback", { method: "POST", headers: json, body: JSON.stringify({ message: " " }) })).status, 400);
    const anon = await app.request("/demo-feedback", { method: "POST", headers: json, body: JSON.stringify({ message: "=Make the buttons bigger, please", screen: "/jobs", name: "Tess Tester", contact: "tess@example.com" }) });
    assert.equal(anon.status, 201);
    const owner = await login(app, DAWN_EMAIL);
    const signed = await app.request("/demo-feedback", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ message: "Second, from a signed-in user", screen: "/estimates" }) });
    assert.equal(signed.status, 201);

    assert.equal((await app.request("/demo-feedback")).status, 403);
    assert.equal((await app.request("/demo-feedback", { headers: auth(owner.token) })).status, 403, "the demo owner alone can't read testers' contact details");
    assert.equal((await app.request("/demo-feedback", { headers: { "x-feedback-key": "wrong" } })).status, 403);
    const list = (await (await app.request("/demo-feedback", { headers: { "x-feedback-key": "k".repeat(32) } })).json()) as { items: { id: string; message: string; name: string | null; contact: string | null; signedInAs: string | null; screen: string | null }[] };
    assert.equal(list.items.length, 2);
    const first = list.items.find((item) => item.screen === "/jobs")!;
    assert.equal(first.name, "Tess Tester");
    assert.equal(first.contact, "tess@example.com");
    assert.ok(list.items.find((item) => item.screen === "/estimates")!.signedInAs);

    const csv = await app.request("/demo-feedback.csv", { headers: { "x-feedback-key": "k".repeat(32) } });
    assert.equal(csv.status, 200);
    const text = await csv.text();
    assert.match(text, /^Date \(UTC\),Feedback,Screen,Name,Phone or email/);
    assert.match(text, /'=Make the buttons bigger/, "formula-looking cells are neutralised");

    const del = await app.request(`/demo-feedback/${first.id}`, { method: "DELETE", headers: { "x-feedback-key": "k".repeat(32) } });
    assert.deepEqual(await del.json(), { deleted: 1 });
    assert.equal((await app.request(`/demo-feedback/${first.id}`, { method: "DELETE" })).status, 403);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
