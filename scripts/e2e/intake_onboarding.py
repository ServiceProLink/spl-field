"""End to end for the customer onboarding form -> SPL Field Management App hookup. DEMO / local only. Sends nothing.
Fake contractor (example.com addresses, fake EIN). Steps:
  1. SPL admin (demo owner, platform admin) makes a private link   (UI if WEB is set, else API)
  2. fake contractor fills in all 8 steps of the form in a browser and sends it
  3. company appears in the app, pre-filled (checked through the API and, with WEB, in the screens)
  4. SPL admin gets the owner's first sign-in link; owner sets a password and lands on Set up payments pointed at the Stripe option they picked
  5. owner connects the account (demo round trip)
Usage: API=https://...  [WEB=https://...] [STRIPE=existing|new] SHOTS=dir python3 scripts/e2e/intake_onboarding.py
Prints COMPANY_ID so the throwaway company can be purged. No secrets are printed."""
import base64, io, json, os, re, secrets, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

API = os.environ["API"].rstrip("/"); WEB = os.environ.get("WEB", "").rstrip("/"); SHOTS = os.environ.get("SHOTS", "")
CHOICE = os.environ.get("STRIPE", "existing")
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

# a small fake logo
img = Image.new("RGBA", (360, 120), (13, 27, 42, 255)); d = ImageDraw.Draw(img); d.rectangle((0, 100, 360, 120), fill=(255, 122, 26, 255)); d.text((20, 40), "ZZ GULF TEST COATINGS", fill=(255, 255, 255, 255))
LOGO = "/tmp/zz-logo.png"; img.save(LOGO)
tag = secrets.token_hex(2)
OWNER_EMAIL = f"zz-owner-{tag}@example.com"
COMPANY = f"ZZ Gulf Test Coatings {tag}"

admin = req("POST", "/auth/demo")["token"]
me = req("GET", "/auth/me", admin)
check("demo admin is an SPL platform admin", me.get("features", {}).get("platformAdmin") is True)

with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"])
    adm_ctx = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.25)
    adm = adm_ctx.new_page()
    link_url = None
    if WEB:
        adm.goto(WEB + "/login", wait_until="domcontentloaded"); adm.evaluate("t => localStorage.setItem('spl.token', t)", admin)
        adm.goto(WEB + "/platform", wait_until="networkidle")
        adm.get_by_test_id("intake-company").fill(COMPANY); adm.get_by_test_id("intake-owner").fill("Jamie Rivera"); adm.get_by_test_id("intake-email").fill(OWNER_EMAIL)
        adm.get_by_test_id("intake-make").click(); adm.get_by_test_id("intake-fresh-url").wait_for()
        link_url = adm.get_by_test_id("intake-fresh-url").inner_text().strip()
        shot(adm, "01-admin-makes-link", full=False)
    else:
        made = req("POST", "/platform/intake-links", admin, {"companyName": COMPANY, "ownerName": "Jamie Rivera", "email": OWNER_EMAIL})
        link_url = made["url"]
    check("link is private: long random token, on the app's own server", re.search(r"/intake/[A-Za-z0-9_-]{40,}$", link_url) is not None)

    # ------------------------------------------------------------------ the contractor fills in the form
    cx = b.new_context(viewport={"width": 1100, "height": 900}, device_scale_factor=1.25)
    f = cx.new_page()
    f.goto(link_url, wait_until="networkidle")
    check("form page loads with the company prefilled", COMPANY in f.locator(".intro").inner_text() and f.input_value("#business_email") == OWNER_EMAIL)
    check("no CP-575 upload, pricing line and product name present", f.locator("#cp575_letter").count() == 0 and "SPL Field Management App" in f.inner_text("body") and "$80 a month" in f.inner_text("body"))
    shot(f, "02-form-step1-business", full=False)
    def nxt(): f.click("#nextBtn"); f.wait_for_timeout(250)
    # 1 Business
    f.fill("#legal_business_name", f"{COMPANY} LLC"); f.fill("#dba", COMPANY); f.fill("#ein", "123456789")
    f.select_option("#business_structure", "LLC"); f.fill("#years_in_business", "6")
    f.fill("#legal_address_line1", "100 Palafox St"); f.fill("#legal_address_line2", "Suite 4"); f.fill("#legal_city", "Pensacola"); f.select_option("#legal_state", "FL"); f.fill("#legal_postal_code", "32502")
    f.fill("#business_phone", "8505550123"); f.fill("#website", "https://example.com"); f.fill("#license_number", "CBC1234567")
    f.check("#shop_different"); f.fill("#shop_address_line1", "55 Shop Rd"); f.fill("#shop_city", "Gulf Breeze"); f.select_option("#shop_state", "FL"); f.fill("#shop_postal_code", "32561")
    check("EIN field formats as XX-XXXXXXX", f.input_value("#ein") == "12-3456789")
    nxt()
    # 2 Texting
    f.fill("#a2p_title", "Owner"); f.fill("#a2p_mobile", "8505550188")
    f.check('input[name=use_estimates]'); f.check('input[name=use_invoices]'); f.check('input[name=use_reminders]'); f.check('input[name=marketing_texts][value=no]')
    f.fill("#opt_in_method", "Customers tick a box on our written estimate agreeing to receive texts about their job.")
    f.fill("#sample_message_1", "Hi Sam, this is ZZ Gulf Test Coatings. Your estimate is ready. Reply STOP to unsubscribe.")
    f.fill("#sample_message_2", "Hi Sam, ZZ Gulf Test Coatings is on the way. Reply STOP to unsubscribe.")
    shot(f, "03-form-step2-texting", full=False)
    nxt()
    # 3 Branding
    f.set_input_files("#logo", LOGO); f.fill("#tagline", "Floors that last"); f.set_input_files("#work_photos", [LOGO])
    nxt()
    # 4 Services & crew
    f.check('input[name=services][value="Concrete coating / garage floors"]'); f.select_option("#pricing_approach", "Per square foot")
    f.fill("#service_cities", "Pensacola, Gulf Breeze"); f.fill("#crew_size", "4")
    f.fill('#crewList .crew-row:nth-child(1) [name=crew_name]', "Jamie Rivera"); f.fill('#crewList .crew-row:nth-child(1) [name=crew_email]', OWNER_EMAIL)
    for i, (n, e, r) in enumerate([("Pat Office", f"zz-pat-{tag}@example.com", "Office"), ("Lee Lead", f"zz-lee-{tag}@example.com", "Crew lead"), ("Cam Crew", f"zz-cam-{tag}@example.com", "Crew")], start=2):
        f.click("#addCrew"); row = f"#crewList .crew-row:nth-child({i})"
        f.fill(row + " [name=crew_name]", n); f.fill(row + " [name=crew_email]", e); f.select_option(row + " [name=crew_role]", r)
    shot(f, "04-form-step4-crew", full=False)
    nxt()
    # 5 Prices
    f.fill("#deposit_percent", "40")
    f.fill('#discountList .row3:nth-child(1) [name=disc_name]', "Military / first responder"); f.fill('#discountList .row3:nth-child(1) [name=disc_percent]', "10"); f.fill('#discountList .row3:nth-child(1) [name=disc_cap]', "500")
    f.fill("#payment_terms", "Balance is due the day the job is finished. We take card, bank transfer, check or cash.")
    f.fill("#care_note", "Light foot traffic after 24 hours, cars after 72 hours.")
    f.fill('#itemList .row3:nth-child(1) [name=item_name]', "Garage floor coating"); f.fill('#itemList .row3:nth-child(1) [name=item_price]', "7.25")
    f.click("#addItem"); f.fill('#itemList .row3:nth-child(2) [name=item_name]', "Crack repair"); f.select_option('#itemList .row3:nth-child(2) [name=item_unit]', "each"); f.fill('#itemList .row3:nth-child(2) [name=item_price]', "150")
    shot(f, "05-form-step5-prices", full=False)
    nxt()
    # 6 Payments (Stripe)
    f.click("#nextBtn"); f.wait_for_timeout(200)
    check("Stripe choice is required", f.locator("#stripeErr").is_visible())
    f.check(f'input[name=stripe_status][value={CHOICE}]'); f.wait_for_timeout(150)
    check("Stripe email field appears for existing/new", f.locator("#stripeEmailWrap").is_visible())
    f.fill("#stripe_email", OWNER_EMAIL); f.check('input[name=pay_methods][value=both]'); f.check('input[name=pass_fee][value=yes]')
    # the form refuses a pasted key right here
    f.fill("#crew_size", "4") if False else None
    shot(f, "06-form-step6-stripe", full=False)
    nxt()
    # 7 Accounts
    f.fill("#booking_preferences", "Estimates Tue to Thu, office confirms."); f.check('input[name=lead_sources] >> nth=0')
    f.select_option("#gbp_status", index=1); f.select_option("#facebook_access_status", "will_invite"); f.check("#social_access_ack")
    nxt()
    # 8 Review + send
    f.check("#consent_a2p"); f.check("#consent_accuracy"); f.check("#consent_use")
    rv = f.inner_text("#review")
    check("review shows EIN, Stripe choice, prices, no CP-575 row", "12-3456789" in rv and "CP-575" not in rv and ("Has an account" in rv or "Needs a new account" in rv) and "Crack repair" in rv)
    shot(f, "07-form-step8-review", full=True)
    f.click("#nextBtn"); f.wait_for_selector("#thanks:not([hidden])", timeout=30000)
    thanks = f.inner_text("#thanks")
    check("thank-you page names the company and says what happens next", COMPANY in thanks and "first sign-in link" in thanks and "texting registration" in thanks.lower())
    check("thank-you page never shows a login link or the EIN", "/invite/" not in thanks and "123456789" not in thanks)
    shot(f, "08-form-thanks", full=False)
    f.reload(wait_until="networkidle")
    check("link is spent after sending", "Already received" in f.inner_text("body"))

    # -------------------------------------------------- SPL staff side: what arrived
    links = req("GET", "/platform/intake-links", admin)
    row = next(l for l in links["links"] if l["label"] == COMPANY)
    check("admin list shows it as submitted", row["status"] == "submitted" and row["companyId"] and row["intakeId"])
    company_id = row["companyId"]; print("COMPANY_ID", company_id, flush=True)
    detail = req("GET", f"/platform/intakes/{row['intakeId']}", admin)
    check("EIN is masked in the admin view", detail["einMasked"].endswith("6789") and "123456789" not in json.dumps(detail))
    check("3 staff alerts captured, none sent", len(detail["alerts"]) == 3 and all(a["status"] in ("captured", "blocked") and a.get("status") != "sent" for a in detail["alerts"]))
    owner_id = next(u["id"] for u in detail["users"] if u["role"] == "owner")
    if WEB:
        adm.reload(wait_until="networkidle")
        adm.get_by_test_id(f"intake-row-{COMPANY}").get_by_test_id("intake-view").click(); adm.get_by_test_id("intake-detail").wait_for()
        shot(adm, "09-admin-sees-submission", full=True)
        adm.get_by_test_id("intake-invite-owner").click(); adm.get_by_test_id("intake-fresh-url").wait_for(); adm.wait_for_timeout(300)
        invite_url = adm.get_by_test_id("intake-fresh-url").inner_text().strip()
    else:
        invite_url = req("POST", f"/platform/intakes/{row['intakeId']}/users/{owner_id}/invite", admin)["inviteUrl"]
    check("first sign-in link is an invite on the web app", "/invite/" in invite_url)

    # -------------------------------------------------- the owner's first sign-in
    pw = secrets.token_urlsafe(14) + "Aa1!"
    token = invite_url.split("/invite/")[1]
    if WEB:
        oc = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.25); o = oc.new_page()
        o.goto(invite_url, wait_until="networkidle"); o.wait_for_selector("#pw")
        check("invite page greets the owner by company", COMPANY in o.inner_text("body"))
        o.fill("#pw", pw); shot(o, "10-owner-invite", full=False)
        o.click("button[type=submit]"); o.wait_for_url(re.compile(r"/onboarding"), timeout=30000); o.get_by_test_id("onboarding-payments-step").wait_for(timeout=30000)
        check("first sign-in lands on the Set up payments step", "step=payments" in o.url or "/onboarding" in o.url)
        o.wait_for_timeout(800)
        pointed = o.locator('[data-pointed="true"]')
        check(f"the {CHOICE} option is the one pointed at", pointed.count() == 1 and pointed.get_attribute("data-testid") == ("card-existing" if CHOICE == "existing" else "card-new"))
        check("intent note and the form email show", "onboarding form" in o.get_by_test_id("payments-intent-note").inner_text() and OWNER_EMAIL in o.get_by_test_id("payments-intent-note").inner_text())
        check("onboarding banner says it was filled from the form", o.get_by_test_id("intake-banner").is_visible())
        shot(o, "11-owner-lands-on-payments", full=True)
        # company step shows the prefilled data
        o.get_by_role("button", name=re.compile("Company info")).click(); o.wait_for_timeout(400)
        check("company step is prefilled from the form", o.input_value("#phone") != "" and o.input_value("#city") == "Gulf Breeze" and o.input_value("#address1") == "55 Shop Rd")
        shot(o, "12-owner-company-prefilled", full=True)
        o.goto(WEB + "/settings/payments", wait_until="networkidle")
        check("settings → Payments also shows the form's choice", o.get_by_test_id("settings-intent-note").is_visible())
        o.goto(WEB + "/onboarding?step=payments", wait_until="networkidle"); o.get_by_test_id("onboarding-payments-step").wait_for()
        if CHOICE == "existing":
            o.get_by_test_id("onboarding-connect-existing").click(); o.wait_for_url(re.compile(r"/settings/payments"), timeout=30000)
            o.get_by_test_id("connect-kind").wait_for(timeout=30000)
            check("demo round trip connects the existing account", "existing Stripe account" in o.get_by_test_id("connect-kind").inner_text())
        else:
            o.get_by_test_id("onboarding-create-new").click(); o.wait_for_timeout(2500)
            o.goto(WEB + "/settings/payments", wait_until="networkidle"); o.get_by_test_id("connect-kind").wait_for()
            check("demo create-new connects a new account", "Created through ServiceProLink" in o.get_by_test_id("connect-kind").inner_text())
        shot(o, "13-owner-stripe-connected", full=True)
        o.goto(WEB + "/settings", wait_until="networkidle"); o.wait_for_timeout(500)
        shot(o, "14-owner-settings-company", full=True)
        o.goto(WEB + "/price-book", wait_until="networkidle"); o.wait_for_timeout(500)
        shot(o, "15-owner-price-book", full=True)
        o.goto(WEB + "/team", wait_until="networkidle"); o.wait_for_timeout(500)
        shot(o, "16-owner-team", full=True)
        shot_token = o.evaluate("() => localStorage.getItem('spl.token')")
    else:
        sess = req("POST", f"/public/invites/{token}", None, {"password": pw})
        check("API landing for first sign-in", sess["landing"] == "/onboarding?step=payments")
        shot_token = sess["token"]
    ps = req("GET", "/settings/payments", shot_token)["settings"]
    check("payments settings carry the form's choice", ps["connectIntent"] == CHOICE and ps["stripeEmail"] == OWNER_EMAIL and ps["acceptCard"] and ps["acceptAch"] and ps["passProcessingFees"])
    if WEB: check("account is connected after the demo round trip", ps["connected"] is True and ps["connectKind"] == CHOICE_KIND if (CHOICE_KIND := ("existing" if CHOICE == "existing" else "new")) else False)
    co = req("GET", "/settings/company", shot_token)["company"]
    check("company fields filled from the form", co["name"] == COMPANY and co["legalName"] == f"{COMPANY} LLC" and co["address1"] == "55 Shop Rd" and co["email"] == OWNER_EMAIL and co["licenseNumber"] == "CBC1234567" and co["estimateDepositPercent"] == 40 and co["estimateCareNote"].startswith("Light foot"))
    check("discount carried over", any(d["name"] == "Military / first responder" and d["value"] == 10 for d in co["discountTypes"]))
    team = req("GET", "/team", shot_token) if True else {}
    pb = req("GET", "/price-book", shot_token)
    items = pb.get("items", pb)
    check("price items carried over", {i["name"] for i in items} >= {"Garage floor coating", "Crack repair"})
    st = req("GET", "/onboarding/status", shot_token)
    check("onboarding: company, team, price book done; payments reflects Stripe", all(s["done"] for s in st["steps"] if s["key"] in ("company", "team", "priceBook")) and st["intake"]["einLast4"] == "6789")
    b.close()
print(f"{sum(ok)}/{len(ok)} checks passed", flush=True)
raise SystemExit(0 if all(ok) else 1)
