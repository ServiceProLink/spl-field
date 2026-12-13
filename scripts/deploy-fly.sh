#!/usr/bin/env bash
# Deploy the Dawn pilot to Fly.io. Does not buy credits, reserved capacity, or extra IPs.
# Requires FLY_API_TOKEN and GHL_FORTRESS_PIT in the environment. Never echoes those values.
# DealSteward web only: bash scripts/deploy-fly.sh --dealsteward
# That flag does not deploy serviceprolink-api or serviceprolink-web.
set -euo pipefail
umask 077

if [[ -z "${FLY_API_TOKEN:-}" ]]; then
  echo "Missing FLY_API_TOKEN. Export it in this shell. Do not commit it." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v flyctl >/dev/null 2>&1 && ! command -v fly >/dev/null 2>&1; then
  echo "Installing free flyctl..."
  curl -fsSL https://fly.io/install.sh | sh
fi
export PATH="${HOME}/.fly/bin:${PATH}"
if command -v flyctl >/dev/null 2>&1; then
  FLYCTL="$(command -v flyctl)"
else
  FLYCTL="$(command -v fly)"
fi

ORG="personal"

app_exists() {
  "$FLYCTL" apps list --org "$ORG" --json | python3 -c '
import json, sys
name = sys.argv[1]
raw = json.load(sys.stdin)
apps = raw if isinstance(raw, list) else raw.get("apps") or raw.get("Apps") or []
ok = any((a.get("Name") or a.get("name")) == name for a in apps)
sys.exit(0 if ok else 1)
' "$1"
}

# DealSteward web only. Does not create, secret-set, or deploy serviceprolink-api or serviceprolink-web.
if [[ "${1:-}" == "--dealsteward" ]]; then
  DEAL_APP="dealsteward-web"
  DEAL_URL="https://${DEAL_APP}.fly.dev"
  API_URL="https://serviceprolink-api.fly.dev"
  if ! app_exists "$DEAL_APP"; then
    "$FLYCTL" apps create "$DEAL_APP" --org "$ORG"
  fi
  echo "Deploying ${DEAL_APP} only..."
  "$FLYCTL" deploy --config fly.dealsteward.toml --remote-only --now \
    --build-arg "NEXT_PUBLIC_API_URL=${API_URL}"
  python3 - <<PY
import json, ssl, time, urllib.request
url = "${DEAL_URL}"
ctx = ssl.create_default_context()
ok = False
for _ in range(12):
    try:
        with urllib.request.urlopen(url + "/api/health", timeout=20, context=ctx) as res:
            body = json.loads(res.read().decode())
            if res.status == 200 and body.get("ok") is True and body.get("service") == "dealsteward-web":
                ok = True
                break
    except Exception:
        pass
    time.sleep(10)
print("dealsteward_health: pass" if ok else "dealsteward_health: fail")
print(f"dealsteward_url={url}")
print(f"api_url=${API_URL}")
if not ok:
    raise SystemExit(1)
PY
  exit 0
fi

if [[ -z "${GHL_FORTRESS_PIT:-}" ]]; then
  echo "Missing GHL_FORTRESS_PIT. Export the Fortress private integration token. Do not commit it." >&2
  exit 1
fi

API_APP="serviceprolink-api"
WEB_APP="serviceprolink-web"
API_URL="https://${API_APP}.fly.dev"
WEB_URL="https://${WEB_APP}.fly.dev"
SECRETS_DIR="${HOME}/.spl-field-app"
SECRETS_FILE="${SECRETS_DIR}/pilot-secrets"

mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"
if [[ ! -s "$SECRETS_FILE" ]]; then
  webhook="$(openssl rand -hex 24)"
  pilot="$(openssl rand -hex 24)"
  auth="$(openssl rand -hex 32)"
  cat >"$SECRETS_FILE" <<EOF
GHL_WEBHOOK_SECRET=${webhook}
PILOT_SEED_PASSWORD=${pilot}
AUTH_SECRET=${auth}
DAWN_PASSWORD=${pilot}
EOF
fi
chmod 600 "$SECRETS_FILE"
set -a
# shellcheck disable=SC1090
source "$SECRETS_FILE"
set +a
chmod 600 "$SECRETS_FILE"

if ! app_exists "$API_APP"; then
  "$FLYCTL" apps create "$API_APP" --org "$ORG"
fi
if ! app_exists "$WEB_APP"; then
  "$FLYCTL" apps create "$WEB_APP" --org "$ORG"
fi

if ! "$FLYCTL" volumes list -a "$API_APP" --json | python3 -c '
import json, sys
raw = json.load(sys.stdin)
vols = raw if isinstance(raw, list) else raw.get("volumes") or raw.get("Volumes") or []
sys.exit(0 if any((v.get("name") or v.get("Name")) == "spl_data" for v in vols) else 1)
'; then
  "$FLYCTL" volumes create spl_data --size 10 --region iad -a "$API_APP" -y
fi

# Drop outbound and Phase 2 flags if a previous attempt set them. Ignore a missing secret.
existing="$("$FLYCTL" secrets list -a "$API_APP" --json 2>/dev/null || echo '[]')"
python3 -c '
import json, sys
raw = json.loads(sys.argv[1] or "[]")
items = raw if isinstance(raw, list) else raw.get("secrets") or raw.get("Secrets") or []
names = {(s.get("name") or s.get("Name") or "") for s in items}
wanted = [n for n in ("GHL_ALLOW_OUTBOUND", "FEATURE_PHASE2") if n in names]
print(" ".join(wanted))
' "$existing" | while read -r names; do
  if [[ -n "${names:-}" ]]; then
    # shellcheck disable=SC2086
    "$FLYCTL" secrets unset $names -a "$API_APP"
  fi
done

"$FLYCTL" secrets set -a "$API_APP" --stage \
  GHL_PIT="$GHL_FORTRESS_PIT" \
  GHL_LOCATION_ID="ozxZB5ggd8OVEMUDsG5r" \
  GHL_MODE="live" \
  GHL_WEBHOOK_SECRET="$GHL_WEBHOOK_SECRET" \
  PILOT_SEED_PASSWORD="$PILOT_SEED_PASSWORD" \
  AUTH_SECRET="$AUTH_SECRET" \
  CORS_ORIGINS="$WEB_URL" \
  PUBLIC_API_URL="$API_URL" \
  FORTRESS_FROM_NUMBER="+18508601181" \
  NODE_ENV="production" >/dev/null

echo "Deploying ${API_APP}..."
"$FLYCTL" deploy --config fly.toml --remote-only --now
echo "Deploying ${WEB_APP}..."
"$FLYCTL" deploy --config fly.web.toml --remote-only --now \
  --build-arg "NEXT_PUBLIC_API_URL=${API_URL}" \
  --build-arg "NEXT_PUBLIC_DEMO_HINT=0"

export API_URL WEB_URL SECRETS_FILE
python3 - <<'PY'
import json, os, ssl, time, urllib.error, urllib.request

api = os.environ["API_URL"]
web = os.environ["WEB_URL"]
secrets_path = os.environ["SECRETS_FILE"]
ctx = ssl.create_default_context()

def request(url, method="GET", payload=None, token=None, timeout=30):
    data = None if payload is None else json.dumps(payload).encode()
    headers = {}
    if payload is not None:
        headers["content-type"] = "application/json"
    if token:
        headers["authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as res:
            body = res.read().decode()
            return res.status, body
    except urllib.error.HTTPError as err:
        return err.code, err.read().decode()

def load_secrets():
    values = {}
    with open(secrets_path, encoding="utf-8") as handle:
        for line in handle:
            if not line.strip() or line.strip().startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    return values

def save_secrets(values):
    lines = [f"{key}={values[key]}\n" for key in ("GHL_WEBHOOK_SECRET", "PILOT_SEED_PASSWORD", "AUTH_SECRET", "DAWN_PASSWORD") if key in values]
    with open(secrets_path, "w", encoding="utf-8") as handle:
        handle.writelines(lines)
    os.chmod(secrets_path, 0o600)

print(f"api_url={api}")
print(f"web_url={web}")

health_ok = False
health_body = ""
for _ in range(18):
    try:
        status, health_body = request(api + "/health")
        parsed = json.loads(health_body)
        if status == 200 and parsed.get("ok") is True and parsed.get("ghlMode") == "live":
            health_ok = True
            break
    except Exception:
        pass
    time.sleep(10)
print("health: pass" if health_ok else "health: fail")

web_ok = False
for _ in range(12):
    try:
        status, page = request(web + "/login")
        if status == 200 and ("Sign in" in page or "ServiceProLink" in page):
            web_ok = True
            break
    except Exception:
        pass
    time.sleep(10)
print("web_login: pass" if web_ok else "web_login: fail")

secrets = load_secrets()
password = secrets.get("DAWN_PASSWORD") or secrets.get("PILOT_SEED_PASSWORD")
board_ok = False
if password:
    status, body = request(api + "/auth/login", "POST", {"email": "dmenke2222@gmail.com", "password": password})
    if status != 200 and secrets.get("PILOT_SEED_PASSWORD") and secrets.get("PILOT_SEED_PASSWORD") != password:
        password = secrets["PILOT_SEED_PASSWORD"]
        status, body = request(api + "/auth/login", "POST", {"email": "dmenke2222@gmail.com", "password": password})
    if status == 200:
        parsed = json.loads(body)
        token = parsed.get("token") or ""
        must = parsed.get("mustChangePassword") or (parsed.get("user") or {}).get("mustChangePassword")
        if must:
            replacement = secrets.get("DAWN_PASSWORD")
            if not replacement or replacement == password:
                import subprocess
                replacement = subprocess.check_output(["openssl", "rand", "-hex", "24"], text=True).strip()
            change_status, _change_body = request(
                api + "/auth/password",
                "POST",
                {"currentPassword": password, "newPassword": replacement},
                token,
            )
            if change_status == 200:
                secrets["DAWN_PASSWORD"] = replacement
                save_secrets(secrets)
                status, body = request(api + "/auth/login", "POST", {"email": "dmenke2222@gmail.com", "password": replacement})
                if status == 200:
                    token = json.loads(body).get("token") or ""
        jobs_status, jobs_body = request(api + "/jobs", token=token)
        if jobs_status == 200:
            try:
                board_ok = isinstance(json.loads(jobs_body).get("jobs"), list)
            except Exception:
                board_ok = False
print("board: pass" if board_ok else "board: fail")
print(f"webhook_url={api}/webhooks/ghl")
print("webhook_header=X-Webhook-Secret")
print(f"secrets_file={secrets_path}")

if not (health_ok and web_ok and board_ok):
    raise SystemExit(1)
PY
