#!/usr/bin/env bash
# Positive phone recovery through the local Twilio stand-in, never real SMS.
# All recipient numbers are reserved NANP fictional 202-555-01xx fixtures.
set -euo pipefail
BASE="${1:-}"
APP_LOG="${2:-}"
MOCK="${NEXORA_MOCK_PUSH_URL:-}"
if [[ "${GITHUB_ACTIONS:-}" != true || "${CI:-}" != true ||
      "${NEXORA_SMS_PROVIDER:-}" != twilio ||
      "$BASE" != http://127.0.0.1:8080 || "$MOCK" != http://127.0.0.1:18090 ||
      "${NEXORA_PG_HOST:-}" != localhost || "${NEXORA_PG_PORT:-}" != 5432 ||
      "${NEXORA_PG_USER:-}" != nexora || "${NEXORA_PG_DB:-}" != nexora ||
      "${NEXORA_PG_PASSWORD:-}" != nexora_ci_only ||
      "${NEXORA_REDIS_HOST:-}" != localhost || "${NEXORA_REDIS_PORT:-}" != 6379 ||
      ! -s "$APP_LOG" ]]; then
  echo 'SMS recovery requires the isolated CI loopback fixture' >&2; exit 1
fi
export NO_PROXY=127.0.0.1,localhost,::1 no_proxy=127.0.0.1,localhost,::1 PGCONNECT_TIMEOUT=3
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"
if [[ "$NEXORA_PG_MODE" != direct ]] || ! _nexora_pg_direct ||
   ! command -v redis-cli >/dev/null 2>&1 ||
   [[ "$(redis-cli -h localhost -p 6379 PING 2>/dev/null)" != PONG ]]; then
  echo 'SMS recovery requires healthy direct synthetic services' >&2; exit 1
fi
grep -aq 'SMS provider is Twilio (from number)' "$APP_LOG" ||
  { echo 'Synthetic Twilio startup witness absent'; exit 1; }
umask 077
scratch="$(mktemp -d "${RUNNER_TEMP:?}/nexora-sms-recovery.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
BODY_FILE="$scratch/body.json"
SUFFIX="$(date +%s)$RANDOM"
pair=$((RANDOM % 100))
PHONE="$(printf '+120255501%02d' "$pair")"
UNKNOWN="$(printf '+120255501%02d' "$(((pair + 50) % 100))")"
MASKED="+12•••••${PHONE: -4}"
HANDLE="sphone${SUFFIX:0:12}"
OLD_PASSWORD="phone-recovery-fixture-old-$SUFFIX"
NEW_PASSWORD="phone-recovery-fixture-renewed-$SUFFIX"
REPLAY_PASSWORD="phone-recovery-fixture-refused-$SUFFIX"
pass=0

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; exit 1; }
status() { [[ "$2" == "$3" ]] || bad "$1 (expected HTTP $2, got $3)"; ok "$1"; }
empty() { [[ ! -s "$BODY_FILE" ]] || bad "$1 (expected empty body)"; ok "$1"; }
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(--noproxy '*' -s -m 20 -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path"
              -H 'Content-Type: application/json' -H 'X-Nexora-Platform: android'
              -H 'X-Nexora-App-Version: 1.0.0' -H "X-Nexora-Device-Id: sms-recovery-$SUFFIX")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}
field() {
  python3 - "$BODY_FILE" "$1" <<'PY' 2>/dev/null
import json, sys
with open(sys.argv[1]) as f:
    found = json.load(f)
for key in sys.argv[2].split("."):
    found = found[key]
assert isinstance(found, str) and found
print(found)
PY
}
receipt() {
  python3 - "$BODY_FILE" "$1" <<'PY' 2>/dev/null
import json, sys, uuid
from datetime import datetime, timezone
with open(sys.argv[1]) as f:
    data = json.load(f)
if sys.argv[2] == "login":
    assert data["status"] == "AUTHENTICATED" and data.get("mfa") is None and data.get("deviceVerification") is None
    data = data["tokens"]
assert data["tokenType"] == "Bearer" and type(data["expiresIn"]) is int and data["expiresIn"] > 0
assert isinstance(data["accessToken"], str) and data["accessToken"]
assert isinstance(data["refreshToken"], str) and data["refreshToken"]
uuid.UUID(data["sessionId"])
for field in ("accessTokenExpiresAt", "refreshTokenExpiresAt"):
    assert datetime.fromisoformat(data[field].replace("Z", "+00:00")) > datetime.now(timezone.utc)
PY
}

# Read only the fixed loopback mock. Exact destination/sender and purpose
# template; never expose a phone number, code, token or message in the log.
mock_sms_proof() {
  python3 - "$1" "$2" "$MOCK" <<'PY' 2>/dev/null
import json, re, sys, time, urllib.request
recipient, purpose, base = sys.argv[1:]
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
path = "/2010-04-01/Accounts/AC" + "0" * 32 + "/Messages.json"
patterns = {
    "register": r"^([0-9]{6}) is your .+ code to create your account\.",
    "reset": r"^([0-9]{6}) resets your .+ password\.",
}
for _ in range(40):
    try:
        with opener.open(base + "/requests", timeout=3) as res:
            records = json.load(res)
        assert isinstance(records, list)
        messages = [r for r in records if r.get("path") == path and
                    isinstance(r.get("form"), dict) and r["form"].get("To") == recipient]
        if purpose == "none":
            sys.exit(0 if not messages else 1)
        for r in reversed(messages):
            form = r["form"]
            body = form.get("Body")
            if form.get("From") != "+15005550006" or not isinstance(body, str):
                continue
            if not isinstance(r.get("authorization"), str) or not r["authorization"].startswith("Basic "):
                continue
            match = re.match(patterns[purpose], body)
            if match and body.endswith("@localhost #" + match.group(1)):
                print(match.group(1))
                sys.exit(0)
    except Exception:
        pass
    time.sleep(0.5)
sys.exit(1)
PY
}

echo 'Synthetic SMS recovery smoke'
nexora_clear_rate_limits
code="$(request POST /api/v1/auth/register/phone/start "{\"phoneE164\":\"$PHONE\",\"locale\":\"en-US\"}")"
status 'phone-first registration accepted' 202 "$code"
python3 - "$BODY_FILE" "$MASKED" <<'PY' >/dev/null 2>&1 || bad 'invalid masked SMS registration receipt'
import json,sys
with open(sys.argv[1]) as f:
    data=json.load(f)
assert data["channel"] == "SMS" and data["destinationHint"] == sys.argv[2]
assert type(data["validForSeconds"]) is int and data["validForSeconds"] > 0
PY
ok 'registration receipt exact masked SMS and positive lifetime'
otp="$(mock_sms_proof "$PHONE" register)" || bad 'registration challenge absent from exact mock send'
[[ "$otp" =~ ^[0-9]{6}$ ]] || bad 'invalid synthetic registration proof'
ok 'registration challenge delivered over mock SMS'
code="$(request POST /api/v1/auth/register/phone/verify "{\"phone\":\"$PHONE\",\"code\":\"$otp\",\"handle\":\"$HANDLE\",\"displayName\":\"Synthetic Phone Recovery\",\"password\":\"$OLD_PASSWORD\",\"birthDate\":\"1990-02-02\",\"country\":\"US\",\"locale\":\"en-US\"}")"
unset otp
status 'phone-first verification completed' 200 "$code"
receipt flat || bad 'missing exact verification session receipt'
ACCESS1="$(field accessToken)"; REFRESH1="$(field refreshToken)"; SESSION1="$(field sessionId)"
code="$(request GET /api/v1/users/me '' "$ACCESS1")"
status 'original session is live before reset' 200 "$code"
OWNER="$(field userId)"
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$HANDLE\",\"password\":\"$OLD_PASSWORD\"}")"
status 'second prior sign-in completed' 200 "$code"
receipt login || bad 'missing exact authenticated receipt before reset'
ACCESS2="$(field tokens.accessToken)"; REFRESH2="$(field tokens.refreshToken)"; SESSION2="$(field tokens.sessionId)"
[[ "$SESSION1" != "$SESSION2" ]] || bad 'expected two independent sessions'
code="$(request GET /api/v1/users/me '' "$ACCESS2")"
status 'second prior session is live before reset' 200 "$code"
[[ "$(field userId)" == "$OWNER" ]] || bad 'second prior session owner mismatch'
ok 'both prior sessions belong to the same synthetic account'

code="$(request POST /api/v1/auth/password/forgot/phone "{\"phone\":\"$PHONE\",\"locale\":\"en-US\"}")"
status 'known phone reset request accepted' 202 "$code"
empty 'known phone reset response empty'
code="$(request POST /api/v1/auth/password/forgot/phone "{\"phone\":\"$UNKNOWN\",\"locale\":\"en-US\"}")"
status 'unknown phone reset request also accepted' 202 "$code"
empty 'unknown phone reset response equally empty'
otp="$(mock_sms_proof "$PHONE" reset)" || bad 'exact recovery purpose code absent from mock SMS'
ok 'exact recovery code delivered through mock SMS'
mock_sms_proof "$UNKNOWN" none || bad 'unknown number received unexpected SMS'
ok 'unknown number received no SMS in fixture'

code="$(request POST /api/v1/auth/password/reset/phone "{\"phone\":\"$PHONE\",\"code\":\"$otp\",\"newPassword\":\"$NEW_PASSWORD\"}")"
status 'single-use texted reset consumed' 204 "$code"
empty 'reset confirmation empty'
code="$(request POST /api/v1/auth/password/reset/phone "{\"phone\":\"$PHONE\",\"code\":\"$otp\",\"newPassword\":\"$REPLAY_PASSWORD\"}")"
unset otp REPLAY_PASSWORD
status 'spent reset code refused' 401 "$code"
[[ "$(field error.code)" == OTP_INVALID ]] || bad 'spent reset code refusal mismatch'
ok 'spent reset code exact refusal'
for prior_access in "$ACCESS1" "$ACCESS2"; do
  code="$(request GET /api/v1/users/me '' "$prior_access")"
  status 'prior access session refused' 401 "$code"
done
for prior_refresh in "$REFRESH1" "$REFRESH2"; do
  code="$(request POST /api/v1/auth/refresh "{\"refreshToken\":\"$prior_refresh\"}")"
  status 'prior refresh session refused' 401 "$code"
  [[ "$(field error.code)" == SESSION_REVOKED ]] || bad 'prior refresh refusal code mismatch'
  ok 'prior refresh exact revoked code'
done
unset ACCESS1 ACCESS2 REFRESH1 REFRESH2 prior_access prior_refresh
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$HANDLE\",\"password\":\"$OLD_PASSWORD\"}")"
unset OLD_PASSWORD
status 'old credential refused' 401 "$code"
[[ "$(field error.code)" == INVALID_CREDENTIALS ]] || bad 'old credential refusal code mismatch'
ok 'old credential exact refusal'
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$HANDLE\",\"password\":\"$NEW_PASSWORD\"}")"
unset NEW_PASSWORD
status 'new credential signs in' 200 "$code"
receipt login || bad 'missing exact authenticated receipt after reset'
ACCESS="$(field tokens.accessToken)"; SESSION="$(field tokens.sessionId)"
[[ "$SESSION" != "$SESSION1" && "$SESSION" != "$SESSION2" ]] || bad 'new session reused revoked identifier'
ok 'new session distinct from both revoked sessions'
code="$(request GET /api/v1/users/me '' "$ACCESS")"
unset ACCESS
status 'new session own profile readable' 200 "$code"
[[ "$(field userId)" == "$OWNER" ]] || bad 'new session owner mismatch'
ok 'new session is the original synthetic account'
mock_sms_proof "$UNKNOWN" none || bad 'unknown number later received unexpected SMS'
ok 'unknown number still received no SMS at completion'
printf '\npassed: %d   failed: 0\n' "$pass"
