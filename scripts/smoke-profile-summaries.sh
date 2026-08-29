#!/usr/bin/env bash
# End-to-end proof for GET /api/v1/users/summaries — batch profile hydration.
#
# Why this endpoint exists, and therefore what this suite has to prove
# --------------------------------------------------------------------
# Almost every list payload in this product carries bare user ids on purpose:
# `socialgraph` returns ids so it need not depend on `profiles`, and a notification
# stores an `actorId` rather than a denormalised name that would go stale. Both are the
# right dependency direction, and both left clients holding ids they could not render.
# Before this route existed nothing in the API turned a user id into a name — only
# `/{handle}` and `/me` — which is why the notification tray shipped rendering every
# actor as the literal word "Someone".
#
# What this proves that a unit test cannot:
#   - the route is reachable and requires a session (it is not a public bulk lookup);
#   - the privacy gate runs per id, so an account that hides itself is OMITTED rather
#     than returned as a tombstone — omission is the whole security property, because a
#     placeholder row would confirm that the id names a real account;
#   - the response is therefore SHORTER than the request, and a caller keying by
#     position rather than by userId would mis-attribute every row after the first gap;
#   - a block omits in both directions;
#   - the id ceiling is refused rather than silently truncated;
#   - duplicate ids collapse instead of being billed and returned twice.
#
# The omission assertions are the reason this file exists. Every one of them looks
# identical to "the account does not exist", which is exactly the point — and none of
# them is observable from a test that only ever asks for ids it can see.
#
# Usage:
#   scripts/smoke-profile-summaries.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nexora-api.log}"
SUFFIX="$(date +%s)"
PASSWORD="summaries-check-passphrase-${SUFFIX}"

# Per-PID body file. The other suites share a fixed path and therefore cannot run
# concurrently — two overlapping runs read each other's bodies and report failures that
# are one clobbered temp file.
BODY="/tmp/nexora-summaries-body.$$.json"

pass=0
fail=0
failures=()

check() {
  local label="$1" expected="$2" actual="$3" extra="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-56s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-56s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$extra" ]] && printf '        %s\n' "${extra:0:300}"
    fail=$((fail + 1))
    failures+=("$label (expected $expected, got $actual)")
  fi
}

body() { cat "$BODY" 2>/dev/null; }

json() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

# Number of summaries in the response array.
count_results() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print('parse-error'); sys.exit(0)
print(len(d) if isinstance(d, list) else 'not-a-list')"
}

# Whether a given userId appears in the response array.
has_user() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print('parse-error'); sys.exit(0)
if not isinstance(d, list): print('not-a-list'); sys.exit(0)
print('yes' if any(r.get('userId') == sys.argv[1] for r in d) else 'no')" "$1"
}

# A field of the entry for a given userId.
user_field() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
if not isinstance(d, list): sys.exit(0)
for r in d:
    if r.get('userId') == sys.argv[1]:
        v = r.get(sys.argv[2])
        print('' if v is None else v)
        break" "$1" "$2"
}

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o "$BODY" -w '%{http_code}'
              -X "$method" "$BASE$path"
              -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web'
              -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

clear_rate_limits() { nexora_clear_rate_limits; }

# Registers an account. Echoes "accessToken userId" on stdout.
register_account() {
  local handle="$1" email="$2"
  clear_rate_limits

  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Summary Probe $handle","email":"$email",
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

  local token
  token="$(json accessToken <<<"$(body)")"
  [[ -z "$token" ]] && { echo "    no access token for $handle" >&2; return 1; }

  # The id comes from /users/me rather than from registration, because the register
  # response deliberately does not carry one.
  request GET /api/v1/users/me '' "$token" >/dev/null
  local uid
  uid="$(json userId <<<"$(body)")"
  [[ -z "$uid" ]] && { echo "    no userId for $handle" >&2; return 1; }

  printf '%s %s\n' "$token" "$uid"
}

echo "Nexora profile-summaries smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

# --- accounts --------------------------------------------------------------
echo "accounts"
H_VIEWER="sumview_${SUFFIX}"
H_OPEN="sumopen_${SUFFIX}"
H_PRIVATE="sumpriv_${SUFFIX}"
H_BLOCKER="sumblock_${SUFFIX}"

read -r TOKEN_VIEWER ID_VIEWER < <(register_account "$H_VIEWER" "sumview_${SUFFIX}@nexora.test")
read -r TOKEN_OPEN ID_OPEN < <(register_account "$H_OPEN" "sumopen_${SUFFIX}@nexora.test")
read -r TOKEN_PRIVATE ID_PRIVATE < <(register_account "$H_PRIVATE" "sumpriv_${SUFFIX}@nexora.test")
read -r TOKEN_BLOCKER ID_BLOCKER < <(register_account "$H_BLOCKER" "sumblock_${SUFFIX}@nexora.test")

if [[ -z "${TOKEN_VIEWER:-}" || -z "${TOKEN_OPEN:-}" || -z "${TOKEN_PRIVATE:-}" || -z "${TOKEN_BLOCKER:-}" ]]; then
  echo "  FAIL  could not establish four accounts; aborting" >&2
  exit 1
fi
echo "  ok    registered and verified four accounts"
echo

# --- reachability and authentication ---------------------------------------
echo "reachability"

code="$(request GET "/api/v1/users/summaries?ids=$ID_OPEN" '')"
check "anonymous is refused" 401 "$code" "$(body)"

# The control that makes the 401 above meaningful: a genuinely absent route under the
# same prefix must 404, otherwise "401" could just mean "the prefix is protected".
code="$(request GET "/api/v1/users/no-such-route-${SUFFIX}" '' "$TOKEN_VIEWER")"
check "absent sibling route is 404 (control)" 404 "$code" "$(body)"

code="$(request GET "/api/v1/users/summaries?ids=$ID_OPEN" '' "$TOKEN_VIEWER")"
check "authenticated read succeeds" 200 "$code" "$(body)"
check "  returns the one visible account" 1 "$(count_results <<<"$(body)")"
check "  and it is the right one" yes "$(has_user "$ID_OPEN" <<<"$(body)")"
check "  handle is populated" "$H_OPEN" "$(user_field "$ID_OPEN" handle <<<"$(body)")"
check "  verified flag is present and false" False "$(python3 -c "
import json,sys
d=json.load(sys.stdin)
print([r.get('verified') for r in d if r.get('userId')==sys.argv[1]][0])" "$ID_OPEN" <<<"$(body)" 2>/dev/null || echo missing)"
echo

# --- the omission property -------------------------------------------------
echo "privacy: denied ids are omitted, not tombstoned"

# Tighten the private account's profile visibility to FRIENDS. The viewer is not a
# friend, so it must vanish from the batch entirely.
code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.profile.visibility":"FRIENDS"}}' "$TOKEN_PRIVATE")"
check "private account tightens PROFILE_VISIBILITY" 200 "$code" "$(body)"

# The principal cache would otherwise serve the old decision for up to its TTL.
nexora_clear_principal_cache >/dev/null 2>&1 || true
sleep 1

code="$(request GET "/api/v1/users/summaries?ids=$ID_OPEN,$ID_PRIVATE" '' "$TOKEN_VIEWER")"
check "batch with one visible and one hidden is 200" 200 "$code" "$(body)"
# This is the assertion the suite exists for. Two ids in, one summary out.
check "  response is SHORTER than the request" 1 "$(count_results <<<"$(body)")"
check "  the visible account is present" yes "$(has_user "$ID_OPEN" <<<"$(body)")"
check "  the hidden account is ABSENT (no tombstone)" no "$(has_user "$ID_PRIVATE" <<<"$(body)")"

# A hidden account and a nonexistent one must be indistinguishable.
RANDOM_ID="00000000-0000-4000-8000-0000000000ff"
code="$(request GET "/api/v1/users/summaries?ids=$RANDOM_ID" '' "$TOKEN_VIEWER")"
check "unknown id is 200 with an empty array" 200 "$code" "$(body)"
check "  no entry for an unknown id" 0 "$(count_results <<<"$(body)")"
echo

# --- self is always visible ------------------------------------------------
echo "self"
code="$(request GET "/api/v1/users/summaries?ids=$ID_VIEWER" '' "$TOKEN_VIEWER")"
check "caller can always resolve itself" 200 "$code" "$(body)"
check "  own summary returned" yes "$(has_user "$ID_VIEWER" <<<"$(body)")"

# The private account resolving itself proves the tightened setting gates *others*
# rather than breaking the owner's own reads.
code="$(request GET "/api/v1/users/summaries?ids=$ID_PRIVATE" '' "$TOKEN_PRIVATE")"
check "private account resolves itself despite FRIENDS" 200 "$code" "$(body)"
check "  own summary returned" yes "$(has_user "$ID_PRIVATE" <<<"$(body)")"
echo

# --- blocks omit in both directions ----------------------------------------
echo "blocks"
code="$(request POST "/api/v1/graph/blocks/$ID_VIEWER" '' "$TOKEN_BLOCKER")"
check "blocker blocks the viewer" 204 "$code" "$(body)"
nexora_clear_principal_cache >/dev/null 2>&1 || true
sleep 1

code="$(request GET "/api/v1/users/summaries?ids=$ID_BLOCKER,$ID_OPEN" '' "$TOKEN_VIEWER")"
check "blocked-by direction is 200" 200 "$code" "$(body)"
check "  the blocker is omitted for the blocked viewer" no "$(has_user "$ID_BLOCKER" <<<"$(body)")"
check "  an unrelated account is still returned" yes "$(has_user "$ID_OPEN" <<<"$(body)")"

# And the other direction: the block is bidirectional, so the blocker cannot resolve
# the person they blocked either.
code="$(request GET "/api/v1/users/summaries?ids=$ID_VIEWER" '' "$TOKEN_BLOCKER")"
check "blocker direction is 200" 200 "$code" "$(body)"
check "  the blocked account is omitted for the blocker too" no "$(has_user "$ID_VIEWER" <<<"$(body)")"
echo

# --- input handling --------------------------------------------------------
echo "input handling"

# Duplicates collapse. A notification tray legitimately names the same actor on six
# rows, and paying for it six times would penalise the common case.
code="$(request GET "/api/v1/users/summaries?ids=$ID_OPEN,$ID_OPEN,$ID_OPEN" '' "$TOKEN_VIEWER")"
check "duplicate ids are accepted" 200 "$code" "$(body)"
check "  and collapse to one entry" 1 "$(count_results <<<"$(body)")"

# Over the ceiling is refused, not truncated. A caller that sent 400 ids and got 100
# summaries would render three quarters of its list as "not available" and read that as
# a privacy refusal.
many="$(python3 -c "print(','.join('00000000-0000-4000-8000-%012d' % i for i in range(101)))")"
code="$(request GET "/api/v1/users/summaries?ids=$many" '' "$TOKEN_VIEWER")"
check "101 ids is refused, not truncated" 400 "$code" "$(body)"
check "  refusal names the field" ids "$(python3 -c "
import json,sys
try: d=json.load(sys.stdin)
except Exception: sys.exit(0)
det=(d.get('error') or {}).get('details') or []
print(det[0].get('field','') if det and isinstance(det,list) and isinstance(det[0],dict) else '')" <<<"$(body)" 2>/dev/null || echo "")"

code="$(request GET "/api/v1/users/summaries?ids=not-a-uuid" '' "$TOKEN_VIEWER")"
check "a malformed id is rejected" 400 "$code" "$(body)"

code="$(request GET "/api/v1/users/summaries" '' "$TOKEN_VIEWER")"
check "a missing ids parameter is rejected" 400 "$code" "$(body)"
echo

# --- friendship makes a hidden account visible -----------------------------
# The mirror image of the omission assertions: the SAME id that was absent becomes
# present once the relationship the setting asks for exists. Without this, "omitted"
# could equally mean "this endpoint never returns that account".
echo "the gate, not the endpoint, is doing the work"
code="$(request POST "/api/v1/graph/friend-requests/$ID_VIEWER" '{}' "$TOKEN_PRIVATE")"
REQ_ID="$(json requestId <<<"$(body)")"
check "private account sends a friend request" 201 "$code" "$(body)"

if [[ -n "$REQ_ID" ]]; then
  code="$(request POST "/api/v1/graph/friend-requests/$REQ_ID/accept" '' "$TOKEN_VIEWER")"
  check "viewer accepts" 204 "$code" "$(body)"
  nexora_clear_principal_cache >/dev/null 2>&1 || true
  sleep 1

  code="$(request GET "/api/v1/users/summaries?ids=$ID_PRIVATE" '' "$TOKEN_VIEWER")"
  check "now 200" 200 "$code" "$(body)"
  check "  the previously hidden account is NOW returned" yes "$(has_user "$ID_PRIVATE" <<<"$(body)")"
else
  echo "  FAIL  no requestId returned; cannot complete the friendship leg"
  fail=$((fail + 1))
  failures+=("friend request id missing")
fi
echo

rm -f "$BODY"

echo "----------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
if (( fail > 0 )); then
  printf 'failures:\n'
  for f in "${failures[@]}"; do printf '  - %s\n' "$f"; done
  exit 1
fi
exit 0
