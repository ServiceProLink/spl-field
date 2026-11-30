# Serve the crew app web export (cd apps/mobile && EXPO_PUBLIC_API_URL=http://localhost:4620/api npx expo export --platform web --output-dir /tmp/spl-mobile-web) with /api proxied to the DEMO API.
# Serves the crew app web export and proxies /api/* to the DEMO API (sample data only).
import http.server, urllib.request, urllib.error, os, sys
ROOT = "/tmp/spl-mobile-web"; API = "https://spl-field-demo-api.fly.dev"
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def _proxy(self):
        n = int(self.headers.get("content-length") or 0); body = self.rfile.read(n) if n else None
        r = urllib.request.Request(API + self.path[4:], data=body, method=self.command)
        for k in ("authorization", "content-type"):
            if self.headers.get(k): r.add_header(k, self.headers[k])
        try: resp = urllib.request.urlopen(r, timeout=60); code = resp.status; data = resp.read(); ct = resp.headers.get("content-type", "")
        except urllib.error.HTTPError as e: code = e.code; data = e.read(); ct = e.headers.get("content-type", "")
        self.send_response(code); self.send_header("content-type", ct); self.send_header("content-length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        if self.path.startswith("/api/"): return self._proxy()
        if not os.path.exists(ROOT + self.path.split("?")[0]): self.path = "/index.html"
        return super().do_GET()
    def do_POST(self): return self._proxy()
    def do_PATCH(self): return self._proxy()
    def do_PUT(self): return self._proxy()
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("localhost", 4620), H).serve_forever()
