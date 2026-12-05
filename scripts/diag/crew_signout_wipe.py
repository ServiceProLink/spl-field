"""Sign-out wipe + empty sign-in form check for the crew app web export on :4620 (demo API)."""
import json, urllib.request
from playwright.sync_api import sync_playwright
tok = json.load(urllib.request.urlopen(urllib.request.Request("https://spl-field-demo-api.fly.dev/auth/demo?as=crew", method="POST")))["token"]
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 440, "height": 956}, device_scale_factor=2)
    ctx.add_init_script("if (!sessionStorage.getItem('seeded')) { localStorage.setItem('spl.token', %s); sessionStorage.setItem('seeded','1') }" % json.dumps(tok))
    pg = ctx.new_page(); pg.goto("http://localhost:4620/", wait_until="networkidle"); pg.wait_for_timeout(2500)
    pg.locator("text=/AM|PM/").first.click(); pg.wait_for_timeout(2000)
    before = pg.evaluate("Object.keys(localStorage)")
    print("keys before sign-out:", sorted(before))
    pg.get_by_text("Account", exact=True).first.click(); pg.wait_for_timeout(1000)
    pg.get_by_text("Sign out", exact=True).last.click(); pg.wait_for_timeout(1500)
    after = pg.evaluate("Object.keys(localStorage)")
    print("keys after sign-out:", sorted(after))
    vals = pg.evaluate("[...document.querySelectorAll('input')].map(i => i.value)")
    body = pg.inner_text("body")
    print("sign-in inputs:", vals, "| has Keenum:", "keenum" in body.lower(), "| has pilot-demo:", "pilot-demo" in body)
    ok = any(k.startswith("spl.cache") for k in before) and not [k for k in after if k.startswith(("spl.", "serviceprolink."))] and all(v == "" for v in vals) and "Sign in" in body
    pg.screenshot(path="/tmp/harbor-crew/iphone-07-signed-out-login.png")
    print("PASS" if ok else "FAIL")
    b.close()
