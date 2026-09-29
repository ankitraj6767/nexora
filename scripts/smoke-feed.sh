#!/usr/bin/env bash
# End-to-end proof that the feed is real: a post travels from creation, through the
# transactional outbox, through the drain worker, into a follower's timeline, and out
# of the feed API with the privacy gate applied.
#
# That whole chain is the thing being tested. Before this existed the outbox was an
# append-only table nobody read and the four feed_* tables had no writer, so a "feed"
# built by querying posts directly would have proved nothing about either.
#
# Assertions chosen to catch the failures that look like successes:
#   - a post reaches a follower's feed only AFTER the drain runs, so the async path is
#     genuinely being exercised rather than a synchronous shortcut;
#   - FOLLOWING and FRIENDS are strictly chronological and are NOT reordered;
#   - a PRIVATE post reaches its own author's feed and nobody else's;
#   - a post that becomes invisible after fan-out disappears from the feed, proving the
#     timeline is a candidate set and not an authorization decision;
#   - "not interested" and "hide" have visible effect rather than recording a row and
#     doing nothing;
#   - HIDE_TOPIC returns 501 instead of pretending to work;
#   - the cursor does not repeat or skip items.
#
# Usage:
#   scripts/smoke-feed.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot31.log}"
SUFFIX="$(date +%s)"
PASSWORD="feed-pipeline-check-${SUFFIX}"

# The drain worker polls on a fixed delay (nexora.outbox.drain.interval-ms, 1s by
# default). Waiting a little longer than one interval is what makes the async path
# observable instead of racy.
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

body() { cat /tmp/nexora-feed-body.json 2>/dev/null; }

# Number of items in a feed response.
items() {
  python3 -c "
import json,sys
try: print(len(json.load(sys.stdin).get('items') or []))
except Exception: print(-1)" <<<"$(body)"
}

# Whether a feed response contains a given post id.
has_post() {
  python3 -c "
import json,sys
try:
    d = json.load(sys.stdin).get('items') or []
    print('yes' if any(p.get('id') == sys.argv[1] for p in d) else 'no')
except Exception: print('error')" "$1" <<<"$(body)"
}

# The ids in a feed response, space separated, in order.
ids_in_order() {
  python3 -c "
import json,sys
try: print(' '.join(p['id'] for p in (json.load(sys.stdin).get('items') or [])))
except Exception: print('')" <<<"$(body)"
}

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-feed-body.json -w '%{http_code}'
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
{"handle":"$handle","displayName":"Feed Probe","email":"$email",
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

# Creates a post and returns its id.
create_post() {
  local token="$1" text="$2" audience="$3"
  request POST /api/v1/posts \
      "{\"body\":\"$text\",\"audience\":\"$audience\"}" "$token" >/dev/null
  json id <<<"$(body)"
}

echo "Nexora feed pipeline smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts --------------------------------------------------------------

echo "setup"
HANDLE_A="feeda_${SUFFIX}"
HANDLE_B="feedb_${SUFFIX}"
HANDLE_C="feedc_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "feeda_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "feedb_${SUFFIX}@nexora.test")" || exit 1
TOKEN_C="$(register_account "$HANDLE_C" "feedc_${SUFFIX}@nexora.test")" || exit 1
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
code="$(request GET /api/v1/feed)"
check "the feed requires a token" 401 "$code" "$(body)"
code="$(request GET /api/v1/feed/following)"
check "so does /following" 401 "$code" "$(body)"
code="$(request POST /api/v1/feed/signals/HIDE_POST '{}')"
check "so does signalling" 401 "$code" "$(body)"

# --- an empty feed is empty, not an error ---------------------------------

echo
echo "a brand-new account"
code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "B's home feed reads" 200 "$code" "$(body)"
check "  and is empty" 0 "$(items)" "$(body)"
cursor="$(json nextCursor <<<"$(body)")"
[[ -z "$cursor" ]] && ok "  nextCursor is null, the end-of-feed signal" \
                   || bad "  nextCursor should be null, got $cursor"

# --- the author's own post reaches their own feed, via the outbox ----------

echo
echo "own post reaches own feed through the outbox"
POST_A1="$(create_post "$TOKEN_A" "A first public post. ${SUFFIX}" PUBLIC)"
[[ -n "$POST_A1" ]] && ok "A created a public post" || { bad "post creation failed"; exit 1; }

# Read before the drain has necessarily run. This is not asserted as empty on purpose:
# the drain interval is short and asserting "not yet there" would be a race. What the
# suite asserts is that it IS there after the wait, which is what proves the async path
# completes rather than that it is slow.
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed "" "$TOKEN_A")"
check "A's home feed reads" 200 "$code" "$(body)"
check "  and contains A's post after the drain" yes "$(has_post "$POST_A1")" "$(body)"
share="$(json followedSharePercent <<<"$(body)")"
check "  100% of the page is from followed/friend sources" 100 "$share" "$(body)"

code="$(request GET /api/v1/feed "" "$TOKEN_C")"
check "C, who follows nobody, still sees nothing" 0 "$(items)" "$(body)"

# --- fan-out to a follower ------------------------------------------------

echo
echo "fan-out to a follower"
code="$(request POST "/api/v1/graph/follows/$ID_A" "" "$TOKEN_B")"
check "B follows A" 200 "$code" "$(body)"

POST_A2="$(create_post "$TOKEN_A" "A post for followers. ${SUFFIX}" FOLLOWERS)"
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "B's home feed now reads" 200 "$code" "$(body)"
check "  and contains the post written after the follow" yes "$(has_post "$POST_A2")" "$(body)"
check "  but not the one written before it" no "$(has_post "$POST_A1")" "$(body)"

code="$(request GET /api/v1/feed "" "$TOKEN_C")"
check "C still sees nothing" 0 "$(items)" "$(body)"

# --- FOLLOWING is chronological and not reordered -------------------------

echo
echo "the following feed is chronological"
POST_A3="$(create_post "$TOKEN_A" "Third. ${SUFFIX}" PUBLIC)"
sleep 1
POST_A4="$(create_post "$TOKEN_A" "Fourth. ${SUFFIX}" PUBLIC)"
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed/following "" "$TOKEN_B")"
check "B reads the following feed" 200 "$code" "$(body)"
order="$(ids_in_order)"
newest="$(awk '{print $1}' <<<"$order")"
check "  newest post is first" "$POST_A4" "$newest" "$order"
second="$(awk '{print $2}' <<<"$order")"
check "  then the one before it" "$POST_A3" "$second" "$order"
version="$(json rankingVersion <<<"$(body)")"
check "  rankingVersion is 0, because this feed is unranked" 0 "$version" "$(body)"

code="$(request GET /api/v1/feed "" "$TOKEN_B")"
home_version="$(json rankingVersion <<<"$(body)")"
check "the home feed reports a ranking version" 1 "$home_version" "$(body)"

# --- a private post goes only to its author -------------------------------

echo
echo "a private post"
POST_PRIVATE="$(create_post "$TOKEN_A" "Only me. ${SUFFIX}" PRIVATE)"
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed "" "$TOKEN_A")"
check "A sees their own private post in their own feed" yes "$(has_post "$POST_PRIVATE")" "$(body)"
code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "  B, a follower, does not" no "$(has_post "$POST_PRIVATE")" "$(body)"

# --- the timeline is a candidate set, not an authorization decision -------
# This is the assertion that matters most. A post is fanned out, then made
# invisible. If the feed served it from the timeline row without re-checking, this
# is where the leak would show.

echo
echo "a post that becomes invisible after fan-out"
POST_NARROW="$(create_post "$TOKEN_A" "Public for now. ${SUFFIX}" PUBLIC)"
sleep "$DRAIN_WAIT"
code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "B can see it while it is public" yes "$(has_post "$POST_NARROW")" "$(body)"

code="$(request PATCH "/api/v1/posts/$POST_NARROW/audience" \
    '{"audience":"PRIVATE"}' "$TOKEN_A")"
check "A narrows it to PRIVATE" 200 "$code" "$(body)"

code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "  it leaves B's feed immediately, with no re-fan-out" no "$(has_post "$POST_NARROW")" "$(body)"
code="$(request GET /api/v1/feed "" "$TOKEN_A")"
check "  and A still sees it" yes "$(has_post "$POST_NARROW")" "$(body)"

echo
echo "a blocked author leaves the feed"
code="$(request POST "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_B")"
check "B blocks A" 204 "$code" "$(body)"
code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "  A's posts are gone from B's feed" no "$(has_post "$POST_A4")" "$(body)"

# Immediately, above, by the hydration gate. Asynchronously, here, by
# FeedRelationshipPurgeHandler consuming UserBlocked and deleting the rows outright. The wait
# is what makes the next few assertions deterministic rather than a race: without it the purge
# may or may not have run, and "did the rows come back" has no stable answer.
sleep "$DRAIN_WAIT"

request DELETE "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_B" >/dev/null
ok "B unblocks A"

# The block cascade destroyed the follow edge, so B has to follow again for the
# remaining assertions. That is the documented behaviour, not a workaround.
clear_rate_limits
request POST "/api/v1/graph/follows/$ID_A" "" "$TOKEN_B" >/dev/null
ok "B follows A again (the block cascade removed the edge)"
sleep "$DRAIN_WAIT"

# Unblocking is not undo, and this is the assertion that says so.
#
# The block deleted the timeline rows; a follow fans out future posts and never backfills past
# ones (asserted above: "but not the one written before it"). So everything A wrote before the
# block stays out of B's feed permanently, even though B follows A again and the posts are
# still readable one by one. That is a real, defensible product behaviour rather than an
# accident, and it is worth pinning: the alternative — resurrecting a blocked author's back
# catalogue into the feed the moment somebody gives them a second chance — is the surprising one.
code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "  re-following does not resurrect the purged rows" no "$(has_post "$POST_A4")" "$(body)"
code="$(request GET "/api/v1/posts/$POST_A4" "" "$TOKEN_B")"
check "  though the post is still readable directly" 200 "$code" "$(body)"

# --- the friends feed -----------------------------------------------------

echo
echo "the friends feed"
code="$(request GET /api/v1/feed/friends "" "$TOKEN_B")"
check "B reads the friends feed" 200 "$code" "$(body)"
check "  which is empty with no friendships" 0 "$(items)" "$(body)"

code="$(request POST "/api/v1/graph/friend-requests/$ID_B" "" "$TOKEN_A")"
check "A sends B a friend request" 201 "$code" "$(body)"
REQ_ID="$(json requestId <<<"$(body)")"
code="$(request POST "/api/v1/graph/friend-requests/$REQ_ID/accept" "" "$TOKEN_B")"
check "B accepts" 204 "$code" "$(body)"

POST_FRIENDS="$(create_post "$TOKEN_A" "Friends only feed post. ${SUFFIX}" FRIENDS)"
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed/friends "" "$TOKEN_B")"
check "  now the friends feed has A's post" yes "$(has_post "$POST_FRIENDS")" "$(body)"
code="$(request GET /api/v1/feed/friends "" "$TOKEN_C")"
check "  and C's friends feed is still empty" 0 "$(items)" "$(body)"

# --- negative signals have visible effect --------------------------------

echo
echo "not interested"
code="$(request POST /api/v1/feed/signals/NOT_INTERESTED \
    "{\"postId\":\"$POST_A4\",\"feedKind\":\"HOME\"}" "$TOKEN_B")"
check "B marks a post not interesting" 204 "$code" "$(body)"
code="$(request POST /api/v1/feed/signals/NOT_INTERESTED \
    "{\"postId\":\"$POST_A4\",\"feedKind\":\"HOME\"}" "$TOKEN_B")"
check "  and again, idempotently" 204 "$code" "$(body)"

echo
echo "hiding one post"

# A post written now, rather than one of A's earlier ones.
#
# This section used to hide POST_A3 and assert it was present "to begin with". That assertion
# was correct when it was written and became false when FeedRelationshipPurgeHandler was added:
# the block a few lines up deletes B's timeline rows for A, so POST_A3 is no longer a candidate
# and the precondition failed rather than the behaviour under test. Hiding needs a post that is
# genuinely in the feed, so the fix is to write one — not to relax the check, and not to make
# the follow backfill, which the script asserts elsewhere it must not do.
POST_HIDE="$(create_post "$TOKEN_A" "Hide me. ${SUFFIX}" PUBLIC)"
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "the post is in B's feed to begin with" yes "$(has_post "$POST_HIDE")" "$(body)"
code="$(request POST /api/v1/feed/signals/HIDE_POST \
    "{\"postId\":\"$POST_HIDE\"}" "$TOKEN_B")"
check "B hides it" 204 "$code" "$(body)"
code="$(request GET /api/v1/feed "" "$TOKEN_B")"
check "  it is gone from the home feed" no "$(has_post "$POST_HIDE")" "$(body)"
code="$(request GET /api/v1/feed/following "" "$TOKEN_B")"
check "  and from the following feed" no "$(has_post "$POST_HIDE")" "$(body)"
code="$(request GET "/api/v1/posts/$POST_HIDE" "" "$TOKEN_B")"
check "  but the post itself is still readable directly" 200 "$code" "$(body)"

echo
echo "hiding an author"
code="$(request POST /api/v1/feed/signals/HIDE_AUTHOR \
    "{\"authorId\":\"$ID_A\"}" "$TOKEN_B")"
check "B hides A from their feed" 204 "$code" "$(body)"
code="$(request GET /api/v1/feed "" "$TOKEN_B")"
# POST_FRIENDS rather than POST_A4: POST_A4 left the feed with the block purge, so asserting its
# absence here would pass without HIDE_AUTHOR doing anything. POST_FRIENDS was fanned out after
# the re-follow and was in the page a moment ago, so its absence is caused by the signal.
check "  every post by A is gone" no "$(has_post "$POST_FRIENDS")" "$(body)"
check "  leaving an empty feed" 0 "$(items)" "$(body)"
code="$(request GET "/api/v1/graph/relationship/$ID_A" "" "$TOKEN_B")"
following="$(json following <<<"$(body)")"
check "  but hiding is not unfollowing" True "$following" "$(body)"

# --- signals that must be refused ---------------------------------------

echo
echo "signals that must be refused"
code="$(request POST /api/v1/feed/signals/HIDE_TOPIC \
    '{"postId":null}' "$TOKEN_B")"
check "HIDE_TOPIC is 501, not a silent no-op" 501 "$code" "$(body)"

code="$(request POST /api/v1/feed/signals/HIDE_POST \
    "{\"postId\":\"$POST_PRIVATE\"}" "$TOKEN_B")"
check "signalling on an invisible post is 404" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  code is POST_NOT_FOUND, so it is not an existence oracle" \
      POST_NOT_FOUND "$err" "$(body)"

code="$(request POST /api/v1/feed/signals/HIDE_AUTHOR \
    "{\"authorId\":\"$ID_A\"}" "$TOKEN_A")"
check "hiding yourself is 400" 400 "$code" "$(body)"

code="$(request POST /api/v1/feed/signals/NOT_A_SIGNAL \
    "{\"postId\":\"$POST_A4\"}" "$TOKEN_B")"
check "an unknown signal is 400" 400 "$code" "$(body)"

code="$(request POST /api/v1/feed/signals/HIDE_AUTHOR '{}' "$TOKEN_C")"
check "HIDE_AUTHOR with neither post nor author is 400" 400 "$code" "$(body)"

# --- cursor pagination --------------------------------------------------

echo
echo "cursor pagination"
for n in 1 2 3 4 5; do
  create_post "$TOKEN_C" "C paging post $n. ${SUFFIX}" PUBLIC >/dev/null
  sleep 1
done
sleep "$DRAIN_WAIT"

code="$(request GET "/api/v1/feed?limit=2" "" "$TOKEN_C")"
check "C reads a page of 2" 200 "$code" "$(body)"
check "  and gets 2" 2 "$(items)" "$(body)"
page1="$(ids_in_order)"
cursor="$(json nextCursor <<<"$(body)")"
[[ -n "$cursor" ]] && ok "  with a cursor" || bad "  no cursor returned"

code="$(request GET "/api/v1/feed?limit=2&before=$cursor" "" "$TOKEN_C")"
check "the next page reads" 200 "$code" "$(body)"
page2="$(ids_in_order)"
overlap="$(python3 -c "
import sys
a=set(sys.argv[1].split()); b=set(sys.argv[2].split())
print(len(a & b))" "$page1" "$page2")"
check "  and does not repeat anything from page 1" 0 "$overlap" "$page1 | $page2"

# --- ranking inputs that used to be constants ---------------------------
#
# Two of the ranker's nine terms were fed literal constants until V1019, and both
# failures were invisible: the feed still returned a sensible-looking order because
# freshness and relationship carried it.
#
#   engagementQuality read reactionCount/commentCount, and FeedService passed 0/0.
#   contentQuality's only signal is "has any engagement", so it was pinned to its
#   no-engagement branch by the same zeros.
#   repetition applied a 0.8 penalty to an already-seen post, and `seen` was a
#   hardcoded false — feed_seen_marker had no writer and no reader at all.
#
# These assertions are built so that reverting either fix flips an ORDER, which is
# the only way to observe a scoring term from outside. Fresh accounts, because the
# ones above have been blocked, hidden and befriended by this point and every one of
# those changes a ranking input.
#
# Why two different authors: the repetition term also penalises a second post by an
# author already in the page (0.35 each), which is larger than the engagement gain a
# couple of reactions produce. Same-author ordering therefore cannot isolate
# engagement. With one post each from two equally-followed authors, both carry
# relationshipStrength 0.5 and zero author-repetition, so engagement and seen are the
# only terms that differ.

echo
echo "engagement and seen markers actually reach the ranker"

HANDLE_V="feedv_${SUFFIX}"
HANDLE_P="feedp_${SUFFIX}"
HANDLE_Q="feedq_${SUFFIX}"
TOKEN_V="$(register_account "$HANDLE_V" "feedv_${SUFFIX}@nexora.test")" || exit 1
TOKEN_P="$(register_account "$HANDLE_P" "feedp_${SUFFIX}@nexora.test")" || exit 1
TOKEN_Q="$(register_account "$HANDLE_Q" "feedq_${SUFFIX}@nexora.test")" || exit 1
request GET /api/v1/users/me "" "$TOKEN_P" >/dev/null; ID_P="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_Q" >/dev/null; ID_Q="$(json userId <<<"$(body)")"
ok "registered a viewer and two authors"
clear_rate_limits

code="$(request POST "/api/v1/graph/follows/$ID_P" "" "$TOKEN_V")"
check "V follows P" 200 "$code" "$(body)"
code="$(request POST "/api/v1/graph/follows/$ID_Q" "" "$TOKEN_V")"
check "V follows Q" 200 "$code" "$(body)"

# P posts first, so Q's post is strictly fresher. Freshness has an 8-hour half-life,
# so two seconds is worth about 0.00005 — far less than one reaction — which is what
# makes the flip below attributable to engagement rather than to timing.
POST_P="$(create_post "$TOKEN_P" "P post for ranking. ${SUFFIX}" PUBLIC)"
sleep 2
POST_Q="$(create_post "$TOKEN_Q" "Q post for ranking. ${SUFFIX}" PUBLIC)"
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed "" "$TOKEN_V")"
check "V's home feed reads" 200 "$code" "$(body)"
order="$(ids_in_order)"
check "  the newer post leads while neither has engagement" "$POST_Q" \
  "$(awk '{print $1}' <<<"$order")" "$order"

# Two reactions on the OLDER post. Worth about +0.073 from engagementQuality and
# +0.12 from contentQuality crossing into its any-engagement branch — together far
# more than the freshness gap.
code="$(request PUT "/api/v1/reactions/POST/$POST_P" '{"reactionType":"LIKE"}' "$TOKEN_V")"
check "V reacts to the older post" 200 "$code" "$(body)"
code="$(request PUT "/api/v1/reactions/POST/$POST_P" '{"reactionType":"LIKE"}' "$TOKEN_Q")"
check "  and so does Q" 200 "$code" "$(body)"
sleep "$DRAIN_WAIT"

code="$(request GET /api/v1/feed "" "$TOKEN_V")"
order="$(ids_in_order)"
check "  ENGAGEMENT now lifts it above the fresher one" "$POST_P" \
  "$(awk '{print $1}' <<<"$order")" "$order"

# The counts are cached on the timeline row, so the same lift must survive a plain
# re-read with no reaction in between. If the ranker were somehow reading them live
# this would still pass; if the cache were never written, the previous assertion
# would already have failed. Together they pin the write and the read.
code="$(request GET /api/v1/feed "" "$TOKEN_V")"
check "  and again on a second read, from the cached counts" "$POST_P" \
  "$(awk '{print $1}' <<<"$(ids_in_order)")" "$(ids_in_order)"

# Now report the promoted post as seen. The repetition penalty is 0.9 x 0.8 = 0.72,
# which is larger than the ~0.19 engagement lift, so the order must flip back.
code="$(request POST /api/v1/feed/impressions "{\"postIds\":[\"$POST_P\"]}" "$TOKEN_V")"
check "V reports the post as seen" 204 "$code" "$(body)"

code="$(request GET /api/v1/feed "" "$TOKEN_V")"
order="$(ids_in_order)"
check "  SEEN pushes it back below the fresher one" "$POST_Q" \
  "$(awk '{print $1}' <<<"$order")" "$order"
# Deprioritised, never removed. A feed that dropped everything scrolled past would
# empty itself on refresh, and this is the assertion that keeps the penalty a penalty.
check "  but it is still in the feed, not filtered out" yes "$(has_post "$POST_P")" "$(body)"

# Idempotent, so a client retrying a batch on a flaky connection does not double the
# penalty for one impression.
code="$(request POST /api/v1/feed/impressions "{\"postIds\":[\"$POST_P\",\"$POST_P\"]}" "$TOKEN_V")"
check "reporting the same post twice is accepted" 204 "$code" "$(body)"

code="$(request POST /api/v1/feed/impressions '{"postIds":[]}' "$TOKEN_V")"
check "an empty batch is accepted, not an error" 204 "$code" "$(body)"

code="$(request POST /api/v1/feed/impressions "" "$TOKEN_V")"
check "so is no body at all" 204 "$code" "$(body)"

# Bounded, because an unbounded batch is a cheap way to fill a disk with rows nobody
# reads back. Refused rather than truncated: a client over the limit needs to know its
# reports are incomplete.
BIG_BATCH="$(python3 -c "
import json, uuid
print(json.dumps({'postIds': [str(uuid.uuid4()) for _ in range(201)]}))")"
code="$(request POST /api/v1/feed/impressions "$BIG_BATCH" "$TOKEN_V")"
check "an oversized batch is refused" 400 "$code" "$(body)"
check "  as TOO_MANY, naming the field" TOO_MANY \
  "$(python3 -c "
import json,sys
try: d = json.load(open('/tmp/nexora-feed-body.json'))
except Exception: sys.exit(0)
details = (d.get('error') or {}).get('details') or []
print(details[0].get('code','') if details else '')")" "$(body)"

code="$(request POST /api/v1/feed/impressions "{\"postIds\":[\"$POST_P\"]}")"
check "impressions require a token" 401 "$code" "$(body)"

# ===========================================================================
# Communities feed, discover, hashtag follows, interests and the interest term
# ===========================================================================

post_json() {
  local token="$1" payload="$2"
  request POST /api/v1/posts "$payload" "$token" >/dev/null
  json id <<<"$(body)"
}
has_item() {
  python3 -c "
import json,sys
try: print('yes' if any(p.get('id')==sys.argv[1] for p in (json.load(sys.stdin).get('items') or [])) else 'no')
except Exception: print('error')" "$1" <<<"$(body)"
}
position_of() {
  python3 -c "
import json,sys
try:
    ids=[p.get('id') for p in (json.load(sys.stdin).get('items') or [])]
    print(ids.index(sys.argv[1]) if sys.argv[1] in ids else -1)
except Exception: print(-1)" "$1" <<<"$(body)"
}

echo
echo "more accounts"
H_OWNER="feedown_${SUFFIX}"; H_MEM="feedmem_${SUFFIX}"; H_OUT="feedout_${SUFFIX}"; H_MUTED="feedmute_${SUFFIX}"
T_OWNER="$(register_account "$H_OWNER" "feedown_${SUFFIX}@nexora.test")" || exit 1
T_MEM="$(register_account "$H_MEM" "feedmem_${SUFFIX}@nexora.test")" || exit 1
T_OUT="$(register_account "$H_OUT" "feedout_${SUFFIX}@nexora.test")" || exit 1
T_MUTED="$(register_account "$H_MUTED" "feedmute_${SUFFIX}@nexora.test")" || exit 1
request GET /api/v1/users/me "" "$T_OWNER" >/dev/null; ID_OWNER="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$T_MEM" >/dev/null; ID_MEM="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$T_OUT" >/dev/null; ID_OUT="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$T_MUTED" >/dev/null; ID_MUTED="$(json userId <<<"$(body)")"
[[ -n "$ID_OWNER" && -n "$ID_MEM" && -n "$ID_OUT" && -n "$ID_MUTED" ]] && ok "four more accounts" || bad "setup failed"
clear_rate_limits

# --- communities feed -------------------------------------------------------

echo
echo "communities feed"
code="$(request GET /api/v1/feed/communities)"
check "the communities feed requires a token" 401 "$code" "$(body)"
code="$(request POST /api/v1/communities "{\"slug\":\"feedroom${SUFFIX}\",\"name\":\"Feed Room ${SUFFIX}\",
  \"description\":\"For the feed suite.\",\"visibility\":\"PUBLIC\",\"category\":\"general\",
  \"approvalRequired\":false,\"memberInviteEnabled\":true}" "$T_OWNER")"
check "the owner creates a public community" 201 "$code" "$(body)"
ROOM="$(json id <<<"$(body)")"
code="$(request POST "/api/v1/communities/$ROOM/join" '{}' "$T_MEM")"
check "a member joins it" 200 "$code" "$(body)"
ROOM_POST="$(post_json "$T_OWNER" "{\"body\":\"In the room ${SUFFIX}\",\"audience\":\"PUBLIC\",\"communityId\":\"$ROOM\"}")"
ROOM_FRIENDS="$(post_json "$T_OWNER" "{\"body\":\"Friends in the room ${SUFFIX}\",\"audience\":\"FRIENDS\",\"communityId\":\"$ROOM\"}")"
[[ -n "$ROOM_POST" && -n "$ROOM_FRIENDS" ]] && ok "the owner posts into the community" || bad "community post failed"
code="$(request GET /api/v1/feed/communities "" "$T_MEM")"
check "the member's communities feed answers" 200 "$code" "$(body)"
check "  kind is COMMUNITIES" COMMUNITIES "$(json kind <<<"$(body)")"
check "  it carries the community post" yes "$(has_item "$ROOM_POST")"
check "  but not a post whose audience excludes them" no "$(has_item "$ROOM_FRIENDS")"
check "  rankingVersion is 0 — this feed is not ranked" 0 "$(json rankingVersion <<<"$(body)")"
check "  followedSharePercent is 0 — rooms, not follows" 0 "$(json followedSharePercent <<<"$(body)")"
code="$(request GET /api/v1/feed/communities "" "$T_OUT")"
check "a non-member's communities feed answers" 200 "$code" "$(body)"
check "  and does not carry the post" no "$(has_item "$ROOM_POST")"
code="$(request POST "/api/v1/communities/$ROOM/leave" '{}' "$T_MEM")"
check "the member leaves" 204 "$code" "$(body)"
request GET /api/v1/feed/communities "" "$T_MEM" >/dev/null
check "  and the post leaves their communities feed at once" no "$(has_item "$ROOM_POST")"
check "  an empty communities feed still reports followedSharePercent 0" 0 "$(json followedSharePercent <<<"$(body)")"

# --- discover ---------------------------------------------------------------

echo
echo "discover"
code="$(request GET /api/v1/feed/discover)"
check "discover requires a token" 401 "$code" "$(body)"
DISC_OUT="$(post_json "$T_OUT" "{\"body\":\"Discoverable ${SUFFIX} #disc${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
DISC_OUT_F="$(post_json "$T_OUT" "{\"body\":\"Followers only ${SUFFIX}\",\"audience\":\"FOLLOWERS\"}")"
DISC_MUTED="$(post_json "$T_MUTED" "{\"body\":\"Muted author ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
DISC_OWN="$(post_json "$T_MEM" "{\"body\":\"My own ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
DISC_FOLLOWED="$(post_json "$T_OWNER" "{\"body\":\"Followed author ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
for p in "$DISC_OUT" "$DISC_MUTED" "$DISC_OWN" "$DISC_FOLLOWED"; do
  request PUT "/api/v1/reactions/POST/$p" '{"reactionType":"LIKE"}' "$TOKEN_C" >/dev/null
done
request POST "/api/v1/graph/follows/$ID_OWNER" "" "$T_MEM" >/dev/null
code="$(request POST "/api/v1/graph/mutes/$ID_MUTED" "" "$T_MEM")"
[[ "$code" == 2* ]] && ok "the viewer follows one author and mutes another" || bad "mute failed: $code"
code="$(request GET "/api/v1/feed/discover?limit=50" "" "$T_MEM")"
check "discover answers" 200 "$code" "$(body)"
check "  kind is DISCOVER" DISCOVER "$(json kind <<<"$(body)")"
check "  it recommends a public post by somebody they do not follow" yes "$(has_item "$DISC_OUT")"
check "  never a non-public post" no "$(has_item "$DISC_OUT_F")"
check "  never their own post" no "$(has_item "$DISC_OWN")"
check "  never a followed author" no "$(has_item "$DISC_FOLLOWED")"
check "  never a muted author" no "$(has_item "$DISC_MUTED")"
check "  followedSharePercent is 0" 0 "$(json followedSharePercent <<<"$(body)")"
code="$(request POST "/api/v1/graph/blocks/$ID_OUT" "" "$T_MEM")"
check "the viewer blocks the recommended author" 204 "$code" "$(body)"
request GET "/api/v1/feed/discover?limit=50" "" "$T_MEM" >/dev/null
check "  who then leaves discover" no "$(has_item "$DISC_OUT")"
request GET "/api/v1/feed/discover?limit=50" "" "$T_OUT" >/dev/null
check "  in both directions" no "$(has_item "$DISC_OWN")"
request DELETE "/api/v1/graph/blocks/$ID_OUT" "" "$T_MEM" >/dev/null
code="$(request POST /api/v1/feed/signals/HIDE_AUTHOR "{\"authorId\":\"$ID_OUT\"}" "$T_MEM")"
check "the viewer hides the author from their feed" 204 "$code" "$(body)"
request GET "/api/v1/feed/discover?limit=50" "" "$T_MEM" >/dev/null
check "  and discover honours it" no "$(has_item "$DISC_OUT")"

# Hidden posts and "not interested" authors. Two posts each, so the effect on the *other* post shows whether
# the signal acts on the post or on its author.
H_NI="feedni_${SUFFIX}"; H_HP="feedhp_${SUFFIX}"
T_NI="$(register_account "$H_NI" "feedni_${SUFFIX}@nexora.test")" || exit 1
T_HP="$(register_account "$H_HP" "feedhp_${SUFFIX}@nexora.test")" || exit 1
clear_rate_limits
DISC_NI_1="$(post_json "$T_NI" "{\"body\":\"Not for me ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
DISC_NI_2="$(post_json "$T_NI" "{\"body\":\"Also not for me ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
DISC_HP_1="$(post_json "$T_HP" "{\"body\":\"Hide this one ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
DISC_HP_2="$(post_json "$T_HP" "{\"body\":\"Keep this one ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
for p in "$DISC_NI_1" "$DISC_NI_2" "$DISC_HP_1" "$DISC_HP_2"; do
  request PUT "/api/v1/reactions/POST/$p" '{"reactionType":"LIKE"}' "$TOKEN_C" >/dev/null
done
code="$(request GET "/api/v1/feed/discover?limit=50" "" "$T_MEM")"
check "discover carries two new authors' posts" "yes yes" "$(has_item "$DISC_NI_1") $(has_item "$DISC_HP_1")"
# 3 since the recommended-posts pipeline (PostRecommendationRanker.VERSION) orders Discover. 2 is
# DiscoverRanker's velocity window, which is now only the fallback: seeing 2 here means the pipeline failed
# (nexora.feed.discover.fallback) or was switched off (nexora.recommendations.posts.enabled=false).
check "  rankingVersion names the discover formula" 3 "$(json rankingVersion <<<"$(body)")"
code="$(request POST /api/v1/feed/signals/NOT_INTERESTED "{\"postId\":\"$DISC_NI_1\",\"feedKind\":\"DISCOVER\"}" "$T_MEM")"
check "the viewer marks one post not interesting" 204 "$code" "$(body)"
code="$(request POST /api/v1/feed/signals/HIDE_POST "{\"postId\":\"$DISC_HP_1\",\"feedKind\":\"DISCOVER\"}" "$T_MEM")"
check "and hides another" 204 "$code" "$(body)"
request GET "/api/v1/feed/discover?limit=50" "" "$T_MEM" >/dev/null
check "  the not-interesting post leaves discover" no "$(has_item "$DISC_NI_1")"
check "  and so does the rest of that author's work (an exclusion here, not a demotion)" no "$(has_item "$DISC_NI_2")"
check "  the hidden post leaves discover" no "$(has_item "$DISC_HP_1")"
check "  but its author's other post stays" yes "$(has_item "$DISC_HP_2")"
request GET "/api/v1/feed/discover?limit=50" "" "$T_OUT" >/dev/null
check "  another viewer is unaffected" yes "$(has_item "$DISC_NI_1")"

# --- hashtag follows --------------------------------------------------------

echo
echo "hashtag follows"
TAG="smoketag${SUFFIX}"
code="$(request PUT "/api/v1/hashtags/$TAG/follow")"
check "following a tag requires a token" 401 "$code" "$(body)"
code="$(request PUT "/api/v1/hashtags/Cricket${SUFFIX}x/follow" "" "$T_MEM")"
check "following normalises case" "cricket${SUFFIX}x" "$(json tag <<<"$(body)")" "$(body)"
code="$(request PUT "/api/v1/hashtags/$TAG/follow" "" "$T_MEM")"
check "the viewer follows a tag nobody has used yet" 200 "$code" "$(body)"
check "  following is true" True "$(json following <<<"$(body)")"
code="$(request PUT "/api/v1/hashtags/$TAG/follow" "" "$T_MEM")"
check "  following twice is idempotent" 200 "$code" "$(body)"
code="$(request PUT "/api/v1/hashtags/2026/follow" "" "$T_MEM")"
check "a digits-only tag is 400" 400 "$code" "$(body)"
code="$(request PUT "/api/v1/hashtags/world-cup/follow" "" "$T_MEM")"
check "a tag the scanner would only partly accept is 400" 400 "$code" "$(body)"
code="$(request GET "/api/v1/users/me/hashtags?limit=1" "" "$T_MEM")"
check "the viewer lists their tags" 200 "$code" "$(body)"
check "  newest first" "$TAG" "$(python3 -c "import json,sys; print(json.load(sys.stdin)['items'][0]['tag'])" <<<"$(body)")"
HCUR="$(json nextCursor <<<"$(body)")"
[[ -n "$HCUR" ]] && ok "  a cursor for the second tag" || bad "  no cursor"
code="$(request GET "/api/v1/users/me/hashtags?limit=1&cursor=$HCUR" "" "$T_MEM")"
check "  page two" "cricket${SUFFIX}x" "$(python3 -c "import json,sys; print(json.load(sys.stdin)['items'][0]['tag'])" <<<"$(body)")"
code="$(request GET "/api/v1/users/me/hashtags?limit=1&cursor=$HCUR" "" "$T_OUT")"
check "  another account cannot use that cursor" 400 "$code" "$(body)"
request GET "/api/v1/users/me/hashtags" "" "$T_OUT" >/dev/null
check "  nor sees the viewer's tags" 0 "$(python3 -c "import json,sys; print(len(json.load(sys.stdin)['items']))" <<<"$(body)")"
nexora_psql_raw -tAq -c "UPDATE posts_hashtag SET blocked = true WHERE tag = 'blocked${SUFFIX}'" >/dev/null
nexora_psql_raw -tAq -c "INSERT INTO posts_hashtag (tag, blocked) VALUES ('blocked${SUFFIX}', true) ON CONFLICT (tag) DO UPDATE SET blocked = true" >/dev/null
code="$(request PUT "/api/v1/hashtags/blocked${SUFFIX}/follow" "" "$T_MEM")"
check "a tag T&S has blocked cannot be followed" 404 "$code" "$(body)"
code="$(request DELETE "/api/v1/hashtags/cricket${SUFFIX}x/follow" "" "$T_MEM")"
check "unfollowing answers with the new state" False "$(json following <<<"$(body)")" "$(body)"

# --- interests --------------------------------------------------------------

echo
echo "interests"
code="$(request GET /api/v1/interests)"
check "the vocabulary is readable anonymously" 200 "$code" "$(body)"
vocab_size="$(python3 -c "import json,sys; print(len(json.load(sys.stdin)))" <<<"$(body)")"
[[ "$vocab_size" -ge 30 ]] && ok "  it has the seeded topics ($vocab_size)" || bad "  vocabulary too small: $vocab_size"
cricket_tags="$(python3 -c "import json,sys; print(','.join(next(t['hashtags'] for t in json.load(sys.stdin) if t['key']=='cricket')))" <<<"$(body)")"
[[ ",$cricket_tags," == *",ipl,"* ]] && ok "  cricket covers #ipl" || bad "  cricket mapping missing: $cricket_tags"
code="$(request GET /api/v1/users/me/interests)"
check "the viewer's own interests require a token" 401 "$code" "$(body)"
code="$(request PUT /api/v1/users/me/interests '{"keys":["cricket","MUSIC","cricket"]}' "$T_MEM")"
check "the viewer chooses interests" 200 "$code" "$(body)"
check "  duplicates collapse and case folds" 2 "$(python3 -c "import json,sys; print(len(json.load(sys.stdin)['interests']))" <<<"$(body)")"
check "  the cap is published" 30 "$(json maxInterests <<<"$(body)")"
code="$(request PUT /api/v1/users/me/interests '{"keys":["cricket","not-a-topic"]}' "$T_MEM")"
check "an unknown interest refuses the whole request" 400 "$code" "$(body)"
request GET /api/v1/users/me/interests "" "$T_MEM" >/dev/null
check "  and changes nothing" 2 "$(python3 -c "import json,sys; print(len(json.load(sys.stdin)['interests']))" <<<"$(body)")"
many="$(python3 -c "import json; print(json.dumps({'keys':['k%d'%i for i in range(31)]}))")"
code="$(request PUT /api/v1/users/me/interests "$many" "$T_MEM")"
check "more than 30 is 400" 400 "$code" "$(body)"
request GET /api/v1/users/me/interests "" "$T_OUT" >/dev/null
check "another account's interests are its own" 0 "$(python3 -c "import json,sys; print(len(json.load(sys.stdin)['interests']))" <<<"$(body)")"
code="$(request GET /api/v1/recommendations/topics "" "$T_MEM")"
check "topic suggestions answer instead of 501" 200 "$code" "$(body)"
suggested_keys="$(python3 -c "
import json,sys
print(len(json.load(sys.stdin)))" <<<"$(body)")"
[[ "$suggested_keys" -ge 1 ]] && ok "  with at least one suggestion" || bad "  no suggestions"
request PUT /api/v1/hashtags/football/follow "" "$T_OUT" >/dev/null
request PUT /api/v1/hashtags/isl/follow "" "$T_OUT" >/dev/null
request GET /api/v1/recommendations/topics "" "$T_OUT" >/dev/null
check "  a topic whose tags the viewer follows is suggested first" MATCHES_INTEREST "$(python3 -c "import json,sys; print(json.load(sys.stdin)[0]['reasonCode'])" <<<"$(body)")"

# --- the interest term in the ranked feed -----------------------------------

echo
echo "interest in the ranked home feed"
code="$(request POST "/api/v1/graph/follows/$ID_OWNER" "" "$T_OUT")"
TAGGED="$(post_json "$T_OWNER" "{\"body\":\"Match day #interest${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
sleep 1
PLAIN="$(post_json "$T_OWNER" "{\"body\":\"An ordinary post ${SUFFIX}\",\"audience\":\"PUBLIC\"}")"
sleep "$DRAIN_WAIT"
request GET /api/v1/feed "" "$T_OUT" >/dev/null
before_tagged="$(position_of "$TAGGED")"; before_plain="$(position_of "$PLAIN")"
[[ "$before_plain" -ge 0 && "$before_tagged" -gt "$before_plain" ]] \
    && ok "without an interest, the newer post leads ($before_plain before $before_tagged)" \
    || bad "unexpected baseline order: plain=$before_plain tagged=$before_tagged"
request PUT "/api/v1/hashtags/interest${SUFFIX}/follow" "" "$T_OUT" >/dev/null
request GET /api/v1/feed "" "$T_OUT" >/dev/null
after_tagged="$(position_of "$TAGGED")"; after_plain="$(position_of "$PLAIN")"
[[ "$after_tagged" -ge 0 && "$after_tagged" -lt "$after_plain" ]] \
    && ok "following the tag lifts the older tagged post above it ($after_tagged before $after_plain)" \
    || bad "the interest term did not move the order: tagged=$after_tagged plain=$after_plain"

# --- summary ------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
