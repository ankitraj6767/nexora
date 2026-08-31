#!/usr/bin/env bash
# End-to-end proof that `Idempotency-Key` is honoured.
#
# Everything this exercises was already in the tree and unreachable: the store, both its
# implementations, the scope type, the header constant, the CORS allow-list entry and both
# error codes with copy in two languages. Nothing called any of it, so a client could send
# the header and be silently ignored — which is worse than not offering it, because a
# mobile outbox retrying a queued post would create a second post and look correct doing it.
#
# The assertions are chosen to catch the failures that look like successes:
#
#   - a genuine retry must return the SAME post id, not a second post. Counting rows is the
#     only assertion that distinguishes a working dedupe from a header being ignored, since
#     both produce a 201 the client is happy with;
#   - the replay must carry the ORIGINAL status. A 201 that replays as 200 breaks a client
#     that branches on it, and the store's own contract only records a body;
#   - the same key with a DIFFERENT body must be refused with 409, not executed and not
#     replayed — executing means the key bought nothing, replaying answers a question
#     nobody asked;
#   - the same key from a DIFFERENT account must be a different operation, or one account
#     is served another's stored response through a header;
#   - the same key on a DIFFERENT route must be a different operation;
#   - a malformed key must be a 400, not a 500. IdempotencyScope throws
#     IllegalArgumentException, which lands in INTERNAL_ERROR unless it is translated;
#   - a refused request must NOT hold its key, or one 4xx turns into a minute of 503s.
#
# Usage:
#   scripts/smoke-idempotency.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot10.log}"
SUFFIX="$(date +%s)"
PASSWORD="idempotency-check-${SUFFIX}"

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

body() { cat /tmp/nexora-idem-body.json 2>/dev/null; }
headers() { cat /tmp/nexora-idem-headers.txt 2>/dev/null; }

# request <method> <path> [data] [token] [idempotency-key]
#
# Response headers are captured as well as the body, because "was this a replay?" is only
# observable from the Idempotency-Replayed header.
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}" key="${5:-}"
  local args=(-s -m 20 -o /tmp/nexora-idem-body.json -D /tmp/nexora-idem-headers.txt
              -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: android' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$key" ]] && args+=(-H "Idempotency-Key: $key")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

register_account() {
  local handle="$1" email="$2"
  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Idempotency Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1991-07-04","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  [[ "$code" == "202" ]] || { echo "    register $handle failed: $code $(body)" >&2; return 1; }
  sleep 1
  local otp
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "    no code for $handle" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "    verify $handle failed: $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

# How many posts this account has. The assertion that a replay created nothing.
post_count() {
  local token="$1"
  request GET "/api/v1/posts/mine?limit=100" "" "$token" >/dev/null
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(-1); sys.exit(0)
print(len(d) if isinstance(d, list) else len(d.get('items', [])))" <<<"$(body)"
}

echo "Idempotency smoke — $BASE"
echo "  postgres: $(nexora_pg_describe)"
echo "  redis:    $(nexora_redis_describe)"
echo

# --- accounts --------------------------------------------------------------

TOKEN_A="$(register_account "idem_a_$SUFFIX" "idem-a-$SUFFIX@nexora.test")" || exit 1
TOKEN_B="$(register_account "idem_b_$SUFFIX" "idem-b-$SUFFIX@nexora.test")" || exit 1
ok "two accounts registered and verified"

KEY="idem-${SUFFIX}-alpha"
POST_BODY="{\"body\":\"idempotent post $SUFFIX\",\"audience\":\"PUBLIC\"}"

# --- a genuine retry -------------------------------------------------------

echo
echo "a genuine retry"

BEFORE="$(post_count "$TOKEN_A")"

code="$(request POST /api/v1/posts "$POST_BODY" "$TOKEN_A" "$KEY")"
check "first send is created" 201 "$code" "$(body)"
FIRST_ID="$(json id <<<"$(body)")"
[[ -n "$FIRST_ID" ]] && ok "  the first send returned a post id" || bad "  the first send returned no id"

if grep -qi '^idempotency-replayed:' <<<"$(headers)"; then
  bad "  the first send must not be marked as a replay"
else
  ok "  the first send is not marked as a replay"
fi

code="$(request POST /api/v1/posts "$POST_BODY" "$TOKEN_A" "$KEY")"
# The status is the original one, replayed. A 200 here would break a client branching on 201.
check "  the retry replays the original 201" 201 "$code" "$(body)"
SECOND_ID="$(json id <<<"$(body)")"

if [[ -n "$FIRST_ID" && "$FIRST_ID" == "$SECOND_ID" ]]; then
  ok "  the retry returns the SAME post id"
else
  bad "  the retry returned a different post id ($FIRST_ID vs $SECOND_ID)"
fi

if grep -qi '^idempotency-replayed: *true' <<<"$(headers)"; then
  ok "  the retry is announced as a replay"
else
  bad "  the retry is not announced as a replay"
fi

AFTER="$(post_count "$TOKEN_A")"
# The assertion the suite exists for. Everything above would also pass against a server that
# ignored the header entirely and created a second post each time.
if [[ "$BEFORE" -ge 0 && "$AFTER" -eq $((BEFORE + 1)) ]]; then
  ok "  exactly one post was created by two identical sends"
else
  bad "  post count went from $BEFORE to $AFTER — the retry created a second post"
fi

# --- the same key, a different body ----------------------------------------

echo
echo "the same key with different details"

code="$(request POST /api/v1/posts \
  "{\"body\":\"a completely different post\",\"audience\":\"PUBLIC\"}" "$TOKEN_A" "$KEY")"
check "is refused as a reused key" 409 "$code" "$(body)"
check "  with the IDEMPOTENCY_KEY_REUSED code" "IDEMPOTENCY_KEY_REUSED" \
  "$(json error.code <<<"$(body)")" "$(body)"

# --- scope isolation -------------------------------------------------------

echo
echo "scope isolation"

code="$(request POST /api/v1/posts "$POST_BODY" "$TOKEN_B" "$KEY")"
# Two clients both choosing the same key must not share an entry, or the second is served the
# first's stored response — a disclosure of another account's data through a header.
check "the same key from another account is a fresh operation" 201 "$code" "$(body)"
OTHER_ID="$(json id <<<"$(body)")"
if [[ -n "$OTHER_ID" && "$OTHER_ID" != "$FIRST_ID" ]]; then
  ok "  and produced a different post"
else
  bad "  it replayed the other account's post ($OTHER_ID)"
fi

# A report carries a different route, so the same key must not collide with the post above.
code="$(request POST /api/v1/reports \
  "{\"targetType\":\"POST\",\"targetId\":\"$FIRST_ID\",\"reason\":\"SPAM\"}" "$TOKEN_B" "$KEY")"
if [[ "$code" == "201" || "$code" == "200" ]]; then
  ok "the same key on a different route is a fresh operation ($code)"
else
  bad "the same key on a different route returned $code — routes may be colliding"
fi

# --- malformed keys --------------------------------------------------------

echo
echo "malformed keys"

code="$(request POST /api/v1/posts \
  "{\"body\":\"short key $SUFFIX\",\"audience\":\"PUBLIC\"}" "$TOKEN_A" "abc")"
# IdempotencyScope throws IllegalArgumentException for a key under 8 characters. Untranslated
# that becomes a 500 and reads as a server fault rather than the client's mistake.
check "a key under 8 characters is a 400" 400 "$code" "$(body)"

code="$(request POST /api/v1/posts \
  "{\"body\":\"bad chars $SUFFIX\",\"audience\":\"PUBLIC\"}" "$TOKEN_A" 'has spaces here')"
check "a key with illegal characters is a 400" 400 "$code" "$(body)"

# --- a refused request must not hold its key --------------------------------

echo
echo "a refused request"

REFUSED_KEY="idem-${SUFFIX}-refused"
# An empty body is refused by validation, so the operation never happened.
code="$(request POST /api/v1/posts "{\"body\":\"\",\"audience\":\"PUBLIC\"}" "$TOKEN_A" "$REFUSED_KEY")"
if [[ "$code" == "400" || "$code" == "422" ]]; then
  ok "an invalid post is refused ($code)"
else
  bad "an invalid post returned $code"
fi

code="$(request POST /api/v1/posts \
  "{\"body\":\"now a valid post $SUFFIX\",\"audience\":\"PUBLIC\"}" "$TOKEN_A" "$REFUSED_KEY")"
# The claim must have been released. Without abandon() this is a 503 for the whole TTL, which
# turns one validation error into a minutes-long outage for that client.
check "  reusing its key afterwards is allowed" 201 "$code" "$(body)"

# --- a key on a read -------------------------------------------------------

echo
echo "a key where it has no meaning"

code="$(request GET "/api/v1/posts/$FIRST_ID" "" "$TOKEN_A" "$KEY")"
# Ignored rather than refused, so a client that attaches the header uniformly is not punished.
check "a key on a GET is ignored, not refused" 200 "$code" "$(body)"

# --- anonymous -------------------------------------------------------------

code="$(request POST /api/v1/auth/login \
  '{"identifier":"nobody@nexora.test","password":"whatever-long-enough"}' "" "$KEY")"
if [[ "$code" == "401" || "$code" == "400" || "$code" == "429" ]]; then
  ok "an anonymous request with a key is unaffected by idempotency ($code)"
else
  bad "an anonymous request with a key returned $code"
fi

# --- summary ---------------------------------------------------------------

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
