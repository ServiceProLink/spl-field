"""Crew phone app (Expo build exported for web, served at :4620 with /api proxied to the DEMO API). Signs in as the
demo crew member via token, walks Jobs -> Detail -> Checklist -> Messages, checks no JS errors and no Fortress-only text.
Screenshots at phone sizes (store set). Usage: python3 crew_app.py OUTDIR"""
import json, os, re, sys, urllib.request
from playwright.sync_api import sync_playwright
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
BASE = "http://localhost:4620"
tok = json.load(urllib.request.urlopen(urllib.request.Request("https://spl-field-demo-api.fly.dev/auth/demo?as=crew", method="POST")))["token"]
ok = []
def check(n, c, x=""):
    ok.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{x}]" if x else ""), flush=True)
with sync_playwright() as p:
    b = p.chromium.launch()
    for label, vp, scale in [("android-1080x1920", {"width": 360, "height": 640}, 3), ("iphone-6.9in-1320x2868", {"width": 440, "height": 956}, 3), ("ipad-13in-2064x2752", {"width": 1032, "height": 1376}, 2)]:
        ctx = b.new_context(viewport=vp, device_scale_factor=scale, is_mobile=label != "ipad-13in-2064x2752", has_touch=True)
        ctx.add_init_script(f"try {{ localStorage.setItem('spl.token', {json.dumps(tok)}) }} catch (e) {{}}")
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
        pg.goto(BASE + "/", wait_until="networkidle"); pg.wait_for_timeout(2500)
        body = pg.inner_text("body")
        check(f"{label}: jobs list loads", "Today" in body and "All open" in body, body[:120].replace("\n", " | "))
        pg.screenshot(path=f"{OUT}/{label}-01-jobs.png")
        # open first job (switch to All open if empty)
        if "Nothing assigned" in body:
            pg.get_by_text("All open").click(); pg.wait_for_timeout(1500)
        cards = pg.locator("text=/Unscheduled|AM|PM/").all()
        if cards:
            cards[0].click(); pg.wait_for_timeout(2000)
            d = pg.inner_text("body")
            check(f"{label}: job detail opens (Navigate / Call / Text)", "Navigate" in d and "Call" in d, d[:100].replace("\n", " | "))
            pg.screenshot(path=f"{OUT}/{label}-02-job-detail.png")
            check(f"{label}: no Fortress-only wording on detail", not re.search(r"Fortress|Gulf Breeze jobs", d))
            pg.mouse.wheel(0, 600); pg.wait_for_timeout(500); pg.screenshot(path=f"{OUT}/{label}-02b-job-detail-scrolled.png"); pg.mouse.wheel(0, -600)
            def reopen():
                pg.goto(BASE + "/", wait_until="networkidle"); pg.wait_for_timeout(1500)
                pg.locator("text=/Unscheduled|AM|PM/").first.click(); pg.wait_for_timeout(1800)
            for name, shot in [("Text", "04-messages"), (re.compile(r"^Checklist \d+/\d+$"), "03-checklist")]:
                reopen()
                loc = pg.get_by_text(name, exact=True) if isinstance(name, str) else pg.get_by_text(name)
                check(f"{label}: {shot} button present", loc.count() > 0)
                if loc.count():
                    loc.first.click(); pg.wait_for_timeout(1800)
                    t = pg.inner_text("body")
                    pg.screenshot(path=f"{OUT}/{label}-{shot}.png")
                    check(f"{label}: {shot} screen opens", len(t) > 20 and not re.search(r"Fortress number", t), t[:80].replace("\n", " | "))
        else:
            check(f"{label}: has a job card to open", False)
        # Account screen: privacy/terms links + in-app delete (demo personas are protected, so the API refuses).
        pg.goto(BASE + "/", wait_until="networkidle"); pg.wait_for_timeout(1500)
        pg.get_by_text("Account", exact=True).first.click(); pg.wait_for_timeout(1200)
        a = pg.inner_text("body")
        check(f"{label}: Account screen has Privacy policy, Terms, Delete my account", all(x in a for x in ["Privacy policy", "Terms", "Delete my account", "Type DELETE to confirm"]))
        pg.screenshot(path=f"{OUT}/{label}-05-account.png")
        if label.startswith("android"):
            pg.locator("input[type=password]").fill("wrong-password"); pg.locator("input").nth(1).fill("DELETE")
            pg.get_by_text("Delete my account").last.click(); pg.wait_for_timeout(2000)
            a2 = pg.inner_text("body")
            check(f"{label}: delete on a protected demo persona shows the server's refusal, stays signed in", "Account" in a2 and ("demo" in a2.lower() or "sample" in a2.lower() or "password" in a2.lower()), a2[-160:].replace("\n", " | "))
            pg.screenshot(path=f"{OUT}/{label}-06-account-delete-refused.png")
        check(f"{label}: no JS errors", not errs, "; ".join(errs[:2]))
        ctx.close()
    b.close()
print(f"{sum(ok)}/{len(ok)} checks passed")
