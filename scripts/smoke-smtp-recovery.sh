#!/usr/bin/env bash
# Positive account-recovery verification against the same isolated SMTP fixture
# as smoke-delivery.sh. Never targets a deployed service or follows a mailed link.
set -euo pipefail
BASE="${1:-}"
APP_LOG="${2:-}"
MAILPIT="${NEXORA_MAILPIT_URL:-}"
if [[ "${GITHUB_ACTIONS:-}" != true || "${CI:-}" != true ||
      "$BASE" != http://127.0.0.1:8080 || "$MAILPIT" != http://127.0.0.1:8025 ||
      "${NEXORA_PG_HOST:-}" != localhost || "${NEXORA_PG_PORT:-}" != 5432 ||
      "${NEXORA_PG_USER:-}" != nexora || "${NEXORA_PG_DB:-}" != nexora ||
      "${NEXORA_PG_PASSWORD:-}" != nexora_ci_only ||
      "${NEXORA_REDIS_HOST:-}" != localhost || "${NEXORA_REDIS_PORT:-}" != 6379 ||
      ! -s "$APP_LOG" ]]; then
  echo 'SMTP recovery requires the isolated CI delivery fixture' >&2; exit 1
fi
export NO_PROXY=127.0.0.1,localhost,::1 no_proxy=127.0.0.1,localhost,::1 PGCONNECT_TIMEOUT=3
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"
if [[ "$NEXORA_PG_MODE" != direct ]] || ! _nexora_pg_direct ||
   ! command -v redis-cli >/dev/null 2>&1 ||
   [[ "$(redis-cli -h localhost -p 6379 PING 2>/dev/null)" != PONG ]]; then
  echo 'SMTP recovery requires healthy direct synthetic services' >&2; exit 1
fi
grep -aq 'Mail provider is SMTP' "$APP_LOG" ||
  { echo 'SMTP provider startup witness absent'; exit 1; }
umask 077
scratch="$(mktemp -d "${RUNNER_TEMP:?}/nexora-smtp-recovery.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
BODY_FILE="$scratch/body.json"
SUFFIX="$(date +%s)$RANDOM"
EMAIL="smtp_recovery_${SUFFIX}@nexora.test"
UNKNOWN="smtp_unknown_${SUFFIX}@nexora.test"
HANDLE="srec${SUFFIX:0:14}"
OLD_PASSWORD="recovery-fixture-old-$SUFFIX"
NEW_PASSWORD="recovery-fixture-renewed-$SUFFIX"
REPLAY_PASSWORD="recovery-fixture-refused-$SUFFIX"
pass=0

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; exit 1; }
status() { [[ "$2" == "$3" ]] || bad "$1 (expected HTTP $2, got $3)"; ok "$1"; }
empty() { [[ ! -s "$BODY_FILE" ]] || bad "$1 (expected empty body)"; ok "$1"; }
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(--noproxy '*' -s -m 20 -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path"
              -H 'Content-Type: application/json' -H 'X-Nexora-Platform: android'
              -H 'X-Nexora-App-Version: 1.0.0' -H "X-Nexora-Device-Id: smtp-recovery-$SUFFIX")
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

# Only read the fixture inbox. The reset URL is parsed, never opened; no
# external proxy/redirect, raw email, token or password is emitted to the log.
mailpit_proof() {
  python3 - "$1" "$2" "$MAILPIT" <<'PY' 2>/dev/null
import json, re, sys, time, urllib.parse, urllib.request
recipient, purpose, base = sys.argv[1:]
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
query = urllib.parse.quote(f'to:"{recipient}"')
def read(path):
    with opener.open(base + path, timeout=3) as res:
        return json.load(res)
for _ in range(30):
    try:
        found = read(f"/api/v1/search?query={query}&limit=10")
        messages = found["messages"]
        count = found["messages_count"]
        assert isinstance(messages, list) and type(count) is int and count >= len(messages)
        if purpose == "none":
            sys.exit(0 if count == 0 and not messages else 1)
        for item in messages:
            if [x["Address"].lower() for x in item["To"]] != [recipient.lower()]:
                continue
            ident = urllib.parse.quote(item["ID"], safe="")
            detail = read(f"/api/v1/message/{ident}")
            if detail["ID"] != item["ID"] or [x["Address"].lower() for x in detail["To"]] != [recipient.lower()]:
                continue
            text = detail.get("Text")
            if not isinstance(text, str):
                continue
            if purpose == "verify":
                match = re.search(r"\b[0-9]{6}\b", text)
                if match and "/reset-password?" not in text:
                    print(match.group(0))
                    sys.exit(0)
            elif purpose == "reset":
                for url in re.findall(r"https?://[^\s<>\x22\x27)\]]+", text):
                    parsed = urllib.parse.urlsplit(url)
                    if parsed.scheme != "http" or parsed.netloc not in ("localhost:3000", "127.0.0.1:3000") or parsed.path != "/reset-password" or parsed.fragment:
                        continue
                    params = urllib.parse.parse_qs(parsed.query, strict_parsing=True)
                    if set(params) == {"token"} and len(params["token"]) == 1 and re.fullmatch(r"[A-Za-z0-9_-]{32,128}", params["token"][0]):
                        print(params["token"][0])
                        sys.exit(0)
    except Exception:
        pass
    time.sleep(0.5)
sys.exit(1)
PY
}

echo 'Nexora synthetic SMTP recovery smoke'
nexora_clear_rate_limits
code="$(request POST /api/v1/auth/register "{\"handle\":\"$HANDLE\",\"displayName\":\"Synthetic Recovery\",\"email\":\"$EMAIL\",\"password\":\"$OLD_PASSWORD\",\"birthDate\":\"1990-02-02\",\"countryCode\":\"IN\",\"locale\":\"en-IN\"}")"
status 'registration accepted for synthetic address' 202 "$code"
otp="$(mailpit_proof "$EMAIL" verify)" || bad 'verification challenge missing from SMTP inbox'
[[ "$otp" =~ ^[0-9]{6}$ ]] || bad 'invalid synthetic verification proof'
ok 'verification challenge delivered over SMTP'
code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$EMAIL\",\"code\":\"$otp\"}")"
unset otp
status 'verification completed' 200 "$code"
receipt flat || bad 'missing exact verification session receipt'
ACCESS1="$(field accessToken)"; REFRESH1="$(field refreshToken)"; SESSION1="$(field sessionId)"
code="$(request GET /api/v1/users/me '' "$ACCESS1")"
status 'original session is live before reset' 200 "$code"
OWNER="$(field userId)"
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$EMAIL\",\"password\":\"$OLD_PASSWORD\"}")"
status 'second prior sign-in completed' 200 "$code"
receipt login || bad 'missing exact authenticated receipt before reset'
ACCESS2="$(field tokens.accessToken)"; REFRESH2="$(field tokens.refreshToken)"; SESSION2="$(field tokens.sessionId)"
[[ "$SESSION1" != "$SESSION2" ]] || bad 'expected two independent sessions'
code="$(request GET /api/v1/users/me '' "$ACCESS2")"
status 'second prior session is live before reset' 200 "$code"
[[ "$(field userId)" == "$OWNER" ]] || bad 'second prior session owner mismatch'
ok 'both prior sessions belong to the same synthetic account'

code="$(request POST /api/v1/auth/password/forgot "{\"email\":\"$EMAIL\",\"locale\":\"en-IN\"}")"
status 'known reset request accepted' 202 "$code"
empty 'known reset response empty'
code="$(request POST /api/v1/auth/password/forgot "{\"email\":\"$UNKNOWN\",\"locale\":\"en-IN\"}")"
status 'unknown reset request also accepted' 202 "$code"
empty 'unknown reset response equally empty'
token="$(mailpit_proof "$EMAIL" reset)" || bad 'exact local reset link missing from SMTP inbox'
ok 'exact reset link delivered through synthetic SMTP'
mailpit_proof "$UNKNOWN" none || bad 'unknown address received unexpected mail'
ok 'unknown recipient received no mail in fixture'

code="$(request POST /api/v1/auth/password/reset "{\"token\":\"$token\",\"newPassword\":\"$NEW_PASSWORD\"}")"
status 'single-use emailed reset consumed' 204 "$code"
empty 'reset confirmation empty'
code="$(request POST /api/v1/auth/password/reset "{\"token\":\"$token\",\"newPassword\":\"$REPLAY_PASSWORD\"}")"
unset token REPLAY_PASSWORD
status 'spent reset token refused' 400 "$code"
[[ "$(field error.code)" == TOKEN_INVALID ]] || bad 'spent reset token refusal code mismatch'
ok 'spent reset token exact refusal'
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
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$EMAIL\",\"password\":\"$OLD_PASSWORD\"}")"
unset OLD_PASSWORD
status 'old credential refused' 401 "$code"
[[ "$(field error.code)" == INVALID_CREDENTIALS ]] || bad 'old credential refusal code mismatch'
ok 'old credential exact refusal'
code="$(request POST /api/v1/auth/login "{\"identifier\":\"$EMAIL\",\"password\":\"$NEW_PASSWORD\"}")"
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
printf '\npassed: %d   failed: 0\n' "$pass"
