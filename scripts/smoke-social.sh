#!/usr/bin/env bash
# End-to-end proof that reactions and comments work and are gated.
#
# Assertions chosen to catch the failures that look like successes:
#   - PUT is idempotent: reacting twice with the same type is success, not 409;
#   - changing reaction type moves the count rather than adding to it;
#   - the sharded counters and the post's own counter agree;
#   - a comment on an invisible post is the post's 404, not a comment error;
#   - reply settings and comment controls are enforced independently;
#   - a held comment is returned as created and labelled, never silently dropped;
#   - hiding decrements the count; deleting a held comment does not.
#
# Usage:
#   scripts/smoke-social.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot14.log}"
SUFFIX="$(date +%s)"
PASSWORD="social-interaction-check-${SUFFIX}"

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-54s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-54s expected %s, got %s\n' "$label" "$expected" "$actual"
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

body() { cat /tmp/nexora-social-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 15 -o /tmp/nexora-social-body.json -w '%{http_code}'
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
{"handle":"$handle","displayName":"Social Probe","email":"$email",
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

echo "Nexora social interaction smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts and a post ---------------------------------------------------

echo "setup"
HANDLE_A="poster_${SUFFIX}"
HANDLE_B="reactor_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "poster_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "reactor_${SUFFIX}@nexora.test")" || exit 1
ok "registered two accounts"

request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null; ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null; ID_B="$(json userId <<<"$(body)")"
clear_rate_limits

code="$(request POST /api/v1/posts \
    "{\"body\":\"A post to react to. ${SUFFIX}\",\"audience\":\"PUBLIC\"}" "$TOKEN_A")"
check "author created a public post" 201 "$code" "$(body)"
POST_ID="$(json id <<<"$(body)")"
initial_reactions="$(json reactionCount <<<"$(body)")"
check "  starts with zero reactions" 0 "$initial_reactions" "$(body)"
own="$(json viewerReaction <<<"$(body)")"
[[ -z "$own" ]] && ok "  viewerReaction is null before reacting" \
                || bad "  viewerReaction should be null, got $own"

# --- reaction catalogue ----------------------------------------------------

echo
echo "reaction catalogue"
code="$(request GET /api/v1/meta/reaction-types)"
check "GET /meta/reaction-types" 200 "$code" "$(body)"

# --- react -----------------------------------------------------------------

echo
echo "reacting"
code="$(request PUT "/api/v1/reactions/POST/$POST_ID" '{"reactionType":"LIKE"}' "$TOKEN_B")"
check "reader reacts LIKE" 200 "$code" "$(body)"
total="$(json total <<<"$(body)")"
check "  total is 1" 1 "$total" "$(body)"
own="$(json ownReaction <<<"$(body)")"
check "  ownReaction is LIKE" LIKE "$own" "$(body)"

# PUT must be idempotent. This is the assertion that matters on a flaky connection.
code="$(request PUT "/api/v1/reactions/POST/$POST_ID" '{"reactionType":"LIKE"}' "$TOKEN_B")"
check "reacting LIKE again is 200, not 409" 200 "$code" "$(body)"
total="$(json total <<<"$(body)")"
check "  total is still 1" 1 "$total" "$(body)"

# Changing type must move the count, not add to it.
code="$(request PUT "/api/v1/reactions/POST/$POST_ID" '{"reactionType":"LOVE"}' "$TOKEN_B")"
check "changing to LOVE" 200 "$code" "$(body)"
total="$(json total <<<"$(body)")"
check "  total is still 1 after a type change" 1 "$total" "$(body)"
own="$(json ownReaction <<<"$(body)")"
check "  ownReaction is LOVE" LOVE "$own" "$(body)"
like_count="$(python3 -c "
import json,sys
try: print((json.load(sys.stdin).get('breakdown') or {}).get('LIKE','absent'))
except Exception: print('error')" <<<"$(body)")"
check "  LIKE is gone from the breakdown" absent "$like_count" "$(body)"

# The author reacts too, on a different shard.
code="$(request PUT "/api/v1/reactions/POST/$POST_ID" '{"reactionType":"LIKE"}' "$TOKEN_A")"
check "author reacts LIKE" 200 "$code" "$(body)"
total="$(json total <<<"$(body)")"
check "  total is 2 across two actors" 2 "$total" "$(body)"

# The sharded counters and the post's own counter must agree.
request GET "/api/v1/posts/$POST_ID" "" "$TOKEN_B" >/dev/null
post_count="$(json reactionCount <<<"$(body)")"
check "  the post's own counter agrees" 2 "$post_count" "$(body)"
own="$(json viewerReaction <<<"$(body)")"
check "  the post carries the viewer's own reaction" LOVE "$own" "$(body)"

echo
echo "invalid and unauthenticated reactions"
code="$(request PUT "/api/v1/reactions/POST/$POST_ID" '{"reactionType":"NONSENSE"}' "$TOKEN_B")"
check "an unknown reaction type is 400" 400 "$code" "$(body)"
code="$(request PUT "/api/v1/reactions/POST/$POST_ID" '{"reactionType":"LIKE"}')"
check "reacting without a token is 401" 401 "$code" "$(body)"
# SHORT_VIDEO is permanently unrouted: a short video's reactions live on its companion post, and a
# resolver here would split one video's count across two keys (see ReactionTarget.SHORT_VIDEO).
# This used to probe STORY, which stopped being 501 when story reactions landed — a post id is not a
# story, so that target now answers 404 like any other resolver given the wrong kind of id.
code="$(request PUT "/api/v1/reactions/SHORT_VIDEO/$POST_ID" '{"reactionType":"LIKE"}' "$TOKEN_B")"
check "the permanently unrouted SHORT_VIDEO target is 501" 501 "$code" "$(body)"
code="$(request PUT "/api/v1/reactions/STORY/$POST_ID" '{"reactionType":"LIKE"}' "$TOKEN_B")"
check "a post id under the STORY target is 404, not a reaction" 404 "$code" "$(body)"

echo
echo "un-reacting"
code="$(request DELETE "/api/v1/reactions/POST/$POST_ID" "" "$TOKEN_B")"
check "reader removes their reaction" 200 "$code" "$(body)"
total="$(json total <<<"$(body)")"
check "  total drops to 1" 1 "$total" "$(body)"
own="$(json ownReaction <<<"$(body)")"
[[ -z "$own" ]] && ok "  ownReaction is null again" || bad "  ownReaction should be null, got $own"

code="$(request DELETE "/api/v1/reactions/POST/$POST_ID" "" "$TOKEN_B")"
check "removing again is idempotent" 200 "$code" "$(body)"
total="$(json total <<<"$(body)")"
check "  total is still 1, not 0" 1 "$total" "$(body)"

# --- comments --------------------------------------------------------------

echo
echo "commenting"
code="$(request POST "/api/v1/posts/$POST_ID/comments" \
    '{"body":"First comment."}' "$TOKEN_B")"
check "reader comments" 201 "$code" "$(body)"
COMMENT_ID="$(json id <<<"$(body)")"
state="$(json state <<<"$(body)")"
check "  state is PUBLISHED" PUBLISHED "$state" "$(body)"
pending="$(json pendingReview <<<"$(body)")"
check "  pendingReview is false" False "$pending" "$(body)"
depth="$(json depth <<<"$(body)")"
check "  depth is 0" 0 "$depth" "$(body)"

request GET "/api/v1/posts/$POST_ID" "" "$TOKEN_B" >/dev/null
comment_count="$(json commentCount <<<"$(body)")"
check "  the post's comment count is 1" 1 "$comment_count" "$(body)"

echo
echo "replies"
code="$(request POST "/api/v1/posts/$POST_ID/comments" \
    "{\"parentCommentId\":\"$COMMENT_ID\",\"body\":\"A reply.\"}" "$TOKEN_A")"
check "author replies" 201 "$code" "$(body)"
REPLY_ID="$(json id <<<"$(body)")"
depth="$(json depth <<<"$(body)")"
check "  reply depth is 1" 1 "$depth" "$(body)"
parent="$(json parentCommentId <<<"$(body)")"
check "  reply points at its parent" "$COMMENT_ID" "$parent" "$(body)"

code="$(request GET "/api/v1/posts/$POST_ID/comments" "" "$TOKEN_B")"
check "thread read" 200 "$code" "$(body)"
root_count="$(python3 -c "
import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print(-1)" <<<"$(body)")"
check "  one top-level comment" 1 "$root_count" "$(body)"
reply_count="$(python3 -c "
import json,sys
try: print(len((json.load(sys.stdin)[0].get('replies') or [])))
except Exception: print(-1)" <<<"$(body)")"
check "  with one nested reply" 1 "$reply_count" "$(body)"

echo
echo "reacting to a comment"
code="$(request PUT "/api/v1/reactions/COMMENT/$COMMENT_ID" '{"reactionType":"LAUGH"}' "$TOKEN_A")"
check "author reacts to the comment" 200 "$code" "$(body)"
total="$(json total <<<"$(body)")"
check "  comment reaction total is 1" 1 "$total" "$(body)"

# --- reply settings gate ---------------------------------------------------

echo
echo "reply settings gate"
code="$(request POST /api/v1/posts \
    "{\"body\":\"No replies please. ${SUFFIX}\",\"audience\":\"PUBLIC\",\"replySettings\":\"NO_ONE\"}" \
    "$TOKEN_A")"
check "author creates a NO_ONE post" 201 "$code" "$(body)"
LOCKED_POST="$(json id <<<"$(body)")"

code="$(request POST "/api/v1/posts/$LOCKED_POST/comments" '{"body":"Trying anyway."}' "$TOKEN_B")"
check "a stranger cannot comment" 403 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is COMMENT_NOT_PERMITTED" COMMENT_NOT_PERMITTED "$err" "$(body)"

code="$(request POST "/api/v1/posts/$LOCKED_POST/comments" \
    '{"body":"My own post, my own thread."}' "$TOKEN_A")"
check "the author can still comment on it" 201 "$code" "$(body)"

# --- comment controls: who can comment -------------------------------------

echo
echo "comment controls: who can comment"
code="$(request PATCH /api/v1/comments/controls '{"whoCanComment":"FRIENDS"}' "$TOKEN_A")"
check "author restricts comments to friends" 200 "$code" "$(body)"

code="$(request POST "/api/v1/posts/$POST_ID/comments" '{"body":"Not a friend."}' "$TOKEN_B")"
check "a non-friend is refused" 403 "$code" "$(body)"

code="$(request PATCH /api/v1/comments/controls '{"whoCanComment":"EVERYONE"}' "$TOKEN_A")"
check "author reopens comments" 200 "$code" "$(body)"
code="$(request POST "/api/v1/posts/$POST_ID/comments" '{"body":"Allowed again."}' "$TOKEN_B")"
check "  the non-friend can comment again" 201 "$code" "$(body)"
EXTRA_COMMENT="$(json id <<<"$(body)")"

# --- hold for review -------------------------------------------------------

echo
echo "hold for review"
code="$(request PATCH /api/v1/comments/controls \
    '{"holdForReviewFrom":"FRIENDS"}' "$TOKEN_A")"
check "author holds comments from non-friends" 200 "$code" "$(body)"

code="$(request POST "/api/v1/posts/$POST_ID/comments" '{"body":"Should be held."}' "$TOKEN_B")"
check "the comment is still created" 201 "$code" "$(body)"
HELD_COMMENT="$(json id <<<"$(body)")"
state="$(json state <<<"$(body)")"
check "  state is HELD" HELD "$state" "$(body)"
pending="$(json pendingReview <<<"$(body)")"
check "  pendingReview is true, so the client can say so" True "$pending" "$(body)"

# A held comment must not inflate the count.
request GET "/api/v1/posts/$POST_ID" "" "$TOKEN_A" >/dev/null
count_with_held="$(json commentCount <<<"$(body)")"
check "  a held comment is not counted" 3 "$count_with_held" "$(body)"

code="$(request GET "/api/v1/posts/$POST_ID/comments/held" "" "$TOKEN_A")"
check "author sees the approval queue" 200 "$code" "$(body)"
held_count="$(python3 -c "
import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print(-1)" <<<"$(body)")"
check "  one comment awaiting review" 1 "$held_count" "$(body)"

code="$(request GET "/api/v1/posts/$POST_ID/comments/held" "" "$TOKEN_B")"
check "a stranger cannot see the queue" 404 "$code" "$(body)"

# The commenter sees their own held comment; nobody else does.
code="$(request GET "/api/v1/posts/$POST_ID/comments?limit=50" "" "$TOKEN_B")"
own_sees_held="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print('yes' if any(c['id']==sys.argv[1] for c in d) else 'no')
except Exception: print('error')" "$HELD_COMMENT" <<<"$(body)")"
check "  its own author sees it in the thread" yes "$own_sees_held" ""

code="$(request GET "/api/v1/posts/$POST_ID/comments?limit=50")"
anon_sees_held="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print('yes' if any(c['id']==sys.argv[1] for c in d) else 'no')
except Exception: print('error')" "$HELD_COMMENT" <<<"$(body)")"
check "  nobody else sees it" no "$anon_sees_held" ""

echo
echo "approving"
code="$(request POST "/api/v1/comments/$HELD_COMMENT/approve" "" "$TOKEN_A")"
check "author approves it" 200 "$code" "$(body)"
state="$(json state <<<"$(body)")"
check "  state is PUBLISHED" PUBLISHED "$state" "$(body)"
request GET "/api/v1/posts/$POST_ID" "" "$TOKEN_A" >/dev/null
count_after_approve="$(json commentCount <<<"$(body)")"
check "  now counted" 4 "$count_after_approve" "$(body)"

request PATCH /api/v1/comments/controls '{"holdForReviewFrom":"NO_ONE"}' "$TOKEN_A" >/dev/null
ok "hold-for-review turned off"

# --- blocked keywords ------------------------------------------------------

echo
echo "blocked keywords"
code="$(request PATCH /api/v1/comments/controls \
    '{"blockedKeywords":["forbiddenword"]}' "$TOKEN_A")"
check "author blocks a keyword" 200 "$code" "$(body)"
code="$(request POST "/api/v1/posts/$POST_ID/comments" \
    '{"body":"This has a FORBIDDENWORD in it."}' "$TOKEN_B")"
check "a comment tripping it is held" 201 "$code" "$(body)"
state="$(json state <<<"$(body)")"
check "  case-insensitive match held it" HELD "$state" "$(body)"

request PATCH /api/v1/comments/controls '{"blockedKeywords":[]}' "$TOKEN_A" >/dev/null

# --- hide and delete -------------------------------------------------------

echo
echo "hiding and deleting"
code="$(request POST "/api/v1/comments/$EXTRA_COMMENT/hide" "" "$TOKEN_A")"
check "post author hides a comment" 204 "$code" "$(body)"

code="$(request GET "/api/v1/posts/$POST_ID/comments?limit=50")"
anon_sees_hidden="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print('yes' if any(c['id']==sys.argv[1] for c in d) else 'no')
except Exception: print('error')" "$EXTRA_COMMENT" <<<"$(body)")"
check "  it disappears for everyone else" no "$anon_sees_hidden" ""

code="$(request POST "/api/v1/comments/$COMMENT_ID/hide" "" "$TOKEN_B")"
check "a non-post-author hiding gets 404" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/comments/$REPLY_ID" "" "$TOKEN_B")"
check "a stranger deleting a comment gets 404" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/comments/$COMMENT_ID" "" "$TOKEN_B")"
check "its own author can delete it" 204 "$code" "$(body)"

code="$(request DELETE "/api/v1/comments/$REPLY_ID" "" "$TOKEN_A")"
check "the post author can delete another's reply" 204 "$code" "$(body)"

# --- comments on an invisible post ----------------------------------------

echo
echo "comments follow the post's visibility"
code="$(request POST /api/v1/posts \
    "{\"body\":\"Private note. ${SUFFIX}\",\"audience\":\"PRIVATE\"}" "$TOKEN_A")"
check "author creates a PRIVATE post" 201 "$code" "$(body)"
PRIVATE_POST="$(json id <<<"$(body)")"

code="$(request GET "/api/v1/posts/$PRIVATE_POST/comments" "" "$TOKEN_B")"
check "reading its comments is the post's 404" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is POST_NOT_FOUND, not a comment error" POST_NOT_FOUND "$err" "$(body)"

code="$(request POST "/api/v1/posts/$PRIVATE_POST/comments" '{"body":"Hello?"}' "$TOKEN_B")"
check "commenting on it is also 404" 404 "$code" "$(body)"

code="$(request PUT "/api/v1/reactions/POST/$PRIVATE_POST" '{"reactionType":"LIKE"}' "$TOKEN_B")"
check "reacting to it is also 404" 404 "$code" "$(body)"

# --- validation ------------------------------------------------------------

echo
echo "validation"
code="$(request POST "/api/v1/posts/$POST_ID/comments" '{"body":"   "}' "$TOKEN_B")"
check "a whitespace-only comment is 400" 400 "$code" "$(body)"

long_comment="$(python3 -c "print('y' * 2001)")"
code="$(request POST "/api/v1/posts/$POST_ID/comments" \
    "{\"body\":\"$long_comment\"}" "$TOKEN_B")"
check "an over-length comment is 400" 400 "$code" "$(body)"

code="$(request POST "/api/v1/posts/$POST_ID/comments" \
    "{\"parentCommentId\":\"$(uuidgen | tr 'A-Z' 'a-z')\",\"body\":\"Orphan reply.\"}" "$TOKEN_B")"
check "a reply to an unknown parent is 404" 404 "$code" "$(body)"

# --- sorted threads -----------------------------------------------------------
# The sort orders and cursor mechanics are covered in smoke-posts.sh. What this adds is the thread shape
# under every order — replies stay grouped under their root, oldest first — and the legacy pager.

echo
echo "sorted threads keep replies under their roots"
request_h() {
  local method="$1" path="$2" token="${3:-}"
  local args=(-s -m 15 -D /tmp/nexora-social-headers.txt -o /tmp/nexora-social-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  curl "${args[@]}"
}
has_next_cursor() { grep -qi '^x-next-cursor:' /tmp/nexora-social-headers.txt; }
next_cursor() { grep -i '^x-next-cursor:' /tmp/nexora-social-headers.txt | head -1 | cut -d' ' -f2 | tr -d '\r\n'; }
thread_shape() {
  python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: print(''); sys.exit(0)
print(' '.join(c['id'] + '[' + ','.join(r['id'] for r in (c.get('replies') or [])) + ']' for c in d))" <<<"$(body)"
}
clear_rate_limits
code="$(request POST /api/v1/posts "{\"body\":\"Sorted thread ${SUFFIX}\",\"audience\":\"PUBLIC\"}" "$TOKEN_A")"
SORT_POST="$(json id <<<"$(body)")"
say() {
  local token="$1" text="$2" parent="${3:-}"
  local data="{\"body\":\"$text\"}"
  [[ -n "$parent" ]] && data="{\"body\":\"$text\",\"parentCommentId\":\"$parent\"}"
  request POST "/api/v1/posts/$SORT_POST/comments" "$data" "$token" >/dev/null
  json id <<<"$(body)"
}
R1="$(say "$TOKEN_B" "first root")"; sleep 1
R2="$(say "$TOKEN_A" "second root")"; sleep 1
R3="$(say "$TOKEN_B" "third root")"; sleep 1
Q1="$(say "$TOKEN_A" "author answers the first" "$R1")"; sleep 1
Q2="$(say "$TOKEN_B" "and the first commenter again" "$R1")"
[[ -n "$R1" && -n "$R2" && -n "$R3" && -n "$Q1" && -n "$Q2" ]] && ok "three roots and two replies written" \
    || bad "could not write the thread"
request PUT "/api/v1/reactions/COMMENT/$R1" '{"reactionType":"LIKE"}' "$TOKEN_A" >/dev/null

request_h GET "/api/v1/posts/$SORT_POST/comments?sort=NEWEST" >/dev/null
check "NEWEST orders roots newest first, replies grouped oldest first" \
    "$R3[] $R2[] $R1[$Q1,$Q2]" "$(thread_shape)"
request_h GET "/api/v1/posts/$SORT_POST/comments?sort=MOST_LIKED" >/dev/null
check "MOST_LIKED leads with the liked root and keeps its replies" \
    "$R1[$Q1,$Q2]" "$(thread_shape | cut -d' ' -f1)"
request_h GET "/api/v1/posts/$SORT_POST/comments?sort=RELEVANT" >/dev/null
[[ " $(thread_shape) " == *" $R1[$Q1,$Q2] "* ]] && ok "RELEVANT keeps replies under their root" \
    || bad "RELEVANT lost the reply grouping: $(thread_shape)"
[[ "$(thread_shape)" != *"$Q1["* ]] && ok "  and never lists a reply as a root" || bad "  a reply surfaced as a root"

code="$(request_h GET "/api/v1/posts/$SORT_POST/comments?after=2000-01-01T00:00:00Z")"
check "the legacy after pager still answers" 200 "$code" "$(body)"
check "  oldest first" "$R1[$Q1,$Q2] $R2[] $R3[]" "$(thread_shape)"
has_next_cursor && bad "  the legacy pager sent a cursor header" || ok "  and sends no cursor header"

code="$(request_h GET "/api/v1/posts/$SORT_POST/comments?sort=OLDEST&cursor=not-a-cursor")"
check "a garbage cursor is 400" 400 "$code" "$(body)"
check "  as INVALID_CURSOR" INVALID_CURSOR "$(json error.code <<<"$(body)")" "$(body)"
request_h GET "/api/v1/posts/$SORT_POST/comments?sort=OLDEST&limit=1" >/dev/null
OCUR="$(next_cursor)"
code="$(request_h GET "/api/v1/posts/$POST_ID/comments?sort=OLDEST&limit=1&cursor=$OCUR")"
check "a cursor from one post is refused on another" 400 "$code" "$(body)"

code="$(request PUT "/api/v1/comments/$R3/pin" '{"pinned":true}' "$TOKEN_A")"
check "the post author pins the newest root" 200 "$code" "$(body)"
request_h GET "/api/v1/posts/$SORT_POST/comments?sort=OLDEST&limit=1" >/dev/null
check "  page 1 is the pin, then the oldest root" "$R3[] $R1[$Q1,$Q2]" "$(thread_shape)"
PCUR="$(next_cursor)"
request_h GET "/api/v1/posts/$SORT_POST/comments?sort=OLDEST&limit=1&cursor=$PCUR" >/dev/null
check "  page 2 continues without repeating the pin" "$R2[]" "$(thread_shape)"
has_next_cursor && bad "  a cursor after the last root" || ok "  and the thread ends there"

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
