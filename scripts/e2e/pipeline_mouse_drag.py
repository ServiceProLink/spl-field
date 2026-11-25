"""Regression check: a mouse drag from New Lead to First Contact must stick, wherever in the
target column the button is released (header, a card's name/link, its "Move to" row, gaps).

Before the fix, native HTML5 drag-and-drop made real browsers cancel the drop when it was released
over a card's text in the target column, so the card sprang back. The board now uses pointer
events for every pointer type.

Uses a real OS-level mouse (xdotool on an X display, headed Chrome) when XD is set, since
Playwright's own mouse drag does not reproduce browser drop cancellation. Sample data only.

Usage: API=http://localhost:4310 WEB=http://localhost:4311 [XD=:77] python3 scripts/e2e/pipeline_mouse_drag.py
"""
import json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

API = os.environ.get("API", "http://localhost:4310")
WEB = os.environ.get("WEB", "http://localhost:4311")
XD = os.environ.get("XD")
OFFSETS = [50, 95, 115, 140, 190, 300]  # px below the top of the First Contact column

def req(method, path, token=None, body=None):
    r = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(),
                               headers={"content-type": "application/json", **({"authorization": "Bearer " + token} if token else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())

token = req("POST", "/auth/demo")["token"]
leads = [l for l in req("GET", "/pipeline", token)["leads"] if not l.get("archived")]
lead = next((l for l in leads if l["status"] == "New Lead"), None) or leads[0]
original = lead["status"]

def set_stage(stage):
    req("PATCH", f"/leads/{lead['id']}", token, {"status": stage})

env = dict(os.environ, **({"DISPLAY": XD} if XD else {}))
def xdo(*args):
    subprocess.run(["xdotool", *map(str, args)], env=env, check=True)

failures = 0
with sync_playwright() as p:
    if XD:
        browser = p.chromium.launch(headless=False, channel=os.environ.get("CHANNEL", "chrome"), env=env,
                                    args=["--disable-http2", "--window-position=0,0", "--window-size=1500,1050"])
        page = browser.new_page(no_viewport=True)
    else:
        browser = p.chromium.launch(args=["--disable-http2"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
    try:
        for offset in OFFSETS:
            set_stage("New Lead")
            page.goto(WEB + "/", wait_until="networkidle"); page.wait_for_timeout(800)
            page.goto(WEB + "/pipeline", wait_until="networkidle"); page.wait_for_timeout(1200)
            card = page.locator(f"[data-card='{lead['number']}']").first
            s = card.bounding_box()
            d = page.locator("[data-testid=pipeline-board] section[data-stage='First Contact']").bounding_box()
            sx, sy, dx, dy = s["x"] + 30, s["y"] + 18, d["x"] + d["width"] / 2, d["y"] + offset
            if XD:
                off = page.evaluate("() => ({x: window.screenX + (window.outerWidth - window.innerWidth) / 2, y: window.screenY + window.outerHeight - window.innerHeight})")
                xdo("mousemove", int(off["x"] + sx), int(off["y"] + sy)); time.sleep(0.2); xdo("mousedown", 1)
                for i in range(1, 31):
                    xdo("mousemove", int(off["x"] + sx + (dx - sx) * i / 30), int(off["y"] + sy + (dy - sy) * i / 30)); time.sleep(0.03)
                time.sleep(0.3); xdo("mouseup", 1)
            else:
                page.mouse.move(sx, sy); page.mouse.down()
                for i in range(1, 31):
                    page.mouse.move(sx + (dx - sx) * i / 30, sy + (dy - sy) * i / 30)
                page.mouse.up()
            page.wait_for_timeout(1500)
            page.reload(wait_until="networkidle"); page.wait_for_timeout(1000)
            column = page.locator(f"[data-card='{lead['number']}']").first.locator("xpath=ancestor::*[@data-stage][1]").get_attribute("data-stage")
            ok = column == "First Contact" and req("GET", "/pipeline", token) and next(l for l in req("GET", "/pipeline", token)["leads"] if l["id"] == lead["id"])["status"] == "First Contact"
            failures += 0 if ok else 1
            print(("PASS" if ok else "FAIL"), f"drop {offset}px into First Contact ->", column)
    finally:
        set_stage(original)
        browser.close()
print(f"{len(OFFSETS) - failures}/{len(OFFSETS)} passed")
sys.exit(1 if failures else 0)
