"""Pipeline drag must land for every way a browser can report the release (Windows precision
touchpads in Edge, pens, touch): pointerup, pointercancel, lostpointercapture only, mouseup only,
pointerup with 0,0 coordinates, buttons=0 moves, pen and touch pointer types. Sample data only.
Usage: API=http://localhost:4310 WEB=http://localhost:4311 python3 scripts/e2e/pipeline_pointer_variants.py
"""
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4310"); WEB = os.environ.get("WEB", "http://localhost:4311")
def req(m, p, t=None, b=None):
    r = urllib.request.Request(API + p, method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + t} if t else {})})
    return json.loads(urllib.request.urlopen(r, timeout=120).read())
tok = req("POST", "/auth/demo")["token"]
leads = [l for l in req("GET", "/pipeline", tok)["leads"] if not l.get("archived")]
lead = next((l for l in leads if l["status"] == "New Lead"), leads[0]); original = lead["status"]
def set_stage(s): req("PATCH", f"/leads/{lead['id']}", tok, {"status": s})
def api_stage(): return next(l for l in req("GET", "/pipeline", tok)["leads"] if l["id"] == lead["id"])["status"]
JS = """([num, target, v]) => {
  const card = document.querySelector(`[data-card='${num}']`);
  const col = document.querySelector(`[data-testid=pipeline-board] section[data-stage='${target}']`);
  const s = card.getBoundingClientRect(), d = col.getBoundingClientRect();
  const sx = s.left + 30, sy = s.top + 18, dx = d.left + d.width / 2, dy = d.top + Math.min(130, d.height - 20);
  const base = { bubbles: true, cancelable: true, composed: true, pointerId: v.id || 7, pointerType: v.type || 'mouse', isPrimary: true };
  card.dispatchEvent(new PointerEvent('pointerdown', { ...base, button: 0, buttons: 1, clientX: sx, clientY: sy }));
  for (let i = 1; i <= 12; i++) {
    const x = sx + (dx - sx) * i / 12, y = sy + (dy - sy) * i / 12;
    window.dispatchEvent(new PointerEvent('pointermove', { ...base, button: -1, buttons: v.buttons0 ? 0 : 1, clientX: x, clientY: y }));
  }
  const ex = v.zero ? 0 : dx, ey = v.zero ? 0 : dy;
  if (v.end === 'pointerup') window.dispatchEvent(new PointerEvent('pointerup', { ...base, button: 0, buttons: 0, clientX: ex, clientY: ey }));
  if (v.end === 'pointercancel') window.dispatchEvent(new PointerEvent('pointercancel', { ...base, clientX: 0, clientY: 0 }));
  if (v.end === 'lost') card.dispatchEvent(new PointerEvent('lostpointercapture', { ...base, clientX: 0, clientY: 0 }));
  if (v.end === 'mouseup') window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: ex, clientY: ey }));
  if (v.end === 'cancel-then-up') { window.dispatchEvent(new PointerEvent('pointercancel', { ...base })); window.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: sx, clientY: sy })); }
}"""
VARIANTS = [
  ("mouse pointerup", {"end": "pointerup"}), ("pen pointerup", {"type": "pen", "end": "pointerup"}),
  ("touch pointerup", {"type": "touch", "end": "pointerup"}), ("pointercancel at target", {"end": "pointercancel"}),
  ("pointerup with 0,0 coords", {"end": "pointerup", "zero": True}), ("lostpointercapture only", {"end": "lost"}),
  ("mouseup only", {"end": "mouseup"}), ("buttons=0 moves", {"end": "pointerup", "buttons0": True}),
  ("pointercancel then pointerup", {"end": "cancel-then-up"}),
]
fails = 0
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"]); pg = b.new_page(viewport={"width": 1440, "height": 900})
    try:
        for target in ["First Contact", "Third Contact"]:
            for name, v in VARIANTS:
                set_stage("New Lead")
                pg.goto(WEB + "/", wait_until="networkidle"); pg.wait_for_timeout(500)
                pg.goto(WEB + "/pipeline", wait_until="networkidle"); pg.wait_for_timeout(900)
                pg.evaluate(JS, [lead["number"], target, v]); pg.wait_for_timeout(1500)
                ok = api_stage() == target; fails += 0 if ok else 1
                print(("PASS" if ok else "FAIL"), f"{name} -> {target}: {api_stage()}")
    finally:
        set_stage(original); b.close()
print(f"{18 - fails}/18 passed"); sys.exit(1 if fails else 0)
