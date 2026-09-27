#!/usr/bin/env bash
# Creates (or refreshes) the test accounts a k6 run authenticates as, and writes them to a
# gitignored JSON file that the k6 scripts read in their init context.
#
# Why a separate step instead of registering inside k6
# ----------------------------------------------------
# Registration needs the six-digit email code. scripts/smoke-*.sh read it from the API log
# (the `log` mail provider) or from Mailpit. k6 cannot read a file after init, and the signup
# limiter (3 per hour per IP, fail-closed) refuses the 4th registration from one runner anyway.
# So accounts are created here, once, with exactly the method the smoke suites use
# (scripts/lib/nexora-lib.sh: nexora_verification_code), and k6 only ever reads the result.
#
# Per account this script: registers, verifies the email, resolves the userId, opens
# `privacy.messaging.who_can_message` to EVERYONE (so the paired account receives messages
# as delivered rather than as a message request), and publishes one PUBLIC seed post that
# the reaction / comment / post-detail scenarios target. Accounts are then paired (0<->1,
# 2<->3, ...) and a direct conversation is opened for every pair.
#
# Usage:
#   tests/load/provision-accounts.sh [COUNT]          create COUNT new accounts (default 8)
#   tests/load/provision-accounts.sh --refresh        re-issue tokens for the accounts in the file
#
# Environment (all optional):
#   LOAD_BASE_URL            API base URL                          (default http://localhost:8080)
#   LOAD_ACCOUNTS_FILE       output file          (default tests/load/.accounts/accounts.json)
#   LOAD_APP_LOG             API log for the `log` mail provider   (default /tmp/boot12.log)
#   NEXORA_MAILPIT_URL       Mailpit, used when the API sends SMTP (default http://localhost:8025)
#   LOAD_CLEAR_RATE_LIMITS   auto | 1 | 0                           (default auto)
#       auto clears the local Redis `nexora:v1:rl:*` buckets before each signup/login ONLY when
#       LOAD_BASE_URL points at localhost / 127.0.0.1. It is never done against a shared
#       environment: there the limiter is the control under test, and provisioning at scale
#       needs an approved seeding path instead (see tests/load/README.md).
#
# Access tokens live 15 minutes. Run `--refresh` right before a k6 run if provisioning was
# longer ago than that. Refresh tokens rotate, so after a k6 run that refreshed tokens itself
# the file's refresh tokens are consumed; --refresh then falls back to password login.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# Read-only reuse of the shared helpers: Redis access and verification-code lookup.
source "$REPO_ROOT/scripts/lib/nexora-lib.sh"

BASE="${LOAD_BASE_URL:-http://localhost:8080}"
OUT="${LOAD_ACCOUNTS_FILE:-$SCRIPT_DIR/.accounts/accounts.json}"
APP_LOG="${LOAD_APP_LOG:-/tmp/boot12.log}"
CLEAR_MODE="${LOAD_CLEAR_RATE_LIMITS:-auto}"
APP_VERSION="${LOAD_APP_VERSION:-0.1.0}"

MODE=create
COUNT=8
case "${1:-}" in
  --refresh) MODE=refresh ;;
  -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
  '') ;;
  *)
    [[ "$1" =~ ^[0-9]+$ ]] || { echo "COUNT must be a number, got '$1'" >&2; exit 2; }
    COUNT="$1"
    ;;
esac

is_local_target() {
  [[ "$BASE" =~ ^https?://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(/|$) ]]
}

case "$CLEAR_MODE" in
  auto) if is_local_target; then CLEAR=1; else CLEAR=0; fi ;;
  1)
    if ! is_local_target; then
      echo "refusing LOAD_CLEAR_RATE_LIMITS=1 against non-local $BASE" >&2
      exit 2
    fi
    CLEAR=1
    ;;
  *) CLEAR=0 ;;
esac

maybe_clear_limits() {
  [[ "$CLEAR" == 1 ]] && nexora_clear_rate_limits
  return 0
}

BODY_FILE="$(mktemp -t nexora-load-provision.XXXXXX)"
trap 'rm -f "$BODY_FILE"' EXIT

# request <METHOD> <path> <device-id> [json-body] [bearer] -> prints the HTTP status
request() {
  local method="$1" path="$2" device="$3" data="${4:-}" token="${5:-}"
  local args=(-s -m 20 -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path"
              -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web'
              -H "X-Nexora-App-Version: $APP_VERSION"
              -H "X-Nexora-Device-Id: $device")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}
body() { cat "$BODY_FILE" 2>/dev/null; }
# json <dotted.key> - reads the last response body
json() {
  python3 -c "import json,sys
try: d = json.load(open(sys.argv[2]))
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1" "$BODY_FILE"
}

echo "Nexora load-test account provisioning"
echo "  base      : $BASE"
echo "  file      : $OUT"
echo "  mode      : $MODE"
echo "  clear rl  : $([[ $CLEAR == 1 ]] && echo "yes ($(nexora_redis_describe))" || echo no)"

code="$(request GET /actuator/health provision-probe)"
[[ "$code" == 200 ]] || { echo "API not healthy at $BASE (HTTP $code)" >&2; exit 1; }

# ------------------------------------------------------------------ refresh
if [[ "$MODE" == refresh ]]; then
  [[ -r "$OUT" ]] || { echo "no accounts file at $OUT; provision first" >&2; exit 1; }
  TMP_TSV="$(mktemp -t nexora-load-refresh.XXXXXX)"
  python3 -c "import json,sys
for a in json.load(open(sys.argv[1]))['accounts']:
    print('\t'.join([a['email'], a['password'], a['deviceId'], a.get('refreshToken') or '-']))" "$OUT" >"$TMP_TSV"
  RESULTS="$(mktemp -t nexora-load-refresh-out.XXXXXX)"
  ok=0; failed=0
  while IFS=$'\t' read -r email password device refresh; do
    access=""; new_refresh=""
    if [[ "$refresh" != "-" ]]; then
      code="$(request POST /api/v1/auth/refresh "$device" "{\"refreshToken\":\"$refresh\"}")"
      if [[ "$code" == 200 ]]; then
        access="$(json accessToken)"; new_refresh="$(json refreshToken)"
      fi
    fi
    if [[ -z "$access" ]]; then
      maybe_clear_limits
      payload="$(python3 -c 'import json,sys; print(json.dumps({"identifier":sys.argv[1],"password":sys.argv[2]}))' "$email" "$password")"
      code="$(request POST /api/v1/auth/login "$device" "$payload")"
      if [[ "$code" == 200 && "$(json status)" == AUTHENTICATED ]]; then
        access="$(json tokens.accessToken)"; new_refresh="$(json tokens.refreshToken)"
      fi
    fi
    if [[ -n "$access" ]]; then
      printf '%s\t%s\t%s\n' "$email" "$access" "$new_refresh" >>"$RESULTS"; ok=$((ok + 1))
    else
      echo "  FAIL  $email: HTTP $code $(body | head -c 200)" >&2; failed=$((failed + 1))
    fi
  done <"$TMP_TSV"
  python3 - "$OUT" "$RESULTS" <<'PY'
import json, sys, time
path, results = sys.argv[1], sys.argv[2]
doc = json.load(open(path))
fresh = {}
for line in open(results):
    email, access, refresh = line.rstrip("\n").split("\t")
    fresh[email] = (access, refresh)
for a in doc["accounts"]:
    if a["email"] in fresh:
        a["accessToken"], a["refreshToken"] = fresh[a["email"]]
doc["tokensIssuedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
json.dump(doc, open(path, "w"), indent=2)
PY
  rm -f "$TMP_TSV" "$RESULTS"
  echo "  refreshed $ok, failed $failed"
  [[ "$failed" == 0 ]]
  exit $?
fi

# ------------------------------------------------------------------ create
(( COUNT >= 2 )) || { echo "COUNT must be at least 2 (accounts are paired for messaging)" >&2; exit 2; }
(( COUNT % 2 == 0 )) || { COUNT=$((COUNT + 1)); echo "  note  rounded COUNT up to $COUNT so every account has a pair"; }

RUN_ID="$(date +%s)"
PASSWORD_BASE="load-${RUN_ID}-$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 12)"
ROWS="$(mktemp -t nexora-load-rows.XXXXXX)"
failed=0

for ((i = 0; i < COUNT; i++)); do
  handle="lt${RUN_ID}_${i}"
  email="${handle}@nexora.test"
  password="${PASSWORD_BASE}-${i}"
  device="k6-load-${RUN_ID}-${i}"

  maybe_clear_limits
  code="$(request POST /api/v1/auth/register "$device" "$(cat <<JSON
{"handle":"$handle","displayName":"Load Test $i","email":"$email",
 "password":"$password","birthDate":"1990-01-01","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  if [[ "$code" != 202 ]]; then
    echo "  FAIL  register $handle: HTTP $code $(body | head -c 200)" >&2
    [[ "$code" == 429 ]] && echo "        signup limiter fired; against a shared env this is expected - see README" >&2
    failed=$((failed + 1)); break
  fi

  otp=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    otp="$(nexora_verification_code "$APP_LOG" "$email" 2>/dev/null)"
    [[ -n "$otp" ]] && break
    sleep 1
  done
  if [[ -z "$otp" ]]; then
    echo "  FAIL  no verification code for $email (checked $APP_LOG and Mailpit)" >&2
    failed=$((failed + 1)); break
  fi

  code="$(request POST /api/v1/auth/verify-email "$device" "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  access="$(json accessToken)"; refresh="$(json refreshToken)"
  if [[ "$code" != 200 || -z "$access" ]]; then
    echo "  FAIL  verify $email: HTTP $code $(body | head -c 200)" >&2
    failed=$((failed + 1)); break
  fi

  request GET /api/v1/users/me "$device" "" "$access" >/dev/null
  user_id="$(json userId)"

  code="$(request PATCH /api/v1/privacy/settings "$device" \
      '{"changes":{"privacy.messaging.who_can_message":"EVERYONE"}}' "$access")"
  [[ "$code" == 200 ]] || echo "  warn  privacy widen for $handle: HTTP $code" >&2

  code="$(request POST /api/v1/posts "$device" \
      "{\"body\":\"k6 seed post $i ($RUN_ID)\",\"audience\":\"PUBLIC\"}" "$access")"
  post_id="$(json id)"
  [[ "$code" == 201 && -n "$post_id" ]] || echo "  warn  seed post for $handle: HTTP $code $(body | head -c 160)" >&2

  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$handle" "$email" "$password" "$device" "$user_id" "$access" "$refresh" "$post_id" >>"$ROWS"
  printf '  ok    %-28s %s\n' "$handle" "$user_id"
done

created="$(wc -l <"$ROWS" | tr -d ' ')"
if (( created < 2 )); then
  echo "  only $created account(s) created; nothing written" >&2
  rm -f "$ROWS"; exit 1
fi

# Pair accounts and open one direct conversation per pair.
PAIRS="$(mktemp -t nexora-load-pairs.XXXXXX)"
python3 -c "import sys
rows = [l.rstrip('\n').split('\t') for l in open(sys.argv[1])]
for i in range(0, len(rows) - 1, 2):
    print('\t'.join([str(i), rows[i][3], rows[i][5], rows[i + 1][4]]))" "$ROWS" >"$PAIRS"
CONVS="$(mktemp -t nexora-load-convs.XXXXXX)"
while IFS=$'\t' read -r idx device access partner; do
  code="$(request POST /api/v1/conversations/direct "$device" "{\"userId\":\"$partner\"}" "$access")"
  conv="$(json id)"
  [[ "$code" == 200 && -n "$conv" ]] || echo "  warn  conversation for pair $idx: HTTP $code $(body | head -c 160)" >&2
  printf '%s\t%s\n' "$idx" "$conv" >>"$CONVS"
done <"$PAIRS"

mkdir -p "$(dirname "$OUT")"
python3 - "$ROWS" "$CONVS" "$OUT" "$BASE" <<'PY'
import json, sys, time
rows_path, convs_path, out, base = sys.argv[1:5]
keys = ["handle", "email", "password", "deviceId", "userId", "accessToken", "refreshToken", "postId"]
accounts = [dict(zip(keys, l.rstrip("\n").split("\t"))) for l in open(rows_path)]
convs = {}
for line in open(convs_path):
    idx, conv = line.rstrip("\n").split("\t")
    convs[int(idx)] = conv or None
for i, a in enumerate(accounts):
    a["postId"] = a["postId"] or None
    pair = i - (i % 2)
    partner = pair + 1 if i % 2 == 0 else pair
    a["partnerUserId"] = accounts[partner]["userId"] if partner < len(accounts) else None
    a["conversationId"] = convs.get(pair)
if len(accounts) % 2:
    accounts = accounts[:-1]  # an unpaired tail cannot message anyone
now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
json.dump({"baseUrl": base, "createdAt": now, "tokensIssuedAt": now, "accounts": accounts},
          open(out, "w"), indent=2)
print(f"  wrote {len(accounts)} accounts to {out}")
PY
chmod 600 "$OUT" 2>/dev/null || true
rm -f "$ROWS" "$PAIRS" "$CONVS"
[[ "$failed" == 0 ]]
