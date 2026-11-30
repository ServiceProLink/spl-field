"""Nov 30 full-feature API diagnostic against the DEMO (sample data only; creates Diag Sample records; demo resets on restart).
Usage: python3 feature_api.py https://spl-field-demo-api.fly.dev https://spl-field-demo-web.fly.dev"""
import base64, json, re, sys, urllib.request, urllib.error
A = sys.argv[1]; W = sys.argv[2]
ok = []; rows = []
def check(area, name, cond, extra=""):
    ok.append(bool(cond)); rows.append((area, name, bool(cond), extra)); print(("PASS " if cond else "FAIL ") + f"[{area}] {name}" + (f"  [{extra}]" if extra else ""), flush=True)
def req(method, path, token=None, body=None, raw=False, base=None):
    data = None if body is None else json.dumps(body).encode()
    r = urllib.request.Request((base or A) + path, data=data, method=method)
    r.add_header("content-type", "application/json")
    if token: r.add_header("authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(r, timeout=90) as resp: t = resp.read(); code = resp.status; ct = resp.headers.get("content-type", "")
    except urllib.error.HTTPError as e: t = e.read(); code = e.code; ct = e.headers.get("content-type", "")
    if raw: return code, t, ct
    try: return code, json.loads(t)
    except Exception: return code, t.decode(errors="replace")[:500]
COST = re.compile(r'"(unitCost|unit_cost|cost|costTotal|profit|margin|privateNotes)"\s*:(?!\s*(null|0[,}]|\[\]|false))', re.I)

# 1. Health / demo mode
c, h = req("GET", "/health"); check("Health", "API healthy, GHL mock (no real texts/emails)", c == 200 and h.get("ghlMode") == "mock", json.dumps(h))
# 2. Sign-in, demo entry, company picker, roles
c, comps = req("GET", "/auth/demo/companies"); names = [x["companyName"] for x in comps.get("companies", [])]
check("Sign-in", "demo company picker lists the sample companies", c == 200 and len(names) >= 3, ", ".join(names))
tok = {}
for role, q in [("owner", ""), ("dispatcher", "?as=dispatcher"), ("crew", "?as=crew"), ("sample", "?company=co_sample")]:
    c, b = req("POST", "/auth/demo" + q); tok[role] = b.get("token") if c == 200 else None
    me = req("GET", "/auth/me", tok[role])[1] if tok[role] else {}
    u = me.get("user", me)
    check("Sign-in", f"demo entry as {role}", bool(tok[role]) and u.get("role") in ({"owner": ["owner"], "dispatcher": ["dispatcher"], "crew": ["crew_member", "crew_lead", "crew"], "sample": ["owner"]}[role]), f"role={u.get('role')} company={u.get('companyId')}")
O, D, CR, S = tok["owner"], tok["dispatcher"], tok["crew"], tok["sample"]
c, b = req("POST", "/auth/login", None, {"email": "nobody@example.com", "password": "wrong-password"})
check("Sign-in", "wrong password is refused", c in (400, 401), str(c))
c, b = req("GET", "/auth/me"); check("Sign-in", "no token -> 401", c == 401, str(c))
c, b = req("GET", "/auth/companies", O); check("Sign-in", "company list for the signed-in user", c == 200, str(c))
# Company isolation
own_c = req("GET", "/customers", O)[1]["customers"]; samp_c = req("GET", "/customers", S)[1]["customers"]
check("Roles", "sample company sees none of the demo company's customers", not ({x["id"] for x in own_c} & {x["id"] for x in samp_c}), f"{len(own_c)} vs {len(samp_c)}")
c, b = req("GET", f"/customers/{own_c[0]['id']}", S); check("Roles", "other company's customer by id -> 404", c == 404, str(c))
# Crew scoping
crew_c = req("GET", "/customers", CR)[1]["customers"]; crew_e = req("GET", "/estimates", CR)[1]["estimates"]; all_e = req("GET", "/estimates", O)[1]["estimates"]
check("Roles", "crew sees fewer customers/estimates than the office", len(crew_c) < len(own_c) and len(crew_e) < len(all_e), f"crew {len(crew_c)}/{len(crew_e)} office {len(own_c)}/{len(all_e)}")
for p in ["/invoices", "/billing", "/users", "/outbox"]:
    c, b = req("GET", p, CR); check("Roles", f"crew blocked from {p}", c in (403, 404), str(c))
dis_e = req("GET", f"/estimates/{all_e[0]['id']}", D)[1]
check("Roles", "dispatcher gets no unit cost/profit on estimates", not COST.search(json.dumps(dis_e)))
# 3. Customers + search
c, b = req("GET", "/customers?q=" + urllib.parse.quote("(850) 555-0188") if False else "/customers?q=%28850%29%20555-0188", O)
check("Customers", "search by phone (formatted)", c == 200 and any(x["lastName"] == "Sample" and x["firstName"] == "Jordan" for x in b["customers"]), str(len(b.get("customers", []))))
c, b = req("GET", "/customers?q=pensacola%2032503", O); check("Customers", "search by city + zip", c == 200 and len(b["customers"]) >= 1)
c, b = req("GET", f"/customers/{own_c[0]['id']}", O); check("Customers", "customer detail", c == 200 and "customer" in b)
# 4. Leads / pipeline
c, b = req("GET", "/leads", O); check("Leads", "leads list", c == 200, str(len(b.get("leads", [])) if isinstance(b, dict) else b))
c, b = req("GET", "/pipeline", O); check("Pipeline", "pipeline board loads with stages", c == 200 and isinstance(b, dict), ",".join(list(b.keys())[:5]) if isinstance(b, dict) else "")
c, b = req("GET", "/lead-sources", O); check("Leads", "lead sources", c == 200)
# 5. Estimates: settings, create, price book, discount, deposit
c, sc = req("GET", "/settings/company", O); co = sc.get("company", sc)
check("Estimates", "Settings: 50% deposit, 10% discount capped $500", co.get("estimateDepositPercent") == 50 and co.get("estimateDiscount", {}).get("percent") == 10 and co.get("estimateDiscount", {}).get("cap") == 500, json.dumps(co.get("estimateDiscount")))
pb = req("GET", "/price-book", O)[1]; items = pb.get("items", pb if isinstance(pb, list) else [])
flake = next((i for i in items if "flake" in i["name"].lower() and (i.get("unitPrice") or i.get("price")) == 6.5), None)
check("Price book", "price book has Full-broadcast flake $6.50/sq ft", bool(flake), flake["name"] if flake else "")
c, b = req("POST", "/estimates", O, {"firstName": "Diag", "lastName": "Sample", "phone": "+18505550199", "email": "diag.sample@example.com", "address1": "1 Diag Test Ln", "city": "Pensacola", "state": "FL", "postalCode": "32501"})
check("Estimates", "create estimate", c == 201, str(c)); est = b["estimate"]; EID = est["id"]; opt = est["options"][0]["id"]
line = {"kind": "service", "name": flake["name"] if flake else "Full-broadcast flake system", "qty": 480, "unit": "sq ft", "unitPrice": 6.5, "itemId": flake["id"] if flake else None}
c, b = req("PATCH", f"/estimates/{EID}", O, {"optionId": opt, "lines": [line], "applyCompanyDiscount": True})
e = req("GET", f"/estimates/{EID}", O)[1]["estimate"]
check("Estimates", "480 sq ft x $6.50: 10% military/first responder = $312, total $2,808, 50% deposit $1,404", (e.get("discountAmount"), e.get("total"), e.get("depositAmount")) == (312, 2808, 1404), f"{e.get('discountAmount')} {e.get('total')} {e.get('depositAmount')}")
c, b = req("PATCH", f"/estimates/{EID}", O, {"optionId": opt, "lines": [{**line, "qty": 1500}]})
e = req("GET", f"/estimates/{EID}", O)[1]["estimate"]
check("Estimates", "1,500 sq ft ($9,750): discount capped at $500, deposit $4,625", (e.get("discountAmount"), e.get("depositAmount")) == (500, 4625), f"{e.get('discountAmount')} {e.get('total')} {e.get('depositAmount')}")
c, b = req("PATCH", f"/estimates/{EID}", O, {"optionId": opt, "lines": [line], "summary": "Diag sample garage"})
check("Estimates", "edit estimate (lines + summary)", c == 200, str(c))
TOKEN = e["publicToken"]
# Public estimate
c, pub = req("GET", f"/public/estimates/{TOKEN}"); s = json.dumps({**pub, "estimate": {**pub.get("estimate", {}), "terms": None}}) if isinstance(pub, dict) else ""
check("Public estimate", "public JSON loads, no cost/profit/private notes", c == 200 and not COST.search(s), str(c))
c, page, ct = req("GET", f"/public/estimates/{TOKEN}/page", raw=True); html = page.decode(errors="replace")
check("Public estimate", "estimate page: Approve fine print agrees to Terms and Conditions", c == 200 and "Terms and Conditions" in html and "Diag" in html, str(c))
check("Public estimate", "page shows 10% discount and 50% deposit", "-$312.00" in html and "$1,404.00" in html)
check("Public estimate", "page has no unit cost / profit", not re.search(r"unit cost|profit", html, re.I))
c, pdf, ct = req("GET", f"/public/estimates/{TOKEN}/document.pdf", raw=True); check("Public estimate", "PDF downloads", c == 200 and pdf[:4] == b"%PDF", ct)
c, page, ct = req("GET", f"/e/{TOKEN}", raw=True, base=W); check("Public estimate", "web link /e/<token> loads", c == 200, str(c))
slug = co.get("slug") or "fortress"
c, t, ct = req("GET", f"/public/companies/{slug}/terms", raw=True); tt = t.decode(errors="replace")
check("Terms", "company terms: Version 2, effective Dec 1 2026, 3106 address, cure times", c == 200 and "December 1, 2026" in tt and "3106" in tt and "12 hours" in tt, str(c))
# Send paths (demo: must not leave the system)
c, pv = req("GET", f"/estimates/{EID}/send-preview", O)
check("Sending", "text preview has the estimate link and no separate terms link", c == 200 and TOKEN in pv["text"]["body"] and "terms" not in pv["text"]["body"].lower(), pv["text"]["body"][:120].replace("\n", " | ") if c == 200 else str(c))
check("Sending", "email preview has subject, link and payment section", c == 200 and pv["email"]["subject"] and TOKEN in pv["email"]["html"] and "We accept credit card" in pv["email"]["html"])
c, sent = req("POST", f"/estimates/{EID}/send", O, {})
st = [m["status"] for m in sent.get("messages", [])] if isinstance(sent, dict) else []
check("Sending", "Send on demo: outbound blocked, nothing really sent", c == 200 and sent.get("outbound") == "blocked" and "sent" not in st, f"outbound={sent.get('outbound') if isinstance(sent, dict) else c} statuses={st}")
c, ob = req("GET", "/outbox", O); check("Sending", "outbox records the attempt as blocked/draft", c == 200 and any(m.get("status") in ("blocked", "draft", "send_blocked") for m in ob.get("messages", ob.get("outbox", []))), str(c))
# Approve / decline
c, b = req("POST", f"/public/estimates/{TOKEN}/approve", None, {"optionId": opt})
e = req("GET", f"/estimates/{EID}", O)[1]["estimate"]
check("Approve/decline", "customer Approve -> customer_approved with consent", c in (200, 201) and e["status"] == "customer_approved", f"{c} {e['status']}")
c, b = req("POST", f"/public/estimates/{TOKEN}/approve", None, {"optionId": opt}); check("Approve/decline", "second approve -> 409", c == 409, str(c))
c, b2 = req("POST", "/estimates", O, {"firstName": "Diag", "lastName": "Declineflow", "email": "diag.decline@example.com"}); t2 = b2["estimate"]["publicToken"]
c, b = req("POST", f"/public/estimates/{t2}/decline", None, {"reason": "Diag test"}); e2 = req("GET", f"/estimates/{b2['estimate']['id']}", O)[1]["estimate"]
check("Approve/decline", "customer Decline -> declined", e2["status"] == "declined", f"{c} {e2['status']}")
# Deposit payment quote (demo records nothing)
for method, fee in [("card", 41.02), ("ach", 5.0)]:
    c, q = req("POST", f"/public/estimates/{TOKEN}/deposit/checkout", None, {"method": method})
    check("Payments", f"deposit {method} quote 1404 + {fee}", c == 200 and q.get("amount") == 1404 and q.get("processingFee") == fee, json.dumps(q)[:160])
c, sp = req("GET", "/settings/payments", O); check("Payments", "Settings > Payments readable (fees configured)", c == 200, str(c))
# Job from estimate, schedule, photos, measurements, invoice
c, b = req("POST", f"/estimates/{EID}/copy", O); JID = b.get("jobId") if isinstance(b, dict) else None
check("Jobs", "approved estimate -> job", c == 200 and bool(JID), str(c))
c, j = req("GET", f"/jobs/{JID}", O); check("Jobs", "job detail", c == 200)
c, j = req("GET", f"/jobs/{JID}", CR); check("Roles", "crew can't open an unassigned job", c in (403, 404), str(c))
c, cal = req("GET", "/calendar", O); check("Scheduling", "calendar loads", c == 200)
png = base64.b64encode(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")).decode()
c, ph = req("POST", f"/jobs/{JID}/photos", O, {"contentType": "image/png", "dataBase64": png, "category": "before"})
check("Photos", "upload a job photo", c == 201, str(c))
if c == 201:
    c2, img, ct = req("GET", f"/photos/{ph['photo']['id']}/content", O, raw=True); check("Photos", "photo downloads as an image", c2 == 200 and ct.startswith("image/"), ct)
c, b = req("POST", f"/jobs/{JID}/photos", O, {"contentType": "text/html", "dataBase64": base64.b64encode(b"<script>").decode()}); check("Photos", "non-image upload refused", c == 400, str(c))
c, m = req("GET", f"/jobs/{JID}/measurements", O); check("Measurements", "job reads estimate measurements", c == 200)
c, m = req("PUT", f"/estimates/{EID}/measurements", CR, {"areas": []}); check("Measurements", "crew can't edit an unassigned estimate's areas", c in (403, 404), str(c))
c, inv = req("POST", f"/jobs/{JID}/invoice", O, {}); check("Invoices", "create invoice from job", c in (200, 201), str(c))
itok = (inv.get("invoice") or {}).get("publicToken") if isinstance(inv, dict) else None
if itok:
    c, pi = req("GET", f"/public/invoices/{itok}"); check("Invoices", "public invoice has no cost", c == 200 and not COST.search(json.dumps(pi)), str(c))
    c, pg, ct = req("GET", f"/pay/{itok}", raw=True, base=W); check("Invoices", "web pay page /pay/<token> loads", c == 200, str(c))
# Crew job actions on an assigned job
cj = req("GET", "/jobs", CR)[1].get("jobs", [])
check("Crew", "crew job list (assigned only)", len(cj) >= 1 and len(cj) < len(req("GET", "/jobs", O)[1]["jobs"]), f"{len(cj)} jobs")
if cj:
    c, d = req("GET", f"/jobs/{cj[0]['id']}", CR); check("Crew", "crew opens an assigned job (no cost fields)", c == 200 and not COST.search(json.dumps(d)), str(c))
    c, ph = req("POST", f"/jobs/{cj[0]['id']}/photos", CR, {"contentType": "image/png", "dataBase64": png, "category": "before"}); check("Crew", "crew uploads a photo on an assigned job", c == 201, str(c))
# Google AI option (preference only)
c, g = req("GET", "/settings/booking-channels", O); check("Google AI", "booking channels readable", c == 200, json.dumps(g)[:140])
c, g = req("PATCH", "/settings/booking-channels", O, {"preferenceEnabled": True}); check("Google AI", "Google AI Mode preference saves but stays inactive", c == 200 and "inactive" in json.dumps(g).lower(), (g.get("notice") if isinstance(g, dict) else str(g))[:120])
req("PATCH", "/settings/booking-channels", O, {"preferenceEnabled": False})
c, g = req("PATCH", "/settings/booking-channels", CR, {"preferenceEnabled": True}); check("Google AI", "crew can't change it", c in (403, 404), str(c))
# Account deletion + privacy/terms
c, d = req("POST", "/public/deletion-requests", None, {"email": "diag.delete@example.com", "kind": "user", "note": "Diag test"}); check("Account deletion", "public deletion request accepted", c == 201, str(c))
c, d = req("POST", "/public/deletion-requests", None, {"email": "not-an-email"}); check("Account deletion", "bad email refused", c == 400, str(c))
for p, needle in [("/delete-account", "delet"), ("/privacy", "privacy"), ("/terms", "terms"), (f"/terms/{slug}", "terms"), ("/login", ""), ("/signup", "")]:
    c, pg, ct = req("GET", p, raw=True, base=W); check("Public pages", f"web {p} loads", c == 200 and needle in pg.decode(errors="replace").lower(), str(c))
# Trash, team, reports, feedback
for p in ["/trash", "/team", "/reports", "/invoices", "/templates" if False else "/message-templates", "/checklist-templates", "/settings/notifications", "/integrations", "/billing", "/onboarding/status"]:
    c, b = req("GET", p, O); check("Office", f"GET {p}", c == 200, str(c))
c, b = req("POST", "/feedback", O, {"message": "Diag test feedback (demo)", "page": "/diag"}); check("Office", "feedback form saves", c in (200, 201), str(c))
json.dump(rows, open("/workspace/spl-field-demo/diag-nov30/feature_api.json", "w"), indent=1)
print(f"{sum(ok)}/{len(ok)} checks passed")
