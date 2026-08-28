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

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
