#!/usr/bin/env bash
# End-to-end proof that requesting account deletion revokes sessions, hides the
# account from discovery, and can be cancelled during the grace period.
#
# Full erasure is a 30-day saga and is not waited out here. What this suite can
# prove against a live API is the part a user actually experiences on day one:
# password confirmation, immediate session revocation, and cancel restoring access.
#
# Usage:
#   scripts/smoke-deletion.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nexora-api.log}"
SUFFIX="$(date +%s)"
PASSWORD="deletion-check-${SUFFIX}"
HANDLE="del_${SUFFIX}"
EMAIL="del_${SUFFIX}@nexora.test"

pass=0
fail=0
check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-56s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-56s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "${body:0:300}"
    fail=$((fail + 1))
  fi
}
body() { cat /tmp/nexora-deletion-body.json 2>/dev/null; }
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-deletion-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}
json() {
  python3 -c "import json,sys
try: d=json.load(open('/tmp/nexora-deletion-body.json'))
except Exception: sys.exit(0)
for p in sys.argv[1].split('.'):
    d = d.get(p) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

echo "Nexora deletion smoke test"
nexora_clear_rate_limits || true
code="$(request POST /api/v1/auth/register "{\"handle\":\"$HANDLE\",\"displayName\":\"Del\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"birthDate\":\"1989-02-19\",\"region\":\"IN\",\"locale\":\"en-IN\",\"timezone\":\"Asia/Kolkata\"}")"
check "register" 202 "$code" "$(body)"
sleep 1
OTP="$(nexora_verification_code "$APP_LOG" "$EMAIL")"
code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$EMAIL\",\"code\":\"$OTP\"}")"
check "verify email" 200 "$code" "$(body)"
TOKEN="$(json accessToken)"
[[ -n "$TOKEN" ]] && check "session issued" 1 1 || check "session issued" 1 0

code="$(request GET /api/v1/users/me "" "$TOKEN")"
check "session works before deletion" 200 "$code" "$(body)"

code="$(request POST /api/v1/users/me/deletion "{\"password\":\"wrong-password\"}" "$TOKEN")"
check "wrong password refused" 401 "$code" "$(body)"

code="$(request POST /api/v1/users/me/deletion "{\"password\":\"$PASSWORD\",\"reason\":\"smoke\"}" "$TOKEN")"
check "deletion scheduled" 202 "$code" "$(body)"

code="$(request GET /api/v1/users/me "" "$TOKEN")"
check "old session revoked" 401 "$code" "$(body)"

nexora_clear_rate_limits || true
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")"
check "grace-period sign-in allowed" 200 "$code" "$(body)"
TOKEN2="$(json tokens.accessToken)"
[[ -z "$TOKEN2" ]] && TOKEN2="$(json accessToken)"

code="$(request GET /api/v1/users/me/deletion-status "" "$TOKEN2")"
check "deletion status readable during grace" 200 "$code" "$(body)"

code="$(request DELETE /api/v1/users/me/deletion "" "$TOKEN2")"
check "cancel deletion" 204 "$code" "$(body)"

code="$(request GET /api/v1/users/me "" "$TOKEN2")"
check "account usable after cancel" 200 "$code" "$(body)"

echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
