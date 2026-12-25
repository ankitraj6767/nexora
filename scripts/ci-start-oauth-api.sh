#!/usr/bin/env bash
# Synthetic CI only. Keep log mail/SMS providers, use the existing OAuth stand-in.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${CI:-}" != true ||
      "${SPRING_DATASOURCE_URL:-}" != jdbc:postgresql://localhost:5432/nexora ||
      "${SPRING_DATASOURCE_USERNAME:-}" != nexora || "${SPRING_DATASOURCE_PASSWORD:-}" != nexora_ci_only ||
      "${REDIS_HOST:-}" != localhost || "${REDIS_PORT:-}" != 6379 ||
      $# -ne 3 || "$1" != java || "$2" != -jar || ! -s "$3" ]]; then
  echo 'OAuth fixture requires isolated CI services and an explicit API JAR' >&2; exit 1
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
umask 077
scratch="$(mktemp -d "${RUNNER_TEMP:?}/nexora-oauth.XXXXXXXX")"
mock_pid=''; api_pid=''
cleanup() {
  for pid in "$api_pid" "$mock_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Refuse an occupied loopback port (including a non-HTTP listener).
python3 - <<'PY'
import socket
with socket.socket() as probe:
    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    probe.bind(("127.0.0.1", 18091))
PY
TMPDIR="$scratch" python3 "$ROOT/scripts/dev/mock-oauth-provider.py" 18091 >"$scratch/mock.log" 2>&1 &
mock_pid=$!
OAUTH=http://127.0.0.1:18091
ready=0
for _ in $(seq 1 30); do
  if ! kill -0 "$mock_pid" 2>/dev/null; then
    echo 'OAuth fixture exited before readiness' >&2; exit 1
  fi
  if curl --noproxy '*' -fsS --max-time 2 "$OAUTH/google/jwks" -o "$scratch/google.json" 2>/dev/null &&
     curl --noproxy '*' -fsS --max-time 2 "$OAUTH/apple/jwks" -o "$scratch/apple.json" 2>/dev/null &&
     python3 - "$scratch/google.json" "$scratch/apple.json" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    google = json.load(f)["keys"]
with open(sys.argv[2]) as f:
    apple = json.load(f)["keys"]
assert len(google) == 1 and google == apple
assert google[0]["alg"] == "RS256" and google[0]["kty"] == "RSA"
assert google[0]["n"] and google[0]["e"] and google[0]["kid"]
PY
  then ready=1; break; fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then echo 'OAuth fixture did not become ready' >&2; exit 1; fi

openssl ecparam -name prime256v1 -genkey -noout -param_enc named_curve 2>/dev/null \
  | openssl pkcs8 -topk8 -nocrypt > "$scratch/apple-signin.p8"
export NEXORA_GOOGLE_CLIENT_ID=nexora-web.local.apps NEXORA_GOOGLE_CLIENT_SECRET=local-mock-secret
export NEXORA_GOOGLE_NATIVE_CLIENT_IDS=nexora-android.local.apps
export NEXORA_GOOGLE_AUTHORIZATION_ENDPOINT="$OAUTH/google/authorize" NEXORA_GOOGLE_TOKEN_ENDPOINT="$OAUTH/google/token"
export NEXORA_GOOGLE_JWKS_URI="$OAUTH/google/jwks" NEXORA_GOOGLE_ISSUER="$OAUTH/google"
export NEXORA_APPLE_SERVICES_ID=com.nexora.web.local NEXORA_APPLE_BUNDLE_IDS=com.nexora.app
export NEXORA_APPLE_TEAM_ID=TEAMLOCAL1 NEXORA_APPLE_KEY_ID=SIWALOCAL1
export NEXORA_APPLE_PRIVATE_KEY="$(base64 < "$scratch/apple-signin.p8" | tr -d '\n')"
export NEXORA_APPLE_AUTHORIZATION_ENDPOINT="$OAUTH/apple/authorize" NEXORA_APPLE_TOKEN_ENDPOINT="$OAUTH/apple/token"
export NEXORA_APPLE_JWKS_URI="$OAUTH/apple/jwks" NEXORA_APPLE_ISSUER="$OAUTH/apple"


rm -- "$scratch/apple-signin.p8"
"$@" &
api_pid=$!
wait "$api_pid"
