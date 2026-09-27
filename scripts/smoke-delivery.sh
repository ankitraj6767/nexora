#!/usr/bin/env bash
# Push and email delivery, end to end, against local stand-ins for every provider.
#
# Needs the API started by scripts/run-api-providers.sh (SMTP into Mailpit, FCM and APNs pointed at
# scripts/dev/mock-push-provider.py on :18090) and the mock itself running. It refuses to run otherwise rather
# than passing vacuously: a delivery suite against an API with no push provider asserts nothing.
#
# Usage: scripts/smoke-delivery.sh [BASE_URL] [APP_LOG]
set -uo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
MOCK="${NEXORA_MOCK_PUSH_URL:-http://127.0.0.1:18090}"
MAILPIT="${NEXORA_MAILPIT_URL:-http://localhost:8025}"
SUFFIX="$(date +%s)$RANDOM"
PASSWORD="delivery-pipeline-${SUFFIX}"
pass=0
fail=0

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); }
check() {
  if [[ "$2" == "$3" ]]; then ok "$(printf '%-58s %s' "$1" "$3")"; else bad "$1 (expected $2, got $3) ${4:-$(body | head -c 300)}"; fi
}
body() { cat /tmp/nexora-delivery-body.json 2>/dev/null; }
json() { python3 -c "
import json,sys
d=json.load(sys.stdin)
for k in sys.argv[1].split('.'):
    d = d[int(k)] if isinstance(d, list) else (d or {}).get(k)
print('' if d is None else d)" "$1" 2>/dev/null; }
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-delivery-body.json -w '%{http_code}' -X "$method" "$BASE$path"
              -H 'Content-Type: application/json' -H 'X-Nexora-Platform: android'
              -H 'X-Nexora-App-Version: 1.0.0' -H "X-Nexora-Device-Id: smoke-device-$SUFFIX")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

curl -s -m 3 -o /dev/null "$MOCK/requests" || { echo "mock push provider is not running on $MOCK"; exit 1; }
curl -s -m 3 -o /dev/null "$MAILPIT/api/v1/messages" || { echo "Mailpit is not running on $MAILPIT"; exit 1; }

register() {
  local handle="$1" email="$2" name="$3"
  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "{\"handle\":\"$handle\",\"displayName\":\"$name\",\"email\":\"$email\",
    \"password\":\"$PASSWORD\",\"birthDate\":\"1990-02-02\",\"countryCode\":\"IN\",\"locale\":\"en-IN\"}")"
  [[ "$code" == "202" ]] || { echo "register failed $code $(body)" >&2; return 1; }
  local otp; otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "no verification code for $email" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "verify failed $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

echo "Nexora delivery smoke"
echo "accounts"
A_EMAIL="deliver_a_${SUFFIX}@nexora.test"; B_EMAIL="deliver_b_${SUFFIX}@nexora.test"
TA="$(register "dla${SUFFIX:0:14}" "$A_EMAIL" "Asha Sender")" || exit 1
TB="$(register "dlb${SUFFIX:0:14}" "$B_EMAIL" "Bilal Receiver")" || exit 1
request GET /api/v1/users/me '' "$TB" >/dev/null; B_ID="$(json userId <<<"$(body)")"
[[ -n "$B_ID" ]] && ok "two verified accounts" || bad "accounts"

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
if grep -q "$FCM_TOKEN" /tmp/nexora-delivery-body.json; then bad "device list leaks the raw token"; else ok "device list does not echo tokens"; fi
code="$(request POST /api/v1/notifications/devices/unregister "$FCM_UNREGISTER" "$TA")"
check "another account cannot unregister it" 404 "$code"

echo
echo "a friend request is pushed and emailed"
curl -s -X DELETE "$MOCK/requests" >/dev/null
nexora_clear_rate_limits
check "friend request sent" 201 "$(request POST "/api/v1/graph/friend-requests/$B_ID" '' "$TA")"
sent=""
for _ in $(seq 1 30); do
  curl -s "$MOCK/requests" > /tmp/nexora-delivery-mock.json
  if python3 -c "
import json,sys
r=json.load(open('/tmp/nexora-delivery-mock.json'))
fcm=[x for x in r if x['path'].startswith('/v1/projects/') and '$FCM_TOKEN' in x['body']]
apns=[x for x in r if x['path']=='/3/device/$APNS_TOKEN']
sys.exit(0 if fcm and apns else 1)"; then sent=yes; break; fi
  sleep 1
done
[[ -n "$sent" ]] && ok "push reached both FCM and APNs" || bad "push was not sent to both providers"
python3 - <<PY && ok "push copy names the sender and carries only ids" || bad "push payload wrong"
import json
r=json.load(open('/tmp/nexora-delivery-mock.json'))
fcm=[x for x in r if '$FCM_TOKEN' in x['body']][0]
msg=json.loads(fcm['body'])['message']
assert 'Asha Sender sent you a friend request' in msg['notification']['body'], msg
assert msg['data']['category']=='FRIEND_REQUEST' and msg['data']['path']=='/requests', msg
assert fcm['authorization']=='Bearer mock-access-token'
apns=[x for x in r if x['path'].startswith('/3/device/')][0]
assert apns['topic']=='com.nexora.app' and apns['authorization'].startswith('bearer ')
PY

TEXT="$(nexora_mailpit_text "$B_EMAIL" 2>/dev/null)"
grep -q "Asha Sender sent you a friend request" <<<"$TEXT" && ok "friend-request email delivered" \
  || bad "no friend-request email in Mailpit"

sleep 2
dead="$(nexora_psql_raw -tAq -c "SELECT disabled_at IS NOT NULL FROM notifications_device_token WHERE token='$DEAD_TOKEN'" | tr -d '[:space:]')"
check "a token the provider rejected is disabled" t "$dead"
status="$(nexora_psql_raw -tAq -c "SELECT string_agg(channel||':'||status, ',' ORDER BY channel) FROM notifications_delivery d JOIN notifications_notification n ON n.id=d.notification_id WHERE d.recipient_id='$B_ID' AND n.category='FRIEND_REQUEST'" | tr -d '[:space:]')"
check "delivery rows record what happened" "EMAIL:SENT,PUSH:SENT" "$status"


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
}

echo
echo "a follow is pushed but not emailed"
curl -s -X DELETE "$MOCK/requests" >/dev/null
check "A follows B" 200 "$(request POST "/api/v1/graph/follows/$B_ID" '' "$TA")"
settle "$B_ID" FOLLOW 2
status="$(nexora_psql_raw -tAq -c "SELECT string_agg(channel||':'||status||':'||coalesce(error_code,''), ',' ORDER BY channel) FROM notifications_delivery d JOIN notifications_notification n ON n.id=d.notification_id WHERE d.recipient_id='$B_ID' AND n.category='FOLLOW'" | tr -d '[:space:]')"
check "email suppressed by default for follows, push sent" "EMAIL:SUPPRESSED:PREFERENCE,PUSH:SENT:" "$status"

echo
echo "turning push off is honoured"
C_EMAIL="deliver_c_${SUFFIX}@nexora.test"
TC="$(register "dlc${SUFFIX:0:14}" "$C_EMAIL" "Chitra Third")" || exit 1
check "B turns push off for new followers" 200 \
  "$(request PATCH /api/v1/users/me/notification-preferences '{"categories":{"FOLLOW":["IN_APP"]}}' "$TB")"
check "C follows B" 200 "$(request POST "/api/v1/graph/follows/$B_ID" '' "$TC")"
settle "$B_ID" FOLLOW 4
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
