"""Estimate / customer / job map: Leaflet + OSM pin, keyless Directions and Open in Maps links, and the
'Add an address' empty state. Creates sample estimates only (a public landmark address and a no-address one).
Usage: API=... WEB=... [SHOTS=dir] python3 scripts/e2e/estimate_map.py"""
import json, os, sys, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
# Public landmark (Pensacola Beach Gulf Pier), not a customer.
LINE = {"address1": "41 Via De Luna Dr", "city": "Pensacola Beach", "state": "FL", "postalCode": "32561"}
with_addr = req("POST", "/estimates", tok, {"firstName": "Sample", "lastName": "MapPin", **LINE})["estimate"]
no_addr = req("POST", "/estimates", tok, {"firstName": "Sample", "lastName": "NoAddress"})["estimate"]
full = "41 Via De Luna Dr, Pensacola Beach, FL 32561"
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
def reset_scroll(pg):
    pg.evaluate("() => { for (const el of document.querySelectorAll('*')) if (el.scrollTop) el.scrollTop = 0; window.scrollTo(0, 0); }")
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); pg = b.new_page(viewport={"width": 1528, "height": 839}, device_scale_factor=1.25)
    pg.goto(WEB + "/", wait_until="networkidle")
    pg.goto(f"{WEB}/estimates/{with_addr['id']}", wait_until="networkidle")
    m = pg.locator("[data-testid=address-map]")
    m.wait_for(timeout=15000)
    pg.locator("[data-testid=address-map-pin]").wait_for(timeout=20000)
    check("pin shown", pg.locator("[data-testid=address-map-pin]").count() == 1)
    pg.wait_for_function("() => [...document.querySelectorAll('.leaflet-tile-loaded')].length > 0", timeout=20000)
    check("OSM tiles loaded", pg.locator(".leaflet-tile-loaded").count() > 0)
    check("placeholder gone", pg.get_by_text("Location on", exact=True).count() == 0)
    d = m.locator("[data-testid=map-directions]").get_attribute("href"); o = m.locator("[data-testid=map-open]").get_attribute("href")
    check("Directions link", d == "https://www.google.com/maps/dir/?api=1&destination=" + urllib.parse.quote(full, safe=""), d)
    check("Open in Maps link", o.startswith("https://www.google.com/maps/search/?api=1&query="), o)
    check("no API key in links", "key=" not in d + o)
    check("exact (not approximate)", "approximate" not in m.inner_text().lower(), m.inner_text().replace("\n", " | "))
    pg.wait_for_timeout(1200); reset_scroll(pg)
    if SHOTS: pg.screenshot(path=f"{SHOTS}/11-estimate-map.png")
    pg.goto(f"{WEB}/estimates/{no_addr['id']}", wait_until="networkidle")
    e = pg.locator("[data-testid=address-map-empty]"); e.wait_for(timeout=15000)
    check("empty state", "Add an address to see the map" in e.inner_text())
    check("no directions on empty", pg.locator("[data-testid=map-directions]").count() == 0)
    reset_scroll(pg)
    if SHOTS: pg.screenshot(path=f"{SHOTS}/12-estimate-map-no-address.png")
    # Customer page shows the same map.
    cid = with_addr["customer"]["id"]
    pg.goto(f"{WEB}/customers/{cid}", wait_until="networkidle")
    pg.locator("[data-testid=address-map-pin]").wait_for(timeout=20000)
    check("customer page map", pg.locator("[data-testid=map-directions]").count() == 1)
    pg.wait_for_timeout(1200); reset_scroll(pg)
    if SHOTS: pg.screenshot(path=f"{SHOTS}/13-customer-map.png")
    # Job page: copy the estimate to a job, then check the job-site map.
    job = req("POST", f"/estimates/{with_addr['id']}/copy", tok)
    if job.get("jobId"):
        pg.goto(f"{WEB}/jobs/{job['jobId']}", wait_until="networkidle")
        pg.locator("[data-testid=address-map-pin]").wait_for(timeout=20000)
        check("job page map", pg.locator("[data-testid=map-directions]").count() == 1)
        pg.wait_for_timeout(1200); reset_scroll(pg)
        if SHOTS: pg.screenshot(path=f"{SHOTS}/14-job-map.png")
    else:
        check("job created for job map", False, json.dumps(job)[:200])
    # Seeded sample address (made up) — must not show as exact.
    seeded = next((x for x in req("GET", "/estimates", tok)["estimates"] if (x.get("customer") or {}).get("address1") == "7 Demo Ct"), None)
    if seeded:
        pg.goto(f"{WEB}/estimates/{seeded['id']}", wait_until="networkidle"); pg.wait_for_timeout(5000)
        txt = pg.locator("[data-testid=address-map]").inner_text().lower()
        check("made-up address is approximate or unplaced, never exact", "approximate" in txt or "couldn't place" in txt, txt.replace("\n", " | "))
    b.close()
print("RESULT", sum(ok), "/", len(ok)); sys.exit(0 if all(ok) else 1)
