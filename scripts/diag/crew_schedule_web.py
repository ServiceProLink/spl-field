"""Crew app Schedule tab + iPad landscape check. Needs the crew web export on :4620 (crew_app_proxy.py, demo API).
Phones portrait (Android 360, iPhone 6.9"), iPad 13" portrait and landscape. Usage: python3 crew_schedule_web.py OUTDIR"""
import json, os, re, sys, urllib.request
from playwright.sync_api import sync_playwright
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
BASE = "http://localhost:4620"
tok = json.load(urllib.request.urlopen(urllib.request.Request("https://spl-field-demo-api.fly.dev/auth/demo?as=crew", method="POST")))["token"]
ok = []
def check(n, c, x=""):
    ok.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{x}]" if x else ""), flush=True)
SIZES = [("android-1080x1920", {"width": 360, "height": 640}, 3, True), ("iphone-6.9in-1320x2868", {"width": 440, "height": 956}, 3, True),
         ("ipad-13in-2064x2752", {"width": 1032, "height": 1376}, 2, False), ("ipad-13in-landscape-2752x2064", {"width": 1376, "height": 1032}, 2, False)]
with sync_playwright() as p:
    b = p.chromium.launch()
    for label, vp, scale, mobile in SIZES:
        ctx = b.new_context(viewport=vp, device_scale_factor=scale, is_mobile=mobile, has_touch=True)
        ctx.add_init_script(f"try {{ localStorage.setItem('spl.token', {json.dumps(tok)}) }} catch (e) {{}}")
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
        pg.goto(BASE + "/", wait_until="networkidle"); pg.wait_for_timeout(2000)
        tabs = [t for t in ["Jobs", "Schedule", "Account"] if pg.get_by_test_id(f"tab-{t.lower()}").count()]
        check(f"{label}: tab bar reads Jobs, Schedule, Account", tabs == ["Jobs", "Schedule", "Account"], ",".join(tabs))
        pg.screenshot(path=f"{OUT}/{label}-01-jobs.png")
        sw = pg.evaluate("document.documentElement.scrollWidth"); check(f"{label}: no sideways scroll on Jobs", sw <= vp["width"] + 1, str(sw))
        pg.get_by_test_id("tab-schedule").click(); pg.wait_for_timeout(1800)
        body = pg.inner_text("body")
        days = pg.locator("[data-testid^=day-]").count()
        check(f"{label}: Schedule shows This week with 7 days", "This week" in body and days == 7, f"days={days}")
        check(f"{label}: today's section is labeled", "Today ·" in body)
        pg.screenshot(path=f"{OUT}/{label}-10-schedule-week.png")
        sw = pg.evaluate("document.documentElement.scrollWidth"); check(f"{label}: no sideways scroll on Schedule", sw <= vp["width"] + 1, str(sw))
        # tap a day that has jobs
        busy = [d for d in pg.locator("[data-testid^=day-]").all() if re.search(r"\d+ jobs?", d.inner_text())]
        if busy:
            busy[0].click(); pg.wait_for_timeout(600)
            t = pg.inner_text("body")
            check(f"{label}: tapping a day shows only that day", "Show the whole week" in t)
            pg.screenshot(path=f"{OUT}/{label}-11-schedule-day.png")
            pg.locator("text=/\\d{1,2}:\\d{2} (AM|PM)|Continues/").first.click(); pg.wait_for_timeout(1800)
            d = pg.inner_text("body")
            check(f"{label}: job opens from Schedule with '‹ Schedule' back", "Navigate" in d and "‹ Schedule" in d, d[:80].replace("\n", " | "))
            pg.screenshot(path=f"{OUT}/{label}-12-job-from-schedule.png")
            pg.get_by_text("‹ Schedule").click(); pg.wait_for_timeout(1200)
            check(f"{label}: back returns to Schedule", "This week" in pg.inner_text("body"))
        else:
            check(f"{label}: a day with jobs this week", False)
        pg.get_by_test_id("week-next").click(); pg.wait_for_timeout(600)
        check(f"{label}: next-week arrow shows Next week", "Next week" in pg.inner_text("body"))
        pg.screenshot(path=f"{OUT}/{label}-13-schedule-next-week.png")
        if "landscape" in label:
            pg.get_by_test_id("tab-account").click(); pg.wait_for_timeout(900); pg.screenshot(path=f"{OUT}/{label}-05-account.png")
            pg.get_by_test_id("tab-jobs").click(); pg.wait_for_timeout(1200)
            pg.locator("text=/\\d{1,2}:\\d{2} (AM|PM)|Unscheduled/").first.click(); pg.wait_for_timeout(1800)
            pg.screenshot(path=f"{OUT}/{label}-02-job-detail.png")
            check(f"{label}: job detail from Jobs says '‹ Jobs'", "‹ Jobs" in pg.inner_text("body"))
        check(f"{label}: no JS errors", not errs, "; ".join(errs[:2]))
        ctx.close()
    b.close()
print(f"{sum(ok)}/{len(ok)} checks passed")
