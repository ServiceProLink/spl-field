"""Appointment reminders + On my way on the DEMO (mock GoHighLevel; nothing is really texted).
1) Settings > Appointment reminders: defaults 5 PM / 5 PM / 7 AM CT, planned list.
2) Estimate EST-1217: On my way -> confirm dialog -> send -> sent time shown.
3) Job FT-1212: On my way -> confirm dialog (with "Mark en route, no text") -> send -> sent time shown.
4) Set the estimate reminder to a minute ago, Check now -> reminder appears as Texted; time restored to 17:00.
Usage: API=... WEB=... SHOTS=dir python3 scripts/e2e/appointment_reminders.py"""
import json, os, urllib.request, datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "https://spl-field-demo-api.fly.dev"); WEB = os.environ.get("WEB", "https://spl-field-demo-web.fly.dev"); SHOTS = os.environ.get("SHOTS", "/tmp")
EST = os.environ.get("EST", "est_disp_8"); JOB = os.environ.get("JOB", "job_disp_3")
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
def req(m, p, t=None, body=None):
    r = urllib.request.Request(API + p, method=m, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
ov = req("GET", "/settings/reminders", tok)
check("defaults 17:00 / 17:00 / 07:00", [s["sendLocalTime"] for s in ov["settings"]] == ["17:00", "17:00", "07:00"])
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"])
    page = b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1.5).new_page()
    page.goto(f"{WEB}/login", wait_until="networkidle"); page.wait_for_url(lambda u: "/login" not in u, timeout=60000)
    page.evaluate(f"localStorage.setItem('spl.token', '{tok}')")
    # 1) Settings
    page.goto(f"{WEB}/settings/reminders", wait_until="networkidle"); page.get_by_test_id("reminder-settings").wait_for(timeout=30000); page.wait_for_timeout(1200)
    txt = page.get_by_test_id("reminder-settings").inner_text()
    check("settings shows three reminders", all(s in txt for s in ["Estimate, day before", "Job, day before", "Job, morning of", "5:00 PM CT", "7:00 AM CT"]))
    page.screenshot(path=f"{SHOTS}/01-settings-appointment-reminders.png", full_page=True)
    # 2) Estimate On my way
    page.goto(f"{WEB}/estimates/{EST}", wait_until="networkidle"); page.get_by_test_id("estimate-omw").wait_for(timeout=30000); page.wait_for_timeout(1000)
    page.get_by_test_id("estimate-omw").scroll_into_view_if_needed()
    page.screenshot(path=f"{SHOTS}/02-estimate-omw-button.png")
    page.get_by_test_id("estimate-omw").click(); page.get_by_test_id("omw-preview").wait_for(timeout=30000); page.wait_for_timeout(500)
    prev = page.get_by_test_id("omw-preview").inner_text()
    check("estimate OMW preview text", "is on the way for your estimate" in prev and "$" not in prev, prev.replace("\n", " | "))
    page.screenshot(path=f"{SHOTS}/03-estimate-omw-confirm.png")
    page.get_by_test_id("omw-send").click(); page.get_by_test_id("omw-done").wait_for(timeout=30000)
    check("estimate OMW sent label", "On my way sent" in page.get_by_test_id("omw-done").inner_text(), page.get_by_test_id("omw-done").inner_text())
    page.screenshot(path=f"{SHOTS}/04-estimate-omw-sent.png")
    page.get_by_role("button", name="Done").click(); page.wait_for_timeout(1500)
    st = page.get_by_test_id("estimate-omw-status").first.inner_text()
    check("estimate page logs the sent time", "On my way sent" in st and "CT" in st, st)
    page.get_by_test_id("estimate-omw-status").first.scroll_into_view_if_needed()
    page.screenshot(path=f"{SHOTS}/05-estimate-omw-logged.png")
    # 3) Job On my way
    page.goto(f"{WEB}/jobs/{JOB}", wait_until="networkidle"); page.get_by_test_id("job-omw").wait_for(timeout=30000); page.wait_for_timeout(1000)
    page.get_by_test_id("job-omw").click(); page.get_by_test_id("omw-preview").wait_for(timeout=30000); page.wait_for_timeout(500)
    prev = page.get_by_test_id("omw-preview").inner_text()
    check("job OMW preview text", "is on the way for your job" in prev and "$" not in prev, prev.replace("\n", " | "))
    page.screenshot(path=f"{SHOTS}/06-job-omw-confirm.png")
    page.get_by_test_id("omw-send").click(); page.get_by_test_id("omw-done").wait_for(timeout=30000)
    page.get_by_role("button", name="Done").click(); page.wait_for_timeout(1500)
    st = page.get_by_test_id("job-omw-status").inner_text()
    check("job page logs the sent time", "On my way sent" in st, st)
    page.screenshot(path=f"{SHOTS}/07-job-omw-logged.png")
    # 4) Run a reminder now: set estimate reminder to a minute ago (CT), Check now, then restore 17:00.
    now = datetime.datetime.now(ZoneInfo("America/Chicago")) - datetime.timedelta(minutes=1)
    hhmm = now.strftime("%H:%M")
    for ch in ["text", "email"]: req("PATCH", f"/settings/notifications/estimate_reminder/{ch}", tok, {"config": {"sendLocalTime": hhmm}})
    page.goto(f"{WEB}/settings/reminders", wait_until="networkidle"); page.get_by_test_id("reminders-run").wait_for(timeout=30000)
    page.get_by_test_id("reminders-run").click(); page.get_by_test_id("reminders-message").wait_for(timeout=30000); page.wait_for_timeout(800)
    recent = page.get_by_test_id("reminder-recent").inner_text()
    check("Check now texts the due estimate reminders", "Estimate, day before" in recent and "Texted" in recent and "reminder from" in recent, page.get_by_test_id("reminders-message").inner_text())
    page.get_by_test_id("reminder-recent").scroll_into_view_if_needed()
    page.screenshot(path=f"{SHOTS}/08-reminders-sent-log.png", full_page=True)
    for ch in ["text", "email"]: req("PATCH", f"/settings/notifications/estimate_reminder/{ch}", tok, {"config": {"sendLocalTime": "17:00"}})
    check("time restored", req("GET", "/settings/reminders", tok)["settings"][0]["sendLocalTime"] == "17:00")
    # Mobile look of the job On my way dialog
    m = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True).new_page()
    m.goto(f"{WEB}/login", wait_until="networkidle"); m.wait_for_url(lambda u: "/login" not in u, timeout=60000)
    m.evaluate(f"localStorage.setItem('spl.token', '{tok}')")
    m.goto(f"{WEB}/jobs/{JOB}", wait_until="networkidle"); m.get_by_test_id("job-omw").wait_for(timeout=30000)
    m.get_by_test_id("job-omw").click(); m.get_by_test_id("omw-preview").wait_for(timeout=30000); m.wait_for_timeout(500)
    m.screenshot(path=f"{SHOTS}/09-job-omw-confirm-phone.png")
    b.close()
print(f"{sum(ok)}/{len(ok)} checks passed")
