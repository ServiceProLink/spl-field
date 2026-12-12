"""Customer estimate look: online estimate page (desktop + mobile), estimate email, text message and PDF, rendered from the
demo's sample estimate EST-1205 (made-up customer Jordan Sample). Nothing is sent: the email and text come from
GET /estimates/:id/send-preview, which records nothing. Also checks no cost/profit text and no signature line.
Also checks the Fortress money rules on EST-1205: 10% military / first responder discount up to $500 per option and a 50%
deposit of the chosen option total, the text has no separate terms link, and Settings shows the editable fields.
Usage: API=... WEB=... SHOTS=dir [SUFFIX=-v2] python3 scripts/e2e/estimate_customer_view.py"""
import json, os, re, subprocess, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "/tmp")
TOKEN = os.environ.get("TOKEN", "pubdemo1205"); EST = os.environ.get("EST", "est_demo_1205"); SFX = os.environ.get("SUFFIX", "")
def shot(name): return f"{SHOTS}/{name}{SFX}.png"
COST = re.compile(r"unit cost|total cost|\bcost\b|profit|\$?2\.38\b|\$?0\.4667|3\.1416", re.I)
SIG = re.compile(r"signature:|signature line|sign here|signed by|_{6,}", re.I)
OLD_CURE = re.compile(r"walk on (?:the floor|it) (?:after|in) 24|drive on it (?:after|in) 48", re.I)
def req(m, p, t=None):
    r = urllib.request.Request(API + p, method=m, headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
tok = req("POST", "/auth/demo")["token"]
preview = req("GET", f"/estimates/{EST}/send-preview", tok)
check("preview outbound blocked", preview["outbound"] == "blocked", preview["outbound"])
check("email/text have no cost, signature or old cure wording", not COST.search(preview["email"]["html"] + preview["text"]["body"]) and not SIG.search(preview["email"]["html"]) and not OLD_CURE.search(preview["email"]["html"] + preview["text"]["body"]))
sms_body = preview["text"]["body"]
check("text links to the approval page", f"/e/{TOKEN}" in sms_body, sms_body.replace("\n", " | "))
check("text has no terms link, no prices, under 320 chars, STOP footer", "terms" not in sms_body.lower() and "$" not in sms_body and len(sms_body) < 320 and "Reply STOP to opt out" in sms_body, str(len(sms_body)))
email_html = preview["email"]["html"]
check("email: both options discounted 10% (max $500) with 50% deposits", all(x in email_html for x in ["Military / First responder discount (10%)", "-$312.00", "-$384.00", "$2,808.00", "$3,456.00", "Deposit due at approval (50%)", "$1,404.00", "$1,728.00"]) and "Veteran" not in email_html)
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"])
    # Desktop customer page
    d = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.5).new_page()
    d.goto(f"{WEB}/e/{TOKEN}", wait_until="networkidle"); d.get_by_test_id("approve-button").wait_for(timeout=30000); d.wait_for_timeout(1500)
    frame = d.frame_locator("iframe[title='Your estimate']")
    body = frame.locator("body").inner_text()
    check("page shows estimate number, valid until, discount, total", all(s.lower() in body.lower() for s in ["EST-1205", "Valid until", "Military / First responder discount (10%)", "Option total"]), body[:200].replace("\n", " | "))
    check("page: option 1 -$312.00 / $2,808.00 / deposit $1,404.00; option 2 -$384.00 / $3,456.00 / deposit $1,728.00", all(x in body for x in ["-$312.00", "$2,808.00", "$1,404.00", "-$384.00", "$3,456.00", "$1,728.00"]))
    pay = body[body.find("Payment"):body.find("After your install")]
    check("page Payment: 50% of the option you choose, no placeholder", "50% of the option you choose" in pay and "[" not in pay and "Placeholder" not in body, pay.replace("\n", " | "))
    check("approve area deposit follows the chosen option", "(50%): $1,404.00" in d.get_by_test_id("approve-deposit").inner_text(), d.get_by_test_id("approve-deposit").inner_text())
    check("page has no cost, signature or old cure wording", not COST.search(body) and not SIG.search(body) and not OLD_CURE.search(body))
    check("cure times exact", "Light foot traffic: 24 hours" in body and "Lightweight items: 24 hours" in body and "Full use: 48–72 hours" in body)
    check("approve button + fine print with terms link", d.get_by_test_id("approve-button").inner_text().strip() == "Approve estimate" and "Terms and Conditions" in d.get_by_test_id("approve-fine-print").inner_text())
    d.screenshot(path=shot("03-customer-estimate-desktop"), full_page=True)
    # Mobile customer page (iPhone-size)
    mctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True, user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
    m = mctx.new_page()
    m.goto(f"{WEB}/e/{TOKEN}", wait_until="networkidle"); m.get_by_test_id("approve-button").wait_for(timeout=30000); m.wait_for_timeout(1500)
    check("mobile sticky approve bar", m.get_by_test_id("sticky-approve").is_visible())
    width = m.evaluate("() => document.documentElement.scrollWidth")
    check("mobile: no sideways scroll", width <= 391, str(width))
    m.screenshot(path=shot("04-customer-estimate-mobile-top"))
    m.screenshot(path=shot("05-customer-estimate-mobile-full"), full_page=True)
    mframe = m.frame_locator("iframe[title='Your estimate']")
    mframe.locator(".totals").first.scroll_into_view_if_needed(); m.wait_for_timeout(500)
    m.screenshot(path=shot("04b-customer-estimate-mobile-totals"))
    # Pick option 2 and check the approve area and sticky bar switch to its deposit.
    m.get_by_test_id("approve-button").scroll_into_view_if_needed(); m.wait_for_timeout(300)
    m.locator("input[type=radio]").nth(1).check(force=True); m.wait_for_timeout(300)
    check("option 2 chosen: deposit $1,728.00 (50%) in approve area and sticky bar", "$1,728.00" in m.get_by_test_id("approve-deposit").inner_text() and "$1,728.00" in m.get_by_test_id("sticky-deposit").inner_text())
    m.locator("input[type=radio]").nth(0).check(force=True); m.wait_for_timeout(300)
    check("sticky bar shows option 1 deposit", "(50%) $1,404.00" in m.get_by_test_id("sticky-deposit").inner_text(), m.get_by_test_id("sticky-deposit").inner_text())
    m.get_by_test_id("approve-button").scroll_into_view_if_needed(); m.wait_for_timeout(500)
    m.screenshot(path=shot("06-customer-estimate-mobile-approve"))
    # Email as an inbox would render it (desktop and phone widths)
    e = b.new_context(viewport={"width": 720, "height": 900}, device_scale_factor=1.5).new_page()
    e.set_content(preview["email"]["html"], wait_until="networkidle"); e.wait_for_timeout(800)
    e.screenshot(path=shot("01-estimate-email"), full_page=True)
    em = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3).new_page()
    em.set_content(preview["email"]["html"], wait_until="networkidle"); em.wait_for_timeout(800)
    em.screenshot(path=shot("01b-estimate-email-phone"), full_page=True)
    # Text message as a phone shows it
    t = b.new_context(viewport={"width": 390, "height": 560}, device_scale_factor=3).new_page()
    sms = preview["text"]["body"]
    def linkify(s): return re.sub(r"(https?://\S+)", r'<span style="color:#0a60ff;text-decoration:underline">\1</span>', s.replace("&", "&amp;").replace("<", "&lt;"))
    t.set_content(f"""<html><body style="margin:0;font-family:-apple-system,Helvetica,Arial,sans-serif;background:#fff">
      <div style="padding:14px 16px 10px;border-bottom:1px solid #e5e5ea;text-align:center"><div style="width:44px;height:44px;border-radius:50%;background:#c7c7cc;margin:0 auto 4px"></div>
      <div style="font-size:12px;color:#111">(850) 555-0100</div><div style="font-size:11px;color:#8e8e93">Text Message · Today 8:45 PM</div></div>
      <div style="padding:16px"><div style="max-width:300px;background:#e9e9eb;border-radius:18px;padding:10px 14px;font-size:15px;line-height:1.3;white-space:pre-wrap;word-break:break-word;color:#111">{linkify(sms)}</div>
      <div style="font-size:11px;color:#8e8e93;margin-top:8px">Preview only. Outbound is off, nothing was sent. {len(sms)} characters.</div></div></body></html>""")
    t.screenshot(path=shot("02-estimate-text-message"), full_page=True)
    # Office Settings: editable deposit and discount fields (demo login only)
    sp = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.5).new_page()
    sp.goto(WEB + "/login", wait_until="domcontentloaded"); sp.evaluate("t => localStorage.setItem('spl.token', t)", tok)
    sp.goto(WEB + "/settings", wait_until="networkidle"); box = sp.get_by_test_id("estimate-money-settings"); box.wait_for(timeout=30000)
    deposit = sp.locator("input[name=estimateDepositPercent]").input_value()
    name = sp.get_by_test_id("discount-type-name").first.input_value()
    value = sp.get_by_test_id("discount-type-value").first.input_value()
    cap = sp.get_by_test_id("discount-type-cap").first.input_value()
    kind = sp.get_by_test_id("discount-type-kind").first.input_value()
    on = sp.get_by_test_id("discount-type-enabled").first.is_checked()
    check("Settings shows 50% deposit and Military / First responder 10% capped at $500", deposit == "50" and "First responder" in name and value == "10" and cap == "500" and kind == "percent" and on, f"{deposit} {name} {kind} {value} {cap} {on}")
    box.scroll_into_view_if_needed(); sp.wait_for_timeout(300)
    sp.screenshot(path=shot("08-settings-deposit-discount"))
    box.screenshot(path=shot("08b-settings-deposit-discount-fields"))
    b.close()
pdf = urllib.request.urlopen(f"{API}/public/estimates/{TOKEN}/document.pdf", timeout=60).read()
pdf_path = f"{SHOTS}/EST-1205-sample{SFX}.pdf"
open(pdf_path, "wb").write(pdf)
subprocess.run(["pdftoppm", "-png", "-r", "110", pdf_path, f"{SHOTS}/07-estimate-pdf"], check=True)
if SFX:
    for f in os.listdir(SHOTS):
        mm = re.fullmatch(r"07-estimate-pdf-(\d+)\.png", f)
        if mm: os.replace(f"{SHOTS}/{f}", f"{SHOTS}/07-estimate-pdf-{mm.group(1)}{SFX}.png")
txt = subprocess.run(["pdftotext", "-layout", pdf_path, "-"], capture_output=True, text=True).stdout
check("PDF: 10% discounts and 50% deposits, no placeholder", all(x in txt for x in ["-$312.00", "-$384.00", "$2,808.00", "$3,456.00", "$1,404.00", "$1,728.00", "Deposit due at approval (50%)", "50% of the option you choose"]) and "Placeholder" not in txt)
check("PDF readable with totals, no cost/signature", "EST-1205" in txt and "total" in txt.lower() and not COST.search(txt) and not SIG.search(txt))
print(f"{sum(ok)}/{len(ok)} passed"); raise SystemExit(0 if all(ok) else 1)
