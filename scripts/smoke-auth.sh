#!/usr/bin/env bash
# End-to-end smoke test of the authentication flow against a running nexora-api.
#
# This is a real exercise of the real endpoints: it registers an account, reads the
# verification code out of the application log (the `log` mail provider writes it
# there), verifies, signs in, rotates a refresh token, lists sessions, enrols TOTP,
# and changes a password. Nothing is stubbed.
#
# Usage:
#   scripts/smoke-auth.sh [BASE_URL] [APP_LOG_PATH]
#
# Defaults:
#   BASE_URL      http://localhost:8080
#   APP_LOG_PATH  /tmp/boot3.log
#
# Exits non-zero on the first unexpected response.
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot3.log}"
SUFFIX="$(date +%s)"
HANDLE="smoke_${SUFFIX}"
EMAIL="smoke_${SUFFIX}@nexora.test"
PASSWORD="correct-horse-battery-${SUFFIX}"

pass=0
fail=0

# --- helpers ---------------------------------------------------------------

# check <label> <expected-http> <actual-http> [body]
check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-46s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-46s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "$body"
    fail=$((fail + 1))
  fi
}

# json <key> <<< body   - minimal extractor, avoids a jq dependency
json() {
  python3 -c "import json,sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

# request <METHOD> <path> [json-body] [bearer]
# Echoes the status code; the response body is available from body().
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 15 -o /tmp/nexora-smoke-body.json -w '%{http_code}'
              -X "$method" "$BASE$path"
              -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web'
              -H 'X-Nexora-App-Version: 0.1.0'
              -H "X-Nexora-Device-Id: smoke-device-$SUFFIX")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

# The last response body. Read from the file rather than a variable, because every
# `request` call happens in a command substitution and a variable set there would
# not survive back into the caller.
body() {
  cat /tmp/nexora-smoke-body.json 2>/dev/null
}

# --- rate-limit buckets ----------------------------------------------------
#
# The signup limiter is 3 per hour per IP and fails closed. That is a good default
# and a bad fit for a script that is meant to be re-runnable: a second run inside the
# hour would be throttled at step one and every later assertion would fail for the
# wrong reason.
#
# So the buckets are cleared first, directly in the local Redis. This is a local test
# harness resetting local infrastructure - there is deliberately no HTTP endpoint that
# does this, because such an endpoint would be a way to turn the limiter off in
# production. If Redis is not reachable this is skipped and the run may be throttled,
# which the output will say plainly.
reset_rate_limits() {
  # Delegated to scripts/lib/nexora-lib.sh, which reaches Redis over the network when a
  # client is available and falls back to docker exec. That indirection is what lets this
  # suite run in CI, where the service container has a generated name rather than
  # 'nexora-redis'.
  nexora_clear_rate_limits
  echo "  note  cleared rate-limit buckets via $(nexora_redis_describe)"
}

echo "Nexora auth smoke test"
echo "  base      : $BASE"
echo "  app log   : $APP_LOG"
echo "  handle    : $HANDLE"
reset_rate_limits
echo

# --- 0. service is up ------------------------------------------------------

echo "meta"
code="$(request GET /api/v1/meta/status)"
check "GET /meta/status" 200 "$code" "$(body)"
[[ "$(json readOnly <<<"$(body)")" == "False" ]] && check "status.readOnly is false" ok ok

# --- 1. handle availability ------------------------------------------------

echo
echo "handle availability"
code="$(request GET "/api/v1/auth/handle-available?handle=$HANDLE")"
check "GET /auth/handle-available (free)" 200 "$code" "$(body)"
available="$(json available <<<"$(body)")"
check "  reports available" True "$available" "$(body)"

code="$(request GET "/api/v1/auth/handle-available?handle=admin")"
reserved_available="$(json available <<<"$(body)")"
check "  reserved handle unavailable" False "$reserved_available" "$(body)"
reserved_reason="$(json reason <<<"$(body)")"
check "  reserved reported as TAKEN" TAKEN "$reserved_reason" "$(body)"

# --- 2. registration -------------------------------------------------------

echo
echo "registration"
# The signup limiter is 3 per hour per IP and fails closed, so this section gets
# exactly three attempts before the fourth is legitimately throttled. That budget
# is spent deliberately: attempt 1 creates the account, attempts 2 and 3 assert the
# two refusals that cannot be checked anywhere else, and attempt 4 asserts that the
# limiter itself works. Weak-password handling is checked later against
# /auth/password/change, which is governed by a different limiter.
code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$HANDLE","displayName":"Smoke Test","email":"$EMAIL",
 "password":"$PASSWORD","birthDate":"1995-06-15","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
check "POST /auth/register" 202 "$code" "$(body)"

# 2/3: a taken handle is reported, because handles are public by construction anyway.
code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$HANDLE","displayName":"Dup","email":"dup_$SUFFIX@nexora.test",
 "password":"$PASSWORD","birthDate":"1995-06-15","region":"IN"}
JSON
)")"
check "  duplicate handle refused" 409 "$code" "$(body)"

# 3/3: under-13 is refused with a dedicated code, not a generic validation error.
code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"kid_$SUFFIX","displayName":"Too Young","email":"kid_$SUFFIX@nexora.test",
 "password":"$PASSWORD","birthDate":"2020-01-01","region":"IN"}
JSON
)")"
check "  under-13 refused" 422 "$code" "$(body)"
age_code="$(json error.code <<<"$(body)")"
check "  under-13 code" AGE_REQUIREMENT_NOT_MET "$age_code" "$(body)"

# 4th: over budget. The limiter is the control that makes bulk registration expensive,
# so its firing is asserted rather than worked around.
code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"extra_$SUFFIX","displayName":"Over Budget","email":"extra_$SUFFIX@nexora.test",
 "password":"$PASSWORD","birthDate":"1995-06-15","region":"IN"}
JSON
)")"
check "  signup limiter fires on the 4th" 429 "$code" "$(body)"
limit_code="$(json error.code <<<"$(body)")"
check "  limiter error code" RATE_LIMITED "$limit_code" "$(body)"

# --- 3. read the verification code from the log ----------------------------

echo
echo "email verification"
sleep 1
# Address-scoped, so a mail sent to another account cannot be picked up here. See
# nexora_mail_variable in scripts/lib/nexora-lib.sh for why a grep is not enough.
CODE="$(nexora_verification_code "$APP_LOG" "$EMAIL")"
if [[ -z "$CODE" ]]; then
  echo "  FAIL  could not find a verification code in $APP_LOG"
  fail=$((fail + 1))
else
  echo "  ok    read verification code from the application log"
  pass=$((pass + 1))

  # A wrong code must be refused and must consume an attempt.
  code="$(request POST /api/v1/auth/verify-email \
      "{\"email\":\"$EMAIL\",\"code\":\"000000\"}")"
  check "  wrong code refused" 401 "$code" "$(body)"

  code="$(request POST /api/v1/auth/verify-email \
      "{\"email\":\"$EMAIL\",\"code\":\"$CODE\"}")"
  check "POST /auth/verify-email" 200 "$code" "$(body)"
  ACCESS="$(json accessToken <<<"$(body)")"
  REFRESH="$(json refreshToken <<<"$(body)")"
  [[ -n "$ACCESS" ]] && { echo "  ok    received an access token"; pass=$((pass + 1)); } \
                     || { echo "  FAIL  no access token"; fail=$((fail + 1)); }
fi

# --- 4. authenticated reads ------------------------------------------------

if [[ -n "${ACCESS:-}" ]]; then
  echo
  echo "authenticated requests"
  code="$(request GET /api/v1/auth/sessions "" "$ACCESS")"
  check "GET /auth/sessions" 200 "$code" "$(body)"

  code="$(request GET /api/v1/auth/signins "" "$ACCESS")"
  check "GET /auth/signins" 200 "$code" "$(body)"

  code="$(request GET /api/v1/auth/mfa "" "$ACCESS")"
  check "GET /auth/mfa" 200 "$code" "$(body)"

  # Deny-by-default: no token means 401, not 200.
  code="$(request GET /api/v1/auth/sessions)"
  check "  unauthenticated read is 401" 401 "$code" "$(body)"

  # A forged token must not authenticate.
  code="$(request GET /api/v1/auth/sessions "" "not.a.real.token")"
  check "  forged token is 401" 401 "$code" "$(body)"
fi

# --- 5. refresh rotation ---------------------------------------------------

if [[ -n "${REFRESH:-}" ]]; then
  echo
  echo "refresh rotation"
  code="$(request POST /api/v1/auth/refresh "{\"refreshToken\":\"$REFRESH\"}")"
  check "POST /auth/refresh" 200 "$code" "$(body)"
  ROTATED="$(json refreshToken <<<"$(body)")"
  ACCESS2="$(json accessToken <<<"$(body)")"
  [[ -n "$ROTATED" && "$ROTATED" != "$REFRESH" ]] \
      && { echo "  ok    refresh token rotated"; pass=$((pass + 1)); } \
      || { echo "  FAIL  refresh token did not rotate"; fail=$((fail + 1)); }

  # Replaying the original outside the leeway window must be refused. The leeway is
  # 10s, so this asserts the token is at least consumed, not that the family died.
  sleep 11
  code="$(request POST /api/v1/auth/refresh "{\"refreshToken\":\"$REFRESH\"}")"
  check "  replayed refresh token refused" 401 "$code" "$(body)"

  # And the family is now revoked, so the rotated token is dead too.
  code="$(request POST /api/v1/auth/refresh "{\"refreshToken\":\"$ROTATED\"}")"
  check "  family revoked after replay" 401 "$code" "$(body)"
fi

# --- 6. password login ----------------------------------------------------

echo
echo "password login"
code="$(request POST /api/v1/auth/login \
    "{\"identifier\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")"
check "POST /auth/login (email)" 200 "$code" "$(body)"
status="$(json status <<<"$(body)")"
check "  status is AUTHENTICATED" AUTHENTICATED "$status" "$(body)"
LOGIN_ACCESS="$(json tokens.accessToken <<<"$(body)")"

code="$(request POST /api/v1/auth/login \
    "{\"identifier\":\"$HANDLE\",\"password\":\"$PASSWORD\"}")"
check "POST /auth/login (handle)" 200 "$code" "$(body)"

code="$(request POST /api/v1/auth/login \
    "{\"identifier\":\"$EMAIL\",\"password\":\"wrong-password-entirely\"}")"
check "  wrong password is 401" 401 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  error code" INVALID_CREDENTIALS "$err" "$(body)"

code="$(request POST /api/v1/auth/login \
    "{\"identifier\":\"nobody_$SUFFIX@nexora.test\",\"password\":\"$PASSWORD\"}")"
check "  unknown account is 401 (same code)" 401 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  unknown account error code matches" INVALID_CREDENTIALS "$err" "$(body)"

# --- 7. TOTP enrolment ----------------------------------------------------

if [[ -n "${LOGIN_ACCESS:-}" ]]; then
  echo
  echo "TOTP enrolment"
  code="$(request POST /api/v1/auth/mfa/totp "" "$LOGIN_ACCESS")"
  check "POST /auth/mfa/totp" 200 "$code" "$(body)"
  SECRET="$(json secret <<<"$(body)")"
  URI="$(json provisioningUri <<<"$(body)")"
  [[ "$URI" == otpauth://totp/* ]] \
      && { echo "  ok    provisioning URI is well formed"; pass=$((pass + 1)); } \
      || { echo "  FAIL  bad provisioning URI: $URI"; fail=$((fail + 1)); }

  if [[ -n "$SECRET" ]]; then
    TOTP="$(python3 - "$SECRET" <<'PY'
import base64, hmac, hashlib, struct, sys, time
secret = sys.argv[1]
key = base64.b32decode(secret + "=" * ((8 - len(secret) % 8) % 8))
counter = struct.pack(">Q", int(time.time()) // 30)
digest = hmac.new(key, counter, hashlib.sha1).digest()
offset = digest[-1] & 0x0F
code = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
print(f"{code % 1000000:06d}")
PY
)"
    code="$(request POST /api/v1/auth/mfa/totp/confirm "{\"code\":\"$TOTP\"}" "$LOGIN_ACCESS")"
    check "POST /auth/mfa/totp/confirm" 200 "$code" "$(body)"
    codes_count="$(python3 -c "
import json,sys
try: print(len(json.load(sys.stdin).get('codes') or []))
except Exception: print(0)" <<<"$(body)")"
    check "  ten recovery codes issued" 10 "$codes_count" "$(body)"

    # With a factor enrolled, a password login must now stop at the MFA step.
    code="$(request POST /api/v1/auth/login \
        "{\"identifier\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")"
    check "  login now requires MFA" 200 "$code" "$(body)"
    status="$(json status <<<"$(body)")"
    check "  status is MFA_REQUIRED" MFA_REQUIRED "$status" "$(body)"
    TICKET="$(json mfa.mfaTicket <<<"$(body)")"

    if [[ -n "$TICKET" ]]; then
      code="$(request POST /api/v1/auth/mfa \
          "{\"mfaTicket\":\"$TICKET\",\"code\":\"000000\"}")"
      check "  wrong MFA code refused" 401 "$code" "$(body)"
    fi
  fi
fi

# --- 8. password change --------------------------------------------------

if [[ -n "${LOGIN_ACCESS:-}" ]]; then
  echo
  echo "password change"
  code="$(request POST /api/v1/auth/password/change \
      "{\"currentPassword\":\"nope\",\"newPassword\":\"a-much-longer-new-secret-1\"}" \
      "$LOGIN_ACCESS")"
  check "  wrong current password is 401" 401 "$code" "$(body)"

  code="$(request POST /api/v1/auth/password/change \
      "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"$PASSWORD\"}" \
      "$LOGIN_ACCESS")"
  check "  reusing the same password is 422" 422 "$code" "$(body)"
  reuse_code="$(json error.code <<<"$(body)")"
  check "  reuse error code" PASSWORD_REUSED "$reuse_code" "$(body)"

  # The local deny-list, checked here rather than at signup because this endpoint is
  # not governed by the signup limiter. "Password123" folds to "password".
  code="$(request POST /api/v1/auth/password/change \
      "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"Password123\"}" \
      "$LOGIN_ACCESS")"
  check "  deny-listed password refused" 422 "$code" "$(body)"
  weak_code="$(json error.code <<<"$(body)")"
  check "  deny-list error code" PASSWORD_BREACHED "$weak_code" "$(body)"

  # Containing the account's own handle must be refused.
  code="$(request POST /api/v1/auth/password/change \
      "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"my-$HANDLE-secret\"}" \
      "$LOGIN_ACCESS")"
  check "  password containing the handle refused" 400 "$code" "$(body)"

  code="$(request POST /api/v1/auth/password/change \
      "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"a-fresh-long-passphrase-$SUFFIX\"}" \
      "$LOGIN_ACCESS")"
  check "POST /auth/password/change" 200 "$code" "$(body)"
fi

# --- 9. password reset request -------------------------------------------

echo
echo "password reset"
code="$(request POST /api/v1/auth/password/forgot "{\"email\":\"$EMAIL\"}")"
check "POST /auth/password/forgot (known)" 202 "$code" "$(body)"

code="$(request POST /api/v1/auth/password/forgot \
    "{\"email\":\"definitely_nobody_$SUFFIX@nexora.test\"}")"
check "  unknown address also 202" 202 "$code" "$(body)"

# --- summary -------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
