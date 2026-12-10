import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { setHcpFetch } from "../src/services/hcp/api";
import { auth, createContext } from "./helpers";

// Connector go-live (Dec 9 2026): Housecall Pro import, mocked only. Never calls a real HCP account (Fortress's included).
const KEY = "hcp_fake_key_0123456789abcdef";

test("HCP go-live: key stored encrypted and never returned; key test is GET /company only with Token auth; 429 retried; refused key explained", async () => {
  const calls: { url: string; method: string; auth: string }[] = [];
  let script: number[] = [];
  const sleeps: number[] = [];
  setHcpFetch(async (url, init) => {
    assert.ok(url.startsWith("https://api.housecallpro.com/"), `only HCP: ${url}`);
    calls.push({ url, method: init.method, auth: init.headers.Authorization ?? "" });
    const status = script.shift() ?? 200;
    return { status, ok: status < 300, json: async () => ({ id: "hcp_co_1", name: "Bayou Coatings (fake HCP)" }), text: async () => (status === 403 ? "missing permission" : "") };
  }, async (ms) => { sleeps.push(ms); });
  try {
    const ctx = createContext();
    const signup = await ctx.app.request("/public/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyName: "Bayou Import Co", ownerName: "Bo Owner", email: "bo@bayouimport.example", password: "correct horse battery", phone: "(850) 555-0144", city: "Pensacola", state: "FL", postalCode: "32503", acceptTerms: true }) });
    const owner = (await signup.json()) as { token: string; companyId: string };
    const saved = await ctx.app.request("/import/hcp/key", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ apiKey: KEY }) });
    assert.equal(saved.status, 200);
    const savedText = await saved.text();
    assert.ok(!savedText.includes(KEY) && savedText.includes("cdef"), "only the last 4 come back");
    const row = one<{ key_ciphertext: string }>(ctx.db, `SELECT key_ciphertext FROM import_credentials WHERE company_id = ?`, owner.companyId)!;
    assert.ok(!row.key_ciphertext.includes(KEY) && !row.key_ciphertext.includes("0123456789"), "stored encrypted");
    const overview = await (await ctx.app.request("/import/hcp", { headers: auth(owner.token) })).text();
    assert.ok(!overview.includes(KEY));

    script = [429, 429, 200];
    const ok = (await (await ctx.app.request("/import/hcp/key/test", { method: "POST", headers: auth(owner.token), body: "{}" })).json()) as { ok: boolean; companyName: string };
    assert.equal(ok.ok, true);
    assert.equal(ok.companyName, "Bayou Coatings (fake HCP)");
    assert.equal(calls.length, 3);
    assert.deepEqual(sleeps, [1000, 2000], "backs off on 429");
    assert.ok(calls.every((c) => c.method === "GET" && c.url === "https://api.housecallpro.com/company" && c.auth === `Token ${KEY}`));

    script = [401];
    const bad = (await (await ctx.app.request("/import/hcp/key/test", { method: "POST", headers: auth(owner.token), body: "{}" })).json()) as { ok: boolean; message: string };
    assert.equal(bad.ok, false);
    assert.match(bad.message, /MAX plan/);
    script = [403];
    const scope = (await (await ctx.app.request("/import/hcp/key/test", { method: "POST", headers: auth(owner.token), body: "{}" })).json()) as { message: string };
    assert.match(scope.message, /key scope/);
    assert.ok(!JSON.stringify(scope).includes(KEY));

    // Removing the key deletes it; testing afterwards makes no call.
    await ctx.app.request("/import/hcp/key", { method: "DELETE", headers: auth(owner.token) });
    const before = calls.length;
    const none = await ctx.app.request("/import/hcp/key/test", { method: "POST", headers: auth(owner.token), body: "{}" });
    assert.equal(none.status, 400);
    assert.equal(calls.length, before);
  } finally {
    setHcpFetch(null, (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }
});
