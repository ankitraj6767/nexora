#!/usr/bin/env bash
# End-to-end proof that friend requests work, and that the FRIENDS audience they
# unlock is actually enforced.
#
# This suite exists because until the friend-request write path was built, the
# FRIENDS audience and every FRIENDS-level privacy setting were unreachable: the
# evaluator handled them correctly against a graph that could never contain a
# friendship. So the assertions here are not only about requests. They walk a
# FRIENDS post and a CLOSE_FRIENDS post from invisible, through a friendship, and
# back to invisible after an unfriend.
#
# Assertions chosen to catch the failures that look like successes:
#   - a decline and a settings refusal return the SAME code, so declining stays
#     unobservable to the requester;
#   - a cancel does NOT start a cooldown, while a decline does;
#   - sending to someone who already asked you completes the friendship instead
#     of creating a mirrored second request;
#   - accepting a request addressed to somebody else is 404, not 403;
#   - unfriending drops close-friend grants, so a CLOSE_FRIENDS post stops
#     resolving rather than outliving the friendship it depended on;
#   - a friends list hidden by settings is a 403, never an empty array.
#
# Usage:
#   scripts/smoke-friends.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot20.log}"
SUFFIX="$(date +%s)"
PASSWORD="friend-request-check-${SUFFIX}"

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-56s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-56s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "${body:0:280}"
    fail=$((fail + 1))
  fi
}

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); }

json() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

body() { cat /tmp/nexora-friends-body.json 2>/dev/null; }

# Number of elements in a JSON array response.
count() {
  python3 -c "
import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print(-1)" <<<"$(body)"
}

# Whether a JSON array of objects contains one whose key equals a value.
contains() {
  python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print('yes' if any(str(o.get(sys.argv[1])) == sys.argv[2] for o in d) else 'no')
except Exception: print('error')" "$1" "$2" <<<"$(body)"
}

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 15 -o /tmp/nexora-friends-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

# Rate-limit buckets are cleared through scripts/lib/nexora-lib.sh, which resolves
# Redis over the network when a client is available and falls back to docker exec.
# That indirection is what lets this suite run in CI, where the service container
# has a generated name.
clear_rate_limits() { nexora_clear_rate_limits; }

register_account() {
  local handle="$1" email="$2"
  clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Friend Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1989-02-19","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  [[ "$code" == "202" ]] || { echo "    register $handle failed: $code $(body)" >&2; return 1; }
  sleep 1
  local otp
  # Address-scoped, so a mail sent to another account cannot be picked up here. See
  # nexora_mail_variable in scripts/lib/nexora-lib.sh for why a grep is not enough.
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "    no code for $handle" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "    verify $handle failed: $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

echo "Nexora friend request smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts --------------------------------------------------------------
# A and B become friends. C stays a stranger, and is the control for every
# "does this leak to someone outside the friendship" assertion. D and E test
# the reciprocal-send path in isolation.

echo "setup"
HANDLE_A="frienda_${SUFFIX}"
HANDLE_B="friendb_${SUFFIX}"
HANDLE_C="friendc_${SUFFIX}"
HANDLE_D="friendd_${SUFFIX}"
HANDLE_E="friende_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "frienda_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "friendb_${SUFFIX}@nexora.test")" || exit 1
TOKEN_C="$(register_account "$HANDLE_C" "friendc_${SUFFIX}@nexora.test")" || exit 1
TOKEN_D="$(register_account "$HANDLE_D" "friendd_${SUFFIX}@nexora.test")" || exit 1
TOKEN_E="$(register_account "$HANDLE_E" "friende_${SUFFIX}@nexora.test")" || exit 1
ok "registered five accounts"

request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null; ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null; ID_B="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_C" >/dev/null; ID_C="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_D" >/dev/null; ID_D="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_E" >/dev/null; ID_E="$(json userId <<<"$(body)")"
[[ -n "$ID_A" && -n "$ID_B" && -n "$ID_C" ]] \
  && ok "resolved account ids" || { bad "could not resolve account ids"; exit 1; }
clear_rate_limits

# --- a FRIENDS post is invisible before the friendship ---------------------
# Asserted first, deliberately. If this passed only after the friendship existed
# we would not know whether the gate works or the post was always visible.

echo
echo "a FRIENDS post before any friendship"
code="$(request POST /api/v1/posts \
    "{\"body\":\"Friends only. ${SUFFIX}\",\"audience\":\"FRIENDS\"}" "$TOKEN_A")"
check "A creates a FRIENDS post" 201 "$code" "$(body)"
FRIENDS_POST="$(json id <<<"$(body)")"

code="$(request GET "/api/v1/posts/$FRIENDS_POST" "" "$TOKEN_B")"
check "B cannot see it yet" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is POST_NOT_FOUND, not FORBIDDEN" POST_NOT_FOUND "$err" "$(body)"
code="$(request GET "/api/v1/posts/$FRIENDS_POST" "" "$TOKEN_A")"
check "A can see its own post" 200 "$code" "$(body)"

# --- validation ------------------------------------------------------------

echo
echo "validation"
code="$(request POST "/api/v1/graph/friend-requests/$ID_A" "" "$TOKEN_A")"
check "sending to yourself is 400" 400 "$code" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$(uuidgen | tr 'A-Z' 'a-z')" "" "$TOKEN_A")"
check "sending to an unknown account is 404" 404 "$code" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "")"
check "sending without a token is 401" 401 "$code" "$(body)"

long_note="$(python3 -c "print('z' * 301)")"
code="$(request POST "/api/v1/graph/friend-requests/$ID_B" \
    "{\"message\":\"$long_note\"}" "$TOKEN_A")"
check "an over-length note is 400" 400 "$code" "$(body)"

# --- send ------------------------------------------------------------------

echo
echo "sending a request"
code="$(request POST "/api/v1/graph/friend-requests/$ID_B" \
    '{"message":"Hello, we met at the conference."}' "$TOKEN_A")"
check "A sends B a request" 201 "$code" "$(body)"
REQUEST_ID="$(json requestId <<<"$(body)")"
state="$(json state <<<"$(body)")"
check "  state is PENDING" PENDING "$state" "$(body)"
[[ -n "$REQUEST_ID" ]] && ok "  returned a request id" || bad "  no request id returned"

code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_A")"
check "sending again is 409" 409 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is REQUEST_ALREADY_PENDING" REQUEST_ALREADY_PENDING "$err" "$(body)"

echo
echo "the request appears on both sides"
code="$(request GET /api/v1/graph/friend-requests/outgoing "" "$TOKEN_A")"
check "A's outgoing list" 200 "$code" "$(body)"
check "  contains the request" yes "$(contains requestId "$REQUEST_ID")" ""
check "  and names B as the other party" yes "$(contains userId "$ID_B")" ""

code="$(request GET /api/v1/graph/friend-requests/incoming "" "$TOKEN_B")"
check "B's incoming list" 200 "$code" "$(body)"
check "  contains the request" yes "$(contains requestId "$REQUEST_ID")" ""
check "  and names A as the other party" yes "$(contains userId "$ID_A")" ""
note="$(python3 -c "
import json,sys
try: print(json.load(sys.stdin)[0].get('message') or '')
except Exception: print('error')" <<<"$(body)")"
check "  carries the note A wrote" "Hello, we met at the conference." "$note" ""

code="$(request GET /api/v1/graph/friend-requests/incoming/count "" "$TOKEN_B")"
check "B's incoming count" 200 "$code" "$(body)"
n="$(json count <<<"$(body)")"
check "  is 1" 1 "$n" "$(body)"

code="$(request GET /api/v1/graph/friend-requests/incoming "" "$TOKEN_C")"
check "C sees nothing in its own tray" 200 "$code" "$(body)"
check "  which is empty" 0 "$(count)" ""

# --- who may decide --------------------------------------------------------

echo
echo "only the addressee may decide"
code="$(request POST "/api/v1/graph/friend-requests/$REQUEST_ID/accept" "" "$TOKEN_C")"
check "a third party accepting is 404" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is FRIEND_REQUEST_NOT_FOUND, not FORBIDDEN" \
      FRIEND_REQUEST_NOT_FOUND "$err" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$REQUEST_ID/accept" "" "$TOKEN_A")"
check "the requester accepting its own request is 404" 404 "$code" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$REQUEST_ID/decline" "" "$TOKEN_C")"
check "a third party declining is 404" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/graph/friend-requests/$REQUEST_ID" "" "$TOKEN_B")"
check "the addressee cancelling is 404" 404 "$code" "$(body)"

# --- accept ----------------------------------------------------------------

echo
echo "accepting"
code="$(request POST "/api/v1/graph/friend-requests/$REQUEST_ID/accept" "" "$TOKEN_B")"
check "B accepts" 204 "$code" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$REQUEST_ID/accept" "" "$TOKEN_B")"
check "accepting twice is 404, not a second friendship" 404 "$code" "$(body)"

code="$(request GET "/api/v1/graph/relationship/$ID_A" "" "$TOKEN_B")"
check "B's relationship to A" 200 "$code" "$(body)"
friends="$(json friends <<<"$(body)")"
check "  friends is true" True "$friends" "$(body)"
following="$(json following <<<"$(body)")"
check "  accepting did NOT create a follow" False "$following" "$(body)"

code="$(request GET "/api/v1/graph/relationship/$ID_B" "" "$TOKEN_A")"
friends="$(json friends <<<"$(body)")"
check "the friendship reads the same from A's side" True "$friends" "$(body)"

code="$(request GET /api/v1/graph/friend-requests/incoming "" "$TOKEN_B")"
check "B's tray is empty again" 0 "$(count)" ""
code="$(request GET /api/v1/graph/friend-requests/outgoing "" "$TOKEN_A")"
check "A's outgoing list is empty again" 0 "$(count)" ""

code="$(request GET "/api/v1/graph/counts/$ID_A" "" "$TOKEN_A")"
n="$(json friends <<<"$(body)")"
check "A's friend count is 1" 1 "$n" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_A")"
check "sending to an existing friend is 409" 409 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is ALREADY_FRIENDS" ALREADY_FRIENDS "$err" "$(body)"

# --- the payoff: the FRIENDS audience now resolves -------------------------

echo
echo "the FRIENDS audience now resolves"
code="$(request GET "/api/v1/posts/$FRIENDS_POST" "" "$TOKEN_B")"
check "B can now see A's FRIENDS post" 200 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$FRIENDS_POST" "" "$TOKEN_C")"
check "C still cannot" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$FRIENDS_POST")"
check "and neither can an anonymous reader" 404 "$code" "$(body)"

# --- close friends, which required a friendship to exist -------------------

echo
echo "close friends"
code="$(request POST "/api/v1/graph/close-friends/$ID_C" "" "$TOKEN_A")"
check "A cannot add a non-friend as a close friend" 400 "$code" "$(body)"

code="$(request POST "/api/v1/graph/close-friends/$ID_B" "" "$TOKEN_A")"
check "A adds its friend B as a close friend" 204 "$code" "$(body)"

code="$(request POST /api/v1/posts \
    "{\"body\":\"Close friends only. ${SUFFIX}\",\"audience\":\"CLOSE_FRIENDS\"}" "$TOKEN_A")"
check "A creates a CLOSE_FRIENDS post" 201 "$code" "$(body)"
CLOSE_POST="$(json id <<<"$(body)")"

code="$(request GET "/api/v1/posts/$CLOSE_POST" "" "$TOKEN_B")"
check "B, a close friend, can see it" 200 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$CLOSE_POST" "" "$TOKEN_C")"
check "C cannot" 404 "$code" "$(body)"

# --- friends list visibility ----------------------------------------------

echo
echo "friends list visibility"
code="$(request GET "/api/v1/graph/friends/$ID_A" "" "$TOKEN_B")"
check "B, a friend, can read A's friends list" 200 "$code" "$(body)"
check "  which contains B" yes "$(contains userId "$ID_B")" ""

code="$(request GET "/api/v1/graph/friends/$ID_A" "" "$TOKEN_C")"
check "C gets 403, not an empty array" 403 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is FRIENDS_LIST_PRIVATE" FRIENDS_LIST_PRIVATE "$err" "$(body)"

code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.graph.friends_list_visibility":"EVERYONE"}}' "$TOKEN_A")"
check "A opens its friends list to everyone" 200 "$code" "$(body)"
code="$(request GET "/api/v1/graph/friends/$ID_A" "" "$TOKEN_C")"
check "  now C can read it" 200 "$code" "$(body)"
request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.graph.friends_list_visibility":"FRIENDS"}}' "$TOKEN_A" >/dev/null

# --- reciprocal send completes the friendship ------------------------------

echo
echo "a reciprocal send completes the friendship"
code="$(request POST "/api/v1/graph/friend-requests/$ID_E" "" "$TOKEN_D")"
check "D sends E a request" 201 "$code" "$(body)"
D_REQUEST="$(json requestId <<<"$(body)")"

code="$(request POST "/api/v1/graph/friend-requests/$ID_D" "" "$TOKEN_E")"
check "E sends one back" 201 "$code" "$(body)"
state="$(json state <<<"$(body)")"
check "  state is ACCEPTED, not PENDING" ACCEPTED "$state" "$(body)"
returned="$(json requestId <<<"$(body)")"
check "  and it settled D's original request" "$D_REQUEST" "$returned" "$(body)"

code="$(request GET "/api/v1/graph/relationship/$ID_D" "" "$TOKEN_E")"
friends="$(json friends <<<"$(body)")"
check "  D and E are friends" True "$friends" "$(body)"

code="$(request GET /api/v1/graph/friend-requests/incoming "" "$TOKEN_E")"
check "  E's tray is empty, not holding a mirrored request" 0 "$(count)" ""
code="$(request GET /api/v1/graph/friend-requests/incoming "" "$TOKEN_D")"
check "  D's tray is empty too" 0 "$(count)" ""

# --- cancel does not start a cooldown -------------------------------------

echo
echo "cancelling"
code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_C")"
check "C sends B a request" 201 "$code" "$(body)"
C_REQUEST="$(json requestId <<<"$(body)")"

code="$(request DELETE "/api/v1/graph/friend-requests/$C_REQUEST" "" "$TOKEN_C")"
check "C cancels it" 204 "$code" "$(body)"
code="$(request GET /api/v1/graph/friend-requests/incoming "" "$TOKEN_B")"
check "  it leaves B's tray" no "$(contains requestId "$C_REQUEST")" ""

code="$(request DELETE "/api/v1/graph/friend-requests/$C_REQUEST" "" "$TOKEN_C")"
check "cancelling twice is 404" 404 "$code" "$(body)"

# The point of this assertion: a cancel is not a refusal by anyone, so it must
# not bar the requester the way a decline does.
code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_C")"
check "C may send again after cancelling" 201 "$code" "$(body)"
C_REQUEST2="$(json requestId <<<"$(body)")"

# --- decline starts a cooldown, and says nothing about it ------------------

echo
echo "declining"
code="$(request POST "/api/v1/graph/friend-requests/$C_REQUEST2/decline" "" "$TOKEN_B")"
check "B declines C" 204 "$code" "$(body)"

code="$(request GET /api/v1/graph/friend-requests/incoming "" "$TOKEN_B")"
check "  it leaves B's tray" no "$(contains requestId "$C_REQUEST2")" ""
code="$(request GET /api/v1/graph/friend-requests/outgoing "" "$TOKEN_C")"
check "  and C's outgoing list" no "$(contains requestId "$C_REQUEST2")" ""

code="$(request GET "/api/v1/graph/relationship/$ID_B" "" "$TOKEN_C")"
friends="$(json friends <<<"$(body)")"
check "  C and B are not friends" False "$friends" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_C")"
check "C re-sending inside the cooldown is 403" 403 "$code" "$(body)"
declined_code="$(json error.code <<<"$(body)")"
check "  code is FRIEND_REQUEST_NOT_PERMITTED" \
      FRIEND_REQUEST_NOT_PERMITTED "$declined_code" "$(body)"

# The same code must come back for an unrelated refusal. If these two differed,
# a requester could tell a decline apart from a settings refusal, and declining
# would become a notification.
code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.graph.who_can_send_friend_request":"NO_ONE"}}' "$TOKEN_B")"
check "B stops accepting requests entirely" 200 "$code" "$(body)"
code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_D")"
check "D, who was never declined, is also 403" 403 "$code" "$(body)"
setting_code="$(json error.code <<<"$(body)")"
check "  with the SAME code as the decline" "$declined_code" "$setting_code" "$(body)"
request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.graph.who_can_send_friend_request":"EVERYONE"}}' "$TOKEN_B" >/dev/null
ok "B reopens friend requests"

# --- a block beats a pending request --------------------------------------

echo
echo "blocking"
code="$(request POST "/api/v1/graph/friend-requests/$ID_C" "" "$TOKEN_D")"
check "D sends C a request" 201 "$code" "$(body)"
BLOCKED_REQUEST="$(json requestId <<<"$(body)")"

code="$(request POST "/api/v1/graph/blocks/$ID_D" "" "$TOKEN_C")"
check "C blocks D" 204 "$code" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$BLOCKED_REQUEST/accept" "" "$TOKEN_C")"
check "C accepting the pending request now 404s" 404 "$code" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$ID_C" "" "$TOKEN_D")"
check "D sending to its blocker is 404" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is USER_NOT_FOUND, so a block is unobservable" \
      USER_NOT_FOUND "$err" "$(body)"

# The block gate does not care which side is asking, so the blocker's own
# relationship read is a 404 too. That is why the block list below has to exist:
# it is the only surface that can name someone you have blocked.
code="$(request GET "/api/v1/graph/relationship/$ID_D" "" "$TOKEN_C")"
check "even the blocker's relationship read is 404" 404 "$code" "$(body)"

echo
echo "the block list, which is the only way back"
code="$(request GET /api/v1/graph/blocks "" "$TOKEN_C")"
check "C reads its own block list" 200 "$code" "$(body)"
check "  which names D" yes "$(contains userId "$ID_D")" ""

code="$(request GET /api/v1/graph/blocks "" "$TOKEN_D")"
check "D's own block list is empty" 200 "$code" "$(body)"
check "  and does not leak C's block" no "$(contains userId "$ID_C")" ""

code="$(request GET /api/v1/graph/blocks)"
check "reading a block list without a token is 401" 401 "$code" "$(body)"

code="$(request DELETE "/api/v1/graph/blocks/$ID_D" "" "$TOKEN_C")"
check "C unblocks D" 204 "$code" "$(body)"
code="$(request GET /api/v1/graph/blocks "" "$TOKEN_C")"
check "  the block list is empty again" 0 "$(count)" ""
code="$(request GET "/api/v1/graph/relationship/$ID_D" "" "$TOKEN_C")"
check "  and the relationship reads again" 200 "$code" "$(body)"
friends="$(json friends <<<"$(body)")"
check "  no friendship was created while blocked" False "$friends" "$(body)"

# --- follow approval ------------------------------------------------------
# Turning FOLLOW_APPROVAL_REQUIRED on used to be a trap: every follow landed in
# PENDING, a pending edge grants nothing, and no surface could list or approve
# one. So the setting did not restrict who could follow the account, it stopped
# anybody from following it at all. These assertions are the proof that it now
# means what it says.

echo
echo "follow approval"
code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.graph.follow_approval_required":true}}' "$TOKEN_E")"
check "E requires approval to be followed" 200 "$code" "$(body)"

clear_rate_limits
code="$(request POST "/api/v1/graph/follows/$ID_C" "" "$TOKEN_E")"
check "E follows C, who does not require approval" 200 "$code" "$(body)"
active="$(json following <<<"$(body)")"
check "  that edge is active immediately" True "$active" "$(body)"

code="$(request POST "/api/v1/graph/follows/$ID_E" "" "$TOKEN_C")"
check "C asks to follow E" 200 "$code" "$(body)"
pending="$(json pending <<<"$(body)")"
check "  the response says pending" True "$pending" "$(body)"
active="$(json following <<<"$(body)")"
check "  and not following" False "$active" "$(body)"

# A pending edge must grant nothing. This is the assertion that matters: if a
# pending edge satisfied FOLLOWERS, requiring approval would be worse than not
# requiring it.
code="$(request POST /api/v1/posts \
    "{\"body\":\"Followers only. ${SUFFIX}\",\"audience\":\"FOLLOWERS\"}" "$TOKEN_E")"
check "E writes a FOLLOWERS post" 201 "$code" "$(body)"
FOLLOWERS_POST="$(json id <<<"$(body)")"
code="$(request GET "/api/v1/posts/$FOLLOWERS_POST" "" "$TOKEN_C")"
check "  a pending follower cannot see it" 404 "$code" "$(body)"

code="$(request GET /api/v1/graph/follow-requests "" "$TOKEN_E")"
check "E sees the request in its queue" 200 "$code" "$(body)"
check "  which names C" yes "$(contains userId "$ID_C")" ""
FOLLOW_ID="$(python3 -c "
import json,sys
try: print(json.load(sys.stdin)[0]['followId'])
except Exception: print('')" <<<"$(body)")"
[[ -n "$FOLLOW_ID" ]] && ok "  and carries an id to act on" || bad "  no followId returned"

code="$(request GET /api/v1/graph/follow-requests/count "" "$TOKEN_E")"
n="$(json count <<<"$(body)")"
check "E's pending follow count is 1" 1 "$n" "$(body)"

code="$(request GET /api/v1/graph/follow-requests "" "$TOKEN_C")"
check "C's own queue is empty" 0 "$(count)" ""

code="$(request POST "/api/v1/graph/follow-requests/$FOLLOW_ID/approve" "" "$TOKEN_D")"
check "a third party approving is 404" 404 "$code" "$(body)"

code="$(request POST "/api/v1/graph/follow-requests/$FOLLOW_ID/approve" "" "$TOKEN_E")"
check "E approves it" 204 "$code" "$(body)"
code="$(request POST "/api/v1/graph/follow-requests/$FOLLOW_ID/approve" "" "$TOKEN_E")"
check "approving twice is 404" 404 "$code" "$(body)"

code="$(request GET "/api/v1/graph/relationship/$ID_E" "" "$TOKEN_C")"
active="$(json following <<<"$(body)")"
check "  C now actually follows E" True "$active" "$(body)"
code="$(request GET "/api/v1/posts/$FOLLOWERS_POST" "" "$TOKEN_C")"
check "  and can see the FOLLOWERS post" 200 "$code" "$(body)"
code="$(request GET /api/v1/graph/follow-requests "" "$TOKEN_E")"
check "  E's queue is empty again" 0 "$(count)" ""

echo
echo "rejecting a follow request"
clear_rate_limits
code="$(request POST "/api/v1/graph/follows/$ID_E" "" "$TOKEN_D")"
check "D asks to follow E" 200 "$code" "$(body)"
code="$(request GET /api/v1/graph/follow-requests "" "$TOKEN_E")"
REJECT_ID="$(python3 -c "
import json,sys
try: print(json.load(sys.stdin)[0]['followId'])
except Exception: print('')" <<<"$(body)")"

code="$(request DELETE "/api/v1/graph/follow-requests/$REJECT_ID" "" "$TOKEN_E")"
check "E rejects it" 204 "$code" "$(body)"
code="$(request DELETE "/api/v1/graph/follow-requests/$REJECT_ID" "" "$TOKEN_E")"
check "rejecting twice is 404" 404 "$code" "$(body)"
code="$(request GET "/api/v1/graph/relationship/$ID_E" "" "$TOKEN_D")"
active="$(json following <<<"$(body)")"
check "  D does not follow E" False "$active" "$(body)"
code="$(request GET "/api/v1/posts/$FOLLOWERS_POST" "" "$TOKEN_D")"
check "  and cannot see the FOLLOWERS post" 404 "$code" "$(body)"

request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.graph.follow_approval_required":false}}' "$TOKEN_E" >/dev/null
ok "E stops requiring approval"

# --- unfriend --------------------------------------------------------------

echo
echo "unfriending"
code="$(request DELETE "/api/v1/graph/friends/$ID_B" "" "$TOKEN_A")"
check "A unfriends B" 204 "$code" "$(body)"

code="$(request DELETE "/api/v1/graph/friends/$ID_B" "" "$TOKEN_A")"
check "unfriending again is a no-op, not a 404" 204 "$code" "$(body)"

code="$(request GET "/api/v1/graph/relationship/$ID_A" "" "$TOKEN_B")"
friends="$(json friends <<<"$(body)")"
check "  they are no longer friends" False "$friends" "$(body)"

code="$(request GET "/api/v1/graph/counts/$ID_A" "" "$TOKEN_A")"
n="$(json friends <<<"$(body)")"
check "  A's friend count is 0" 0 "$n" "$(body)"

code="$(request GET "/api/v1/posts/$FRIENDS_POST" "" "$TOKEN_B")"
check "  the FRIENDS post is invisible again" 404 "$code" "$(body)"

# The close-friend grant must have gone with the friendship. A close friend who
# is not a friend is a state addCloseFriend refuses to create, so it must not be
# reachable by outliving the friendship either.
code="$(request GET "/api/v1/posts/$CLOSE_POST" "" "$TOKEN_B")"
check "  and so is the CLOSE_FRIENDS post" 404 "$code" "$(body)"

code="$(request GET "/api/v1/graph/relationship/$ID_A" "" "$TOKEN_B")"
close="$(json closeFriend <<<"$(body)")"
check "  the close-friend grant is gone" False "$close" "$(body)"

# --- a friendship can be rebuilt ------------------------------------------

echo
echo "and can be rebuilt"
code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_A")"
check "A may send B a fresh request" 201 "$code" "$(body)"
NEW_REQUEST="$(json requestId <<<"$(body)")"
code="$(request POST "/api/v1/graph/friend-requests/$NEW_REQUEST/accept" "" "$TOKEN_B")"
check "B accepts again" 204 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$FRIENDS_POST" "" "$TOKEN_B")"
check "  the FRIENDS post resolves once more" 200 "$code" "$(body)"

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
