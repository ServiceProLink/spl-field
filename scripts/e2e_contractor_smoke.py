#!/usr/bin/env python3
"""
SPL Field End-to-End Contractor Click-Through & Multi-Tenant Isolation Smoke Test.
Runs against an isolated local API + SPL Web instance with a fresh test SQLite DB.
"""
import base64
import json
import struct
import zlib
import os
import sys
import urllib.request
import urllib.error
from playwright.sync_api import sync_playwright

API_URL = os.environ.get("E2E_API_URL", "http://127.0.0.1:4490")
WEB_URL = os.environ.get("E2E_WEB_URL", "http://127.0.0.1:4491")
SCREENS_DIR = os.environ.get("E2E_SCREENS_DIR", "/workspace/spl-test-hardening-screens")
CHROME_PATH = os.environ.get("E2E_CHROME_PATH", "/usr/bin/google-chrome")

os.makedirs(SCREENS_DIR, exist_ok=True)


def api_json(method: str, path: str, token: str | None = None, body: dict | None = None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"content-type": "application/json"}
    if token:
        headers["authorization"] = f"Bearer {token}"
    req = urllib.request.Request(f"{API_URL}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"raw": raw}
        return e.code, parsed


def test_png() -> str:
    """Create a visible solid-color PNG for photo loading checks."""
    width, height = 160, 120
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    rows = b"".join(b"\x00" + bytes([80, 120, 160]) * width for _ in range(height))
    raw = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")
    return base64.b64encode(raw).decode("ascii")


def status_of(url: str) -> int:
    try:
        with urllib.request.urlopen(url, timeout=20) as resp:
            return resp.status
    except urllib.error.HTTPError as e:
        return e.code


def main():
    page_errors: list[str] = []
    console_errors: list[str] = []
    server_5xx: list[str] = []
    results: dict[str, object] = {"steps": []}

    def record(name: str, ok: bool, detail: str = ""):
        results["steps"].append({"step": name, "ok": ok, "detail": detail})
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] {name}" + (f" — {detail}" if detail else ""), flush=True)

    # First enter default demo company, then list demo companies (endpoint requires a demo session)
    st0, demo0 = api_json("POST", "/auth/demo")
    assert st0 == 200 and demo0.get("token"), f"POST /auth/demo failed: {st0} {demo0}"
    st, companies_body = api_json("GET", "/auth/demo/companies", token=demo0["token"])
    assert st == 200, f"GET /auth/demo/companies failed: {st} {companies_body}"
    companies = companies_body.get("companies", [])
    assert len(companies) >= 2, f"Expected >=2 demo companies for isolation test, got {len(companies)}"
    c1 = companies[0]
    c2 = companies[1]
    record("demo_companies_discovered", True, f"C1={c1['companyName']} ({c1['companyId']}), C2={c2['companyName']} ({c2['companyId']})")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=CHROME_PATH)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()

        page.on("pageerror", lambda err: page_errors.append(f"{page.url}: {err}"))
        page.on("console", lambda msg: console_errors.append(f"{page.url}: {msg.text}") if msg.type == "error" else None)
        page.on("response", lambda resp: server_5xx.append(f"{resp.status} {resp.url}") if resp.status >= 500 else None)

        # 1. Sign in as Contractor 1 via /login UI
        page.goto(f"{WEB_URL}/login", wait_until="networkidle", timeout=30000)
        # Use /auth/demo?company=c1 via API to get C1 token, or sign in through login form
        st1, demo1 = api_json("POST", f"/auth/demo?company={c1['companyId']}")
        assert st1 == 200 and demo1.get("token"), f"C1 demo login failed: {st1} {demo1}"
        c1_token = demo1["token"]

        # Verify /login renders cleanly and sign in via localStorage token (same as enterDemoCompany)
        login_text = page.inner_text("body")
        assert len(login_text.strip()) > 20, "Login page rendered empty"
        page.evaluate("(tok) => localStorage.setItem('spl.token', tok)", c1_token)
        page.goto(f"{WEB_URL}/", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1200)
        page.screenshot(path=os.path.join(SCREENS_DIR, "01-contractor1-home.png"), full_page=False)
        record("contractor1_signin_home", True, f"Loaded {page.url}")

        # 2. Create a unique Lead and Job for Contractor 1, then verify both render in SPL Web UI
        marker = "E2E-ALPHA-ISOLATION-9041"
        st_lead, lead_body = api_json("POST", "/leads", token=c1_token, body={
            "firstName": marker,
            "lastName": "Homeowner",
            "phone": "8505550191",
            "email": "e2e-alpha-9041@example.test",
            "address1": "9041 Pine Ridge Rd",
            "city": "Pensacola",
            "source": "Website",
            "notes": "Two-car garage epoxy flake test",
        })
        assert st_lead in (200, 201), f"Create lead failed: {st_lead} {lead_body}"
        lead_id = (lead_body.get("lead") or {}).get("id") or lead_body.get("leadId") or lead_body.get("id")

        page.goto(f"{WEB_URL}/leads", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1200)
        leads_visible = marker in page.inner_text("body")
        page.screenshot(path=os.path.join(SCREENS_DIR, "02-contractor1-leads.png"), full_page=False)
        record("contractor1_create_and_view_lead", leads_visible, f"leadId={lead_id}, visible_in_ui={leads_visible}")

        # Create a customer + job + estimate + invoice via C1 API and open each screen in SPL Web
        st_cust, cust_body = api_json("POST", "/customers", token=c1_token, body={
            "firstName": marker,
            "lastName": "Customer",
            "phone": "8505550192",
            "email": "e2e-cust-9041@example.test",
            "address1": "9041 Pine Ridge Rd",
            "city": "Pensacola",
            "state": "FL",
            "postalCode": "32501",
        })
        assert st_cust in (200, 201), f"Create customer failed: {st_cust} {cust_body}"
        cust_id = (cust_body.get("customer") or {}).get("id") or cust_body.get("id")

        st_job, job_body = api_json("POST", "/jobs", token=c1_token, body={
            "customerId": cust_id,
            "title": f"{marker} Garage Floor",
            "workType": "Garage",
            "scheduledStart": "2026-12-31T14:00:00.000Z",
            "scheduledEnd": "2026-12-31T18:00:00.000Z",
        })
        assert st_job in (200, 201), f"Create job failed: {st_job} {job_body}"
        job_id = (job_body.get("job") or {}).get("id") or job_body.get("id")

        page.goto(f"{WEB_URL}/jobs/{job_id}", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1200)
        job_visible = marker in page.inner_text("body")
        page.screenshot(path=os.path.join(SCREENS_DIR, "03-contractor1-job.png"), full_page=False)
        record("contractor1_create_and_view_job", job_visible, f"jobId={job_id}, visible_in_ui={job_visible}")

        # 3. Create & view Estimate
        st_est, est_body = api_json("POST", "/estimates", token=c1_token, body={
            "customerId": cust_id,
            "customer": {"id": cust_id, "firstName": marker, "lastName": "Customer", "phone": "8505550192", "email": "e2e-cust-9041@example.test"},
            "firstName": marker,
            "lastName": "Customer",
            "title": f"{marker} Estimate",
            "options": [{
                "name": "Standard Flake",
                "lines": [{"kind": "labor", "name": "Polyaspartic Flake Floor", "qty": 450, "unitPrice": 6.5, "unit": "sqft"}],
            }],
        })
        assert st_est in (200, 201), f"Create estimate failed: {st_est} {est_body}"
        est_id = (est_body.get("estimate") or {}).get("id") or est_body.get("id")

        page.goto(f"{WEB_URL}/estimates/{est_id}", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1200)
        est_visible = marker in page.inner_text("body")
        page.screenshot(path=os.path.join(SCREENS_DIR, "04-contractor1-estimate.png"), full_page=False)
        record("contractor1_create_and_view_estimate", est_visible, f"estimateId={est_id}, visible_in_ui={est_visible}")

        # Signed photo links: upload photos and confirm the browser actually renders them.
        enabled, enabled_body = api_json("PATCH", "/settings/features", token=c1_token, body={"features": {"beforeAfterMarketing": True}})
        assert enabled == 200, f"Enable photo board failed: {enabled} {enabled_body}"
        api_json("PATCH", "/settings/features", token=c1_token, body={"features": {"aiFloorVisualizer": True}})
        image = {"contentType": "image/png", "dataBase64": test_png()}
        media_requests: list[str] = []
        page.on("request", lambda req: media_requests.append(req.url) if req.url.startswith(API_URL) else None)

        st_photo, photo_body = api_json("POST", f"/jobs/{job_id}/photos", token=c1_token, body={**image, "category": "before"})
        assert st_photo == 201, f"Upload job photo failed: {st_photo} {photo_body}"
        photo_path = f"/photos/{photo_body['photo']['id']}/content"
        st_ep, ep_body = api_json("POST", f"/estimates/{est_id}/photos", token=c1_token, body={**image, "category": "site"})
        assert st_ep == 201, f"Upload estimate photo failed: {st_ep} {ep_body}"
        estimate_photo_path = f"/estimate-photos/{ep_body['photo']['id']}/content"
        st_la, la_body = api_json("POST", f"/leads/{lead_id}/attachments", token=c1_token, body={**image, "caption": "E2E lead photo"})
        assert st_la in (200, 201), f"Upload lead photo failed: {st_la} {la_body}"
        lead_photo_path = f"/lead-attachments/{la_body['attachment']['id']}/content"

        def rendered(path: str) -> bool:
            try:
                handle = page.wait_for_function(
                    """(path) => {
                      const imgs = Array.from(document.images).filter(img => (img.getAttribute('src') || '').includes(path + '?media_sig='));
                      return imgs.length > 0 && imgs.every(img => img.complete && img.naturalWidth > 0);
                    }""",
                    arg=path,
                    timeout=15000,
                )
                return bool(handle)
            except Exception:
                return False

        page.goto(f"{WEB_URL}/jobs/{job_id}", wait_until="networkidle", timeout=30000)
        job_photo_ok = rendered(photo_path)
        page.screenshot(path=os.path.join(SCREENS_DIR, "10-contractor1-job-photo.png"), full_page=False)
        record("contractor1_job_photo_loads", job_photo_ok, "job photo rendered through a signed link" if job_photo_ok else "job photo did not render")

        sw_status, sw_body = api_json("GET", "/visualizer/swatches", token=c1_token)
        swatches = sw_body.get("swatches", []) if sw_status == 200 else []
        vis_status, vis_body = api_json("POST", "/visualizer/generate", token=c1_token, body={
            **image, "estimateId": est_id, "surfaceType": "garage", "swatchId": swatches[0]["id"] if swatches else "stock_salt_pepper",
        })
        vis_ok = False
        vis_paths: list[str] = []
        if vis_status in (200, 201):
            vis_id = vis_body["visualization"]["id"]
            vis_paths = [f"/visualizer/{vis_id}/before/content", f"/visualizer/{vis_id}/after/content"]
            page.goto(f"{WEB_URL}/estimates/{est_id}", wait_until="networkidle", timeout=30000)
            opener = page.get_by_role("button", name="Visualize Floor")
            if opener.count():
                opener.first.click()
                vis_ok = all(rendered(path) for path in vis_paths)
            page.screenshot(path=os.path.join(SCREENS_DIR, "11-contractor1-visualizer.png"), full_page=False)
        record("contractor1_visualizer_photos_load", vis_ok, f"generate={vis_status}")

        page.goto(f"{WEB_URL}/leads", wait_until="networkidle", timeout=30000)
        lead_target = page.get_by_text(marker).first
        lead_photo_ok = False
        try:
            lead_target.click(timeout=10000)
            lead_photo_ok = rendered(lead_photo_path)
            if lead_photo_ok:
                with context.expect_page(timeout=10000) as opened:
                    page.locator(f'img[alt="E2E lead photo"]').click()
                popup = opened.value
                popup.wait_for_load_state("load")
                lead_photo_ok = "media_sig=" in popup.url and popup.evaluate("document.images.length > 0 && document.images[0].naturalWidth > 0")
                popup.close()
        except Exception as error:
            print(f"Lead photo check: {error}", flush=True)
        record("contractor1_lead_photo_loads", lead_photo_ok, "lead photo and opened link rendered" if lead_photo_ok else "lead photo did not render")

        paths = [photo_path, estimate_photo_path, lead_photo_path] + vis_paths
        own_status, own = api_json("POST", "/media/signed-urls", token=c1_token, body={"paths": paths})
        own_codes = [status_of(API_URL + item["url"]) for item in own.get("urls", [])] if own_status == 200 else []
        _, other_login = api_json("POST", f"/auth/demo?company={c2['companyId']}")
        other_status, other = api_json("POST", "/media/signed-urls", token=other_login["token"], body={"paths": paths})
        other_codes = [status_of(API_URL + item["url"]) for item in other.get("urls", [])] if other_status == 200 else []
        media_ok = len(own_codes) == len(paths) and all(code == 200 for code in own_codes) and len(other_codes) == len(paths) and all(code in (403, 404) for code in other_codes)
        record("signed_estimate_and_other_photos_isolated", media_ok, f"contractor1={own_codes}, contractor2={other_codes}")

        leaked = [url for url in media_requests if "access_token=" in url or c1_token in url]
        record("browser_media_urls_have_no_session_token", not leaked and any("media_sig=" in url for url in media_requests), f"leaked={len(leaked)}")

        # 4. Create & view Invoice
        st_inv, inv_body = api_json("POST", f"/jobs/{job_id}/invoice", token=c1_token, body={
            "title": f"{marker} Invoice",
            "lines": [{"name": "Polyaspartic Flake Floor", "qty": 450, "unitPrice": 6.5}],
        })
        assert st_inv in (200, 201), f"Create invoice failed: {st_inv} {inv_body}"
        inv_id = (inv_body.get("invoice") or {}).get("id") or inv_body.get("id")

        page.goto(f"{WEB_URL}/invoices/{inv_id}", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1200)
        inv_visible = marker in page.inner_text("body")
        page.screenshot(path=os.path.join(SCREENS_DIR, "05-contractor1-invoice.png"), full_page=False)
        record("contractor1_create_and_view_invoice", inv_visible, f"invoiceId={inv_id}, visible_in_ui={inv_visible}")

        # 5. Schedule view
        page.goto(f"{WEB_URL}/schedule", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1200)
        sched_ok = len(page.inner_text("body").strip()) > 50 and "Application error" not in page.inner_text("body")
        page.screenshot(path=os.path.join(SCREENS_DIR, "06-contractor1-schedule.png"), full_page=False)
        record("contractor1_schedule_view", sched_ok, f"Loaded {page.url}")

        # 6. Crews / Team view (plus crew-role sign-in check)
        page.goto(f"{WEB_URL}/settings/crews", wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1000)
        crews_ok = "Application error" not in page.inner_text("body") and len(page.inner_text("body").strip()) > 30
        page.screenshot(path=os.path.join(SCREENS_DIR, "07-contractor1-crews.png"), full_page=False)
        record("contractor1_crews_view", crews_ok, f"Loaded {page.url}")

        st_crew, crew_demo = api_json("POST", "/auth/demo?as=crew")
        crew_role_ok = st_crew == 200 and bool(crew_demo.get("token"))
        if crew_role_ok:
            page.evaluate("(tok) => localStorage.setItem('spl.token', tok)", crew_demo["token"])
            page.goto(f"{WEB_URL}/jobs", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1000)
            page.screenshot(path=os.path.join(SCREENS_DIR, "08-crew-role-jobs.png"), full_page=False)
        record("crew_role_view", crew_role_ok, f"status={st_crew}")

        # 7. Second contractor multi-tenant isolation (UI + API)
        st2, demo2 = api_json("POST", f"/auth/demo?company={c2['companyId']}")
        assert st2 == 200 and demo2.get("token"), f"C2 demo login failed: {st2} {demo2}"
        c2_token = demo2["token"]

        # API direct IDOR probes: C2 must get 404 on every C1 resource ID!
        idor_checks = []
        for label, path in [
            ("lead", f"/leads/{lead_id}"),
            ("customer", f"/customers/{cust_id}"),
            ("job", f"/jobs/{job_id}"),
            ("estimate", f"/estimates/{est_id}"),
            ("invoice", f"/invoices/{inv_id}"),
        ]:
            code, _ = api_json("GET", path, token=c2_token)
            idor_checks.append((label, code))
        all_404 = all(code == 404 for _, code in idor_checks)
        record("contractor2_api_isolation", all_404, ", ".join(f"{k}={v}" for k, v in idor_checks))

        # UI isolation: C2 opens /leads, /jobs, /estimates, /invoices — marker must NEVER appear
        page.evaluate("(tok) => localStorage.setItem('spl.token', tok)", c2_token)
        leaked_pages = []
        for route in ["/leads", "/jobs", "/estimates", "/invoices"]:
            page.goto(f"{WEB_URL}{route}", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(900)
            if marker in page.inner_text("body"):
                leaked_pages.append(route)
        page.screenshot(path=os.path.join(SCREENS_DIR, "09-contractor2-isolated.png"), full_page=False)
        record("contractor2_ui_isolation", len(leaked_pages) == 0, "leaked=" + (",".join(leaked_pages) or "none"))

        browser.close()

    results["page_errors"] = page_errors
    results["console_errors"] = console_errors
    results["server_5xx"] = server_5xx
    print("\n=== E2E SUMMARY ===")
    print(json.dumps(results, indent=2))

    failed = [s for s in results["steps"] if not s["ok"]]
    if failed or page_errors or server_5xx:
        sys.exit(1)


if __name__ == "__main__":
    main()
