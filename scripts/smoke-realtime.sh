#!/usr/bin/env bash
# End-to-end proof that the WebSocket gateway works and is gated.
#
# Assertions chosen to catch the failures that look like successes
# ----------------------------------------------------------------
#   - the gateway serves /ws AND NOTHING ELSE. It depends on nexora-api, so every
#     controller is on its classpath; the first version of this suite found three API
#     routes answering on the gateway's port because a controller lived in the
#     com.nexora.platform package, which the shared kernel's own component scan picks up
#     in every process. A suite that only tested frames would never have noticed;
#
#   - a NON-MEMBER CANNOT SUBSCRIBE to a conversation channel. This is the roadmap's
#     stated exit criterion, and it is the one failure that is invisible from the
#     outside: a subscription is not a request, so a wrongly-granted one appears in no
#     access log;
#
#   - a socket that never authenticates IS CLOSED. Asserting only that AUTH works would
#     pass with the deadline sweep broken, and an unauthenticated socket costs a
#     connection slot for free;
#
#   - a MESSAGE SENT OVER REST ARRIVES ON THE SOCKET. That is the whole point of the
#     bus, and it is the half a frames-only test cannot reach: it proves the api pod's
#     outbox handler, Redis pub/sub, and the gateway's per-subscriber re-read all line
#     up. It is asserted with the sender using HTTP and the recipient using a frame,
#     because that is the real topology;
#
#   - MSG_SEND OVER A FRAME IS VISIBLE OVER REST. The other direction of the same
#     claim, and what "there is one write path" means in practice. A gateway that stored
#     frames somewhere of its own would pass every frame assertion;
#
#   - a frame arriving before AUTH is REFUSED, and a bad token is refused. Both close
#     4401 rather than being ignored;
#
#   - the frame-rate limit FIRES. A limit nobody has seen trip is a limit that may not
#     be wired at all;
#
#   - a malformed frame closes 4400 rather than being silently dropped, because a
#     silently dropped frame is how a client comes to believe it is connected and
#     working while doing nothing.
#
# Requires Node (>= 20) for scripts/realtime-client.mjs: nothing else in scripts/ speaks
# WebSocket. See that file for why it is Node and not a new system dependency.
#
# Usage:
#   scripts/smoke-realtime.sh [BASE_URL] [APP_LOG_PATH] [WS_URL]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
WS_BASE="${3:-${NEXORA_WS_URL:-ws://localhost:8081}}"
WS_URL="$WS_BASE/ws"
# The gateway's HTTP surface, derived from the WebSocket URL so there is one place to
# point this suite at a different host.
GATEWAY_HTTP="$(printf '%s' "$WS_BASE" | sed -e 's|^ws://|http://|' -e 's|^wss://|https://|')"

SUFFIX="$(date +%s)"
PASSWORD="realtime-check-${SUFFIX}"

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

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; [[ -n "${2:-}" ]] && printf '        %s\n' "${2:0:300}"; fail=$((fail + 1)); }

json() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

body() { cat /tmp/nexora-realtime-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-realtime-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

register_account() {
  local handle="$1" email="$2"
  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Realtime Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1989-02-19","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  [[ "$code" == "202" ]] || { echo "    register $handle failed: $code $(body)" >&2; return 1; }
  sleep 1
  local otp
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "    no verification code for $handle" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "    verify $handle failed: $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

# ---------------------------------------------------------------- the ws driver
#
# Runs a program through scripts/realtime-client.mjs and leaves the JSON result in
# /tmp/nexora-realtime-ws.json. Returns the driver's exit code, so a caller can assert
# on "every step succeeded" as well as on individual frames.
#
# Every reader below looks at $WS_RESULT, which defaults to one file and is overridden for
# the two-socket tests — those need a second program running concurrently, and a single
# fixed path would have them overwrite each other's results.
WS_RESULT="/tmp/nexora-realtime-ws.json"

ws() {
  local program="$1"
  printf '%s' "$program" | node "$REPO_ROOT/scripts/realtime-client.mjs" \
    >"$WS_RESULT" 2>"${WS_RESULT%.json}.err"
  return $?
}

wsresult() { cat "$WS_RESULT" 2>/dev/null; }

# The close code the server sent, or empty.
ws_close_code() {
  python3 -c "import json,sys
try: d = json.load(open(sys.argv[1]))
except Exception: sys.exit(0)
c = d.get('close') or {}
print(c.get('code',''))" "$WS_RESULT"
}

# "yes" when a frame of type <t> was received; optionally requiring a field to equal a value.
ws_has_frame() {
  python3 -c "import json,sys
try: d = json.load(open(sys.argv[1]))
except Exception: print('no'); sys.exit(0)
want = sys.argv[2]
field = sys.argv[3] if len(sys.argv) > 3 else None
value = sys.argv[4] if len(sys.argv) > 4 else None
for f in d.get('frames') or []:
    if f.get('t') != want: continue
    if field is None: print('yes'); sys.exit(0)
    # Looks in the frame and in its d payload, because the envelope puts some fields in
    # each and a caller should not have to know which.
    holder = f.get('d') if isinstance(f.get('d'), dict) and field in (f.get('d') or {}) else f
    if str(holder.get(field)) == value: print('yes'); sys.exit(0)
print('no')" "$WS_RESULT" "$@"
}

# The ERROR frame's code, or empty.
ws_error_code() {
  python3 -c "import json,sys
try: d = json.load(open(sys.argv[1]))
except Exception: sys.exit(0)
for f in d.get('frames') or []:
    if f.get('t') == 'ERROR': print(f.get('code','')); sys.exit(0)
print('')" "$WS_RESULT"
}

# How many frames of a type arrived.
ws_count() {
  python3 -c "import json,sys
try: d = json.load(open(sys.argv[1]))
except Exception: print(0); sys.exit(0)
print(sum(1 for f in (d.get('frames') or []) if f.get('t') == sys.argv[2]))" "$WS_RESULT" "$1"
}

echo "Nexora realtime smoke test"
echo "  api      : $BASE"
echo "  gateway  : $GATEWAY_HTTP  (ws: $WS_URL)"
echo "  app log  : $APP_LOG"
echo

# --- preconditions ---------------------------------------------------------

echo "preconditions"

if ! command -v node >/dev/null 2>&1; then
  bad "node is not installed; this suite needs it to speak WebSocket"
  printf 'passed: %d   failed: %d\n' "$pass" "$fail"
  exit 1
fi
ok "node $(node --version) is available"

GATEWAY_HEALTH="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$GATEWAY_HTTP/actuator/health")"
check "the gateway is up" 200 "$GATEWAY_HEALTH"
if [[ "$GATEWAY_HEALTH" != "200" ]]; then
  echo
  echo "  The gateway is not running. Start it with scripts/run-realtime.sh." >&2
  printf 'passed: %d   failed: %d\n' "$pass" "$fail"
  exit 1
fi

# --- the surface promise ---------------------------------------------------
#
# nexora-realtime's javadoc says it serves /ws and nothing else. This is where that stops
# being a comment. It is asserted first because it is the assertion that already failed
# once: MetaController used to live in com.nexora.platform, which PlatformConfiguration
# scans unfiltered in every deployable, so three API routes answered here.

echo
echo "the gateway serves /ws and nothing else"

for route in /api/v1/meta/status /api/v1/meta/config /api/v1/openapi.json /api/v1/users/me \
             /api/v1/posts /api/v1/conversations /api/v1/admin/dashboard /swagger-ui/index.html; do
  code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$GATEWAY_HTTP$route")"
  check "  $route is absent" 404 "$code"
done

# And the same routes are genuinely served by the API, so the 404s above mean "not here"
# rather than "the whole application is broken".
code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$BASE/api/v1/meta/status")"
check "  but the API still serves it" 200 "$code"

# --- accounts --------------------------------------------------------------

echo
echo "setup"
HANDLE_A="rt_a_${SUFFIX}"
HANDLE_B="rt_b_${SUFFIX}"
HANDLE_C="rt_c_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "rt_a_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "rt_b_${SUFFIX}@nexora.test")" || exit 1
TOKEN_C="$(register_account "$HANDLE_C" "rt_c_${SUFFIX}@nexora.test")" || exit 1
ok "registered three accounts"

request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null; ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null; ID_B="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_C" >/dev/null; ID_C="$(json userId <<<"$(body)")"
[[ -n "$ID_A" && -n "$ID_B" && -n "$ID_C" ]] || { bad "could not resolve user ids"; exit 1; }
ok "resolved user ids"

# B admits messages from anybody, so the ordinary delivery path is exercised rather than
# the message-request queue. C stays default and is the non-member in the guard test.
nexora_clear_rate_limits
code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.messaging.who_can_message":"EVERYONE"}}' "$TOKEN_B")"
check "B admits messages from everyone" 200 "$code" "$(body)"

code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_B\"}" "$TOKEN_A")"
check "A opens a conversation with B" 200 "$code" "$(body)"
CONVERSATION="$(json id <<<"$(body)")"
[[ -n "$CONVERSATION" ]] || { bad "no conversation id"; exit 1; }
CHANNEL="conversation:$CONVERSATION"
ok "conversation $CONVERSATION"

# --- the handshake ---------------------------------------------------------

echo
echo "handshake"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000}
]}
JSON
)"
check "AUTH with a live token yields READY" 0 "$?" "$(wsresult)"
check "  READY carries serverTime" yes "$(ws_has_frame READY serverTime "$(python3 -c "
import json
d=json.load(open('/tmp/nexora-realtime-ws.json'))
print(next((f.get('serverTime') for f in d['frames'] if f.get('t')=='READY'), ''))")")"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"not-a-token"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "a bad token closes 4401" 4401 "$(ws_close_code)" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "a frame before AUTH closes 4401" 4401 "$(ws_close_code)" "$(wsresult)"

# The auth deadline. Sends nothing at all and waits for the sweep. The deadline is 5s and
# the sweep runs every second, so 12s is a generous ceiling that still fails fast if the
# sweep is not running.
ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"awaitClose":true,"timeoutMs":12000}
]}
JSON
)" >/dev/null
check "a socket that never authenticates is closed 4401" 4401 "$(ws_close_code)" "$(wsresult)"
check "  and is told why" UNAUTHENTICATED "$(ws_error_code)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":"this is not json"},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "a malformed frame closes 4400" 4400 "$(ws_close_code)" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"NOPE"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "an unknown frame type closes 4400" 4400 "$(ws_close_code)" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"PING"}},
  {"await":"PONG","timeoutMs":5000}
]}
JSON
)"
check "PING is answered with PONG" 0 "$?" "$(wsresult)"

# --- subscription authorisation -------------------------------------------
#
# The exit criterion from docs/ROADMAP.md, and the assertion that matters most in this
# file: a subscription is not a request, so a wrongly-granted one leaves no trace.

echo
echo "subscription authorisation"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000}
]}
JSON
)"
check "a member may subscribe to the conversation" 0 "$?" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_C"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "a NON-MEMBER may not, and is closed 4403" 4403 "$(ws_close_code)" "$(wsresult)"
check "  and receives no SUBBED" 0 "$(ws_count SUBBED)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"user:$ID_B"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "another account's notification channel is refused" 4403 "$(ws_close_code)" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"user:$ID_A"}},
  {"await":"SUBBED","timeoutMs":5000}
]}
JSON
)"
check "one's own notification channel is permitted" 0 "$?" "$(wsresult)"

# A community channel whose id is not a community this account belongs to is refused.
# Using a conversation id here is deliberate: a well-formed UUID that is not a community
# the caller is in must close 4403, the same as a community that does not exist.
ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"community:$CONVERSATION"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "a community channel is refused for a non-member" 4403 "$(ws_close_code)" "$(wsresult)"

# Membership is the grant. A creates a community, A may subscribe, B may not.
nexora_clear_rate_limits
code="$(request POST /api/v1/communities "$(cat <<JSON
{"slug":"rt-${SUFFIX}","name":"Realtime ${SUFFIX}",
 "description":"Realtime membership check.","visibility":"PUBLIC",
 "category":"general","approvalRequired":false,"memberInviteEnabled":true}
JSON
)" "$TOKEN_A")"
check "A creates a community for the subscription check" 201 "$code" "$(body)"
COMMUNITY="$(json id <<<"$(body)")"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"community:$COMMUNITY"}},
  {"await":"SUBBED","timeoutMs":5000}
]}
JSON
)"
check "a community member may subscribe" 0 "$?" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_B"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"community:$COMMUNITY"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "a non-member cannot subscribe to that community" 4403 "$(ws_close_code)" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"nonsense"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" >/dev/null
check "an unparseable channel closes 4400" 4400 "$(ws_close_code)" "$(wsresult)"

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000},
  {"send":{"t":"UNSUB","ch":"$CHANNEL"}},
  {"await":"UNSUBBED","timeoutMs":5000}
]}
JSON
)"
check "UNSUB is confirmed" 0 "$?" "$(wsresult)"

# --- the write path -------------------------------------------------------

echo
echo "sending over a frame"

CLIENT_ID="frame-${SUFFIX}"
ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000},
  {"send":{"t":"MSG_SEND","ch":"$CHANNEL","clientId":"$CLIENT_ID","body":"sent over a frame"}},
  {"await":"MSG","timeoutMs":8000}
]}
JSON
)"
check "MSG_SEND is echoed back as MSG" 0 "$?" "$(wsresult)"
check "  the echo carries the clientId" yes "$(ws_has_frame MSG clientId "$CLIENT_ID")"

# The claim that matters: one write path. If the gateway stored the message anywhere of
# its own, this read would come back empty while every frame assertion above passed.
request GET "/api/v1/conversations/$CONVERSATION/messages" "" "$TOKEN_B" >/dev/null
FRAME_VISIBLE="$(python3 -c "
import json
page = json.load(open('/tmp/nexora-realtime-body.json'))
print('yes' if any(m.get('body') == 'sent over a frame' for m in page) else 'no')" 2>/dev/null)"
check "  and the message is visible over REST to the other member" yes "$FRAME_VISIBLE" "$(body)"

# A non-member cannot send into the conversation over a frame either. Refused with an
# ERROR rather than a close: it is a domain refusal, and closing would make one bad send
# look like a network failure.
ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_C"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"MSG_SEND","ch":"$CHANNEL","clientId":"nope","body":"let me in"}},
  {"await":"ERROR","timeoutMs":5000}
]}
JSON
)"
check "a non-member's MSG_SEND is refused" 0 "$?" "$(wsresult)"
check "  as CONVERSATION_NOT_FOUND, never FORBIDDEN" CONVERSATION_NOT_FOUND "$(ws_error_code)"

# --- fan-out across processes ---------------------------------------------
#
# The sender uses HTTP against the api and the recipient a frame against the gateway,
# which is the real topology: two processes, joined by Redis pub/sub and the outbox.

echo
echo "fan-out from a REST send to a socket"

REST_BODY="sent over rest ${SUFFIX}"
(
  # Sent after a short delay so the socket below is subscribed first. Backgrounded rather
  # than sent beforehand because a message published before anybody subscribes is legitimately
  # lost — pub/sub has no backlog — and asserting on it would be asserting the wrong thing.
  sleep 2
  request POST "/api/v1/conversations/$CONVERSATION/messages" \
    "{\"body\":\"$REST_BODY\",\"clientId\":\"rest-${SUFFIX}\"}" "$TOKEN_A" >/dev/null
) &
SENDER_PID=$!

# `where` on the await, not just the frame type. The channel legitimately carries more than
# one message in this window: the frame sent earlier had its outbox row written by the
# gateway process and drained by the api up to a second later, so "the next MSG" and "the
# MSG I am waiting for" arrive in a nondeterministic order. Without the predicate this
# assertion passed or failed depending on which won, which is how a suite starts being
# ignored.
ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_B"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000},
  {"await":"MSG","where":{"body":"$REST_BODY"},"timeoutMs":20000}
]}
JSON
)"
FANOUT=$?
wait "$SENDER_PID" 2>/dev/null
check "a REST send arrives on the subscribed socket" 0 "$FANOUT" "$(wsresult)"
check "  with the body, re-read for that viewer" yes \
  "$(ws_has_frame MSG body "$REST_BODY")" "$(wsresult)"

# --- typing and receipts --------------------------------------------------

echo
echo "typing and read receipts"

# Two sockets, because TYPING is bidirectional and the half that matters is the half a
# single socket cannot see. B listens; A types. Asserting on the Redis key instead would
# prove the service was called and prove nothing about the fan-out — and an assertion that
# quietly skips when redis-cli is missing is worse than none, because it reports "ok".
(
  WS_RESULT="/tmp/nexora-realtime-ws-b.json" ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_B"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000},
  {"await":"TYPING","timeoutMs":15000}
]}
JSON
)"
  echo "$?" >/tmp/nexora-realtime-typing-b.exit
) &
TYPING_LISTENER=$!
sleep 2

ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000},
  {"send":{"t":"TYPING","ch":"$CHANNEL"}},
  {"sleep":2500}
]}
JSON
)"
check "TYPING is accepted" 0 "$?" "$(wsresult)"
# The author is not told they are typing. Asserted because echoing it back is the easy
# mistake and it makes a client render its own indicator.
check "  and is not echoed to its author" 0 "$(ws_count TYPING)"

wait "$TYPING_LISTENER" 2>/dev/null
TYPING_SEEN="$(cat /tmp/nexora-realtime-typing-b.exit 2>/dev/null || echo 1)"
check "  and reaches the other member's socket" 0 "$TYPING_SEEN" \
  "$(cat /tmp/nexora-realtime-ws-b.json 2>/dev/null)"
check "    naming who is typing" yes \
  "$(WS_RESULT=/tmp/nexora-realtime-ws-b.json ws_has_frame TYPING userId "$ID_A")"

request GET "/api/v1/conversations/$CONVERSATION/messages" "" "$TOKEN_B" >/dev/null
LAST_MESSAGE="$(python3 -c "
import json
page = json.load(open('/tmp/nexora-realtime-body.json'))
print(page[0]['id'] if page else '')" 2>/dev/null)"

if [[ -n "$LAST_MESSAGE" ]]; then
  # A listens for the receipt while B marks read. Two sockets again, for the same reason:
  # the sender learning that their message was read is the entire point of a receipt, and a
  # single socket cannot observe it.
  (
    WS_RESULT="/tmp/nexora-realtime-ws-a.json" ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000},
  {"await":"RECEIPT","timeoutMs":15000}
]}
JSON
)"
    echo "$?" >/tmp/nexora-realtime-receipt-a.exit
  ) &
  RECEIPT_LISTENER=$!
  sleep 2

  ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_B"}},
  {"await":"READY","timeoutMs":5000},
  {"send":{"t":"SUB","ch":"$CHANNEL"}},
  {"await":"SUBBED","timeoutMs":5000},
  {"send":{"t":"READ","ch":"$CHANNEL","messageId":"$LAST_MESSAGE"}},
  {"sleep":2500}
]}
JSON
)"
  check "READ is accepted over a frame" 0 "$?" "$(wsresult)"
  check "  and produces no ERROR" 0 "$(ws_count ERROR)"

  wait "$RECEIPT_LISTENER" 2>/dev/null
  RECEIPT_SEEN="$(cat /tmp/nexora-realtime-receipt-a.exit 2>/dev/null || echo 1)"
  check "  and a RECEIPT reaches the sender's socket" 0 "$RECEIPT_SEEN" \
    "$(cat /tmp/nexora-realtime-ws-a.json 2>/dev/null)"
  check "    naming the message" yes \
    "$(WS_RESULT=/tmp/nexora-realtime-ws-a.json ws_has_frame RECEIPT messageId "$LAST_MESSAGE")"
  check "    and the state" yes \
    "$(WS_RESULT=/tmp/nexora-realtime-ws-a.json ws_has_frame RECEIPT state READ)"

  # The receipt is visible through the ordinary REST read, which is the proof it was
  # actually written rather than only announced.
  request GET "/api/v1/conversations/$CONVERSATION/messages" "" "$TOKEN_A" >/dev/null
  READ_BY="$(python3 -c "
import json
page = json.load(open('/tmp/nexora-realtime-body.json'))
print('yes' if any(m.get('readBy') for m in page) else 'no')" 2>/dev/null)"
  check "  and the receipt is visible to the sender over REST" yes "$READ_BY" "$(body)"
else
  bad "could not resolve a message id to mark read"
fi

# --- limits ---------------------------------------------------------------

echo
echo "limits"

# Twenty frames a second. Sends thirty PINGs with no pause; the budget must refuse before
# the thirtieth. A limit nobody has watched trip is a limit that may not be wired.
BURST="$(python3 -c "
import json
steps = [{'send': {'t': 'AUTH', 'token': '$TOKEN_A'}}, {'await': 'READY', 'timeoutMs': 5000}]
steps += [{'send': {'t': 'PING'}} for _ in range(40)]
steps += [{'awaitClose': True, 'timeoutMs': 8000}]
print(json.dumps({'url': '$WS_URL', 'steps': steps}))")"
ws "$BURST" >/dev/null
check "forty frames in a burst trips the rate limit" 4429 "$(ws_close_code)" "$(wsresult)"
check "  and the client is told which limit" RATE_LIMITED "$(ws_error_code)"

# A frame larger than the cap. 40 KiB against a 32 KiB limit.
OVERSIZE="$(python3 -c "
import json
steps = [{'send': {'t': 'AUTH', 'token': '$TOKEN_A'}}, {'await': 'READY', 'timeoutMs': 5000},
         {'send': {'t': 'MSG_SEND', 'ch': '$CHANNEL', 'clientId': 'big', 'body': 'x' * 40960}},
         {'awaitClose': True, 'timeoutMs': 8000}]
print(json.dumps({'url': '$WS_URL', 'steps': steps}))")"
ws "$OVERSIZE" >/dev/null
OVERSIZE_CLOSE="$(ws_close_code)"
# Either the application's 4400 or the container's own 1009 — both are correct refusals,
# and which one fires depends on whether the frame exceeded the container buffer first.
if [[ "$OVERSIZE_CLOSE" == "4400" || "$OVERSIZE_CLOSE" == "1009" ]]; then
  ok "an oversized frame is refused (close $OVERSIZE_CLOSE)"
else
  bad "an oversized frame was not refused" "close=$OVERSIZE_CLOSE $(wsresult)"
fi

# The per-account connection cap is five. A sixth must be refused. Run as one Node
# program per socket, held open by a sleep, so all six exist at the same moment.
CAP_PIDS=()
for i in 1 2 3 4 5; do
  ws "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"await":"READY","timeoutMs":5000},
  {"sleep":6000}
]}
JSON
)" >/dev/null 2>&1 &
  CAP_PIDS+=("$!")
done
sleep 3

printf '%s' "$(cat <<JSON
{"url":"$WS_URL","steps":[
  {"send":{"t":"AUTH","token":"$TOKEN_A"}},
  {"awaitClose":true,"timeoutMs":8000}
]}
JSON
)" | node "$REPO_ROOT/scripts/realtime-client.mjs" >/tmp/nexora-realtime-ws.json 2>/dev/null
CAP_CLOSE="$(ws_close_code)"
CAP_ERROR="$(ws_error_code)"
for capped in "${CAP_PIDS[@]}"; do wait "$capped" 2>/dev/null; done

check "a sixth connection for one account is refused" 4429 "$CAP_CLOSE" "$(wsresult)"
check "  and says so" TOO_MANY_CONNECTIONS "$CAP_ERROR"

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
