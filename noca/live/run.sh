#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# One read-only test on a fresh Linux VM. No model, public listeners or account cookies.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
pin=0807956d52a0da2664259973ceb5d1e9122dd00f
temp=$(mktemp -d)
secrets=$(mktemp -d /dev/shm/opdis.XXXXXXXX)
cleanup() {
  if [[ -n "${controller_pid:-}" ]]; then kill "$controller_pid" 2>/dev/null || true; fi
  if [[ -n "${chrome_pid:-}" ]]; then kill "$chrome_pid" 2>/dev/null || true; fi
  for pid in "${controller_pid:-}" "${chrome_pid:-}"; do
    [[ -n "$pid" ]] || continue
    for i in {1..20}; do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  rm -rf -- "$secrets" "$temp"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
chrome=$(command -v google-chrome)
"$chrome" --version
python3.12 -m venv "$temp/tools"
"$temp/tools/bin/python" -m pip install --quiet --disable-pip-version-check uv==0.14.0
uv="$temp/tools/bin/uv"

echo "Preparing NVIDIA NOCA v0.0.2 in isolated Python environments"
git init --quiet "$temp/noca"
git -C "$temp/noca" fetch --quiet --depth 1 https://github.com/NVIDIA/NOCA.git "$pin"
git -C "$temp/noca" checkout --quiet --detach "$pin"
test "$(git -C "$temp/noca" rev-parse HEAD)" = "$pin"
export UV_NO_PROGRESS=1 UV_CACHE_DIR="$temp/cache"
"$uv" sync --directory "$temp/noca/agent" --locked --no-dev --python python3.12 --quiet
"$uv" venv --python python3.12 "$temp/browser" --quiet
export OPDIS_BROWSER_PY="$temp/browser/bin/python"
"$uv" pip install --python "$OPDIS_BROWSER_PY" --require-hashes --quiet -r "$temp/noca/controllers/requirements-test.lock"

# Launch a new Chrome profile separately to retain Chrome's own security settings.
export HOME="$temp/home"
mkdir -p "$HOME"
"$chrome" --headless=new --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 \
  --user-data-dir="$temp/profile" --disable-background-networking --disable-sync \
  --no-first-run --no-default-browser-check --window-size=1360,900 about:blank \
  >"$temp/chrome.log" 2>&1 &
chrome_pid=$!
for i in {1..40}; do
  if [[ -s "$temp/profile/DevToolsActivePort" ]]; then break; fi
  sleep 0.25
done
if [[ ! -s "$temp/profile/DevToolsActivePort" ]]; then echo 'Fresh Chrome profile failed to start'; exit 1; fi
port=$(head -n 1 "$temp/profile/DevToolsActivePort")
[[ "$port" =~ ^[0-9]+$ ]]
export BROWSER_CDP_URL="http://127.0.0.1:$port"
curl --max-time 3 -fsS "$BROWSER_CDP_URL/json/version" > /dev/null
echo 'Chrome debugging endpoint ready on loopback.'
export BROWSER_HEADLESS=true BROWSER_DISABLE_SECURITY=false BROWSER_BYPASS_CSP=false
export ANONYMIZED_TELEMETRY=false BROWSER_USE_CLOUD_SYNC=false BROWSER_USE_DISABLE_EXTENSIONS=true
export NOCA_BROWSER_ROOT="$temp/noca-browser" BROWSER_USER_DATA_DIR="$temp/profile"
export NOCA_SERVICE_AUTH_PUBLIC_DOCS=false NOCA_SERVICE_AUTH_TOKEN_FILE="$secrets/token"
export NOCA_SERVICE_TLS_CERT_FILE="$secrets/cert.pem" NOCA_SERVICE_TLS_KEY_FILE="$secrets/key.pem"
openssl rand -hex 32 | tr -d '\n' > "$secrets/token"
openssl req -x509 -newkey rsa:3072 -noenc -sha256 -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost' \
  -keyout "$secrets/key.pem" -out "$secrets/cert.pem" 2>/dev/null

# Use NVIDIA's authenticated FastAPI application. Bind only the browser service to loopback.
controllers="$temp/noca/controllers"
PYTHONPATH="$controllers/browser_controller:$controllers" "$OPDIS_BROWSER_PY" -m uvicorn main:app \
  --host 127.0.0.1 --port 8001 --ssl-certfile "$secrets/cert.pem" --ssl-keyfile "$secrets/key.pem" \
  >"$temp/controller.log" 2>&1 &
controller_pid=$!
for i in {1..80}; do
  if ! kill -0 "$controller_pid" 2>/dev/null; then
    echo 'NOCA browser controller failed during startup'
    grep -E '^(ImportError|ModuleNotFoundError|TypeError|ValueError):' "$temp/controller.log" | head -c 300 || true
    exit 1
  fi
  code=$(curl -s --connect-timeout 1 --max-time 2 --cacert "$secrets/cert.pem" \
    -o /dev/null -w '%{http_code}' https://127.0.0.1:8001/health || true)
  if [[ "$code" == 401 ]]; then break; fi
  sleep 0.5
done
[[ "$code" == 401 ]] || { echo 'Expected an authenticated local controller'; exit 1; }
echo 'Browser controller ready. Verified TLS and rejection of unauthenticated requests.'
export NOCA_AGENT_SERVICES__BROWSER_URL=https://127.0.0.1:8001
export NOCA_AGENT_SERVICES__AUTH_TOKEN_FILE="$secrets/token"
export NOCA_AGENT_SERVICES__CA_FILE="$secrets/cert.pem"
export OPDIS_LIVE_DIR="$temp"
PATH="$temp/noca/agent/.venv/bin:$PATH" node noca/live/inspect.mjs
