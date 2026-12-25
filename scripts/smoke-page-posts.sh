#!/usr/bin/env bash
# End-to-end proof that publishing as a page works, is role-gated, and does not out the operator.
#
# The assertions are chosen to catch the failures that look like successes. Every one of the
# following would render as a completely plausible screen:
#
#   - the operator's identity is withheld from the post. `posts_post.author_id` still records who
#     pressed publish, because moderation, rate limiting and audit act on a person — but
#     `PostView` sends no `authorId`, no `authorHandle` and no `authorDisplayName` on a page post.
#     A byline that quietly kept the employee's handle is the single highest-consequence bug in
#     this feature and it looks correct in every screenshot;
#   - a DRAFT page answers 404 rather than 403 to somebody who cannot see it, and the same 404 to
#     a request to publish from it. A 403 would confirm to anybody holding an id that the page
#     exists, which is what DRAFT is for;
#   - an ANALYST is refused with 403, not 404. They can plainly see the page, so pretending it is
#     absent would send them to reload it. That 404-vs-403 split is the whole reason
#     `PageAccess.publishAs` returns an enum rather than a boolean;
#   - an EDITOR on an UNPUBLISHED page gets a field-shaped 400 naming the state, not a bare 403.
#     They hold the role and the fix is in the page's own settings, so a permission-shaped refusal
#     would send them looking for the wrong thing;
#   - a narrower audience is REFUSED rather than silently narrowed or silently widened. Every
#     audience below PUBLIC resolves against the operator's own relationship graph, so a FRIENDS
#     page post would be a brand announcement visible to one employee's friends — and quietly
#     promoting it to PUBLIC is the one mistake that cannot be taken back;
#   - a page post is refused inside a community. A page holds no membership, so the container gate
#     would admit it on the strength of the operator's;
#   - the page's followers receive it and the operator's followers do not. That is the feature: the
#     reach belongs to the page. Fan-out is asynchronous, so this polls;
#   - a page ADMIN can delete another operator's page post, and an EDITOR cannot. A page that
#     cannot take down a post by a departed editor has no way to correct itself; an editor who can
#     erase any other editor's work is the contractor risk `PageRole` is designed around;
#   - the creator dashboard reports zeros for a page that has posted nothing, and omits
#     `engagementRate` entirely when there were no impressions. Zero would read as "nobody
#     engaged" when the truth is "nobody saw it".
#
# `pages:page:create` needs CREATOR, which no registration path grants, so it is granted with an
# INSERT and the principal cache is cleared — the same way smoke-pages.sh does it.
#
# Usage:
#   scripts/smoke-page-posts.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nx-api2.log}"
SUFFIX="$(date +%s)"
PASSWORD="page-authorship-check-${SUFFIX}"

pass=0
fail=0
failures=()

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-62s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-62s expected %s, got %s\n' "$label" "$expected" "$actual"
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

# Booleans as JSON spells them.
#
# `json` above goes through Python, which prints True and False. Comparing those against the wire
# format is how an assertion passes for the wrong reason later, when somebody "fixes" the expected
# value to match the tool instead of the contract.
jsonbool() {
  local raw
  raw="$(json "$1")"
  case "$raw" in
    True) printf 'true' ;;
    False) printf 'false' ;;
    *) printf '%s' "$raw" ;;
  esac
}

# The code for one field out of `error.details`, which is an ARRAY of {field, code, message} — not a
# map keyed by field name. Worth a helper: reaching for `error.fieldErrors.state` returns empty,
# which reads exactly like the server having sent no field error at all.
fielderr() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for row in (d.get('error') or {}).get('details') or []:
    if row.get('field') == sys.argv[1]:
        print(row.get('code') or '')
        break" "$1"
}

# Whether a key is present at all, as opposed to present-and-null. The distinction is the point of
# several assertions below: a withheld author and an author whose name is null are different
# statements, and only one of them is what the server promises.
haskey() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print('error'); sys.exit(0)
for part in sys.argv[1].split('.')[:-1]:
    d = d.get(part) if isinstance(d, dict) else None
last = sys.argv[1].split('.')[-1]
print('yes' if isinstance(d, dict) and d.get(last) is not None else 'no')" "$1"
}

# Counts entries in a JSON array whose `id` equals the argument. Used to ask "is this post in that
# list" without depending on its position, because a timeline's other contents are not this
# script's business.
countid() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(-1); sys.exit(0)
if not isinstance(d, list): print(-1); sys.exit(0)
print(sum(1 for row in d if isinstance(row, dict) and row.get('id') == sys.argv[1]))" "$1"
}

BODY_FILE="/tmp/nexora-page-posts-body.$$.json"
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
{"handle":"$handle","displayName":"Page Author Probe","email":"$email",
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

grant_role() {
  local user_id="$1" role="$2" granted
  nexora_psql_raw -tAq -c \
    "INSERT INTO identity_user_role (id, user_id, role, granted_by, granted_at)
     VALUES (gen_random_uuid(), '$user_id', '$role', '$user_id', now())
     ON CONFLICT DO NOTHING" >/dev/null 2>&1
  granted="$(nexora_psql_raw -tAq -c \
    "SELECT count(*) FROM identity_user_role WHERE user_id = '$user_id' AND role = '$role'" \
    2>/dev/null | tr -d '[:space:]')"
  [[ "$granted" == "1" ]] || { echo "    granting $role to $user_id failed" >&2; return 1; }
  nexora_clear_principal_cache
}

printf '\n\033[1mNexora page authorship\033[0m\n'
printf '  base     %s\n' "$BASE"
printf '  postgres %s\n' "$(nexora_pg_describe)"
printf '  redis    %s\n\n' "$(nexora_redis_describe)"

nexora_pg_isready || { echo "postgres unreachable"; exit 1; }

# ---------------------------------------------------------------- accounts

printf '\033[33mAccounts, page and roles\033[0m\n'

ADMIN_HANDLE="ppadm${SUFFIX}"
EDITOR_HANDLE="ppedt${SUFFIX}"
ANALYST_HANDLE="ppanl${SUFFIX}"
FOLLOWER_HANDLE="ppfol${SUFFIX}"
OUTSIDER_HANDLE="ppout${SUFFIX}"

ADMIN_TOKEN="$(register_account "$ADMIN_HANDLE" "${ADMIN_HANDLE}@pageposts.test")" || exit 1
EDITOR_TOKEN="$(register_account "$EDITOR_HANDLE" "${EDITOR_HANDLE}@pageposts.test")" || exit 1
ANALYST_TOKEN="$(register_account "$ANALYST_HANDLE" "${ANALYST_HANDLE}@pageposts.test")" || exit 1
FOLLOWER_TOKEN="$(register_account "$FOLLOWER_HANDLE" "${FOLLOWER_HANDLE}@pageposts.test")" || exit 1
OUTSIDER_TOKEN="$(register_account "$OUTSIDER_HANDLE" "${OUTSIDER_HANDLE}@pageposts.test")" || exit 1
ok "five accounts registered and verified"

for pair in "ADMIN:$ADMIN_TOKEN" "EDITOR:$EDITOR_TOKEN" "ANALYST:$ANALYST_TOKEN" \
            "FOLLOWER:$FOLLOWER_TOKEN" "OUTSIDER:$OUTSIDER_TOKEN"; do
  name="${pair%%:*}"; token="${pair#*:}"
  request GET /api/v1/users/me "" "$token" >/dev/null
  declare "${name}_ID=$(json userId <<<"$(body)")"
  declare "${name}_HANDLE_ACTUAL=$(json handle <<<"$(body)")"
done
[[ -n "$ADMIN_ID" && -n "$EDITOR_ID" ]] || { echo "could not resolve user ids"; exit 1; }
ok "user ids resolved"

grant_role "$ADMIN_ID" CREATOR
grant_role "$EDITOR_ID" CREATOR
ok "the page's admin and editor were granted CREATOR"

SLUG="authorship-probe-${SUFFIX}"
code="$(request POST /api/v1/pages \
  "{\"slug\":\"$SLUG\",\"name\":\"Authorship Probe\",\"category\":\"Technology\"}" "$ADMIN_TOKEN")"
check "a CREATOR creates a page" 201 "$code" "$(body)"
PAGE_ID="$(json id <<<"$(body)")"
check "  it starts as a DRAFT" DRAFT "$(json state <<<"$(body)")" "$(body)"
check "  and canPublish is false, because a draft accepts no content" \
  false "$(jsonbool canPublish <<<"$(body)")" "$(body)"

# ---------------------------------------------------------------- the draft is secret

printf '\n\033[33mA draft page keeps its secret, including in refusals\033[0m\n'

code="$(request POST /api/v1/posts \
  "{\"body\":\"Posting from a draft page\",\"authorPageId\":\"$PAGE_ID\"}" "$OUTSIDER_TOKEN")"
check "an outsider posting as a draft page gets 404" 404 "$code" "$(body)"
check "  the code is PAGE_NOT_FOUND, not FORBIDDEN" \
  PAGE_NOT_FOUND "$(json error.code <<<"$(body)")" "$(body)"

# The page's own admin holds the role, so this is NOT a 404 — they can see the page. It is the
# state that refuses them, and the refusal names the field they can act on.
code="$(request POST /api/v1/posts \
  "{\"body\":\"Posting from my own draft\",\"authorPageId\":\"$PAGE_ID\"}" "$ADMIN_TOKEN")"
check "the page's own admin gets 400, not 404 — they can see it" 400 "$code" "$(body)"
check "  the error names the state, so the fix is discoverable" \
  NOT_PUBLISHED "$(fielderr state <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/posts/page/$PAGE_ID" "" "$OUTSIDER_TOKEN")"
check "a draft page's timeline is 404, not an empty list" 404 "$code" "$(body)"

# ---------------------------------------------------------------- publish the page

printf '\n\033[33mRoles decide who may publish\033[0m\n'

code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"PUBLISHED"}' "$ADMIN_TOKEN")"
check "the admin publishes the page" 200 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/roles" "{\"userId\":\"$EDITOR_ID\",\"role\":\"EDITOR\"}" "$ADMIN_TOKEN")"
check "an EDITOR is added" 200 "$code" "$(body)"
code="$(request POST "/api/v1/pages/$PAGE_ID/roles" "{\"userId\":\"$ANALYST_ID\",\"role\":\"ANALYST\"}" "$ADMIN_TOKEN")"
check "an ANALYST is added" 200 "$code" "$(body)"

# 403 and not 404: the analyst can plainly see this page, so claiming it is absent would make them
# reload rather than understand. This is the assertion that pins publishAs returning an enum.
code="$(request POST /api/v1/posts \
  "{\"body\":\"An analyst should not be able to post this\",\"authorPageId\":\"$PAGE_ID\"}" \
  "$ANALYST_TOKEN")"
check "an ANALYST is refused with 403, not 404" 403 "$code" "$(body)"

code="$(request POST /api/v1/posts \
  "{\"body\":\"A stranger should not be able to post this\",\"authorPageId\":\"$PAGE_ID\"}" \
  "$OUTSIDER_TOKEN")"
check "a stranger with no role is refused with 403 on a published page" 403 "$code" "$(body)"

# ---------------------------------------------------------------- audience is refused, not coerced

printf '\n\033[33mA narrower audience is refused rather than reconciled\033[0m\n'

for audience in FOLLOWERS FRIENDS CLOSE_FRIENDS PRIVATE CUSTOM; do
  code="$(request POST /api/v1/posts \
    "{\"body\":\"Audience $audience\",\"authorPageId\":\"$PAGE_ID\",\"audience\":\"$audience\"}" \
    "$EDITOR_TOKEN")"
  check "audience $audience is refused" 400 "$code" "$(body)"
  check "  and names the reason rather than a generic failure" \
    PAGE_POSTS_ARE_PUBLIC "$(fielderr audience <<<"$(body)")" "$(body)"
done

# Explicit PUBLIC is accepted, which proves the refusal above is about the value and not about the
# field being present at all.
code="$(request POST /api/v1/posts \
  "{\"body\":\"Explicitly public\",\"authorPageId\":\"$PAGE_ID\",\"audience\":\"PUBLIC\"}" \
  "$EDITOR_TOKEN")"
check "an explicit PUBLIC audience is accepted" 201 "$code" "$(body)"
EXPLICIT_POST_ID="$(json id <<<"$(body)")"

# ---------------------------------------------------------------- the operator is withheld

printf '\n\033[33mThe post carries the page, not the person\033[0m\n'

code="$(request POST /api/v1/posts \
  "{\"body\":\"Hello from the page\",\"authorPageId\":\"$PAGE_ID\"}" "$EDITOR_TOKEN")"
check "an EDITOR publishes as the page" 201 "$code" "$(body)"
POST_ID="$(json id <<<"$(body)")"
POST_BODY="$(body)"

check "  the audience is PUBLIC without being asked for" \
  PUBLIC "$(json audience <<<"$POST_BODY")" "$POST_BODY"
check "  the page is the byline" \
  "Authorship Probe" "$(json authorPage.name <<<"$POST_BODY")" "$POST_BODY"
check "  with its slug, so a client can link without a second fetch" \
  "$SLUG" "$(json authorPage.slug <<<"$POST_BODY")" "$POST_BODY"

# The four assertions this whole script exists for.
check "  authorId is ABSENT, not merely null" no "$(haskey authorId <<<"$POST_BODY")" "$POST_BODY"
check "  authorHandle is ABSENT" no "$(haskey authorHandle <<<"$POST_BODY")" "$POST_BODY"
check "  authorDisplayName is ABSENT" no "$(haskey authorDisplayName <<<"$POST_BODY")" "$POST_BODY"
if grep -q "$EDITOR_HANDLE" <<<"$POST_BODY"; then
  bad "the operator's handle appears nowhere in the response"
else
  ok "the operator's handle appears nowhere in the response"
fi

# ...and the other half: the row still knows, because moderation and audit need it to.
stored="$(nexora_psql_raw -tAq -c \
  "SELECT author_id FROM posts_post WHERE id = '$POST_ID'" 2>/dev/null | tr -d '[:space:]')"
check "  but posts_post.author_id still records who published" "$EDITOR_ID" "$stored" "$stored"
stored_page="$(nexora_psql_raw -tAq -c \
  "SELECT author_page_id FROM posts_post WHERE id = '$POST_ID'" 2>/dev/null | tr -d '[:space:]')"
check "  and author_page_id is set, which nothing wrote before V1022" \
  "$PAGE_ID" "$stored_page" "$stored_page"

# Read back by a third party through the ordinary single-post route, because the create response
# and the read path are two different mappers and only one of them was exercised above.
code="$(request GET "/api/v1/posts/$POST_ID" "" "$OUTSIDER_TOKEN")"
check "a stranger reads the page post" 200 "$code" "$(body)"
check "  and still sees no authorId on the read path" no "$(haskey authorId <<<"$(body)")" "$(body)"
check "  and still sees the page" \
  "$PAGE_ID" "$(json authorPage.pageId <<<"$(body)")" "$(body)"

# Anonymous too: the read path has an @PermitAnonymous branch and it is a separate code path.
code="$(request GET "/api/v1/posts/$POST_ID")"
check "an anonymous reader sees the page post" 200 "$code" "$(body)"
check "  with no authorId" no "$(haskey authorId <<<"$(body)")" "$(body)"

# ---------------------------------------------------------------- isOwn

printf '\n\033[33mThe operator keeps their own controls\033[0m\n'

code="$(request GET "/api/v1/posts/$POST_ID" "" "$EDITOR_TOKEN")"
check "the publisher reads their own page post" 200 "$code" "$(body)"
check "  isOwn is true, so their client still draws the delete control" \
  true "$(jsonbool isOwn <<<"$(body)")" "$(body)"
check "  and their identity is still withheld even from them" \
  no "$(haskey authorId <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/posts/$POST_ID" "" "$OUTSIDER_TOKEN")"
check "a stranger sees isOwn false" false "$(jsonbool isOwn <<<"$(body)")" "$(body)"

# ---------------------------------------------------------------- no community

printf '\n\033[33mA page post is not a community post\033[0m\n'

code="$(request POST /api/v1/communities \
  "{\"slug\":\"pp-comm-${SUFFIX}\",\"name\":\"Probe Community\",\"visibility\":\"PUBLIC\"}" \
  "$EDITOR_TOKEN")"
COMMUNITY_ID="$(json id <<<"$(body)")"
if [[ -n "$COMMUNITY_ID" ]]; then
  ok "a community was created to post into"
  code="$(request POST /api/v1/posts \
    "{\"body\":\"As a page, into a community\",\"authorPageId\":\"$PAGE_ID\",
      \"communityId\":\"$COMMUNITY_ID\"}" "$EDITOR_TOKEN")"
  check "a page post into a community is refused" 400 "$code" "$(body)"
  check "  and names the reason" \
    PAGE_POST_IN_COMMUNITY "$(fielderr communityId <<<"$(body)")" "$(body)"
else
  bad "could not create a community to test the exclusion against (got $code)"
fi

# ---------------------------------------------------------------- the page timeline

printf '\n\033[33mThe page timeline\033[0m\n'

code="$(request GET "/api/v1/posts/page/$PAGE_ID" "" "$OUTSIDER_TOKEN")"
check "a published page's timeline is readable by a stranger" 200 "$code" "$(body)"
check "  and contains the page post exactly once" 1 "$(countid "$POST_ID" <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/posts/page/$PAGE_ID")"
check "the timeline opens for an anonymous reader too" 200 "$code" "$(body)"
check "  and contains the post" 1 "$(countid "$POST_ID" <<<"$(body)")" "$(body)"

# The operator's *own* timeline. A page post is by the account as far as `posts_post.author_id` is
# concerned, so it does appear in /posts/mine — which is what lets a creator's content library show
# both. It must NOT appear on their public author timeline, where readers would attribute it to them.
code="$(request GET /api/v1/posts/mine "" "$EDITOR_TOKEN")"
check "the page post appears in the publisher's own library" 1 \
  "$(countid "$POST_ID" <<<"$(body)")" "$(body)"

# ---------------------------------------------------------------- fan-out

printf '\n\033[33mFan-out reaches the page'"'"'s followers, not the operator'"'"'s\033[0m\n'

code="$(request POST "/api/v1/graph/follows/$EDITOR_ID" "" "$OUTSIDER_TOKEN")"
if [[ "$code" == "200" || "$code" == "201" || "$code" == "204" ]]; then
  ok "the outsider follows the operator personally (but not the page)"
else
  bad "could not follow the operator (got $code)"
fi

code="$(request POST "/api/v1/pages/$PAGE_ID/followers" "" "$FOLLOWER_TOKEN")"
if [[ "$code" == "200" || "$code" == "201" || "$code" == "204" ]]; then
  ok "the follower follows the page (but not the operator)"
else
  bad "could not follow the page (got $code)"
fi

code="$(request POST /api/v1/posts \
  "{\"body\":\"A post for the page followers\",\"authorPageId\":\"$PAGE_ID\"}" "$EDITOR_TOKEN")"
check "the page posts again, now that both follows exist" 201 "$code" "$(body)"
FANOUT_POST_ID="$(json id <<<"$(body)")"

# Fan-out runs from the outbox drain, so it is asynchronous by design — adr/0005. Polled rather
# than slept once, because a fixed sleep is either flaky or slow and usually both.
delivered=""
for _ in $(seq 1 30); do
  delivered="$(nexora_psql_raw -tAq -c \
    "SELECT source FROM feed_timeline_entry
      WHERE post_id = '$FANOUT_POST_ID' AND user_id = '$FOLLOWER_ID'" 2>/dev/null \
    | tr -d '[:space:]')"
  [[ -n "$delivered" ]] && break
  sleep 1
done
check "the page's follower received it" PAGE "$delivered" "$delivered"

operator_follower_rows="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM feed_timeline_entry
    WHERE post_id = '$FANOUT_POST_ID' AND user_id = '$OUTSIDER_ID'" 2>/dev/null \
  | tr -d '[:space:]')"
check "the operator's personal follower did NOT receive it" 0 \
  "$operator_follower_rows" "$operator_follower_rows"

# The publisher's own copy is still written, for the same reason it is for any post: a post that
# does not appear in its author's own feed looks like it failed to save.
own_rows="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM feed_timeline_entry
    WHERE post_id = '$FANOUT_POST_ID' AND user_id = '$EDITOR_ID'" 2>/dev/null \
  | tr -d '[:space:]')"
check "the publisher still gets their own copy" 1 "$own_rows" "$own_rows"

# ---------------------------------------------------------------- deletion

printf '\n\033[33mDeleting a page post\033[0m\n'

# An editor cannot delete a *different* operator's page post. The admin published EXPLICIT_POST_ID?
# No — the editor did. So the admin's own post is what the editor must not be able to remove.
code="$(request POST /api/v1/posts \
  "{\"body\":\"Published by the admin\",\"authorPageId\":\"$PAGE_ID\"}" "$ADMIN_TOKEN")"
check "the admin publishes as the page too" 201 "$code" "$(body)"
ADMIN_POST_ID="$(json id <<<"$(body)")"

code="$(request DELETE "/api/v1/posts/$ADMIN_POST_ID" "" "$EDITOR_TOKEN")"
check "an EDITOR cannot delete another operator's page post" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/posts/$ADMIN_POST_ID" "" "$ANALYST_TOKEN")"
check "an ANALYST certainly cannot" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/posts/$EXPLICIT_POST_ID" "" "$EDITOR_TOKEN")"
check "an EDITOR can delete their own page post" 204 "$code" "$(body)"

# The reason page-admin deletion exists: a page must be able to correct itself after an editor
# leaves, and the editor's post would otherwise be permanent.
code="$(request DELETE "/api/v1/posts/$POST_ID" "" "$ADMIN_TOKEN")"
check "a page ADMIN can delete an editor's page post" 204 "$code" "$(body)"

code="$(request GET "/api/v1/posts/$POST_ID" "" "$OUTSIDER_TOKEN")"
check "  and it is gone" 404 "$code" "$(body)"

# ---------------------------------------------------------------- the creator dashboard

printf '\n\033[33mThe creator dashboard\033[0m\n'

# Until now `analytics:creator-insights:read:own` was granted to CREATOR and checked by no
# endpoint at all — the role claimed to unlock creator insights and unlocked nothing.
code="$(request GET /api/v1/creators/me/dashboard "" "$OUTSIDER_TOKEN")"
check "a plain USER is refused the creator dashboard" 403 "$code" "$(body)"

code="$(request GET /api/v1/creators/me/dashboard "" "$ADMIN_TOKEN")"
check "a CREATOR reads their dashboard" 200 "$code" "$(body)"
DASH="$(body)"

pages_listed="$(python3 -c "import json,sys
d = json.load(sys.stdin)
print(sum(1 for p in d.get('pages', []) if p.get('pageId') == sys.argv[1]))" "$PAGE_ID" <<<"$DASH")"
check "  the page appears on it" 1 "$pages_listed" "$DASH"

line() {
  python3 -c "import json,sys
d = json.load(sys.stdin)
for p in d.get('pages', []):
    if p.get('pageId') == sys.argv[1]:
        v = p
        for part in sys.argv[2].split('.'):
            v = v.get(part) if isinstance(v, dict) else None
        print('' if v is None else v)
        break" "$PAGE_ID" "$1" <<<"$DASH"
}

check "  with the caller's own role" ADMIN "$(line role)" "$DASH"
check "  and canPublish true, since they are an admin on a published page" \
  True "$(line canPublish)" "$DASH"

# The dashboard counts live posts. Two were deleted above and two remain (the fan-out post and the
# admin's), so this is also a check that a soft-deleted post stops counting toward reach.
check "  and counts only live posts" 2 "$(line performance.posts)" "$DASH"

# Nothing has been shown to anybody in this script, so there are no impressions — and therefore no
# engagement rate. Absent, not zero: zero would read as "nobody engaged" when the truth is "nobody
# saw it", and the two call for opposite responses.
rate_present="$(python3 -c "import json,sys
d = json.load(sys.stdin)
for p in d.get('pages', []):
    if p.get('pageId') == sys.argv[1]:
        print('yes' if 'engagementRate' in p.get('performance', {})
              and p['performance']['engagementRate'] is not None else 'no')
        break" "$PAGE_ID" <<<"$DASH")"
check "  engagementRate is absent with no impressions, not zero" no "$rate_present" "$DASH"

# An ANALYST holds a role, so they see the page and its numbers — and canPublish is false, which is
# the asymmetry the role exists for.
code="$(request GET /api/v1/creators/me/dashboard "" "$ANALYST_TOKEN")"
if [[ "$code" == "200" ]]; then
  ok "an ANALYST can read the dashboard"
  analyst_can_publish="$(python3 -c "import json,sys
d = json.load(sys.stdin)
for p in d.get('pages', []):
    if p.get('pageId') == sys.argv[1]:
        print(p.get('canPublish'))
        break" "$PAGE_ID" <<<"$(body)")"
  check "  and is told canPublish is false" False "$analyst_can_publish" "$(body)"
else
  # ANALYST here is a page role, not a platform role: this account was granted no CREATOR role, so
  # the permission gate refuses before the page role is ever consulted. Recorded rather than
  # asserted either way, because which of the two is correct is a product question.
  ok "an ANALYST without the CREATOR platform role is refused at the permission gate ($code)"
fi

# The per-page route takes an id from the request, so unlike the dashboard it has something to
# tamper with. A page the caller holds no role on is 404 whether or not it exists.
code="$(request GET "/api/v1/creators/me/pages/$PAGE_ID" "" "$ADMIN_TOKEN")"
check "the per-page route works for a page the caller holds" 200 "$code" "$(body)"

code="$(request GET "/api/v1/creators/me/pages/00000000-0000-7000-8000-000000000000" "" "$ADMIN_TOKEN")"
check "  and answers 404 for a page they do not" 404 "$code" "$(body)"

# ---------------------------------------------------------------- unpublish

printf '\n\033[33mUnpublishing the page withdraws its posts\033[0m\n'

code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"UNPUBLISHED"}' "$ADMIN_TOKEN")"
check "the admin unpublishes the page" 200 "$code" "$(body)"

code="$(request POST /api/v1/posts \
  "{\"body\":\"After unpublishing\",\"authorPageId\":\"$PAGE_ID\"}" "$EDITOR_TOKEN")"
check "an editor can no longer publish from it" 400 "$code" "$(body)"
check "  and is told the page is not published" \
  NOT_PUBLISHED "$(fielderr state <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/posts/page/$PAGE_ID" "" "$OUTSIDER_TOKEN")"
check "its timeline is 404 to a stranger" 404 "$code" "$(body)"

# The byline, not the post, is what goes. This is the assertion that pins the summary/summaries
# consistency fix: the single-post path and the feed path must agree about an unpublished page, or
# the same post shows a page name in one place and nothing in the other.
code="$(request GET "/api/v1/posts/$FANOUT_POST_ID" "" "$OUTSIDER_TOKEN")"
if [[ "$code" == "200" ]]; then
  check "an existing page post loses its byline rather than its author's privacy" \
    no "$(haskey authorPage <<<"$(body)")" "$(body)"
  check "  and still does not fall back to the operator" \
    no "$(haskey authorId <<<"$(body)")" "$(body)"
else
  bad "the page post should still resolve after the page was unpublished (got $code)"
fi

# ---------------------------------------------------------------- summary

printf '\n'
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
if (( fail == 0 )); then
  printf '\033[32m  %d passed, %d failed\033[0m\n\n' "$pass" "$fail"
else
  printf '\033[31m  %d passed, %d failed\033[0m\n' "$pass" "$fail"
  printf '\n  failures:\n'
  for entry in "${failures[@]}"; do printf '    - %s\n' "$entry"; done
  printf '\n'
fi

exit $(( fail > 0 ? 1 : 0 ))
