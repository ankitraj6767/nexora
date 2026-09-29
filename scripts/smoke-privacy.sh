#!/usr/bin/env bash
# End-to-end proof that the visibility evaluator enforces privacy.
#
# Registers two real accounts and exercises the decisions that matter, against the
# running API. Nothing is stubbed: every assertion is an HTTP response produced by
# PrivacyDecisionService reading real rows.
#
# What this proves that a unit test cannot:
#   - the gate is actually wired into the read path, not merely present;
#   - a denial is a 404 with the resource's own code, indistinguishable from absent;
#   - field-level gating hides a field without failing the whole read;
#   - blocking destroys the follow edge rather than just adding a row;
#   - anonymous and authenticated readers go through the same evaluator.
#
# Usage:
#   scripts/smoke-privacy.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot8.log}"
SUFFIX="$(date +%s)"
PASSWORD="visibility-check-passphrase-${SUFFIX}"

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-52s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-52s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "${body:0:300}"
    fail=$((fail + 1))
  fi
}

json() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

body() { cat /tmp/nexora-privacy-body.json 2>/dev/null; }

# request METHOD path [json] [token]
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 15 -o /tmp/nexora-privacy-body.json -w '%{http_code}'
              -X "$method" "$BASE$path"
              -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web'
              -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

# Rate-limit buckets are cleared through scripts/lib/nexora-lib.sh, which resolves
# Redis over the network when a client is available and falls back to docker exec.
# That indirection is what lets this suite run in CI, where the service container
# has a generated name.
clear_rate_limits() { nexora_clear_rate_limits; }

# Registers an account and returns its access token on stdout. Everything else to stderr.
register_account() {
  local handle="$1" email="$2"
  clear_rate_limits

  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Privacy Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1990-03-11","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  if [[ "$code" != "202" ]]; then
    echo "    could not register $handle (HTTP $code): $(body)" >&2
    return 1
  fi

  sleep 1
  local otp
  # Address-scoped, so a mail sent to another account cannot be picked up here. See
  # nexora_mail_variable in scripts/lib/nexora-lib.sh for why a grep is not enough.
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  if [[ -z "$otp" ]]; then
    echo "    no verification code in $APP_LOG for $handle" >&2
    return 1
  fi

  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  if [[ "$code" != "200" ]]; then
    echo "    could not verify $handle (HTTP $code): $(body)" >&2
    return 1
  fi
  json accessToken <<<"$(body)"
}

echo "Nexora privacy smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts --------------------------------------------------------------

echo "accounts"
HANDLE_A="viewer_${SUFFIX}"
HANDLE_B="subject_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "viewer_${SUFFIX}@nexora.test")"
TOKEN_B="$(register_account "$HANDLE_B" "subject_${SUFFIX}@nexora.test")"

if [[ -z "${TOKEN_A:-}" || -z "${TOKEN_B:-}" ]]; then
  echo "  FAIL  could not create both accounts; aborting"
  exit 1
fi
echo "  ok    registered and verified two accounts"
pass=$((pass + 1))

request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null
ID_A="$(json userId <<<"$(body)")"
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null
ID_B="$(json userId <<<"$(body)")"
[[ -n "$ID_A" && -n "$ID_B" ]] \
    && { echo "  ok    resolved both account ids"; pass=$((pass + 1)); } \
    || { echo "  FAIL  could not resolve account ids"; fail=$((fail + 1)); }

# --- default visibility ----------------------------------------------------

echo
echo "default profile visibility (EVERYONE)"
code="$(request GET "/api/v1/users/$HANDLE_B")"
check "anonymous read of a public profile" 200 "$code" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_A")"
check "authenticated read of a public profile" 200 "$code" "$(body)"
label="$(json relationshipLabel <<<"$(body)")"
check "  relationship label is NONE" NONE "$label" "$(body)"

code="$(request GET "/api/v1/users/nobody_${SUFFIX}")"
check "unknown handle is 404" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  unknown handle error code" USER_NOT_FOUND "$err" "$(body)"

# --- tightening profile visibility to FRIENDS ------------------------------

echo
echo "profile visibility = FRIENDS"
code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.profile.visibility":"FRIENDS"}}' "$TOKEN_B")"
check "B tightens profile visibility" 200 "$code" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B")"
check "anonymous read now 404" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  denial uses USER_NOT_FOUND, not FORBIDDEN" USER_NOT_FOUND "$err" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_A")"
check "non-friend read now 404" 404 "$code" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_B")"
check "B can still see B" 200 "$code" "$(body)"

# Restore, so the following-based assertions are about the field setting only.
request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.profile.visibility":"EVERYONE"}}' "$TOKEN_B" >/dev/null
code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_A")"
check "loosening restores access" 200 "$code" "$(body)"

# --- field-level gating ----------------------------------------------------

echo
echo "field-level gating (location = FOLLOWERS)"
code="$(request PATCH /api/v1/users/me/profile \
    '{"bio":"Testing the visibility evaluator.","locationText":"Mumbai"}' "$TOKEN_B")"
check "B sets a bio and a location" 200 "$code" "$(body)"
own_location="$(json locationText <<<"$(body)")"
check "  B sees its own location" Mumbai "$own_location" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_A")"
check "A reads B's profile" 200 "$code" "$(body)"
seen_bio="$(json bio <<<"$(body)")"
seen_location="$(json locationText <<<"$(body)")"
[[ -n "$seen_bio" ]] \
    && { echo "  ok    bio is visible (default EVERYONE)"; pass=$((pass + 1)); } \
    || { echo "  FAIL  bio should be visible"; fail=$((fail + 1)); }
[[ -z "$seen_location" ]] \
    && { echo "  ok    location withheld from a non-follower"; pass=$((pass + 1)); } \
    || { echo "  FAIL  location leaked to a non-follower: $seen_location"; fail=$((fail + 1)); }

echo
echo "following unlocks the followers-only field"
code="$(request POST "/api/v1/graph/follows/$ID_B" "" "$TOKEN_A")"
check "A follows B" 200 "$code" "$(body)"
following="$(json following <<<"$(body)")"
check "  edge is active, not pending" True "$following" "$(body)"

code="$(request POST "/api/v1/graph/follows/$ID_B" "" "$TOKEN_A")"
check "  following twice is 409" 409 "$code" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_A")"
seen_location="$(json locationText <<<"$(body)")"
check "  location now visible to a follower" Mumbai "$seen_location" "$(body)"
label="$(json relationshipLabel <<<"$(body)")"
check "  relationship label is FOLLOWING" FOLLOWING "$label" "$(body)"

code="$(request GET "/api/v1/graph/counts/$ID_B" "" "$TOKEN_A")"
check "counts are readable" 200 "$code" "$(body)"
followers="$(json followers <<<"$(body)")"
check "  B has one follower" 1 "$followers" "$(body)"

# --- self-targeting --------------------------------------------------------

echo
echo "self-targeting is refused"
code="$(request POST "/api/v1/graph/follows/$ID_A" "" "$TOKEN_A")"
check "following yourself is 400" 400 "$code" "$(body)"
code="$(request POST "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_A")"
check "blocking yourself is 400" 400 "$code" "$(body)"

# --- blocking --------------------------------------------------------------

echo
echo "blocking"
code="$(request POST "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_B")"
check "B blocks A" 204 "$code" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_A")"
check "A can no longer read B's profile" 404 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  block denial is USER_NOT_FOUND" USER_NOT_FOUND "$err" "$(body)"

# The block is bidirectional: B cannot read A either, even though A blocked nobody.
code="$(request GET "/api/v1/users/$HANDLE_A" "" "$TOKEN_B")"
check "B cannot read A either (bidirectional)" 404 "$code" "$(body)"

code="$(request GET "/api/v1/graph/relationship/$ID_B" "" "$TOKEN_A")"
check "relationship endpoint also 404" 404 "$code" "$(body)"

# A blocked account is still blockable and still visible anonymously, because the
# block is about the pair, not about the account.
code="$(request GET "/api/v1/users/$HANDLE_B")"
check "anonymous read unaffected by the pair block" 200 "$code" "$(body)"

code="$(request POST "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_B")"
check "blocking twice is idempotent" 204 "$code" "$(body)"

echo
echo "the block cascade destroyed the follow edge"
code="$(request DELETE "/api/v1/graph/blocks/$ID_A" "" "$TOKEN_B")"
check "B unblocks A" 204 "$code" "$(body)"

code="$(request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_A")"
check "A can read B again" 200 "$code" "$(body)"
label="$(json relationshipLabel <<<"$(body)")"
check "  follow was NOT restored by unblocking" NONE "$label" "$(body)"
seen_location="$(json locationText <<<"$(body)")"
[[ -z "$seen_location" ]] \
    && { echo "  ok    followers-only field hidden again"; pass=$((pass + 1)); } \
    || { echo "  FAIL  location still visible after the follow was destroyed"; fail=$((fail + 1)); }

code="$(request GET "/api/v1/graph/counts/$ID_B" "" "$TOKEN_A")"
followers="$(json followers <<<"$(body)")"
check "  B's follower count is back to zero" 0 "$followers" "$(body)"

# --- graph list visibility -------------------------------------------------

echo
echo "graph list visibility"
code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.graph.followers_list_visibility":"NO_ONE"}}' "$TOKEN_B")"
check "B hides its followers list" 200 "$code" "$(body)"

code="$(request GET "/api/v1/graph/counts/$ID_B" "" "$TOKEN_A")"
check "counts still 200" 200 "$code" "$(body)"
followers="$(json followers <<<"$(body)")"
[[ -z "$followers" ]] \
    && { echo "  ok    hidden count is null, not zero"; pass=$((pass + 1)); } \
    || { echo "  FAIL  hidden count leaked as $followers"; fail=$((fail + 1)); }

# --- settings semantics ----------------------------------------------------

echo
echo "settings semantics"
code="$(request GET /api/v1/privacy/settings "" "$TOKEN_B")"
check "B reads its settings" 200 "$code" "$(body)"
setting_count="$(python3 -c "
import json,sys
try: print(len(json.load(sys.stdin).get('settings') or []))
except Exception: print(0)" <<<"$(body)")"
# Pinned deliberately. The catalogue is served from PrivacySetting.values(), so a setting added to
# the enum and to nothing else — no default reasoning, no minor default, no label in the web form, no
# row in PRIVACY_MODEL.md §2 — appears here silently. This number failing is the prompt to go and do
# the other four. Last raised from 33 to 34 by `privacy.profile.birthday_visibility` (V1074, profile
# birthday; NO_ONE by default and forced for minors).
check "  full catalogue returned" 34 "$setting_count" ""

explicit_count="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print(sum(1 for s in d.get('settings') or [] if s.get('explicit')))
except Exception: print(-1)" <<<"$(body)")"
# Two distinct keys were changed above: profile.visibility (set to FRIENDS, then back to
# EVERYONE - still explicit, because the user made a choice even though it now matches the
# default) and graph.followers_list_visibility. Setting a key twice does not make it two
# explicit keys.
[[ "$explicit_count" -ge 2 ]] \
    && { echo "  ok    changed keys marked explicit ($explicit_count)"; pass=$((pass + 1)); } \
    || { echo "  FAIL  expected at least 2 explicit keys, got $explicit_count"; fail=$((fail + 1)); }

# The key set back to its default value must still be explicit, so a later change to the
# product default cannot move it.
visibility_explicit="$(python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    for s in d.get('settings') or []:
        if s.get('key') == 'privacy.profile.visibility':
            print('true' if s.get('explicit') else 'false'); break
    else: print('missing')
except Exception: print('error')" <<<"$(body)")"
check "  a key reset to its default stays explicit" true "$visibility_explicit" ""

code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.profile.visibility":"NOT_A_REAL_VALUE"}}' "$TOKEN_B")"
check "an invalid value is 400" 400 "$code" "$(body)"

code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.not.a.real.key":"EVERYONE"}}' "$TOKEN_B")"
check "an unknown key is 400" 400 "$code" "$(body)"

code="$(request GET /api/v1/privacy/settings)"
check "settings require authentication" 401 "$code" "$(body)"

# --- ProfileView.indexable --------------------------------------------------
# Whether a crawler may index this profile. True only for an ACTIVE adult account that opted in to
# search-engine indexing and whose profile is visible to EVERYONE.

echo
echo "profile indexable flag"
psql_value() { nexora_psql_raw -tAq -c "$1" 2>/dev/null | tr -d '[:space:]'; }
request GET "/api/v1/users/$HANDLE_B" >/dev/null
check "indexable is false by default (indexing is opt-in)" False "$(json indexable <<<"$(body)")" "$(body)"
code="$(request PATCH /api/v1/privacy/settings '{"changes":{"privacy.search_engine_indexing":true}}' "$TOKEN_B")"
check "B opts in to search-engine indexing" 200 "$code" "$(body)"
request GET "/api/v1/users/$HANDLE_B" >/dev/null
check "  indexable is now true" True "$(json indexable <<<"$(body)")" "$(body)"
request PATCH /api/v1/privacy/settings '{"changes":{"privacy.profile.visibility":"FOLLOWERS"}}' "$TOKEN_B" >/dev/null
request GET "/api/v1/users/$HANDLE_B" "" "$TOKEN_B" >/dev/null
check "  a profile not visible to everyone is never indexable" False "$(json indexable <<<"$(body)")" "$(body)"
request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.profile.visibility":"EVERYONE","privacy.search_engine_indexing":false}}' "$TOKEN_B" >/dev/null
request GET "/api/v1/users/$HANDLE_B" >/dev/null
check "  and opting out again clears it" False "$(json indexable <<<"$(body)")" "$(body)"

# --- handle change -------------------------------------------------------------

echo
echo "handle change"
H_OLD="renamer_${SUFFIX}"; H_NEW="renamed_${SUFFIX}"
TOKEN_C="$(register_account "$H_OLD" "renamer_${SUFFIX}@nexora.test")"
TOKEN_D="$(register_account "bystander_${SUFFIX}" "bystander_${SUFFIX}@nexora.test")"
request GET /api/v1/users/me "" "$TOKEN_C" >/dev/null; ID_C="$(json userId <<<"$(body)")"
[[ -n "$TOKEN_C" && -n "$TOKEN_D" && -n "$ID_C" ]] && { echo "  ok    two more accounts"; pass=$((pass + 1)); } \
    || { echo "  FAIL  could not register the handle-change accounts"; fail=$((fail + 1)); }
clear_rate_limits

code="$(request GET "/api/v1/users/handles/$H_NEW/availability")"
check "the availability check requires a token" 401 "$code" "$(body)"
code="$(request GET "/api/v1/users/handles/$H_NEW/availability" "" "$TOKEN_C")"
check "a free handle is available" 200 "$code" "$(body)"
check "  available is true" True "$(json available <<<"$(body)")" "$(body)"
check "  and the account may change now" "" "$(json nextChangeAt <<<"$(body)")" "$(body)"
request GET "/api/v1/users/handles/$HANDLE_A/availability" "" "$TOKEN_C" >/dev/null
check "another account's handle is TAKEN" TAKEN "$(json reason <<<"$(body)")" "$(body)"
request GET "/api/v1/users/handles/$H_OLD/availability" "" "$TOKEN_C" >/dev/null
check "one's own handle is CURRENT" CURRENT "$(json reason <<<"$(body)")" "$(body)"
request GET "/api/v1/users/handles/ab/availability" "" "$TOKEN_C" >/dev/null
check "a malformed handle is INVALID" INVALID "$(json reason <<<"$(body)")" "$(body)"
request GET "/api/v1/users/handles/admin/availability" "" "$TOKEN_C" >/dev/null
check "a reserved handle reads as TAKEN, not as reserved" TAKEN "$(json reason <<<"$(body)")" "$(body)"

code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$HANDLE_A\"}" "$TOKEN_C")"
check "changing to a taken handle is 409" 409 "$code" "$(body)"
check "  as HANDLE_TAKEN" HANDLE_TAKEN "$(json error.code <<<"$(body)")" "$(body)"
code="$(request PATCH /api/v1/users/me/handle '{"handle":"a..b"}' "$TOKEN_C")"
check "a malformed handle is 400" 400 "$code" "$(body)"
code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$H_OLD\"}" "$TOKEN_C")"
check "the current handle is 400 (unchanged)" 400 "$code" "$(body)"
code="$(request PATCH /api/v1/users/me/handle '{}' "$TOKEN_C")"
check "a missing handle is 400" 400 "$code" "$(body)"
code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$H_NEW\"}")"
check "changing a handle requires a token" 401 "$code" "$(body)"

H_NEW_UPPER="$(tr '[:lower:]' '[:upper:]' <<<"$H_NEW")"
code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$H_NEW_UPPER\"}" "$TOKEN_C")"
check "the account changes its handle" 200 "$code" "$(body)"
check "  normalised to lower case" "$H_NEW" "$(json handle <<<"$(body)")" "$(body)"
check "  reports the previous one" "$H_OLD" "$(json previousHandle <<<"$(body)")" "$(body)"
[[ -n "$(json nextChangeAt <<<"$(body)")" ]] && { echo "  ok      and when the next change is possible"; pass=$((pass + 1)); } \
    || { echo "  FAIL    nextChangeAt missing"; fail=$((fail + 1)); }
code="$(request GET "/api/v1/users/$H_NEW")"
check "  the profile answers at the new handle" 200 "$code" "$(body)"
code="$(request GET "/api/v1/users/$H_OLD")"
check "  and no longer at the old one" 404 "$code" "$(body)"
request GET /api/v1/users/me "" "$TOKEN_C" >/dev/null
check "  /users/me carries it" "$H_NEW" "$(json handle <<<"$(body)")" "$(body)"
sleep 3
alerts="$(psql_value "SELECT count(*) FROM notifications_notification WHERE recipient_id='$ID_C' AND category='SECURITY_ALERT'")"
[[ "${alerts:-0}" -ge 1 ]] && { echo "  ok      the owner receives a security alert"; pass=$((pass + 1)); } \
    || { echo "  FAIL    no security alert for the handle change"; fail=$((fail + 1)); }
audited="$(psql_value "SELECT count(*) FROM security_audit_event WHERE actor_id='$ID_C' AND action LIKE 'users.handle.change%'")"
[[ "${audited:-0}" -ge 1 ]] && { echo "  ok      the change is audited"; pass=$((pass + 1)); } \
    || { echo "  FAIL    no audit row for the handle change"; fail=$((fail + 1)); }
history="$(psql_value "SELECT count(*) FROM identity_handle_history WHERE user_id='$ID_C' AND previous_handle='$H_OLD' AND new_handle='$H_NEW' AND previous_handle_skeleton IS NOT NULL")"
check "  identity_handle_history records it, with the skeleton" 1 "$history"

code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"again_${SUFFIX}\"}" "$TOKEN_C")"
check "a second change inside the cooldown is 422" 422 "$code" "$(body)"
check "  as CONTACT_CHANGE_TOO_SOON" CONTACT_CHANGE_TOO_SOON "$(json error.code <<<"$(body)")" "$(body)"
request GET "/api/v1/users/handles/again_${SUFFIX}/availability" "" "$TOKEN_C" >/dev/null
[[ -n "$(json nextChangeAt <<<"$(body)")" ]] && { echo "  ok      availability reports the cooldown"; pass=$((pass + 1)); } \
    || { echo "  FAIL    availability omits the cooldown"; fail=$((fail + 1)); }

# The release hold: the old handle, and its look-alikes, stay unavailable to everybody else.
request GET "/api/v1/users/handles/$H_OLD/availability" "" "$TOKEN_D" >/dev/null
check "the released handle is held from other accounts" TAKEN "$(json reason <<<"$(body)")" "$(body)"
H_LOOKALIKE="renamer.${SUFFIX}"
request GET "/api/v1/users/handles/$H_LOOKALIKE/availability" "" "$TOKEN_D" >/dev/null
check "  and so is a confusable look-alike of it" TAKEN "$(json reason <<<"$(body)")" "$(body)"
code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$H_OLD\"}" "$TOKEN_D")"
check "  another account cannot take it" 409 "$code" "$(body)"
code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$H_LOOKALIKE\"}" "$TOKEN_D")"
check "  nor its look-alike" 409 "$code" "$(body)"
code="$(request GET "/api/v1/auth/handle-available?handle=$H_OLD")"
check "  and signup reports it unavailable" False "$(json available <<<"$(body)")" "$(body)"

# Every attempt is metered, successful or not.
limited=""
for _ in $(seq 1 12); do
  code="$(request PATCH /api/v1/users/me/handle "{\"handle\":\"$HANDLE_A\"}" "$TOKEN_D")"
  if [[ "$code" == "429" ]]; then limited=yes; break; fi
done
[[ -n "$limited" ]] && { echo "  ok    repeated attempts are rate limited (429)"; pass=$((pass + 1)); } \
    || { echo "  FAIL  twelve failed attempts were never rate limited"; fail=$((fail + 1)); }
clear_rate_limits

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
