#!/usr/bin/env bash
# End-to-end proof that requesting account deletion revokes sessions, hides the
# public profile, and can be cancelled during the grace period.
#
# Full erasure is a 30-day saga and is not waited out here. This verifies the
# public profile gate, password confirmation, two access/refresh session pairs,
# the exact pending deletion receipt and restricted writes, then explicit cancel.
#
# Usage:
#   scripts/smoke-deletion.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nexora-api.log}"
SUFFIX="$(date +%s)_$$"
PASSWORD="deletion-check-${SUFFIX}"
HANDLE="del_${SUFFIX}"
EMAIL="del_${SUFFIX}@nexora.test"

umask 077
BODY="$(mktemp "${TMPDIR:-/tmp}/nexora-deletion-body.XXXXXXXX")" || exit 1
trap 'rm -f -- "$BODY"' EXIT

pass=0
fail=0
check() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-56s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-56s expected %s, got %s\n' "$label" "$expected" "$actual"
    # Do not log response bodies: login and refresh responses contain credentials.
    fail=$((fail + 1))
  fi
}
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o "$BODY" -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  : > "$BODY" || return 1
  curl "${args[@]}"
}
json() {
  python3 -c "import json,sys
try:
    with open(sys.argv[1], encoding='utf-8') as source:
        d=json.load(source)
except (OSError, ValueError): sys.exit(0)
for p in sys.argv[2].split('.'):
    d = d.get(p) if isinstance(d, dict) else None
print('' if d is None else d)" "$BODY" "$1"
}

# Compare the API's instant before persistence with the value read back from
# PostgreSQL. Permit only sub-millisecond rounding, not a different grace period.
same_effective_at() {
  python3 - "$1" "$2" <<'PY'
import datetime, sys
try:
    first, second = (datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
                     for value in sys.argv[1:3])
    print("yes" if first.tzinfo and second.tzinfo
          and abs((first - second).total_seconds()) <= 0.001 else "no")
except (ValueError, TypeError):
    print("no")
PY
}

echo "Nexora deletion smoke test"
nexora_clear_rate_limits || true
code="$(request POST /api/v1/auth/register "{\"handle\":\"$HANDLE\",\"displayName\":\"Del\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"birthDate\":\"1989-02-19\",\"region\":\"IN\",\"locale\":\"en-IN\",\"timezone\":\"Asia/Kolkata\"}")"
check "register" 202 "$code"
[[ "$code" == 202 ]] || exit 1
sleep 1
OTP="$(nexora_verification_code "$APP_LOG" "$EMAIL")"
code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$EMAIL\",\"code\":\"$OTP\"}")"
check "verify email" 200 "$code"
TOKEN="$(json accessToken)"
REFRESH="$(json refreshToken)"
[[ "$code" == 200 && -n "$TOKEN" && -n "$REFRESH" ]] ||
  { check "first access and refresh credentials issued" yes no; exit 1; }
check "first access and refresh credentials issued" yes yes

code="$(request POST /api/v1/auth/login "{\"identifier\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")"
check "second device sign-in" 200 "$code"
SECOND_TOKEN="$(json tokens.accessToken)"
SECOND_REFRESH="$(json tokens.refreshToken)"
[[ -z "$SECOND_TOKEN" ]] && SECOND_TOKEN="$(json accessToken)"
[[ -z "$SECOND_REFRESH" ]] && SECOND_REFRESH="$(json refreshToken)"
[[ "$code" == 200 && -n "$SECOND_TOKEN" && -n "$SECOND_REFRESH" &&
    "$SECOND_TOKEN" != "$TOKEN" && "$SECOND_REFRESH" != "$REFRESH" ]] ||
  { check "second session pair is distinct" yes no; exit 1; }
check "second session pair is distinct" yes yes

code="$(request GET /api/v1/users/me "" "$TOKEN")"
check "first session works before deletion" 200 "$code"
code="$(request GET /api/v1/users/me "" "$SECOND_TOKEN")"
check "second session works before deletion" 200 "$code"
code="$(request GET "/api/v1/users/$HANDLE")"
check "public profile is visible before deletion" 200 "$code"
check "public profile belongs to the fixture" "$HANDLE" "$(json handle)"

code="$(request GET /api/v1/users/me/deletion-status)"
check "deletion status requires authentication" 401 "$code"
code="$(request GET /api/v1/users/me/deletion-status "" "$TOKEN")"
check "deletion status initially readable" 200 "$code"
check "initial lookup has no deletion" NONE "$(json state)"
check "initial lookup has no request id" "" "$(json request.requestId)"

code="$(request POST /api/v1/users/me/deletion "{\"password\":\"wrong-password\"}" "$TOKEN")"
check "wrong password refused" 401 "$code"
check "wrong password uses INVALID_CREDENTIALS" INVALID_CREDENTIALS "$(json error.code)"
code="$(request GET /api/v1/users/me/deletion-status "" "$TOKEN")"
check "wrong password leaves access usable" 200 "$code"
check "wrong password did not schedule deletion" NONE "$(json state)"

code="$(request POST /api/v1/users/me/deletion "{\"password\":\"$PASSWORD\",\"reason\":\"smoke\"}" "$TOKEN")"
check "deletion scheduled" 202 "$code"
check "receipt confirms immediate deactivation" True "$(json deactivatedNow)"
DELETION_ID="$(json requestId)"
EFFECTIVE_AT="$(json effectiveAt)"
if [[ "$DELETION_ID" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ && -n "$EFFECTIVE_AT" ]]; then
  check "receipt identifies a request and deadline" yes yes
else
  check "receipt identifies a request and deadline" yes no
fi
[[ "$code" == 202 ]] || exit 1

code="$(request GET /api/v1/users/me "" "$TOKEN")"
check "first old access token revoked" 401 "$code"
code="$(request GET /api/v1/users/me "" "$SECOND_TOKEN")"
check "second old access token revoked" 401 "$code"
code="$(request POST /api/v1/auth/refresh "{\"refreshToken\":\"$REFRESH\"}")"
check "first old refresh token revoked" 401 "$code"
code="$(request POST /api/v1/auth/refresh "{\"refreshToken\":\"$SECOND_REFRESH\"}")"
check "second old refresh token revoked" 401 "$code"
code="$(request GET "/api/v1/users/$HANDLE")"
check "public profile hidden immediately" 404 "$code"
check "hidden profile gives normal not-found error" USER_NOT_FOUND "$(json error.code)"

nexora_clear_rate_limits || true
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")"
check "grace-period sign-in allowed" 200 "$code"
TOKEN2="$(json tokens.accessToken)"
[[ -z "$TOKEN2" ]] && TOKEN2="$(json accessToken)"
[[ "$code" == 200 && -n "$TOKEN2" && "$TOKEN2" != "$TOKEN" && "$TOKEN2" != "$SECOND_TOKEN" ]] ||
  { check "grace sign-in creates fresh session" yes no; exit 1; }
check "grace sign-in creates fresh session" yes yes

code="$(request GET /api/v1/users/me/deletion-status "" "$TOKEN2")"
check "deletion status readable during grace" 200 "$code"
check "signing in did not cancel deletion" OPEN "$(json state)"
OPEN_ID="$(json request.requestId)"
if [[ -n "$DELETION_ID" && "$OPEN_ID" == "$DELETION_ID" ]]; then
  check "open lookup is the exact scheduled request" yes yes
else
  check "open lookup is the exact scheduled request" yes no
fi
check "deadline unchanged after re-sign-in" yes "$(same_effective_at "$EFFECTIVE_AT" "$(json request.effectiveAt)")"
check "pending deletion is cancellable" True "$(json request.cancellable)"
code="$(request GET "/api/v1/users/$HANDLE")"
check "grace sign-in does not expose public profile" 404 "$code"

code="$(request PATCH /api/v1/users/me/profile '{"displayName":"Pending mutation fixture"}' "$TOKEN2")"
check "pending account cannot edit profile" 403 "$code"
check "pending write refused by account-state gate" ACCOUNT_RESTRICTED "$(json error.code)"

code="$(request DELETE /api/v1/users/me/deletion "" "$TOKEN2")"
check "cancel deletion" 204 "$code"

code="$(request GET /api/v1/users/me "" "$TOKEN2")"
check "account usable after cancel" 200 "$code"
check "refused profile change did not write" Del "$(json displayName)"
code="$(request GET /api/v1/users/me/deletion-status "" "$TOKEN2")"
check "cancelled deletion status readable" 200 "$code"
check "cancel clears the open request" NONE "$(json state)"
check "cancelled lookup carries no request id" "" "$(json request.requestId)"
code="$(request GET "/api/v1/users/$HANDLE")"
check "cancel restores public profile access" 200 "$code"
check "restored profile has unchanged name" Del "$(json displayName)"
code="$(request GET /api/v1/users/me "" "$TOKEN")"
check "cancel does not restore old access token" 401 "$code"
code="$(request POST /api/v1/auth/refresh "{\"refreshToken\":\"$SECOND_REFRESH\"}")"
check "cancel does not restore old refresh token" 401 "$code"

echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
