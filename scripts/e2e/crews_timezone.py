"""Crews screen, company time zone and list paging in a browser (local DEMO build; mock GoHighLevel, nothing texted).
1) Settings > Crews: create a crew with a lead, add a person, make them lead, rename, delete; a crew with open jobs can't be deleted.
2) Settings > Company: switch the time zone to Eastern -> job times shift one hour, reminders page says ET; switch back to Central.
3) Jobs list: "Load more" after 200 jobs (when the demo has more than 200).
Usage: API=... WEB=... SHOTS=dir python3 scripts/e2e/crews_timezone.py"""
import json, os, re, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://127.0.0.1:4410"); WEB = os.environ.get("WEB", "http://127.0.0.1:4411"); SHOTS = os.environ.get("SHOTS", "/tmp")
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
def req(m, p, t=None, body=None):
    r = urllib.request.Request(API + p, method=m, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
req("PATCH", "/settings/company", tok, {"timezone": "America/Chicago"})  # start from Central
users = req("GET", "/users", tok)["users"]
techs = [u for u in users if u["active"] and u["role"] in ("crew_member", "crew_lead")]
lead, extra = techs[0], techs[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_context(viewport={"width": 1366, "height": 900}, device_scale_factor=1.5).new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(f"{WEB}/login", wait_until="networkidle")
    page.evaluate(f"localStorage.setItem('spl.token', '{tok}')")
    # 1) Crews
    page.goto(f"{WEB}/settings/crews", wait_until="networkidle"); page.get_by_test_id("crew-create").wait_for(timeout=30000); page.wait_for_timeout(800)
    check("existing crew listed", page.locator('[data-crew="Gulf Breeze Crew"]').count() == 1)
    page.screenshot(path=f"{SHOTS}/01-crews-list.png", full_page=True)
    page.get_by_test_id("crew-new-name").fill("Pensacola Crew")
    page.get_by_test_id("crew-new-lead").select_option(lead["id"])
    page.get_by_role("button", name="Create crew").click()
    card = page.locator('[data-crew="Pensacola Crew"]'); card.wait_for(timeout=15000)
    check("created with lead", lead["name"] in card.get_by_test_id("crew-members").inner_text() and "Lead" in card.inner_text())
    card.get_by_test_id("crew-add-select").select_option(extra["id"]); card.get_by_role("button", name="Add", exact=True).click(); page.wait_for_timeout(800)
    card = page.locator('[data-crew="Pensacola Crew"]')
    check("member added", extra["name"] in card.get_by_test_id("crew-members").inner_text())
    card.get_by_role("button", name="Make lead").click(); page.wait_for_timeout(800)
    card = page.locator('[data-crew="Pensacola Crew"]')
    check("lead changed", f"Lead: {extra['name']}" in card.inner_text(), card.inner_text().split("\n")[1] if "\n" in card.inner_text() else "")
    card.get_by_test_id("crew-name").fill("Pensacola East Crew"); card.get_by_role("button", name="Save name").click()
    page.locator('[data-crew="Pensacola East Crew"]').wait_for(timeout=15000)
    check("renamed", page.locator('[data-crew="Pensacola East Crew"]').count() == 1)
    page.screenshot(path=f"{SHOTS}/02-crews-created-staffed.png", full_page=True)
    page.locator('[data-crew="Pensacola East Crew"]').scroll_into_view_if_needed()
    page.locator('[data-crew="Pensacola East Crew"]').screenshot(path=f"{SHOTS}/03-crew-card.png")
    # crew role sees jobs for its crew OR itself: assign a job to the extra person via API, check /jobs?mine=1 for that crew (API)
    gb = page.locator('[data-crew="Gulf Breeze Crew"]')
    gb.get_by_test_id("crew-delete").click(); gb.get_by_role("button", name="Delete", exact=True).click(); page.wait_for_timeout(1000)
    msg = page.get_by_test_id("crew-message").inner_text()
    check("crew with open jobs not deleted", "open job" in msg and page.locator('[data-crew="Gulf Breeze Crew"]').count() == 1, msg)
    page.screenshot(path=f"{SHOTS}/04-crew-delete-blocked.png")
    pe = page.locator('[data-crew="Pensacola East Crew"]')
    pe.get_by_test_id("crew-delete").click(); pe.get_by_role("button", name="Delete", exact=True).click(); page.wait_for_timeout(1000)
    check("empty crew deleted", page.locator('[data-crew="Pensacola East Crew"]').count() == 0, page.get_by_test_id("crew-message").inner_text())
    # 2) Time zone
    jobs = req("GET", "/jobs", tok)["jobs"]
    sched = next(j for j in jobs if j["scheduledStart"])
    page.goto(f"{WEB}/jobs", wait_until="networkidle"); page.wait_for_timeout(1500)
    row = page.locator("tr", has_text=sched["number"]).first
    ct_text = row.inner_text()
    page.goto(f"{WEB}/settings", wait_until="networkidle"); page.get_by_test_id("company-timezone").wait_for(timeout=30000)
    check("settings shows Central", page.get_by_test_id("company-timezone").input_value() == "America/Chicago")
    page.get_by_test_id("company-timezone").select_option("America/New_York")
    page.get_by_test_id("company-timezone").scroll_into_view_if_needed()
    page.get_by_role("button", name=re.compile("^Save")).first.click(); page.wait_for_timeout(1500)
    check("company zone saved", req("GET", "/auth/me", tok)["company"]["timezone"] == "America/New_York")
    page.screenshot(path=f"{SHOTS}/05-settings-timezone-eastern.png")
    page.goto(f"{WEB}/jobs", wait_until="networkidle"); page.wait_for_timeout(1500)
    et_text = page.locator("tr", has_text=sched["number"]).first.inner_text()
    def hour(t):
        m = re.search(r"(\d{1,2}):(\d\d) (AM|PM)", t); h = int(m.group(1)) % 12 + (12 if m.group(3) == "PM" else 0); return h
    check("job time shown one hour later in Eastern", (hour(et_text) - hour(ct_text)) % 24 == 1, f"CT '{ct_text.split(chr(9))[5] if chr(9) in ct_text else ct_text}' -> ET '{et_text.split(chr(9))[5] if chr(9) in et_text else et_text}'")
    page.goto(f"{WEB}/settings/reminders", wait_until="networkidle"); page.get_by_test_id("reminder-settings").wait_for(timeout=30000); page.wait_for_timeout(1000)
    rt = page.get_by_test_id("reminder-settings").inner_text()
    check("reminders page labelled ET", "5:00 PM ET" in rt and " CT" not in rt)
    page.screenshot(path=f"{SHOTS}/06-reminders-eastern.png", full_page=True)
    # restore Central
    req("PATCH", "/settings/company", tok, {"timezone": "America/Chicago"})
    page.goto(f"{WEB}/settings/reminders", wait_until="networkidle"); page.get_by_test_id("reminder-settings").wait_for(timeout=30000); page.wait_for_timeout(1000)
    check("back to CT", "5:00 PM CT" in page.get_by_test_id("reminder-settings").inner_text())
    # 3) Paging
    total = req("GET", "/jobs?limit=1", tok)["page"]["total"]
    page.goto(f"{WEB}/jobs", wait_until="networkidle"); page.wait_for_timeout(1500)
    if total > 200:
        lm = page.get_by_test_id("jobs-load-more"); lm.wait_for(timeout=15000)
        rows_before = page.locator("tbody tr").count()
        check("first page is 200 rows", rows_before == 200, str(rows_before))
        page.screenshot(path=f"{SHOTS}/07-jobs-load-more.png")
        lm.get_by_role("button").click(); page.wait_for_timeout(1500)
        check("load more shows the rest", page.locator("tbody tr").count() == min(total, 400), str(page.locator("tbody tr").count()))
    else:
        check("no load-more under 200", page.get_by_test_id("jobs-load-more").count() == 0)
    check("no page errors", not errors, "; ".join(errors[:3]))
    b.close()
print(f"{sum(ok)}/{len(ok)} passed")
raise SystemExit(0 if all(ok) else 1)
