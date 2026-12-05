"""Customer payment screen with processing fees on the demo estimate EST-1205 (made-up Jordan Sample).
Checks: fee settings stored (public JSON), estimate Payment section (page/email/PDF) lists methods + rates with no fee
dollars, and after approving Option 1 the deposit payment box shows card $1,404.00 + $42.25 = $1,446.25 (the fee is grossed up so the company nets the full $1,404), ACH + $5.00 =
$1,409.00, and cash/check with no fee. The server quote (POST .../deposit/checkout, demo mode records nothing) must match.
NOTE: approves EST-1205 on the target server (demo data; the demo API reseeds on restart). No payment is submitted.
Usage: API=... WEB=... SHOTS=dir [SUFFIX=-v3] python3 scripts/e2e/estimate_payment_fees.py"""
import json, os, re, subprocess, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "/tmp")
TOKEN = os.environ.get("TOKEN", "pubdemo1205"); EST = os.environ.get("EST", "est_demo_1205"); OPT = os.environ.get("OPT", "opt_demo_1205_a"); SFX = os.environ.get("SUFFIX", "")
COST = re.compile(r"unitCost|unit_cost|\"cost\":|unit cost|profit", re.I)
def shot(name): return f"{SHOTS}/{name}{SFX}.png"
def req(m, p, t=None, body=None):
    r = urllib.request.Request(API + p, method=m, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)

pub = req("GET", f"/public/estimates/{TOKEN}")
p = pub["payments"]
check("public JSON: card, ACH, cash, check accepted; customer pays fee; rates stored", p["acceptCard"] and p["acceptAch"] and p.get("acceptCash") and p.get("acceptCheck") and p["fees"]["passFees"] and p["fees"]["card"]["percent"] == 2.9 and p["fees"]["card"]["fixed"] == 0.3 and p["fees"]["ach"]["percent"] == 0.8 and p["fees"]["ach"]["cap"] == 5, json.dumps(p["fees"]))
check("public JSON has no cost/profit fields", not COST.search(json.dumps({**pub, "estimate": {**pub["estimate"], "terms": None}})))
tok = req("POST", "/auth/demo")["token"]
preview = req("GET", f"/estimates/{EST}/send-preview", tok)
METHODS = "We accept credit card, ACH bank transfer, cash or check."
FEE_LINE = "A processing fee applies to credit card and ACH payments: credit card 2.9% + $0.30; ACH 0.8% (max $5.00) of the amount paid."
check("email Payment section: methods, rates, cash/check no fee, no fee dollars", METHODS in preview["email"]["html"] and FEE_LINE in preview["email"]["html"] and "Cash and check have no fee." in preview["email"]["html"] and "$42.25" not in preview["email"]["html"])
check("text still has no terms link", "terms" not in preview["text"]["body"].lower(), preview["text"]["body"].replace("\n", " | "))
pdf = urllib.request.urlopen(f"{API}/public/estimates/{TOKEN}/document.pdf", timeout=60).read()
pdf_path = f"{SHOTS}/EST-1205-sample{SFX}.pdf"; open(pdf_path, "wb").write(pdf)
txt = subprocess.run(["pdftotext", "-layout", pdf_path, "-"], capture_output=True, text=True).stdout
flat = re.sub(r"\s+", " ", txt)
check("PDF Payment: methods + rates + no fee for cash/check, no fee dollars", METHODS in flat and "credit card 2.9% + $0.30; ACH 0.8% (max $5.00)" in flat and "Cash and check have no fee." in flat and "42.25" not in flat)
subprocess.run(["pdftoppm", "-png", "-r", "110", pdf_path, f"{SHOTS}/10-estimate-pdf"], check=True)
for f in os.listdir(SHOTS):
    mm = re.fullmatch(r"10-estimate-pdf-(\d+)\.png", f)
    if mm: os.replace(f"{SHOTS}/{f}", f"{SHOTS}/10-estimate-pdf-{mm.group(1)}{SFX}.png")

with sync_playwright() as pw:
    b = pw.chromium.launch(args=["--disable-http2"])
    e = b.new_context(viewport={"width": 720, "height": 900}, device_scale_factor=1.5).new_page()
    e.set_content(preview["email"]["html"], wait_until="networkidle"); e.wait_for_timeout(600)
    e.screenshot(path=shot("11-estimate-email-payment"), full_page=True)
    d = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.5).new_page()
    d.goto(f"{WEB}/e/{TOKEN}", wait_until="networkidle"); d.get_by_test_id("approve-button").wait_for(timeout=30000); d.wait_for_timeout(1200)
    body = d.frame_locator("iframe[title='Your estimate']").locator("body").inner_text()
    check("customer page Payment section lists methods and rates", METHODS in body and "credit card 2.9% + $0.30; ACH 0.8% (max $5.00)" in body and "Cash and check have no fee." in body and "$42.25" not in body)
    d.frame_locator("iframe[title='Your estimate']").locator("[data-payment-methods]").scroll_into_view_if_needed(); d.wait_for_timeout(300)
    d.screenshot(path=shot("12-customer-estimate-payment-section"))

    # Approve Option 1 (demo data) so the deposit payment box appears.
    req("POST", f"/public/estimates/{TOKEN}/approve", None, {"optionId": OPT})
    for method, fee, total in [("card", 42.25, 1446.25), ("ach", 5.0, 1409.0)]:
        q = req("POST", f"/public/estimates/{TOKEN}/deposit/checkout", None, {"method": method, "processingFee": 0, "total": 1})
        check(f"server quote {method}: 1404.00 + {fee:.2f} = {total:.2f} (client fee ignored)", (q["amount"], q["processingFee"], q["total"]) == (1404, fee, total), json.dumps(q))
    def pay_shots(page, prefix):
        page.goto(f"{WEB}/e/{TOKEN}", wait_until="networkidle"); page.get_by_test_id("pay-breakdown").wait_for(timeout=30000); page.wait_for_timeout(600)
        box = page.locator("form:has([data-testid=pay-breakdown])")
        results = {}
        for method in ["card", "ach", "cash", "check"]:
            page.get_by_test_id(f"pay-method-{method}").click(); page.wait_for_timeout(250)
            results[method] = (page.get_by_test_id("pay-amount").inner_text(), page.get_by_test_id("pay-fee").inner_text(), page.get_by_test_id("pay-total").inner_text(),
                               page.get_by_test_id("pay-submit").inner_text() if page.get_by_test_id("pay-submit").count() else "", page.get_by_test_id("pay-office-note").inner_text() if page.get_by_test_id("pay-office-note").count() else "")
            box.scroll_into_view_if_needed(); page.wait_for_timeout(200)
            page.screenshot(path=shot(f"{prefix}-{method}"))
        return results
    r = pay_shots(d, "13-payment-desktop")
    check("desktop card: $1,404.00 + $42.25 = $1,446.25, Pay (DEMO) $1,446.25", r["card"][:3] == ("$1,404.00", "$42.25", "$1,446.25") and "$1,446.25" in r["card"][3], str(r["card"]))
    check("desktop ACH: $1,404.00 + $5.00 = $1,409.00", r["ach"][:3] == ("$1,404.00", "$5.00", "$1,409.00") and "$1,409.00" in r["ach"][3], str(r["ach"]))
    check("desktop cash/check: no fee, amount due $1,404.00, no Pay button, pay the office", all(r[m][1] == "No fee" and r[m][2] == "$1,404.00" and not r[m][3] and "No processing fee" in r[m][4] for m in ["cash", "check"]), str(r["cash"]))
    mctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
    m = mctx.new_page()
    rm = pay_shots(m, "14-payment-mobile")
    check("mobile card/ACH/cash/check same numbers", rm["card"][:3] == ("$1,404.00", "$42.25", "$1,446.25") and rm["ach"][:3] == ("$1,404.00", "$5.00", "$1,409.00") and rm["cash"][1] == "No fee" and rm["check"][1] == "No fee")
    check("mobile: no sideways scroll", m.evaluate("() => document.documentElement.scrollWidth") <= 391)
    # Settings > Payments
    sp = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.5).new_page()
    sp.goto(WEB + "/login", wait_until="domcontentloaded"); sp.evaluate("t => localStorage.setItem('spl.token', t)", tok)
    sp.goto(WEB + "/settings/payments", wait_until="networkidle"); fees = sp.get_by_test_id("processing-fee-settings"); fees.wait_for(timeout=30000)
    vals = [sp.locator(f"input[name={n}]").input_value() for n in ["cardFeePercent", "cardFeeFixed", "achFeePercent", "achFeeCap"]]
    on = [sp.locator(f"input[name={n}]").is_checked() for n in ["passProcessingFees", "acceptCash", "acceptCheck"]]
    check("Settings > Payments: 2.9 / 0.30 / 0.8 / 5.00, pass-through on, cash and check on", vals == ["2.9", "0.30", "0.8", "5.00"] and all(on), f"{vals} {on}")
    fees.scroll_into_view_if_needed(); sp.wait_for_timeout(300)
    sp.screenshot(path=shot("15-settings-payments-fees"), full_page=True)
    b.close()
print(f"{sum(ok)}/{len(ok)} passed"); raise SystemExit(0 if all(ok) else 1)
