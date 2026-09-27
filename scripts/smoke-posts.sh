#!/usr/bin/env bash
# End-to-end proof that post audiences are enforced.
#
# Two real accounts, every audience value, against the running API. The assertions are
# chosen to catch the failures that look like successes:
#
#   - a non-public post must be invisible to an anonymous reader AND to a signed-in
#     non-follower, with the same 404 as a post that never existed;
#   - CUSTOM must be membership-only, and an empty custom list must mean nobody
#     rather than quietly widening;
#   - the account-level ceiling must narrow a post at write time, so the author is
#     told what they actually published;
#   - a timeline must omit invisible posts rather than return placeholders;
#   - an unresolvable mention must keep the author's text and produce no link.
#
# Usage:
#   scripts/smoke-posts.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot10.log}"
SUFFIX="$(date +%s)"
PASSWORD="posts-audience-check-${SUFFIX}"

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

body() { cat /tmp/nexora-posts-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 15 -o /tmp/nexora-posts-body.json -w '%{http_code}'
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
{"handle":"$handle","displayName":"Posts Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1991-07-04","region":"IN",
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

# create_post <token> <audience> <body> [custom-ids-json]
# Echoes the new post id, or nothing on failure.
create_post() {
  local token="$1" audience="$2" text="$3" custom="${4:-null}"
  local code
  code="$(request POST /api/v1/posts \
      "{\"body\":$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$text"),\
\"audience\":\"$audience\",\"customAudienceUserIds\":$custom}" "$token")"
  if [[ "$code" != "201" ]]; then
    echo "    create($audience) failed: $code $(body)" >&2
    return 1
  fi
  json id <<<"$(body)"
}

echo "Nexora posts smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts --------------------------------------------------------------

echo "accounts"
HANDLE_A="author_${SUFFIX}"
HANDLE_B="reader_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "author_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "reader_${SUFFIX}@nexora.test")" || exit 1
ok "registered an author and a reader"

request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null; ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null; ID_B="$(json userId <<<"$(body)")"
[[ -n "$ID_A" && -n "$ID_B" ]] && ok "resolved both ids" || bad "could not resolve ids"

clear_rate_limits

# --- PUBLIC ----------------------------------------------------------------

echo
echo "audience = PUBLIC"
POST_PUBLIC="$(create_post "$TOKEN_A" PUBLIC "A public post about the visibility gate.")"
[[ -n "$POST_PUBLIC" ]] && ok "author created a PUBLIC post" || bad "could not create a PUBLIC post"

code="$(request GET "/api/v1/posts/$POST_PUBLIC")"
check "anonymous can read it" 200 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_PUBLIC" "" "$TOKEN_B")"
check "a stranger can read it" 200 "$code" "$(body)"
is_own="$(json isOwn <<<"$(body)")"
check "  isOwn is false for the reader" False "$is_own" "$(body)"

code="$(request GET "/api/v1/posts/$POST_PUBLIC" "" "$TOKEN_A")"
is_own="$(json isOwn <<<"$(body)")"
check "  isOwn is true for the author" True "$is_own" "$(body)"

# --- FOLLOWERS -------------------------------------------------------------

echo
echo "audience = FOLLOWERS"
POST_FOLLOWERS="$(create_post "$TOKEN_A" FOLLOWERS "Only my followers should see this.")"
[[ -n "$POST_FOLLOWERS" ]] && ok "author created a FOLLOWERS post" || bad "create failed"

code="$(request GET "/api/v1/posts/$POST_FOLLOWERS")"
check "anonymous gets 404" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is POST_NOT_FOUND, not FORBIDDEN" POST_NOT_FOUND "$err" "$(body)"

code="$(request GET "/api/v1/posts/$POST_FOLLOWERS" "" "$TOKEN_B")"
check "a non-follower gets 404" 404 "$code" "$(body)"

code="$(request POST "/api/v1/graph/follows/$ID_A" "" "$TOKEN_B")"
check "reader follows the author" 200 "$code" "$(body)"

code="$(request GET "/api/v1/posts/$POST_FOLLOWERS" "" "$TOKEN_B")"
check "a follower can now read it" 200 "$code" "$(body)"

# --- FRIENDS ---------------------------------------------------------------

echo
echo "audience = FRIENDS"
POST_FRIENDS="$(create_post "$TOKEN_A" FRIENDS "Friends only.")"
[[ -n "$POST_FRIENDS" ]] && ok "author created a FRIENDS post" || bad "create failed"

# Following is not friendship. There is no friend-request flow yet, so this asserts the
# distinction rather than the positive case - and the distinction is the part that would
# be a privacy bug if wrong.
code="$(request GET "/api/v1/posts/$POST_FRIENDS" "" "$TOKEN_B")"
check "a follower who is not a friend gets 404" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_FRIENDS" "" "$TOKEN_A")"
check "the author can read it" 200 "$code" "$(body)"

# --- PRIVATE ---------------------------------------------------------------

echo
echo "audience = PRIVATE"
POST_PRIVATE="$(create_post "$TOKEN_A" PRIVATE "A note to myself.")"
[[ -n "$POST_PRIVATE" ]] && ok "author created a PRIVATE post" || bad "create failed"

code="$(request GET "/api/v1/posts/$POST_PRIVATE" "" "$TOKEN_A")"
check "the author can read it" 200 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_PRIVATE" "" "$TOKEN_B")"
check "a follower gets 404" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_PRIVATE")"
check "anonymous gets 404" 404 "$code" "$(body)"

# --- CUSTOM ----------------------------------------------------------------

echo
echo "audience = CUSTOM"
POST_CUSTOM="$(create_post "$TOKEN_A" CUSTOM "Just for one person." "[\"$ID_B\"]")"
[[ -n "$POST_CUSTOM" ]] && ok "author created a CUSTOM post naming the reader" || bad "create failed"

code="$(request GET "/api/v1/posts/$POST_CUSTOM" "" "$TOKEN_B")"
check "the named reader can read it" 200 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_CUSTOM")"
check "anonymous gets 404" 404 "$code" "$(body)"

POST_CUSTOM_EMPTY="$(create_post "$TOKEN_A" CUSTOM "Custom, but nobody selected." "[]")"
[[ -n "$POST_CUSTOM_EMPTY" ]] && ok "author created a CUSTOM post with no members" || bad "create failed"
code="$(request GET "/api/v1/posts/$POST_CUSTOM_EMPTY" "" "$TOKEN_B")"
check "an empty custom audience means nobody" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_CUSTOM_EMPTY" "" "$TOKEN_A")"
check "  the author can still read it" 200 "$code" "$(body)"

# --- the account ceiling narrows at write time -----------------------------

echo
echo "the account-level ceiling narrows a post"
code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.content.post_visibility_ceiling":"FRIENDS"}}' "$TOKEN_A")"
check "author sets a FRIENDS ceiling" 200 "$code" "$(body)"

code="$(request POST /api/v1/posts \
    '{"body":"I asked for PUBLIC but my ceiling is FRIENDS.","audience":"PUBLIC"}' "$TOKEN_A")"
check "author asks for PUBLIC" 201 "$code" "$(body)"
effective="$(json audience <<<"$(body)")"
check "  stored audience was narrowed to FRIENDS" FRIENDS "$effective" "$(body)"

# Restore, so the timeline assertions below are not all narrowed.
request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.content.post_visibility_ceiling":"EVERYONE"}}' "$TOKEN_A" >/dev/null
ok "ceiling restored"

# --- timeline omits invisible posts ---------------------------------------

echo
echo "timeline projection"
code="$(request GET "/api/v1/posts/by/$ID_A?limit=50" "" "$TOKEN_B")"
check "reader reads the author's timeline" 200 "$code" "$(body)"

visible_ids="$(python3 -c "
import json,sys
try: print(' '.join(p['id'] for p in json.load(sys.stdin)))
except Exception: print('')" <<<"$(body)")"

for id_and_label in "$POST_PUBLIC:PUBLIC" "$POST_FOLLOWERS:FOLLOWERS" "$POST_CUSTOM:CUSTOM"; do
  id="${id_and_label%%:*}"; label="${id_and_label##*:}"
  [[ " $visible_ids " == *" $id "* ]] \
      && ok "  timeline includes the $label post" \
      || bad "  timeline is missing the $label post"
done
for id_and_label in "$POST_PRIVATE:PRIVATE" "$POST_FRIENDS:FRIENDS" "$POST_CUSTOM_EMPTY:empty CUSTOM"; do
  id="${id_and_label%%:*}"; label="${id_and_label##*:}"
  [[ " $visible_ids " != *" $id "* ]] \
      && ok "  timeline omits the $label post" \
      || bad "  timeline leaked the $label post"
done

code="$(request GET "/api/v1/posts/by/$ID_A?limit=50")"
anon_ids="$(python3 -c "
import json,sys
try: print(' '.join(p['id'] for p in json.load(sys.stdin)))
except Exception: print('')" <<<"$(body)")"
[[ " $anon_ids " == *" $POST_PUBLIC "* && " $anon_ids " != *" $POST_FOLLOWERS "* ]] \
    && ok "anonymous timeline shows only the public post" \
    || bad "anonymous timeline is wrong: $anon_ids"

# --- mentions --------------------------------------------------------------

echo
echo "mentions"
POST_MENTION="$(create_post "$TOKEN_A" PUBLIC "Hello @$HANDLE_B and @nobody_${SUFFIX} here.")"
[[ -n "$POST_MENTION" ]] && ok "created a post with two mentions" || bad "create failed"

request GET "/api/v1/posts/$POST_MENTION" "" "$TOKEN_B" >/dev/null
resolved_count="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print(sum(1 for e in d.get('entities') or [] if e['kind']=='MENTION' and e['resolved']))
except Exception: print(-1)" <<<"$(body)")"
unresolved_count="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print(sum(1 for e in d.get('entities') or [] if e['kind']=='MENTION' and not e['resolved']))
except Exception: print(-1)" <<<"$(body)")"
check "  one mention resolved" 1 "$resolved_count" "$(body)"
check "  one mention left unresolved" 1 "$unresolved_count" "$(body)"

mention_target="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    for e in d.get('entities') or []:
        if e['kind']=='MENTION' and e['resolved']: print(e['targetUserId']); break
    else: print('')
except Exception: print('')" <<<"$(body)")"
check "  resolved mention points at the reader" "$ID_B" "$mention_target" "$(body)"

# The body must be unchanged - an unresolvable mention keeps the author's words.
mention_body="$(json body <<<"$(body)")"
[[ "$mention_body" == *"@nobody_${SUFFIX}"* ]] \
    && ok "  the unresolved mention text is preserved verbatim" \
    || bad "  the unresolved mention text was altered: $mention_body"

# --- reply settings --------------------------------------------------------

echo
echo "reply settings"
code="$(request POST /api/v1/posts \
    '{"body":"Nobody may reply to this.","audience":"PUBLIC","replySettings":"NO_ONE"}' "$TOKEN_A")"
check "created a post with replySettings NO_ONE" 201 "$code" "$(body)"
POST_NOREPLY="$(json id <<<"$(body)")"

request GET "/api/v1/posts/$POST_NOREPLY" "" "$TOKEN_B" >/dev/null
can_reply="$(json canReply <<<"$(body)")"
check "  canReply is false for the reader" False "$can_reply" "$(body)"
request GET "/api/v1/posts/$POST_NOREPLY" "" "$TOKEN_A" >/dev/null
can_reply="$(json canReply <<<"$(body)")"
check "  canReply is true for the author" True "$can_reply" "$(body)"

# --- edit and delete -------------------------------------------------------

echo
echo "edit and delete"
code="$(request PATCH "/api/v1/posts/$POST_PUBLIC" \
    '{"body":"Edited: still a public post."}' "$TOKEN_A")"
check "author edits their post" 200 "$code" "$(body)"
edited_at="$(json editedAt <<<"$(body)")"
[[ -n "$edited_at" ]] && ok "  editedAt is set and surfaced" || bad "  editedAt was not set"

code="$(request PATCH "/api/v1/posts/$POST_PUBLIC" \
    '{"body":"A stranger should not be able to do this."}' "$TOKEN_B")"
check "a stranger editing gets 404, not 403" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/posts/$POST_FRIENDS" "" "$TOKEN_B")"
check "a stranger deleting gets 404" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/posts/$POST_PUBLIC" "" "$TOKEN_A")"
check "author deletes their post" 204 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_PUBLIC" "" "$TOKEN_A")"
check "  a deleted post is 404 even for its author" 404 "$code" "$(body)"

# --- validation ------------------------------------------------------------

echo
echo "validation"
code="$(request POST /api/v1/posts '{"body":"   ","audience":"PUBLIC"}' "$TOKEN_A")"
check "a whitespace-only body is 400" 400 "$code" "$(body)"

long_body="$(python3 -c "print('x' * 5001)")"
code="$(request POST /api/v1/posts \
    "{\"body\":\"$long_body\",\"audience\":\"PUBLIC\"}" "$TOKEN_A")"
check "an over-length body is 400" 400 "$code" "$(body)"

code="$(request POST /api/v1/posts '{"body":"No token.","audience":"PUBLIC"}')"
check "creating without a token is 401" 401 "$code" "$(body)"

code="$(request POST /api/v1/posts \
    '{"body":"Bad audience.","audience":"NONSENSE"}' "$TOKEN_A")"
check "an unknown audience is 400" 400 "$code" "$(body)"

# --- duplicate text must NOT be refused -----------------------------------
#
# Pins a corrected behaviour. An earlier version refused a post whose normalised text
# had already been published by three other accounts in 24 hours, which sounds like
# anti-spam and is wrong: the most-duplicated bodies on any social platform are the
# innocent ones. "Happy birthday!" posted by a fourth person is not spam. The
# duplication is recorded as a signal; the post goes through.
#
# This suite hits it naturally, because it runs the same fixed bodies every time — so
# without the fix, the third run of this script starts failing.

echo
echo "duplicate text is a signal, not a refusal"
SHARED_BODY="Congratulations on the launch!"
code="$(request POST /api/v1/posts \
    "{\"body\":\"$SHARED_BODY\",\"audience\":\"PUBLIC\"}" "$TOKEN_A")"
check "author posts a common phrase" 201 "$code" "$(body)"
code="$(request POST /api/v1/posts \
    "{\"body\":\"$SHARED_BODY\",\"audience\":\"PUBLIC\"}" "$TOKEN_B")"
check "  a second account posts the identical phrase" 201 "$code" "$(body)"

# --- blocking hides posts too ---------------------------------------------

echo
echo "blocking hides existing posts"
code="$(request POST "/api/v1/graph/blocks/$ID_B" "" "$TOKEN_A")"
check "author blocks the reader" 204 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_MENTION" "" "$TOKEN_B")"
check "  a previously visible public post is now 404" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_MENTION")"
check "  but it is still public to everyone else" 200 "$code" "$(body)"

# ===========================================================================
# Features added after the audience suite: location/feeling, comment sort,
# profile tabs, scheduled posts. Fresh accounts, so the blocks above do not
# interfere.
# ===========================================================================

# request_h <method> <path> [data] [token] — as request, but also writes response
# headers to /tmp/nexora-posts-headers.txt so X-Next-Cursor can be read.
request_h() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 15 -D /tmp/nexora-posts-headers.txt -o /tmp/nexora-posts-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}
next_cursor() { grep -i '^x-next-cursor:' /tmp/nexora-posts-headers.txt | head -1 | cut -d' ' -f2 | tr -d '\r\n'; }
ids_of_array() {
  python3 -c "
import json,sys
try: print(' '.join(c['id'] for c in json.load(sys.stdin)))
except Exception: print('')" <<<"$(body)"
}
ids_of_items() {
  python3 -c "
import json,sys
try: print(' '.join(c['id'] for c in (json.load(sys.stdin).get('items') or [])))
except Exception: print('')" <<<"$(body)"
}
psql_value() { nexora_psql_raw -tAq -c "$1" 2>/dev/null | tr -d '[:space:]'; }
grant_role() {
  local user_id="$1" role="$2"
  nexora_psql_raw -tAq -c \
    "INSERT INTO identity_user_role (id, user_id, role, granted_by, granted_at)
     VALUES (gen_random_uuid(), '$user_id', '$role', '$user_id', now()) ON CONFLICT DO NOTHING" >/dev/null 2>&1
  [[ "$(psql_value "SELECT count(*) FROM identity_user_role WHERE user_id='$user_id' AND role='$role'")" == "1" ]] \
    || return 1
  nexora_clear_principal_cache
}
iso_in() { python3 -c "import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(seconds=int(sys.argv[1]))).strftime('%Y-%m-%dT%H:%M:%SZ'))" "$1"; }

echo
echo "new accounts for the extended checks"
HANDLE_C="creator_${SUFFIX}"; HANDLE_D="friend_${SUFFIX}"; HANDLE_E="troll_${SUFFIX}"
TOKEN_C="$(register_account "$HANDLE_C" "creator_${SUFFIX}@nexora.test")" || exit 1
TOKEN_D="$(register_account "$HANDLE_D" "friend_${SUFFIX}@nexora.test")" || exit 1
TOKEN_E="$(register_account "$HANDLE_E" "troll_${SUFFIX}@nexora.test")" || exit 1
request GET /api/v1/users/me "" "$TOKEN_C" >/dev/null; ID_C="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_D" >/dev/null; ID_D="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_E" >/dev/null; ID_E="$(json userId <<<"$(body)")"
[[ -n "$ID_C" && -n "$ID_D" && -n "$ID_E" ]] && ok "registered a creator, a friend and a troll" || bad "could not register"
clear_rate_limits

# --- feelings and location -------------------------------------------------

echo
echo "feeling catalogue and location"
code="$(request GET /api/v1/meta/feelings)"
check "anonymous can read the feeling catalogue" 200 "$code" "$(body)"
has_grateful="$(python3 -c "import json,sys; print('yes' if any(f['key']=='GRATEFUL' for f in json.load(sys.stdin)) else 'no')" <<<"$(body)")"
check "  it contains GRATEFUL" yes "$has_grateful"

code="$(request POST /api/v1/posts '{"body":"At the park","audience":"PUBLIC","feeling":"grateful",
  "location":{"name":"Cubbon Park","lat":12.9763456,"lon":77.5929123}}' "$TOKEN_C")"
check "a post with a feeling and a location is created" 201 "$code" "$(body)"
POST_LOC="$(json id <<<"$(body)")"
check "  feeling is normalised to the catalogue key" GRATEFUL "$(json feeling <<<"$(body)")" "$(body)"
check "  latitude is rounded to three decimals" 12.976 "$(json location.lat <<<"$(body)")" "$(body)"
check "  longitude is rounded to three decimals" 77.593 "$(json location.lon <<<"$(body)")" "$(body)"
check "  the legacy locationName still carries the name" "Cubbon Park" "$(json locationName <<<"$(body)")"
check "  state is PUBLISHED" PUBLISHED "$(json state <<<"$(body)")"
stored="$(psql_value "SELECT location_lat::text FROM posts_post WHERE id='$POST_LOC'")"
check "  the stored coordinate is the rounded one" 12.976 "$stored"

code="$(request POST /api/v1/posts '{"body":"x","audience":"PUBLIC","feeling":"furious"}' "$TOKEN_C")"
check "a feeling outside the catalogue is 400" 400 "$code" "$(body)"
code="$(request POST /api/v1/posts '{"body":"x","audience":"PUBLIC","location":{"name":"x","lat":91,"lon":0}}' "$TOKEN_C")"
check "an out-of-range latitude is 400" 400 "$code" "$(body)"
code="$(request POST /api/v1/posts '{"body":"x","audience":"PUBLIC","location":{"lat":10}}' "$TOKEN_C")"
check "half a coordinate pair is 400" 400 "$code" "$(body)"
long_name="$(python3 -c "print('y' * 161)")"
code="$(request POST /api/v1/posts "{\"body\":\"x\",\"audience\":\"PUBLIC\",\"location\":{\"name\":\"$long_name\"}}" "$TOKEN_C")"
check "a 161-character place name is 400" 400 "$code" "$(body)"

code="$(request PATCH "/api/v1/posts/$POST_LOC" '{"feeling":"celebrating","clearLocation":true}' "$TOKEN_C")"
check "the author changes the feeling and removes the location" 200 "$code" "$(body)"
check "  the feeling changed" CELEBRATING "$(json feeling <<<"$(body)")" "$(body)"
check "  the location is gone" "" "$(json location <<<"$(body)")" "$(body)"
[[ -n "$(json editedAt <<<"$(body)")" ]] && ok "  the post is marked edited" || bad "  editedAt not set"
code="$(request PATCH "/api/v1/posts/$POST_LOC" '{"feeling":"sad"}' "$TOKEN_D")"
check "another account editing the feeling gets 404" 404 "$code" "$(body)"
code="$(request PATCH "/api/v1/posts/$POST_LOC" '{}' "$TOKEN_C")"
check "an empty edit is 400" 400 "$code" "$(body)"

# --- comment sort -----------------------------------------------------------

echo
echo "comment sort orders and cursors"
POST_THREAD="$(create_post "$TOKEN_C" PUBLIC "Comment sort thread")"
comment() {
  request POST "/api/v1/posts/$POST_THREAD/comments" "{\"body\":\"$2\"}" "$1" >/dev/null
  json id <<<"$(body)"
}
CM1="$(comment "$TOKEN_D" "first by the friend")"; sleep 1
CM2="$(comment "$TOKEN_E" "second by the troll")"; sleep 1
CM3="$(comment "$TOKEN_D" "third by the friend")"; sleep 1
CM4="$(comment "$TOKEN_C" "fourth, by the post author")"
[[ -n "$CM1" && -n "$CM2" && -n "$CM3" && -n "$CM4" ]] && ok "four comments written" || bad "comments failed"
code="$(request PUT "/api/v1/reactions/COMMENT/$CM2" '{"reactionType":"LIKE"}' "$TOKEN_D")"
check "  the second comment gets a reaction" 200 "$code" "$(body)"

code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments")"
check "the default order still answers" 200 "$code" "$(body)"
check "  default is oldest first" "$CM1 $CM2 $CM3 $CM4" "$(ids_of_array)"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=OLDEST")"
check "  OLDEST matches the default" "$CM1 $CM2 $CM3 $CM4" "$(ids_of_array)"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST")"
check "NEWEST is newest first" "$CM4 $CM3 $CM2 $CM1" "$(ids_of_array)"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=MOST_LIKED")"
first_liked="$(ids_of_array | cut -d' ' -f1)"
check "MOST_LIKED leads with the liked comment" "$CM2" "$first_liked"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=RELEVANT")"
check "RELEVANT answers" 200 "$code" "$(body)"
first_relevant="$(ids_of_array | cut -d' ' -f1)"
check "  RELEVANT leads with the post author's own comment" "$CM4" "$first_relevant"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=SIDEWAYS")"
check "an unknown sort is 400" 400 "$code" "$(body)"

code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST&limit=2" "" "$TOKEN_D")"
page1="$(ids_of_array)"; CUR="$(next_cursor)"
check "NEWEST page 1 of 2" "$CM4 $CM3" "$page1"
[[ -n "$CUR" ]] && ok "  X-Next-Cursor is set when more remain" || bad "  no X-Next-Cursor header"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST&limit=2&cursor=$CUR" "" "$TOKEN_D")"
check "  page 2 continues exactly where page 1 stopped" "$CM2 $CM1" "$(ids_of_array)"
[[ -z "$(next_cursor)" ]] && ok "  no cursor on the last page" || bad "  a cursor on the last page"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=OLDEST&limit=2&cursor=$CUR" "" "$TOKEN_D")"
check "a NEWEST cursor replayed against OLDEST is 400" 400 "$code" "$(body)"
check "  as INVALID_CURSOR" INVALID_CURSOR "$(json error.code <<<"$(body)")" "$(body)"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST&limit=2&cursor=$CUR" "" "$TOKEN_E")"
check "another account replaying the cursor is 400" 400 "$code" "$(body)"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST&after=2020-01-01T00:00:00Z")"
check "combining the legacy after with sort is 400" 400 "$code" "$(body)"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=RELEVANT&limit=3" "" "$TOKEN_D")"
RCUR="$(next_cursor)"; rpage1="$(ids_of_array)"
code="$(request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=RELEVANT&limit=3&cursor=$RCUR" "" "$TOKEN_D")"
rpage2="$(ids_of_array)"
all_relevant="$(echo "$rpage1 $rpage2" | tr ' ' '\n' | sort | tr '\n' ' ')"
expected_all="$(echo "$CM1 $CM2 $CM3 $CM4" | tr ' ' '\n' | sort | tr '\n' ' ')"
check "RELEVANT pages cover every comment exactly once" "$expected_all" "$all_relevant"

code="$(request PUT "/api/v1/comments/$CM1/pin" '{"pinned":true}' "$TOKEN_C")"
check "the author pins the first comment" 200 "$code" "$(body)"
for order in NEWEST MOST_LIKED RELEVANT; do
  request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=$order" >/dev/null
  check "  $order leads with the pinned comment" "$CM1" "$(ids_of_array | cut -d' ' -f1)"
  count_cm1="$(ids_of_array | tr ' ' '\n' | grep -c "^$CM1$")"
  check "  and shows it once" 1 "$count_cm1"
done

code="$(request POST "/api/v1/graph/blocks/$ID_E" "" "$TOKEN_D")"
check "the friend blocks the troll" 204 "$code" "$(body)"
request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST" "" "$TOKEN_D" >/dev/null
[[ " $(ids_of_array) " != *" $CM2 "* ]] && ok "  the blocker no longer sees the troll's comment" \
    || bad "  the troll's comment is still in the blocker's thread"
request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST" "" "$TOKEN_E" >/dev/null
[[ " $(ids_of_array) " != *" $CM1 "* && " $(ids_of_array) " != *" $CM3 "* ]] \
    && ok "  the blocked account no longer sees the blocker's comments" \
    || bad "  the blocked account still sees the blocker's comments"
request_h GET "/api/v1/posts/$POST_THREAD/comments?sort=NEWEST" >/dev/null
[[ " $(ids_of_array) " == *" $CM2 "* ]] && ok "  anonymous readers still see every comment" \
    || bad "  anonymous thread lost a comment"

# --- profile tabs -----------------------------------------------------------

echo
echo "profile tabs: media and tagged"
code="$(request GET "/api/v1/posts/by/$ID_C/media")"
check "anonymous can read a public profile's media tab" 200 "$code" "$(body)"
[[ " $(ids_of_items) " != *" $POST_THREAD "* ]] && ok "  a text post is not on the media tab" \
    || bad "  a text post appeared on the media tab"
check "  the page carries a nextCursor field" "True" \
    "$(python3 -c "import json,sys; print('nextCursor' in json.load(sys.stdin))" <<<"$(body)")"

TAG_PUBLIC="$(create_post "$TOKEN_D" PUBLIC "Great talk by @$HANDLE_C today")"
TAG_FRIENDS="$(create_post "$TOKEN_D" FRIENDS "Friends only, but tagging @$HANDLE_C")"
request DELETE "/api/v1/graph/blocks/$ID_E" "" "$TOKEN_D" >/dev/null
TAG_TROLL="$(create_post "$TOKEN_E" PUBLIC "Look at @$HANDLE_C again")"
code="$(request GET "/api/v1/posts/tagged/$ID_C")"
check "anonymous can read the tagged tab" 200 "$code" "$(body)"
tagged_anon="$(ids_of_items)"
[[ " $tagged_anon " == *" $TAG_PUBLIC "* ]] && ok "  it includes the public post mentioning them" \
    || bad "  the public mention is missing: $tagged_anon"
[[ " $tagged_anon " != *" $TAG_FRIENDS "* ]] && ok "  it omits the friends-only mention for anonymous" \
    || bad "  the friends-only mention leaked to anonymous"
[[ " $tagged_anon " == *" $TAG_TROLL "* ]] && ok "  it includes the troll's post before any block" \
    || bad "  the troll's post is missing before the block"
code="$(request POST "/api/v1/graph/blocks/$ID_E" "" "$TOKEN_C")"
check "the tagged account blocks the troll" 204 "$code" "$(body)"
request GET "/api/v1/posts/tagged/$ID_C" "" "$TOKEN_D" >/dev/null
[[ " $(ids_of_items) " != *" $TAG_TROLL "* ]] && ok "  the troll's mention leaves their tagged tab, for third parties too" \
    || bad "  the troll's mention is still on the tagged tab"
code="$(request GET "/api/v1/posts/tagged/$ID_C" "" "$TOKEN_E")"
check "  the blocked account cannot open the tab at all" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/by/$ID_C/media" "" "$TOKEN_E")"
check "  nor the media tab" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/tagged/$ID_C?limit=1")"
TCUR="$(json nextCursor <<<"$(body)")"
code="$(request GET "/api/v1/posts/tagged/$ID_C?limit=1&cursor=$TCUR" "" "$TOKEN_D")"
check "  an anonymous reader's cursor is refused for a signed-in one" 400 "$code" "$(body)"

# Media tab, positive cases. The tab selects by kind, and the kind is derived from what was attached at
# publish time (PostService.create). Uploading real images here would re-test the media pipeline, which is
# smoke-media.sh's job, so the kind is set directly: what is under test is the tab's gate and paging.
set_image_kind() { nexora_psql_raw -tAq -c "UPDATE posts_post SET kind='IMAGE' WHERE id='$1'" >/dev/null; }
MEDIA_D_FR="$(create_post "$TOKEN_D" FRIENDS "A friends-only photo")"; set_image_kind "$MEDIA_D_FR"
MEDIA_D1="$(create_post "$TOKEN_D" PUBLIC "An older public photo by the friend")"; set_image_kind "$MEDIA_D1"
MEDIA_D2="$(create_post "$TOKEN_D" PUBLIC "A newer public photo by the friend")"; set_image_kind "$MEDIA_D2"
code="$(request GET "/api/v1/posts/by/$ID_D/media")"
check "a profile's media tab answers anonymously" 200 "$code" "$(body)"
media_anon="$(ids_of_items)"
[[ " $media_anon " == *" $MEDIA_D1 "* && " $media_anon " == *" $MEDIA_D2 "* ]] \
    && ok "  it lists the author's public media posts" || bad "  public media posts missing: $media_anon"
[[ " $media_anon " != *" $MEDIA_D_FR "* ]] && ok "  a friends-only media post is withheld from anonymous" \
    || bad "  the friends-only media post leaked to anonymous"
request GET "/api/v1/posts/by/$ID_D/media" "" "$TOKEN_C" >/dev/null
[[ " $(ids_of_items) " != *" $MEDIA_D_FR "* ]] && ok "  and from a signed-in non-friend" \
    || bad "  the friends-only media post leaked to a non-friend"
request GET "/api/v1/posts/by/$ID_D/media" "" "$TOKEN_D" >/dev/null
[[ " $(ids_of_items) " == *" $MEDIA_D_FR "* ]] && ok "  its author sees it" || bad "  the author lost their own post"
code="$(request GET "/api/v1/posts/by/$ID_D/media?limit=1" "" "$TOKEN_C")"
mpage1="$(ids_of_items)"; MCUR="$(json nextCursor <<<"$(body)")"
check "media page 1 of 2 is the newest" "$MEDIA_D2" "$mpage1"
code="$(request GET "/api/v1/posts/by/$ID_D/media?limit=1&cursor=$MCUR" "" "$TOKEN_C")"
check "  page 2 continues with the next-older post" "$MEDIA_D1" "$(ids_of_items)"
code="$(request GET "/api/v1/posts/tagged/$ID_D?limit=1&cursor=$MCUR" "" "$TOKEN_C")"
check "  a media-tab cursor is refused by the tagged tab" 400 "$code" "$(body)"
code="$(request GET "/api/v1/posts/by/$ID_C/media?limit=1&cursor=$MCUR" "" "$TOKEN_C")"
check "  and by another profile's media tab" 400 "$code" "$(body)"

SELF_TAG="$(create_post "$TOKEN_D" PUBLIC "Talking to myself, @$HANDLE_D")"
request GET "/api/v1/posts/tagged/$ID_D" "" "$TOKEN_C" >/dev/null
[[ " $(ids_of_items) " != *" $SELF_TAG "* ]] && ok "a self-mention is not on one's own tagged tab" \
    || bad "a self-mention appeared on the tagged tab"

code="$(request POST "/api/v1/graph/blocks/$ID_D" "" "$TOKEN_E")"
check "a reader blocks the profile owner" 204 "$code" "$(body)"
code="$(request GET "/api/v1/posts/by/$ID_D/media" "" "$TOKEN_E")"
check "  the blocker cannot open the owner's media tab" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/tagged/$ID_D" "" "$TOKEN_E")"
check "  nor their tagged tab" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/by/$ID_E/media" "" "$TOKEN_D")"
check "  and the blocked owner cannot open the blocker's" 404 "$code" "$(body)"
request DELETE "/api/v1/graph/blocks/$ID_D" "" "$TOKEN_E" >/dev/null

code="$(request PATCH /api/v1/privacy/settings '{"changes":{"privacy.profile.visibility":"FRIENDS"}}' "$TOKEN_D")"
check "the profile owner makes their profile friends-only" 200 "$code" "$(body)"
code="$(request GET "/api/v1/posts/by/$ID_D/media")"
check "  anonymous gets 404 on the media tab" 404 "$code" "$(body)"
check "  as USER_NOT_FOUND" USER_NOT_FOUND "$(json error.code <<<"$(body)")" "$(body)"
code="$(request GET "/api/v1/posts/tagged/$ID_D" "" "$TOKEN_C")"
check "  a signed-in non-friend gets 404 on the tagged tab" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/by/$ID_D/media" "" "$TOKEN_D")"
check "  the owner still reads their own tab" 200 "$code" "$(body)"
request PATCH /api/v1/privacy/settings '{"changes":{"privacy.profile.visibility":"EVERYONE"}}' "$TOKEN_D" >/dev/null

# --- scheduled posts ---------------------------------------------------------

echo
echo "scheduled posts"
IN_10M="$(iso_in 600)"
code="$(request POST /api/v1/posts "{\"body\":\"Later\",\"audience\":\"PUBLIC\",\"scheduledFor\":\"$IN_10M\"}" "$TOKEN_D")"
check "a plain USER cannot schedule (creator permission)" 403 "$code" "$(body)"
grant_role "$ID_C" CREATOR && ok "the creator is granted CREATOR" || bad "grant failed"
code="$(request POST /api/v1/posts "{\"body\":\"Too soon\",\"audience\":\"PUBLIC\",\"scheduledFor\":\"$(iso_in 60)\"}" "$TOKEN_C")"
check "less than five minutes ahead is 400" 400 "$code" "$(body)"
code="$(request POST /api/v1/posts "{\"body\":\"Too far\",\"audience\":\"PUBLIC\",\"scheduledFor\":\"$(iso_in 8640000)\"}" "$TOKEN_C")"
check "more than 90 days ahead is 400" 400 "$code" "$(body)"
code="$(request POST /api/v1/posts "{\"body\":\"Poll later\",\"audience\":\"PUBLIC\",\"scheduledFor\":\"$IN_10M\",
  \"poll\":{\"options\":[\"a\",\"b\"]}}" "$TOKEN_C")"
check "a poll cannot be scheduled" 400 "$code" "$(body)"

code="$(request POST /api/v1/posts "{\"body\":\"Launching soon, hello @$HANDLE_D #nexoralaunch\",\"audience\":\"PUBLIC\",\"scheduledFor\":\"$IN_10M\"}" "$TOKEN_C")"
check "the creator schedules a post ten minutes out" 201 "$code" "$(body)"
SCHED_1="$(json id <<<"$(body)")"
check "  state is SCHEDULED" SCHEDULED "$(json state <<<"$(body)")" "$(body)"
[[ -n "$(json scheduledFor <<<"$(body)")" ]] && ok "  scheduledFor is returned" || bad "  scheduledFor missing"
code="$(request GET "/api/v1/posts/$SCHED_1")"
check "  anonymous cannot read it" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$SCHED_1" "" "$TOKEN_D")"
check "  the mentioned friend cannot read it yet" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$SCHED_1" "" "$TOKEN_C")"
check "  its author can" 200 "$code" "$(body)"
request GET "/api/v1/posts/by/$ID_C?limit=50" "" "$TOKEN_D" >/dev/null
[[ " $(ids_of_array) " != *" $SCHED_1 "* ]] \
    && ok "  it is not on the author's public timeline" || bad "  it leaked onto the timeline"
code="$(request POST "/api/v1/posts/$SCHED_1/comments" '{"body":"early!"}' "$TOKEN_D")"
check "  nobody can comment on it yet" 404 "$code" "$(body)"
code="$(request PUT "/api/v1/reactions/POST/$SCHED_1" '{"reactionType":"LIKE"}' "$TOKEN_D")"
check "  nor react to it" 404 "$code" "$(body)"
mentions_before="$(psql_value "SELECT count(*) FROM notifications_notification WHERE recipient_id='$ID_D' AND category='MENTION'")"
check "  no mention notification at scheduling time" 0 "$mentions_before"
code="$(request PUT "/api/v1/posts/$SCHED_1/bookmark" '{}' "$TOKEN_D")"
check "  nor bookmark it" 404 "$code" "$(body)"
code="$(request POST "/api/v1/posts/$SCHED_1/share" '{"audience":"PUBLIC"}' "$TOKEN_D")"
check "  nor share it" 404 "$code" "$(body)"
request GET "/api/v1/posts/tagged/$ID_D" "" "$TOKEN_D" >/dev/null
[[ " $(ids_of_items) " != *" $SCHED_1 "* ]] && ok "  it is not on the mentioned account's tagged tab yet" \
    || bad "  the scheduled post leaked onto the tagged tab"
request POST "/api/v1/graph/follows/$ID_C" "" "$TOKEN_D" >/dev/null
sleep 3
request GET "/api/v1/feed/following?limit=50" "" "$TOKEN_D" >/dev/null
[[ " $(ids_of_items) " != *" $SCHED_1 "* ]] && ok "  it is not in a follower's feed yet" \
    || bad "  the scheduled post reached a follower's feed before publication"

code="$(request GET /api/v1/posts/scheduled "" "$TOKEN_C")"
check "the author lists their scheduled posts" 200 "$code" "$(body)"
[[ " $(ids_of_items) " == *" $SCHED_1 "* ]] && ok "  the post is listed" || bad "  the post is not listed"
code="$(request GET /api/v1/posts/scheduled "" "$TOKEN_D")"
[[ " $(ids_of_items) " != *" $SCHED_1 "* ]] && ok "  another account's list does not include it" \
    || bad "  another account sees it"
code="$(request PATCH "/api/v1/posts/$SCHED_1/schedule" "{\"scheduledFor\":\"$(iso_in 1200)\"}" "$TOKEN_D")"
check "another account cannot reschedule it" 403 "$code" "$(body)"
code="$(request PATCH "/api/v1/posts/$SCHED_1/schedule" "{\"scheduledFor\":\"$(iso_in 1200)\"}" "$TOKEN_C")"
check "the author reschedules it" 200 "$code" "$(body)"
code="$(request PATCH "/api/v1/posts/$SCHED_1/schedule" "{\"scheduledFor\":\"$(iso_in 30)\"}" "$TOKEN_C")"
check "  rescheduling into the next five minutes is 400" 400 "$code" "$(body)"
code="$(request PATCH "/api/v1/posts/$SCHED_1" '{"body":"Launching now, hello @'"$HANDLE_D"' #nexoralaunch"}' "$TOKEN_C")"
check "the author edits it while scheduled" 200 "$code" "$(body)"
check "  it is not marked edited" "" "$(json editedAt <<<"$(body)")" "$(body)"

# The publisher. The post is due in twenty minutes; rather than wait, move its time into the past in
# the database, as the clock would, and let the running publisher find it.
nexora_psql_raw -tAq -c "UPDATE posts_post SET scheduled_for = now() - interval '1 second' WHERE id='$SCHED_1'" >/dev/null
published=""
for _ in $(seq 1 45); do
  request GET "/api/v1/posts/$SCHED_1" "" "$TOKEN_D" >/dev/null
  if [[ "$(json state <<<"$(body)")" == "PUBLISHED" ]]; then published=yes; break; fi
  sleep 1
done
[[ -n "$published" ]] && ok "the publisher releases the due post and the friend can read it" \
    || bad "the due post was never published"
check "  scheduledFor is cleared" "" "$(json scheduledFor <<<"$(body)")" "$(body)"
sleep 4
mentions_after="$(psql_value "SELECT count(*) FROM notifications_notification WHERE recipient_id='$ID_D' AND category='MENTION'")"
check "  the mention notifies at publication, once" 1 "$mentions_after"
tag_count="$(psql_value "SELECT post_count FROM posts_hashtag WHERE tag='nexoralaunch'")"
[[ "${tag_count:-0}" -ge 1 ]] && ok "  its hashtag is registered at publication" || bad "  hashtag not registered"
code="$(request POST "/api/v1/posts/$SCHED_1/publish-now" "" "$TOKEN_C")"
check "  publishing it again is 404 — it is no longer scheduled" 404 "$code" "$(body)"
request GET "/api/v1/posts/tagged/$ID_D" "" "$TOKEN_D" >/dev/null
[[ " $(ids_of_items) " == *" $SCHED_1 "* ]] && ok "  once published it is on the mentioned account's tagged tab" \
    || bad "  the published post is missing from the tagged tab"
in_feed=""
for _ in $(seq 1 30); do
  request GET "/api/v1/feed/following?limit=50" "" "$TOKEN_D" >/dev/null
  if [[ " $(ids_of_items) " == *" $SCHED_1 "* ]]; then in_feed=yes; break; fi
  sleep 1
done
[[ -n "$in_feed" ]] && ok "  and fanned out to the follower's feed at publication" \
    || bad "  the published post never reached the follower's feed"

code="$(request POST /api/v1/posts "{\"body\":\"Second scheduled\",\"audience\":\"FOLLOWERS\",\"scheduledFor\":\"$IN_10M\"}" "$TOKEN_C")"
SCHED_2="$(json id <<<"$(body)")"
code="$(request POST "/api/v1/posts/$SCHED_2/publish-now" "" "$TOKEN_D")"
check "another account cannot publish it now" 403 "$code" "$(body)"
# A second creator: holding the scheduling permission is not the same as owning the post.
grant_role "$ID_E" CREATOR && ok "a second account is granted CREATOR" || bad "grant failed"
code="$(request PATCH "/api/v1/posts/$SCHED_2/schedule" "{\"scheduledFor\":\"$(iso_in 1800)\"}" "$TOKEN_E")"
check "  another creator cannot reschedule it (404, not 403)" 404 "$code" "$(body)"
code="$(request POST "/api/v1/posts/$SCHED_2/publish-now" "" "$TOKEN_E")"
check "  nor publish it now" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$SCHED_2" "" "$TOKEN_E")"
check "  nor read it" 404 "$code" "$(body)"
request GET /api/v1/posts/scheduled "" "$TOKEN_E" >/dev/null
[[ " $(ids_of_items) " != *" $SCHED_2 "* ]] && ok "  nor see it in their own scheduled list" \
    || bad "  another creator's scheduled list shows it"
code="$(request POST "/api/v1/posts/$SCHED_2/publish-now" "" "$TOKEN_C")"
check "the author publishes it now" 200 "$code" "$(body)"
check "  state is PUBLISHED" PUBLISHED "$(json state <<<"$(body)")" "$(body)"

code="$(request POST /api/v1/posts "{\"body\":\"Third scheduled\",\"audience\":\"PUBLIC\",\"scheduledFor\":\"$IN_10M\"}" "$TOKEN_C")"
SCHED_3="$(json id <<<"$(body)")"
code="$(request DELETE "/api/v1/posts/$SCHED_3" "" "$TOKEN_D")"
check "another account cannot delete a scheduled post" 404 "$code" "$(body)"
code="$(request DELETE "/api/v1/posts/$SCHED_3" "" "$TOKEN_C")"
check "the author deletes a scheduled post" 204 "$code" "$(body)"
nexora_psql_raw -tAq -c "UPDATE posts_post SET scheduled_for = now() - interval '1 second' WHERE id='$SCHED_3'" >/dev/null
sleep 20
check "  a deleted scheduled post is never published" SCHEDULED \
    "$(psql_value "SELECT state FROM posts_post WHERE id='$SCHED_3'")"

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
