"""End to end (DEMO): 30-day free trial. Signup -> add a Stripe TEST card -> trial not started -> enable texting (clock starts) -> days left shown -> cancel/undo -> first bill the day after the trial ends.
Throwaway companies only (fake example.com owners). Nothing is sent, nothing is charged (mock billing, test cards).
Usage: API=https://... WEB=https://... SHOTS=dir [SHIFT_CMD="/workspace/spl-field-app-deploy/fly-run.sh spl-field-demo-api"] python3 scripts/e2e/trial_signup_card.py
Prints COMPANY_IDS on the first lines so they can be closed and purged. Needs SPL_TRIAL_CARD_REQUIRED=1 on the API (the demo has it).
SHIFT_CMD (optional) runs a node file on the demo machine to move trial_ends_at into the past (demo database only) for the day-31 checks.
"""
import json, os, re, secrets, subprocess, tempfile, urllib.request, urllib.error
from playwright.sync_api import sync_playwright

API = os.environ["API"].rstrip("/"); WEB = os.environ["WEB"].rstrip("/"); SHOTS = os.environ.get("SHOTS", ""); SHIFT = os.environ.get("SHIFT_CMD", "")
def req(m, p, t=None, b=None, ok_codes=()):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    try:
        return json.loads(urllib.request.urlopen(r, timeout=120).read() or b"{}")
    except urllib.error.HTTPError as e:
        if e.code in ok_codes: return json.loads(e.read() or b"{}")
        raise
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
def shot(pg, name, full=True):
    if SHOTS: pg.screenshot(path=f"{SHOTS}/{name}.png", full_page=full)

tag = secrets.token_hex(2)
PASSWORD = "a solid test password"
def signup_api(label):
    email = f"zz-trial-{label}-{tag}@example.com"
    c = req("POST", "/public/signup", None, {"companyName": f"ZZ Trial {label.upper()} {tag} (delete)", "ownerName": "Test Owner", "email": email, "password": PASSWORD, "acceptTerms": True, "timezone": "America/Chicago"})
    return c["token"], c["companyId"], email

plans = req("GET", "/public/plans")
check("plans: 30-day trial, card required, $80 base", plans["trialDays"] == 30 and plans.get("cardRequired") is True and plans["pricing"]["baseCents"] == 8000, json.dumps({k: plans.get(k) for k in ("trialDays", "cardRequired", "provider")}))

with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"])
    sx = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.25)
    s = sx.new_page()
    s.goto(WEB + "/signup", wait_until="networkidle")
    body = s.inner_text("body")
    check("signup page: first month free, 30 days, card next, no charge until day 31", "first month is free" in body and "30 days" in body and "add a card" in body and "day 31" in body, body[:200].replace("\n", " "))
    COMPANY = f"ZZ Trial UI {tag} (delete)"; EMAIL = f"zz-trial-ui-{tag}@example.com"
    s.fill("#companyName", COMPANY); s.fill("#ownerName", "Test Owner"); s.fill("#email", EMAIL); s.fill("#password", PASSWORD)
    box = s.locator("input[type=checkbox]").first
    if not box.is_checked(): box.check()
    shot(s, "01-signup-free-month", full=True)
    s.click("button[type=submit]")
    s.wait_for_url(re.compile(r"/settings/billing\?welcome=1"), timeout=30000)
    s.get_by_test_id("trial-panel").wait_for(timeout=30000)
    token = s.evaluate("() => localStorage.getItem('spl.token')")
    me = req("GET", "/auth/me", token); ui_company = me["company"]["id"]
    print("COMPANY_IDS", ui_company, flush=True)
    check("new company is read-only until a card is added (CARD_REQUIRED)", me["access"]["mode"] == "read_only" and me["access"]["code"] == "CARD_REQUIRED")
    panel = s.get_by_test_id("trial-panel").inner_text()
    check("trial panel: not started, starts when texting is on, add a card", "not started" in panel.lower() and "texting is turned on" in panel and "Add a card" in panel, panel[:240].replace("\n", " "))
    check("read-only banner offers Add a card", "Add a card" in s.get_by_test_id("read-only-banner").inner_text())
    shot(s, "02-welcome-add-card", full=True)
    # bad card first
    s.get_by_label("Card number").fill("4111 1111 1111 1111"); s.get_by_label("Expiry").fill("12/29"); s.get_by_label("Security code").fill("123")
    s.get_by_role("button", name="Save card").click(); s.get_by_test_id("billing-message").wait_for(timeout=15000)
    check("a non-test card is refused with a plain message", "Stripe test cards" in s.get_by_test_id("billing-message").inner_text())
    shot(s, "03-bad-card-refused", full=False)
    s.get_by_label("Card number").fill("4242 4242 4242 4242")
    s.get_by_role("button", name="Save card").click()
    s.wait_for_url(re.compile(r"/onboarding"), timeout=30000)
    me = req("GET", "/auth/me", token)
    check("after the card the company has full access and the trial is not started yet", me["access"]["mode"] == "full" and me["trial"]["started"] is False and me["trial"]["cardOnFile"] is True and me["trial"]["endsAt"] is None, json.dumps(me["trial"]))
    s.wait_for_timeout(800)
    check("trial banner says the free month starts when texting is turned on", "Free month not started yet" in s.get_by_test_id("trial-banner").inner_text() and "texting is turned on" in s.get_by_test_id("trial-banner").inner_text())
    shot(s, "04-onboarding-trial-banner", full=False)
    s.goto(WEB + "/settings/billing", wait_until="networkidle"); s.get_by_test_id("trial-panel").wait_for(timeout=30000)
    panel = s.get_by_test_id("trial-panel").inner_text()
    check("billing before texting: Visa ending 4242 on file, free month not started", "Visa ending 4242" in panel and "not started" in panel.lower() and "texting is turned on" in panel, panel[:300].replace("\n", " "))
    shot(s, "05-billing-trial-card-on-file", full=True)
    s.get_by_test_id("trial-cancel").click(); s.get_by_test_id("trial-resume").wait_for(timeout=15000)
    panel = s.get_by_test_id("trial-panel").inner_text()
    check("cancel during trial: keeps access to the end, no charge", "You cancelled" in panel and req("GET", "/auth/me", token)["access"]["mode"] == "full")
    shot(s, "06-billing-cancel-scheduled", full=True)
    s.get_by_test_id("trial-resume").click(); s.get_by_test_id("trial-cancel").wait_for(timeout=15000)
    check("keep my plan undoes the cancel", req("GET", "/auth/me", token)["trial"]["cancelScheduled"] is False)
    # Start the 30-day clock (per-company texting flag).
    ghl = req("PUT", "/settings/ghl-connection", token, {"outboundEnabled": True})
    me = req("GET", "/auth/me", token)
    check("turning texting on starts the 30-day clock", me["trial"]["started"] is True and me["trial"]["daysLeft"] == 30 and me["trial"]["endsAt"] is not None, json.dumps(me["trial"]))
    s.goto(WEB + "/settings/billing", wait_until="networkidle"); s.get_by_test_id("trial-panel").wait_for(timeout=30000)
    panel = s.get_by_test_id("trial-panel").inner_text()
    check("billing after texting is on: 30 days left and first bill shown", "30 days left" in panel and "Visa ending 4242" in panel, panel[:300].replace("\n", " "))
    shot(s, "05b-billing-clock-started", full=True)
    # mobile
    mx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2); m = mx.new_page()
    m.goto(WEB + "/login", wait_until="domcontentloaded"); m.evaluate("t => localStorage.setItem('spl.token', t)", token)
    m.goto(WEB + "/settings/billing", wait_until="networkidle"); m.get_by_test_id("trial-panel").wait_for(timeout=30000)
    check("no sideways scroll on a phone", m.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1"))
    shot(m, "07-billing-phone", full=True)
    mx.close(); sx.close()

    # isolation + day 31
    ids = [ui_company]
    ta, ca, ea = signup_api("a"); tb, cb, eb = signup_api("b"); tc, cc, ec = signup_api("c")
    ids += [ca, cb, cc]; print("COMPANY_IDS", " ".join(ids), flush=True)
    req("POST", "/billing/card", ta, {"number": "4242424242424242", "exp": "12/29", "cvc": "123"})
    req("POST", "/billing/card", tb, {"number": "4242424242424242", "exp": "12/29", "cvc": "123"})
    req("POST", "/billing/card", tc, {"number": "4000000000000002", "exp": "12/29", "cvc": "123"})
    req("POST", "/billing/cancel", tb)
    check("isolation: UI company's card/cancel state is its own (A has no cancel, B has cancel)", req("GET", "/auth/me", ta)["trial"]["cancelScheduled"] is False and req("GET", "/auth/me", tb)["trial"]["cancelScheduled"] is True and req("GET", "/auth/me", token)["trial"]["cancelScheduled"] is False)
    for tok in (ta, tb, tc):
        req("PUT", "/settings/ghl-connection", tok, {"outboundEnabled": True})
    check("clock starts only once texting is on, and is per company", req("GET", "/auth/me", ta)["trial"]["started"] is True and req("GET", "/auth/me", tb)["trial"]["started"] is True and req("GET", "/auth/me", tc)["trial"]["started"] is True and req("GET", "/auth/me", token)["trial"]["started"] is True)
    if SHIFT:
        js = "import { DatabaseSync } from 'node:sqlite';\nconst db = new DatabaseSync('/tmp/spl-demo/serviceprolink.sqlite');\n" + \
             "const past = new Date(Date.now() - 3600_000).toISOString();\n" + \
             "".join(f"db.prepare(\"UPDATE subscriptions SET trial_ends_at = ? WHERE company_id = ? AND status = 'trialing'\").run(past, '{i}');\n" for i in (ca, cb, cc)) + \
             "console.log('moved trial end into the past for 3 throwaway companies');\n"
        with tempfile.NamedTemporaryFile("w", suffix=".mjs", delete=False) as f: f.write(js); name = f.name
        out = subprocess.run(SHIFT.split() + [name], capture_output=True, text=True, timeout=180)
        print(out.stdout.strip()[-200:], flush=True)
        check("shifted trial ends on the demo machine", "moved trial end" in out.stdout, out.stderr[-200:])
        a_after = req("GET", "/auth/me", ta); b_after = req("GET", "/auth/me", tb); c_after = req("GET", "/auth/me", tc)
        ba = req("GET", "/billing", ta); bb = req("GET", "/billing", tb); bc = req("GET", "/billing", tc)
        check("day 31, card on file: first bill $80 and the plan is active (mock, nothing really charged)", ba["subscription"]["status"] == "active" and any(e["kind"] == "trial_converted" and e["amountCents"] == 8000 for e in ba["events"]) and a_after["trial"] is None, json.dumps([e["kind"] for e in ba["events"]]))
        check("day 31, cancelled: no charge, company read-only (CANCELED)", bb["subscription"]["status"] == "canceled" and not any(e["kind"] in ("trial_converted", "subscribed") for e in bb["events"]) and b_after["access"]["code"] == "CANCELED")
        check("day 31, declined test card: past due with the grace period, no bill", bc["subscription"]["status"] == "past_due" and any(e["kind"] == "payment_failed" for e in bc["events"]) and c_after["access"]["mode"] == "full")
        ox = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.25); o = ox.new_page()
        o.goto(WEB + "/login", wait_until="domcontentloaded"); o.evaluate("t => localStorage.setItem('spl.token', t)", ta)
        o.goto(WEB + "/settings/billing", wait_until="networkidle"); o.wait_for_timeout(600)
        shot(o, "08-billing-after-day-31-active", full=True)
        o.evaluate("t => localStorage.setItem('spl.token', t)", tb); o.goto(WEB + "/settings/billing", wait_until="networkidle"); o.wait_for_timeout(600)
        shot(o, "09-billing-after-cancelled-trial", full=True)
        ox.close()
    b.close()

print(f"{sum(ok)}/{len(ok)} checks passed", flush=True)
raise SystemExit(0 if all(ok) else 1)
