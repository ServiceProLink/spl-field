"""Won/Lost archive on the pipeline: the 60-day note, the archived view, and Archive/Unarchive from a card's
Move menu. Sample data only. Usage: API=... WEB=... [SHOTS=dir] python3 scripts/e2e/pipeline_archive.py"""
import json, os, re, sys, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311"); SHOTS = os.environ.get("SHOTS", "")
def req(m, p, t=None, b=None):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
def leads(): return {l["id"]: l for l in req("GET", "/pipeline", tok)["leads"]}
before = leads()
old_won = [l for l in before.values() if l["status"] == "Won" and l.get("archivedReason") == "older_than_60_days"]
open_lead = next(l for l in before.values() if l["status"] == "New Lead" and not l["archived"])
ok = []
def check(name, cond, extra=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""), flush=True)
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); pg = b.new_page(viewport={"width": 1528, "height": 839}, device_scale_factor=1.25)
    pg.goto(WEB + "/", wait_until="networkidle"); pg.goto(WEB + "/pipeline", wait_until="networkidle"); pg.wait_for_timeout(1000)
    won = pg.locator("[data-testid=pipeline-board] section[data-stage='Won']")
    won.scroll_into_view_if_needed()
    note = won.locator("[data-testid=archive-note]").inner_text()
    check("Won column note", re.search(r"Showing last 60 days · \d+ archived", note), repr(note))
    check("note count matches API", f"{len(old_won)} archived" in note, f"api={len(old_won)}")
    check("no old Won card on the board", all(won.locator(f"[data-card='{l['number']}']").count() == 0 for l in old_won))
    if SHOTS: pg.screenshot(path=f"{SHOTS}/09-won-column-60-day-note.png")
    # Manual archive from the Move menu
    card = pg.locator(f"[data-card='{open_lead['number']}']"); card.scroll_into_view_if_needed()
    card.get_by_role("button", name=f"Move {open_lead['number']}", exact=True).click()
    card.locator("[data-testid=archive-toggle]").click(); pg.wait_for_timeout(1500)
    check("manual archive saved", leads()[open_lead["id"]]["archived"] is True)
    check("archived card left the board", pg.locator(f"[data-card='{open_lead['number']}']").count() == 0)
    # Archived view
    pg.get_by_role("button", name=re.compile(r"View archived items")).click(); pg.wait_for_timeout(600)
    check("archive banner", pg.locator("[data-testid=archive-banner]").is_visible())
    check("old Won leads listed in the archive", old_won and pg.locator(f"[data-card='{old_won[0]['number']}']").count() == 1)
    check("manually archived lead listed", pg.locator(f"[data-card='{open_lead['number']}']").count() == 1)
    pg.locator("[data-testid=pipeline-board] section[data-stage='Won']").scroll_into_view_if_needed()
    if SHOTS: pg.screenshot(path=f"{SHOTS}/10-archived-view.png")
    # Unarchive from the archive
    card = pg.locator(f"[data-card='{open_lead['number']}']")
    card.get_by_role("button", name=f"Move {open_lead['number']}", exact=True).click()
    card.locator("[data-testid=archive-toggle]").click(); pg.wait_for_timeout(1500)
    check("unarchive saved", leads()[open_lead["id"]]["archived"] is False)
    pg.get_by_role("button", name="Back to the board").click(); pg.wait_for_timeout(600)
    check("lead back on the board in New Lead", pg.locator(f"section[data-stage='New Lead'] [data-card='{open_lead['number']}']").count() == 1)
    # Estimates tab note
    pg.get_by_role("button", name="Estimates", exact=True).click(); pg.wait_for_timeout(600)
    check("estimates Won Job/Lost have the note", pg.locator("[data-testid=archive-note]").count() == 2)
    b.close()
print("RESULT", sum(ok), "/", len(ok)); sys.exit(0 if all(ok) else 1)
