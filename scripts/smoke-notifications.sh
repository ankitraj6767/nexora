#!/usr/bin/env bash
# End-to-end proof that notifications are produced by real events and gated properly.
#
# Every notification here travels the full path: an action commits, an event lands in
# the transactional outbox, the drain worker picks it up, NotificationEventHandler
# decides who is told, and NotificationService applies four gates before writing a row.
# Nothing in this suite calls a notification endpoint to create one, because no such
# endpoint exists — that is the point.
#
# Assertions chosen to catch the failures that look like successes:
#   - you are never notified about your own action;
#   - a blocked pair produces nothing, so a notification cannot route around a block;
#   - reactions GROUP: two actors on one post is one row with actorCount 2, not two
#     rows, because a badge that overstates is a badge people stop believing;
#   - a reply notifies the parent commenter as REPLY and the post author as COMMENT,
#     and neither gets two notifications for one comment;
#   - a HELD comment notifies nobody, or hold-for-review would be pointless;
#   - the per-pair budget drops past the cap rather than queueing or faking delivery;
#   - marking one read closes its group, so the next actor opens a fresh one;
#   - one user cannot read or mark another's notifications.
#
# Usage:
#   scripts/smoke-notifications.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/Users/ankitraj/nexora/.boot.log}"
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/notification-group-smoke.sh"
GROUP_LEDGER_MODE="$(nexora_notification_group_mode)" || exit 1
umask 077
BODY_FILE="$(mktemp "${TMPDIR:-/tmp}/nexora-notif-body.XXXXXXXX")" || exit 1
trap 'rm -f -- "$BODY_FILE"' EXIT
SUFFIX="$(date +%s)"
PASSWORD="notification-pipeline-${SUFFIX}"

# One drain interval plus headroom. Waiting is what makes the async path observable
# rather than racy.
DRAIN_WAIT=3

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-58s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-58s expected %s, got %s\n' "$label" "$expected" "$actual"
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

body() { cat "$BODY_FILE" 2>/dev/null; }

count() {
  python3 -c "
import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print(-1)" <<<"$(body)"
}

# How many notifications of a given category are in the tray.
count_of() {
  python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print(sum(1 for n in d if n.get('category') == sys.argv[1]))
except Exception: print(-1)" "$1" <<<"$(body)"
}

# The id of the newest notification of a category, or empty.
newest_of() {
  python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    for n in d:
        if n.get('category') == sys.argv[1]:
            print(n['id']); break
except Exception: pass" "$1" <<<"$(body)"
}

field_of() {
  python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    for n in d:
        if n.get('category') == sys.argv[1]:
            v = n.get(sys.argv[2])
            print('' if v is None else v); break
except Exception: pass" "$1" "$2" <<<"$(body)"
}

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o "$BODY_FILE" -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ "$GROUP_LEDGER_MODE" == true ]] && args+=(--noproxy '*')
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
{"handle":"$handle","displayName":"Notify Probe","email":"$email",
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

create_post() {
  request POST /api/v1/posts "{\"body\":\"$2\",\"audience\":\"PUBLIC\"}" "$1" >/dev/null
  json id <<<"$(body)"
}

tray() { request GET "/api/v1/notifications?limit=50" "" "$1"; }

echo "Nexora notification pipeline smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts --------------------------------------------------------------

echo "setup"
HANDLE_A="notifa_${SUFFIX}"
HANDLE_B="notifb_${SUFFIX}"
HANDLE_C="notifc_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "notifa_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "notifb_${SUFFIX}@nexora.test")" || exit 1
TOKEN_C="$(register_account "$HANDLE_C" "notifc_${SUFFIX}@nexora.test")" || exit 1
ok "registered three accounts"

request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null; ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null; ID_B="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_C" >/dev/null; ID_C="$(json userId <<<"$(body)")"
[[ -n "$ID_A" && -n "$ID_B" && -n "$ID_C" ]] \
  && ok "resolved account ids" || { bad "could not resolve ids"; exit 1; }
clear_rate_limits

# --- authorization ---------------------------------------------------------

echo
echo "authorization"
code="$(request GET /api/v1/notifications)"
check "the tray requires a token" 401 "$code" "$(body)"
code="$(request GET /api/v1/notifications/unread-count)"
check "so does the unread count" 401 "$code" "$(body)"
code="$(request POST /api/v1/notifications/read-all)"
check "so does mark-all-read" 401 "$code" "$(body)"

echo
echo "a brand-new account"
code="$(tray "$TOKEN_A")"
check "A's tray reads" 200 "$code" "$(body)"
check "  and is empty" 0 "$(count)" "$(body)"
code="$(request GET /api/v1/notifications/unread-count "" "$TOKEN_A")"
n="$(json unread <<<"$(body)")"
check "  unread count is 0" 0 "$n" "$(body)"

# --- follow ----------------------------------------------------------------

echo
echo "a follow notifies the followee"
code="$(request POST "/api/v1/graph/follows/$ID_A" "" "$TOKEN_B")"
check "B follows A" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"

code="$(tray "$TOKEN_A")"
check "A's tray reads" 200 "$code" "$(body)"
check "  and has one FOLLOW notification" 1 "$(count_of FOLLOW)" "$(body)"
actor="$(field_of FOLLOW actorId)"
check "  naming B as the actor" "$ID_B" "$actor" "$(body)"
code="$(request GET /api/v1/notifications/unread-count "" "$TOKEN_A")"
n="$(json unread <<<"$(body)")"
check "  unread count is 1" 1 "$n" "$(body)"

code="$(tray "$TOKEN_B")"
check "B, who did the following, is told nothing" 0 "$(count)" "$(body)"

# --- self-action -----------------------------------------------------------

echo
echo "you are never notified about your own action"
POST_A="$(create_post "$TOKEN_A" "A post to interact with. ${SUFFIX}")"
[[ -n "$POST_A" ]] && ok "A created a post" || { bad "post creation failed"; exit 1; }
code="$(request PUT "/api/v1/reactions/POST/$POST_A" '{"reactionType":"LIKE"}' "$TOKEN_A")"
check "A reacts to their own post" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  no REACTION notification was created" 0 "$(count_of REACTION)" "$(body)"

# --- reactions group ------------------------------------------------------

echo
echo "reactions group into one notification"
code="$(request PUT "/api/v1/reactions/POST/$POST_A" '{"reactionType":"LOVE"}' "$TOKEN_B")"
check "B reacts to A's post" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  A has one REACTION notification" 1 "$(count_of REACTION)" "$(body)"
GROUP_ID="$(field_of REACTION groupId)"
[[ -n "$GROUP_ID" ]] && ok "  which carries a group id" || bad "  no groupId on a REACTION"
REACTION_NOTIF="$(newest_of REACTION)"

nexora_check_notification_group_owner "$GROUP_LEDGER_MODE" "$GROUP_ID" "$TOKEN_A" "$POST_A" 1 \
  "A reads the group after B's reaction" "$ID_B"

code="$(request PUT "/api/v1/reactions/POST/$POST_A" '{"reactionType":"WOW"}' "$TOKEN_C")"
check "C also reacts" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"

code="$(tray "$TOKEN_A")"
check "  A still has only ONE REACTION notification" 1 "$(count_of REACTION)" "$(body)"
check "  same base notification group" "$GROUP_ID" "$(field_of REACTION groupId)" "$(body)"
nexora_check_notification_group_owner "$GROUP_LEDGER_MODE" "$GROUP_ID" "$TOKEN_A" "$POST_A" 2 \
  "A reads the group after C's reaction" "$ID_B" "$ID_C"

code="$(request GET "/api/v1/notifications/groups/$GROUP_ID" "" "$TOKEN_B")"
check "B cannot read A's notification group" 404 "$code" "$(body)"

# A reaction type change must not produce a second notification.
code="$(request PUT "/api/v1/reactions/POST/$POST_A" '{"reactionType":"LAUGH"}' "$TOKEN_B")"
check "B changes their reaction type" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"
nexora_check_notification_group_owner "$GROUP_LEDGER_MODE" "$GROUP_ID" "$TOKEN_A" "$POST_A" 2 \
  "A reads the group after B's type change" "$ID_B" "$ID_C"

# Un-reacting must not notify at all.
code="$(request DELETE "/api/v1/reactions/POST/$POST_A" "" "$TOKEN_C")"
check "C removes their reaction" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  still one REACTION notification, none for un-reacting" 1 "$(count_of REACTION)" "$(body)"

# --- comments and replies -------------------------------------------------

echo
echo "a comment notifies the post author"
code="$(request POST "/api/v1/posts/$POST_A/comments" '{"body":"Nice one."}' "$TOKEN_B")"
check "B comments on A's post" 201 "$code" "$(body)"
COMMENT_B="$(json id <<<"$(body)")"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  A has one COMMENT notification" 1 "$(count_of COMMENT)" "$(body)"
actor="$(field_of COMMENT actorId)"
check "  naming B" "$ID_B" "$actor" "$(body)"

echo
echo "a reply notifies the parent commenter, and the post author once"
code="$(request POST "/api/v1/posts/$POST_A/comments" \
    "{\"parentCommentId\":\"$COMMENT_B\",\"body\":\"Agreed.\"}" "$TOKEN_C")"
check "C replies to B's comment" 201 "$code" "$(body)"
sleep "$DRAIN_WAIT"

code="$(tray "$TOKEN_B")"
check "  B has one REPLY notification" 1 "$(count_of REPLY)" "$(body)"
check "  and no COMMENT notification" 0 "$(count_of COMMENT)" "$(body)"

code="$(tray "$TOKEN_A")"
check "  A, the post author, now has two COMMENT notifications" 2 "$(count_of COMMENT)" "$(body)"
check "  and no REPLY notification" 0 "$(count_of REPLY)" "$(body)"

# A comment on your own post notifies nobody.
code="$(request POST "/api/v1/posts/$POST_A/comments" '{"body":"My own thread."}' "$TOKEN_A")"
check "A comments on their own post" 201 "$code" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  still two COMMENT notifications, none for their own" 2 "$(count_of COMMENT)" "$(body)"

# --- a held comment notifies nobody --------------------------------------
# If hold-for-review notified, the whole control would be pointless: the author
# would have seen the comment before deciding whether it appears.

echo
echo "a held comment notifies nobody"
code="$(request PATCH /api/v1/comments/controls '{"holdForReviewFrom":"FRIENDS"}' "$TOKEN_A")"
check "A holds comments from non-friends" 200 "$code" "$(body)"
code="$(request POST "/api/v1/posts/$POST_A/comments" '{"body":"Should be held."}' "$TOKEN_C")"
check "C comments and it is held" 201 "$code" "$(body)"
state="$(json state <<<"$(body)")"
check "  state is HELD" HELD "$state" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  A's COMMENT count is unchanged" 2 "$(count_of COMMENT)" "$(body)"
request PATCH /api/v1/comments/controls '{"holdForReviewFrom":"NO_ONE"}' "$TOKEN_A" >/dev/null
ok "A turns hold-for-review off"

# --- mentions ------------------------------------------------------------

echo
echo "a mention notifies the mentioned account"
code="$(request POST /api/v1/posts \
    "{\"body\":\"Hello @${HANDLE_C}, thoughts? ${SUFFIX}\",\"audience\":\"PUBLIC\"}" "$TOKEN_A")"
check "A mentions C in a post" 201 "$code" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_C")"
check "  C has one MENTION notification" 1 "$(count_of MENTION)" "$(body)"
actor="$(field_of MENTION actorId)"
check "  naming A" "$ID_A" "$actor" "$(body)"

# --- friend requests -----------------------------------------------------

echo
echo "friend requests and acceptance"
code="$(request POST "/api/v1/graph/friend-requests/$ID_C" "" "$TOKEN_A")"
check "A sends C a friend request" 201 "$code" "$(body)"
REQ_ID="$(json requestId <<<"$(body)")"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_C")"
check "  C has a FRIEND_REQUEST notification" 1 "$(count_of FRIEND_REQUEST)" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$REQ_ID/accept" "" "$TOKEN_C")"
check "C accepts" 204 "$code" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  A, the requester, is told it was accepted" 1 "$(count_of FRIEND_ACCEPTED)" "$(body)"
code="$(tray "$TOKEN_C")"
check "  C, who accepted, is not" 0 "$(count_of FRIEND_ACCEPTED)" "$(body)"

# --- blocking suppresses notifications -----------------------------------

# --- read state ----------------------------------------------------------
#
# Before the block section, and the order is load-bearing.
#
# `$REACTION_NOTIF` was raised by B, and a block PURGES the blocked actor's notifications — correctly,
# because a block that left the blocked person's activity sitting in your tray has not done the one
# thing it exists for. With the block section first, this section marked a notification that had
# already been purged, so it read 404 and the group-reopening assertion below counted 0 instead of 2.
#
# Nothing about the product was wrong and nothing in the output said so: the failure looked like a
# broken read-state endpoint. The purge is visible in the API log as
# "Purged 3 notification(s) ... after a block", which is the line that identifies it.

echo
echo "read state"
code="$(request GET /api/v1/notifications/unread-count "" "$TOKEN_A")"
unread_before="$(json unread <<<"$(body)")"
[[ "$unread_before" -gt 0 ]] && ok "A has $unread_before unread" || bad "expected unread > 0"

code="$(request POST "/api/v1/notifications/$REACTION_NOTIF/read" "" "$TOKEN_A")"
check "A marks one read" 204 "$code" "$(body)"
code="$(request GET /api/v1/notifications/unread-count "" "$TOKEN_A")"
unread_after="$(json unread <<<"$(body)")"
check "  the unread count drops by one" "$((unread_before - 1))" "$unread_after" "$(body)"

code="$(request POST "/api/v1/notifications/$REACTION_NOTIF/read" "" "$TOKEN_A")"
check "marking read twice is idempotent" 204 "$code" "$(body)"
code="$(request GET /api/v1/notifications/unread-count "" "$TOKEN_A")"
n="$(json unread <<<"$(body)")"
check "  and does not double-count" "$unread_after" "$n" "$(body)"

code="$(request POST "/api/v1/notifications/$REACTION_NOTIF/read" "" "$TOKEN_B")"
check "B cannot mark A's notification read" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is NOTIFICATION_NOT_FOUND, not FORBIDDEN" \
      NOTIFICATION_NOT_FOUND "$err" "$(body)"

code="$(request POST "/api/v1/notifications/$(uuidgen | tr 'A-Z' 'a-z')/read" "" "$TOKEN_A")"
check "an unknown notification is 404" 404 "$code" "$(body)"

# Reading a grouped notification closes its group, so the next actor starts fresh.
code="$(request PUT "/api/v1/reactions/POST/$POST_A" '{"reactionType":"SAD"}' "$TOKEN_C")"
check "C reacts again after A read the group" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  a NEW REACTION notification appears" 2 "$(count_of REACTION)" "$(body)"

# --- a blocked pair produces no notification -----------------------------
#
# After the read-state section deliberately: this blocks B, and a block purges B's notifications from
# A's tray. Running it earlier destroyed the notification the section above marks read. See the note
# there.
echo
echo "a blocked pair produces no notification"
REACTIONS_BEFORE_BLOCK="$(count_of REACTION)"
code="$(request POST "/api/v1/graph/blocks/$ID_B" "" "$TOKEN_A")"
check "A blocks B" 204 "$code" "$(body)"

POST_A2="$(create_post "$TOKEN_A" "Another post. ${SUFFIX}")"
sleep "$DRAIN_WAIT"
# B cannot even see the post now, so this asserts the outcome rather than the path.
code="$(request PUT "/api/v1/reactions/POST/$POST_A2" '{"reactionType":"LIKE"}' "$TOKEN_B")"
check "B cannot react to a blocker's post" 404 "$code" "$(body)"

# The purge itself, asserted rather than left as a side effect nobody looked at. B raised one of A's
# two REACTION notifications, so blocking B must remove it — a block that leaves the blocked person's
# activity in your tray has not done the one thing it exists for.
sleep "$DRAIN_WAIT"
code="$(tray "$TOKEN_A")"
check "  the block purged B's notification from A's tray" \
  "$((REACTIONS_BEFORE_BLOCK - 1))" "$(count_of REACTION)" "$(body)"
code="$(request GET "/api/v1/notifications/groups/$GROUP_ID" "" "$TOKEN_A")"
check "  removed front also withholds the old group's detail" 404 "$code" "$(body)"

request DELETE "/api/v1/graph/blocks/$ID_B" "" "$TOKEN_A" >/dev/null
ok "A unblocks B"

# Unblocking does not bring it back, and that is right: the notification was deleted, not hidden.
code="$(tray "$TOKEN_A")"
check "  and unblocking does not restore it" \
  "$((REACTIONS_BEFORE_BLOCK - 1))" "$(count_of REACTION)" "$(body)"

echo
echo "mark all read"
code="$(request POST /api/v1/notifications/read-all "" "$TOKEN_A")"
check "A marks the tray read" 200 "$code" "$(body)"
marked="$(json marked <<<"$(body)")"
[[ "$marked" -gt 0 ]] && ok "  $marked marked" || bad "  expected marked > 0"
code="$(request GET /api/v1/notifications/unread-count "" "$TOKEN_A")"
n="$(json unread <<<"$(body)")"
check "  unread count is 0" 0 "$n" "$(body)"
code="$(request POST /api/v1/notifications/read-all "" "$TOKEN_A")"
marked="$(json marked <<<"$(body)")"
check "  a second mark-all marks nothing" 0 "$marked" "$(body)"

# The tray itself is not emptied by reading it.
code="$(tray "$TOKEN_A")"
kept="$(count)"
[[ "$kept" -gt 0 ]] && ok "  the notifications are still listed, just read" \
                    || bad "  reading emptied the tray"

# --- tabs ----------------------------------------------------------------

echo
echo "tabs"
code="$(request GET "/api/v1/notifications?tab=MENTIONS&limit=50" "" "$TOKEN_C")"
check "C reads the mentions tab" 200 "$code" "$(body)"
check "  it contains the mention" 1 "$(count_of MENTION)" "$(body)"
check "  and nothing else" 1 "$(count)" "$(body)"

code="$(request GET "/api/v1/notifications?tab=REQUESTS&limit=50" "" "$TOKEN_C")"
check "the requests tab reads" 200 "$code" "$(body)"
check "  and holds the friend request" 1 "$(count_of FRIEND_REQUEST)" "$(body)"

code="$(request GET "/api/v1/notifications?tab=SECURITY&limit=50" "" "$TOKEN_C")"
check "the security tab reads" 200 "$code" "$(body)"
check "  and is empty, since nothing has raised one" 0 "$(count)" "$(body)"

code="$(request GET "/api/v1/notifications?tab=NOT_A_TAB" "" "$TOKEN_C")"
check "an unknown tab is 400" 400 "$code" "$(body)"

# --- per-pair budget -----------------------------------------------------
# The anti-harassment cap: 5 notifications per (actor -> target) per hour. B is
# used as the actor against C, on separate posts so each is a distinct target and
# grouping cannot absorb them.

echo
echo "the per-pair notification budget"
code="$(request POST "/api/v1/graph/follows/$ID_C" "" "$TOKEN_B")"
check "B follows C to start the pair budget" 200 "$code" "$(body)"

for n in 1 2 3 4 5 6 7; do
  p="$(create_post "$TOKEN_C" "C budget post $n. ${SUFFIX}")"
  clear_rate_limits
  request POST "/api/v1/posts/$p/comments" "{\"body\":\"Comment $n\"}" "$TOKEN_B" >/dev/null
done
sleep 5

code="$(tray "$TOKEN_C")"
delivered="$(count_of COMMENT)"
# The follow already consumed one of the five hourly. So at most four comments
# land, and certainly not all seven — that is the assertion that matters.
if [[ "$delivered" -le 5 && "$delivered" -ge 1 ]]; then
  ok "seven comments produced $delivered notification(s), capped below seven"
else
  bad "expected the budget to cap between 1 and 5, got $delivered"
fi

# The content itself is untouched: only the ping was suppressed.
code="$(request GET "/api/v1/notifications?limit=50" "" "$TOKEN_C")"
check "C's tray still reads normally" 200 "$code" "$(body)"

# --- summary ------------------------------------------------------------

# Both modes must execute every applicable assertion. Positive adds three exact
# current contributor checks to the default-off proof, not a different subset.
expected_pass=88
[[ "$GROUP_LEDGER_MODE" == true ]] && expected_pass=91
if [[ "$fail" -eq 0 && "$pass" -ne "$expected_pass" ]]; then
  bad "unexpected notification assertion count"
fi

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
