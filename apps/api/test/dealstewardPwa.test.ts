import assert from "node:assert/strict";
import test from "node:test";
import * as webpush from "web-push";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { resetPublicRateLimitForTests } from "../src/dealsteward/sellerModules/shared";
import { tx } from "../src/db";
import {
  flushSellerLeadPushes,
  inQuietHours,
  notifySellerLeadCreated,
  setPushSenderForTests,
  type PushPayload,
  type PushTarget,
} from "../src/dealsteward/pwa";
import { auth, createContext } from "./helpers";
import { id } from "../src/db";
import { hashPassword } from "../src/password";
import { defaultPermissions } from "../src/services/office";

type Sent = { target: PushTarget; payload: PushPayload; inTransaction: boolean };

const ENV_KEYS = [
  "DEALSTEWARD_PWA",
  "DEALSTEWARD_VAPID_PUBLIC_KEY",
  "DEALSTEWARD_VAPID_PRIVATE_KEY",
  "DEALSTEWARD_VAPID_SUBJECT",
  "DEALSTEWARD_SELLER_READINESS",
  "DEALSTEWARD_MILITARY_MOVE",
  "DEALSTEWARD_SELLER_MODULES",
  "DEALSTEWARD_PUSH_ALLOW_TEST_HOSTS",
] as const;

async function setup(options: { pwa?: boolean; vapid?: boolean } = {}) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  if (options.pwa === false) delete process.env.DEALSTEWARD_PWA;
  else process.env.DEALSTEWARD_PWA = "1";
  process.env.DEALSTEWARD_SELLER_READINESS = "1";
  process.env.DEALSTEWARD_MILITARY_MOVE = "1";
  process.env.DEALSTEWARD_SELLER_MODULES = "1";
  if (options.vapid === false) {
    delete process.env.DEALSTEWARD_VAPID_PUBLIC_KEY;
    delete process.env.DEALSTEWARD_VAPID_PRIVATE_KEY;
  } else {
    // Dev-only keys generated for this test run. Never committed.
    const keys = webpush.generateVAPIDKeys();
    process.env.DEALSTEWARD_VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.DEALSTEWARD_VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.DEALSTEWARD_VAPID_SUBJECT = "mailto:admin@serviceprolink.io";
  }
  process.env.DEALSTEWARD_PUSH_ALLOW_TEST_HOSTS = "1";
  resetPublicRateLimitForTests();
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const addAgent = async (email: string, name: string) => {
    const office = ctx.db.prepare("SELECT default_office_id AS id FROM companies WHERE id = ?").get(companyId) as { id: string } | undefined;
    ctx.db.prepare(`INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
      VALUES (?, ?, ?, ?, ?, NULL, 'crew_lead', ?, 1, 0, 'Test agent', ?, ?)`).run(id("usr"), companyId, office?.id ?? null, name, email, hashPassword("broker long password"), new Date().toISOString(), JSON.stringify(defaultPermissions("crew_lead")));
    const response = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "broker long password" }) });
    return ((await response.json()) as { token: string }).token;
  };
  const session = async (_persona: string) => {
    const opened = await ctx.app.request("/dealsteward/demo/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ persona: _persona }),
    });
    return ((await opened.json()) as { token: string }).token;
  };
  // A real (non-demo) brokerage, because the demo brokerage stores public leads as "Demo visitor" with no phone.
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      companyName: "Harbor Realty",
      ownerName: "Maya Owner",
      email: "owner@harbor.example",
      password: "broker long password",
      phone: "(904) 555-0199",
      city: "Pensacola",
      state: "FL",
      postalCode: "32501",
      timezone: "America/Chicago",
      acceptTerms: true,
    }),
  });
  const signed = (await signup.json()) as { token: string; companyId: string };
  assert.equal(signup.status, 201, JSON.stringify(signed));
  const token = signed.token;
  const companyId = signed.companyId;
  const sent: Sent[] = [];
  setPushSenderForTests(async (target, payload) => {
    sent.push({ target, payload, inTransaction: ctx.db.isTransaction });
    return { statusCode: 201 };
  });
  const headers = { ...auth(token), "content-type": "application/json" };
  const call = (method: string, path: string, body?: unknown, h: Record<string, string> = headers) =>
    ctx.app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return {
    ctx,
    token,
    headers,
    sent,
    call,
    session,
    addAgent,
    companyId,
    async cleanup() {
      await flushSellerLeadPushes();
      setPushSenderForTests(null);
      for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      ctx.db.close();
    },
  };
}

const SUB = {
  endpoint: "https://push.example.test/send/abc123",
  keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" },
};

async function subscribe(call: (m: string, p: string, b?: unknown, h?: Record<string, string>) => Promise<Response> | Response, headers?: Record<string, string>) {
  const res = await call("POST", "/dealsteward/pwa/push/subscribe", { subscription: SUB }, headers);
  assert.equal(res.status, 201, await res.clone().text());
}

async function readinessLead(s: Awaited<ReturnType<typeof setup>>, name: string, phone: string, extra: Record<string, unknown> = {}) {
  const link = (await (await s.call("GET", "/dealsteward/seller-readiness/link")).json()) as { link: { code: string } };
  await s.call("PATCH", "/dealsteward/seller-readiness/link", { enabled: true });
  const res = await s.ctx.app.request(`/dealsteward/seller-readiness/public/${link.link.code}/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      propertyAddress: `${Math.floor(Math.random() * 9000) + 100} Palafox Place, Pensacola, FL 32502`,
      propertyType: "condo",
      county: "Escambia",
      floodZone: "a_ae",
      roofAge: "15_plus",
      name,
      phone,
      ...extra,
    }),
  });
  assert.equal(res.status, 201, await res.clone().text());
  await flushSellerLeadPushes();
  return (await res.json()) as { submissionId: string };
}

test("PWA flag off: every installable-app route is 404, status says off, and no lead alert is queued", async () => {
  const s = await setup({ pwa: false });
  try {
    const status = (await (await s.call("GET", "/dealsteward/pwa/status")).json()) as { enabled: boolean };
    assert.equal(status.enabled, false);
    for (const [m, p] of [["GET", "/dealsteward/pwa/push/settings"], ["POST", "/dealsteward/pwa/push/subscribe"], ["POST", "/dealsteward/pwa/push/unsubscribe"], ["GET", "/dealsteward/pwa/leads"]] as const) {
      assert.equal((await s.call(m, p, m === "GET" ? undefined : {})).status, 404, p);
    }
    await readinessLead(s, "Flag Off", "8505550101");
    assert.equal(s.sent.length, 0);
    assert.equal((s.ctx.db.prepare("SELECT COUNT(*) AS n FROM dealsteward_push_deliveries").get() as { n: number }).n, 0);
    const health = await s.ctx.app.request("/health");
    assert.equal(health.status, 200);
  } finally {
    await s.cleanup();
  }
});

test("Push tables are additive and SPL Field routes still answer", async () => {
  const s = await setup();
  try {
    const tables = (s.ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'dealsteward_push_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    assert.deepEqual(tables, ["dealsteward_push_deliveries", "dealsteward_push_lead_contacts", "dealsteward_push_settings", "dealsteward_push_subscriptions"]);
    assert.equal((await s.ctx.app.request("/health")).status, 200);
  } finally {
    await s.cleanup();
  }
});

test("Subscribe, settings, quiet hours validation, and unsubscribe", async () => {
  const s = await setup();
  try {
    const before = (await (await s.call("GET", "/dealsteward/pwa/push/settings")).json()) as { settings: { enabled: boolean; quietStart: string }; devices: number; pushConfigured: boolean; vapidPublicKey: string };
    assert.equal(before.settings.enabled, true);
    assert.equal(before.settings.quietStart, "21:00");
    assert.equal(before.devices, 0);
    assert.equal(before.pushConfigured, true);
    assert.equal(before.vapidPublicKey, process.env.DEALSTEWARD_VAPID_PUBLIC_KEY);
    assert.equal(JSON.stringify(before).includes(process.env.DEALSTEWARD_VAPID_PRIVATE_KEY!), false, "private key never leaves the server");

    await subscribe(s.call);
    await subscribe(s.call); // same endpoint again is an upsert, not a duplicate
    assert.equal((s.ctx.db.prepare("SELECT COUNT(*) AS n FROM dealsteward_push_subscriptions").get() as { n: number }).n, 1);

    assert.equal((await s.call("POST", "/dealsteward/pwa/push/subscribe", { subscription: { endpoint: "http://insecure.test/x", keys: SUB.keys } })).status, 400);
    assert.equal((await s.call("POST", "/dealsteward/pwa/push/subscribe", { subscription: { endpoint: SUB.endpoint } })).status, 400);

    const saved = await s.call("PUT", "/dealsteward/pwa/push/settings", { enabled: false, quietHoursEnabled: true, quietStart: "22:30", quietEnd: "06:15" });
    assert.equal(saved.status, 200);
    const savedJson = (await saved.json()) as { settings: { enabled: boolean; quietHoursEnabled: boolean; quietStart: string; quietEnd: string } };
    assert.deepEqual([savedJson.settings.enabled, savedJson.settings.quietHoursEnabled, savedJson.settings.quietStart, savedJson.settings.quietEnd], [false, true, "22:30", "06:15"]);
    assert.equal((await s.call("PUT", "/dealsteward/pwa/push/settings", { quietStart: "25:00" })).status, 400);
    assert.equal((await s.call("PUT", "/dealsteward/pwa/push/settings", { enabled: "yes" })).status, 400);
    assert.equal((await s.call("PUT", "/dealsteward/pwa/push/settings", { quietStart: "08:00", quietEnd: "08:00" })).status, 400);

    const off = (await (await s.call("POST", "/dealsteward/pwa/push/unsubscribe", { endpoint: SUB.endpoint })).json()) as { devices: number };
    assert.equal(off.devices, 0);
  } finally {
    await s.cleanup();
  }
});

test("Quiet hours math handles windows that cross midnight", () => {
  assert.equal(inQuietHours(22 * 60, "21:00", "07:00"), true);
  assert.equal(inQuietHours(3 * 60, "21:00", "07:00"), true);
  assert.equal(inQuietHours(7 * 60, "21:00", "07:00"), false);
  assert.equal(inQuietHours(12 * 60, "21:00", "07:00"), false);
  assert.equal(inQuietHours(13 * 60, "12:00", "14:00"), true);
  assert.equal(inQuietHours(14 * 60, "12:00", "14:00"), false);
});

test("Seller Readiness lead sends a push after the save commits, with name, tool, and deep link; repeats do not", async () => {
  const s = await setup();
  try {
    await subscribe(s.call);
    await readinessLead(s, "Pat Seller", "8505550142");
    assert.equal(s.sent.length, 1);
    const [{ payload, target, inTransaction }] = s.sent;
    assert.equal(inTransaction, false, "push must not be sent inside the save transaction");
    assert.equal(target.endpoint, SUB.endpoint);
    assert.equal(payload.title, "New seller lead: Pat Seller");
    assert.match(payload.body, /Seller Readiness Report/);
    const deal = s.ctx.db.prepare("SELECT id FROM deals WHERE lead_source = 'Seller Readiness Report' ORDER BY created_at DESC LIMIT 1").get() as { id: string };
    assert.equal(payload.url, `/m/leads/${deal.id}`);

    // Same contact and address again within 24 hours reuses the lead: no second alert.
    const link = (await (await s.call("GET", "/dealsteward/seller-readiness/link")).json()) as { link: { code: string } };
    const row = s.ctx.db.prepare("SELECT property_address FROM dealsteward_seller_readiness_submissions WHERE deal_id = ? LIMIT 1").get(deal.id) as { property_address: string };
    const again = await s.ctx.app.request(`/dealsteward/seller-readiness/public/${link.link.code}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyAddress: row.property_address, propertyType: "condo", name: "Pat Seller", phone: "8505550142" }),
    });
    assert.equal(again.status, 201);
    await flushSellerLeadPushes();
    assert.equal(s.sent.length, 1);
  } finally {
    await s.cleanup();
  }
});

test("Military Move Planner lead sends a push", async () => {
  const s = await setup();
  try {
    await subscribe(s.call);
    const link = (await (await s.call("GET", "/dealsteward/military-move/link")).json()) as { link: { code: string } };
    await s.call("PATCH", "/dealsteward/military-move/link", { enabled: true });
    const res = await s.ctx.app.request(`/dealsteward/military-move/public/${link.link.code}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyAddress: "4120 Bayou Boulevard, Pensacola, FL",
        moveDate: "2027-03-15",
        installation: "nas_pensacola",
        housingStatus: "own",
        intent: "unsure",
        name: "Sam Carter",
        email: "sam@example.com",
        phone: "(850) 555-0142",
      }),
    });
    assert.equal(res.status, 201, await res.clone().text());
    await flushSellerLeadPushes();
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].payload.title, "New seller lead: Sam Carter");
    assert.match(s.sent[0].payload.body, /Military Move Planner/);
    assert.equal(s.sent[0].inTransaction, false);
  } finally {
    await s.cleanup();
  }
});

test("Each of the five seller modules sends a push for its new lead", async () => {
  const s = await setup();
  try {
    await subscribe(s.call);
    const code = async (path: string) => ((await (await s.call("GET", path)).json()) as { link: { code: string } }).link.code;
    const pub = (path: string, body: unknown) =>
      s.ctx.app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const cash = await code("/dealsteward/seller-modules/cash-offer");
    const cashRes = await pub(`/dealsteward/public/cash-offer/${cash}/decode`, {
      propertyAddress: "500 Palafox St, Pensacola, FL",
      offerPrice: 280000,
      estimatedRetailPrice: 320000,
      submitToAgent: true,
      homeownerName: "Casey Cash",
      homeownerPhone: "850-555-0122",
    });
    assert.ok(cashRes.status < 300, await cashRes.text());

    const prep = await code("/dealsteward/seller-modules/prep-planner");
    const prepRes = await pub(`/dealsteward/public/prep-planner/${prep}/plan`, {
      propertyAddress: "210 Scenic Hwy, Pensacola, FL",
      survey: { roof: "repair_needed" },
      submitToAgent: true,
      homeownerName: "Alex Prep",
      homeownerEmail: "alex@example.com",
    });
    assert.ok(prepRes.status < 300, await prepRes.text());

    const inh = await code("/dealsteward/seller-modules/inherited-home");
    const ws = (await (await pub(`/dealsteward/public/inherited-home/${inh}/workspaces`, { propertyAddress: "704 N 12th Ave, Pensacola, FL", county: "Escambia", familyLabel: "Miller Family" })).json()) as { workspaceToken: string };
    const share = await pub(`/dealsteward/public/inherited-home/workspace/${ws.workspaceToken}/share-with-agent`, { contactName: "Jane Miller", contactEmail: "jane@example.com" });
    assert.ok(share.status < 300, await share.text());

    const farmRes = await s.call("POST", "/dealsteward/seller-modules/farm", { name: "East Hill Farm", county: "Escambia", zipCodes: "32503" });
    assert.equal(farmRes.status, 201);
    const { id: farmId } = (await farmRes.json()) as { id: string };
    const qr = await pub(`/dealsteward/public/farm-qr/${farmId}/lead`, { propertyAddress: "1010 E Strong St, Pensacola, FL", homeownerName: "Morgan Farm" });
    assert.equal(qr.status, 201, await qr.clone().text());

    const enroll = await s.call("POST", "/dealsteward/seller-modules/homeowner-portal/enroll", {
      homeownerName: "Pat Portal",
      homeownerEmail: "pat@example.com",
      propertyAddress: "88 Gulf Breeze Pkwy, Gulf Breeze, FL 32561",
      emailOptIn: true,
    });
    assert.equal(enroll.status, 201, await enroll.clone().text());
    const { portalToken } = (await enroll.json()) as { portalToken: string };
    const sig = (await (await pub(`/dealsteward/public/homeowner-portal/${portalToken}/signal`, { signalType: "thinking_of_selling" })).json()) as { alertId: string };
    const conv = await s.call("POST", `/dealsteward/seller-modules/homeowner-portal/alerts/${sig.alertId}/convert`);
    assert.equal(conv.status, 201, await conv.clone().text());

    await flushSellerLeadPushes();
    const bodies = s.sent.map((x) => `${x.payload.title} | ${x.payload.body}`).sort();
    for (const [name, source] of [
      ["Casey Cash", "Cash Offer Decoder"],
      ["Alex Prep", "Pre-Listing Prep Planner"],
      ["Jane Miller", "Inherited Home Navigator"],
      ["Morgan Farm", "Farm & Expired Dashboard"],
      ["Pat Portal", "Homeowner Portal"],
    ]) {
      assert.ok(bodies.some((b) => b.includes(name) && b.includes(source)), `${name} / ${source} in ${JSON.stringify(bodies)}`);
    }
    assert.equal(s.sent.length, 5);
  } finally {
    await s.cleanup();
  }
});

test("Alerts respect the on/off switch and quiet hours, and a rolled-back lead sends nothing", async () => {
  const s = await setup();
  try {
    await subscribe(s.call);
    await s.call("PUT", "/dealsteward/pwa/push/settings", { enabled: false });
    await readinessLead(s, "Muted Lead", "8505550102");
    assert.equal(s.sent.length, 0);

    await s.call("PUT", "/dealsteward/pwa/push/settings", { enabled: true, quietHoursEnabled: true, quietStart: "00:00", quietEnd: "23:59" });
    await readinessLead(s, "Quiet Lead", "8505550103");
    assert.equal(s.sent.length, 0);
    const statuses = (s.ctx.db.prepare("SELECT status FROM dealsteward_push_deliveries ORDER BY created_at").all() as { status: string }[]).map((r) => r.status);
    assert.deepEqual(statuses, ["skipped_disabled", "skipped_quiet_hours"]);

    await s.call("PUT", "/dealsteward/pwa/push/settings", { quietHoursEnabled: false });
    const deal = s.ctx.db.prepare("SELECT id, company_id, agent_id FROM deals WHERE lead_source = 'Seller Readiness Report' LIMIT 1").get() as { id: string; company_id: string; agent_id: string };
    assert.throws(() =>
      tx(s.ctx.db, () => {
        notifySellerLeadCreated({ db: s.ctx.db, now: () => s.ctx.now.value } as never, { dealId: "deal_rolled_back", companyId: deal.company_id, agentId: deal.agent_id, source: "Seller Readiness Report" });
        throw new Error("rollback");
      }),
    );
    await flushSellerLeadPushes();
    assert.equal(s.sent.length, 0);
  } finally {
    await s.cleanup();
  }
});

test("Without VAPID keys nothing is sent and the delivery is logged as not configured", async () => {
  const s = await setup({ vapid: false });
  try {
    await subscribe(s.call);
    await readinessLead(s, "No Keys", "8505550104");
    assert.equal(s.sent.length, 0);
    const row = s.ctx.db.prepare("SELECT status FROM dealsteward_push_deliveries").get() as { status: string };
    assert.equal(row.status, "not_configured");
    const settings = (await (await s.call("GET", "/dealsteward/pwa/push/settings")).json()) as { pushConfigured: boolean };
    assert.equal(settings.pushConfigured, false);
  } finally {
    await s.cleanup();
  }
});

test("A push service saying 410 removes the dead subscription", async () => {
  const s = await setup();
  try {
    await subscribe(s.call);
    setPushSenderForTests(async () => {
      throw Object.assign(new Error("gone"), { statusCode: 410 });
    });
    await readinessLead(s, "Gone Device", "8505550105");
    assert.equal((s.ctx.db.prepare("SELECT COUNT(*) AS n FROM dealsteward_push_subscriptions").get() as { n: number }).n, 0);
  } finally {
    await s.cleanup();
  }
});

test("Mobile lead inbox: call/text links, STOP hides text, mark contacted sets speed-to-lead once", async () => {
  const s = await setup();
  try {
    await readinessLead(s, "Pat Seller", "8505550142", { smsConsent: true });
    await readinessLead(s, "Stopped Seller", "8505550177");
    s.ctx.db.prepare("UPDATE deal_parties SET sms_consent_status = 'opted_out', sms_opted_out_at = ? WHERE phone = ?").run(s.ctx.now.value.toISOString(), "+18505550177");

    const list = (await (await s.call("GET", "/dealsteward/pwa/leads")).json()) as { leads: { dealId: string; name: string; callHref: string | null; textHref: string | null; smsOptedOut: boolean; contacted: boolean; source: string | null }[]; summary: { waiting: number } };
    const pat = list.leads.find((l) => l.name === "Pat Seller")!;
    const stopped = list.leads.find((l) => l.name === "Stopped Seller")!;
    assert.ok(pat && stopped);
    assert.equal(pat.callHref, "tel:+18505550142");
    assert.equal(pat.textHref, "sms:+18505550142");
    assert.equal(stopped.callHref, "tel:+18505550177");
    assert.equal(stopped.textHref, null);
    assert.equal(stopped.smsOptedOut, true);
    assert.equal(pat.source, "Seller Readiness Report");

    s.ctx.now.value = new Date(s.ctx.now.value.getTime() + 4 * 60 * 1000);
    const marked = (await (await s.call("POST", `/dealsteward/pwa/leads/${pat.dealId}/contacted`, { method: "call" })).json()) as { lead: { contacted: boolean; speedToLeadSeconds: number; contactMethod: string } };
    assert.equal(marked.lead.contacted, true);
    assert.equal(marked.lead.contactMethod, "call");
    assert.ok(marked.lead.speedToLeadSeconds >= 240 && marked.lead.speedToLeadSeconds < 24 * 3600, String(marked.lead.speedToLeadSeconds));

    s.ctx.now.value = new Date(s.ctx.now.value.getTime() + 10 * 60 * 1000);
    const again = (await (await s.call("POST", `/dealsteward/pwa/leads/${pat.dealId}/contacted`, { method: "text" })).json()) as { lead: { speedToLeadSeconds: number; contactMethod: string } };
    assert.equal(again.lead.speedToLeadSeconds, marked.lead.speedToLeadSeconds, "first contact wins");
    assert.equal(again.lead.contactMethod, "call");

    const filtered = (await (await s.call("GET", "/dealsteward/pwa/leads?filter=new")).json()) as { leads: { dealId: string }[]; summary: { contacted: number; medianSpeedSeconds: number } };
    assert.equal(filtered.leads.some((l) => l.dealId === pat.dealId), false);
    assert.equal(filtered.summary.contacted, 1);

    const undone = (await (await s.call("DELETE", `/dealsteward/pwa/leads/${pat.dealId}/contacted`)).json()) as { lead: { contacted: boolean } };
    assert.equal(undone.lead.contacted, false);
    assert.equal((await s.call("GET", "/dealsteward/pwa/leads/deal_missing")).status, 404);
  } finally {
    await s.cleanup();
  }
});

test("Agents only see and mark their own leads", async () => {
  const s = await setup();
  try {
    await readinessLead(s, "Maya Lead", "8505550106");
    const mayaList = (await (await s.call("GET", "/dealsteward/pwa/leads")).json()) as { leads: { dealId: string; name: string }[] };
    const lead = mayaList.leads.find((l) => l.name === "Maya Lead")!;
    assert.ok(lead);
    const jordan = await s.addAgent("agent@harbor.example", "Jordan Agent");
    const jh = { ...auth(jordan), "content-type": "application/json" };
    const jordanList = (await (await s.call("GET", "/dealsteward/pwa/leads", undefined, jh)).json()) as { leads: { dealId: string }[] };
    assert.equal(jordanList.leads.some((l) => l.dealId === lead.dealId), false);
    assert.equal((await s.call("GET", `/dealsteward/pwa/leads/${lead.dealId}`, undefined, jh)).status, 404);
    assert.equal((await s.call("POST", `/dealsteward/pwa/leads/${lead.dealId}/contacted`, {}, jh)).status, 404);
  } finally {
    await s.cleanup();
  }
});

test("Review fixes: only browser push services are accepted, empty unsubscribe does not wipe devices, demo cannot subscribe", async () => {
  const s = await setup();
  try {
    const { isAllowedPushEndpoint } = await import("../src/dealsteward/pwa");
    delete process.env.DEALSTEWARD_PUSH_ALLOW_TEST_HOSTS;
    assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"), true);
    assert.equal(isAllowedPushEndpoint("https://web.push.apple.com/QAbc"), true);
    assert.equal(isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x"), true);
    assert.equal(isAllowedPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x"), true);
    assert.equal(isAllowedPushEndpoint("https://internal.example.com/"), false);
    assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com:8443/x"), false);
    assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.test/x"), false);
    process.env.DEALSTEWARD_PUSH_ALLOW_TEST_HOSTS = "1";

    assert.equal((await s.call("POST", "/dealsteward/pwa/push/subscribe", { subscription: { ...SUB, endpoint: "https://attacker.example.com/hook" } })).status, 400);
    await subscribe(s.call);
    assert.equal((await s.call("POST", "/dealsteward/pwa/push/unsubscribe", {})).status, 400);
    assert.equal((s.ctx.db.prepare("SELECT COUNT(*) AS n FROM dealsteward_push_subscriptions").get() as { n: number }).n, 1);
    assert.equal((await s.call("POST", "/dealsteward/pwa/push/unsubscribe", { all: true })).status, 200);
    assert.equal((s.ctx.db.prepare("SELECT COUNT(*) AS n FROM dealsteward_push_subscriptions").get() as { n: number }).n, 0);

    const demo = await s.session("jordan");
    const dh = { ...auth(demo), "content-type": "application/json" };
    assert.equal((await s.call("POST", "/dealsteward/pwa/push/subscribe", { subscription: SUB }, dh)).status, 403);
  } finally {
    await s.cleanup();
  }
});

test("Review fix: resubmitting the same Cash Offer lead within 24 hours does not send a second alert", async () => {
  const s = await setup();
  try {
    await subscribe(s.call);
    const code = ((await (await s.call("GET", "/dealsteward/seller-modules/cash-offer")).json()) as { link: { code: string } }).link.code;
    const body = {
      propertyAddress: "500 Palafox St, Pensacola, FL",
      offerPrice: 280000,
      estimatedRetailPrice: 320000,
      submitToAgent: true,
      homeownerName: "Casey Cash",
      homeownerPhone: "850-555-0122",
    };
    for (let i = 0; i < 2; i += 1) {
      const res = await s.ctx.app.request(`/dealsteward/public/cash-offer/${code}/decode`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.ok(res.status < 300, await res.text());
    }
    await flushSellerLeadPushes();
    assert.equal(s.sent.length, 1);
  } finally {
    await s.cleanup();
  }
});

test("Second review: a repeat lead still alerts when the first alert was skipped, and re-saving the same phone keeps its failure count", async () => {
  const s = await setup();
  try {
    await subscribe(s.call);
    const code = ((await (await s.call("GET", "/dealsteward/seller-modules/cash-offer")).json()) as { link: { code: string } }).link.code;
    const body = {
      propertyAddress: "77 Quiet St, Pensacola, FL",
      offerPrice: 250000,
      estimatedRetailPrice: 300000,
      submitToAgent: true,
      homeownerName: "Quinn Quiet",
      homeownerPhone: "850-555-0133",
    };
    const decode = async () => {
      const res = await s.ctx.app.request(`/dealsteward/public/cash-offer/${code}/decode`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.ok(res.status < 300, await res.text());
      await flushSellerLeadPushes();
    };
    await s.call("PUT", "/dealsteward/pwa/push/settings", { quietHoursEnabled: true, quietStart: "00:00", quietEnd: "23:59" });
    await decode();
    assert.equal(s.sent.length, 0);
    await s.call("PUT", "/dealsteward/pwa/push/settings", { quietHoursEnabled: false });
    await decode();
    assert.equal(s.sent.length, 1, "the resubmit alerts because the first alert was never sent");
    await decode();
    assert.equal(s.sent.length, 1, "a further repeat after a sent alert stays quiet");

    s.ctx.db.prepare("UPDATE dealsteward_push_subscriptions SET failure_count = 3").run();
    await subscribe(s.call);
    const same = s.ctx.db.prepare("SELECT failure_count AS n FROM dealsteward_push_subscriptions").get() as { n: number };
    assert.equal(same.n, 3);
    await s.call("POST", "/dealsteward/pwa/push/subscribe", { subscription: { ...SUB, keys: { ...SUB.keys, auth: "uCJItJI5svbpez7KI4CCXg" } } });
    const changed = s.ctx.db.prepare("SELECT failure_count AS n FROM dealsteward_push_subscriptions").get() as { n: number };
    assert.equal(changed.n, 0);
  } finally {
    await s.cleanup();
  }
});

test("Second review: the real web-push library loads the same way the sender loads it", async () => {
  const { createRequire } = await import("node:module");
  const mod = createRequire(import.meta.url)("web-push") as { sendNotification?: unknown; default?: { sendNotification?: unknown } };
  assert.equal(typeof (mod.default ?? mod).sendNotification, "function");
});
