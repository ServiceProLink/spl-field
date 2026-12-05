"""Demo-only end to end for the satellite pin fix, job type selector and Other (special flake). Throwaway estimate, nothing is sent.
Usage: API=... WEB=... SHOTS=dir python3 scripts/e2e/pinfix_demo.py   (prints the estimate id on the last line so it can be purged)"""
import json, os, re, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ["API"]; WEB = os.environ["WEB"]; SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None, raw=False):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    data = urllib.request.urlopen(r, timeout=120).read()
    return data if raw else json.loads(data)
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
owner = req("POST", "/auth/demo")["token"]
book = req("GET", "/price-book", owner)
flake = next(i for i in book["services"] if i["name"] == "Full-broadcast flake system")
est = req("POST", "/estimates", owner, {"firstName": "ZZ", "lastName": "Test (delete)", "phone": "850-555-0100", "email": "", "address1": "3128 Bay St", "city": "Gulf Breeze", "state": "FL", "postalCode": "32563", "summary": "Throwaway pin fix test, delete me", "jobTypes": ["garage"], "scheduledStart": None, "scheduledEnd": None, "assigneeUserId": None})["estimate"]
print("ESTIMATE_ID", est["id"], flush=True)
opt = est["options"][0]["id"]
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); ctx = b.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1.25)
    pg = ctx.new_page()
    locate_calls = []
    pg.on("request", lambda r: locate_calls.append(r.url) if "/geocode/locate" in r.url else None)
    pg.goto(WEB + "/login", wait_until="domcontentloaded"); pg.evaluate("t => localStorage.setItem('spl.token', t)", owner)
    pg.goto(WEB + f"/estimates/{est['id']}", wait_until="networkidle")

    # --- job type selector
    sec = pg.get_by_test_id("job-type-section"); sec.scroll_into_view_if_needed()
    check("job type chips show with Garage on", pg.get_by_test_id("job-type-garage").get_attribute("aria-pressed") == "true" and pg.get_by_test_id("job-type-pool_deck").count() == 1)
    pg.get_by_test_id("job-type-pool_deck").click(); pg.wait_for_timeout(600)
    pg.get_by_test_id("job-type-misc").click(); pg.get_by_test_id("job-type-other").wait_for()
    pg.get_by_test_id("job-type-other").fill("Boat shed floor"); pg.get_by_test_id("job-type-other").blur(); pg.wait_for_timeout(1200)
    got = req("GET", f"/estimates/{est['id']}", owner)["estimate"]
    check("job types saved on the estimate", got["jobTypes"] == ["garage", "pool_deck", "misc"] and got["jobTypeOther"] == "Boat shed floor", got["jobTypeLabel"])
    sec.scroll_into_view_if_needed(); pg.wait_for_timeout(300)
    if SHOTS: pg.screenshot(path=SHOTS + "/pinfix-02-job-type-selector.png")

    # --- Other (special flake)
    pg.get_by_label("Add from price book").select_option(flake["id"])
    pg.get_by_label("Color or flake option").click(); pg.get_by_test_id("other-flake-option").wait_for()
    check("Other (special flake) is the last choice in the list", pg.get_by_test_id("color-typeahead-list").locator("li").last.inner_text().startswith("Other (special flake)"))
    pg.get_by_test_id("other-flake-option").click(); pg.get_by_test_id("other-flake-name").wait_for()
    pg.get_by_test_id("other-flake-name").fill("Midnight Gold with silver accents")
    pg.get_by_test_id("add-line-qty").fill("480")
    if SHOTS:
        pg.get_by_test_id("add-line-qty").scroll_into_view_if_needed(); pg.wait_for_timeout(200); pg.screenshot(path=SHOTS + "/pinfix-03-other-flake-field.png")
    pg.get_by_role("button", name="Add line").click(); pg.wait_for_timeout(400)
    if SHOTS:
        pg.get_by_test_id("add-line-qty").scroll_into_view_if_needed(); pg.wait_for_timeout(200); pg.screenshot(path=SHOTS + "/pinfix-03b-other-flake-on-line.png")
    pg.get_by_role("button", name="Save lines").click(); pg.wait_for_timeout(1500)
    got = req("GET", f"/estimates/{est['id']}", owner)["estimate"]
    color = got["options"][0]["lines"][0]["color"]
    check("custom flake saved on the line", color == "Other (special flake): Midnight Gold with silver accents", color)
    # customer page + PDF + terms rules
    token = got["publicToken"]
    html = req("GET", f"/public/estimates/{token}/page", raw=True).decode()
    check("customer document shows Project type and the custom flake", "Project type" in html and "Garage, Pool deck, Misc / Other: Boat shed floor" in html and "Midnight Gold with silver accents" in html)
    check("no retired 24/48 walk/drive line anywhere in the document", not re.search(r"walk on it in 24|drive on it in 48|24 hours.{0,40}48 hours", html, re.I))
    pdf = req("GET", f"/public/estimates/{token}/document.pdf", raw=True)
    check("PDF renders (header ok) and has PROJECT TYPE", pdf[:4] == b"%PDF" and b"PROJECT TYPE" in pdf)

    # --- satellite pin: confirm step
    pg.get_by_test_id("open-satellite-measure").click(); pg.get_by_test_id("satellite-measure").wait_for(timeout=15000)
    pg.get_by_test_id("pin-banner").wait_for(timeout=15000)
    pg.wait_for_function("() => document.querySelectorAll('.leaflet-tile-loaded').length > 4", timeout=30000); pg.wait_for_timeout(1500)
    check("tracing locked and a strong warning shows for an estimated (Census range) pin", pg.get_by_test_id("trace-area").is_disabled() and "Check the pin" in pg.get_by_test_id("pin-banner").inner_text())
    if SHOTS: pg.screenshot(path=SHOTS + "/pinfix-01a-pin-confirm-warning.png")
    pg.get_by_test_id("confirm-pin").click(); pg.get_by_test_id("pin-confirmed").wait_for(timeout=10000)
    pin = req("GET", f"/estimates/{est['id']}/pin", owner)["pin"]
    check("confirm saved the pin near the Census point, not Birdseye Circle", pin and pin["status"] == "confirmed" and abs(pin["lat"] - 30.37457) < 0.0005 and abs(pin["lng"] + 87.09337) < 0.0005, str(pin))
    check("tracing unlocked", pg.get_by_test_id("trace-area").is_enabled())
    # drag the pin
    m = pg.get_by_test_id("house-pin").bounding_box()
    pg.mouse.move(m["x"] + 14, m["y"] + 30); pg.mouse.down(); pg.mouse.move(m["x"] + 14 + 70, m["y"] + 30 + 40, steps=10); pg.mouse.up(); pg.wait_for_timeout(1500)
    pin2 = req("GET", f"/estimates/{est['id']}/pin", owner)["pin"]
    check("dragging saves the new spot as 'moved'", pin2 and pin2["status"] == "moved" and (abs(pin2["lat"] - pin["lat"]) > 1e-5 or abs(pin2["lng"] - pin["lng"]) > 1e-5), str(pin2))
    check("banner says moved and saved", "moved and saved" in pg.get_by_test_id("pin-confirmed").inner_text())
    if SHOTS: pg.screenshot(path=SHOTS + "/pinfix-01b-pin-dragged-saved.png")
    # reopen: saved pin is used, no geocode lookup
    pg.get_by_role("button", name="Close").click(); pg.wait_for_timeout(500)
    locate_calls.clear()
    pg.get_by_test_id("open-satellite-measure").click(); pg.get_by_test_id("pin-confirmed").wait_for(timeout=15000); pg.wait_for_timeout(500)
    check("reopening uses the saved pin with no address lookup", len(locate_calls) == 0 and "moved and saved" in pg.get_by_test_id("pin-confirmed").inner_text(), str(locate_calls))
    if SHOTS:
        pg.wait_for_function("() => document.querySelectorAll('.leaflet-tile-loaded').length > 4", timeout=30000); pg.wait_for_timeout(1200); pg.screenshot(path=SHOTS + "/pinfix-01c-reopened-saved-pin.png")
    b.close()
print("RESULT", "ALL PASS" if all(ok) else f"{ok.count(False)} FAILED", flush=True)
