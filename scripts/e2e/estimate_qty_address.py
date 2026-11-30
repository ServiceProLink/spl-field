"""Estimate line quantity + address lookup on the new-estimate sheet. Sample customers and public landmark
addresses only. Usage: API=... WEB=... [SHOTS=dir] python3 scripts/e2e/estimate_qty_address.py"""
import json, os, re, sys, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
def top(pg): pg.evaluate("() => { for (const el of document.querySelectorAll('*')) if (el.scrollTop) el.scrollTop = 0; window.scrollTo(0, 0); }")
def pick_flake(pg, qty):
    sel = pg.get_by_label("Add from price book")
    sel.select_option(label=next(o for o in sel.locator("option").all_inner_texts() if o.startswith("Flake · Full-broadcast")))
    pg.get_by_label("Color or flake option").select_option(label="Domino")
    pg.get_by_label("Quantity to add").fill(qty)
def saved_line(eid):
    e = req("GET", f"/estimates/{eid}", tok)["estimate"]; lines = e["options"][0]["lines"]
    return (lines[0] if lines else None), e["subtotal"]
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); pg = b.new_page(viewport={"width": 1528, "height": 839}, device_scale_factor=1.25)
    pg.goto(WEB + "/", wait_until="networkidle")
    # 1) Add line with qty 400.
    e1 = req("POST", "/estimates", tok, {"firstName": "Sample", "lastName": "QtyAdd"})["estimate"]
    pg.goto(f"{WEB}/estimates/{e1['id']}", wait_until="networkidle")
    pick_flake(pg, "400")
    if SHOTS: top(pg); pg.screenshot(path=f"{SHOTS}/15-add-row-with-qty.png")
    pg.get_by_role("button", name="Add line", exact=True).click()
    row = pg.locator("table tbody tr").first
    check("row added", pg.locator("table tbody tr").count() == 1)
    check("row qty 400", pg.get_by_label("Quantity for Full-broadcast flake system").input_value() == "400")
    check("row total $2,600.00", "$2,600.00" in row.inner_text(), row.inner_text().replace("\n", " | "))
    check("row color Domino", pg.get_by_label("Color for Full-broadcast flake system").input_value() == "Domino")
    check("live subtotal", re.search(r"Subtotal\s*\$2,600\.00", pg.locator("body").inner_text()) is not None)
    pg.get_by_role("button", name="Save lines").click(); pg.get_by_test_id("lines-note").wait_for()
    line, sub = saved_line(e1["id"])
    check("saved qty/subtotal", line and line["qty"] == 400 and sub == 2600, f"{line and line['qty']} {sub}")
    pg.reload(wait_until="networkidle"); pg.wait_for_timeout(800)
    check("after reload total $2,600.00", "$2,600.00" in pg.locator("table tbody tr").first.inner_text())
    if SHOTS: top(pg); pg.screenshot(path=f"{SHOTS}/16-qty-line-saved.png")
    # 2) Michael's sequence: pick, color, qty, then Save lines without Add line.
    e2 = req("POST", "/estimates", tok, {"firstName": "Sample", "lastName": "QtySaveOnly"})["estimate"]
    pg.goto(f"{WEB}/estimates/{e2['id']}", wait_until="networkidle")
    pick_flake(pg, "400")
    pg.get_by_role("button", name="Save lines").click(); pg.get_by_test_id("lines-note").wait_for()
    note = pg.get_by_test_id("lines-note").inner_text()
    line, sub = saved_line(e2["id"])
    check("Save lines keeps the picked item", line and line["qty"] == 400 and sub == 2600, f"{note!r} {sub}")
    check("table shows it", pg.locator("table tbody tr").count() == 1 and "$2,600.00" in pg.locator("table tbody tr").first.inner_text())
    # 3) Address lookup on the new-estimate sheet (public landmarks).
    for q, want in [("400 S Palafox St", "Pensacola"), ("1070 Shoreline Dr", "Gulf Breeze"), ("222 W Main St", "Pensacola"), ("1750 Creighton Rd", "Pensacola"), ("4200 Mobile Hwy", "Mobile H"), ("8543 Navarre Pkwy", "Navarre"), ("11000 University Pkwy", "Pensacola")]:
        pg.goto(WEB + "/estimates/new", wait_until="networkidle")
        street = pg.get_by_label("Street address"); street.click(); street.press_sequentially(q, delay=60)
        try:
            pg.get_by_test_id("address-suggestions").wait_for(timeout=12000)
            first = pg.get_by_test_id("address-suggestions").get_by_role("option").first
            label = first.inner_text()
            if SHOTS and q == "222 W Main St": pg.screenshot(path=f"{SHOTS}/17-address-suggestions.png")
            first.click()
            # Google rows fill the ZIP a moment after the pick (/geocode/place); keyless rows have it at once.
            try: pg.wait_for_function("() => (document.querySelector('input[name=postalCode]')?.value || '').length >= 5", timeout=8000)
            except Exception: pass
            filled = [pg.get_by_label("City").input_value(), pg.get_by_label("State").input_value(), pg.get_by_label("ZIP").input_value()]
            check(f"lookup {q!r}", want in label and all(filled), f"-> {label} | filled {filled}")
        except Exception as err:
            check(f"lookup {q!r}", False, str(err)[:120])
    # 4) No match: hint + manual entry still works.
    pg.goto(WEB + "/estimates/new", wait_until="networkidle")
    street = pg.get_by_label("Street address"); street.click(); street.press_sequentially("99 Zzqxv Qwvt Lane", delay=40)
    try:
        pg.get_by_test_id("address-no-match").wait_for(timeout=15000); check("no-match hint", True)
    except Exception:
        # With Google Places on, nonsense still gets far-away fuzzy rows instead of the hint. What matters: the typed
        # street stays and the city/ZIP can be typed by hand.
        pg.keyboard.press("Escape"); pg.get_by_label("City").fill("Pensacola"); pg.get_by_label("ZIP").fill("32501")
        check("no match: typed street kept, manual city/ZIP entry works", pg.get_by_label("Street address").input_value() == "99 Zzqxv Qwvt Lane" and pg.get_by_label("ZIP").input_value() == "32501")
    if SHOTS: pg.screenshot(path=f"{SHOTS}/18-address-no-match-manual.png")
    b.close()
print("RESULT", sum(ok), "/", len(ok)); sys.exit(0 if all(ok) else 1)
