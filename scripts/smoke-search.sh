#!/usr/bin/env bash
# End-to-end proof that search finds what it should and hides what it must.
#
# The assertions target the failures that a search implementation actually has, all
# of which look like a working feature from the outside:
#
#   - the index is a PROJECTION, so the interesting question is whether the privacy
#     gate runs over its output. A FRIENDS post must be absent for a stranger and
#     present for a friend, from the same index row;
#   - PROFILE_SEARCHABILITY must be applied at QUERY time. Setting it to NO_ONE must
#     take a person out of results immediately, not after something re-indexes them —
#     an index-time filter passes a naive test and fails this one;
#   - a block must remove both directions from each other's results, because search is
#     the surface where a blocked account is most likely to resurface;
#   - a PRIVATE post must never be indexed at all;
#   - a suspended or deactivated account must LEAVE the index, which needs a
#     reconciliation loop rather than only events;
#   - trending must be empty with a null computedAt rather than backfilled from raw
#     popularity, which would look identical and mean nothing;
#   - the recent-search list must be per-account and erasable.
#
# Usage:
#   scripts/smoke-search.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nexora-api.log}"
SUFFIX="$(date +%s)"
PASSWORD="search-index-check-${SUFFIX}"

# A nonsense token that cannot collide with anything else in the database, so a match
# is unambiguously ours. Real words would match other suites' fixtures.
TOKEN="zqxwv${SUFFIX}"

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
    if isinstance(d, list):
        try: d = d[int(part)]
        except Exception: d = None
    else:
        d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

body() { cat /tmp/nexora-search-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-search-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

register_account() {
  local handle="$1" email="$2" display="$3"
  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"$display","email":"$email",
 "password":"$PASSWORD","birthDate":"1991-07-04","region":"IN",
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

# hits_contain <needle> — true when the last response's results contain an id or handle.
hits_contain() {
  python3 -c "
import json,sys
needle = sys.argv[1]
try: d = json.load(sys.stdin)
except Exception: sys.exit(1)
for hit in (d.get('results') or []):
    if needle in (str(hit.get('id')), str(hit.get('handle')), str(hit.get('title'))):
        sys.exit(0)
sys.exit(1)" "$1" < /tmp/nexora-search-body.json
}

hit_count() {
  python3 -c "
import json,sys
try: print(len(json.load(sys.stdin).get('results') or []))
except Exception: print(-1)" < /tmp/nexora-search-body.json
}

# wait_indexed <query> <needle> <token> — polls until the reconciliation loop has the
# document, or gives up. Polling rather than sleeping a fixed amount: the loop's
# interval is configuration, and a hardcoded sleep would be a test that fails when
# somebody tunes it.
wait_indexed() {
  local query="$1" needle="$2" token="${3:-}"
  for _ in $(seq 1 40); do
    request GET "/api/v1/search/users?q=$query" '' "$token" >/dev/null
    if hits_contain "$needle"; then return 0; fi
    sleep 1
  done
  return 1
}

echo "Nexora search smoke test"
echo "  base     : $BASE"
echo "  app log  : $APP_LOG"
echo "  postgres : $(nexora_pg_describe)"
echo "  token    : $TOKEN"
echo

# --- accounts --------------------------------------------------------------

echo "accounts"
HANDLE_A="srch${TOKEN}a"
HANDLE_B="srch${TOKEN}b"
HANDLE_C="srch${TOKEN}c"
TOKEN_A="$(register_account "$HANDLE_A" "srcha_${SUFFIX}@nexora.test" "Alpha ${TOKEN} Finder")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "srchb_${SUFFIX}@nexora.test" "Beta ${TOKEN} Seeker")" || exit 1
TOKEN_C="$(register_account "$HANDLE_C" "srchc_${SUFFIX}@nexora.test" "Gamma ${TOKEN} Hidden")" || exit 1
ok "registered three accounts"

request GET /api/v1/users/me '' "$TOKEN_A" >/dev/null; ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me '' "$TOKEN_B" >/dev/null; ID_B="$(json userId <<<"$(body)")"
request GET /api/v1/users/me '' "$TOKEN_C" >/dev/null; ID_C="$(json userId <<<"$(body)")"
[[ -n "$ID_A" && -n "$ID_B" && -n "$ID_C" ]] && ok "resolved all three ids" || bad "could not resolve ids"
echo

# --- validation, before anything is indexed -------------------------------

echo "query validation"
code="$(request GET "/api/v1/search/users?q=a" '' "$TOKEN_B")"
check "single-character query refused" 400 "$code" "$(body)"
check "  field code is TOO_SHORT" "TOO_SHORT" \
    "$(json error.details.0.code <<<"$(body)")" "$(body)"

LONG="$(python3 -c "print('x' * 201)")"
code="$(request GET "/api/v1/search/users?q=$LONG" '' "$TOKEN_B")"
check "over-long query refused" 400 "$code" "$(body)"

# A bare wildcard must not become "return the index". The parameter is bound, so this
# is not injection — it is the LIKE pattern being built from raw input.
code="$(request GET "/api/v1/search/users?q=%25%25" '' "$TOKEN_B")"
check "wildcard-only query is accepted but matches nothing" 200 "$code" "$(body)"
check "  '%%' returns no hits rather than the whole index" 0 "$(hit_count)"
echo

# --- people search --------------------------------------------------------

echo "people search"
if wait_indexed "$TOKEN" "$HANDLE_A" "$TOKEN_B"; then
  ok "reconciliation loop indexed a new account without an event"
else
  bad "account never appeared in search (reconciliation loop not indexing)"
fi

# Wait for C as well, and not as belt-and-braces: the assertions below assert on A *and*
# C, and waiting only for A made this suite depend on the two accounts landing in the same
# reconciliation batch. They usually did, which is the worst kind of dependency — it held
# until the number of accounts in the development database changed, and then failed as
# "C missed" plus a cascading "C did not come back", both of which read as a broken
# searchability setting rather than as a precondition the suite never established.
#
# Anything that asserts on a document must wait for that document.
if wait_indexed "$TOKEN" "$HANDLE_C" "$TOKEN_B"; then
  ok "the second account is indexed too"
else
  bad "C never appeared in search (reconciliation loop not indexing)"
fi

code="$(request GET "/api/v1/search/users?q=$HANDLE_A" '' "$TOKEN_B")"
check "exact handle search" 200 "$code" "$(body)"
hits_contain "$HANDLE_A" && ok "  finds the account by exact handle" || bad "  exact handle missed"
check "  the exact handle is the first hit" "$HANDLE_A" "$(json results.0.handle <<<"$(body)")"

code="$(request GET "/api/v1/search/users?q=$TOKEN" '' "$TOKEN_B")"
check "display-name search" 200 "$code" "$(body)"
hits_contain "$HANDLE_A" && ok "  finds A by the token in its display name" || bad "  A missed"
hits_contain "$HANDLE_C" && ok "  finds C too" || bad "  C missed"

# The searcher must not be their own top result for their own name.
hits_contain "$HANDLE_B" && bad "  B found itself in its own search" \
                         || ok "  the searcher is excluded from their own results"

# Typo tolerance, via the trigram index. One transposed character in a 20-character
# handle is well inside a 0.3 similarity threshold.
TYPO="${HANDLE_A%a}x"
code="$(request GET "/api/v1/search/users?q=$TYPO" '' "$TOKEN_B")"
check "typo query returns 200" 200 "$code" "$(body)"
hits_contain "$HANDLE_A" && ok "  a one-character typo still finds the handle" \
                         || bad "  trigram typo tolerance did not match"

code="$(request GET "/api/v1/search/users/suggest?q=srch${TOKEN}" '' "$TOKEN_B")"
check "autocomplete by prefix" 200 "$code" "$(body)"
hits_contain "$HANDLE_A" && ok "  prefix autocomplete finds the handle" || bad "  prefix missed"

code="$(request GET "/api/v1/search/users?q=$TOKEN")"
check "anonymous people search works" 200 "$code" "$(body)"
hits_contain "$HANDLE_A" && ok "  a signed-out visitor finds a public profile" \
                         || bad "  anonymous search found nothing"
echo

# --- searchability is applied at query time -------------------------------

echo "PROFILE_SEARCHABILITY is enforced at query time"
code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.profile.searchability":"NO_ONE"}}' "$TOKEN_C")"
check "C opts out of being found" 200 "$code" "$(body)"

# No sleep, and that is the point. If this needed a re-index to take effect the
# setting would be an index-time filter, which is the defect this asserts against.
code="$(request GET "/api/v1/search/users?q=$TOKEN" '' "$TOKEN_B")"
check "search still returns 200" 200 "$code" "$(body)"
hits_contain "$HANDLE_C" \
  && bad "  C is STILL findable: searchability is not applied at query time" \
  || ok "  C disappears immediately, with no re-index"
hits_contain "$HANDLE_A" && ok "  A is unaffected" || bad "  A vanished too"

code="$(request GET "/api/v1/users/$HANDLE_C" '' "$TOKEN_B")"
check "  C's profile is still readable by direct link" 200 "$code" "$(body)"
ok "  searchability and visibility are separate settings, as designed"

request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.profile.searchability":"EVERYONE"}}' "$TOKEN_C" >/dev/null
code="$(request GET "/api/v1/search/users?q=$TOKEN" '' "$TOKEN_B")"
hits_contain "$HANDLE_C" && ok "  turning it back on restores C immediately" \
                         || bad "  C did not come back"
echo

# --- blocking -------------------------------------------------------------

echo "blocking removes both directions"
code="$(request POST "/api/v1/graph/blocks/$ID_B" '' "$TOKEN_A")"
check "A blocks B" 204 "$code" "$(body)"

code="$(request GET "/api/v1/search/users?q=$TOKEN" '' "$TOKEN_B")"
hits_contain "$HANDLE_A" && bad "  the blocker is still findable by the blocked account" \
                         || ok "  B can no longer find A"

code="$(request GET "/api/v1/search/users?q=$HANDLE_B" '' "$TOKEN_A")"
hits_contain "$HANDLE_B" && bad "  the blocked account is still findable by the blocker" \
                         || ok "  A can no longer find B either (bidirectional)"

code="$(request GET "/api/v1/search/users?q=$TOKEN" '' "$TOKEN_C")"
hits_contain "$HANDLE_A" && ok "  C, uninvolved, still finds A" || bad "  the block leaked to C"

request DELETE "/api/v1/graph/blocks/$ID_B" '' "$TOKEN_A" >/dev/null
ok "block removed for the remaining assertions"
echo

# --- post search ----------------------------------------------------------

echo "post search"
POST_TOKEN="pstq${TOKEN}"
code="$(request POST /api/v1/posts \
    "{\"body\":\"A public note about $POST_TOKEN indexing.\",\"audience\":\"PUBLIC\"}" "$TOKEN_A")"
check "A creates a PUBLIC post" 201 "$code" "$(body)"
POST_PUBLIC="$(json id <<<"$(body)")"

code="$(request POST /api/v1/posts \
    "{\"body\":\"A friends-only note about $POST_TOKEN indexing.\",\"audience\":\"FRIENDS\"}" \
    "$TOKEN_A")"
check "A creates a FRIENDS post" 201 "$code" "$(body)"
POST_FRIENDS="$(json id <<<"$(body)")"

code="$(request POST /api/v1/posts \
    "{\"body\":\"A private note about $POST_TOKEN indexing.\",\"audience\":\"PRIVATE\"}" "$TOKEN_A")"
check "A creates a PRIVATE post" 201 "$code" "$(body)"
POST_PRIVATE="$(json id <<<"$(body)")"

# Indexing goes through the outbox, so it lands after the drain rather than in the
# create request. Poll for it, for the same reason the media suite polls.
echo "  …waiting for the outbox drain and the indexer"
# All three posts' events, not only the PUBLIC one: the drain takes batches, and the FRIENDS post's
# PostCreated can land one pass after the PUBLIC post's. Asserting on the FRIENDS row after only the
# PUBLIC one was found made the index assertion below a race against the drain interval.
FOUND=""
for _ in $(seq 1 30); do
  request GET "/api/v1/search/posts?q=$POST_TOKEN" '' "$TOKEN_B" >/dev/null
  if hits_contain "$POST_PUBLIC"; then
    pending="$(nexora_psql_raw -tAq -c "SELECT count(*) FROM platform_outbox_event
        WHERE event_type = 'posts.PostCreated' AND published_at IS NULL
          AND aggregate_id IN ('$POST_PUBLIC', '$POST_FRIENDS', '$POST_PRIVATE')" 2>/dev/null | tr -d '[:space:]')"
    if [[ "${pending:-1}" == "0" ]]; then FOUND=yes; break; fi
  fi
  sleep 1
done
[[ -n "$FOUND" ]] && ok "the PUBLIC post is indexed and findable" \
                  || bad "the PUBLIC post never became findable"

hits_contain "$POST_FRIENDS" \
  && bad "  a FRIENDS post is visible to a non-friend: the content gate is not running" \
  || ok "  the FRIENDS post is withheld from a non-friend"

hits_contain "$POST_PRIVATE" \
  && bad "  a PRIVATE post is in search results" \
  || ok "  the PRIVATE post is absent"

indexed_private="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM search_document
    WHERE entity_type = 'POST' AND entity_id = '$POST_PRIVATE'" 2>/dev/null \
  | tr -d '[:space:]')"
check "  the PRIVATE post is never indexed at all" 0 "${indexed_private:-x}"

indexed_friends="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM search_document
    WHERE entity_type = 'POST' AND entity_id = '$POST_FRIENDS'" 2>/dev/null \
  | tr -d '[:space:]')"
check "  the FRIENDS post IS indexed (hidden by the gate, not by omission)" 1 \
    "${indexed_friends:-x}"

# The same index row must become visible once the relationship changes. This is the
# assertion that proves the gate is doing the work rather than the query.
code="$(request POST "/api/v1/graph/friend-requests/$ID_A" '' "$TOKEN_B")"
check "B sends A a friend request" 201 "$code" "$(body)"
REQUEST_ID="$(json requestId <<<"$(body)")"
if [[ -n "$REQUEST_ID" ]]; then
  code="$(request POST "/api/v1/graph/friend-requests/$REQUEST_ID/accept" '' "$TOKEN_A")"
  check "A accepts it" 204 "$code" "$(body)"

  request GET "/api/v1/search/posts?q=$POST_TOKEN" '' "$TOKEN_B" >/dev/null
  hits_contain "$POST_FRIENDS" \
    && ok "  the SAME index row is now visible to the new friend" \
    || bad "  a friend still cannot find the FRIENDS post"
else
  bad "could not read the friend request id to accept it"
fi

code="$(request GET "/api/v1/search/posts?q=$POST_TOKEN")"
check "anonymous post search works" 200 "$code" "$(body)"
hits_contain "$POST_PUBLIC" && ok "  anonymous sees the public post" || bad "  anonymous saw nothing"
hits_contain "$POST_FRIENDS" && bad "  anonymous sees a FRIENDS post" \
                             || ok "  anonymous does not see the FRIENDS post"
echo

# --- stale search projection ------------------------------------------------
#
# Direct, scoped SQL simulates the gap before an outbox consumer re-indexes a post.
# This exercises the live gate while its exact old index document still exists.
# Never run this on local/shared databases.
strict_post_presence() {
  python3 -c "
import json,sys
try:
    d=json.load(sys.stdin)
    hits=d['results']
    if not isinstance(hits,list) or not all(isinstance(x,dict) and isinstance(x.get('id'),str) for x in hits):
        raise ValueError
    print('yes' if any(x['id']==sys.argv[1] for x in hits) else 'no')
except (ValueError,TypeError,KeyError): print('invalid')" "$POST_PUBLIC" < /tmp/nexora-search-body.json
}

stale_index_count() {
  nexora_psql_raw -v ON_ERROR_STOP=1 -tAq -c "SELECT count(*) FROM search_document
     WHERE entity_type='POST' AND entity_id='$POST_PUBLIC' AND owner_id='$ID_A'
       AND audience='PUBLIC' AND body='A public note about $POST_TOKEN indexing.'" |
    tr -d '[:space:]'
}

change_fixture_post() {
  # Only the already verified synthetic fixture row can be modified. Both SQL fragments at
  # each call site are constants or include the validated, generated ASCII token below.
  local changes="$1" old_state="$2" changed
  changed="$(nexora_psql_raw -v ON_ERROR_STOP=1 -tAq -c "
    WITH changed AS (
      UPDATE posts_post SET $changes
      WHERE id='$POST_PUBLIC' AND author_id='$ID_A' AND state='PUBLISHED'
        AND author_page_id IS NULL AND community_id IS NULL AND ($old_state)
      RETURNING id
    ) SELECT count(*) FROM changed" | tr -d '[:space:]')"
  [[ "$changed" == 1 ]]
}

stale_search() {
  local viewer="$1" expected="$2" label="$3" response
  response="$(request GET "/api/v1/search/posts?q=$POST_TOKEN" '' "$viewer")"
  check "$label HTTP status" 200 "$response"
  check "$label" "$expected" "$(strict_post_presence)"
  check "$label still reads stale index" 1 "$(stale_index_count)"
}

run_stale_fixture() {
  # GitHub Actions' ordinary verify job is disposable and uses these exact synthetic services.
  if [[ "$BASE" != http://localhost:8080 || "$NEXORA_PG_MODE" != direct ||
        "$NEXORA_PG_HOST" != localhost || "$NEXORA_PG_PORT" != 5432 ||
        "$NEXORA_PG_DB" != nexora || "$NEXORA_PG_USER" != nexora ||
        "$NEXORA_PG_PASSWORD" != nexora_ci_only ]]; then
    bad "refused stale-index SQL outside the disposable CI fixture"
    return
  fi
  if [[ ! "$POST_PUBLIC" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ||
        ! "$ID_A" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ||
        ! "$POST_TOKEN" =~ ^pstqzqxwv[0-9]+$ ]]; then
    bad "refused stale-index SQL without exact synthetic fixture identity"
    return
  fi
  if [[ "$(stale_index_count)" != 1 ]]; then
    bad "expected the fixture's exact PUBLIC index document before SQL mutation"
    return
  fi

  echo "stale search projection"
  stale_search "$TOKEN_C" yes "baseline public hit reaches unrelated viewer"
  local original="audience='PUBLIC' AND body='A public note about $POST_TOKEN indexing.' AND deleted_at IS NULL"
  local edited="audience='PUBLIC' AND body='An edited fixture without the old search token.' AND deleted_at IS NULL"
  local private="audience='PRIVATE' AND body='A public note about $POST_TOKEN indexing.' AND deleted_at IS NULL"

  if ! change_fixture_post "body='An edited fixture without the old search token.'" "$original"; then
    bad "could not change the fixture body alone"
    return
  fi
  stale_search "$TOKEN_C" no "edited-away text is not returned from stale search"
  stale_search "" no "edited-away text is not returned to an anonymous viewer"

  if ! change_fixture_post "body='A public note about $POST_TOKEN indexing.', audience='PRIVATE'" "$edited"; then
    bad "could not model the changed live PRIVATE audience"
    return
  fi
  stale_search "$TOKEN_C" no "live PRIVATE audience defeats stale PUBLIC search"
  stale_search "$TOKEN_B" no "even a friend cannot find the live PRIVATE post"
  stale_search "" no "anonymous cannot find the live PRIVATE post"

  if ! change_fixture_post "audience='PUBLIC', deleted_at=now()" "$private"; then
    bad "could not model the soft-deleted fixture"
    return
  fi
  stale_search "$TOKEN_C" no "soft-deleted live post defeats stale PUBLIC search"
  stale_search "" no "anonymous cannot find the soft-deleted live post"

  if ! change_fixture_post "deleted_at=NULL" "audience='PUBLIC' AND body='A public note about $POST_TOKEN indexing.' AND deleted_at IS NOT NULL"; then
    bad "could not restore the exact disposable fixture"
    return
  fi
  stale_search "$TOKEN_C" yes "unchanged public index hit returns after fixture restore"
  echo
}
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  run_stale_fixture
else
  echo "stale index SQL fixture: skipped outside disposable GitHub Actions verification"
fi

# --- hashtags -------------------------------------------------------------

echo "hashtags"
TAG="tag${TOKEN}"
code="$(request POST /api/v1/posts \
    "{\"body\":\"Tagging this #$TAG for the index.\",\"audience\":\"PUBLIC\"}" "$TOKEN_A")"
check "post carrying a hashtag" 201 "$code" "$(body)"

FOUND_TAG=""
for _ in $(seq 1 30); do
  request GET "/api/v1/search/hashtags?q=$TAG" '' "$TOKEN_B" >/dev/null
  if [[ "$(hit_count)" -ge 1 ]]; then FOUND_TAG=yes; break; fi
  sleep 1
done
[[ -n "$FOUND_TAG" ]] && ok "the hashtag is indexed and findable by prefix" \
                      || bad "the hashtag never became findable"

code="$(request GET "/api/v1/search/hashtags?q=tag${TOKEN:0:6}" '' "$TOKEN_B")"
check "hashtag prefix search" 200 "$code" "$(body)"
[[ "$(hit_count)" -ge 1 ]] && ok "  a partial prefix matches (#photo finds #photography)" \
                           || bad "  prefix match failed"

# A second post with the same tag must bump the counter, not create a second document.
request POST /api/v1/posts \
    "{\"body\":\"Again #$TAG here.\",\"audience\":\"PUBLIC\"}" "$TOKEN_A" >/dev/null
sleep 4
tag_rows="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM search_document WHERE entity_type = 'HASHTAG' AND title = '$TAG'" \
  2>/dev/null | tr -d '[:space:]')"
check "  one document per tag, not one per post" 1 "${tag_rows:-x}"

tag_popularity="$(nexora_psql_raw -tAq -c \
  "SELECT popularity::int FROM search_document
    WHERE entity_type = 'HASHTAG' AND title = '$TAG'" 2>/dev/null | tr -d '[:space:]')"
[[ "${tag_popularity:-0}" -ge 2 ]] \
  && ok "  the use count was incremented to ${tag_popularity}" \
  || bad "  use count is ${tag_popularity:-unset}, expected at least 2"
echo

# --- combined -------------------------------------------------------------

echo "combined search"
code="$(request GET "/api/v1/search?q=$TOKEN" '' "$TOKEN_C")"
check "combined search returns 200" 200 "$code" "$(body)"
types="$(python3 -c "
import json,sys
d=json.load(sys.stdin)
print(','.join(dict.fromkeys(h['type'] for h in (d.get('results') or []))))" \
  < /tmp/nexora-search-body.json)"
[[ "$types" == USER* ]] && ok "  people come first ($types)" \
                        || bad "  ordering puts $types first, expected USER"
echo

# --- recent searches ------------------------------------------------------

echo "recent searches"
# A term only B submits provides a positive cross-account isolation witness.
HISTORY_ONLY="historyq${SUFFIX}"
code="$(request GET "/api/v1/search/users?q=$HISTORY_ONLY" '' "$TOKEN_B")"
check "B submits the private history witness" 200 "$code" "$(body)"
code="$(request GET /api/v1/search/recent '' "$TOKEN_B")"
check "own recent searches readable" 200 "$code" "$(body)"
python3 -c "
import json,sys
d=json.load(sys.stdin)
sys.exit(0 if any(r['query']==sys.argv[1] for r in d) else 1)" "$HISTORY_ONLY" < /tmp/nexora-search-body.json \
  && ok "  B's exclusive query was recorded" || bad "  the query was not recorded"

# Autocomplete must not pollute the history: it fires per keystroke.
request GET "/api/v1/search/users/suggest?q=srch${TOKEN}" '' "$TOKEN_B" >/dev/null
request GET /api/v1/search/recent '' "$TOKEN_B" >/dev/null
python3 -c "
import json,sys
d=json.load(sys.stdin)
sys.exit(0 if not any(r['query']=='srch$TOKEN' for r in d) else 1)" \
  < /tmp/nexora-search-body.json \
  && ok "  autocomplete is not recorded as history" \
  || bad "  autocomplete polluted the recent-search list"

code="$(request GET /api/v1/search/recent '' "$TOKEN_C")"
check "another account's history is its own" 200 "$code" "$(body)"
python3 -c "
import json,sys
d=json.load(sys.stdin)
queries=[r['query'] for r in d]
sys.exit(0 if sys.argv[1] in queries and sys.argv[2] not in queries else 1)" "$TOKEN" "$HISTORY_ONLY" \
  < /tmp/nexora-search-body.json \
  && ok "  C sees own query but not B's exclusive query" || bad "  history leaked or C's own query was missing"

code="$(request DELETE /api/v1/search/recent '' "$TOKEN_B")"
check "history can be cleared" 204 "$code" "$(body)"
request GET /api/v1/search/recent '' "$TOKEN_B" >/dev/null
check "  it is empty afterwards" "0" "$(python3 -c "
import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print(-1)" < /tmp/nexora-search-body.json)"

code="$(request GET /api/v1/search/recent)"
check "anonymous cannot read a history" 401 "$code" "$(body)"
echo

# --- trending -------------------------------------------------------------

echo "trending"
code="$(request GET /api/v1/search/trending)"
check "trending is reachable without an account" 200 "$code" "$(body)"
terms="$(python3 -c "
import json,sys
print(len(json.load(sys.stdin).get('terms') or []))" < /tmp/nexora-search-body.json)"
computed="$(json computedAt <<<"$(body)")"
if [[ "$terms" == "0" && -z "$computed" ]]; then
  ok "  empty with a null computedAt: 'not computed yet', not 'nothing is trending'"
else
  bad "  trending returned $terms term(s) with computedAt='$computed'; nothing computes it yet"
fi

code="$(request GET "/api/v1/search/trending?country=IN")"
check "country-scoped trending is reachable" 200 "$code" "$(body)"
check "  and does not fall back to global" 0 "$(python3 -c "
import json,sys
print(len(json.load(sys.stdin).get('terms') or []))" < /tmp/nexora-search-body.json)"
echo

# --- the query log stores no text -----------------------------------------

echo "query log privacy"
logged="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM search_query_log WHERE created_at > now() - interval '10 minutes'" \
  2>/dev/null | tr -d '[:space:]')"
[[ "${logged:-0}" -ge 1 ]] && ok "searches are logged for zero-result analysis (${logged})" \
                           || bad "nothing was written to search_query_log"

# The table must be incapable of holding the text, not merely not holding it today.
has_text_column="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM information_schema.columns
    WHERE table_name = 'search_query_log' AND column_name IN ('query', 'query_text')" \
  2>/dev/null | tr -d '[:space:]')"
check "the log has no column that could hold query text" 0 "${has_text_column:-x}"

hash_len="$(nexora_psql_raw -tAq -c \
  "SELECT length(query_hash) FROM search_query_log ORDER BY created_at DESC LIMIT 1" \
  2>/dev/null | tr -d '[:space:]')"
check "queries are stored as a 32-byte SHA-256" 32 "${hash_len:-x}"
echo

# --- the index is a projection, and says so -------------------------------

echo "index shape"
generated="$(nexora_psql_raw -tAq -c \
  "SELECT is_generated FROM information_schema.columns
    WHERE table_name = 'search_document' AND column_name = 'search_vector'" \
  2>/dev/null | tr -d '[:space:]')"
check "search_vector is generated, so it cannot drift from the row" "ALWAYS" "$generated"

user_docs="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM search_document WHERE entity_type = 'USER'" 2>/dev/null \
  | tr -d '[:space:]')"
[[ "${user_docs:-0}" -ge 3 ]] \
  && ok "the reconciliation loop has indexed ${user_docs} account(s)" \
  || bad "only ${user_docs:-0} user document(s); the loop is not running"

# Nothing unfindable should be in the index. A pending-verification account is the
# common case, and it must be absent rather than filtered at query time.
pending_indexed="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM search_document d
     JOIN identity_user u ON u.id = d.entity_id
    WHERE d.entity_type = 'USER' AND u.state <> 'ACTIVE'" 2>/dev/null | tr -d '[:space:]')"
check "no non-ACTIVE account is in the index" 0 "${pending_indexed:-x}"
echo

# --- a handle change reaches people search ------------------------------------
# PATCH /users/me/handle raises identity.HandleChanged; the indexer re-reads the account and rewrites its
# document, so the person is findable under the new handle and no longer under the old one.
echo "handle change"
H_REN_OLD="srchold_${SUFFIX}"; H_REN_NEW="srchnew_${SUFFIX}"
TOKEN_R="$(register_account "$H_REN_OLD" "srchren_${SUFFIX}@nexora.test" "Renaming Probe")" || exit 1
request GET /api/v1/users/me '' "$TOKEN_R" >/dev/null; ID_R="$(json userId <<<"$(body)")"
wait_indexed "$H_REN_OLD" "$H_REN_OLD" "$TOKEN_A" && ok "the account is findable under its first handle" \
    || bad "the account never appeared under its first handle"
code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$H_REN_NEW\"}" "$TOKEN_R")"
check "it changes its handle" 200 "$code" "$(body)"
wait_indexed "$H_REN_NEW" "$H_REN_NEW" "$TOKEN_A" && ok "  it is findable under the new handle" \
    || bad "  the new handle never reached search"
# Results render the live handle, so the document itself is what proves the rewrite. The event is drained
# asynchronously; poll well inside the reconciliation loop's traversal time, so a pass here is the event.
doc_handle=""
for _ in $(seq 1 10); do
  doc_handle="$(nexora_psql_raw -tAq -c "SELECT handle FROM search_document WHERE entity_type='USER' AND entity_id='$ID_R'" 2>/dev/null | tr -d '[:space:]')"
  [[ "$doc_handle" == "$H_REN_NEW" ]] && break
  sleep 0.5
done
check "  the search document carries the new handle within seconds" "$H_REN_NEW" "$doc_handle"
request GET "/api/v1/search/users?q=$H_REN_OLD" '' "$TOKEN_A" >/dev/null
if hits_contain "$H_REN_OLD"; then bad "  the old handle still finds a result under that name"; \
else ok "  and no result carries the old handle any more"; fi
echo

# --- summary --------------------------------------------------------------

echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
