"""Regression for Michael's Edge traces (Nov 25, 2026 ~7:00 PM CT, build drag-diag-1).

Edge sent a clean mouse sequence (pointerdown, pointermoves, pointerup, buttons 1 -> 0), but the
release landed in the target column's x-range *below its last card*: columns were only as tall as
their cards and the page was scrolled down past a short column, so elementFromPoint found the board
background, not a column. Result was "skipped:no-column-under-pointer" and the card sprang back.

This replays that: 1528x839 viewport at 125% scale, page scrolled so the target column ends above
the release point, then the same pointer sequence. Sample data only.
Usage: API=... WEB=... python3 scripts/e2e/pipeline_short_column_drop.py
"""
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311")
def req(m, p, t=None, b=None):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
leads = [l for l in req("GET", "/pipeline", tok)["leads"] if not l.get("archived")]
def stage_of(lead_id): return next(l for l in req("GET", "/pipeline", tok)["leads"] if l["id"] == lead_id)["status"]
# Make First Contact tall (like the demo board Michael saw) so the page scrolls; restore afterwards.
fillers = [l for l in leads if l["status"] in ("Lost", "Won")][:8]
originals = {l["id"]: l["status"] for l in fillers}
for l in fillers: req("PATCH", f"/leads/{l['id']}", tok, {"status": "First Contact"})
lead = next(l for l in leads if l["status"] == "First Contact" and l["id"] not in originals)
target = "Second Contact"
JS = """([num, target]) => {
  const card = document.querySelector(`[data-card='${num}']`);
  const col = document.querySelector(`[data-testid=pipeline-board] section[data-stage='${target}']`);
  const cards = Array.from(col.querySelectorAll('[data-testid=pipeline-card]'));
  const s = card.getBoundingClientRect(), d = col.getBoundingClientRect();
  const lastBottom = cards.length ? cards[cards.length - 1].getBoundingClientRect().bottom : d.top + 60;
  const sx = s.left + 40, sy = s.top + 20, ex = d.left + d.width / 2, ey = Math.min(window.innerHeight - 30, lastBottom + 120);
  const under = document.elementFromPoint(ex, ey);
  const base = { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  card.dispatchEvent(new PointerEvent('pointerdown', { ...base, button: 0, buttons: 1, clientX: sx, clientY: sy }));
  for (let i = 1; i <= 14; i++) window.dispatchEvent(new PointerEvent('pointermove', { ...base, button: -1, buttons: 1, clientX: sx + (ex - sx) * i / 14, clientY: sy + (ey - sy) * i / 14 }));
  window.dispatchEvent(new PointerEvent('pointerup', { ...base, button: 0, buttons: 0, clientX: ex, clientY: ey }));
  return { release: [Math.round(ex), Math.round(ey)], colBottom: Math.round(d.bottom), lastCardBottom: Math.round(lastBottom), underStage: under?.closest('[data-stage]')?.dataset.stage ?? null };
}"""
ok = False
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--disable-http2"]); pg = b.new_page(viewport={"width": 1528, "height": 839}, device_scale_factor=1.25)
        pg.goto(WEB + "/", wait_until="networkidle"); pg.goto(WEB + "/pipeline", wait_until="networkidle"); pg.wait_for_timeout(1000)
        pg.locator(f"[data-card='{lead['number']}']").scroll_into_view_if_needed(); pg.mouse.wheel(0, 250); pg.wait_for_timeout(400)
        info = pg.evaluate(JS, [lead["number"], target]); pg.wait_for_timeout(1800)
        got = stage_of(lead["id"]); ok = got == target
        print(("PASS" if ok else "FAIL"), f"release below the last card of a short column -> {target}: {got}", info)
        b.close()
finally:
    req("PATCH", f"/leads/{lead['id']}", tok, {"status": "First Contact"})
    for lid, st in originals.items(): req("PATCH", f"/leads/{lid}", tok, {"status": st})
sys.exit(0 if ok else 1)
