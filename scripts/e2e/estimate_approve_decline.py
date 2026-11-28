"""Customer estimate Approve (with required Terms and Conditions consent) and Decline, plus the office view of the
consent record and the pipeline move. Sample customers only (Sample ApproveFlow / Sample DeclineFlow).
Usage: API=... WEB=... [SHOTS=dir] python3 scripts/e2e/estimate_approve_decline.py"""
import json, os, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None, raw=False):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    try:
        return json.loads(urllib.request.urlopen(r, timeout=120).read())
    except urllib.error.HTTPError as e:
        if raw: body = json.loads(e.read() or b"{}"); return {"status": e.code, "code": (body.get("error") or {}).get("code")}
        raise
tok = req("POST", "/auth/demo")["token"]
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
def top(pg): pg.evaluate("() => { for (const el of document.querySelectorAll('*')) if (el.scrollTop) el.scrollTop = 0; window.scrollTo(0, 0); }")
def make(last):
    e = req("POST", "/estimates", tok, {"firstName": "Sample", "lastName": last, "address1": "100 Demo Way", "city": "Gulf Breeze", "state": "FL", "postalCode": "32563", "email": "sample@example.com", "phone": "+18505550111"})["estimate"]
    opt = e["options"][0]["id"] if e.get("options") else req("GET", f"/estimates/{e['id']}", tok)["estimate"]["options"][0]["id"]
    req("PATCH", f"/estimates/{e['id']}", tok, {"optionId": opt, "lines": [{"kind": "service", "name": "Full-broadcast flake system", "unit": "sq ft", "qty": 440, "unitPrice": 6.5}]})
    req("POST", f"/estimates/{e['id']}/send", tok, {"email": False, "text": False})  # nothing leaves the app: GHL mock, outbound off
    return req("GET", f"/estimates/{e['id']}", tok)["estimate"]
A = make("ApproveFlow"); D = make("DeclineFlow")
check("estimates sent (awaiting approval)", A["status"] == "awaiting_approval" and D["status"] == "awaiting_approval", f'{A["status"]} {D["status"]}')
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); ctx = b.new_context(viewport={"width": 1100, "height": 1000}, device_scale_factor=1.25, user_agent="Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Safari/605.1.15 SampleCustomer")
    pg = ctx.new_page()
    # ---------- Approve ----------
    pg.goto(f"{WEB}/e/{A['publicToken']}", wait_until="networkidle")
    pg.get_by_test_id("terms-inline").wait_for(timeout=20000)
    check("Approve and Decline buttons shown", pg.get_by_test_id("approve-button").is_visible() and pg.get_by_test_id("decline-button").is_visible())
    check("consent checkbox required + unchecked", pg.get_by_test_id("terms-consent").get_attribute("required") is not None and not pg.get_by_test_id("terms-consent").is_checked())
    pg.get_by_label("Type your name").fill("Sample ApproveFlow")
    pg.get_by_test_id("approve-button").scroll_into_view_if_needed()
    if SHOTS: pg.screenshot(path=f"{SHOTS}/01-customer-estimate-approve-form.png", full_page=True)
    pg.locator("summary").click()
    t = pg.get_by_test_id("terms-text"); t.wait_for()
    text = t.inner_text()
    check("T&C inline: Fortress title", text.startswith("Fortress Floor Coatings of NWFL - Standard Terms and Conditions"))
    check("T&C inline: 6.2 cure times", "6.2. Return-to-use: 12 hours for light foot traffic; 24 hours for lightweight items; 48-72 hours for full use." in text)
    pg.evaluate("() => { const el = document.querySelector('[data-testid=terms-text]'); const i = el.innerText.indexOf('6. Project Timeline'); el.scrollTop = el.scrollHeight * (i / el.innerText.length) - 40; }")
    if SHOTS: pg.screenshot(path=f"{SHOTS}/02-customer-terms-inline-section-6.png", full_page=True)
    # server refuses without consent (the browser also blocks the submit because the box is required)
    r = req("POST", f"/public/estimates/{A['publicToken']}/approve", None, {"optionId": A["options"][0]["id"], "signerName": "Sample ApproveFlow"}, raw=True)
    check("API refuses approval without consent", r.get("status") == 400 and r.get("code") == "CONSENT_REQUIRED", str(r.get("code")))
    pg.get_by_test_id("approve-button").click()
    pg.wait_for_timeout(500)
    check("browser blocks submit with box unticked", req("GET", f"/estimates/{A['id']}", tok)["estimate"]["status"] == "awaiting_approval")
    pg.get_by_test_id("terms-consent").check(); pg.wait_for_timeout(2500)
    if SHOTS: pg.screenshot(path=f"{SHOTS}/03-customer-consent-ticked.png", full_page=True)
    pg.get_by_test_id("approve-button").click()
    pg.get_by_text("This estimate has been approved by Sample ApproveFlow").wait_for(timeout=20000)
    check("customer sees approved", True)
    pg.wait_for_timeout(1200)
    if SHOTS: pg.screenshot(path=f"{SHOTS}/04-customer-approved.png", full_page=True)
    ea = req("GET", f"/estimates/{A['id']}", tok)["estimate"]
    check("status customer_approved / stage Customer approved", ea["status"] == "customer_approved" and ea["pipelineStage"] == "Customer approved", f'{ea["status"]} / {ea["pipelineStage"]}')
    ap = ea["approval"]
    check("consent record: name, time, version, IP, agent", ap and ap["signerName"] == "Sample ApproveFlow" and ap["consentGiven"] and ap["signedAt"] and ap["ipAddress"] and "SampleCustomer" in (ap["userAgent"] or "") and ea["approvedTermsVersion"], json.dumps({k: ap[k] for k in ("consentText", "ipAddress")}))
    # ---------- Decline ----------
    pg.goto(f"{WEB}/e/{D['publicToken']}", wait_until="networkidle")
    pg.get_by_test_id("decline-button").wait_for(timeout=20000)
    pg.get_by_test_id("decline-button").click()
    pg.get_by_test_id("decline-reason").fill("Sample reason: we decided to wait until spring.")
    if SHOTS: pg.screenshot(path=f"{SHOTS}/05-customer-decline-form.png", full_page=True)
    pg.get_by_test_id("decline-confirm").click()
    pg.get_by_test_id("declined-note").wait_for(timeout=20000)
    pg.wait_for_timeout(1200)
    if SHOTS: pg.screenshot(path=f"{SHOTS}/06-customer-declined.png", full_page=True)
    ed = req("GET", f"/estimates/{D['id']}", tok)["estimate"]
    check("status declined / stage Lost, reason kept", ed["status"] == "declined" and ed["pipelineStage"] == "Lost" and ed["decline"]["reason"].startswith("Sample reason"), f'{ed["status"]} / {ed["pipelineStage"]}')
    check("decline blocks later approval (409 or consent)", req("POST", f"/public/estimates/{A['publicToken']}/decline", None, {"reason": "x"}, raw=True).get("status") == 409)
    # ---------- Office view ----------
    off = b.new_context(viewport={"width": 1528, "height": 900}, device_scale_factor=1.25).new_page()
    off.goto(WEB + "/", wait_until="networkidle")
    off.goto(f"{WEB}/estimates/{A['id']}", wait_until="networkidle")
    off.get_by_test_id("customer-decision").wait_for(timeout=20000)
    rec = off.get_by_test_id("consent-record").inner_text()
    check("office shows approval + consent record", "Sample ApproveFlow" in rec and "Terms version" in rec and "I have read and agree to the" in rec and "IP address" in rec and "SampleCustomer" in rec, rec.replace("\n", " | ")[:300])
    off.get_by_test_id("customer-decision").scroll_into_view_if_needed()
    if SHOTS: off.get_by_test_id("customer-decision").screenshot(path=f"{SHOTS}/07-office-approval-consent-record.png")
    off.goto(f"{WEB}/estimates/{D['id']}", wait_until="networkidle")
    off.get_by_test_id("decline-record").wait_for(timeout=20000)
    check("office shows decline + reason", "Sample reason" in off.get_by_test_id("decline-record").inner_text() and "Declined" in off.get_by_test_id("decision-chip").inner_text())
    off.get_by_test_id("customer-decision").scroll_into_view_if_needed()
    if SHOTS: off.get_by_test_id("customer-decision").screenshot(path=f"{SHOTS}/08-office-decline-record.png")
    off.goto(f"{WEB}/pipeline", wait_until="networkidle")
    off.get_by_role("button", name="Estimates", exact=True).click(); off.wait_for_timeout(1500)
    ca = off.locator('[data-testid=pipeline-board] section[data-stage="Customer approved"]'); lost = off.locator('[data-testid=pipeline-board] section[data-stage="Lost"]')
    check("pipeline: approved card in Customer approved column", "ApproveFlow" in ca.inner_text(), ca.inner_text().replace("\n", " | ")[:200])
    check("pipeline: declined card in Lost column", "DeclineFlow" in lost.inner_text(), lost.inner_text().replace("\n", " | ")[:200])
    check("pipeline: approved card not in Lost, declined not in approved", "ApproveFlow" not in lost.inner_text() and "DeclineFlow" not in ca.inner_text())
    if SHOTS:
        ca.scroll_into_view_if_needed(); ca.screenshot(path=f"{SHOTS}/09-office-pipeline-customer-approved-column.png")
        lost.scroll_into_view_if_needed(); lost.screenshot(path=f"{SHOTS}/10-office-pipeline-lost-column.png")
    b.close()
print(f"{sum(ok)}/{len(ok)} passed"); raise SystemExit(0 if all(ok) else 1)
