import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { setPushTestTransport } from "../src/services/push";
import { auth, createContext, login } from "./helpers";

// Connector go-live (Dec 9 2026): Expo push (Android FCM v1 through Expo) against a fake Expo service. Nothing leaves the box.
const ADAM = "lukekeenum@gmail.com";
const A = "ExponentPushToken[androidPhoneAAAA1111]";
const B = "ExponentPushToken[oldPhoneBBBBB2222]";
type Sent = { url: string; headers: Record<string, string>; body: { to: string; title: string; data: Record<string, string> }[] };

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { await fn(); } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

test("push go-live: demo sends only with the demo-internal switch; Expo tickets decide sent/failed; dead tokens are removed; access token header", async () => {
  const sent: Sent[] = [];
  let reply: () => Response = () => Response.json({ data: [] });
  setPushTestTransport(async (url, init) => {
    assert.equal(url, "https://exp.host/--/api/v2/push/send");
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return reply();
  });
  try {
    const ctx = createContext();
    const adam = await login(ctx.app, ADAM);
    const push = async () => {
      const r = await ctx.app.request("/push/test", { method: "POST", headers: auth(adam.token) });
      const j = (await r.json()) as { status: string; message: string; devices: number };
      if (r.status !== 200) console.log("push/test", r.status, JSON.stringify(j));
      return j;
    };
    for (const token of [A, B]) assert.equal((await ctx.app.request("/push/register", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ token, platform: "android" }) })).status, 200);

    await withEnv({ PUSH_MODE: undefined, DEMO_MODE: undefined, PUSH_DEMO_INTERNAL: undefined }, async () => {
      assert.equal((await push()).status, "logged", "no PUSH_MODE: nothing leaves the server");
    });
    await withEnv({ PUSH_MODE: "expo", DEMO_MODE: "1", PUSH_DEMO_INTERNAL: undefined }, async () => {
      assert.equal((await push()).status, "logged", "demo without the internal switch never sends");
    });
    assert.equal(sent.length, 0);

    await withEnv({ PUSH_MODE: "expo", DEMO_MODE: "1", PUSH_DEMO_INTERNAL: "1", EXPO_PUSH_ACCESS_TOKEN: undefined }, async () => {
      // One phone fine, the other uninstalled the app.
      reply = () => Response.json({ data: [{ status: "ok", id: "t1" }, { status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } }] });
      const r = await push();
      assert.equal(r.status, "sent");
      assert.equal(sent.length, 1);
      assert.deepEqual(sent[0]!.body.map((m) => m.to).sort(), [A, B].sort(), "only this user's own phones");
      assert.equal(sent[0]!.body[0]!.data.kind, "test");
      assert.equal(sent[0]!.headers.authorization, undefined);
      const left = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM push_tokens WHERE user_id = ?`, adam.user.id)!.n;
      assert.equal(left, 1, "the DeviceNotRegistered token is dropped");
      assert.equal(one<{ token: string }>(ctx.db, `SELECT token FROM push_tokens WHERE user_id = ?`, adam.user.id)!.token, sent[0]!.body[0]!.to === B ? B : A);
    });

    await withEnv({ PUSH_MODE: "expo", DEMO_MODE: undefined, PUSH_DEMO_INTERNAL: undefined, EXPO_PUSH_ACCESS_TOKEN: "expo-push-fake-token" }, async () => {
      // FCM credentials not uploaded to Expo: HTTP 200 but every ticket refused. Before Dec 9 this showed "Test alert sent".
      reply = () => Response.json({ data: [{ status: "error", message: "Unable to retrieve the FCM server key", details: { error: "InvalidCredentials" } }] });
      const r = await push();
      assert.equal(r.status, "failed");
      assert.match(r.message, /InvalidCredentials/);
      assert.equal(sent.at(-1)!.headers.authorization, "Bearer expo-push-fake-token");
      reply = () => new Response("oops", { status: 503 });
      const down = await push();
      assert.equal(down.status, "failed");
      assert.match(down.message, /Expo 503/);
      assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM push_tokens WHERE user_id = ?`, adam.user.id)!.n, 1, "server errors never delete tokens");
    });
  } finally {
    setPushTestTransport(null);
  }
});
