#!/usr/bin/env bash
# Push and email delivery, end to end, against local stand-ins for every provider.
#
# Needs the API started by scripts/run-api-providers.sh or the isolated CI launcher (SMTP into Mailpit, FCM and APNs pointed at
# scripts/dev/mock-push-provider.py on :18090) and the mock itself running. It refuses to run otherwise rather
# than passing vacuously: a delivery suite against an API with no push provider asserts nothing.
#
# Usage: scripts/smoke-delivery.sh [BASE_URL] [APP_LOG]
set -uo pipefail
BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
MOCK="${NEXORA_MOCK_PUSH_URL:-http://127.0.0.1:18090}"
MAILPIT="${NEXORA_MAILPIT_URL:-http://localhost:8025}"
# Only disposable loopback fixtures. In hosted CI the database and Redis must be
# the separate job's exact service identities before any fixture write or rate-limit cleanup.
for url in "$BASE" "$MOCK" "$MAILPIT"; do
  if [[ ! "$url" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ ]]; then
    echo 'Delivery smoke requires loopback fixture endpoints' >&2; exit 1
  fi
done
if [[ "${GITHUB_ACTIONS:-}" == true || "${CI:-}" == true ]]; then
  if [[ "$BASE" != http://127.0.0.1:8080 || "$MOCK" != http://127.0.0.1:18090 ||
        "$MAILPIT" != http://127.0.0.1:8025 ||
        "${NEXORA_PG_HOST:-}" != localhost || "${NEXORA_PG_PORT:-}" != 5432 ||
        "${NEXORA_PG_USER:-}" != nexora || "${NEXORA_PG_DB:-}" != nexora ||
        "${NEXORA_PG_PASSWORD:-}" != nexora_ci_only ||
        "${NEXORA_REDIS_HOST:-}" != localhost || "${NEXORA_REDIS_PORT:-}" != 6379 ]]; then
    echo 'Delivery smoke requires the isolated CI service configuration' >&2; exit 1
  fi
fi
# An explicitly configured database or Redis host must also be local.
for host in "${NEXORA_PG_HOST:-localhost}" "${NEXORA_REDIS_HOST:-${REDIS_HOST:-localhost}}"; do
  if [[ "$host" != localhost && "$host" != 127.0.0.1 ]]; then
    echo 'Delivery smoke requires loopback database and Redis services' >&2; exit 1
  fi
done
export NO_PROXY=127.0.0.1,localhost,::1 no_proxy=127.0.0.1,localhost,::1
export PGCONNECT_TIMEOUT=3
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"
if [[ "${GITHUB_ACTIONS:-}" == true || "${CI:-}" == true ]]; then
  if [[ "$NEXORA_PG_MODE" != direct ]] || ! _nexora_pg_direct ||
     ! command -v redis-cli >/dev/null 2>&1 ||
     [[ "$(redis-cli -h localhost -p 6379 PING 2>/dev/null)" != PONG ]]; then
    echo 'Delivery smoke requires healthy direct synthetic DB and Redis clients' >&2; exit 1
  fi
fi
umask 077
scratch="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/nexora-delivery-smoke.XXXXXXXX")" || exit 1
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
BODY_FILE="$scratch/body.json"
MOCK_FILE="$scratch/push.json"
SUFFIX="$(date +%s)$RANDOM"
PASSWORD="delivery-pipeline-${SUFFIX}"
pass=0
fail=0

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); }
check() {
  if [[ "$2" == "$3" ]]; then ok "$(printf '%-58s %s' "$1" "$3")"; else bad "$1 (expected $2, got $3)"; fi
}
body() { cat "$BODY_FILE" 2>/dev/null; }
json() { python3 -c "
import json,sys
d=json.load(sys.stdin)
for k in sys.argv[1].split('.'):
    d = d[int(k)] if isinstance(d, list) else (d or {}).get(k)
print('' if d is None else d)" "$1" 2>/dev/null; }
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(--noproxy '*' -s -m 20 -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path"
              -H 'Content-Type: application/json' -H 'X-Nexora-Platform: android'
              -H 'X-Nexora-App-Version: 1.0.0' -H "X-Nexora-Device-Id: smoke-device-$SUFFIX")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

curl --noproxy '*' -fsS -m 3 -o "$MOCK_FILE" "$MOCK/requests" ||
  { echo 'Mock push provider unavailable'; exit 1; }
curl --noproxy '*' -fsS -m 3 -o "$scratch/mail.json" "$MAILPIT/api/v1/messages" ||
  { echo 'Mailpit unavailable'; exit 1; }
python3 - "$MOCK_FILE" "$scratch/mail.json" <<'PY' || exit 1
import json, sys
with open(sys.argv[1]) as f:
    assert isinstance(json.load(f), list)
with open(sys.argv[2]) as f:
    assert isinstance(json.load(f).get("total"), int)
PY
grep -aq 'Push providers configured: \[FCM, APNS\]' "$APP_LOG" ||
  { echo 'Both synthetic push providers must be configured'; exit 1; }

# Read only Mailpit, not the log-provider fallback: successful registration proves
# actual SMTP delivery. Never follow redirects, use an external proxy, or print mail.
delivery_mail_text() {
  python3 - "$1" "$MAILPIT" <<'PY'
import json, sys, time, urllib.parse, urllib.request
recipient, base = sys.argv[1:]
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
query = urllib.parse.quote(f'to:"{recipient}"')
for _ in range(20):
    try:
        with opener.open(f"{base}/api/v1/search?query={query}&limit=1", timeout=3) as response:
            messages = json.load(response).get("messages") or []
        if messages:
            ident = urllib.parse.quote(messages[0]["ID"], safe="")
            with opener.open(f"{base}/api/v1/message/{ident}", timeout=3) as response:
                text = json.load(response).get("Text")
            if isinstance(text, str) and text:
                print(text)
                sys.exit(0)
    except Exception:
        pass
    time.sleep(0.5)
sys.exit(1)
PY
}

register() {
  local handle="$1" email="$2" name="$3"
  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "{\"handle\":\"$handle\",\"displayName\":\"$name\",\"email\":\"$email\",
    \"password\":\"$PASSWORD\",\"birthDate\":\"1990-02-02\",\"countryCode\":\"IN\",\"locale\":\"en-IN\"}")"
  [[ "$code" == "202" ]] || { echo "register failed status $code" >&2; return 1; }
  local otp; otp="$(delivery_mail_text "$email" | grep -oE '\b[0-9]{6}\b' | head -1)"
  [[ "$otp" =~ ^[0-9]{6}$ ]] || { echo "No verification code in the synthetic inbox" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "verify failed status $code" >&2; return 1; }
  local bearer; bearer="$(json accessToken <<<"$(body)")"
  [[ -n "$bearer" ]] || { echo "Missing verification receipt token" >&2; return 1; }
  printf '%s\n' "$bearer"
}

echo "Nexora delivery smoke"
echo "accounts"
A_EMAIL="deliver_a_${SUFFIX}@nexora.test"; B_EMAIL="deliver_b_${SUFFIX}@nexora.test"
TA="$(register "dla${SUFFIX:0:14}" "$A_EMAIL" "Asha Sender")" || exit 1
TB="$(register "dlb${SUFFIX:0:14}" "$B_EMAIL" "Bilal Receiver")" || exit 1
request GET /api/v1/users/me '' "$TB" >/dev/null; B_ID="$(json userId <<<"$(body)")"
[[ "$B_ID" =~ ^[0-9a-fA-F-]{36}$ ]] || { echo "Missing exact synthetic recipient identifier" >&2; exit 1; }
ok "two verified accounts"

echo
echo "device registration"
FCM_TOKEN="fcm-smoke-${SUFFIX}-abcdefghijklmnopqrstuvwxyz"
APNS_TOKEN="$(python3 -c "import secrets;print(secrets.token_hex(32))")"
DEAD_TOKEN="fcm-dead-${SUFFIX}-abcdefghijklmnopqrstuvwxyz"
# Payloads are built with printf into variables first. macOS ships bash 3.2, which brace-expands a
# double-quoted JSON literal nested inside "$(...)" and silently turns one request into three.
device_body() { printf '{"token":"%s","provider":"%s","platform":"%s"}' "$1" "$2" "$3"; }
FCM_BODY="$(device_body "$FCM_TOKEN" FCM android)"
FCM_LOWER_BODY="$(device_body "$FCM_TOKEN" fcm android)"
APNS_BODY="$(device_body "$APNS_TOKEN" APNS ios)"
DEAD_BODY="$(device_body "$DEAD_TOKEN" FCM android)"
BAD_BODY="$(device_body 'no spaces allowed here!' FCM android)"
FCM_UNREGISTER="$(printf '{"token":"%s"}' "$FCM_TOKEN")"
code="$(request PUT /api/v1/notifications/devices "$FCM_BODY")"; check "unauthenticated registration refused" 401 "$code"
code="$(request PUT /api/v1/notifications/devices "$FCM_BODY" "$TB")"; check "FCM token registered" 200 "$code"
code="$(request PUT /api/v1/notifications/devices "$FCM_LOWER_BODY" "$TB")"
check "registering the same token again is idempotent" 200 "$code"
code="$(request PUT /api/v1/notifications/devices "$APNS_BODY" "$TB")"; check "APNs token registered" 200 "$code"
code="$(request PUT /api/v1/notifications/devices "$DEAD_BODY" "$TB")"
check "an unregistered-at-provider token is accepted for now" 200 "$code"
code="$(request PUT /api/v1/notifications/devices "$BAD_BODY" "$TB")"; check "a malformed token is refused" 400 "$code"
request GET /api/v1/notifications/devices '' "$TB" >/dev/null
check "three devices listed" 3 "$(python3 -c "import json,sys;print(len(json.load(sys.stdin)))" <<<"$(body)")"
if grep -q "$FCM_TOKEN" "$BODY_FILE"; then bad "device list leaks the raw token"; else ok "device list does not echo tokens"; fi
code="$(request POST /api/v1/notifications/devices/unregister "$FCM_UNREGISTER" "$TA")"
check "another account cannot unregister it" 404 "$code"

# Waits until no delivery row for this recipient and category is still PENDING (up to 30 s), instead of a
# fixed sleep. The worker runs on a timer and behind whatever else is queued, so a fixed wait passes on an
# idle machine and fails on a busy one without the product having changed.
settle() {
  local recipient="$1" category="$2" minimum="${3:-1}" i state
  for i in $(seq 1 60); do
    # One statement, so the count and the pending check see the same snapshot. Two separate reads could
    # straddle the moment new rows are inserted and report "enough rows, none pending" for rows that were
    # never looked at.
    state="$(nexora_psql_raw -tAq -c "SELECT count(*) >= $minimum AND count(*) FILTER (WHERE d.status='PENDING') = 0 FROM notifications_delivery d JOIN notifications_notification n ON n.id=d.notification_id WHERE d.recipient_id='$recipient' AND n.category='$category'" | tr -d '[:space:]')"
    [[ "$state" == "t" ]] && return 0
    sleep 0.5
  done
  return 1
}


echo
echo "a friend request is pushed and emailed"
curl --noproxy '*' -fsS -m 3 -X DELETE "$MOCK/requests" >/dev/null || exit 1
nexora_clear_rate_limits
check "friend request sent" 201 "$(request POST "/api/v1/graph/friend-requests/$B_ID" '' "$TA")"
sent=""
for _ in $(seq 1 30); do
  curl --noproxy '*' -fsS -m 3 "$MOCK/requests" > "$MOCK_FILE" || exit 1
  if python3 -c "
import json,sys
r=json.load(open(sys.argv[1]))
fcm=[x for x in r if x['path'].startswith('/v1/projects/') and '$FCM_TOKEN' in x['body']]
apns=[x for x in r if x['path']=='/3/device/$APNS_TOKEN']
sys.exit(0 if fcm and apns else 1)" "$MOCK_FILE"; then sent=yes; break; fi
  sleep 1
done
[[ -n "$sent" ]] && ok "push reached both FCM and APNs" || bad "push was not sent to both providers"
python3 - "$MOCK_FILE" <<PY && ok "push copy names the sender and carries only ids" || bad "push payload wrong"
import json,sys
r=json.load(open(sys.argv[1]))
fcm=[x for x in r if '$FCM_TOKEN' in x['body']][0]
msg=json.loads(fcm['body'])['message']
assert 'Asha Sender sent you a friend request' in msg['notification']['body']
assert msg['data']['category']=='FRIEND_REQUEST' and msg['data']['path']=='/requests'
assert fcm['authorization']=='Bearer mock-access-token'
apns=[x for x in r if x['path'].startswith('/3/device/')][0]
assert apns['topic']=='com.nexora.app' and apns['authorization'].startswith('bearer ')
PY

settle "$B_ID" FRIEND_REQUEST 2 || bad "friend-request delivery did not settle"
TEXT="$(delivery_mail_text "$B_EMAIL" 2>/dev/null)"
grep -q "Asha Sender sent you a friend request" <<<"$TEXT" && ok "friend-request email delivered" \
  || bad "no friend-request email in Mailpit"

dead="$(nexora_psql_raw -tAq -c "SELECT disabled_at IS NOT NULL FROM notifications_device_token WHERE token='$DEAD_TOKEN'" | tr -d '[:space:]')"
check "a token the provider rejected is disabled" t "$dead"
status="$(nexora_psql_raw -tAq -c "SELECT string_agg(channel||':'||status, ',' ORDER BY channel) FROM notifications_delivery d JOIN notifications_notification n ON n.id=d.notification_id WHERE d.recipient_id='$B_ID' AND n.category='FRIEND_REQUEST'" | tr -d '[:space:]')"
check "delivery rows record what happened" "EMAIL:SENT,PUSH:SENT" "$status"



echo
echo "a follow is pushed but not emailed"
curl --noproxy '*' -fsS -m 3 -X DELETE "$MOCK/requests" >/dev/null || exit 1
check "A follows B" 200 "$(request POST "/api/v1/graph/follows/$B_ID" '' "$TA")"
settle "$B_ID" FOLLOW 2 || bad "follow delivery did not settle"
status="$(nexora_psql_raw -tAq -c "SELECT string_agg(channel||':'||status||':'||coalesce(error_code,''), ',' ORDER BY channel) FROM notifications_delivery d JOIN notifications_notification n ON n.id=d.notification_id WHERE d.recipient_id='$B_ID' AND n.category='FOLLOW'" | tr -d '[:space:]')"
check "email suppressed by default for follows, push sent" "EMAIL:SUPPRESSED:PREFERENCE,PUSH:SENT:" "$status"

echo
echo "turning push off is honoured"
C_EMAIL="deliver_c_${SUFFIX}@nexora.test"
TC="$(register "dlc${SUFFIX:0:14}" "$C_EMAIL" "Chitra Third")" || exit 1
check "B turns push off for new followers" 200 \
  "$(request PATCH /api/v1/users/me/notification-preferences '{"categories":{"FOLLOW":["IN_APP"]}}' "$TB")"
check "C follows B" 200 "$(request POST "/api/v1/graph/follows/$B_ID" '' "$TC")"
settle "$B_ID" FOLLOW 4 || bad "muted follow delivery did not settle"
status="$(nexora_psql_raw -tAq -c "SELECT string_agg(d.channel||':'||d.status||':'||coalesce(d.error_code,''), ',' ORDER BY d.channel) FROM notifications_delivery d JOIN notifications_notification n ON n.id=d.notification_id WHERE d.recipient_id='$B_ID' AND n.category='FOLLOW' AND n.actor_id=(SELECT id FROM identity_user WHERE handle='dlc${SUFFIX:0:14}')" | tr -d '[:space:]')"
check "push suppressed by the preference" "EMAIL:SUPPRESSED:PREFERENCE,PUSH:SUPPRESSED:PREFERENCE" "$status"
request GET /api/v1/users/me/notification-preferences '' "$TB" >/dev/null
check "preferences report push available" True "$(python3 -c "import json,sys;print(json.load(sys.stdin)['pushAvailable'])" <<<"$(body)")"
check "preferences report email available" True "$(python3 -c "import json,sys;print(json.load(sys.stdin)['emailAvailable'])" <<<"$(body)")"

code="$(request POST /api/v1/notifications/devices/unregister "$FCM_UNREGISTER" "$TB")"
check "B unregisters the FCM token" 204 "$code"

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
