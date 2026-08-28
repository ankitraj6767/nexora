#!/usr/bin/env bash
# End-to-end proof that messaging works and is gated.
#
# Assertions chosen to catch the failures that look like successes. Each of these
# would pass a test that only checked a happy path or only inspected state:
#
#   - opening a direct conversation twice returns the SAME conversation. The bug this
#     catches splits a history in half and looks like a UI glitch;
#   - a non-member gets 404, never 403, everywhere. A 403 confirms the conversation
#     exists, which turns any messaging endpoint into "do these two people talk";
#   - a first message from a stranger is STORED and NOT DELIVERED. Asserting only that
#     the send returned 201 would pass whether or not the request queue works at all;
#   - declining is silent AND permanent: reopening the conversation is refused. A
#     decline that merely closes one thread is decorative;
#   - unsend CLEARS THE BODY. A test asserting deleted_at is set would pass while the
#     text was still one query away;
#   - delete-for-self hides for the caller ONLY. The schema's deleted_scope='SELF'
#     would have hidden it from everybody, and the caller could not have told;
#   - read receipts are reciprocal in BOTH directions, and turning them off still
#     clears your own unread badge. Conflating those breaks the inbox;
#   - history is bounded below by joinedAt, so re-adding a removed member does not
#     grant them the conversation they were excluded from;
#   - reacting to a message returns 200, not the 501 it returned before this module;
#   - a reported message produces a case AND a fixed evidence window.
#
# Usage:
#   scripts/smoke-messaging.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
SUFFIX="$(date +%s)"
PASSWORD="messaging-check-${SUFFIX}"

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

# Reads a field from the first element of a JSON array, or from a nested array path.
jsonlist() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
path = sys.argv[1].split('.')
for part in path:
    if d is None: break
    if part.isdigit():
        d = d[int(part)] if isinstance(d, list) and len(d) > int(part) else None
    else:
        d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

jsonlen() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(-1); sys.exit(0)
print(len(d) if isinstance(d,(list,dict)) else -1)"
}

# True when a plain JSON array (of scalars) contains a value. Distinct from jsonhas,
# which searches an array of objects by field.
jsoncontains() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print('no'); sys.exit(0)
print('yes' if isinstance(d, list) and sys.argv[1] in [str(x) for x in d] else 'no')" "$1"
}

# Asserts a message in the last response page is a proper unsend tombstone: present in
# the page (so the thread has no hole), body gone, and labelled.
#
# Reads the response file by path rather than from stdin. An earlier version used
# `python3 - "$id" <<'PY' <<<"$(body)"`, which has two stdin redirections — the last one
# wins, so Python received the JSON as its *program* and died on `NameError: false`.
assert_tombstone() {
  python3 -c "
import json, sys
target, path = sys.argv[1], sys.argv[2]
try:
    page = json.load(open(path))
except Exception:
    sys.exit(1)
row = next((m for m in page if m.get('id') == target), None)
if row is None:
    sys.exit(2)                        # dropped from the page: leaves a hole in the thread
if row.get('body') not in (None, ''):
    sys.exit(3)                        # the text survived an unsend
if not row.get('deletedForEveryone'):
    sys.exit(4)                        # not labelled, so the client cannot render it
" "$1" /tmp/nexora-messaging-body.json
}

# "yes" when the named message's readBy contains the named user, in the last response.
assert_read_by() {
  python3 -c "
import json, sys
target, reader, path = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    page = json.load(open(path))
except Exception:
    print('no'); sys.exit(0)
row = next((m for m in page if m.get('id') == target), None)
print('yes' if row and reader in [str(x) for x in (row.get('readBy') or [])] else 'no')
" "$1" "$2" /tmp/nexora-messaging-body.json
}

# "yes" when ANY message in the page carries any read receipt at all.
assert_any_read_by() {
  python3 -c "
import json, sys
try:
    page = json.load(sys.stdin)
except Exception:
    print('no'); sys.exit(0)
print('yes' if any((m.get('readBy') or []) for m in page) else 'no')"
}

# Asserts the denormalised reaction_count on a message row has moved.
assert_reaction_count() {
  python3 -c "
import json, sys
target, path, minimum = sys.argv[1], sys.argv[2], int(sys.argv[3])
try:
    page = json.load(open(path))
except Exception:
    sys.exit(1)
row = next((m for m in page if m.get('id') == target), None)
sys.exit(0 if row and (row.get('reactionCount') or 0) >= minimum else 1)
" "$1" /tmp/nexora-messaging-body.json "$2"
}

# True when a JSON array of objects contains an object whose <field> equals <value>.
jsonhas() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print('no'); sys.exit(0)
field, value = sys.argv[1], sys.argv[2]
if not isinstance(d, list): print('no'); sys.exit(0)
print('yes' if any(str(e.get(field)) == value for e in d if isinstance(e, dict)) else 'no')" "$1" "$2"
}

body() { cat /tmp/nexora-messaging-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-messaging-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

clear_rate_limits() { nexora_clear_rate_limits; }

register_account() {
  local handle="$1" email="$2"
  clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Messaging Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1989-02-19","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  [[ "$code" == "202" ]] || { echo "    register $handle failed: $code $(body)" >&2; return 1; }
  sleep 1
  local otp
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "    no code for $handle" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "    verify $handle failed: $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

# Waits for the outbox drain worker rather than sleeping a fixed interval. The worker
# runs on a fixed delay, so a hardcoded sleep is either flaky or slow.
await_notification() {
  local token="$1" category="$2" attempts="${3:-12}"
  for ((i = 0; i < attempts; i++)); do
    request GET /api/v1/notifications "" "$token" >/dev/null
    if [[ "$(jsonhas category "$category" <<<"$(body)")" == "yes" ]]; then
      return 0
    fi
    sleep 1
  done
  return 1
}

echo "Nexora messaging smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts --------------------------------------------------------------

echo "setup"
HANDLE_A="msg_a_${SUFFIX}"
HANDLE_B="msg_b_${SUFFIX}"
HANDLE_C="msg_c_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "msg_a_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "msg_b_${SUFFIX}@nexora.test")" || exit 1
TOKEN_C="$(register_account "$HANDLE_C" "msg_c_${SUFFIX}@nexora.test")" || exit 1
ok "registered three accounts"

request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null; ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null; ID_B="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_C" >/dev/null; ID_C="$(json userId <<<"$(body)")"
[[ -n "$ID_A" && -n "$ID_B" && -n "$ID_C" ]] || { bad "could not resolve user ids"; exit 1; }
ok "resolved user ids"
clear_rate_limits

# A default account's WHO_CAN_MESSAGE is FRIENDS_OF_FRIENDS and WHO_CAN_ADD_TO_GROUP is
# FRIENDS, so none of these three can reach each other yet. Widen B on both so the
# ordinary delivery path is exercised first.
#
# C keeps the default WHO_CAN_MESSAGE — that is what the message request queue is tested
# with later — but has WHO_CAN_ADD_TO_GROUP widened so the group tests exercise group
# administration rather than re-testing the add filter.
code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.messaging.who_can_message":"EVERYONE",
               "privacy.messaging.who_can_add_to_group":"EVERYONE"}}' "$TOKEN_B")"
check "B opens messaging and group adds to everyone" 200 "$code" "$(body)"

code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.messaging.who_can_add_to_group":"EVERYONE"}}' "$TOKEN_C")"
check "C allows group adds (but keeps default messaging)" 200 "$code" "$(body)"

# --- direct conversation idempotency ---------------------------------------

echo
echo "direct conversation"
code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_B\"}" "$TOKEN_A")"
check "A opens a conversation with B" 200 "$code" "$(body)"
CONV_AB="$(json id <<<"$(body)")"
[[ -n "$CONV_AB" ]] || { bad "no conversation id"; exit 1; }

code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_B\"}" "$TOKEN_A")"
check "opening it again succeeds" 200 "$code" "$(body)"
CONV_AB_AGAIN="$(json id <<<"$(body)")"
if [[ "$CONV_AB" == "$CONV_AB_AGAIN" ]]; then
  ok "the same conversation is returned (history cannot split)"
else
  bad "a second conversation was created: $CONV_AB vs $CONV_AB_AGAIN"
fi

# B opening from the other side must land on the same row: the direct key is canonical,
# so whichever participant asks first, both get one thread.
code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_A\"}" "$TOKEN_B")"
CONV_BA="$(json id <<<"$(body)")"
if [[ "$CONV_AB" == "$CONV_BA" ]]; then
  ok "B opening from the other side gets the same conversation"
else
  bad "the direct key is not canonical: $CONV_AB vs $CONV_BA"
fi

code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_A\"}" "$TOKEN_A")"
check "a conversation with oneself is refused" 422 "$code" "$(body)"

# --- non-member isolation --------------------------------------------------

echo
echo "membership is the only gate"
code="$(request GET "/api/v1/conversations/$CONV_AB" "" "$TOKEN_C")"
check "C cannot read A and B's conversation" 404 "$code" "$(body)"
check "  and the code is CONVERSATION_NOT_FOUND" "CONVERSATION_NOT_FOUND" \
  "$(json error.code <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_C")"
check "C cannot read its history" 404 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_AB/messages" \
  '{"body":"intruding"}' "$TOKEN_C")"
check "C cannot send into it" 404 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_AB/read" \
  "{\"throughMessageId\":\"$CONV_AB\"}" "$TOKEN_C")"
check "C cannot mark it read" 404 "$code" "$(body)"

# --- sending ---------------------------------------------------------------

echo
echo "sending"
code="$(request POST "/api/v1/conversations/$CONV_AB/messages" \
  '{"body":"first message","clientId":"c-1"}' "$TOKEN_A")"
check "A sends a message" 201 "$code" "$(body)"
MSG_1="$(json message.id <<<"$(body)")"
check "  it is marked delivered" "True" "$(json delivered <<<"$(body)")" "$(body)"
check "  the client id is echoed for reconciliation" "c-1" \
  "$(json message.clientId <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_AB/messages" '{"body":""}' "$TOKEN_A")"
check "an empty message is refused" 400 "$code" "$(body)"

code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_B")"
check "B reads the history" 200 "$code" "$(body)"
check "  and sees one message" 1 "$(jsonlen <<<"$(body)")" "$(body)"
check "  with the body intact" "first message" "$(jsonlist 0.body <<<"$(body)")" "$(body)"

# B replies, which also proves the reverse direction needs no separate permission.
code="$(request POST "/api/v1/conversations/$CONV_AB/messages" \
  "{\"body\":\"replying\",\"replyToMessageId\":\"$MSG_1\"}" "$TOKEN_B")"
check "B replies, quoting A's message" 201 "$code" "$(body)"
MSG_2="$(json message.id <<<"$(body)")"
check "  the reply preview resolves" "first message" \
  "$(json message.replyPreview.body <<<"$(body)")" "$(body)"

# A reply pointing outside the conversation must not render a preview. The scope on the
# query is what prevents quoting a message from a thread the sender is not in.
code="$(request POST "/api/v1/conversations/$CONV_AB/messages" \
  "{\"body\":\"bad quote\",\"replyToMessageId\":\"$ID_C\"}" "$TOKEN_A")"
check "a reply to a foreign id still sends" 201 "$code" "$(body)"
check "  but carries no preview" "" "$(json message.replyPreview <<<"$(body)")" "$(body)"

# --- notifications ---------------------------------------------------------

echo
echo "notification through the outbox"
if await_notification "$TOKEN_B" MESSAGE; then
  ok "B is notified of A's message (MESSAGE category, via the drain worker)"
else
  bad "no MESSAGE notification reached B"
fi

# --- message requests ------------------------------------------------------

echo
echo "message requests (C keeps the default FRIENDS_OF_FRIENDS)"
clear_rate_limits
code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_C\"}" "$TOKEN_A")"
check "A can still open a conversation with a stranger" 200 "$code" "$(body)"
CONV_AC="$(json id <<<"$(body)")"

code="$(request POST "/api/v1/conversations/$CONV_AC/messages" \
  '{"body":"cold outreach"}' "$TOKEN_A")"
check "the first message is accepted" 201 "$code" "$(body)"
check "  but NOT delivered" "False" "$(json delivered <<<"$(body)")" "$(body)"

code="$(request GET /api/v1/message-requests/count "" "$TOKEN_C")"
check "C has one pending request" 1 "$(json pending <<<"$(body)")" "$(body)"

code="$(request GET /api/v1/message-requests "" "$TOKEN_C")"
check "C can list it" 200 "$code" "$(body)"
REQ_ID="$(jsonlist 0.request.requestId <<<"$(body)")"
[[ -n "$REQ_ID" ]] || bad "no request id on the pending conversation"

# The whole point of the queue: no notification until acceptance.
request GET /api/v1/notifications "" "$TOKEN_C" >/dev/null
if [[ "$(jsonhas category MESSAGE <<<"$(body)")" == "no" ]]; then
  ok "C received NO message notification while pending (the queue is silent)"
else
  bad "a pending message request produced a notification"
fi

code="$(request POST "/api/v1/message-requests/$REQ_ID/accept" "" "$TOKEN_C")"
check "C accepts" 200 "$code" "$(body)"

if await_notification "$TOKEN_A" MESSAGE_REQUEST_ACCEPTED; then
  ok "A is told the request was accepted"
else
  bad "no MESSAGE_REQUEST_ACCEPTED notification reached A"
fi

code="$(request POST "/api/v1/message-requests/$REQ_ID/accept" "" "$TOKEN_C")"
check "accepting twice is idempotent" 200 "$code" "$(body)"

code="$(request POST "/api/v1/message-requests/$REQ_ID/accept" "" "$TOKEN_B")"
check "somebody else's request cannot be accepted" 404 "$code" "$(body)"

# --- decline is silent and permanent ---------------------------------------

echo
echo "declining"
clear_rate_limits
code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_C\"}" "$TOKEN_B")"
CONV_BC="$(json id <<<"$(body)")"
code="$(request POST "/api/v1/conversations/$CONV_BC/messages" \
  '{"body":"unwanted"}' "$TOKEN_B")"
check "B's first contact with C is stored" 201 "$code" "$(body)"
check "  and not delivered" "False" "$(json delivered <<<"$(body)")" "$(body)"

request GET /api/v1/message-requests "" "$TOKEN_C" >/dev/null
REQ_BC="$(jsonlist 0.request.requestId <<<"$(body)")"
[[ -n "$REQ_BC" ]] || bad "C has no pending request from B"

code="$(request POST "/api/v1/message-requests/$REQ_BC/decline" "" "$TOKEN_C")"
check "C declines" 204 "$code" "$(body)"

code="$(request GET /api/v1/message-requests/count "" "$TOKEN_C")"
check "the request leaves C's queue" 0 "$(json pending <<<"$(body)")" "$(body)"

# The decline must BLOCK, not merely record. Reopening is the obvious way to defeat it.
clear_rate_limits
code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$ID_C\"}" "$TOKEN_B")"
check "B cannot reopen the conversation after a decline" 403 "$code" "$(body)"
check "  with MESSAGE_NOT_PERMITTED" "MESSAGE_NOT_PERMITTED" \
  "$(json error.code <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_BC/messages" '{"body":"again"}' "$TOKEN_B")"
check "and cannot send into the declined thread" 403 "$code" "$(body)"

# --- read receipts ---------------------------------------------------------

echo
echo "read receipts are reciprocal"
clear_rate_limits
code="$(request POST "/api/v1/conversations/$CONV_AB/read" \
  "{\"throughMessageId\":\"$MSG_2\"}" "$TOKEN_A")"
check "A marks the conversation read" 200 "$code" "$(body)"
RECEIPTS_A="$(json receiptsWritten <<<"$(body)")"
if [[ "$RECEIPTS_A" -ge 1 ]]; then
  ok "receipts were written ($RECEIPTS_A)"
else
  bad "no receipts written despite receipts being on"
fi

# Asserted on MSG_2 specifically — the message B SENT — rather than on the newest row in
# the page. markReadThrough deliberately excludes the reader's own messages (you have not
# "read" what you sent), and the newest message in this thread is A's own, so a positional
# assertion looks for a receipt that must never exist.
code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_B")"
if [[ "$(assert_read_by "$MSG_2" "$ID_A")" == "yes" ]]; then
  ok "B sees that A read B's message"
else
  bad "B cannot see A's read receipt on B's own message while both share them"
fi

# Now A turns receipts off. The reciprocal rule means A stops seeing B's too.
code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.messaging.read_receipts":"false"}}' "$TOKEN_A")"
check "A turns read receipts off" 200 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_AB/read" \
  "{\"throughMessageId\":\"$MSG_2\"}" "$TOKEN_A")"
check "marking read still succeeds" 200 "$code" "$(body)"
check "  but writes no receipts" 0 "$(json receiptsWritten <<<"$(body)")" "$(body)"

# The half that is easy to get wrong: A's own unread badge must still clear. The setting
# governs what others learn, not whether A can manage their own inbox.
code="$(request GET /api/v1/conversations/unread-count "" "$TOKEN_A")"
check "A's unread count is still cleared" 0 "$(json conversations <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_A")"
if [[ "$(assert_any_read_by <<<"$(body)")" == "no" ]]; then
  ok "A no longer sees anybody's receipts (reciprocal)"
else
  bad "A has receipts off but still sees other people's"
fi

code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.messaging.read_receipts":"true"}}' "$TOKEN_A")"
check "A turns receipts back on" 200 "$code" "$(body)"

# --- unsend ----------------------------------------------------------------

echo
echo "unsend clears the body"
clear_rate_limits
code="$(request POST "/api/v1/conversations/$CONV_AB/messages" \
  '{"body":"regrettable"}' "$TOKEN_A")"
MSG_DEL="$(json message.id <<<"$(body)")"
check "A sends a message to unsend" 201 "$code" "$(body)"

code="$(request DELETE "/api/v1/conversations/$CONV_AB/messages/$MSG_DEL" "" "$TOKEN_B")"
check "B cannot unsend A's message" 404 "$code" "$(body)"
check "  and gets MESSAGE_NOT_FOUND, not 403" "MESSAGE_NOT_FOUND" \
  "$(json error.code <<<"$(body)")" "$(body)"

code="$(request DELETE "/api/v1/conversations/$CONV_AB/messages/$MSG_DEL" "" "$TOKEN_A")"
check "A unsends it" 204 "$code" "$(body)"

code="$(request DELETE "/api/v1/conversations/$CONV_AB/messages/$MSG_DEL" "" "$TOKEN_A")"
check "unsending twice is idempotent" 204 "$code" "$(body)"

# The assertion that matters: the body is GONE, not merely flagged. A test checking only
# deletedForEveryone would pass with the text still in the row.
code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_B")"
if assert_tombstone "$MSG_DEL"; then
  ok "the unsent message returns as a tombstone with no body"
else
  case "$?" in
    2) bad "the unsent message was dropped from the page (leaves a hole in the thread)" ;;
    3) bad "the unsent message STILL CARRIES ITS BODY — the unsend did not clear it" ;;
    4) bad "the unsent message is not labelled deletedForEveryone" ;;
    *) bad "could not read the history page while checking the tombstone" ;;
  esac
fi

# --- delete for self -------------------------------------------------------

echo
echo "delete for me affects only me"
clear_rate_limits
code="$(request POST "/api/v1/conversations/$CONV_AB/messages" \
  '{"body":"visible to B only after A hides it"}' "$TOKEN_B")"
MSG_HIDE="$(json message.id <<<"$(body)")"
check "B sends a message" 201 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_AB/messages/$MSG_HIDE/hide" "" "$TOKEN_A")"
check "A hides it for themselves" 204 "$code" "$(body)"

code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_A")"
check "  A no longer sees it" "no" "$(jsonhas id "$MSG_HIDE" <<<"$(body)")" "$(body)"

# The critical half. deleted_scope='SELF' on the shared row would have hidden it here too.
code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_B")"
check "  B still sees their own message" "yes" "$(jsonhas id "$MSG_HIDE" <<<"$(body)")" "$(body)"

# --- reactions on messages -------------------------------------------------

echo
echo "reactions on messages (501 before this module existed)"
clear_rate_limits
code="$(request PUT "/api/v1/reactions/MESSAGE/$MSG_1" '{"reactionType":"LOVE"}' "$TOKEN_B")"
check "B reacts to A's message" 200 "$code" "$(body)"

code="$(request PUT "/api/v1/reactions/MESSAGE/$MSG_1" '{"reactionType":"LOVE"}' "$TOKEN_B")"
check "reacting again is idempotent, not a conflict" 200 "$code" "$(body)"

code="$(request PUT "/api/v1/reactions/MESSAGE/$MSG_1" '{"reactionType":"LAUGH"}' "$TOKEN_C")"
check "a non-member cannot react" 404 "$code" "$(body)"

code="$(request GET "/api/v1/conversations/$CONV_AB/messages" "" "$TOKEN_A")"
if assert_reaction_count "$MSG_1" 1; then
  ok "the message's denormalised reaction count moved"
else
  bad "reaction_count on the message row did not move"
fi

# Returns the updated counts rather than 204: the client needs the new total to render
# without a follow-up read.
code="$(request DELETE "/api/v1/reactions/MESSAGE/$MSG_1" "" "$TOKEN_B")"
check "the reaction can be removed" 200 "$code" "$(body)"
check "  and the count returns to zero" 0 "$(json total <<<"$(body)")" "$(body)"

# --- groups ----------------------------------------------------------------

echo
echo "groups"
clear_rate_limits
code="$(request POST /api/v1/conversations/group \
  "{\"title\":\"Probe group\",\"memberIds\":[\"$ID_B\"]}" "$TOKEN_A")"
check "A creates a group with B" 201 "$code" "$(body)"
GROUP="$(json conversation.id <<<"$(body)")"
check "  A is admin" "ADMIN" "$(json conversation.ownRole <<<"$(body)")" "$(body)"

code="$(request POST /api/v1/conversations/group \
  '{"title":"","memberIds":[]}' "$TOKEN_A")"
check "a titleless group is refused" 400 "$code" "$(body)"

# WHO_CAN_ADD_TO_GROUP is enforced, and the refusal is a count rather than a list: naming
# the people who declined would report their setting back to the person it was set against.
# D keeps the default (FRIENDS), so A — a stranger — cannot add them.
HANDLE_D="msg_d_${SUFFIX}"
TOKEN_D="$(register_account "$HANDLE_D" "msg_d_${SUFFIX}@nexora.test")" || exit 1
request GET /api/v1/users/me "" "$TOKEN_D" >/dev/null; ID_D="$(json userId <<<"$(body)")"
clear_rate_limits

code="$(request POST /api/v1/conversations/group \
  "{\"title\":\"Filtered group\",\"memberIds\":[\"$ID_B\",\"$ID_D\"]}" "$TOKEN_A")"
check "a group with one addable and one not still creates" 201 "$code" "$(body)"
check "  and reports exactly one omission" 1 "$(json omittedMembers <<<"$(body)")" "$(body)"
FILTERED_GROUP="$(json conversation.id <<<"$(body)")"

code="$(request GET "/api/v1/conversations/$FILTERED_GROUP" "" "$TOKEN_D")"
check "  the omitted account is genuinely not a member" 404 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$GROUP/messages" \
  '{"body":"group hello"}' "$TOKEN_A")"
check "A sends to the group" 201 "$code" "$(body)"
GROUP_MSG_EARLY="$(json message.id <<<"$(body)")"

# A non-admin must not manage the group.
code="$(request POST "/api/v1/conversations/$GROUP/members" \
  "{\"memberIds\":[\"$ID_C\"]}" "$TOKEN_B")"
check "B (a member, not admin) cannot add members" 403 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$GROUP/members" \
  "{\"memberIds\":[\"$ID_C\"]}" "$TOKEN_A")"
check "A adds C" 200 "$code" "$(body)"

# C was added after GROUP_MSG_EARLY was sent. History is bounded below by joinedAt, so
# adding somebody must not hand them the conversation that happened before they arrived.
code="$(request GET "/api/v1/conversations/$GROUP/messages" "" "$TOKEN_C")"
check "C reads the group history" 200 "$code" "$(body)"
check "  and cannot see messages predating their join" "no" \
  "$(jsonhas id "$GROUP_MSG_EARLY" <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/conversations/$GROUP/members/$ID_C/promote" "" "$TOKEN_A")"
check "A promotes C to admin" 204 "$code" "$(body)"

code="$(request DELETE "/api/v1/conversations/$GROUP/members/$ID_C" "" "$TOKEN_A")"
check "an admin cannot remove another admin" 403 "$code" "$(body)"

code="$(request DELETE "/api/v1/conversations/$GROUP/members/$ID_B" "" "$TOKEN_A")"
check "an admin can remove a member" 204 "$code" "$(body)"

code="$(request GET "/api/v1/conversations/$GROUP/messages" "" "$TOKEN_B")"
check "the removed member loses access" 404 "$code" "$(body)"

# A direct conversation has no administration: one participant removing the other would
# be a harassment vector rather than a feature.
code="$(request DELETE "/api/v1/conversations/$CONV_AB/members/$ID_B" "" "$TOKEN_A")"
check "a direct conversation has no admin actions" 422 "$code" "$(body)"

# --- typing ----------------------------------------------------------------

echo
echo "typing is reciprocal"
clear_rate_limits
code="$(request POST "/api/v1/conversations/$CONV_AB/typing" "" "$TOKEN_A")"
check "A signals typing" 204 "$code" "$(body)"

code="$(request GET "/api/v1/conversations/$CONV_AB/typing" "" "$TOKEN_B")"
check "B sees somebody typing" 200 "$code" "$(body)"
TYPING_IDS="$(python3 -c "import json,sys
try: print(json.dumps(json.load(sys.stdin).get('userIds', [])))
except Exception: print('[]')" <<<"$(body)")"
check "  and it is A" "yes" "$(jsoncontains "$ID_A" <<<"$TYPING_IDS")" "$TYPING_IDS"

code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.messaging.typing_indicators":"false"}}' "$TOKEN_B")"
check "B turns typing indicators off" 200 "$code" "$(body)"

code="$(request GET "/api/v1/conversations/$CONV_AB/typing" "" "$TOKEN_B")"
TYPING_AFTER="$(python3 -c "import json,sys
try: print(len(json.load(sys.stdin).get('userIds', [])))
except Exception: print(-1)" <<<"$(body)")"
check "B now sees nobody typing (reciprocal)" 0 "$TYPING_AFTER" "$(body)"

# --- blocking --------------------------------------------------------------

echo
echo "blocking cuts messaging both ways"
clear_rate_limits
code="$(request POST "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_B")"
check "B blocks A" 204 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_AB/messages" '{"body":"blocked"}' "$TOKEN_A")"
check "A cannot message B after being blocked" 403 "$code" "$(body)"

code="$(request POST "/api/v1/conversations/$CONV_AB/messages" '{"body":"blocked"}' "$TOKEN_B")"
check "and B cannot message A either" 403 "$code" "$(body)"

code="$(request DELETE "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_B")"
check "B unblocks A" 204 "$code" "$(body)"

# --- reporting a message ---------------------------------------------------

echo
echo "reporting a message opens a case with a fixed evidence window"
clear_rate_limits
code="$(request POST /api/v1/reports \
  "{\"targetType\":\"MESSAGE\",\"targetId\":\"$MSG_1\",\"reason\":\"HARASSMENT_OR_BULLYING\",
    \"detail\":\"Reported by the messaging smoke suite for verification purposes.\"}" \
  "$TOKEN_B")"
check "B reports A's message" 201 "$code" "$(body)"
check "  a case was opened" 36 "$(json caseId <<<"$(body)" | tr -d '\n' | wc -c | tr -d ' ')" "$(body)"

if grep -q "Evidence window .* opened on conversation" "$APP_LOG" 2>/dev/null; then
  ok "an evidence window was opened for the case"
else
  bad "no evidence window was opened for a reported message"
fi

# A non-member cannot report a message they cannot see: the report endpoint must not be
# an existence oracle for conversations.
code="$(request POST /api/v1/reports \
  "{\"targetType\":\"MESSAGE\",\"targetId\":\"$MSG_2\",\"reason\":\"SPAM\",
    \"detail\":\"Should not resolve because C is not in this conversation at all.\"}" \
  "$TOKEN_C")"
check "C cannot report a message from a conversation they are not in" 404 "$code" "$(body)"

# --- leaving ---------------------------------------------------------------

echo
echo "leaving"
clear_rate_limits
code="$(request POST "/api/v1/conversations/$GROUP/leave" "" "$TOKEN_C")"
check "C leaves the group" 204 "$code" "$(body)"

code="$(request GET "/api/v1/conversations/$GROUP" "" "$TOKEN_C")"
check "  and can no longer read it" 404 "$code" "$(body)"

code="$(request GET /api/v1/conversations "" "$TOKEN_A")"
check "A's inbox still lists conversations" 200 "$code" "$(body)"
INBOX_LEN="$(jsonlen <<<"$(body)")"
if [[ "$INBOX_LEN" -ge 2 ]]; then
  ok "A's inbox has $INBOX_LEN conversations"
else
  bad "A's inbox looks wrong: $INBOX_LEN"
fi

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
