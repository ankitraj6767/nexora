#!/usr/bin/env bash
# Seeds a development database with a small, coherent world.
#
# Why this drives the HTTP API instead of running INSERTs
# ------------------------------------------------------
# A SQL seed file is faster to write and is the wrong tool, because it bypasses
# every invariant the application maintains. It would happily produce a post with
# no outbox row (so it never reaches a feed), a follow edge with no counter
# increment (so profile counts are wrong), a friendship in one direction only, a
# password that does not satisfy the policy, or an unverified account in a state
# no registration can produce. Every one of those looks fine in the database and
# breaks a screen — and worse, it teaches a developer that a broken shape is
# normal.
#
# Driving the API means the seed data is, by construction, data the product can
# actually create: it passes validation, raises the same domain events, writes the
# same audit rows and fans out through the same drain worker. If a seed step
# fails, that is a real defect in the write path, and this script says so instead
# of writing the row anyway.
#
# The one exception is the staff role grant, which is an INSERT. That is not a
# shortcut: granting a role needs admin:role:grant, held only by ADMIN, and ADMIN
# requires a passkey — so the FIRST staff role in any deployment comes from the
# database. It is the ordering docs/operations/RUNBOOKS.md already prescribes.
# The CREATOR grant that lets @gita own a page is an INSERT for the same reason:
# no self-serve route grants a product role either.
#
# What it seeds: eight accounts and a staff account; follows and friendships;
# posts, comments and reactions; direct, request and group conversations; a
# public and a private community, each with members and a post; a published page
# with followers and a post; an upcoming event with RSVPs; a text story; and one
# moderation case. database/seeds/README.md explains why there are no SQL seeds.
#
# Idempotent
# ----------
# Handles are fixed, not timestamped, so re-running does not accumulate a new
# world each time. An account that already exists is signed in rather than
# registered, and every graph and content step tolerates "already done". So this
# is safe to run repeatedly, and running it twice does not double anybody's
# follower count.
#
# It refuses to run against anything that is not local. The accounts have known
# passwords printed to the terminal; that is fine on a laptop and is a breach
# anywhere else.
#
# Usage:
#   scripts/seed-dev.sh [BASE_URL] [APP_LOG_PATH]
#
#   NEXORA_SEED_ALLOW_REMOTE=1   bypass the local-only guard (do not)
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"

# One password for every seeded account. Deliberately long, deliberately not
# derived from any handle — PasswordPolicy refuses a password containing the
# handle or the email local part, and compares them *folded*, so a
# handle-derived password fails registration outright.
SEED_PASSWORD="nexora-dev-seed-passphrase"

created=0
reused=0
failed=0

# ------------------------------------------------------------------ plumbing

note() { printf '  %s\n' "$1"; }
step() { printf '\n%s\n' "$1"; }
warn() { printf '  !! %s\n' "$1" >&2; failed=$((failed + 1)); }

body() { cat /tmp/nexora-seed-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 30 -o /tmp/nexora-seed-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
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

# JSON-escapes a string so post bodies may contain apostrophes and emoji without
# hand-rolled quoting. The alternative — printf into a JSON literal — breaks on
# the first realistic sentence somebody adds.
jstr() { python3 -c "import json,sys; print(json.dumps(sys.argv[1]))" "$1"; }

# ------------------------------------------------------------------ guard rails

step "Nexora development seed"
note "base    : $BASE"
note "app log : $APP_LOG"

if [[ "${NEXORA_SEED_ALLOW_REMOTE:-0}" != "1" ]]; then
  case "$BASE" in
    http://localhost:* | http://127.0.0.1:* | http://[::1]:*) ;;
    *)
      printf '\nRefusing to seed %s.\n' "$BASE" >&2
      printf 'This creates accounts with a printed password. Set NEXORA_SEED_ALLOW_REMOTE=1 if you\n' >&2
      printf 'genuinely mean to do that to a shared environment.\n' >&2
      exit 2
      ;;
  esac
fi

# The environment must say it is local. Checked against the API rather than
# inferred from the URL: a tunnel to staging is also "localhost".
if ! request GET /api/v1/meta/status >/dev/null; then
  printf '\nCould not reach %s. Start the API with scripts/run-api.sh.\n' "$BASE" >&2
  exit 2
fi
ENV_NAME="$(json environment <<<"$(body)")"
if [[ -n "$ENV_NAME" && "$ENV_NAME" != "LOCAL" && "$ENV_NAME" != "TEST" ]]; then
  if [[ "${NEXORA_SEED_ALLOW_REMOTE:-0}" != "1" ]]; then
    printf '\nThe API reports environment %s, not LOCAL. Refusing.\n' "$ENV_NAME" >&2
    exit 2
  fi
  warn "seeding a $ENV_NAME environment because NEXORA_SEED_ALLOW_REMOTE=1"
fi

if [[ ! -r "$APP_LOG" ]]; then
  printf '\n%s is not readable.\n' "$APP_LOG" >&2
  printf 'Verification codes are read from the API log, because the local mail provider writes\n' >&2
  printf 'them there rather than sending anything. Pass the log path as the second argument.\n' >&2
  exit 2
fi

# ------------------------------------------------------------------ accounts

# Handle, display name, bio. Obviously fictional, and deliberately varied in
# length and script so a developer sees text that stresses a layout rather than
# eight rows of "Test User".
ACCOUNTS=(
  "amara|Amara Okafor|Botanist. Photographs ferns. Mostly ferns."
  "bela|Béla Kovács|Cartographer for a living, mudlark at weekends."
  "chen|Chen Wei|Builds bicycles that are slightly too fast."
  "dara|Dara Ó Súilleabháin|Ceramics, sourdough, and one very old dog."
  "eshe|Eshe Ndiaye|Marine acoustics. Ask me about whale dialects."
  "farid|Farid Haddad|Reads timetables for pleasure. Sorry."
  "gita|Gita Raman|Structural engineer. Bridges, mostly. Some regrets."
  "hana|Hana Yoshida|Type designer. Currently arguing about one comma."
)

# The staff account is separate, and it must be, which the first version of this
# script got wrong in an instructive way.
#
# It originally granted SENIOR_MODERATOR to @hana, who also writes posts. That
# worked once and then broke every subsequent run: AuthorizationInterceptor refuses
# a staff principal whose session carries no second factor on EVERY route, so on the
# second run @hana could not read /users/me, could not set a bio and could not post
# — all with MFA_REQUIRED. The policy was working exactly as designed; the seed was
# asking one account to be both an ordinary user and a staff member, which the
# product deliberately does not allow.
#
# So the staff account does nothing else. It has no posts, no follows and no
# conversations, because the moment it holds a role it cannot perform any of them
# without enrolling a factor.
STAFF_HANDLE="nadia"
STAFF_NAME="Nadia Farrell"
STAFF_BIO="Trust & safety. This account exists to sign in to the console."

# Three keyed stores, without associative arrays.
#
# macOS ships bash 3.2 — the last GPLv2 release, from 2007 — which has no
# `declare -A`. Every script in this repo has to run there as well as on a CI
# runner's bash 5, so the portable form is a naming convention plus eval. The keys
# are handles, validated below to [a-z0-9_]+, which is exactly the set that is safe
# to interpolate into an identifier; anything else is refused rather than escaped,
# because escaping is where eval goes wrong.
kv_set() {
  case "$2" in
    *[!a-z0-9_]*)
      warn "refusing to store key '$2': not a safe identifier"
      return 1
      ;;
  esac
  eval "KV_${1}_${2}=\$3"
}

kv_get() {
  case "$2" in
    *[!a-z0-9_]*) return 0 ;;
  esac
  eval "printf '%s' \"\${KV_${1}_${2}:-}\""
}

token_of() { kv_get TOKEN "$1"; }
id_of() { kv_get USERID "$1"; }

# Registers an account, or signs in when it already exists.
#
# Registration returns 202 and needs the emailed code; 409 means a previous run
# already created it, which is the idempotency this script promises. Anything
# else is a real failure and is reported rather than skipped.
ensure_account() {
  local handle="$1" name="$2" bio="$3"
  local email="${handle}@nexora.dev"
  local code

  nexora_clear_rate_limits

  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":$(jstr "$name"),"email":"$email",
 "password":"$SEED_PASSWORD","birthDate":"1991-06-14","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"

  case "$code" in
    202)
      sleep 1
      local otp
      otp="$(nexora_verification_code "$APP_LOG" "$email")"
      if [[ -z "$otp" ]]; then
        warn "no verification code arrived for $handle"
        return 1
      fi
      code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
      if [[ "$code" != "200" ]]; then
        warn "verifying $handle failed: $code $(body)"
        return 1
      fi
      kv_set TOKEN "$handle" "$(json accessToken <<<"$(body)")"
      created=$((created + 1))
      note "created  @$handle"
      ;;
    409)
      # Already seeded. Sign in instead, which also proves the account still works.
      code="$(request POST /api/v1/auth/login \
        "{\"identifier\":\"$email\",\"password\":\"$SEED_PASSWORD\"}")"
      if [[ "$code" != "200" ]]; then
        warn "@$handle exists but will not sign in ($code). Was it seeded with a different password?"
        return 1
      fi
      kv_set TOKEN "$handle" "$(json tokens.accessToken <<<"$(body)")"
      if [[ -z "$(token_of "$handle")" ]]; then
        # An MFA_REQUIRED response has no tokens. A seeded account should not have
        # a factor, so this means somebody enrolled one by hand.
        warn "@$handle needs a second factor; skipping. Remove its MFA to reseed it."
        return 1
      fi
      reused=$((reused + 1))
      note "reused   @$handle"
      ;;
    *)
      warn "registering $handle failed: $code $(body)"
      return 1
      ;;
  esac

  local me_code
  me_code="$(request GET /api/v1/users/me "" "$(token_of "$handle")")"
  if [[ "$me_code" == "403" ]]; then
    # An account that already holds a staff role. checkStaffMfa refuses it on every
    # route until a second factor is enrolled — including reading its own profile.
    # Returns 2 rather than warning, so the caller can tell "the policy is working"
    # apart from "something is broken".
    return 2
  fi
  kv_set USERID "$handle" "$(json userId <<<"$(body)")"
  if [[ -z "$(id_of "$handle")" ]]; then
    warn "could not resolve the user id for $handle ($me_code)"
    return 1
  fi

  # A bio, so profile screens have something to render. Idempotent by nature: the
  # same PATCH twice leaves the same value.
  request PATCH /api/v1/users/me/profile \
    "{\"bio\":$(jstr "$bio")}" "$(token_of "$handle")" >/dev/null
  return 0
}

step "accounts"
HANDLES=()
for entry in "${ACCOUNTS[@]}"; do
  IFS='|' read -r handle name bio <<<"$entry"
  if ensure_account "$handle" "$name" "$bio"; then
    HANDLES+=("$handle")
  fi
done

# The staff account is created here and used for nothing until the role grant at the
# end. On a re-run it already holds the role, so every call it makes is refused with
# MFA_REQUIRED — including the profile PATCH inside ensure_account. That is the
# policy working, not a failure, so the outcome is reported and not counted against
# the run.
ensure_account "$STAFF_HANDLE" "$STAFF_NAME" "$STAFF_BIO"
case "$?" in
  0) note "staff account @$STAFF_HANDLE ready" ;;
  2) note "@$STAFF_HANDLE already holds a staff role, so it refuses ordinary calls (expected)" ;;
  *) ;;  # ensure_account has already reported it
esac

if [[ "${#HANDLES[@]}" -lt 4 ]]; then
  printf '\nOnly %d account(s) usable; not enough to seed a graph. Stopping.\n' "${#HANDLES[@]}" >&2
  exit 1
fi

# ------------------------------------------------------------------ privacy

# Two accounts widen WHO_CAN_MESSAGE so the ordinary message path is exercised
# rather than the request queue, and one keeps the default so a developer can see
# what a message request looks like. Left explicit rather than widening everybody:
# a seed where every setting is permissive hides every gate.
step "privacy settings"
for handle in amara bela; do
  [[ -n "$(token_of "$handle")" ]] || continue
  code="$(request PATCH /api/v1/privacy/settings \
    '{"changes":{"privacy.messaging.who_can_message":"EVERYONE"}}' "$(token_of "$handle")")"
  [[ "$code" == "200" ]] && note "@$handle admits messages from everyone" \
                         || warn "@$handle privacy update failed: $code"
done
note "@chen keeps the default, so message requests are visible in the console"

# ------------------------------------------------------------------ graph

# A small hand-built graph rather than random edges. Random graphs produce
# uniformly boring feeds; this one has a hub, a mutual pair, a one-way follow and
# an isolated account, which are the four cases a feed screen needs to handle.
step "follows"
FOLLOWS=(
  "bela:amara" "chen:amara" "dara:amara" "eshe:amara" "farid:amara"
  "amara:bela" "amara:chen"
  "chen:bela" "dara:bela"
  "eshe:chen"
  "gita:dara"
)
for pair in "${FOLLOWS[@]}"; do
  follower="${pair%%:*}"
  target="${pair##*:}"
  [[ -n "$(token_of "$follower")" && -n "$(id_of "$target")" ]] || continue
  code="$(request POST "/api/v1/graph/follows/$(id_of "$target")" "" "$(token_of "$follower")")"
  case "$code" in
    200) ;;
    409) ;;  # already following: the idempotent case
    *) warn "@$follower -> @$target follow failed: $code $(body)" ;;
  esac
done
note "${#FOLLOWS[@]} follow edge(s); @hana follows nobody, on purpose"

step "friendships"
# A friendship needs a request and an acceptance, so it cannot be faked with one
# row. Both halves go through the API.
FRIENDSHIPS=("amara:bela" "amara:dara" "chen:eshe")
for pair in "${FRIENDSHIPS[@]}"; do
  a="${pair%%:*}"
  b="${pair##*:}"
  [[ -n "$(token_of "$a")" && -n "$(token_of "$b")" ]] || continue

  code="$(request POST "/api/v1/graph/friend-requests/$(id_of "$b")" "" "$(token_of "$a")")"
  if [[ "$code" != "200" && "$code" != "201" && "$code" != "409" ]]; then
    warn "friend request @$a -> @$b failed: $code $(body)"
    continue
  fi

  # Find the request from B's side and accept it. Reading it back rather than
  # keeping the id from the response, so an already-pending request from an
  # earlier run is also accepted.
  request GET /api/v1/graph/friend-requests/incoming "" "$(token_of "$b")" >/dev/null
  request_id="$(python3 -c "
import json,sys
try: rows = json.load(open('/tmp/nexora-seed-body.json'))
except Exception: sys.exit(0)
rows = rows.get('items', rows) if isinstance(rows, dict) else rows
if not isinstance(rows, list): sys.exit(0)
for row in rows:
    # RequestView calls the other party 'userId', which on an incoming row is the
    # requester. Not 'requesterId': the same record serves both directions.
    if str(row.get('userId')) == sys.argv[1]:
        print(row.get('requestId') or '')
        break" "$(id_of "$a")")"

  if [[ -z "$request_id" ]]; then
    # Already friends from a previous run, which is the common case on a re-run.
    continue
  fi
  code="$(request POST "/api/v1/graph/friend-requests/$request_id/accept" "" "$(token_of "$b")")"
  [[ "$code" == "204" || "$code" == "200" ]] \
    && note "@$a and @$b are friends" \
    || warn "accepting @$a -> @$b failed: $code $(body)"
done

# ------------------------------------------------------------------ content

# Bodies carry hashtags and one mention, because those exercise the entity
# scanner, the hashtag index and the mention privacy gate — the parts of posting
# most likely to be broken by a change and least likely to be noticed.
step "posts"
POST_COUNT=0
post_of() { kv_get POST "$1"; }

seed_post() {
  local key="$1" handle="$2" audience="$3" text="$4"
  [[ -n "$(token_of "$handle")" ]] || return 1

  # Re-runnable without duplicating: the body carries a stable marker and the
  # author's own timeline is searched for it first. Cheaper and more honest than
  # an idempotency key, which would need to be stored somewhere.
  request GET /api/v1/posts/mine "" "$(token_of "$handle")" >/dev/null
  local existing
  existing="$(python3 -c "
import json,sys
try: page = json.load(open('/tmp/nexora-seed-body.json'))
except Exception: sys.exit(0)
items = page.get('items', page) if isinstance(page, dict) else page
if not isinstance(items, list): sys.exit(0)
for row in items:
    if sys.argv[1] in (row.get('body') or ''):
        print(row.get('id')); break" "[seed:$key]")"

  if [[ -n "$existing" ]]; then
    kv_set POST "$key" "$existing"
    POST_COUNT=$((POST_COUNT + 1))
    return 0
  fi

  local code
  code="$(request POST /api/v1/posts \
    "{\"body\":$(jstr "$text [seed:$key]"),\"audience\":\"$audience\"}" "$(token_of "$handle")")"
  if [[ "$code" != "201" ]]; then
    warn "post $key by @$handle failed: $code $(body)"
    return 1
  fi
  kv_set POST "$key" "$(json id <<<"$(body)")"
  POST_COUNT=$((POST_COUNT + 1))
  return 0
}

seed_post ferns amara PUBLIC \
  "Third season running the fern census in the north gully. Sixty-one fronds, which is eleven more than last year. #botany #fieldwork"
seed_post gully amara FOLLOWERS \
  "The gully after rain. I have taken this photograph forty times and it is different every time. #botany"
seed_post mudlark bela PUBLIC \
  "Found a clay pipe stem at low tide, probably 1780s. The river gives things back eventually. #mudlarking #history"
seed_post maps bela PUBLIC \
  "Spent the day on a 1:25000 sheet that has a road on it which has never existed. Somebody drew it in 1953 and nobody checked. #cartography"
seed_post bicycle chen PUBLIC \
  "Finished the frame. It is 200g lighter than the last one and I am 200g more anxious about it. #framebuilding"
seed_post brakes chen FRIENDS \
  "Honest question for the friends-only audience: is it still a bicycle if I cannot stop it? #framebuilding"
seed_post kiln dara PUBLIC \
  "Opened the kiln. Two survived, one is a lesson, one is a shard I will keep anyway. #ceramics"
seed_post whales eshe PUBLIC \
  "Twelve hours of hydrophone recordings and one very clear conversation I am not qualified to translate. #bioacoustics #marine"
seed_post timetable farid PUBLIC \
  "The 06:12 has been rescheduled to 06:14 and I would like to speak to whoever made that decision. #transit"
seed_post bridge gita PUBLIC \
  "Walked under a bridge I helped design nine years ago. Still up. #engineering"
seed_post comma hana PUBLIC \
  "Day four of the comma. It is not a comma problem, it is a spacing problem, which is worse. #typography"
seed_post private amara PRIVATE \
  "Note to self: order more acid-free sleeves."

note "$POST_COUNT post(s) present"

step "comments"
seed_comment() {
  local post_key="$1" handle="$2" text="$3"
  [[ -n "$(post_of "$post_key")" && -n "$(token_of "$handle")" ]] || return 1

  # Idempotent by search, as with posts.
  request GET "/api/v1/posts/$(post_of "$post_key")/comments" "" "$(token_of "$handle")" >/dev/null
  local existing
  existing="$(python3 -c "
import json,sys
try: page = json.load(open('/tmp/nexora-seed-body.json'))
except Exception: sys.exit(0)
items = page.get('items', page) if isinstance(page, dict) else page
if not isinstance(items, list): sys.exit(0)
for row in items:
    if sys.argv[1] in (row.get('body') or ''): print('yes'); break" "$text")"
  [[ -n "$existing" ]] && return 0

  local code
  code="$(request POST "/api/v1/posts/$(post_of "$post_key")/comments" \
    "{\"body\":$(jstr "$text")}" "$(token_of "$handle")")"
  [[ "$code" == "201" ]] || warn "comment on $post_key by @$handle failed: $code $(body)"
}

seed_comment ferns bela "Sixty-one is a suspiciously precise number."
seed_comment ferns chen "Do the fronds have names yet"
seed_comment mudlark amara "The 1780s pipe stems are the good ones."
seed_comment bicycle dara "Please do add brakes."
seed_comment whales farid "Is there a timetable"
seed_comment comma gita "It is always the spacing."

step "reactions"
# Uneven on purpose. The ranker compresses engagement logarithmically, so a seed
# where everything has one reaction demonstrates nothing about ordering.
react() {
  local post_key="$1" handle="$2" kind="$3"
  [[ -n "$(post_of "$post_key")" && -n "$(token_of "$handle")" ]] || return 0
  local code
  code="$(request PUT "/api/v1/reactions/POST/$(post_of "$post_key")" \
    "{\"reactionType\":\"$kind\"}" "$(token_of "$handle")")"
  # Setting the same reaction twice is the same intent, so 200 covers the re-run.
  [[ "$code" == "200" ]] || warn "reaction on $post_key by @$handle failed: $code $(body)"
}

for handle in bela chen dara eshe farid gita; do react ferns "$handle" LIKE; done
for handle in amara chen dara; do react mudlark "$handle" LIKE; done
for handle in amara bela; do react whales "$handle" LIKE; done
react comma hana LIKE
react bicycle amara LIKE
note "engagement is deliberately uneven, so ranking has something to order"

# ------------------------------------------------------------------ messaging

step "conversations"
if [[ -n "$(token_of amara)" && -n "$(id_of bela)" ]]; then
  code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$(id_of bela)\"}" "$(token_of amara)")"
  if [[ "$code" == "200" ]]; then
    CONV="$(json id <<<"$(body)")"
    # Opening a direct conversation is idempotent on the server — the direct key
    # is canonical — so a re-run lands on the same row and only the messages
    # below would duplicate. They are checked first.
    request GET "/api/v1/conversations/$CONV/messages" "" "$(token_of amara)" >/dev/null
    existing="$(python3 -c "
import json
try: page = json.load(open('/tmp/nexora-seed-body.json'))
except Exception: page = []
print(len(page) if isinstance(page, list) else 0)")"
    if [[ "${existing:-0}" -eq 0 ]]; then
      request POST "/api/v1/conversations/$CONV/messages" \
        "{\"body\":$(jstr "Are you going to the river walk on Saturday?"),\"clientId\":\"seed-1\"}" \
        "$(token_of amara)" >/dev/null
      request POST "/api/v1/conversations/$CONV/messages" \
        "{\"body\":$(jstr "Low tide is 07:40, which is early but the light is worth it."),\"clientId\":\"seed-2\"}" \
        "$(token_of bela)" >/dev/null
      request POST "/api/v1/conversations/$CONV/messages" \
        "{\"body\":$(jstr "07:40 is a betrayal. I will be there."),\"clientId\":\"seed-3\"}" \
        "$(token_of amara)" >/dev/null
      note "direct conversation between @amara and @bela with 3 messages"
    else
      note "direct conversation already has $existing message(s)"
    fi
  else
    warn "opening the direct conversation failed: $code $(body)"
  fi
fi

if [[ -n "$(token_of amara)" && -n "$(id_of chen)" ]]; then
  # chen kept the default WHO_CAN_MESSAGE, so this lands in a message request
  # rather than an inbox — which is the state a developer needs to be able to see.
  code="$(request POST /api/v1/conversations/direct "{\"userId\":\"$(id_of chen)\"}" "$(token_of amara)")"
  if [[ "$code" == "200" ]]; then
    CONV_REQ="$(json id <<<"$(body)")"
    request POST "/api/v1/conversations/$CONV_REQ/messages" \
      "{\"body\":$(jstr "Hello! Unsolicited question about tyre clearance."),\"clientId\":\"seed-req-1\"}" \
      "$(token_of amara)" >/dev/null
    note "a pending message request is waiting for @chen"
  fi
fi

if [[ -n "$(token_of amara)" && -n "$(id_of bela)" && -n "$(id_of dara)" ]]; then
  code="$(request POST /api/v1/conversations/group \
    "{\"title\":$(jstr "River walk"),\"memberIds\":[\"$(id_of bela)\",\"$(id_of dara)\"]}" \
    "$(token_of amara)")"
  case "$code" in
    201) note "group conversation \"River walk\" created" ;;
    # A group needs at least one addable member, and WHO_CAN_ADD_TO_GROUP defaults to
    # FRIENDS — so this depends on the friendships above having been established. If
    # they failed, this fails too, and reporting the body makes the causal order
    # visible instead of looking like a second unrelated defect.
    *) warn "group creation returned $code: $(body)" ;;
  esac
fi

# A re-run creates a second group, because a group conversation has no natural key —
# two groups with the same title and members are legitimately different groups.
# Stated rather than worked around: the alternative is searching the inbox by title,
# which would make a real duplicate impossible to seed on purpose.

# ------------------------------------------------------------------ list lookups

# Prints FIELD of the first row in the last response whose MATCH_FIELD contains
# NEEDLE. Accepts a bare list or a cursor page ({"items": [...]}), which is every
# list shape the API returns. Used by the idempotency checks below: each step reads
# back what a previous run created before creating it again.
find_in_body() {
  local match_field="$1" needle="$2" field="$3"
  python3 -c "
import json,sys
try: d = json.load(open('/tmp/nexora-seed-body.json'))
except Exception: sys.exit(0)
rows = d.get('items', d) if isinstance(d, dict) else d
if not isinstance(rows, list): sys.exit(0)
for row in rows:
    if isinstance(row, dict) and sys.argv[2] in str(row.get(sys.argv[1]) or ''):
        print(row.get(sys.argv[3]) or ''); break" "$match_field" "$needle" "$field"
}

# Posts into a container (a community or a page) unless a post carrying the seed
# marker is already on that container's timeline. The container's timeline, not
# /posts/mine, because a page post is authored by the page.
seed_container_post() {
  local key="$1" handle="$2" timeline="$3" extra="$4" text="$5"
  [[ -n "$(token_of "$handle")" ]] || return 1
  request GET "$timeline" "" "$(token_of "$handle")" >/dev/null
  if [[ -n "$(find_in_body body "[seed:$key]" id)" ]]; then
    return 0
  fi
  local code
  code="$(request POST /api/v1/posts \
    "{\"body\":$(jstr "$text [seed:$key]"),\"audience\":\"PUBLIC\",$extra}" "$(token_of "$handle")")"
  [[ "$code" == "201" ]] || { warn "post $key by @$handle failed: $code $(body)"; return 1; }
  return 0
}

# ------------------------------------------------------------------ communities

step "communities"
community_of() { kv_get COMMUNITY "$1"; }

# Creates a community, or resolves the one a previous run created. SLUG_TAKEN is
# the re-run case; the owner can always read their own community by slug, private
# or not, so the lookup cannot be refused by the visibility rule.
ensure_community() {
  local key="$1" owner="$2" slug="$3" name="$4" visibility="$5" description="$6"
  [[ -n "$(token_of "$owner")" ]] || return 1
  local code
  code="$(request POST /api/v1/communities "$(cat <<JSON
{"slug":"$slug","name":$(jstr "$name"),"description":$(jstr "$description"),
 "visibility":"$visibility","category":"hobbies","approvalRequired":false,
 "memberInviteEnabled":true}
JSON
)" "$(token_of "$owner")")"
  case "$code" in
    201) note "created  $visibility community $slug" ;;
    409)
      code="$(request GET "/api/v1/communities/by-slug/$slug" "" "$(token_of "$owner")")"
      if [[ "$code" != "200" ]]; then
        warn "community $slug exists but @$owner cannot read it ($code)"
        return 1
      fi
      note "reused   $visibility community $slug"
      ;;
    *)
      warn "creating community $slug failed: $code $(body)"
      return 1
      ;;
  esac
  kv_set COMMUNITY "$key" "$(json id <<<"$(body)")"
}

# Joins a community. A PUBLIC one admits directly; a PRIVATE one always reviews
# requests (the server forces approvalRequired on), so the owner then approves the
# request through the moderation queue — the same two steps a real member takes.
join_community() {
  local key="$1" handle="$2" owner="$3"
  local community
  community="$(community_of "$key")"
  [[ -n "$community" && -n "$(token_of "$handle")" ]] || return 0
  local code state
  code="$(request POST "/api/v1/communities/$community/join" '{}' "$(token_of "$handle")")"
  case "$code" in
    200) state="$(json state <<<"$(body)")" ;;
    409) state="$(json error.code <<<"$(body)")" ;;  # ALREADY_MEMBER or REQUEST_ALREADY_PENDING
    *) warn "@$handle joining $key failed: $code $(body)"; return 0 ;;
  esac
  [[ "$state" == "JOINED" || "$state" == "ALREADY_MEMBER" ]] && return 0

  request GET "/api/v1/communities/$community/join-requests" "" "$(token_of "$owner")" >/dev/null
  local request_id
  request_id="$(find_in_body userId "$(id_of "$handle")" id)"
  if [[ -z "$request_id" ]]; then
    warn "@$handle asked to join $key but @$owner cannot see the request"
    return 0
  fi
  code="$(request POST "/api/v1/communities/$community/join-requests/$request_id/approve" '' \
    "$(token_of "$owner")")"
  [[ "$code" == "204" ]] || warn "@$owner approving @$handle into $key failed: $code $(body)"
}

nexora_clear_rate_limits
ensure_community ferns amara fern-watchers "Fern Watchers" PUBLIC \
  "Counting fronds, arguing about spores. Anyone who has ever crouched in a gully is welcome."
ensure_community kiln dara kiln-club "Kiln Club" PRIVATE \
  "A small private group for people who share one kiln and a great many opinions about glaze."

for handle in bela chen eshe; do join_community ferns "$handle" amara; done
for handle in amara hana; do join_community kiln "$handle" dara; done

if [[ -n "$(community_of ferns)" ]]; then
  seed_container_post ferns-community bela "/api/v1/posts/community/$(community_of ferns)" \
    "\"communityId\":\"$(community_of ferns)\"" \
    "Found a hart's-tongue fern growing out of a railway bridge. Photos when the light is better. #botany"
fi
if [[ -n "$(community_of kiln)" ]]; then
  seed_container_post kiln-community amara "/api/v1/posts/community/$(community_of kiln)" \
    "\"communityId\":\"$(community_of kiln)\"" \
    "Booking the kiln for Thursday. Please do not put anything with a celadon glaze next to mine again."
fi
note "fern-watchers: @amara (owner), @bela, @chen, @eshe; kiln-club (private): @dara (owner), @amara, @hana"

# ------------------------------------------------------------------ pages

step "pages"
# Creating a page needs pages:page:create, which only CREATOR and BUSINESS hold, and
# there is no self-serve route to either — granting one needs admin:role:grant, the
# same ADMIN-with-a-passkey path as the staff grant. So CREATOR is an INSERT for the
# same reason, and only that: CREATOR is a product role, not staff, so @gita keeps
# signing in and posting normally.
PAGE_OWNER="gita"
PAGE_SLUG="bridgeworks-studio"
PAGE_ID=""
if [[ -n "$(id_of "$PAGE_OWNER")" ]]; then
  if nexora_psql_raw -tAq -c "INSERT INTO identity_user_role (id, user_id, role, granted_at, granted_by)
       VALUES (gen_random_uuid(), '$(id_of "$PAGE_OWNER")', 'CREATOR', now(), '$(id_of "$PAGE_OWNER")')
       ON CONFLICT DO NOTHING" >/dev/null 2>&1; then
    nexora_clear_principal_cache 2>/dev/null || true
    note "@$PAGE_OWNER is CREATOR, so it can own a page"
  else
    warn "could not grant @$PAGE_OWNER CREATOR; is the database reachable?"
  fi

  code="$(request POST /api/v1/pages \
    "{\"slug\":\"$PAGE_SLUG\",\"name\":$(jstr "Bridgeworks Studio"),\"category\":\"Engineering\",
      \"description\":$(jstr "Small footbridges, designed to outlast their designers.")}" \
    "$(token_of "$PAGE_OWNER")")"
  case "$code" in
    201) note "created  page $PAGE_SLUG" ;;
    409)
      code="$(request GET "/api/v1/pages/by-slug/$PAGE_SLUG" "" "$(token_of "$PAGE_OWNER")")"
      [[ "$code" == "200" ]] && note "reused   page $PAGE_SLUG" \
                             || warn "page $PAGE_SLUG exists but @$PAGE_OWNER cannot read it ($code)"
      ;;
    *) warn "creating page $PAGE_SLUG failed: $code $(body)" ;;
  esac
  PAGE_ID="$(json id <<<"$(body)")"
  PAGE_STATE="$(json state <<<"$(body)")"

  # A page starts as a DRAFT, which nobody else can see, follow or read posts from.
  if [[ -n "$PAGE_ID" && "$PAGE_STATE" != "PUBLISHED" ]]; then
    code="$(request POST "/api/v1/pages/$PAGE_ID/state" '{"state":"PUBLISHED"}' "$(token_of "$PAGE_OWNER")")"
    [[ "$code" == "200" ]] && note "published $PAGE_SLUG" || warn "publishing the page failed: $code $(body)"
  fi
fi

if [[ -n "$PAGE_ID" ]]; then
  # Following twice is 200 and does not double-count, so this is safe to re-run.
  for handle in farid amara; do
    [[ -n "$(token_of "$handle")" ]] || continue
    code="$(request POST "/api/v1/pages/$PAGE_ID/followers" '' "$(token_of "$handle")")"
    [[ "$code" == "200" ]] || warn "@$handle following the page failed: $code $(body)"
  done
  seed_container_post page-bridge "$PAGE_OWNER" "/api/v1/posts/page/$PAGE_ID" \
    "\"authorPageId\":\"$PAGE_ID\"" \
    "The timber footbridge at Millbrook is open. Forty metres, no piers in the water, and the otters approve. #engineering"
  note "followed by @farid and @amara, with one post published as the page"
fi

# ------------------------------------------------------------------ events

step "events"
EVENT_HOST="bela"
EVENT_TITLE="Low-tide river walk"
if [[ -n "$(token_of "$EVENT_HOST")" ]]; then
  # Reused only while it is still upcoming. A seed run weeks later should leave an
  # event that is actually in the future, because "upcoming" is what the screen
  # being seeded shows.
  request GET "/api/v1/events/mine?limit=50" "" "$(token_of "$EVENT_HOST")" >/dev/null
  EVENT_ID="$(python3 -c "
import json,sys,datetime
try: d = json.load(open('/tmp/nexora-seed-body.json'))
except Exception: sys.exit(0)
now = datetime.datetime.now(datetime.timezone.utc)
for row in (d.get('items') or []) if isinstance(d, dict) else []:
    if row.get('title') != sys.argv[1] or row.get('state') != 'SCHEDULED': continue
    try: starts = datetime.datetime.fromisoformat(str(row.get('startsAt')).replace('Z', '+00:00'))
    except ValueError: continue
    if starts > now: print(row.get('id')); break" "$EVENT_TITLE")"

  if [[ -z "$EVENT_ID" ]]; then
    STARTS="$(python3 -c "import datetime
d = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=7)).replace(hour=2, minute=10, second=0, microsecond=0)
print(d.strftime('%Y-%m-%dT%H:%M:%SZ'))")"
    ENDS="$(python3 -c "import datetime,sys
d = datetime.datetime.fromisoformat(sys.argv[1].replace('Z', '+00:00')) + datetime.timedelta(hours=2)
print(d.strftime('%Y-%m-%dT%H:%M:%SZ'))" "$STARTS")"
    code="$(request POST /api/v1/events "$(cat <<JSON
{"title":$(jstr "$EVENT_TITLE"),
 "description":$(jstr "Meet at the steps below the old warehouse. Boots, gloves, and no digging — we look, we photograph, we put it back."),
 "visibility":"PUBLIC","startsAt":"$STARTS","endsAt":"$ENDS","timezone":"Asia/Kolkata",
 "online":false,"locationName":"Riverside steps"}
JSON
)" "$(token_of "$EVENT_HOST")")"
    if [[ "$code" == "201" ]]; then
      EVENT_ID="$(json id <<<"$(body)")"
      note "created  \"$EVENT_TITLE\" on $STARTS, hosted by @$EVENT_HOST"
    else
      warn "creating the event failed: $code $(body)"
    fi
  else
    note "reused   \"$EVENT_TITLE\" (still upcoming)"
  fi
fi

if [[ -n "${EVENT_ID:-}" ]]; then
  # RSVP is a set, not an append: the same answer twice is 200 and one row.
  rsvp() {
    local handle="$1" status="$2"
    [[ -n "$(token_of "$handle")" ]] || return 0
    code="$(request POST "/api/v1/events/$EVENT_ID/rsvp" "{\"status\":\"$status\"}" "$(token_of "$handle")")"
    [[ "$code" == "200" ]] || warn "@$handle RSVP $status failed: $code $(body)"
  }
  rsvp amara GOING
  rsvp dara GOING
  rsvp farid INTERESTED
  note "@amara and @dara are going, @farid is interested"
fi

# ------------------------------------------------------------------ stories

step "stories"
STORY_AUTHOR="eshe"
STORY_TEXT="Hydrophone is in the water. Listening until the tide turns."
if [[ -n "$(token_of "$STORY_AUTHOR")" && -n "$(id_of "$STORY_AUTHOR")" ]]; then
  # A story lives 24 hours, so a re-run inside that window finds it live and leaves
  # it; a re-run after it expired posts a fresh one, so the tray is never empty.
  request GET "/api/v1/stories/users/$(id_of "$STORY_AUTHOR")" "" "$(token_of "$STORY_AUTHOR")" >/dev/null
  if [[ -n "$(find_in_body textBody "$STORY_TEXT" id)" ]]; then
    note "@$STORY_AUTHOR's text story is still live"
  else
    code="$(request POST /api/v1/stories \
      "{\"kind\":\"TEXT\",\"textBody\":$(jstr "$STORY_TEXT"),\"background\":\"#0b3d5c\",\"audience\":\"FRIENDS\"}" \
      "$(token_of "$STORY_AUTHOR")")"
    [[ "$code" == "201" ]] && note "@$STORY_AUTHOR posted a text story for friends (@chen)" \
                           || warn "creating the story failed: $code $(body)"
  fi
fi

# ------------------------------------------------------------------ moderation

step "a moderation case"
# One report, so the queue is not empty and the console has something to claim.
#
# It has to come from somebody other than the author: ReportService refuses a
# self-report with SELF_REPORT ("you can delete your own content instead"), which the
# first version of this script ran into while trying to avoid putting a fictional
# accusation against a seeded person's name. There is no way to have both, so the
# detail text says plainly that it is seed data — which is the honest version, and
# is also what a reviewer opening the case needs to read.
if [[ -n "$(token_of gita)" && -n "$(post_of timetable)" ]]; then
  code="$(request POST /api/v1/reports \
    "{\"targetType\":\"POST\",\"targetId\":\"$(post_of timetable)\",\"reason\":\"SPAM\",
      \"detail\":$(jstr "SEED DATA. Not a real complaint: this report exists so the moderation queue has a case to claim.")}" \
    "$(token_of gita)")"
  case "$code" in
    201|202) note "one report filed by @gita, so a queue has a case to claim" ;;
    409) note "the report already exists" ;;
    *) warn "filing the report failed: $code $(body)" ;;
  esac
fi

# ------------------------------------------------------------------ staff

step "staff"
# The first staff role is an INSERT. See the header: granting one over HTTP needs
# admin:role:grant, held only by ADMIN, and ADMIN requires a passkey — so there
# is no bootstrap path through the API, by design.
#
# SENIOR_MODERATOR rather than ADMIN: it is the widest role usable with an
# authenticator app instead of a passkey, so a developer can actually sign in to
# apps/admin with it. An ADMIN seed would be a role nobody could use until they
# had enrolled hardware.
STAFF_ID="$(id_of "$STAFF_HANDLE")"
if [[ -z "$STAFF_ID" ]]; then
  # Already staff from an earlier run, so /users/me refused. Read the id from the
  # database instead, which is where the grant has to go anyway.
  STAFF_ID="$(nexora_psql_raw -tAq -c \
    "SELECT id FROM identity_user WHERE handle = '$STAFF_HANDLE'" 2>/dev/null | tr -d '[:space:]')"
fi

if [[ -n "$STAFF_ID" ]]; then
  if nexora_psql_raw -tAq -c "INSERT INTO identity_user_role (id, user_id, role, granted_at, granted_by)
       VALUES (gen_random_uuid(), '$STAFF_ID', 'SENIOR_MODERATOR', now(), '$STAFF_ID')
       ON CONFLICT DO NOTHING" >/dev/null 2>&1; then
    # The principal cache holds roles for 30 seconds. Cleared so the grant is
    # visible immediately rather than after a wait nobody documents.
    nexora_clear_principal_cache 2>/dev/null || true
    note "@$STAFF_HANDLE is SENIOR_MODERATOR"
    note "  SENIOR_MODERATOR, not ADMIN: it is the widest role usable with an authenticator"
    note "  app instead of a passkey, so it can actually sign in to the console today."
    note "  Enrol TOTP first — staff auth is required on every route, including this"
    note "  account's own profile."
  else
    warn "could not grant @$STAFF_HANDLE a staff role; is the database reachable?"
  fi
fi

# ------------------------------------------------------------------ settle

step "waiting for the outbox"
# Fan-out, notifications, search indexing and the feed's engagement cache all
# happen after the drain worker picks up the events this script produced. Waiting
# here means a developer who runs the seed and immediately opens the app sees a
# populated feed rather than an empty one and a wrong first impression.
sleep 5

for handle in amara bela chen; do
  [[ -n "$(token_of "$handle")" ]] || continue
  request GET /api/v1/feed "" "$(token_of "$handle")" >/dev/null
  count="$(python3 -c "
import json
try: page = json.load(open('/tmp/nexora-seed-body.json'))
except Exception: page = {}
print(len(page.get('items') or []))")"
  note "@$handle's home feed has $count item(s)"
done

# ------------------------------------------------------------------ summary

step "----------------------------------------------"
printf 'accounts created: %d   reused: %d   problems: %d\n' "$created" "$reused" "$failed"
printf '\nSign in with any handle below and the password:\n\n'
printf '  password : %s\n\n' "$SEED_PASSWORD"
for entry in "${ACCOUNTS[@]}"; do
  IFS='|' read -r handle name _ <<<"$entry"
  [[ -n "$(id_of "$handle")" ]] || continue
  printf '  %-8s %-24s %s@nexora.dev\n' "@$handle" "$name" "$handle"
done
printf '\n  %-8s %-24s %s@nexora.dev   SENIOR_MODERATOR, for apps/admin on :3200\n' \
  "@$STAFF_HANDLE" "$STAFF_NAME" "$STAFF_HANDLE"
printf '           Enrol TOTP before using it: staff auth is required on every route,\n'
printf '           including that account reading its own profile.\n\n'

[[ "$failed" -eq 0 ]] || exit 1
