import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { signOAuthState } from "../src/services/payments";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const json = async <T>(response: Response) => (await response.json()) as T;
const OWNER = "owner@samplecoatings.example";

async function connectExistingDemo(ctx: Ctx, token: string) {
  const start = await ctx.app.request("/settings/payments/connect-existing", { method: "POST", headers: auth(token) });
  assert.equal(start.status, 200);
  const { authorizeUrl } = await json<{ authorizeUrl: string; demo: boolean }>(start);
  const url = new URL(authorizeUrl);
  const done = await ctx.app.request("/settings/payments/connect-existing/complete", { method: "POST", headers: auth(token), body: JSON.stringify({ code: url.searchParams.get("code"), state: url.searchParams.get("state") }) });
  assert.equal(done.status, 200, await done.clone().text());
  return json<{ settings: { connected: boolean; connectKind: string | null; chargesEnabled: boolean; onlineReady: boolean; accountIdHint: string | null } }>(done);
}

async function approvedEstimate(ctx: Ctx, token: string, deposit = 600) {
  await ctx.app.request("/estimates/est_casey", { method: "PATCH", headers: auth(token), body: JSON.stringify({ depositAmount: deposit }) });
  const option = (await json<{ estimate: { options: { id: string }[] } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(token) }))).estimate.options[0]!;
  const approved = await ctx.app.request("/public/estimates/pubcaseysample/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: option.id, signerName: "Casey Sample", agreedToTerms: true }) });
  assert.equal(approved.status, 200);
  return option;
}

test("connect an EXISTING Stripe account (demo): round trip with a pretend code, stored as 'existing', tampered or stale state refused", async () => {
  delete process.env.GHL_ALLOW_OUTBOUND;
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const before = await json<{ settings: { existingConnectAvailable: boolean; connected: boolean } }>(await ctx.app.request("/settings/payments", { headers: auth(owner.token) }));
  assert.equal(before.settings.existingConnectAvailable, true);
  assert.equal(before.settings.connected, false);

  const start = await json<{ authorizeUrl: string; demo: boolean; note: string }>(await ctx.app.request("/settings/payments/connect-existing", { method: "POST", headers: auth(owner.token) }));
  assert.equal(start.demo, true);
  assert.match(start.authorizeUrl, /^http:\/\/web\.test\/settings\/payments\?code=demo_ac_[0-9a-f]+&state=/);
  const params = new URL(start.authorizeUrl).searchParams;
  const code = params.get("code")!;
  const state = params.get("state")!;

  // Bad state, state signed for someone else, expired state, and a code that is not a demo code are all refused.
  const complete = (body: unknown) => ctx.app.request("/settings/payments/connect-existing/complete", { method: "POST", headers: auth(owner.token), body: JSON.stringify(body) });
  assert.equal((await complete({ code, state: `${state}x` })).status, 400);
  assert.equal((await complete({ code, state: "nope" })).status, 400);
  assert.equal((await complete({ code, state: signOAuthState("test-secret", { id: "someone_else", companyId: "co_x" }, ctx.now.value) })).status, 400);
  assert.equal((await complete({ code: "real_looking_code", state })).status, 400);
  assert.equal((await complete({ error: "access_denied" })).status, 400);
  assert.equal((await ctx.app.request("/settings/payments/connect-existing", { method: "POST" })).status, 401);

  const ok = await complete({ code, state });
  assert.equal(ok.status, 200);
  const body = await json<{ settings: { connected: boolean; connectKind: string; chargesEnabled: boolean; onlineReady: boolean; accountIdHint: string; provider: string } }>(ok);
  assert.equal(body.settings.connected, true);
  assert.equal(body.settings.connectKind, "existing");
  assert.equal(body.settings.onlineReady, true);
  assert.match(body.settings.accountIdHint, /^acct_dem/);

  // Disconnect clears it; the old-style "create new account" button still works and is marked 'new'.
  await ctx.app.request("/settings/payments", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ disconnect: true }) });
  const created = await json<{ settings: { connected: boolean; connectKind: string | null } }>(await ctx.app.request("/settings/payments/connect", { method: "POST", headers: auth(owner.token) }));
  assert.equal(created.settings.connectKind, "new");
});

test("Stripe mode with a stubbed Stripe: OAuth link for an existing account, direct charge on that account with the grossed-up fee, webhook records it, deauthorize disconnects", async () => {
  delete process.env.GHL_ALLOW_OUTBOUND;
  const saved = { fetch: globalThis.fetch, provider: process.env.PAYMENTS_PROVIDER, key: process.env.STRIPE_SECRET_KEY, client: process.env.STRIPE_CONNECT_CLIENT_ID, hook: process.env.STRIPE_WEBHOOK_SECRET };
  process.env.PAYMENTS_PROVIDER = "stripe";
  process.env.STRIPE_SECRET_KEY = "sk_test_placeholder_not_real";
  process.env.STRIPE_CONNECT_CLIENT_ID = "ca_test_placeholder";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_placeholder";
  const calls: { url: string; method: string; headers: Record<string, string>; body: string }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const body = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    calls.push({ url, method: init?.method ?? "GET", headers, body });
    if (url === "https://connect.stripe.com/oauth/token") return new Response(JSON.stringify({ token_type: "bearer", scope: "read_write", livemode: false, stripe_user_id: "acct_1ExistingFortress" }), { status: 200 });
    if (url === "https://api.stripe.com/v1/accounts/acct_1ExistingFortress") return new Response(JSON.stringify({ id: "acct_1ExistingFortress", charges_enabled: true }), { status: 200 });
    if (url === "https://api.stripe.com/v1/checkout/sessions") return new Response(JSON.stringify({ id: "cs_test_deposit_1", url: "https://checkout.stripe.test/c/cs_test_deposit_1" }), { status: 200 });
    return new Response(JSON.stringify({ error: { message: `unexpected ${url}` } }), { status: 500 });
  }) as typeof fetch;
  try {
    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    const start = await json<{ authorizeUrl: string; demo: boolean }>(await ctx.app.request("/settings/payments/connect-existing", { method: "POST", headers: auth(owner.token) }));
    assert.equal(start.demo, false);
    const authorize = new URL(start.authorizeUrl);
    assert.equal(authorize.origin + authorize.pathname, "https://connect.stripe.com/oauth/authorize");
    assert.equal(authorize.searchParams.get("client_id"), "ca_test_placeholder");
    assert.equal(authorize.searchParams.get("scope"), "read_write");
    assert.equal(authorize.searchParams.get("response_type"), "code");
    assert.equal(authorize.searchParams.get("redirect_uri"), "http://web.test/settings/payments");
    assert.ok(authorize.searchParams.get("state"));
    assert.equal(start.authorizeUrl.includes("sk_test"), false, "the secret key never goes in the browser link");

    const done = await json<{ settings: { connected: boolean; connectKind: string; chargesEnabled: boolean; onlineReady: boolean } }>(
      await ctx.app.request("/settings/payments/connect-existing/complete", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ code: "ac_test_code", state: authorize.searchParams.get("state") }) }),
    );
    assert.deepEqual([done.settings.connected, done.settings.connectKind, done.settings.chargesEnabled, done.settings.onlineReady], [true, "existing", true, true]);
    const tokenCall = calls.find((call) => call.url === "https://connect.stripe.com/oauth/token")!;
    assert.match(tokenCall.headers.Authorization ?? "", /^Basic /);
    assert.match(tokenCall.body, /grant_type=authorization_code/);
    assert.match(tokenCall.body, /code=ac_test_code/);

    const passOn = await ctx.app.request("/settings/payments", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ passProcessingFees: true, cardFeePercent: 2.9, cardFeeFixed: 0.3, achFeePercent: 0.8, achFeeCap: 5 }) });
    assert.equal(passOn.status, 200);
    // Deposit checkout: a direct charge on the linked account, base amount plus the grossed-up processing fee.
    await approvedEstimate(ctx, owner.token, 1404);
    const quote = await ctx.app.request("/public/estimates/pubcaseysample/deposit/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "card" }) });
    assert.equal(quote.status, 200, await quote.clone().text());
    const checkout = await json<{ amount: number; processingFee: number; total: number; url: string; demo: boolean }>(quote);
    assert.deepEqual([checkout.amount, checkout.processingFee, checkout.total, checkout.demo], [1404, 42.25, 1446.25, false]);
    const session = calls.find((call) => call.url === "https://api.stripe.com/v1/checkout/sessions")!;
    assert.equal(session.headers["Stripe-Account"], "acct_1ExistingFortress");
    const form = new URLSearchParams(session.body);
    assert.equal(form.get("line_items[0][price_data][unit_amount]"), "140400");
    assert.equal(form.get("line_items[1][price_data][unit_amount]"), "4225");
    assert.equal(form.get("allowed_payment_method_types[0]"), "card");
    assert.equal(form.get("payment_intent_data[application_fee_amount]"), null, "no SPL platform fee by default");

    // Webhook (as Stripe would send it for the connected account) records the deposit.
    const metadata: Record<string, string> = {};
    for (const [key, value] of form.entries()) if (key.startsWith("metadata[")) metadata[key.slice(9, -1)] = value;
    const event = JSON.stringify({ type: "checkout.session.completed", account: "acct_1ExistingFortress", data: { object: { id: "cs_test_deposit_1", amount_total: 144625, payment_status: "paid", metadata, customer_details: { name: "Casey Sample" } } } });
    const signed = (payload: string, secret = "whsec_test_placeholder") => {
      const t = Math.floor(ctx.now.value.getTime() / 1000);
      return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`;
    };
    assert.equal((await ctx.app.request("/webhooks/stripe", { method: "POST", body: event, headers: { "stripe-signature": signed(event, "wrong") } })).status, 400);
    const hook = await json<{ recorded: boolean }>(await ctx.app.request("/webhooks/stripe", { method: "POST", body: event, headers: { "stripe-signature": signed(event) } }));
    assert.equal(hook.recorded, true);
    const row = ctx.db.prepare(`SELECT amount, processing_fee, status, provider FROM payments WHERE provider_ref = 'cs_test_deposit_1'`).get() as { amount: number; processing_fee: number; status: string; provider: string };
    assert.deepEqual({ ...row }, { amount: 1404, processing_fee: 42.25, status: "succeeded", provider: "stripe" });
    // An event for a different connected account is ignored.
    const stranger = JSON.stringify({ type: "checkout.session.completed", account: "acct_someone_else", data: { object: { id: "cs_x", amount_total: 100, payment_status: "paid", metadata } } });
    assert.equal((await json<{ recorded: boolean }>(await ctx.app.request("/webhooks/stripe", { method: "POST", body: stranger, headers: { "stripe-signature": signed(stranger) } }))).recorded, false);

    // The contractor disconnects the app from their Stripe dashboard.
    const deauth = JSON.stringify({ type: "account.application.deauthorized", account: "acct_1ExistingFortress", data: { object: { id: "ca_test_placeholder" } } });
    const gone = await json<{ disconnected: boolean }>(await ctx.app.request("/webhooks/stripe", { method: "POST", body: deauth, headers: { "stripe-signature": signed(deauth) } }));
    assert.equal(gone.disconnected, true);
    const after = await json<{ settings: { connected: boolean; onlineReady: boolean } }>(await ctx.app.request("/settings/payments", { headers: auth(owner.token) }));
    assert.deepEqual([after.settings.connected, after.settings.onlineReady], [false, false]);

    // Without a Connect client id on the server, the existing-account button reports it plainly.
    delete process.env.STRIPE_CONNECT_CLIENT_ID;
    const off = await ctx.app.request("/settings/payments/connect-existing", { method: "POST", headers: auth(owner.token) });
    assert.equal(off.status, 409);
    const settings = await json<{ settings: { existingConnectAvailable: boolean } }>(await ctx.app.request("/settings/payments", { headers: auth(owner.token) }));
    assert.equal(settings.settings.existingConnectAvailable, false);
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [name, value] of [["PAYMENTS_PROVIDER", saved.provider], ["STRIPE_SECRET_KEY", saved.key], ["STRIPE_CONNECT_CLIENT_ID", saved.client], ["STRIPE_WEBHOOK_SECRET", saved.hook]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("job complete: balance link preview creates nothing, send needs the office's confirm, invoice = total minus paid deposit, outbound stays blocked", async () => {
  delete process.env.GHL_ALLOW_OUTBOUND;
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await connectExistingDemo(ctx, owner.token);
  await approvedEstimate(ctx, owner.token, 600);
  await ctx.app.request("/public/estimates/pubcaseysample/deposit/demo-pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardNumber: "4242424242424242" }) });
  const copy = await json<{ jobId: string }>(await ctx.app.request("/estimates/est_casey/copy", { method: "POST", headers: auth(owner.token) }));
  const invoiceCount = () => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE job_id = ?`).get(copy.jobId) as { n: number }).n;
  const outboxCount = () => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM outbox_messages`).get() as { n: number }).n;
  const outboxBefore = outboxCount();

  const preview = await json<{ invoice: { exists: boolean; total: number; depositPaid: number; balance: number }; email: { subject: string; body: string }; text: { body: string }; onlineReady: boolean; outbound: string; warnings: string[]; previewNote: string }>(
    await ctx.app.request(`/jobs/${copy.jobId}/balance-link`, { headers: auth(owner.token) }),
  );
  assert.deepEqual([preview.invoice.exists, preview.invoice.total, preview.invoice.depositPaid, preview.invoice.balance], [false, 2600, 600, 2000]);
  assert.match(preview.text.body, /invoice INV-\d+ from/);
  assert.match(preview.text.body, /Amount due: \$2,000\.00 \(invoice total \$2,600\.00, less \$600\.00 already paid\)/);
  assert.match(preview.email.body, /Amount due: \$2,000\.00/);
  assert.match(preview.text.body, /Reply STOP/i);
  assert.equal(preview.outbound, "blocked");
  assert.equal(preview.onlineReady, true);
  assert.ok(preview.previewNote);
  assert.equal(invoiceCount(), 0, "previewing creates no invoice");
  assert.equal(outboxCount(), outboxBefore, "previewing sends and records nothing");
  assert.equal(/walk on it in 24|drive on it in 48/i.test(JSON.stringify(preview)), false);

  // No confirm, no invoice, no message.
  const noConfirm = await ctx.app.request(`/jobs/${copy.jobId}/balance-link/send`, { method: "POST", headers: auth(owner.token), body: "{}" });
  assert.equal(noConfirm.status, 400);
  assert.equal(invoiceCount(), 0);
  assert.equal((await ctx.app.request(`/jobs/${copy.jobId}/balance-link`)).status, 401);

  const sent = await json<{ invoice: { total: number; paid: number; balance: number; publicToken: string }; messages: { status: string; body: string }[]; payUrl: string; outbound: string }>(
    await ctx.app.request(`/jobs/${copy.jobId}/balance-link/send`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ confirm: true }) }),
  );
  assert.equal(invoiceCount(), 1);
  assert.deepEqual([sent.invoice.total, sent.invoice.paid, sent.invoice.balance], [2600, 600, 2000]);
  assert.equal(sent.messages.length, 2);
  assert.ok(sent.messages.every((m) => m.status === "blocked"), "outbound blocked: recorded in the outbox only");
  assert.ok(sent.messages.every((m) => m.body.includes(`/pay/${sent.invoice.publicToken}`)));
  assert.equal(sent.outbound, "blocked");
  assert.equal(outboxCount(), outboxBefore + 2);
  // Second tap reuses the same invoice; the preview now shows it exists.
  const again = await json<{ invoice: { exists: boolean; balance: number } }>(await ctx.app.request(`/jobs/${copy.jobId}/balance-link`, { headers: auth(owner.token) }));
  assert.deepEqual([again.invoice.exists, again.invoice.balance], [true, 2000]);
  await ctx.app.request(`/jobs/${copy.jobId}/balance-link/send`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ confirm: true }) });
  assert.equal(invoiceCount(), 1);
  // Paid in full: nothing to collect.
  await ctx.app.request(`/public/invoices/${sent.invoice.publicToken}/demo-pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardNumber: "4242424242424242" }) });
  const done = await ctx.app.request(`/jobs/${copy.jobId}/balance-link/send`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ confirm: true }) });
  assert.equal(done.status, 409);
});

test("estimate text and email carry a 'pay your deposit' link only when the deposit can really be paid online", async () => {
  delete process.env.GHL_ALLOW_OUTBOUND;
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await ctx.app.request("/estimates/est_casey", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ depositAmount: 600 }) });
  const off = await json<{ text: { body: string }; email: { body: string; html: string } }>(await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(owner.token) }));
  assert.equal(off.text.body.includes("pay=deposit"), false, "payments not connected: no deposit link");
  assert.equal(off.email.html.includes("email-deposit-link"), false);

  await connectExistingDemo(ctx, owner.token);
  const on = await json<{ text: { body: string }; email: { body: string; html: string }; links: { approveUrl: string; depositUrl: string } }>(await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(owner.token) }));
  assert.equal(on.links.depositUrl, `${on.links.approveUrl}?pay=deposit`);
  assert.match(on.text.body, /To hold your spot, you can pay the deposit right after you approve:\nhttp:\/\/web\.test\/e\/pubcaseysample\?pay=deposit/);
  assert.doesNotMatch(on.text.body, /\$\d/, "the text still carries no prices");
  assert.match(on.email.body, /Approve and pay your deposit online: http:\/\/web\.test\/e\/pubcaseysample\?pay=deposit/);
  assert.match(on.email.html, /data-testid="email-deposit-link"/);
  assert.match(on.email.html, /Approve &amp; pay your deposit/);
  for (const part of [on.text.body, on.email.body, on.email.html]) assert.equal(/walk on it in 24|drive on it in 48/i.test(part), false);

  // No deposit on the estimate: no link even though payments are on.
  await ctx.app.request("/estimates/est_casey", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ depositAmount: 0, depositPercent: null }) });
  const none = await json<{ text: { body: string } }>(await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(owner.token) }));
  assert.equal(none.text.body.includes("pay=deposit"), false);
});

test("onboarding: payments step is skippable, reminder shows until Stripe is ready, card and ACH switch on by themselves for that company only", async () => {
  delete process.env.GHL_ALLOW_OUTBOUND;
  const saved = { fetch: globalThis.fetch, provider: process.env.PAYMENTS_PROVIDER, key: process.env.STRIPE_SECRET_KEY, client: process.env.STRIPE_CONNECT_CLIENT_ID, hook: process.env.STRIPE_WEBHOOK_SECRET };
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const me = async () => json<{ payments: { show: boolean; connected: boolean; ready: boolean; pendingVerification: boolean } | null; onboarding: { done: boolean; steps: { key: string; done: boolean; skipped: boolean; pending?: boolean }[] } }>(await ctx.app.request("/auth/me", { headers: auth(owner.token) }));
  const step = (state: Awaited<ReturnType<typeof me>>) => state.onboarding.steps.find((item) => item.key === "payments")!;

  // Not connected: reminder is due, step open.
  let state = await me();
  assert.equal(state.payments?.show, true);
  assert.equal(step(state).done, false);
  // Skip for now: the step is marked skipped, the reminder stays.
  await ctx.app.request("/onboarding/payments", { method: "POST", headers: auth(owner.token) });
  state = await me();
  assert.deepEqual([step(state).done, step(state).skipped], [false, true]);
  assert.equal(state.payments?.show, true, "reminder persists after skipping");
  // Estimates still work with no online pay: no deposit link in the message, no checkout.
  await ctx.app.request("/estimates/est_casey", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ depositAmount: 600 }) });
  const preview = await json<{ text: { body: string } }>(await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(owner.token) }));
  assert.equal(preview.text.body.includes("pay=deposit"), false);

  // Stripe mode: linked but not verified yet -> pending, reminder still on, card/ACH off. Then Stripe says ready -> on.
  process.env.PAYMENTS_PROVIDER = "stripe";
  process.env.STRIPE_SECRET_KEY = "sk_test_placeholder_not_real";
  process.env.STRIPE_CONNECT_CLIENT_ID = "ca_test_placeholder";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_placeholder";
  let enabled = false;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://connect.stripe.com/oauth/token") return new Response(JSON.stringify({ stripe_user_id: "acct_1Onboard" }), { status: 200 });
    if (url === "https://api.stripe.com/v1/accounts/acct_1Onboard") return new Response(JSON.stringify({ id: "acct_1Onboard", charges_enabled: enabled }), { status: 200 });
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  try {
    const start = await json<{ authorizeUrl: string }>(await ctx.app.request("/settings/payments/connect-existing", { method: "POST", headers: auth(owner.token) }));
    const linked = await json<{ settings: { connected: boolean; chargesEnabled: boolean; onlineReady: boolean } }>(
      await ctx.app.request("/settings/payments/connect-existing/complete", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ code: "ac_x", state: new URL(start.authorizeUrl).searchParams.get("state") }) }),
    );
    assert.deepEqual([linked.settings.connected, linked.settings.chargesEnabled, linked.settings.onlineReady], [true, false, false]);
    state = await me();
    assert.deepEqual([state.payments?.show, state.payments?.pendingVerification, step(state).pending], [true, true, true]);

    // Stripe's account.updated webhook for a DIFFERENT account changes nothing; for this one it turns payments on.
    const signed = (payload: string) => {
      const t = Math.floor(ctx.now.value.getTime() / 1000);
      return `t=${t},v1=${createHmac("sha256", "whsec_test_placeholder").update(`${t}.${payload}`).digest("hex")}`;
    };
    const other = JSON.stringify({ type: "account.updated", account: "acct_other", data: { object: { id: "acct_other", charges_enabled: true } } });
    assert.equal((await json<{ accountUpdated: boolean }>(await ctx.app.request("/webhooks/stripe", { method: "POST", body: other, headers: { "stripe-signature": signed(other) } }))).accountUpdated, false);
    assert.equal((await me()).payments?.ready, false);
    const mine = JSON.stringify({ type: "account.updated", account: "acct_1Onboard", data: { object: { id: "acct_1Onboard", charges_enabled: true } } });
    assert.equal((await json<{ accountUpdated: boolean }>(await ctx.app.request("/webhooks/stripe", { method: "POST", body: mine, headers: { "stripe-signature": signed(mine) } }))).accountUpdated, true);
    state = await me();
    assert.deepEqual([state.payments?.show, state.payments?.ready, step(state).done], [false, true, true]);
    const settings = await json<{ settings: { onlineReady: boolean; acceptCard: boolean; acceptAch: boolean } }>(await ctx.app.request("/settings/payments", { headers: auth(owner.token) }));
    assert.deepEqual([settings.settings.onlineReady, settings.settings.acceptCard, settings.settings.acceptAch], [true, true, true]);
    // The estimate message now carries the deposit link.
    const after = await json<{ text: { body: string } }>(await ctx.app.request("/estimates/est_casey/send-preview", { headers: auth(owner.token) }));
    assert.equal(after.text.body.includes("pay=deposit"), true);
    // The refresh button path also reads Stripe: flip it off and refresh.
    enabled = false;
    const refreshed = await json<{ settings: { chargesEnabled: boolean } }>(await ctx.app.request("/settings/payments/refresh", { method: "POST", headers: auth(owner.token) }));
    assert.equal(refreshed.settings.chargesEnabled, false);
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [name, value] of [["PAYMENTS_PROVIDER", saved.provider], ["STRIPE_SECRET_KEY", saved.key], ["STRIPE_CONNECT_CLIENT_ID", saved.client], ["STRIPE_WEBHOOK_SECRET", saved.hook]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
