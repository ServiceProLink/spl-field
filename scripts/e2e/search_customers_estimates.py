"""Customers + Estimates list search on the demo (made-up data only; read-only, changes nothing).
For each query type (name, street, city, zip, phone in 4 formats + partial digits, a two-word mix, no-match) it checks
the API result contains the expected made-up customer (Jordan Sample, 123 Sample Ave, Pensacola FL 32503, 850-555-0188,
estimate EST-1205) and leaves out a non-match, then types the query in the web search box and checks the table shows
the same rows as the API. Screenshots go to SHOTS.
Usage: API=... WEB=... SHOTS=dir python3 scripts/e2e/search_customers_estimates.py"""
import json, os, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4610"); WEB = os.environ.get("WEB", "http://localhost:4611"); SHOTS = os.environ.get("SHOTS", "/tmp")
NAME = "Jordan Sample"; EST = "EST-1205"
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra else ""), flush=True)
def req(m, p, t=None):
    r = urllib.request.Request(API + p, method=m, headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
def api_customers(q): return [f"{c['firstName']} {c['lastName']}" for c in req("GET", "/customers?q=" + urllib.parse.quote(q), tok)["customers"]]
def api_estimates(q): return [e["number"] for e in req("GET", "/estimates?q=" + urllib.parse.quote(q), tok)["estimates"]]
all_c = api_customers(""); all_e = api_estimates("")
check("baseline lists load", NAME in all_c and EST in all_e, f"{len(all_c)} customers, {len(all_e)} estimates")

QUERIES = [  # (slug, query, should include Jordan Sample / EST-1205)
    ("name-first", "jordan", True), ("name-full", "Jordan Sample", True), ("name-partial-upper", "JORD", True),
    ("street", "123 sample ave", True), ("city", "pensacola", True), ("zip", "32503", True),
    ("phone-digits", "8505550188", True), ("phone-dashes", "850-555-0188", True), ("phone-parens", "(850) 555-0188", True),
    ("phone-plus1", "+1 850 555 0188", True), ("phone-partial", "0188", True), ("mix-name-zip", "jordan 32503", True),
    ("no-match", "zzqx no such person", False),
]
with sync_playwright() as pw:
    b = pw.chromium.launch(args=["--disable-http2"])
    page = b.new_context(viewport={"width": 1280, "height": 860}, device_scale_factor=1.25).new_page()
    page.goto(f"{WEB}/login", wait_until="domcontentloaded"); page.evaluate("t => localStorage.setItem('spl.token', t)", tok)
    for kind, path, box_id, api_fn, target, cell in [
        ("customers", "/customers", "customer-search", api_customers, NAME, "td:nth-child(1)"),
        ("estimates", "/estimates", "estimate-search", api_estimates, EST, "td:nth-child(1)"),
    ]:
        page.goto(WEB + path, wait_until="networkidle"); box = page.get_by_test_id(box_id); box.wait_for(timeout=30000)
        page.wait_for_selector("tbody tr", timeout=30000)
        for i, (slug, q, hit) in enumerate(QUERIES):
            expected = api_fn(q)
            api_ok = (target in expected) == hit and (len(expected) < (len(all_c) if kind == "customers" else len(all_e)) or not hit)
            box.fill(q)
            page.wait_for_function("q => new URL(location.href).searchParams.get('q') === q", arg=q.strip(), timeout=10000)
            page.wait_for_timeout(900)  # debounce + fetch
            rows = [r.strip() for r in page.locator(f"tbody tr {cell}").all_inner_texts() if r.strip()]
            if not hit: rows = [r for r in rows if not r.startswith("No ")]
            ui_ok = sorted(rows) == sorted(expected)
            check(f"{kind}: '{q}' -> {'includes' if hit else 'excludes'} {target}; UI table == API", api_ok and ui_ok, f"api {len(expected)} rows, ui {len(rows)}")
            if slug in ("name-full", "street", "city", "zip", "phone-parens", "phone-partial", "no-match") or (kind == "customers" and slug == "phone-digits"):
                page.screenshot(path=f"{SHOTS}/{kind}-{i+1:02d}-{slug}.png", full_page=True)
        # Tabs still apply on top of the search (estimates), and clearing restores the full list.
        if kind == "estimates":
            box.fill("jordan"); page.wait_for_timeout(1200)
            for tab in ["open", "won", "lost", "all"]:
                page.get_by_role("button", name=tab, exact=True).click(); page.wait_for_timeout(300)
            page.get_by_role("button", name="lost", exact=True).click(); page.wait_for_timeout(300)
            lost_rows = page.locator("tbody tr td:nth-child(1)").all_inner_texts()
            check("estimates: search + 'lost' tab combine (EST-1205 is open, so not under lost)", EST not in lost_rows)
            page.screenshot(path=f"{SHOTS}/estimates-20-search-with-lost-tab.png", full_page=True)
            page.get_by_role("button", name="all", exact=True).click()
        page.get_by_role("button", name="Clear search").click(); page.wait_for_timeout(1200)
        n = len(page.locator("tbody tr td:nth-child(1) a").all())
        check(f"{kind}: clear (×) restores the full list", n == (len(all_c) if kind == "customers" else len(all_e)), f"{n} rows")
    # Deep link: ?q= in the URL pre-fills and filters.
    page.goto(f"{WEB}/customers?q=" + urllib.parse.quote("(850) 555-0188"), wait_until="networkidle"); page.wait_for_timeout(1500)
    rows = page.locator("tbody tr td:nth-child(1)").all_inner_texts()
    check("deep link /customers?q=(850) 555-0188 pre-fills and filters", page.get_by_test_id("customer-search").input_value() == "(850) 555-0188" and NAME in rows)
    b.close()
print(f"{sum(ok)}/{len(ok)} checks passed")
raise SystemExit(0 if all(ok) else 1)
