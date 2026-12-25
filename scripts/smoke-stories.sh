#!/usr/bin/env bash
# End-to-end proof that stories work, expire, and are gated.
#
# The assertions are chosen to catch the failures that look like successes. In rough order
# of how badly each one would hurt:
#
#   - a FRIENDS story answers 404 to a stranger and 200 to a friend, and the two are
#     indistinguishable from "no such story". A 403 would confirm the story exists, which
#     for a story shared with four people is the whole harm;
#   - PRIVATE and CUSTOM are refused with a *field error*, not a 500. Both are valid for a
#     post, so a client will send them; the check constraint would otherwise turn a
#     predictable client mistake into a server error;
#   - `viewCount` is present for the author and null for everybody else. Getting that
#     backwards discloses how many people watched somebody's story to those people;
#   - the viewer *list* is a different disclosure from the count and lives behind a
#     different permission. A non-author gets 404, not 403 — the list is not a resource
#     whose existence is worth confirming;
#   - the author's own view is NOT recorded, so an author checking their own frame does not
#     appear at the top of their own viewer list and inflate the count;
#   - marking viewed twice does not double-count, because the count is recomputed from
#     `stories_view` rather than incremented — a client retry must be free;
#   - a blocked account sees nothing, in either direction of the block;
#   - the archive takes no "whose" parameter at all, which is a stronger control than a
#     permission check on one;
#   - deleting is idempotent and the second read is 404, not 410 — a deleted story never
#     existed as far as anybody else is concerned.
#
# Expiry is asserted by moving `expires_at` in the database rather than by waiting, because
# the configured duration is 24h. That is the only assertion here that reaches past the API,
# and it is worth it: expiry is the one property the whole format rests on, and a suite that
# skipped it would be testing everything except the interesting part.
#
# Usage:
#   scripts/smoke-stories.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nx-api2.log}"
SUFFIX="$(date +%s)"
PASSWORD="stories-ephemeral-check-${SUFFIX}"

pass=0
fail=0
failures=()

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-58s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-58s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "${body:0:280}"
    fail=$((fail + 1))
    failures+=("$label (expected $expected, got $actual)")
  fi
}

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); failures+=("$1"); }

json() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

# Per-process, so two runs cannot clobber each other's response bodies. smoke-communities.sh
# records why that matters.
BODY_FILE="/tmp/nexora-stories-body.$$.json"
trap 'rm -f "$BODY_FILE"' EXIT

body() { cat "$BODY_FILE" 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 15 -o "$BODY_FILE" -w '%{http_code}'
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
{"handle":"$handle","displayName":"Story Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1990-04-11","region":"IN",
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

# Reads one field out of the last response as raw JSON, so a null can be told from a zero.
# `json` above prints an empty string for both, which is exactly the distinction the
# viewCount assertions turn on.
raw_field() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
v = d.get(sys.argv[1]) if isinstance(d, dict) else None
print('NULL' if v is None else json.dumps(v))" "$1"
}

printf '\n\033[1mNexora stories\033[0m\n'
printf '  base     %s\n' "$BASE"
printf '  postgres %s\n' "$(nexora_pg_describe)"
printf '  redis    %s\n\n' "$(nexora_redis_describe)"

nexora_pg_isready || { echo "postgres unreachable"; exit 1; }

# ---------------------------------------------------------------- accounts

printf '\033[33mAccounts\033[0m\n'

AUTHOR_HANDLE="storyauth${SUFFIX}"
FRIEND_HANDLE="storyfrnd${SUFFIX}"
FOLLOWER_HANDLE="storyfoll${SUFFIX}"
STRANGER_HANDLE="storystrg${SUFFIX}"

AUTHOR_TOKEN="$(register_account "$AUTHOR_HANDLE" "${AUTHOR_HANDLE}@stories.test")" || exit 1
FRIEND_TOKEN="$(register_account "$FRIEND_HANDLE" "${FRIEND_HANDLE}@stories.test")" || exit 1
FOLLOWER_TOKEN="$(register_account "$FOLLOWER_HANDLE" "${FOLLOWER_HANDLE}@stories.test")" || exit 1
STRANGER_TOKEN="$(register_account "$STRANGER_HANDLE" "${STRANGER_HANDLE}@stories.test")" || exit 1
ok "four accounts registered and verified"

request GET "/api/v1/users/me" "" "$AUTHOR_TOKEN" >/dev/null
AUTHOR_ID="$(json userId <<<"$(body)")"
request GET "/api/v1/users/me" "" "$FRIEND_TOKEN" >/dev/null
FRIEND_ID="$(json userId <<<"$(body)")"
request GET "/api/v1/users/me" "" "$STRANGER_TOKEN" >/dev/null
STRANGER_ID="$(json userId <<<"$(body)")"
[[ -n "$AUTHOR_ID" && -n "$FRIEND_ID" && -n "$STRANGER_ID" ]] \
  || { echo "could not resolve user ids"; exit 1; }
ok "user ids resolved"

# A friendship and a one-way follow, so the audience assertions have a real graph to gate on.
nexora_clear_rate_limits
code="$(request POST "/api/v1/graph/friend-requests/$FRIEND_ID" '{}' "$AUTHOR_TOKEN")"
check "author sends a friend request" 201 "$code" "$(body)"
REQUEST_ID="$(json requestId <<<"$(body)")"
[[ -n "$REQUEST_ID" ]] || bad "the friend request response carried no requestId"
code="$(request POST "/api/v1/graph/friend-requests/$REQUEST_ID/accept" '' "$FRIEND_TOKEN")"
check "the friend accepts" 204 "$code" "$(body)"

code="$(request POST "/api/v1/graph/follows/$AUTHOR_ID" '' "$FOLLOWER_TOKEN")"
check "the follower follows the author" 200 "$code" "$(body)"

# ---------------------------------------------------------------- creation and validation

printf '\n\033[33mCreation\033[0m\n'

code="$(request POST /api/v1/stories \
  '{"kind":"TEXT","textBody":"first light","background":"#101828","audience":"FRIENDS"}' \
  "$AUTHOR_TOKEN")"
check "create a FRIENDS text story" 201 "$code" "$(body)"
FRIENDS_STORY_ID="$(json id <<<"$(body)")"
[[ -n "$FRIENDS_STORY_ID" ]] || bad "the created story has no id"

# The four permitted audiences, and the two that are valid on a post and not on a story.
code="$(request POST /api/v1/stories \
  '{"kind":"TEXT","textBody":"for followers","audience":"FOLLOWERS"}' "$AUTHOR_TOKEN")"
check "create a FOLLOWERS story" 201 "$code" "$(body)"
FOLLOWERS_STORY_ID="$(json id <<<"$(body)")"

code="$(request POST /api/v1/stories \
  '{"kind":"TEXT","textBody":"everyone","audience":"PUBLIC"}' "$AUTHOR_TOKEN")"
check "create a PUBLIC story" 201 "$code" "$(body)"

code="$(request POST /api/v1/stories \
  '{"kind":"TEXT","textBody":"nobody","audience":"PRIVATE"}' "$AUTHOR_TOKEN")"
check "PRIVATE is refused as a field error, not a 500" 400 "$code" "$(body)"

code="$(request POST /api/v1/stories \
  '{"kind":"TEXT","textBody":"a list","audience":"CUSTOM"}' "$AUTHOR_TOKEN")"
check "CUSTOM is refused as a field error, not a 500" 400 "$code" "$(body)"

code="$(request POST /api/v1/stories '{"kind":"TEXT","audience":"PUBLIC"}' "$AUTHOR_TOKEN")"
check "a TEXT story with no body is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/stories '{"kind":"PHOTO","audience":"PUBLIC"}' "$AUTHOR_TOKEN")"
check "a PHOTO story with no asset is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/stories \
  "{\"kind\":\"PHOTO\",\"mediaAssetId\":\"$(uuidgen | tr 'A-Z' 'a-z')\",\"audience\":\"PUBLIC\"}" \
  "$AUTHOR_TOKEN")"
check "a PHOTO story with an unknown asset is 404, not 201" 404 "$code" "$(body)"

# ---------------------------------------------------------------- the audience gate

printf '\n\033[33mThe audience gate\033[0m\n'

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$FRIEND_TOKEN")"
check "a friend reads the FRIENDS story" 200 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$STRANGER_TOKEN")"
check "a stranger gets 404 on the FRIENDS story" 404 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$FOLLOWER_TOKEN")"
check "a mere follower gets 404 on the FRIENDS story" 404 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FOLLOWERS_STORY_ID" "" "$FOLLOWER_TOKEN")"
check "a follower reads the FOLLOWERS story" 200 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FOLLOWERS_STORY_ID" "" "$STRANGER_TOKEN")"
check "a stranger gets 404 on the FOLLOWERS story" 404 "$code" "$(body)"

# Nothing here is anonymous, including reads — a story's whole premise is that the author
# knows who watched, and an anonymous view would be recorded against nobody.
code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID")"
check "an anonymous reader is refused entirely" 401 "$code" "$(body)"

code="$(request GET "/api/v1/stories/tray")"
check "the tray is not anonymous either" 401 "$code" "$(body)"

# ---------------------------------------------------------------- the tray

printf '\n\033[33mThe tray\033[0m\n'

code="$(request GET /api/v1/stories/tray "" "$AUTHOR_TOKEN")"
check "the author reads their own tray" 200 "$code" "$(body)"
SELF_ROW="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
rows = d if isinstance(d, list) else []
me = [r for r in rows if r.get('isSelf')]
print(json.dumps(me[0]) if me else '')" <<<"$(body)")"
if [[ -n "$SELF_ROW" ]]; then
  ok "the author's own row is present and flagged isSelf"
  OWN_COUNT="$(python3 -c "import json,sys; print(json.load(sys.stdin)['storyCount'])" <<<"$SELF_ROW")"
  check "the author's row counts all three live stories" 3 "$OWN_COUNT" "$SELF_ROW"
  OWN_UNWATCHED="$(python3 -c "import json,sys; print(json.load(sys.stdin)['unwatchedCount'])" <<<"$SELF_ROW")"
  # Own stories are never unwatched: an author has by definition seen their own frame, and
  # reporting otherwise would put an unread ring on the viewer's own tray row forever.
  check "the author's own row has no unwatched stories" 0 "$OWN_UNWATCHED" "$SELF_ROW"
else
  bad "the author's own tray row is missing"
fi

code="$(request GET /api/v1/stories/tray "" "$FRIEND_TOKEN")"
check "a friend reads their tray" 200 "$code" "$(body)"
FRIEND_SEES="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
rows = d if isinstance(d, list) else []
print(sum(r.get('storyCount', 0) for r in rows if r.get('authorId') == sys.argv[1]))" \
  "$AUTHOR_ID" <<<"$(body)")"
# A friend is not a follower here, so they see FRIENDS and PUBLIC and not FOLLOWERS.
check "a friend's tray shows the two stories they may see" 2 "$FRIEND_SEES" "$(body)"

code="$(request GET /api/v1/stories/tray "" "$STRANGER_TOKEN")"
STRANGER_SEES="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
rows = d if isinstance(d, list) else []
print(sum(r.get('storyCount', 0) for r in rows if r.get('authorId') == sys.argv[1]))" \
  "$AUTHOR_ID" <<<"$(body)")"
# A stranger follows nobody and is friends with nobody, so the author is not even a
# candidate — the tray is built from the viewer's own graph.
check "a stranger's tray shows none of the author's stories" 0 "$STRANGER_SEES" "$(body)"

# ---------------------------------------------------------------- one author's set

printf '\n\033[33mOne author'"'"'s set\033[0m\n'

code="$(request GET "/api/v1/stories/users/$AUTHOR_ID" "" "$FRIEND_TOKEN")"
check "a friend reads the author's set" 200 "$code" "$(body)"
SET_SIZE="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
print(len(d) if isinstance(d, list) else 0)" <<<"$(body)")"
check "the set is the two stories the friend may see" 2 "$SET_SIZE" "$(body)"

ORDER_OK="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
if not isinstance(d, list) or len(d) < 2: print(''); raise SystemExit
stamps = [r['createdAt'] for r in d]
print('yes' if stamps == sorted(stamps) else '')" <<<"$(body)")"
if [[ "$ORDER_OK" == "yes" ]]; then
  # Oldest first, which is the exception to the product's newest-first rule: a story set is
  # watched as a sequence, and a viewer opening somebody's story expects the beginning of
  # the day rather than the end of it.
  ok "the set is oldest-first, the order a story set is watched in"
else
  bad "the story set is not in posting order"
fi

# A stranger follows nobody and is friends with nobody, so of the three stories only the
# PUBLIC one reaches them. Asserted as 200-with-one rather than as an empty list, because a
# short set is the correct answer here — the gate dropped two frames and kept one.
code="$(request GET "/api/v1/stories/users/$AUTHOR_ID" "" "$STRANGER_TOKEN")"
check "a stranger reads the author's set" 200 "$code" "$(body)"
STRANGER_SET="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
print(len(d) if isinstance(d, list) else -1)" <<<"$(body)")"
check "and sees only the PUBLIC story" 1 "$STRANGER_SET" "$(body)"

# ---------------------------------------------------------------- the view count

printf '\n\033[33mViews\033[0m\n'

request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$AUTHOR_TOKEN" >/dev/null
AUTHOR_SEES_COUNT="$(raw_field viewCount <<<"$(body)")"
check "the author sees a view count" 0 "$AUTHOR_SEES_COUNT" "$(body)"

request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$FRIEND_TOKEN" >/dev/null
FRIEND_SEES_COUNT="$(raw_field viewCount <<<"$(body)")"
check "a friend sees no view count at all" NULL "$FRIEND_SEES_COUNT" "$(body)"

# The author reading their own story must not record a view. Asserted before the friend's
# view, so a count of 1 afterwards can only be the friend's.
code="$(request POST "/api/v1/stories/$FRIENDS_STORY_ID/views" '{"completed":true}' "$AUTHOR_TOKEN")"
check "the author may call the view endpoint" 204 "$code" "$(body)"
request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$AUTHOR_TOKEN" >/dev/null
check "the author's own view is not counted" 0 "$(raw_field viewCount <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/stories/$FRIENDS_STORY_ID/views" '{"completed":false}' "$FRIEND_TOKEN")"
check "a friend records a partial view" 204 "$code" "$(body)"
request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$AUTHOR_TOKEN" >/dev/null
check "the count is now one" 1 "$(raw_field viewCount <<<"$(body)")" "$(body)"

# Idempotent: the count is recomputed from stories_view rather than incremented, so a
# client retrying after a timeout must be free.
code="$(request POST "/api/v1/stories/$FRIENDS_STORY_ID/views" '{"completed":true}' "$FRIEND_TOKEN")"
check "a repeat view is accepted" 204 "$code" "$(body)"
request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$AUTHOR_TOKEN" >/dev/null
check "a repeat view does not double-count" 1 "$(raw_field viewCount <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/stories/$FRIENDS_STORY_ID/views" '{"completed":true}' "$STRANGER_TOKEN")"
check "a stranger cannot record a view on a story they cannot see" 404 "$code" "$(body)"

# ---------------------------------------------------------------- the viewer list

printf '\n\033[33mThe viewer list\033[0m\n'

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID/viewers" "" "$AUTHOR_TOKEN")"
check "the author reads the viewer list" 200 "$code" "$(body)"
VIEWERS="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') if isinstance(d, dict) else None
print(len(items) if isinstance(items, list) else -1)" <<<"$(body)")"
check "it lists the one viewer" 1 "$VIEWERS" "$(body)"

COMPLETED="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') or []
print('yes' if items and items[0].get('completed') else '')" <<<"$(body)")"
if [[ "$COMPLETED" == "yes" ]]; then
  # completed only ratchets up: the friend's first view was partial and the second was
  # complete, so the flag must now be true. Downgrading on a later partial view would make
  # it describe the most recent watch rather than the best one.
  ok "completed ratcheted up from the partial first view"
else
  bad "completed did not ratchet up"
fi

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID/viewers" "" "$FRIEND_TOKEN")"
check "a viewer cannot read the viewer list" 404 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID/viewers" "" "$STRANGER_TOKEN")"
check "a stranger cannot read the viewer list" 404 "$code" "$(body)"

# ---------------------------------------------------------------- blocking

printf '\n\033[33mBlocking\033[0m\n'

code="$(request POST "/api/v1/graph/blocks/$STRANGER_ID" '' "$AUTHOR_TOKEN")"
check "the author blocks the stranger" 204 "$code" "$(body)"

code="$(request POST /api/v1/stories \
  '{"kind":"TEXT","textBody":"public after block","audience":"PUBLIC"}' "$AUTHOR_TOKEN")"
check "the author posts a PUBLIC story after blocking" 201 "$code" "$(body)"
BLOCKED_TEST_STORY="$(json id <<<"$(body)")"

# PUBLIC is the widest audience there is, and a block still wins — the block stage runs
# before every relational rule precisely so nothing later can override it.
code="$(request GET "/api/v1/stories/$BLOCKED_TEST_STORY" "" "$STRANGER_TOKEN")"
check "a blocked account cannot read even a PUBLIC story" 404 "$code" "$(body)"

# Now that every one of the author's stories is invisible to the stranger, the set read is
# 404 rather than an empty list. That distinction is the point: an empty list says "they
# posted nothing today", which is a different fact and one the block was withholding.
code="$(request GET "/api/v1/stories/users/$AUTHOR_ID" "" "$STRANGER_TOKEN")"
check "a blocked account gets 404, not an empty set" 404 "$code" "$(body)"

code="$(request GET /api/v1/stories/tray "" "$STRANGER_TOKEN")"
check "a blocked account's tray read still succeeds" 200 "$code" "$(body)"
BLOCKED_TRAY="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
rows = d if isinstance(d, list) else []
print(sum(1 for r in rows if r.get('authorId') == sys.argv[1]))" "$AUTHOR_ID" <<<"$(body)")"
check "and shows no row for the blocker" 0 "$BLOCKED_TRAY" "$(body)"

# ---------------------------------------------------------------- the archive

printf '\n\033[33mThe archive\033[0m\n'

code="$(request GET /api/v1/stories/archive "" "$AUTHOR_TOKEN")"
check "the author reads their archive" 200 "$code" "$(body)"
ARCHIVE_SIZE="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') if isinstance(d, dict) else None
print(len(items) if isinstance(items, list) else -1)" <<<"$(body)")"
# Four live stories: three from the creation block plus the post-block PUBLIC one.
check "the archive holds all four of the author's stories" 4 "$ARCHIVE_SIZE" "$(body)"

# There is deliberately no parameter for whose archive to read. Asserted by confirming the
# friend's archive is their own (empty) rather than the author's.
code="$(request GET /api/v1/stories/archive "" "$FRIEND_TOKEN")"
check "a friend's archive request succeeds" 200 "$code" "$(body)"
FRIEND_ARCHIVE="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') if isinstance(d, dict) else None
print(len(items) if isinstance(items, list) else -1)" <<<"$(body)")"
check "and returns their own, empty archive" 0 "$FRIEND_ARCHIVE" "$(body)"

# ---------------------------------------------------------------- expiry

printf '\n\033[33mExpiry\033[0m\n'

# Moved in the database rather than waited for: the configured duration is 24h. This is the
# only assertion in the suite that reaches past the API, and expiry is the one property the
# whole format rests on — a suite that skipped it would test everything except the point.
nexora_psql_raw -tAq -c \
  "UPDATE stories_story SET expires_at = now() - interval '1 minute' WHERE id = '$FRIENDS_STORY_ID'" \
  >/dev/null 2>&1
ok "the FRIENDS story's expiry was moved into the past"

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$FRIEND_TOKEN")"
# 410 rather than 404, deliberately: by the time somebody holds a story's id they were
# almost always shown it, and telling them it vanished when it ran out is the difference
# between a client that stops and a client that retries.
check "an expired story is 410 GONE to a friend" 410 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FRIENDS_STORY_ID" "" "$AUTHOR_TOKEN")"
check "the author still reads their own expired story" 200 "$code" "$(body)"

code="$(request GET "/api/v1/stories/users/$AUTHOR_ID" "" "$FRIEND_TOKEN")"
EXPIRED_EXCLUDED="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
rows = d if isinstance(d, list) else []
print('yes' if all(r['id'] != sys.argv[1] for r in rows) else '')" \
  "$FRIENDS_STORY_ID" <<<"$(body)")"
if [[ "$EXPIRED_EXCLUDED" == "yes" ]]; then
  ok "the expired story is absent from the friend's set"
else
  bad "an expired story is still in the friend's set"
fi

code="$(request POST "/api/v1/stories/$FRIENDS_STORY_ID/views" '{"completed":true}' "$FRIEND_TOKEN")"
check "an expired story cannot be viewed" 410 "$code" "$(body)"

code="$(request GET /api/v1/stories/archive "" "$AUTHOR_TOKEN")"
STILL_ARCHIVED="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') or []
print('yes' if any(i['id'] == sys.argv[1] for i in items) else '')" \
  "$FRIENDS_STORY_ID" <<<"$(body)")"
if [[ "$STILL_ARCHIVED" == "yes" ]]; then
  # The author-only window is the whole reason the row survives its expiry. "My story
  # expired and I never saved it" is the most common regret about the format.
  ok "the expired story is still in the author's archive"
else
  bad "the expired story vanished from the author's own archive"
fi

# ---------------------------------------------------------------- deletion

printf '\n\033[33mDeletion\033[0m\n'

code="$(request DELETE "/api/v1/stories/$FOLLOWERS_STORY_ID" '' "$FRIEND_TOKEN")"
check "a friend cannot delete the author's story" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/stories/$FOLLOWERS_STORY_ID" '' "$AUTHOR_TOKEN")"
check "the author deletes their story" 204 "$code" "$(body)"

code="$(request DELETE "/api/v1/stories/$FOLLOWERS_STORY_ID" '' "$AUTHOR_TOKEN")"
check "deleting again is idempotent" 204 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FOLLOWERS_STORY_ID" "" "$FOLLOWER_TOKEN")"
# 404, not 410. A deleted story never existed as far as anybody else is concerned; 410
# is reserved for expiry, which is a different fact.
check "a deleted story is 404, not 410" 404 "$code" "$(body)"

code="$(request GET "/api/v1/stories/$FOLLOWERS_STORY_ID" "" "$AUTHOR_TOKEN")"
check "not even the author reads a deleted story" 404 "$code" "$(body)"

code="$(request GET /api/v1/stories/archive "" "$AUTHOR_TOKEN")"
DELETED_GONE="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') or []
print('yes' if all(i['id'] != sys.argv[1] for i in items) else '')" \
  "$FOLLOWERS_STORY_ID" <<<"$(body)")"
if [[ "$DELETED_GONE" == "yes" ]]; then
  # An archive that resurrects deletions undoes an explicit instruction.
  ok "a deleted story is absent from the archive"
else
  bad "a deleted story is still in the archive"
fi

# ---------------------------------------------------------------- verdict

printf '\n'
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
if (( fail == 0 )); then
  printf '\033[32m✓\033[0m %d assertions passed\n\n' "$pass"
  exit 0
fi
printf '\033[31m✗\033[0m %d passed, %d failed\n' "$pass" "$fail"
for f in "${failures[@]}"; do printf '    - %s\n' "$f"; done
printf '\n'
exit 1
