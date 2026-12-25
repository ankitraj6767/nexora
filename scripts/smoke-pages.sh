#!/usr/bin/env bash
# End-to-end proof that pages work, are role-gated, and hide their drafts.
#
# The assertions are chosen to catch the failures that look like successes:
#
#   - a DRAFT page answers 404 to a non-role-holder, by id AND by slug. A 403 would confirm
#     that somebody has registered that slug, which is exactly what a competitor watching for
#     a product launch would use it for. Once PUBLISHED, refusals switch to 403 — the page is
#     plainly visible, so pretending it is absent would make a client reload rather than
#     understand;
#   - an ANALYST can read insights and cannot publish. That asymmetry is the entire reason the
#     role exists: "let the agency see the numbers" must not require handing over posting
#     rights, and a model with only admin-and-editor forces exactly that;
#   - the last admin cannot be demoted or removed, and an admin cannot change their own role.
#     A page with editors and no admin cannot change its roles, be deleted, or request
#     verification — it is permanently stuck, and refusing is far cheaper than the recovery;
#   - a page created by a plain USER is refused. `pages:page:create` is CREATOR/BUSINESS only,
#     so this is the one module whose create path a default account cannot reach;
#   - the slug is not updatable and is not released on delete, so an address people hold links
#     to can never be claimed by somebody else;
#   - verification is refused to the page's own admins and permitted only to staff, and a
#     rejection without a reason is refused — a rejection the requester cannot act on means
#     they resubmit and the queue grows;
#   - the follower count follows the roster through follow, unfollow and a repeat follow.
#
# `pages:page:create` needs the CREATOR role, which no registration path grants. It is granted
# with an INSERT and the principal cache is cleared, which is how the first role of any kind
# has to be created in any deployment.
#
# Usage:
#   scripts/smoke-pages.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nx-api2.log}"
SUFFIX="$(date +%s)"
PASSWORD="pages-role-container-check-${SUFFIX}"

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

BODY_FILE="/tmp/nexora-pages-body.$$.json"
trap 'rm -f "$BODY_FILE"' EXIT

body() { cat "$BODY_FILE" 2>/dev/null; }

# request <METHOD> <path> [json-body] [bearer] [justification]
#
# The fifth argument sets `X-Nexora-Justification`. The two staff verification routes are
# declared `requiresJustification = true`, and the interceptor rejects a request without it
# before the handler runs — so omitting it reads as a 400 that looks nothing like a permission
# problem. Same header smoke-admin.sh uses.
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}" justification="${5:-}"
  local args=(-s -m 15 -o "$BODY_FILE" -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$justification" ]] && args+=(-H "X-Nexora-Justification: $justification")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

register_account() {
  local handle="$1" email="$2"
  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Page Probe","email":"$email",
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

# Grants a role with an INSERT and drops the cached principal, so the grant applies at once
# rather than after the 30-second cache TTL. This is how the first role in any deployment has
# to be created — there is no bootstrap endpoint, deliberately.
#
# `id` is a bare NOT NULL uuid with no default, so it has to be supplied. The row is read back
# rather than trusting the INSERT's exit code: a silent grant failure would show up much later
# as an unexplained 403 in the middle of the suite.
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

printf '\n\033[1mNexora pages\033[0m\n'
printf '  base     %s\n' "$BASE"
printf '  postgres %s\n' "$(nexora_pg_describe)"
printf '  redis    %s\n\n' "$(nexora_redis_describe)"

nexora_pg_isready || { echo "postgres unreachable"; exit 1; }

# ---------------------------------------------------------------- accounts

printf '\033[33mAccounts and roles\033[0m\n'

OWNER_HANDLE="pageown${SUFFIX}"
EDITOR_HANDLE="pageedt${SUFFIX}"
ANALYST_HANDLE="pageanl${SUFFIX}"
OUTSIDER_HANDLE="pageout${SUFFIX}"
STAFF_HANDLE="pagestf${SUFFIX}"

OWNER_TOKEN="$(register_account "$OWNER_HANDLE" "${OWNER_HANDLE}@pages.test")" || exit 1
EDITOR_TOKEN="$(register_account "$EDITOR_HANDLE" "${EDITOR_HANDLE}@pages.test")" || exit 1
ANALYST_TOKEN="$(register_account "$ANALYST_HANDLE" "${ANALYST_HANDLE}@pages.test")" || exit 1
OUTSIDER_TOKEN="$(register_account "$OUTSIDER_HANDLE" "${OUTSIDER_HANDLE}@pages.test")" || exit 1
STAFF_TOKEN="$(register_account "$STAFF_HANDLE" "${STAFF_HANDLE}@pages.test")" || exit 1
ok "five accounts registered and verified"

for pair in "OWNER:$OWNER_TOKEN" "EDITOR:$EDITOR_TOKEN" "ANALYST:$ANALYST_TOKEN" \
            "OUTSIDER:$OUTSIDER_TOKEN" "STAFF:$STAFF_TOKEN"; do
  name="${pair%%:*}"; token="${pair#*:}"
  request GET /api/v1/users/me "" "$token" >/dev/null
  declare "${name}_ID=$(json userId <<<"$(body)")"
done
[[ -n "$OWNER_ID" && -n "$STAFF_ID" ]] || { echo "could not resolve user ids"; exit 1; }
ok "user ids resolved"

# A plain USER cannot create a page: pages:page:create is CREATOR/BUSINESS only, which makes
# this the one module whose create path a default account cannot reach at all.
code="$(request POST /api/v1/pages \
  "{\"slug\":\"refused-${SUFFIX}\",\"name\":\"Refused\",\"category\":\"Business\"}" \
  "$OUTSIDER_TOKEN")"
check "a plain USER cannot create a page" 403 "$code" "$(body)"

grant_role "$OWNER_ID" CREATOR
ok "the owner was granted CREATOR"
grant_role "$EDITOR_ID" CREATOR
grant_role "$ANALYST_ID" CREATOR
grant_role "$STAFF_ID" TRUST_SAFETY_ADMIN
ok "the staff account was granted TRUST_SAFETY_ADMIN"

# ---------------------------------------------------------------- creation

printf '\n\033[33mCreation\033[0m\n'

SLUG="nexora-probe-${SUFFIX}"
code="$(request POST /api/v1/pages \
  "{\"slug\":\"$SLUG\",\"name\":\"Nexora Probe\",\"category\":\"Technology\",
    \"description\":\"A page created by the smoke suite.\"}" "$OWNER_TOKEN")"
check "a CREATOR creates a page" 201 "$code" "$(body)"
PAGE_ID="$(json id <<<"$(body)")"
check "it starts as a DRAFT" DRAFT "$(json state <<<"$(body)")" "$(body)"
check "the creator is its ADMIN" ADMIN "$(json viewerRole <<<"$(body)")" "$(body)"
[[ -n "$PAGE_ID" ]] || { echo "no page id"; exit 1; }

code="$(request POST /api/v1/pages \
  "{\"slug\":\"$SLUG\",\"name\":\"Duplicate\",\"category\":\"Technology\"}" "$EDITOR_TOKEN")"
check "the slug cannot be taken twice" 409 "$code" "$(body)"

code="$(request POST /api/v1/pages \
  '{"slug":"No Spaces","name":"Bad","category":"Technology"}' "$OWNER_TOKEN")"
check "an invalid slug is a field error" 400 "$code" "$(body)"

code="$(request POST /api/v1/pages \
  "{\"slug\":\"nocat-${SUFFIX}\",\"name\":\"No category\",\"category\":\"\"}" "$OWNER_TOKEN")"
check "a page needs a category" 400 "$code" "$(body)"

# ---------------------------------------------------------------- the draft is invisible

printf '\n\033[33mA draft is invisible\033[0m\n'

code="$(request GET "/api/v1/pages/$PAGE_ID" "" "$OWNER_TOKEN")"
check "its admin reads it" 200 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID" "" "$OUTSIDER_TOKEN")"
check "an outsider gets 404 on a DRAFT page" 404 "$code" "$(body)"

code="$(request GET "/api/v1/pages/by-slug/$SLUG" "" "$OUTSIDER_TOKEN")"
# By slug as well as by id. Guessing a slug has to be indistinguishable from guessing an
# unregistered one, or the endpoint becomes a launch-detector.
check "and 404 by slug too" 404 "$code" "$(body)"

code="$(request GET "/api/v1/pages/by-slug/never-registered-${SUFFIX}")"
check "an unregistered slug is the same 404, anonymously" 404 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID")"
check "a DRAFT page is 404 to an anonymous reader" 404 "$code" "$(body)"

DISCOVER_HAS_DRAFT="$(request GET "/api/v1/pages?limit=50" "" "$OUTSIDER_TOKEN" >/dev/null; \
  python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') or []
print('yes' if any(i['id'] == sys.argv[1] for i in items) else '')" "$PAGE_ID" <<<"$(body)")"
if [[ -z "$DISCOVER_HAS_DRAFT" ]]; then
  ok "a DRAFT page is absent from discovery"
else
  bad "a DRAFT page appears in discovery"
fi

code="$(request POST "/api/v1/pages/$PAGE_ID/followers" '' "$OUTSIDER_TOKEN")"
check "a DRAFT page cannot be followed" 404 "$code" "$(body)"

# ---------------------------------------------------------------- publishing

printf '\n\033[33mPublishing\033[0m\n'

# Two different refusals, and the difference is the point.
#
# `pages:page:update:admin` is a CREATOR/BUSINESS permission, so a plain USER is stopped by
# the route's permission gate before any page is loaded. That refusal is 403 and it is page
# independent — the same 403 comes back for a page id that was never issued, so it discloses
# nothing about this page.
#
# A CREATOR who simply holds no role on THIS page does reach PageAuthority, and there the draft
# has to be invisible: 404, indistinguishable from an unclaimed slug. A 403 there would confirm
# that somebody has registered the page, which is exactly the signal a competitor watching for a
# launch wants. The editor account holds CREATOR and has not been given a page role yet, so it is
# the account that proves it.
code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"PUBLISHED"}' "$OUTSIDER_TOKEN")"
check "a plain USER is stopped by the role gate, before the page is loaded" 403 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"PUBLISHED"}' "$EDITOR_TOKEN")"
check "a CREATOR with no role on the page gets 404, not 403" 404 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"PUBLISHED"}' "$OWNER_TOKEN")"
check "its admin publishes it" 200 "$code" "$(body)"
check "the state is PUBLISHED" PUBLISHED "$(json state <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID")"
check "a published page opens anonymously" 200 "$code" "$(body)"
check "and carries no viewer role" "" "$(json viewerRole <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/pages/by-slug/$SLUG")"
check "and opens by slug anonymously" 200 "$code" "$(body)"

# Now that the page is visible, a refusal is 403 rather than 404 — pretending an
# obviously-visible page is absent would make a client reload instead of understand.
code="$(request PATCH "/api/v1/pages/$PAGE_ID" '{"name":"Hijacked"}' "$OUTSIDER_TOKEN")"
check "an outsider editing a PUBLISHED page is 403, not 404" 403 "$code" "$(body)"

# ---------------------------------------------------------------- roles

printf '\n\033[33mRoles\033[0m\n'

code="$(request POST "/api/v1/pages/$PAGE_ID/roles" \
  "{\"userId\":\"$EDITOR_ID\",\"role\":\"EDITOR\"}" "$OWNER_TOKEN")"
check "the admin grants EDITOR" 200 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/roles" \
  "{\"userId\":\"$ANALYST_ID\",\"role\":\"ANALYST\"}" "$OWNER_TOKEN")"
check "the admin grants ANALYST" 200 "$code" "$(body)"

ROSTER_SIZE="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
print(len(d) if isinstance(d, list) else -1)" <<<"$(body)")"
check "the roster is three" 3 "$ROSTER_SIZE" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID/roles" "" "$ANALYST_TOKEN")"
# An analyst can see who else can act. Hiding the roster from them would leave them unable to
# discover who to ask for anything.
check "an ANALYST reads the roster" 200 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID/roles" "" "$OUTSIDER_TOKEN")"
check "an outsider cannot read the roster" 403 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/roles" \
  "{\"userId\":\"$OUTSIDER_ID\",\"role\":\"ADMIN\"}" "$EDITOR_TOKEN")"
check "an EDITOR cannot grant a role" 403 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/roles" \
  "{\"userId\":\"$OUTSIDER_ID\",\"role\":\"ADMIN\"}" "$ANALYST_TOKEN")"
check "an ANALYST cannot grant a role" 403 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/roles" \
  "{\"userId\":\"$OWNER_ID\",\"role\":\"EDITOR\"}" "$OWNER_TOKEN")"
# Self-demotion is the same trap as demoting the last admin, by another route.
check "an admin cannot change their own role" 400 "$code" "$(body)"

code="$(request DELETE "/api/v1/pages/$PAGE_ID/roles/$OWNER_ID" '' "$OWNER_TOKEN")"
# The owner is the account the page belongs to. Removing them would leave owner_id pointing at
# somebody with no role.
check "the owner cannot be removed from the roster" 400 "$code" "$(body)"

code="$(request DELETE "/api/v1/pages/$PAGE_ID/roles/$ANALYST_ID" '' "$OWNER_TOKEN")"
check "a non-admin role can be removed" 204 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/roles" \
  "{\"userId\":\"$ANALYST_ID\",\"role\":\"ANALYST\"}" "$OWNER_TOKEN")"
check "and re-granted" 200 "$code" "$(body)"

# ---------------------------------------------------------------- what an ANALYST cannot do

printf '\n\033[33mThe ANALYST asymmetry\033[0m\n'

code="$(request PATCH "/api/v1/pages/$PAGE_ID" '{"description":"Edited by the analyst"}' \
  "$ANALYST_TOKEN")"
check "an ANALYST cannot edit the page" 403 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"UNPUBLISHED"}' "$ANALYST_TOKEN")"
check "an ANALYST cannot unpublish it" 403 "$code" "$(body)"

code="$(request DELETE "/api/v1/pages/$PAGE_ID" '' "$ANALYST_TOKEN")"
check "an ANALYST cannot delete it" 403 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID/insights" "" "$ANALYST_TOKEN")"
# The entire reason the role exists: numbers without posting rights.
check "an ANALYST CAN read insights" 200 "$code" "$(body)"

code="$(request PATCH "/api/v1/pages/$PAGE_ID" '{"description":"Edited by the editor"}' \
  "$EDITOR_TOKEN")"
check "an EDITOR cannot edit page settings either" 403 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID/insights" "" "$OUTSIDER_TOKEN")"
check "an outsider cannot read insights" 403 "$code" "$(body)"

# ---------------------------------------------------------------- followers

printf '\n\033[33mFollowers\033[0m\n'

code="$(request POST "/api/v1/pages/$PAGE_ID/followers" '' "$OUTSIDER_TOKEN")"
check "an outsider follows a published page" 200 "$code" "$(body)"
check "the follower count is one" 1 "$(json followerCount <<<"$(body)")" "$(body)"
check "and the viewer is marked as following" True "$(json viewerFollows <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/followers" '' "$OUTSIDER_TOKEN")"
check "following again is idempotent" 200 "$code" "$(body)"
check "and does not double-count" 1 "$(json followerCount <<<"$(body)")" "$(body)"

code="$(request GET /api/v1/pages/following "" "$OUTSIDER_TOKEN")"
FOLLOWING="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') or []
print('yes' if any(i['id'] == sys.argv[1] for i in items) else '')" "$PAGE_ID" <<<"$(body)")"
if [[ "$FOLLOWING" == "yes" ]]; then
  ok "the page appears in the follower's own list"
else
  bad "the followed page is missing from /pages/following"
fi

code="$(request DELETE "/api/v1/pages/$PAGE_ID/followers" '' "$OUTSIDER_TOKEN")"
check "unfollowing works" 200 "$code" "$(body)"
check "and the count returns to zero" 0 "$(json followerCount <<<"$(body)")" "$(body)"

code="$(request DELETE "/api/v1/pages/$PAGE_ID/followers" '' "$OUTSIDER_TOKEN")"
check "unfollowing again is idempotent" 200 "$code" "$(body)"

# Re-followed, so the insights assertions below have something to count.
request POST "/api/v1/pages/$PAGE_ID/followers" '' "$OUTSIDER_TOKEN" >/dev/null

# ---------------------------------------------------------------- insights

printf '\n\033[33mInsights\033[0m\n'

code="$(request GET "/api/v1/pages/$PAGE_ID/insights?days=7" "" "$OWNER_TOKEN")"
check "the admin reads seven days of insights" 200 "$code" "$(body)"
check "the follower count is reported" 1 "$(json followerCount <<<"$(body)")" "$(body)"
check "gross growth is flagged as such" True "$(json netGrowthOnly <<<"$(body)")" "$(body)"
SERIES_LEN="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
print(len(d.get('series') or []))" <<<"$(body)")"
check "the daily series has one point per requested day" 7 "$SERIES_LEN" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID/insights?days=400" "" "$OWNER_TOKEN")"
check "a window beyond the ceiling is a field error" 400 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/insights/reconcile" '' "$OWNER_TOKEN")"
check "reconciling the counter succeeds" 200 "$code" "$(body)"
# The counter is advanced by targeted increments on the request path, so drift means a bug or a
# manual write. Reporting zero drift is the assertion that the increments are correct.
check "and reports no drift" True "$(json alreadyCorrect <<<"$(body)")" "$(body)"

# ---------------------------------------------------------------- verification

printf '\n\033[33mVerification\033[0m\n'

code="$(request POST "/api/v1/pages/$PAGE_ID/verification" \
  '{"evidence":["https://example.test/press"]}' "$OWNER_TOKEN")"
check "the admin requests verification" 201 "$code" "$(body)"
REQUEST_ID="$(json id <<<"$(body)")"
check "it is PENDING" PENDING "$(json state <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/verification" \
  '{"evidence":["https://example.test/again"]}' "$OWNER_TOKEN")"
check "a second pending request is refused" 409 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/verification" \
  '{"evidence":[]}' "$EDITOR_TOKEN")"
check "an EDITOR cannot request verification" 403 "$code" "$(body)"

# The decision is staff-only, on a separate controller, behind a permission no product role
# holds — including the page's own admin, who has every other capability on it.
code="$(request POST "/api/v1/admin/page-verifications/$REQUEST_ID/decision" \
  '{"approve":true}' "$OWNER_TOKEN")"
check "the page's own admin cannot decide it" 403 "$code" "$(body)"

code="$(request GET /api/v1/admin/page-verifications "" "$OWNER_TOKEN")"
check "nor read the staff queue" 403 "$code" "$(body)"

JUSTIFY="reviewed the submitted press evidence"

# `pages:verification:decide:any` is held by TRUST_SAFETY_ADMIN and SUPER_ADMIN only, and both
# roles require a WebAuthn-class factor — not the amr={otp} session that POST /auth/verify-email
# issues. A shell script cannot produce a valid WebAuthn assertion (the signature needs real
# ES256 over a real clientDataJSON), so this suite legitimately cannot hold a session that
# satisfies the gate. That refusal is asserted rather than worked around: a TRUST_SAFETY_ADMIN
# route that opened to an emailed code would be the defect, and this is the assertion that would
# catch it.
#
# The decision's own rules are asserted in `VerificationRequestEntityTest` instead — the
# approve/reject state change, the note a rejection needs, and the fact that the double-decision
# 409 comes from PageService rather than the entity. That is the same split every module here
# uses: domain invariants in JUnit, HTTP behaviour in a smoke suite.
code="$(request GET /api/v1/admin/page-verifications "" "$STAFF_TOKEN")"
if [[ "$code" == "200" ]]; then
  ok "staff read the queue                                        200"
  STAFF_READY=yes
else
  STAFF_READY=""
  check "the staff queue demands a WebAuthn-class factor" MFA_REQUIRED \
    "$(json error.code <<<"$(body)")" "$(body)"
  ok "  …so the decision's rules are asserted in VerificationRequestEntityTest instead"
fi

if [[ -n "$STAFF_READY" ]]; then
  # A justification is required by the interceptor before the handler runs, so its absence is a
  # 400 about a missing header rather than a permission problem. Telling those apart is the
  # difference between "add the header" and "ask for access".
  code="$(request POST "/api/v1/admin/page-verifications/$REQUEST_ID/decision" \
    '{"approve":true,"note":"no justification header"}' "$STAFF_TOKEN")"
  check "a decision without a justification is refused" 400 "$code" "$(body)"
  check "  JUSTIFICATION_REQUIRED" JUSTIFICATION_REQUIRED "$(json error.code <<<"$(body)")"

  code="$(request POST "/api/v1/admin/page-verifications/$REQUEST_ID/decision" \
    '{"approve":false}' "$STAFF_TOKEN" "$JUSTIFY")"
  # A rejection with no reason is one the requester cannot act on, so they resubmit and the
  # queue grows. Enforced in the entity, so it holds for any future caller.
  check "a rejection with no reason is refused" 400 "$code" "$(body)"

  code="$(request POST "/api/v1/admin/page-verifications/$REQUEST_ID/decision" \
    '{"approve":true,"note":"Press coverage checks out."}' "$STAFF_TOKEN" "$JUSTIFY")"
  check "staff approve it" 200 "$code" "$(body)"
  check "the request is APPROVED" APPROVED "$(json state <<<"$(body)")" "$(body)"

  code="$(request GET "/api/v1/pages/$PAGE_ID" "" "$OWNER_TOKEN")"
  check "the page is now verified" True "$(json verified <<<"$(body)")" "$(body)"

  code="$(request POST "/api/v1/admin/page-verifications/$REQUEST_ID/decision" \
    '{"approve":true,"note":"again"}' "$STAFF_TOKEN" "$JUSTIFY")"
  check "an already-decided request cannot be decided twice" 409 "$code" "$(body)"

  # Revocation lives under /admin, not under the page: it is a staff action on the page rather
  # than something the page's own admins can reach, and the URL says so.
  code="$(request POST "/api/v1/admin/pages/$PAGE_ID/verification/revoke" '' "$STAFF_TOKEN" \
    "$JUSTIFY")"
  check "staff revoke the badge" 200 "$code" "$(body)"
  check "and the page is no longer verified" False "$(json verified <<<"$(body)")" "$(body)"
fi

# The page's own admin cannot reach the revoke route either, and that holds regardless of
# whether this suite could satisfy the staff gate — so it is asserted outside the branch.
code="$(request POST "/api/v1/admin/pages/$PAGE_ID/verification/revoke" '' "$OWNER_TOKEN" \
  "$JUSTIFY")"
check "the page's own admin cannot revoke its badge" 403 "$code" "$(body)"

# ---------------------------------------------------------------- search and discovery

printf '\n\033[33mSearch and discovery\033[0m\n'

code="$(request GET "/api/v1/pages/search?q=Nexora%20Probe")"
check "a published page is searchable anonymously" 200 "$code" "$(body)"
FOUND="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
rows = d if isinstance(d, list) else []
print('yes' if any(r['id'] == sys.argv[1] for r in rows) else '')" "$PAGE_ID" <<<"$(body)")"
if [[ "$FOUND" == "yes" ]]; then
  ok "and is found by name"
else
  bad "a published page is not findable by name"
fi

code="$(request GET "/api/v1/pages/search?q=a")"
# One character matches most of the table and is never a real query. Refusing beats returning
# a page that looks like a result set.
EMPTY="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = []
print(len(d) if isinstance(d, list) else -1)" <<<"$(body)")"
check "a one-character query returns nothing" 0 "$EMPTY" "$(body)"

code="$(request GET /api/v1/pages/mine "" "$ANALYST_TOKEN")"
MINE="$(python3 -c "
import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
items = d.get('items') or []
print('yes' if any(i['id'] == sys.argv[1] for i in items) else '')" "$PAGE_ID" <<<"$(body)")"
if [[ "$MINE" == "yes" ]]; then
  # /pages/mine is role-holder scoped, so an analyst's own list includes the page they can
  # read the numbers for.
  ok "an ANALYST's own page list includes it"
else
  bad "an ANALYST's page list is missing a page they hold a role on"
fi

# ---------------------------------------------------------------- unpublishing and deletion

printf '\n\033[33mUnpublishing and deletion\033[0m\n'

code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"UNPUBLISHED"}' "$OWNER_TOKEN")"
check "the admin unpublishes it" 200 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID" "" "$OUTSIDER_TOKEN")"
check "an UNPUBLISHED page is 404 to an outsider" 404 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID" "" "$ANALYST_TOKEN")"
# Unpublishing is not deletion: the roster survives, so a role holder still reads it and can
# republish. A brand going quiet for a season should not have to rebuild its audience.
check "but its role holders still read it" 200 "$code" "$(body)"

code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"PUBLISHED"}' "$OWNER_TOKEN")"
check "republishing restores it" 200 "$code" "$(body)"
check "with its followers intact" 1 "$(json followerCount <<<"$(body)")" "$(body)"

code="$(request DELETE "/api/v1/pages/$PAGE_ID" '' "$EDITOR_TOKEN")"
check "an EDITOR cannot delete it" 403 "$code" "$(body)"

code="$(request DELETE "/api/v1/pages/$PAGE_ID" '' "$OWNER_TOKEN")"
check "its admin deletes it" 204 "$code" "$(body)"

code="$(request GET "/api/v1/pages/$PAGE_ID" "" "$OWNER_TOKEN")"
check "a deleted page is 404 even to its admin" 404 "$code" "$(body)"

code="$(request POST /api/v1/pages \
  "{\"slug\":\"$SLUG\",\"name\":\"Squatter\",\"category\":\"Technology\"}" "$EDITOR_TOKEN")"
# The slug is never released. Reusing it would let somebody claim the address of a brand
# people already hold links to.
check "a deleted page's slug cannot be claimed" 409 "$code" "$(body)"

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
