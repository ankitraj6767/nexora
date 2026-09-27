#!/usr/bin/env bash
# Phone numbers and signing in with a texted code, end to end.
#
# Works with either SMS configuration:
#   - `log` (the default, scripts/run-api.sh): codes are read from the API log's "SMS (log provider)" blocks
#   - `twilio` against scripts/dev/mock-push-provider.py (scripts/run-api-providers.sh): codes are read from the mock
#
# Usage: scripts/smoke-phone.sh [BASE_URL] [APP_LOG]
set -uo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
SUFFIX="$(date +%s)$RANDOM"
PASSWORD="phone-sign-in-${SUFFIX}"
BODY_FILE="/tmp/nexora-phone-body-$$.json"
DEVICE="smoke-phone-device-$SUFFIX"
pass=0
fail=0
trap 'rm -f "$BODY_FILE"' EXIT

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); }
body() { cat "$BODY_FILE" 2>/dev/null; }
check() {
  if [[ "$2" == "$3" ]]; then ok "$(printf '%-58s %s' "$1" "$3")"; else bad "$1 (expected $2, got $3) $(body | head -c 300)"; fi
}
json() { python3 -c "
import json,sys
d=json.load(sys.stdin)
for k in sys.argv[1].split('.'):
    d = d[int(k)] if isinstance(d, list) else (d or {}).get(k)
print('' if d is None else d)" "$1" 2>/dev/null; }
# Bodies are always passed in a variable: bash 3.2 brace-expands a JSON literal nested in "$(...)".
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path"
              -H 'Content-Type: application/json' -H 'X-Nexora-Platform: android'
              -H 'X-Nexora-App-Version: 1.0.0' -H "X-Nexora-Device-Id: $DEVICE")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}
obj() { python3 -c "import json,sys; it=iter(sys.argv[1:]); print(json.dumps(dict(zip(it, it))))" "$@"; }
totp() { python3 - "$1" <<'PY'
import base64, hmac, hashlib, struct, sys, time
secret = sys.argv[1]
key = base64.b32decode(secret + "=" * ((8 - len(secret) % 8) % 8))
digest = hmac.new(key, struct.pack(">Q", int(time.time()) // 30), hashlib.sha1).digest()
offset = digest[-1] & 0x0F
print(f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000:06d}")
PY
}

register() {
  local handle="$1" email="$2"
  nexora_clear_rate_limits
  local data code otp
  data="$(obj handle "$handle" displayName "Phone Smoke" email "$email" password "$PASSWORD" \
      birthDate 1990-02-02 countryCode IN locale en-IN)"
  code="$(request POST /api/v1/auth/register "$data")"
  [[ "$code" == "202" ]] || { echo "register failed $code $(body)" >&2; return 1; }
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "no verification code for $email" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "$(obj email "$email" code "$otp")")"
  [[ "$code" == "200" ]] || { echo "verify failed $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

# Unique per run and inside +91 (the default allowed prefix). Never a real subscriber range: 9 digits
# after a 7-series prefix chosen from the run suffix.
number_for() { printf '+917%09d' "$(( (10#${SUFFIX: -9} + $1) % 1000000000 ))"; }

echo "Nexora phone smoke"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"

request GET /api/v1/meta/config >/dev/null
if [[ "$(json capabilities.phoneSignIn <<<"$(body)")" != "True" ]]; then
  echo "  SMS is disabled on this API (capabilities.phoneSignIn=false); nothing to verify."
  echo "passed: 0   failed: 1"
  exit 1
fi
ok "meta/config reports phone sign-in available"

echo
echo "adding a number"
A_EMAIL="phone_a_${SUFFIX}@nexora.test"; B_EMAIL="phone_b_${SUFFIX}@nexora.test"
TA="$(register "pha${SUFFIX:0:14}" "$A_EMAIL")" || exit 1
TB="$(register "phb${SUFFIX:0:14}" "$B_EMAIL")" || exit 1
PHONE_A="$(number_for 1)"; PHONE_A_SPACED="${PHONE_A:0:3} ${PHONE_A:3:5} ${PHONE_A:8}"
PHONE_NEW="$(number_for 2)"

code="$(request GET /api/v1/auth/contact/phone '' "$TA")"; check "status for an account with no number" 200 "$code"
check "  no number yet" "" "$(json number <<<"$(body)")"
check "  confirming asks for the password (no second factor)" password "$(json confirmWith <<<"$(body)")"

code="$(request POST /api/v1/auth/contact/phone "$(obj phone "$PHONE_A" currentPassword wrong-password)" "$TA")"
check "a wrong password is refused" 400 "$code"
code="$(request POST /api/v1/auth/contact/phone "$(obj phone "9876543210" currentPassword "$PASSWORD")" "$TA")"
check "a number without a country code is refused" 400 "$code"
code="$(request POST /api/v1/auth/contact/phone "$(obj phone "+14155550100" currentPassword "$PASSWORD")" "$TA")"
check "a number outside the allowed countries is refused" 422 "$code"

code="$(request POST /api/v1/auth/contact/phone "$(obj phone "$PHONE_A_SPACED" currentPassword "$PASSWORD")" "$TA")"
check "a code is texted to a new number" 200 "$code"
check "  a first number opens no change record" "" "$(json changeId <<<"$(body)")"
ADD_CODE="$(nexora_sms_code "$APP_LOG" "$PHONE_A" auth.phone-verification)"
[[ -n "$ADD_CODE" ]] && ok "the verification text was delivered" || bad "no verification text for $PHONE_A"

code="$(request POST /api/v1/auth/contact/phone/confirm "$(obj phone "$PHONE_A" code 000000 currentPassword "$PASSWORD")" "$TA")"
check "a wrong code is refused" 401 "$code"
check "  as OTP_INVALID" OTP_INVALID "$(json error.code <<<"$(body)")"
code="$(request POST /api/v1/auth/contact/phone/confirm "$(obj phone "$PHONE_A" code "$ADD_CODE" currentPassword "$PASSWORD")" "$TA")"
check "the right code adds the number" 200 "$code"
request GET /api/v1/auth/contact/phone '' "$TA" >/dev/null
MASKED="$(json number <<<"$(body)")"
check "  the number is shown masked" "${PHONE_A:0:3}••••••${PHONE_A: -4}" "$MASKED"
if grep -q "${PHONE_A:3}" "$BODY_FILE"; then bad "status leaks the full number"; else ok "status does not echo the full number"; fi

ALERT="$(nexora_mail_variable "$APP_LOG" "$A_EMAIL" auth.phone-added lastDigits 2>/dev/null \
  || nexora_mailpit_text "$A_EMAIL" | grep -oE 'ending in [0-9]{2}' | grep -oE '[0-9]{2}$' | head -1)"
check "the account's email is told, with only the last two digits" "${PHONE_A: -2}" "$ALERT"

echo
echo "a number already on another account"
nexora_clear_rate_limits
code="$(request POST /api/v1/auth/contact/phone "$(obj phone "$PHONE_A" currentPassword "$PASSWORD")" "$TB")"
check "the response is the same as for a free number" 200 "$code"
sleep 1
if [[ "$(nexora_sms_code "$APP_LOG" "$PHONE_A" auth.phone-verification)" == "$ADD_CODE" ]]; then
  ok "no new code was texted to the owner's number"
else
  bad "a code was texted to a number that belongs to someone else"
fi

echo
echo "signing in with the number"
nexora_clear_rate_limits
code="$(request POST /api/v1/auth/login/phone "$(obj phone "$PHONE_A")")"
check "a sign-in code is requested" 202 "$code"
NOTICE_KNOWN="$(json notice <<<"$(body)")"
code="$(request POST /api/v1/auth/login/phone "$(obj phone "$(number_for 9)")")"
check "an unknown number gets the same answer" 202 "$code"
check "  with the same words" "$NOTICE_KNOWN" "$(json notice <<<"$(body)")"
SIGN_IN_CODE="$(nexora_sms_code "$APP_LOG" "$PHONE_A" auth.phone-sign-in)"
[[ -n "$SIGN_IN_CODE" ]] && ok "the sign-in text was delivered" || bad "no sign-in text for $PHONE_A"

code="$(request POST /api/v1/auth/login/phone/verify "$(obj phone "$PHONE_A" code "$ADD_CODE")")"
check "the add-number code is not a sign-in code" 401 "$code"
code="$(request POST /api/v1/auth/login/phone/verify "$(obj phone "$PHONE_A" code "$SIGN_IN_CODE")")"
check "the sign-in code signs in" 200 "$code"
check "  straight through (no second factor)" AUTHENTICATED "$(json status <<<"$(body)")"
PHONE_ACCESS="$(json tokens.accessToken <<<"$(body)")"
request GET /api/v1/users/me '' "$PHONE_ACCESS" >/dev/null
check "  as the right account" "pha${SUFFIX:0:14}" "$(json handle <<<"$(body)")"
code="$(request POST /api/v1/auth/login/phone/verify "$(obj phone "$PHONE_A" code "$SIGN_IN_CODE")")"
check "a code works once" 401 "$code"
method="$(nexora_psql_raw -tAq -c "SELECT method FROM security_login_event WHERE user_id=(SELECT id FROM identity_user WHERE handle='pha${SUFFIX:0:14}') AND outcome='SUCCESS' ORDER BY created_at DESC LIMIT 1" | tr -d '[:space:]')"
check "the sign-in history records a text-message sign-in" sms "$method"

echo
echo "a second factor is still required"
nexora_clear_rate_limits
code="$(request POST /api/v1/auth/mfa/totp '' "$TA")"; check "TOTP enrolment starts" 200 "$code"
SECRET="$(json secret <<<"$(body)")"
code="$(request POST /api/v1/auth/mfa/totp/confirm "$(obj code "$(totp "$SECRET")")" "$TA")"
check "TOTP confirmed" 200 "$code"
code="$(request POST /api/v1/auth/login/phone "$(obj phone "$PHONE_A")")"; check "sign-in code requested" 202 "$code"
sleep 1
SIGN_IN_CODE="$(nexora_sms_code "$APP_LOG" "$PHONE_A" auth.phone-sign-in)"
code="$(request POST /api/v1/auth/login/phone/verify "$(obj phone "$PHONE_A" code "$SIGN_IN_CODE")")"
check "the texted code is not enough on its own" MFA_REQUIRED "$(json status <<<"$(body)")"
TICKET="$(json mfa.mfaTicket <<<"$(body)")"
sleep 31
code="$(request POST /api/v1/auth/mfa "$(obj mfaTicket "$TICKET" code "$(totp "$SECRET")")")"
check "TOTP completes the sign-in" 200 "$code"
STEPPED="$(json tokens.accessToken <<<"$(body)")"
amr="$(nexora_psql_raw -tAq -c "SELECT array_to_string(auth_methods, ',') FROM auth_session WHERE user_id=(SELECT id FROM identity_user WHERE handle='pha${SUFFIX:0:14}') ORDER BY created_at DESC LIMIT 1" | tr -d '[:space:]')"
check "  the session says sms + otp, not pwd" "sms,otp" "$amr"

echo
echo "changing and removing the number"
nexora_clear_rate_limits
request GET /api/v1/auth/contact/phone '' "$STEPPED" >/dev/null
check "with a second factor, confirming asks for a step-up" step-up "$(json confirmWith <<<"$(body)")"
# The session opened by the texted code alone: amr [sms], which is deliberately not a step-up.
code="$(request POST /api/v1/auth/contact/phone "$(obj phone "$PHONE_NEW")" "$PHONE_ACCESS")"
check "a session opened by a text alone is not a step-up" 403 "$code"
check "  as STEP_UP_REQUIRED" STEP_UP_REQUIRED "$(json error.code <<<"$(body)")"
code="$(request POST /api/v1/auth/contact/phone "$(obj phone "$PHONE_NEW")" "$STEPPED")"
check "a freshly stepped-up session can start a change" 200 "$code"
CHANGE_ID="$(json changeId <<<"$(body)")"
[[ ${#CHANGE_ID} -eq 36 ]] && ok "replacing a number opens a change record" || bad "no change id: $(body)"
NEW_CODE="$(nexora_sms_code "$APP_LOG" "$PHONE_NEW" auth.phone-verification)"
code="$(request POST /api/v1/auth/contact/phone/confirm "$(obj changeId "$CHANGE_ID" phone "$PHONE_NEW" code "$NEW_CODE")" "$STEPPED")"
check "the change completes" 200 "$code"
check "  other sessions were ended" True "$(python3 -c "import json,sys;print(json.load(sys.stdin)['otherSessionsEnded']>0)" <<<"$(body)")"
code="$(request GET /api/v1/users/me '' "$TA")"
check "  the session without the step-up is gone" 401 "$code"
code="$(request POST /api/v1/auth/login/phone "$(obj phone "$PHONE_A")")"
sleep 1
if [[ "$(nexora_sms_code "$APP_LOG" "$PHONE_A" auth.phone-sign-in)" == "$SIGN_IN_CODE" ]]; then
  ok "the old number no longer receives sign-in codes"
else
  bad "a sign-in code went to the replaced number"
fi
code="$(request POST /api/v1/auth/contact/phone "$(obj phone "$(number_for 3)")" "$STEPPED")"
check "a second change inside seven days is refused" 422 "$code"
check "  as CONTACT_CHANGE_TOO_SOON" CONTACT_CHANGE_TOO_SOON "$(json error.code <<<"$(body)")"

code="$(request POST /api/v1/auth/contact/phone/remove '{}' "$STEPPED")"
check "the number can be removed" 204 "$code"
request GET /api/v1/auth/contact/phone '' "$STEPPED" >/dev/null
check "  and is gone" "" "$(json number <<<"$(body)")"
code="$(request POST /api/v1/auth/contact/phone/remove '{}' "$STEPPED")"
check "  removing again is a 404" 404 "$code"
# The alerts go through the outbox, which drains asynchronously; poll rather than read once.
for _ in $(seq 1 20); do
  alerts="$(nexora_psql_raw -tAq -c "SELECT count(*) FROM notifications_notification WHERE recipient_id=(SELECT id FROM identity_user WHERE handle='pha${SUFFIX:0:14}') AND category='SECURITY_ALERT'" | tr -d '[:space:]')"
  [[ "${alerts:-0}" -ge 3 ]] && break
  sleep 0.5
done
[[ "${alerts:-0}" -ge 3 ]] && ok "each change raised an in-app security alert ($alerts)" \
  || bad "expected at least 3 security alerts, found ${alerts:-0}"

echo
echo "abuse controls"
nexora_clear_rate_limits
LIMIT_NUMBER="$(number_for 7)"
codes=""
for _ in 1 2 3 4; do codes+="$(request POST /api/v1/auth/login/phone "$(obj phone "$LIMIT_NUMBER")") "; done
check "a fourth text to one number within the hour is refused" "202 202 202 429" "${codes% }"
leaked="$(redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" --scan --pattern "nexora:v1:rl:*${LIMIT_NUMBER:3}*" 2>/dev/null | head -1)"
[[ -z "$leaked" ]] && ok "rate-limit keys hold a digest, not the number" || bad "a Redis key contains the number: $leaked"
nexora_clear_rate_limits

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
