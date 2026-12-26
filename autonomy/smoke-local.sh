#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Optional public CI smoke test. No system install, shared model cache or credentials.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${RUNNER_OS:-} == Linux && ${RUNNER_ARCH:-} == X64 ]] || {
  echo 'Use a GitHub-hosted Linux x64 test runner.' >&2
  exit 2
}
umask 077
work=$(mktemp -d "${RUNNER_TEMP:?}/opdis.XXXXXXXX")
servers=()
cleanup() {
  for pid in "${servers[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${servers[@]}"; do wait "$pid" 2>/dev/null || true; done
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

archive=ollama-linux-amd64.tar.zst
sha=af4d3fd9162092b20626fcf1c28903d45fffe4b32a58a10343121467122a802d
curl -q -fsSL --proto '=https' --retry 2 --max-time 240 \
  "https://github.com/ollama/ollama/releases/download/v0.40.26/$archive" -o "$work/$archive"
printf '%s  %s\n' "$sha" "$work/$archive" | sha256sum --check --status
tar --zstd -xf "$work/$archive" -C "$work" --exclude='*/cuda*' --exclude='*/rocm*'
rm -- "$work/$archive"

start_peer() {
  local port=$1 home="$work/$1"
  mkdir -p "$home/models"
  env -i PATH="$PATH" HOME="$home" TMPDIR="$home" OLLAMA_MODELS="$home/models" \
    OLLAMA_HOST="127.0.0.1:$port" OLLAMA_NO_CLOUD=1 OLLAMA_NUM_PARALLEL=1 \
    "$work/bin/ollama" serve >/dev/null 2>&1 &
  local pid=$!
  servers+=("$pid")
  curl -q -fs --noproxy '*' --retry 20 --retry-connrefused --retry-delay 1 \
    --max-time 2 "http://127.0.0.1:$port/api/status" | jq -e '.cloud.disabled == true' >/dev/null
  kill -0 "$pid"
}

# Official registry tag and Apache-2.0 model at https://ollama.com/library/qwen2.5:0.5b
model=qwen2.5:0.5b
model_digest() {
  curl -q -fsS --noproxy '*' --max-time 5 "http://127.0.0.1:$1/api/tags" |
    jq -er --arg model "$model" '.models[] | select(.name == $model) | .digest'
}
start_peer 11441
curl -q -fsS --noproxy '*' --max-time 180 http://127.0.0.1:11441/api/pull \
  -H 'Content-Type: application/json' -d "{\"model\":\"$model\",\"stream\":false}" |
  jq -e '.status == "success"' >/dev/null
digest=$(model_digest 11441)
[[ $digest == a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67 ]]
mkdir "$work/11442"
cp -a "$work/11441/models" "$work/11442/models"
start_peer 11442
[[ $(model_digest 11442) == "$digest" ]]
env -i PATH="$PATH" HOME="$work" TMPDIR="$work" OPDIS_SMOKE_DIGEST="$digest" \
  OPDIS_SMOKE_MODEL="$model" node autonomy/smoke-local.mjs
