"""New estimate via the web form (owner), phone + desktop: lands on the estimate page, estimate exists in the API."""
import json, os, re, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4399"); WEB = os.environ.get("WEB", "http://localhost:3399")
tok = json.load(urllib.request.urlopen(urllib.request.Request(API + "/auth/demo?as=owner", method="POST")))["token"]
ok = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, h in [(1280, 900), (390, 844)]:
        c = b.new_context(viewport={"width": w, "height": h}); c.add_init_script("localStorage.setItem('spl.token', %s)" % json.dumps(tok))
        pg = c.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(WEB + "/estimates/new", wait_until="networkidle")
        pg.fill("#firstName", f"ZZ{w}"); pg.fill("#lastName", "Harbor check"); pg.fill("#phone", "850-555-0100")
        pg.get_by_role("button", name=re.compile("Save and add prices")).click()
        pg.wait_for_url(re.compile(r"/estimates/est_"), timeout=20000); pg.wait_for_load_state("networkidle")
        est_id = pg.url.rstrip("/").split("/")[-1]
        r = urllib.request.Request(API + f"/estimates/{est_id}"); r.add_header("authorization", "Bearer " + tok)
        est = json.load(urllib.request.urlopen(r))["estimate"]
        good = est["customer"]["firstName"] == f"ZZ{w}" and not errs
        ok.append(good); print(("PASS" if good else "FAIL"), w, est_id, errs[:1])
        pg.screenshot(path=f"/tmp/harbor-iter/estimate-created-{w}.png", full_page=False)
        c.close()
    b.close()
print("ALL PASS" if all(ok) else "SOME FAILED")
