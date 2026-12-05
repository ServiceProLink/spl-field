"""Demo-only end to end: skippable Set-up-payments onboarding step + reminder, connect an EXISTING Stripe account (demo round trip),
deposit link in the estimate message, fee gross-up on a $1,404 deposit, job-complete balance link. Uses a throwaway signup company; nothing is sent.
Usage: API=... WEB=... SHOTS=dir python3 scripts/e2e/payments_demo.py   (prints COMPANY_ID on the first lines so it can be purged)"""
import json, os, re, secrets, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
API = os.environ["API"]; WEB = os.environ["WEB"]; SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None, raw=False, ok_codes=()):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    try:
        data = urllib.request.urlopen(r, timeout=120).read()
    except urllib.error.HTTPError as e:
        if e.code in ok_codes: return json.loads(e.read() or b"{}")
        raise
    return data if raw else json.loads(data)
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
def shot(pg, name, full=False):
    if SHOTS: pg.screenshot(path=f"{SHOTS}/{name}.png", full_page=full)

pw = secrets.token_urlsafe(16) + "Aa1!"   # throwaway, never printed
signup = req("POST", "/public/signup", None, {"companyName": "ZZ Payments Test Co (delete)", "ownerName": "ZZ Owner", "email": f"zz-pay-{secrets.token_hex(3)}@example.com", "password": pw, "phone": "850-555-0100", "city": "Gulf Breeze", "state": "FL", "postalCode": "32563", "timezone": "America/Chicago", "plan": "standard", "acceptTerms": True})
tok = signup["token"]; print("COMPANY_ID", signup["companyId"], flush=True)
me = req("GET", "/auth/me", tok)
check("new company: reminder is due and payments step is open", me["payments"]["show"] and not me["payments"]["connected"] and any(s["key"] == "payments" and not s["done"] and not s["skipped"] for s in me["onboarding"]["steps"]))
req("POST", "/onboarding/price-book", tok)
req("PATCH", "/settings/company", tok, {"phone": "(850) 860-1181", "email": "office@example.com", "city": "Gulf Breeze"})

with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); ctx = b.new_context(viewport={"width": 1280, "height": 860}, device_scale_factor=1.25)
    pg = ctx.new_page()
    pg.goto(WEB + "/login", wait_until="domcontentloaded"); pg.evaluate("t => localStorage.setItem('spl.token', t)", tok)

    # ---- onboarding step, skip, reminder
    pg.goto(WEB + "/onboarding", wait_until="networkidle")
    pg.get_by_role("button", name=re.compile("Set up payments")).first.click(); pg.get_by_test_id("onboarding-payments-step").wait_for()
    check("step offers existing, new, and skip", pg.get_by_test_id("onboarding-connect-existing").is_visible() and pg.get_by_test_id("onboarding-create-new").is_visible() and pg.get_by_test_id("onboarding-skip-payments").is_visible())
    shot(pg, "payments-01-onboarding-step")
    pg.get_by_test_id("onboarding-skip-payments").click(); pg.get_by_test_id("onboarding-message").wait_for(); pg.wait_for_timeout(600)
    check("skip keeps onboarding going and says a reminder will show", "reminder" in pg.get_by_test_id("onboarding-message").inner_text())
    st = req("GET", "/auth/me", tok)
    check("payments step is skipped (not done) and reminder still due", st["payments"]["show"] and any(s["key"] == "payments" and s["skipped"] and not s["done"] for s in st["onboarding"]["steps"]))
    pg.goto(WEB + "/", wait_until="networkidle"); pg.get_by_test_id("payments-reminder").wait_for(timeout=15000)
    check("reminder shows on the home screen", "Set up payments" in pg.get_by_test_id("payments-reminder").inner_text())
    shot(pg, "payments-02-reminder-home")
    pg.goto(WEB + "/settings", wait_until="networkidle"); pg.get_by_test_id("payments-reminder").wait_for(timeout=15000)
    check("reminder and a 'set up' marker show in Settings", pg.get_by_test_id("payments-nav-dot").count() == 1)
    shot(pg, "payments-03-reminder-settings")

    # ---- estimate without payments: no deposit link / pay button
    est = req("POST", "/estimates", tok, {"firstName": "ZZ", "lastName": "Test (delete)", "phone": "850-555-0100", "email": "zz-customer@example.com", "address1": "3128 Bay St", "city": "Gulf Breeze", "state": "FL", "postalCode": "32563", "summary": "Throwaway payments test, delete me", "jobTypes": ["garage"], "scheduledStart": None, "scheduledEnd": None, "assigneeUserId": None})["estimate"]
    opt = est["options"][0]["id"]
    req("PATCH", f"/estimates/{est['id']}", tok, {"optionId": opt, "lines": [{"kind": "service", "name": "Polyurea floor system", "qty": 480, "unitPrice": 6.5, "unit": "sq ft"}], "depositAmount": 1404})
    prev = req("GET", f"/estimates/{est['id']}/send-preview", tok)
    check("no online payments yet: estimate message has no deposit link", "pay=deposit" not in prev["text"]["body"] and "email-deposit-link" not in prev["email"]["html"])

    # ---- Settings > Payments: connect existing (demo round trip)
    pg.goto(WEB + "/settings/payments", wait_until="networkidle")
    pg.get_by_test_id("connect-existing").wait_for(); pg.get_by_test_id("connect-new").wait_for()
    check("Settings shows both 'Connect your existing Stripe account' and 'Create a new Stripe account'", "existing Stripe account" in pg.get_by_test_id("connect-existing").inner_text() and "new Stripe account" in pg.get_by_test_id("connect-new").inner_text())
    shot(pg, "payments-04-settings-connect-options")
    pg.get_by_test_id("connect-existing").click()
    pg.wait_for_url(re.compile(r"/settings/payments$"), timeout=20000); pg.get_by_test_id("connect-kind").wait_for(timeout=15000)
    check("existing account linked: kind shows 'existing' and status is ready", "existing Stripe account" in pg.get_by_test_id("connect-kind").inner_text() and "accepting payments" in pg.locator("body").inner_text())
    st = req("GET", "/auth/me", tok)
    check("reminder cleared once ready", not st["payments"]["show"] and st["payments"]["ready"])
    pg.goto(WEB + "/", wait_until="networkidle"); pg.wait_for_timeout(800)
    check("no reminder on home after connect", pg.get_by_test_id("payments-reminder").count() == 0)

    # ---- fee gross-up on $1,404, settings example
    req("PATCH", "/settings/payments", tok, {"passProcessingFees": True, "cardFeePercent": 2.9, "cardFeeFixed": 0.3, "achFeePercent": 0.8, "achFeeCap": 5})
    pg.goto(WEB + "/settings/payments", wait_until="networkidle"); pg.get_by_test_id("fee-example").wait_for()
    ex = pg.get_by_test_id("fee-example").inner_text()
    check("settings example: card $1,446.25 / $42.25 fee / nets $1,404.01, ACH fee $5.00", "$1,446.25" in ex and "$42.25" in ex and "$1,404.01" in ex and "$5.00" in ex, ex)
    pg.get_by_test_id("fee-example").scroll_into_view_if_needed(); shot(pg, "payments-05-fee-math-settings")

    # ---- deposit link in the estimate message
    prev = req("GET", f"/estimates/{est['id']}/send-preview", tok)
    token = req("GET", f"/estimates/{est['id']}", tok)["estimate"]["publicToken"]
    check("text and email carry the deposit link", f"/e/{token}?pay=deposit" in prev["text"]["body"] and f"/e/{token}?pay=deposit" in prev["email"]["body"] and "email-deposit-link" in prev["email"]["html"])
    check("text has no prices, no retired 24/48 line", "$" not in prev["text"]["body"] and not re.search(r"walk on it in 24|drive on it in 48", json.dumps(prev), re.I))
    print("TEXT_PREVIEW:\n" + prev["text"]["body"], flush=True)
    # render the message preview as a page for the screenshot
    html = "<html><body style='font-family:system-ui;max-width:760px;margin:20px auto;color:#1c2430'><h3>Estimate text (preview, nothing sent)</h3><pre style='white-space:pre-wrap;background:#f4f6fb;padding:12px;border-radius:8px'>" + prev["text"]["body"].replace("<", "&lt;") + "</pre><h3>Estimate email (preview)</h3>" + prev["email"]["html"] + "</body></html>"
    pg2 = ctx.new_page(); pg2.set_content(html); pg2.wait_for_timeout(500); shot(pg2, "payments-06-estimate-message-deposit-link", full=True); pg2.close()

    # ---- customer opens the deposit link: approve first, then pay box with the fee math
    cp = ctx.new_page(); cp.goto(WEB + f"/e/{token}?pay=deposit", wait_until="networkidle")
    cp.get_by_test_id("deposit-link-note").wait_for(timeout=15000)
    check("deposit link before approval says approve first", "Approve the estimate" in cp.get_by_test_id("deposit-link-note").inner_text())
    req("POST", f"/public/estimates/{token}/approve", None, {"optionId": opt, "signerName": "ZZ Test", "agreedToTerms": True})
    cp.reload(wait_until="networkidle"); cp.get_by_test_id("deposit-box").wait_for(timeout=15000); cp.wait_for_timeout(800)
    card = cp.get_by_text("Credit card").first
    box = cp.get_by_test_id("deposit-box")
    txt = box.inner_text()
    check("deposit box shows $1,404 deposit and the grossed-up card total", "$1,404.00" in txt and "$42.25" in cp.get_by_test_id("pay-fee").inner_text(), cp.get_by_test_id("pay-fee").inner_text())
    box.scroll_into_view_if_needed(); shot(cp, "payments-07-deposit-checkout-fee-math")
    paid = req("POST", f"/public/estimates/{token}/deposit/checkout", None, {"method": "card"})
    check("server charge matches: $1,404 + $42.25 = $1,446.25", paid.get("amount") == 1404 and paid.get("processingFee") == 42.25 and paid.get("total") == 1446.25, str({k: paid.get(k) for k in ("amount", "processingFee", "total")}))
    req("POST", f"/public/estimates/{token}/deposit/demo-pay", None, {"cardNumber": "4242424242424242"})

    # ---- job complete: send balance link
    copy = req("POST", f"/estimates/{est['id']}/copy", tok)
    jid = copy["jobId"]
    pg.goto(WEB + f"/jobs/{jid}", wait_until="networkidle"); pg.get_by_test_id("job-complete-send-balance").wait_for(timeout=15000)
    outbox_before = len(req("GET", "/outbox", tok).get("messages", [])) if True else 0
    pg.get_by_test_id("job-complete-send-balance").click(); pg.get_by_test_id("balance-preview").wait_for(timeout=15000)
    bt = pg.get_by_test_id("balance-text").inner_text()
    check("preview shows balance = total minus the paid deposit, before anything is created", "$1,716.00" in bt or "1,716.00" in bt, bt[:200])
    inv = req("GET", f"/jobs/{jid}/invoice", tok)
    check("previewing created no invoice", inv.get("invoice") is None)
    pg.get_by_test_id("balance-preview").scroll_into_view_if_needed(); shot(pg, "payments-08-balance-link-preview")
    print("BALANCE_TEXT:\n" + bt, flush=True)
    pg.get_by_test_id("balance-send-confirm").click(); pg.get_by_test_id("balance-done").wait_for(timeout=15000)
    check("confirm saved to the outbox only (outbound off)", "outbox" in pg.get_by_test_id("balance-done").inner_text().lower())
    inv = req("GET", f"/jobs/{jid}/invoice", tok)["invoice"]
    check("invoice created with deposit credited", inv and abs(inv["total"] - 3120.0) < 0.01 and abs(inv["paid"] - 1404.0) < 0.01 and abs(inv["balance"] - 1716.0) < 0.01, str(inv and {k: inv[k] for k in ("total", "paid", "balance")}))
    shot(pg, "payments-09-balance-link-sent-to-outbox")
    b.close()
print("RESULT", "ALL PASS" if all(ok) else f"{ok.count(False)} FAILED", flush=True)
