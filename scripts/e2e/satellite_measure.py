"""Measure from satellite: open the tool on a sample estimate, trace two areas on the imagery, edit a corner, delete/re-add,
save, apply the total to the flake line qty, and check the job reads the saved areas. Sample address/customer only.
Usage: API=... WEB=... [SHOTS=dir] python3 scripts/e2e/satellite_measure.py"""
import json, os, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
owner = req("POST", "/auth/demo")["token"]
crew = req("POST", "/auth/demo?as=crew")["token"]
book = req("GET", "/price-book", owner)
flake = next(i for i in book["services"] if i["name"] == "Full-broadcast flake system")
est = req("POST", "/estimates", owner, {"firstName": "Sample", "lastName": "Satellite", "phone": "850-555-0123", "email": "", "address1": "400 S Palafox St", "city": "Pensacola", "state": "FL", "postalCode": "32502", "summary": "Sample: driveway and patio, measured from satellite", "scheduledStart": None, "scheduledEnd": None, "assigneeUserId": None})["estimate"]
opt = est["options"][0]["id"]
req("PATCH", f"/estimates/{est['id']}", owner, {"optionId": opt, "lines": [{"kind": "service", "itemId": flake["id"], "name": flake["name"], "unit": "sq ft", "qty": 1, "unitPrice": flake["unitPrice"], "color": "Domino"}]})
def num(text):
    return float(text.replace("sq ft", "").replace(",", "").strip())
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); ctx = b.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1.25)
    pg = ctx.new_page()
    pg.goto(WEB + "/login", wait_until="domcontentloaded"); pg.evaluate("t => localStorage.setItem('spl.token', t)", owner)
    pg.goto(WEB + f"/estimates/{est['id']}", wait_until="networkidle")
    pg.get_by_test_id("open-satellite-measure").click()
    pg.get_by_test_id("satellite-measure").wait_for(timeout=15000)
    pg.wait_for_function("() => document.querySelectorAll('.leaflet-tile-loaded').length > 4", timeout=30000)
    check("satellite imagery tiles load at the job address", pg.locator(".leaflet-tile-loaded").count() > 4)
    check("tracing is locked until the pin is confirmed", pg.get_by_test_id("trace-area").is_disabled() and pg.get_by_test_id("pin-banner").count() == 1)
    pg.get_by_test_id("confirm-pin").click(); pg.get_by_test_id("pin-confirmed").wait_for(timeout=10000)
    check("confirming the pin unlocks tracing", pg.get_by_test_id("trace-area").is_enabled())
    check("garage note shows", "Interior garage size" in pg.get_by_test_id("garage-note").inner_text())
    box = pg.get_by_test_id("satellite-map").bounding_box(); cx = box["x"] + box["width"] / 2; cy = box["y"] + box["height"] / 2
    def trace(kind, pts):
        pg.get_by_label("Area type").select_option(kind)
        pg.get_by_test_id("trace-area").click()
        for dx, dy in pts:
            pg.mouse.click(cx + dx, cy + dy); pg.wait_for_timeout(120)
        pg.get_by_test_id("finish-area").click(); pg.wait_for_timeout(300)
    trace("driveway", [(-160, -40), (-80, -40), (-80, 100), (-160, 100)])
    trace("patio", [(40, -110), (110, -110), (110, -50), (40, -50)])
    rows = pg.get_by_test_id("area-row")
    check("two traced areas listed", rows.count() == 2)
    a1 = num(pg.get_by_test_id("area-sqft").nth(0).inner_text()); a2 = num(pg.get_by_test_id("area-sqft").nth(1).inner_text())
    total = num(pg.get_by_test_id("measure-total").inner_text().replace("Total", ""))
    check("per-area sq ft and total add up", a1 > 200 and a2 > 100 and abs(total - (a1 + a2)) <= 1.0, f"{a1} + {a2} = {total}")
    # edit corners: drag one handle outward, area grows
    rows.nth(0).get_by_role("button", name="Edit corners").click(); pg.wait_for_timeout(300)
    h = pg.get_by_test_id("measure-handle").nth(1).bounding_box()
    pg.mouse.move(h["x"] + 7, h["y"] + 7); pg.mouse.down(); pg.mouse.move(h["x"] + 47, h["y"] + 7, steps=8); pg.mouse.up(); pg.wait_for_timeout(300)
    a1b = num(pg.get_by_test_id("area-sqft").nth(0).inner_text())
    check("dragging a corner updates that area's sq ft", a1b > a1, f"{a1} -> {a1b}")
    rows.nth(0).get_by_role("button", name="Done editing").click()
    # delete then re-trace a pool deck
    trace("pool_deck", [(40, 20), (90, 20), (90, 60), (40, 60)])
    check("third area added", pg.get_by_test_id("area-row").count() == 3)
    pg.get_by_test_id("area-row").nth(2).get_by_role("button", name="Delete").click()
    check("delete removes the area", pg.get_by_test_id("area-row").count() == 2)
    pg.get_by_role("button", name="Save areas").click(); pg.wait_for_timeout(800)
    saved = req("GET", f"/estimates/{est['id']}/measurements", owner)
    total = num(pg.get_by_test_id("measure-total").inner_text().replace("Total", ""))
    check("areas saved with the estimate (server sq ft matches screen)", len(saved["areas"]) == 2 and abs(saved["totalSqFt"] - total) <= 1, f"{saved['totalSqFt']} vs {total}")
    if SHOTS:
        pg.wait_for_timeout(2500); pg.screenshot(path=SHOTS + "/satellite-01-traced-areas.png")
    pg.get_by_test_id("apply-target").select_option("line:0")
    pg.get_by_test_id("apply-measure").click()
    pg.get_by_test_id("satellite-measure").wait_for(state="detached", timeout=15000); pg.wait_for_timeout(800)
    e2 = req("GET", f"/estimates/{est['id']}", owner)["estimate"]
    line = e2["options"][0]["lines"][0]
    check("flake line qty = measured total, price and color kept", line["qty"] == saved["totalSqFt"] and line["unitPrice"] == flake["unitPrice"] and line["color"] == "Domino", f"qty {line['qty']}")
    body = pg.locator("body").inner_text()
    check("estimate page shows the applied note and new qty", "from satellite" in body and pg.locator(f"input[value='{int(line['qty'])}']").count() + pg.get_by_text(str(int(line["qty"]))).count() > 0)
    if SHOTS:
        pg.get_by_text("Line items").first.scroll_into_view_if_needed(); pg.wait_for_timeout(300)
        pg.screenshot(path=SHOTS + "/satellite-02-applied-to-estimate.png")
    # reopen: saved areas come back
    pg.get_by_test_id("open-satellite-measure").click(); pg.wait_for_timeout(1500)
    check("reopening shows the saved areas", pg.get_by_test_id("area-row").count() == 2)
    if SHOTS:
        pg.wait_for_function("() => document.querySelectorAll('.leaflet-tile-loaded').length > 4", timeout=30000); pg.wait_for_timeout(800)
        pg.screenshot(path=SHOTS + "/satellite-03-reopened.png")
    pg.get_by_role("button", name="Close").click()
    # phone view
    m = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    mp = m.new_page(); mp.goto(WEB + "/login", wait_until="domcontentloaded"); mp.evaluate("t => localStorage.setItem('spl.token', t)", owner)
    mp.goto(WEB + f"/estimates/{est['id']}", wait_until="networkidle"); mp.get_by_test_id("open-satellite-measure").click()
    mp.wait_for_function("() => document.querySelectorAll('.leaflet-tile-loaded').length > 4", timeout=30000); mp.wait_for_timeout(1000)
    check("phone layout shows map and list", mp.get_by_test_id("area-row").count() == 2)
    if SHOTS: mp.screenshot(path=SHOTS + "/satellite-04-phone.png")
    b.close()
# job reads the areas, crew can't apply
job = req("POST", f"/estimates/{est['id']}/copy", owner)
jm = req("GET", f"/jobs/{job['jobId']}/measurements", owner)
check("job created from the estimate reads the same areas", len(jm["areas"]) == 2)
try:
    req("POST", f"/estimates/{est['id']}/measurements/apply", crew, {"optionId": opt, "lineIndex": 0}); code = 200
except urllib.error.HTTPError as e:
    code = e.code
check("crew can't apply to estimate lines", code in (403, 404), str(code))
print(f"{sum(ok)}/{len(ok)} passed")
raise SystemExit(0 if all(ok) else 1)
