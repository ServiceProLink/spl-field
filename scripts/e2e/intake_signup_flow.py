"""End to end: signup triggers a captured setup-form email, 30-day trial, form fills the same company.
DEMO / local only. Sends nothing to real addresses. Fake contractor (example.com, fake EIN).
Usage: API=https://... WEB=https://... SHOTS=dir python3 scripts/e2e/intake_signup_flow.py
Prints COMPANY_ID. No secrets are printed.
"""
import json, os, re, secrets, urllib.request, urllib.error
from datetime import datetime, timezone, timedelta
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

API = os.environ["API"].rstrip("/"); WEB = os.environ.get("WEB", "").rstrip("/"); SHOTS = os.environ.get("SHOTS", "")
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

img = Image.new("RGBA", (360, 120), (13, 27, 42, 255)); d = ImageDraw.Draw(img); d.rectangle((0, 100, 360, 120), fill=(255, 122, 26, 255)); d.text((20, 40), "ZZ SIGNUP TEST CO", fill=(255, 255, 255, 255))
LOGO = "/tmp/zz-signup-logo.png"; img.save(LOGO)
tag = secrets.token_hex(2)
OWNER_EMAIL = f"zz-signup-{tag}@example.com"
OWNER_NAME = "Jamie Rivera"
COMPANY = f"ZZ Signup Coatings {tag}"
PASSWORD = "a solid test password"

admin = req("POST", "/auth/demo")["token"]
me = req("GET", "/auth/me", admin)
check("demo admin is an SPL platform admin", me.get("features", {}).get("platformAdmin") is True)

with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"])
    owner_token = None
    company_id = None
    if WEB:
        sx = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.25)
        s = sx.new_page()
        s.goto(WEB + "/signup", wait_until="networkidle")
        check("signup page offers the free first month (30 days)", "first month is free" in s.inner_text("body") and "30 days" in s.inner_text("body"))
        s.fill("#companyName", COMPANY)
        s.fill("#ownerName", OWNER_NAME)
        s.fill("#email", OWNER_EMAIL)
        s.fill("#password", PASSWORD)
        # accept terms: checkbox near the submit
        box = s.locator("input[type=checkbox]").first
        if not box.is_checked(): box.check()
        shot(s, "01-signup-form", full=True)
        s.click("button[type=submit]")
        s.wait_for_url(re.compile(r"/onboarding|/settings/billing"), timeout=30000)  # billing?welcome=1 when a card is required
        shot(s, "02-after-signup-onboarding", full=False)
        owner_token = s.evaluate("() => localStorage.getItem('spl.token')")
        me_owner = req("GET", "/auth/me", owner_token)
        company_id = me_owner["company"]["id"]
        check("signed-up owner lands in the app", me_owner["company"]["name"] == COMPANY)
        sx.close()
    else:
        created = req("POST", "/public/signup", None, {"companyName": COMPANY, "ownerName": OWNER_NAME, "email": OWNER_EMAIL, "password": PASSWORD, "acceptTerms": True, "timezone": "America/Chicago"})
        owner_token = created["token"]; company_id = created["companyId"]

    print("COMPANY_ID", company_id, flush=True)
    sub = req("GET", "/billing", owner_token)
    # billing payload may wrap the subscription
    blob = json.dumps(sub)
    check("new company is on a 30-day trial", "trialing" in blob or "trial" in blob.lower())
    # confirm from the admin company list / raw if needed
    access = req("GET", "/auth/me", owner_token)
    # trial end via platform if admin can see the company
    companies = req("GET", "/platform/companies", admin)
    row = next((c for c in companies.get("companies", []) if c.get("id") == company_id or c.get("companyId") == company_id), None)
    if row:
        ends = row.get("trialEndsAt") or row.get("trial_ends_at")
        if ends:
            end = datetime.fromisoformat(ends.replace("Z", "+00:00"))
            now = datetime.now(timezone.utc)
            days = (end - now).total_seconds() / 86400
            check("trial ends in about 30 days", 29.5 <= days <= 30.5, f"days={days:.2f}")
        else:
            check("platform company row includes trial end", False, json.dumps(row)[:300])
    else:
        # still assert later from DB-backed alerts path; try billing
        check("admin can see the new signup company for trial check", False, "not in platform list")

    # Captured client email
    links = req("GET", "/platform/intake-links", admin)
    link_row = next((l for l in links["links"] if l.get("companyId") == company_id), None)
    check("signup created a waiting intake link bound to the company", link_row is not None and link_row["status"] in ("waiting", "opened") and link_row.get("source") == "signup")
    client_mails = [a for a in links["alerts"] if a.get("kind") == "client_link" and (a.get("to") == OWNER_EMAIL or (link_row and a.get("linkId") == link_row["id"]))]
    check("client setup email was captured and not sent", len(client_mails) >= 1 and client_mails[0]["status"] == "captured" and client_mails[0].get("from") == "michael@serviceprolink.io")
    mail = client_mails[0]
    check("email is written like a person and mentions the free first month and Stripe", mail["body"].startswith("Hi Jamie,") and "first month is free" in mail["body"] and "Stripe" in mail["body"] and "Michael" in mail["body"])
    check("email does not use the retired 24/48 line", "walk on it in 24" not in mail["body"].lower() and "drive on it in 48" not in mail["body"].lower())
    m = re.search(r"/intake/[A-Za-z0-9_-]{40,}", mail["body"])
    check("captured email contains the private form link", m is not None)
    link_url = API + m.group(0) if m and m.group(0).startswith("/intake/") else (m.group(0) if m and m.group(0).startswith("http") else None)
    if m and not m.group(0).startswith("http"):
        # body has full url from publicApiUrl
        m2 = re.search(r"https?://\S+/intake/[A-Za-z0-9_-]{40,}", mail["body"])
        link_url = m2.group(0).rstrip(".)") if m2 else (API + m.group(0))
    check("link is on the app's own server", bool(link_url) and "/intake/" in (link_url or ""))

    if WEB:
        adm_ctx = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.25)
        adm = adm_ctx.new_page()
        adm.goto(WEB + "/login", wait_until="domcontentloaded"); adm.evaluate("t => localStorage.setItem('spl.token', t)", admin)
        adm.goto(WEB + "/platform", wait_until="networkidle")
        adm.get_by_test_id("intake-email-preview").wait_for(timeout=15000)
        body_txt = adm.get_by_test_id("intake-email-body").inner_text()
        check("admin screen shows the captured client email", "Hi Jamie," in body_txt and OWNER_EMAIL in adm.inner_text("body") and "captured" in adm.inner_text("body").lower())
        shot(adm, "03-captured-client-email", full=True)

    # Fill the form
    cx = b.new_context(viewport={"width": 1100, "height": 900}, device_scale_factor=1.25)
    f = cx.new_page()
    f.goto(link_url, wait_until="networkidle")
    check("form page loads with the company prefilled", COMPANY in f.inner_text("body") and f.input_value("#business_email") == OWNER_EMAIL)
    shot(f, "04-form-opened-from-email", full=False)
    def nxt(): f.click("#nextBtn"); f.wait_for_timeout(250)
    f.fill("#legal_business_name", f"{COMPANY} LLC"); f.fill("#dba", COMPANY); f.fill("#ein", "123456789")
    f.select_option("#business_structure", "LLC"); f.fill("#years_in_business", "6")
    f.fill("#legal_address_line1", "100 Palafox St"); f.fill("#legal_address_line2", "Suite 4"); f.fill("#legal_city", "Pensacola"); f.select_option("#legal_state", "FL"); f.fill("#legal_postal_code", "32502")
    f.fill("#business_phone", "8505550123"); f.fill("#website", "https://example.com"); f.fill("#license_number", "CBC1234567")
    f.check("#shop_different"); f.fill("#shop_address_line1", "55 Shop Rd"); f.fill("#shop_city", "Gulf Breeze"); f.select_option("#shop_state", "FL"); f.fill("#shop_postal_code", "32561")
    nxt()
    f.fill("#a2p_title", "Owner"); f.fill("#a2p_mobile", "8505550188")
    f.check('input[name=use_estimates]'); f.check('input[name=use_invoices]'); f.check('input[name=use_reminders]'); f.check('input[name=marketing_texts][value=no]')
    f.fill("#opt_in_method", "Customers tick a box on our written estimate agreeing to receive texts about their job.")
    f.fill("#sample_message_1", "Hi Sam, this is ZZ Signup Coatings. Your estimate is ready. Reply STOP to unsubscribe.")
    f.fill("#sample_message_2", "Hi Sam, ZZ Signup Coatings is on the way. Reply STOP to unsubscribe.")
    nxt()
    f.set_input_files("#logo", LOGO); f.fill("#tagline", "Floors that last"); f.set_input_files("#work_photos", [LOGO])
    nxt()
    f.check('input[name=services][value="Concrete coating / garage floors"]'); f.select_option("#pricing_approach", "Per square foot")
    f.fill("#service_cities", "Pensacola, Gulf Breeze"); f.fill("#crew_size", "4")
    f.fill('#crewList .crew-row:nth-child(1) [name=crew_name]', OWNER_NAME); f.fill('#crewList .crew-row:nth-child(1) [name=crew_email]', OWNER_EMAIL)
    for i, (n, e, r) in enumerate([("Pat Office", f"zz-pat-{tag}@example.com", "Office"), ("Lee Lead", f"zz-lee-{tag}@example.com", "Crew lead"), ("Cam Crew", f"zz-cam-{tag}@example.com", "Crew")], start=2):
        f.click("#addCrew"); row = f"#crewList .crew-row:nth-child({i})"
        f.fill(row + " [name=crew_name]", n); f.fill(row + " [name=crew_email]", e); f.select_option(row + " [name=crew_role]", r)
    nxt()
    f.fill("#deposit_percent", "40")
    f.fill('#discountList .row3:nth-child(1) [name=disc_name]', "Military / first responder"); f.fill('#discountList .row3:nth-child(1) [name=disc_percent]', "10"); f.fill('#discountList .row3:nth-child(1) [name=disc_cap]', "500")
    f.fill("#payment_terms", "Balance is due the day the job is finished. We take card, bank transfer, check or cash.")
    f.fill("#care_note", "Light foot traffic after 24 hours, cars after 72 hours.")
    f.fill('#itemList .row3:nth-child(1) [name=item_name]', "Garage floor coating"); f.fill('#itemList .row3:nth-child(1) [name=item_price]', "7.25")
    f.click("#addItem"); f.fill('#itemList .row3:nth-child(2) [name=item_name]', "Crack repair"); f.select_option('#itemList .row3:nth-child(2) [name=item_unit]', "each"); f.fill('#itemList .row3:nth-child(2) [name=item_price]', "150")
    nxt()
    f.check('input[name=stripe_status][value=existing]'); f.wait_for_timeout(150)
    f.fill("#stripe_email", OWNER_EMAIL); f.check('input[name=pay_methods][value=both]'); f.check('input[name=pass_fee][value=yes]')
    shot(f, "05-form-stripe-step", full=False)
    nxt()
    f.fill("#booking_preferences", "Estimates Tue to Thu, office confirms."); f.check('input[name=lead_sources] >> nth=0')
    f.select_option("#gbp_status", index=1); f.select_option("#facebook_access_status", "will_invite"); f.check("#social_access_ack")
    nxt()
    f.check("#consent_a2p"); f.check("#consent_accuracy"); f.check("#consent_use")
    shot(f, "06-form-review", full=True)
    f.click("#nextBtn"); f.wait_for_selector("#thanks:not([hidden])", timeout=30000)
    thanks = f.inner_text("#thanks")
    check("thank-you says they can sign in with the signup password", "email and password you used when you signed up" in thanks and COMPANY in thanks)
    check("thank-you does not promise a new first sign-in link", "first sign-in link" not in thanks)
    shot(f, "07-form-thanks-existing-login", full=False)

    # Same company, form data transferred, trial unchanged, staff alerts captured
    after = req("GET", "/platform/intake-links", admin)
    submitted = next((l for l in after["links"] if l.get("companyId") == company_id), None)
    check("form applied to the same signed-up company", submitted is not None and submitted["status"] == "submitted" and submitted["companyId"] == company_id)
    staff = [a for a in after["alerts"] if a.get("kind") == "staff_alert" and a.get("intakeId") == submitted["intakeId"]]
    tos = sorted(a.get("to") or "" for a in staff)
    check("staff alerts captured for Michael, Leo and Sergio only, not sent", tos == ["leoduro.highlevel@gmail.com", "michael@serviceprolink.io", "sergio@goldsharksolutions.com"] and all(a["status"] == "captured" for a in staff))
    if WEB:
        adm.reload(wait_until="networkidle")
        shot(adm, "08-admin-staff-alerts-captured", full=True)

    # Owner password still works; payments carry Stripe choice
    login_ok = False
    try:
        sess = req("POST", "/auth/login", None, {"email": OWNER_EMAIL, "password": PASSWORD, "companyId": company_id})
        login_ok = bool(sess.get("token"))
        shot_token = sess["token"]
    except Exception as e:
        shot_token = owner_token
        print("login fallback", e, flush=True)
    check("owner can still sign in with the signup password", login_ok)
    ps = req("GET", "/settings/payments", shot_token)["settings"]
    check("payments settings carry the form's Stripe choice", ps["connectIntent"] == "existing" and ps["stripeEmail"] == OWNER_EMAIL and ps["acceptCard"] and ps["acceptAch"] and ps["passProcessingFees"])
    co = req("GET", "/settings/company", shot_token)["company"]
    check("company fields filled from the form", co["name"] == COMPANY and co["legalName"] == f"{COMPANY} LLC" and co["address1"] == "55 Shop Rd" and co["licenseNumber"] == "CBC1234567" and co["estimateDepositPercent"] == 40)
    if WEB:
        oc = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.25); o = oc.new_page()
        o.goto(WEB + "/login", wait_until="domcontentloaded"); o.evaluate("t => localStorage.setItem('spl.token', t)", shot_token)
        o.goto(WEB + "/onboarding?step=payments", wait_until="networkidle")
        o.get_by_test_id("onboarding-payments-step").wait_for(timeout=30000)
        shot(o, "09-owner-payments-from-form", full=True)
        o.goto(WEB + "/settings/billing", wait_until="networkidle"); o.wait_for_timeout(500)
        shot(o, "10-owner-billing-trial", full=True)
        o.goto(WEB + "/settings/payments", wait_until="networkidle"); o.wait_for_timeout(500)
        shot(o, "11-owner-settings-payments", full=True)
    b.close()

print(f"{sum(ok)}/{len(ok)} checks passed", flush=True)
raise SystemExit(0 if all(ok) else 1)
