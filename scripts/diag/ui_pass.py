import json, sys, urllib.request, os, re
from playwright.sync_api import sync_playwright
API = os.environ.get("API", "http://localhost:4399"); WEB = os.environ.get("WEB", "http://localhost:3399")
OUT = sys.argv[1] if len(sys.argv) > 1 else "/workspace/spl-field-demo/diag-nov30/ui"
os.makedirs(OUT, exist_ok=True)
def tok(q=""):
    r = urllib.request.Request(API + "/auth/demo" + q, method="POST"); return json.load(urllib.request.urlopen(r))["token"]
def get(path, t):
    r = urllib.request.Request(API + path); r.add_header("authorization", "Bearer " + t); return json.load(urllib.request.urlopen(r))
roles = {"owner": tok(), "dispatcher": tok("?as=dispatcher"), "crew": tok("?as=crew"), "sample-owner": tok("?company=co_sample")}
o = roles["owner"]
J = get("/jobs", o)["jobs"][0]["id"]; E = get("/estimates", o)["estimates"][0]; I = get("/invoices", o)["invoices"][0]; C = get("/customers", o)["customers"][0]["id"]
pages = ["/", "/schedule", "/jobs", f"/jobs/{J}", "/jobs/new", "/customers", f"/customers/{C}", "/customers/new", "/leads", "/pipeline", "/estimates", f"/estimates/{E['id']}", f"/estimates/{E['id']}/present", "/estimates/new",
  "/invoices", f"/invoices/{I['id']}", "/price-book", "/ai-rep", "/ask", "/time", "/timesheets", "/reporting", "/profit", "/expenses", "/team", "/settings", "/settings/import", "/settings/billing", "/settings/payments", "/settings/roles",
  "/settings/integrations", "/settings/gohighlevel", "/settings/notifications", "/settings/automations", "/settings/accounting", "/settings/lead-sources", "/settings/ai-rep", "/onboarding", "/platform", "/account", "/delete-account", "/templates", "/checklists", "/booking", "/sync", "/settings/trash", "/settings/outbox", "/settings/feedback", "/events/new", "/account/password"]
public = [f"/e/{E['publicToken']}", f"/pay/{I['publicToken']}", "/signup", "/login", "/privacy", "/terms", "/terms/fortress", "/delete-account"]
issues = []
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-http2"])  # box DNS maps every host to one tunnel IP, so HTTP/2 coalescing misroutes *.fly.dev
    for role, t in roles.items():
        for width in (1280, 390):
            ctx = b.new_context(viewport={"width": width, "height": 900}, device_scale_factor=1)
            ctx.add_init_script(f"localStorage.setItem('spl.token', {json.dumps(t)})")
            page = ctx.new_page(); errs = []
            page.on("pageerror", lambda e: errs.append(("pageerror", str(e)[:200])))
            page.on("console", lambda m: errs.append(("console", m.text[:200])) if m.type == "error" else None)
            page.on("response", lambda r: errs.append(("http", f"{r.status} {r.url[:120]}")) if r.status >= 500 else None)
            for path in (pages if role != "public" else []) + (public if role == "owner" else []):
                errs.clear()
                try:
                    page.goto(WEB + path, wait_until="networkidle", timeout=30000)
                except Exception as e:
                    errs.append(("goto", str(e)[:120]))
                page.wait_for_timeout(400)
                over = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
                body = page.inner_text("body")[:4000]
                crash = bool(re.search(r"Application error|Unhandled Runtime Error|Something went wrong|NaN|undefined|\[object Object\]", body))
                bad = [e for e in errs if not ("401" in e[1] or "403" in e[1] or "404" in e[1] or "Failed to load resource" in e[1])]
                name = f"{role}-{width}-" + (path.strip("/").replace("/", "_") or "home")[:60]
                if bad or over > 4 or crash:
                    issues.append({"role": role, "width": width, "path": path, "overflow": over, "crashText": crash and re.search(r"Application error|Unhandled Runtime Error|Something went wrong|NaN|undefined|\[object Object\]", body).group(0), "errors": bad[:4]})
                if width == 390 or role in ("owner",):
                    page.screenshot(path=f"{OUT}/{name}.png", full_page=False)
            ctx.close()
    b.close()
json.dump(issues, open(f"{OUT}/issues.json", "w"), indent=1)
for i in issues: print(json.dumps(i)[:300])
print("issues", len(issues))
