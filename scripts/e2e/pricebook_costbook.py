"""Self-serve price book and cost book: inline edit, Cost book tab with margin, CSV import preview + confirm (price, cost,
category, type), CSV export, bulk archive/restore, role views (dispatcher sees no costs, crew can't edit) and company
isolation. Sample data only (items named 'Sample ...').
Usage: API=... WEB=... [SHOTS=dir] python3 scripts/e2e/pricebook_costbook.py"""
import json, os, tempfile, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
def status(m, p, t, b=None):
    try:
        req(m, p, t, b); return 200
    except urllib.error.HTTPError as e:
        return e.code
owner = req("POST", "/auth/demo")["token"]
disp = req("POST", "/auth/demo?as=dispatcher")["token"]
crew = req("POST", "/auth/demo?as=crew")["token"]
companies = req("GET", "/auth/demo/companies")["companies"]
other_id = next(c["companyId"] for c in companies if c["companyId"] != "co_fortress" and "Sample" in c["companyName"])
other = req("POST", f"/auth/demo?company={other_id}")["token"]
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
S = str(os.getpid())
FILE = f"item,description,unit,price,cost,category,type,color\nSample E2E metallic {S},Made-up metallic coat,sq ft,9.25,3.10,Metallic,service,Pearl; Bronze\nSample E2E pigment {S},Made-up pigment,each,45,18,Metallic,material,\n"
fd, path = tempfile.mkstemp(suffix=".csv"); os.write(fd, FILE.encode()); os.close(fd)
def top(pg): pg.evaluate("() => { for (const el of document.querySelectorAll('*')) if (el.scrollTop) el.scrollTop = 0; window.scrollTo(0, 0); }")
def goto(pg, token, url):
    pg.goto(WEB + "/login", wait_until="domcontentloaded")
    pg.evaluate("t => localStorage.setItem('spl.token', t)", token)
    pg.goto(WEB + url, wait_until="networkidle")
def items(token, archived=True):
    return req("GET", "/price-book" + ("?archived=1" if archived else ""), token)["items"]
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); ctx = b.new_context(viewport={"width": 1300, "height": 900}, device_scale_factor=1.25, accept_downloads=True)
    pg = ctx.new_page()
    goto(pg, owner, "/price-book")
    pg.get_by_role("heading", name="Price book and cost book").wait_for(timeout=30000)
    check("owner sees Cost book tab and Export CSV", pg.get_by_test_id("cost-book-tab").is_visible() and pg.get_by_test_id("export-csv").is_visible())
    # ArmorCoat materials on the demo Fortress cost book (seeded in code): coverage and cost per sq ft show for the owner only
    book = items(owner, False)
    fnd = next((i for i in book if i["name"].startswith("Foundation A")), None)
    check("Fortress demo book carries ArmorCoat costs with coverage and cost per sq ft", fnd and fnd["unitCost"] == 850 and fnd["coverage"] == 3000 and fnd["costPerCoverage"] == 0.2833, str(fnd and fnd.get("costPerCoverage")))
    gs = next((i for i in book if i["name"].startswith("Grind and Shine")), None)
    check("Grind and Shine service exists with a cost and no invented sell price", gs and gs["unitPrice"] == 0 and gs["unitCost"] > 0.5)
    check("dispatcher sees coverage but no cost fields", "costPerCoverage" not in json.dumps(items(disp, False)) and "unitCost" not in json.dumps(items(disp, False)))
    pg.get_by_test_id("cost-book-tab").click(); pg.wait_for_timeout(400)
    check("cost book shows coverage and cost per coverage cells", pg.get_by_test_id("coverage-cell").count() > 5 and pg.get_by_test_id("cost-per-coverage-cell").count() > 5)
    pg.reload(wait_until="networkidle"); pg.get_by_role("heading", name="Price book and cost book").wait_for(timeout=30000)
    if SHOTS:
        pg.screenshot(path=SHOTS + "/01-price-book.png")
        pg.get_by_test_id("cost-book-tab").click(); pg.wait_for_timeout(400); top(pg)
        pg.screenshot(path=SHOTS + "/02-cost-book.png")
        pg.get_by_role("button", name="Services").click()
    # import preview then confirm
    pg.get_by_label("Import price book").set_input_files(path)
    pg.get_by_test_id("import-preview").wait_for(timeout=15000)
    txt = pg.get_by_test_id("import-preview").inner_text()
    check("import preview shows 2 new, nothing saved yet", "2 new" in txt and not any(i["name"].endswith(S) for i in items(owner, False)), txt.replace("\n", " "))
    pg.get_by_test_id("import-confirm").click()
    pg.get_by_text("Imported 2 items").wait_for(timeout=15000)
    mine = {i["name"]: i for i in items(owner)}
    check("imported price, cost, category, type", mine[f"Sample E2E metallic {S}"]["unitCost"] == 3.1 and mine[f"Sample E2E metallic {S}"]["category"] == "metallic" and mine[f"Sample E2E pigment {S}"]["kind"] == "material")
    # inline edit price
    pg.get_by_label(f"Price for Sample E2E metallic {S}").fill("10.5"); pg.get_by_label(f"Price for Sample E2E metallic {S}").press("Enter")
    pg.get_by_text(f"Saved price for Sample E2E metallic {S}").wait_for(timeout=10000)
    check("inline price edit saved", {i["name"]: i for i in items(owner)}[f"Sample E2E metallic {S}"]["unitPrice"] == 10.5)
    # cost book tab, inline cost edit, margin
    pg.get_by_test_id("cost-book-tab").click()
    pg.get_by_label(f"Cost for Sample E2E metallic {S}").fill("3.5"); pg.get_by_label(f"Cost for Sample E2E metallic {S}").press("Enter")
    pg.get_by_text(f"Saved cost for Sample E2E metallic {S}").wait_for(timeout=10000)
    check("inline cost edit saved", {i["name"]: i for i in items(owner)}[f"Sample E2E metallic {S}"]["unitCost"] == 3.5)
    row = pg.locator("tr", has=pg.get_by_label(f"Cost for Sample E2E metallic {S}"))
    check("cost book shows margin", "%" in row.get_by_test_id("margin-cell").inner_text(), row.get_by_test_id("margin-cell").inner_text())
    check("cost book lists services and materials together", pg.get_by_label(f"Cost for Sample E2E pigment {S}").count() == 1)
    # export
    with pg.expect_download() as dl:
        pg.get_by_test_id("export-csv").click()
    csvtext = open(dl.value.path()).read()
    check("export has cost column and our items", csvtext.split("\n")[0].startswith("item,description,unit,price,cost,") and f"Sample E2E metallic {S}" in csvtext)
    # bulk archive
    pg.get_by_role("button", name="Services").click()
    pg.get_by_label(f"Select Sample E2E metallic {S}").check()
    pg.get_by_test_id("bulk-bar").wait_for()
    pg.get_by_role("button", name="Archive selected").click()
    pg.get_by_text("Archived 1 item").wait_for(timeout=10000)
    check("bulk archive worked", {i["name"]: i for i in items(owner)}[f"Sample E2E metallic {S}"]["archived"] is True)
    pg.get_by_role("button", name="Services").click()
    pg.get_by_label("Show archived").check()
    pg.get_by_label(f"Select Sample E2E metallic {S}").check()
    pg.get_by_role("button", name="Restore selected").click()
    pg.get_by_text("Restored 1 item").wait_for(timeout=10000)
    check("bulk restore worked", {i["name"]: i for i in items(owner)}[f"Sample E2E metallic {S}"]["archived"] is False)
    pg.get_by_label("Show archived").uncheck()
    pg.get_by_role("button", name="Services").click()
    # isolation
    check("another company's book has none of these items", not any(i["name"].endswith(S) for i in items(other)))
    mid = mine[f"Sample E2E metallic {S}"]["id"]
    check("another company can't edit or delete it", status("PATCH", f"/price-book/items/{mid}", other, {"unitPrice": 1}) == 404 and status("DELETE", f"/price-book/items/{mid}", other) == 404)
    # roles
    dpg = ctx.new_page(); goto(dpg, disp, "/price-book")
    dpg.get_by_role("heading", name="Price book and cost book").wait_for(timeout=30000)
    check("dispatcher: no Cost book tab, no cost column", dpg.get_by_test_id("cost-book-tab").count() == 0 and dpg.get_by_test_id("inline-cost").count() == 0 and "hidden for your role" in dpg.content())
    check("dispatcher can still edit prices", dpg.get_by_test_id("inline-price").count() > 0)
    cpg = ctx.new_page(); goto(cpg, crew, "/price-book")
    cpg.wait_for_timeout(2500)
    check("crew: no inline editing, no import/export", cpg.get_by_test_id("inline-price").count() == 0 and cpg.get_by_test_id("export-csv").count() == 0 and cpg.get_by_label("Import price book").count() == 0)
    # cleanup: archive the sample items so repeated runs stay tidy
    for n in (f"Sample E2E metallic {S}", f"Sample E2E pigment {S}"):
        req("PATCH", f"/price-book/items/{ {i['name']: i for i in items(owner)}[n]['id'] }", owner, {"archived": True})
    # screenshot of import preview for the record
    goto(pg, owner, "/price-book")
    pg.get_by_role("heading", name="Price book and cost book").wait_for(timeout=30000)
    pg.get_by_label("Import price book").set_input_files(path)
    pg.get_by_test_id("import-preview").wait_for(timeout=15000)
    top(pg)
    if SHOTS: pg.screenshot(path=SHOTS + "/03-import-preview.png")
    b.close()
print(f"{sum(ok)}/{len(ok)} checks passed"); raise SystemExit(0 if all(ok) else 1)
