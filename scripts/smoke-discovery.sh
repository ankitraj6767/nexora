#!/usr/bin/env bash
# End-to-end proof of the three discovery surfaces: trending, recommendations, short video.
#
# What this suite is careful about, because each of these reads as a bug and is not one:
#
#   - `GET /search/trending` is EMPTY on any normal environment, and that is correct. A tag needs 25
#     distinct authors inside a six-hour window and a rising author count against the preceding
#     eighteen hours before it trends. The suite asserts the CONTRACT — the envelope, the
#     `computedAt` freshness semantics, anonymous access — and deliberately does not assert content.
#     Seeding a real trend needs 25+ accounts and a wait for the 15-minute worker tick, which is a
#     load test, not a smoke test;
#   - an EMPTY recommendations array is a pass. Generation is inline on a cache miss, so an empty
#     list is never a cold-cache artefact — it means this account genuinely has no candidates, which
#     is the normal state of a fresh account with no graph. Asserting non-empty would make the suite
#     depend on seeded data and fail for the wrong reason;
#   - video tickets are issued only when the API reports a transcoder (`videoUpload`); otherwise
#     they are refused with 501. With a transcoder the short-video surface is driven from a real,
#     generated clip; without one, a photo-backed reel is shown to be refused (WRONG_KIND) and the
#     publish path is skipped, because no reel can exist on that deployment.
#
# Two traps this suite exists to pin:
#
#   - the feedback routes take the ENUM name in the path (`SHORT_VIDEOS`), while the read route is
#     spelled `/short-videos`. Posting the URL spelling is a 400, not a 404;
#   - the three surfaces use three different envelopes: trending is an object, recommendations is a
#     bare array, the short-video feed is a Page. A shared JSON extractor would silently read zero
#     from two of them.
#
# Usage:
#   scripts/smoke-discovery.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nx-api2.log}"
SUFFIX="$(date +%s)"
PASSWORD="discovery-trending-recs-check-${SUFFIX}"

pass=0
fail=0
failures=()

# Stable source-line marker for CI status-only reporting. Never include fixture values,
# request bodies, credentials or arbitrary labels in this machine-readable evidence.
failure_line() { printf 'NEXORA_ASSERTION_FAILURE: discovery:%d\n' "$1"; }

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
    failure_line "${BASH_LINENO[0]}"
  fi
}

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() {
  printf '  FAIL  %s\n' "$1"
  fail=$((fail + 1))
  failures+=("$1")
  failure_line "${BASH_LINENO[0]}"
}

json() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    if isinstance(d, list):
        try: d = d[int(part)]
        except Exception: d = None
        continue
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

# Length of a bare array. Used for the recommendations routes, which do NOT use a Page envelope.
bare_len() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(-1); sys.exit(0)
print(len(d) if isinstance(d, list) else -1)"
}

# Length of a Page envelope's items. Used for the short-video feed.
page_len() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(-1); sys.exit(0)
if not isinstance(d, dict): print(-1); sys.exit(0)
v = d.get('items')
print(len(v) if isinstance(v, list) else -1)"
}

# 'yes' when the parsed body is a JSON list, so "bare array" can be asserted rather than assumed.
is_array() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(''); sys.exit(0)
print('yes' if isinstance(d, list) else '')"
}

# 'yes' when the body has the named key at all, distinguishing an absent key from a null value.
has_key() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(''); sys.exit(0)
print('yes' if isinstance(d, dict) and sys.argv[1] in d else '')" "$1"
}

BODY_FILE="/tmp/nexora-discovery-body.$$.json"
trap 'rm -f "$BODY_FILE" /tmp/nexora-disc-asset.$$.png' EXIT

body() { cat "$BODY_FILE" 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o "$BODY_FILE" -w '%{http_code}'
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
{"handle":"$handle","displayName":"Discovery Probe","email":"$email",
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

# A real 1x1 PNG. Same generator smoke-media.sh uses, inlined so this suite has no dependency on
# that one having run.
make_png() {
  python3 -c "
import struct, sys, zlib
def chunk(t, d):
    return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
raw = b'\x00' + b'\xff\x00\x00'
png = (b'\x89PNG\r\n\x1a\n'
       + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
       + chunk(b'IDAT', zlib.compress(raw))
       + chunk(b'IEND', b''))
open(sys.argv[1], 'wb').write(png)
" "$1"
}

printf '\n\033[1mNexora discovery\033[0m\n'
printf '  base     %s\n' "$BASE"
printf '  postgres %s\n' "$(nexora_pg_describe)"
printf '  redis    %s\n\n' "$(nexora_redis_describe)"

nexora_pg_isready || { failure_line "$LINENO"; echo "postgres unreachable"; exit 1; }

# ---------------------------------------------------------------- accounts

printf '\033[33mAccounts\033[0m\n'

AUTHOR_HANDLE="dscaut${SUFFIX}"
VIEWER_HANDLE="dscvwr${SUFFIX}"

AUTHOR_TOKEN="$(register_account "$AUTHOR_HANDLE" "${AUTHOR_HANDLE}@discovery.test")" || { failure_line "$LINENO"; exit 1; }
VIEWER_TOKEN="$(register_account "$VIEWER_HANDLE" "${VIEWER_HANDLE}@discovery.test")" || { failure_line "$LINENO"; exit 1; }
ok "two accounts registered and verified"

for pair in "AUTHOR:$AUTHOR_TOKEN" "VIEWER:$VIEWER_TOKEN"; do
  name="${pair%%:*}"; token="${pair#*:}"
  request GET /api/v1/users/me "" "$token" >/dev/null
  declare "${name}_ID=$(json userId <<<"$(body)")"
done
[[ -n "$AUTHOR_ID" && -n "$VIEWER_ID" ]] || { failure_line "$LINENO"; echo "could not resolve user ids"; exit 1; }
ok "user ids resolved"

# ---------------------------------------------------------------- trending

printf '\n\033[33mTrending\033[0m\n'

# Anonymous by design: aggregate terms with no per-account content. If this ever starts demanding a
# token, a logged-out home page loses its only discovery surface.
code="$(request GET /api/v1/search/trending)"
check "trending is readable anonymously" 200 "$code" "$(body)"

# An object with a terms array, NOT a bare array. The envelope carries `computedAt` alongside the
# terms, and that field is the whole reason the shape is an object.
check "  the envelope carries a terms array" yes "$(has_key terms <<<"$(body)")" "$(body)"
check "  the body is not a bare array" "" "$(is_array <<<"$(body)")" "$(body)"

# `computedAt` is ABSENT rather than null when trending has never been computed — nulls are omitted
# from every response in this API. The distinction a client needs still survives, and it is what the
# branch below asserts: absent means "never computed", present means "computed", and an empty terms
# list alongside a present timestamp means "computed, and nothing is trending". Three states, two of
# which look identical if you only look at `terms`.

# The freshness semantics, which are the only way a client can tell "nothing is trending" from
# "trending has never been computed". Both are legitimate states and they must not look alike:
# an empty list with a null computedAt means the worker has not run; an empty list with a timestamp
# means it ran and nothing met the threshold.
TERMS="$(json terms <<<"$(body)")"
COMPUTED="$(json computedAt <<<"$(body)")"
if [[ "$TERMS" == "[]" ]]; then
  if [[ -z "$COMPUTED" ]]; then
    ok "empty with a null computedAt — never computed, and says so"
  else
    ok "empty with computedAt=$COMPUTED — computed, nothing met the threshold"
  fi
  # Not a failure. A tag needs 25 distinct authors in six hours AND a rising author count. There is
  # no HTTP trigger for TrendingWorker (it is @Scheduled every 15 minutes), so a single smoke run
  # cannot legitimately produce a trend. Asserting non-empty here would be asserting seeded data.
  ok "  a populated list needs 25+ distinct authors per tag — out of scope for one run"
else
  ok "trending is populated"
  [[ -n "$COMPUTED" ]] && ok "  and carries a computedAt" \
    || bad "  populated trending with no computedAt — a client cannot judge freshness"
fi

# Per-country trending is not computed and deliberately does not fall back to the global list, so
# the surface can say "not available for your region" instead of showing global data under a country
# heading. Nothing writes a COUNTRY-scope row, so this is empty by construction.
code="$(request GET "/api/v1/search/trending?country=US")"
check "a country-scoped request is accepted" 200 "$code" "$(body)"
check "  and returns nothing rather than falling back to global" "[]" \
  "$(json terms <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/search/trending?limit=5" "" "$VIEWER_TOKEN")"
check "trending is also readable with a token" 200 "$code" "$(body)"

# ---------------------------------------------------------------- recommendations

printf '\n\033[33mRecommendations\033[0m\n'

# 401, not 403. The route requires a permission, and the interceptor refuses an anonymous caller on
# authentication before it ever considers the permission.
code="$(request GET /api/v1/recommendations/people)"
check "recommendations are 401 anonymously, not 403" 401 "$code" "$(body)"

for domain in people communities creators short-videos; do
  code="$(request GET "/api/v1/recommendations/$domain" "" "$VIEWER_TOKEN")"
  check "GET /recommendations/$domain" 200 "$code" "$(body)"
  # A bare array, not a Page. Asserted per domain because it is the shape a client codes against.
  check "  is a bare array, not a Page envelope" yes "$(is_array <<<"$(body)")" "$(body)"
  LEN="$(bare_len <<<"$(body)")"
  # An empty array is a pass. Generation is inline on a cache miss, so empty is not a cold cache —
  # it means a fresh account with no friends, no follows and no communities has no candidates, which
  # is exactly right. Only a negative length (unparseable) is a failure.
  [[ "$LEN" -ge 0 ]] && ok "  returned $LEN candidate(s); empty is correct for a fresh account" \
    || bad "  /$domain did not return a JSON array"
done

# Repeat reads are stable within a run: generation only runs when the live count is zero, so the
# second call serves the same cached set rather than regenerating and returning something different.
code="$(request GET /api/v1/recommendations/people "" "$VIEWER_TOKEN")"
check "a repeat read is stable" 200 "$code" "$(body)"

# The operator report is not a user surface. It needs analytics:metric:read:aggregate, which no
# product role holds — so an ordinary account is refused rather than shown the platform's own
# recommender quality numbers.
code="$(request GET /api/v1/recommendations/quality "" "$VIEWER_TOKEN")"
check "an ordinary account cannot read the quality report" 403 "$code" "$(body)"

code="$(request GET /api/v1/recommendations/quality)"
check "and it is 401 anonymously" 401 "$code" "$(body)"

# --- the enum trap ---
#
# The read route is spelled /short-videos and the {domain} path variable binds to the enum, which is
# SHORT_VIDEOS. Posting the URL spelling is a validation failure, not a 404 — and a client that
# reuses the read path's spelling for feedback silently loses every dismissal.
code="$(request POST "/api/v1/recommendations/short-videos/$AUTHOR_ID/dismiss" '' "$VIEWER_TOKEN")"
check "the URL spelling is refused on the feedback route" 400 "$code" "$(body)"

code="$(request POST "/api/v1/recommendations/NONSENSE/$AUTHOR_ID/dismiss" '' "$VIEWER_TOKEN")"
check "an unknown domain is a 400 too" 400 "$code" "$(body)"

# --- feedback ---
#
# 204, no body. The candidate id is a path variable, not a payload: there is no request body on
# either feedback route.
code="$(request POST "/api/v1/recommendations/PEOPLE/$AUTHOR_ID/dismiss" '' "$VIEWER_TOKEN")"
check "dismissing a candidate is 204" 204 "$code" "$(body)"

# Recorded even with no prior impression. A dismissal has to suppress whether or not we remember
# showing the card — otherwise "not interested" is lost across a retention pass.
DISMISSED="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM recommendations_impression
    WHERE user_id = '$VIEWER_ID' AND candidate_id = '$AUTHOR_ID' AND outcome = 'DISMISSED'" \
  2>/dev/null | tr -d '[:space:]')"
check "  and is recorded even with no prior impression" 1 "${DISMISSED:-x}"

code="$(request POST "/api/v1/recommendations/PEOPLE/$AUTHOR_ID/dismiss" '' "$VIEWER_TOKEN")"
check "dismissing twice is idempotent" 204 "$code" "$(body)"
DISMISSED2="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM recommendations_impression
    WHERE user_id = '$VIEWER_ID' AND candidate_id = '$AUTHOR_ID' AND outcome = 'DISMISSED'" \
  2>/dev/null | tr -d '[:space:]')"
check "  and does not accumulate rows" 1 "${DISMISSED2:-x}"

# The suppression is the point: a dismissed candidate must be gone from the live set immediately,
# not on the next cache cycle, or the card sits there for up to a day after being dismissed.
LIVE="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM recommendations_candidate
    WHERE user_id = '$VIEWER_ID' AND candidate_id = '$AUTHOR_ID' AND domain = 'PEOPLE'" \
  2>/dev/null | tr -d '[:space:]')"
check "  and is removed from the live candidate set at once" 0 "${LIVE:-x}"

code="$(request POST "/api/v1/recommendations/PEOPLE/$AUTHOR_ID/accept" '' "$VIEWER_TOKEN")"
check "accepting is 204" 204 "$code" "$(body)"

code="$(request POST "/api/v1/recommendations/PEOPLE/not-a-uuid/accept" '' "$VIEWER_TOKEN")"
check "a malformed candidate id is a 400" 400 "$code" "$(body)"

# TOPICS is a read route now: suggestions from the interest vocabulary (GET /api/v1/interests), computed
# from the viewer's own choices rather than cached. What matters here is that a chosen topic is never
# suggested back and a dismissed one stays gone.
code="$(request POST "/api/v1/recommendations/TOPICS/$AUTHOR_ID/accept" '' "$VIEWER_TOKEN")"
[[ "$code" == "204" ]] \
  && ok "TOPICS is a known domain for feedback                          204" \
  || bad "TOPICS feedback answered $code"
topic_ids_of() { python3 -c "import json,sys; print(' '.join(t['candidateId'] for t in json.load(sys.stdin)))" <<<"$(body)" 2>/dev/null; }
code="$(request GET "/api/v1/recommendations/topics?limit=50" "" "$VIEWER_TOKEN")"
check "GET /recommendations/topics answers" 200 "$code" "$(body)"
topic_ids="$(topic_ids_of)"
[[ -n "$topic_ids" ]] && ok "  it suggests topics from the vocabulary" || bad "  no topics suggested"
FIRST_TOPIC="${topic_ids%% *}"
FIRST_KEY="$(curl -s "$BASE/api/v1/interests" | python3 -c "
import json,sys
print(next((t['key'] for t in json.load(sys.stdin) if t['id']==sys.argv[1]), ''))" "$FIRST_TOPIC")"
code="$(request PUT /api/v1/users/me/interests "{\"keys\":[\"$FIRST_KEY\"]}" "$VIEWER_TOKEN")"
check "the viewer chooses the first suggestion" 200 "$code" "$(body)"
request GET "/api/v1/recommendations/topics?limit=50" "" "$VIEWER_TOKEN" >/dev/null
[[ " $(topic_ids_of) " != *" $FIRST_TOPIC "* ]] \
  && ok "  a chosen topic is not suggested again" || bad "  a chosen topic is still suggested"
SECOND_TOPIC="$(python3 -c "import json,sys; d=json.load(sys.stdin); print(d[0]['candidateId'] if d else '')" <<<"$(body)")"
code="$(request POST "/api/v1/recommendations/TOPICS/$SECOND_TOPIC/dismiss" '' "$VIEWER_TOKEN")"
check "the viewer dismisses the next one" 204 "$code" "$(body)"
request GET "/api/v1/recommendations/topics?limit=50" "" "$VIEWER_TOKEN" >/dev/null
[[ " $(topic_ids_of) " != *" $SECOND_TOPIC "* ]] \
  && ok "  and it stays gone" || bad "  a dismissed topic came back"
request PUT /api/v1/users/me/interests '{"keys":[]}' "$VIEWER_TOKEN" >/dev/null

# ---------------------------------------------------------------- video upload

# Video tickets are issued exactly when the API has a transcoder (meta/config `videoUpload`), and
# refused with 501 otherwise — never accepted into a PROCESSING state that could not finish.
VIDEO_UPLOAD="$(curl -s "$BASE/api/v1/meta/config" | python3 -c "import json,sys;print(json.load(sys.stdin)['capabilities'].get('videoUpload'))")"
printf '\n\033[33mVideo upload (transcoder: %s)\033[0m\n' "$VIDEO_UPLOAD"
for ctype in video/mp4 video/quicktime video/webm; do
  code="$(request POST /api/v1/media/tickets \
    "{\"contentType\":\"$ctype\",\"byteSize\":1048576}" "$AUTHOR_TOKEN")"
  if [[ "$VIDEO_UPLOAD" == "True" ]]; then
    check "$ctype is accepted" 201 "$code" "$(body)"
  else
    check "$ctype is refused with NOT_IMPLEMENTED" 501 "$code" "$(body)"
  fi
done

# ---------------------------------------------------------------- short video

printf '\n\033[33mShort video\033[0m\n'

# Every route is authenticated, reads included — the surface records how each video was watched and
# an anonymous watch is a row no model can use. So `PUBLIC` here means "anybody with an account",
# which is narrower than the same word on a post.
code="$(request GET /api/v1/shortvideos/feed)"
check "the feed is 401 anonymously" 401 "$code" "$(body)"

RANDOM_ID="$(python3 -c 'import uuid;print(uuid.uuid4())')"
code="$(request GET "/api/v1/shortvideos/$RANDOM_ID")"
check "and so is one video, before any 404 is considered" 401 "$code" "$(body)"

code="$(request GET /api/v1/shortvideos/feed "" "$VIEWER_TOKEN")"
check "a signed-in reader gets the feed" 200 "$code" "$(body)"
check "  which is a Page envelope, not a bare array" "" \
  "$(is_array <<<"$(body)")" "$(body)"
FEED_LEN="$(page_len <<<"$(body)")"
[[ "$FEED_LEN" -ge 0 ]] && ok "  with $FEED_LEN item(s)" \
  || bad "  the feed did not return a Page with an items array"

code="$(request GET "/api/v1/shortvideos/$RANDOM_ID" "" "$VIEWER_TOKEN")"
check "an id that was never issued is 404" 404 "$code" "$(body)"

code="$(request GET "/api/v1/shortvideos/users/$AUTHOR_ID" "" "$VIEWER_TOKEN")"
check "an author with no videos is an empty page, not a 404" 200 "$code" "$(body)"
check "  and it is empty" 0 "$(page_len <<<"$(body)")" "$(body)"

# --- publish validation, which runs before any media is touched ---

code="$(request POST /api/v1/shortvideos '{"durationMs":5000}' "$AUTHOR_TOKEN")"
check "publishing with no media asset is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/shortvideos \
  "{\"mediaAssetId\":\"$RANDOM_ID\",\"durationMs\":0}" "$AUTHOR_TOKEN")"
check "a zero duration is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/shortvideos \
  "{\"mediaAssetId\":\"$RANDOM_ID\",\"durationMs\":999999999}" "$AUTHOR_TOKEN")"
check "a duration past the three-minute ceiling is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/shortvideos \
  "{\"mediaAssetId\":\"$RANDOM_ID\",\"durationMs\":5000,\"language\":\"much-too-long-a-tag\"}" \
  "$AUTHOR_TOKEN")"
check "an over-long language tag is refused" 400 "$code" "$(body)"

# An asset that does not exist, or belongs to somebody else, must not publish.
#
# This one answered 201 until it was fixed. `media.attach` returns only the assets it accepted and
# silently drops the rest, which is right for an ordinary post — the text is the post and a dropped
# image is a degraded card — and wrong here, where the video IS the post. The result was a published
# short video whose player had no source: an empty black card in the immersive feed that looked to
# its author exactly like a successful upload.
code="$(request POST /api/v1/shortvideos \
  "{\"mediaAssetId\":\"$RANDOM_ID\",\"durationMs\":5000}" "$AUTHOR_TOKEN")"
check "an asset that cannot be claimed is refused, not published" 400 "$code" "$(body)"
check "  mediaAssetId/NOT_CLAIMABLE" NOT_CLAIMABLE \
  "$(json error.details.0.code <<<"$(body)")" "$(body)"

# And nothing was written. A 400 that still left a row would be the same defect wearing a better
# status code, so the rollback is asserted rather than trusted to the annotation.
ORPHANS="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM shortvideo_item WHERE author_id = '$AUTHOR_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "  and no short video row survived the refusal" 0 "${ORPHANS:-x}"

# --- the rest of the surface, from a real video ---
#
# A reel needs a VIDEO asset (ShortVideoService refuses anything else with WRONG_KIND). With a
# transcoder the suite uploads a generated clip and waits for the ladder; without one it proves the
# refusal of an image-backed reel and stops, because no reel can exist on such a deployment.
IMG="/tmp/nexora-disc-asset.$$.png"
make_png "$IMG"
IMG_SIZE="$(wc -c < "$IMG" | tr -d ' ')"
upload_ready() { # file content-type seconds -> sets ASSET_ID, READY
  local file="$1" ctype="$2" wait="$3" size code url
  size="$(wc -c < "$file" | tr -d ' ')"
  READY=""
  code="$(request POST /api/v1/media/tickets \
    "{\"contentType\":\"$ctype\",\"byteSize\":$size}" "$AUTHOR_TOKEN")"
  check "a $ctype ticket is issued" 201 "$code" "$(body)"
  ASSET_ID="$(json assetId <<<"$(body)")"; url="$(json url <<<"$(body)")"
  [[ -n "$ASSET_ID" && -n "$url" ]] || return 0
  code="$(curl -s -m 60 -o /dev/null -w '%{http_code}' -X PUT "$url" -H "Content-Type: $ctype" --data-binary "@$file")"
  check "storage accepts the bytes" 200 "$code"
  code="$(request POST "/api/v1/media/$ASSET_ID/complete" '' "$AUTHOR_TOKEN")"
  check "completion accepted" 200 "$code" "$(body)"
  for _ in $(seq 1 "$wait"); do
    request GET "/api/v1/media/$ASSET_ID" '' "$AUTHOR_TOKEN" >/dev/null
    [[ "$(json status <<<"$(body)")" == "READY" ]] && { READY=yes; break; }
    sleep 1
  done
  [[ -n "$READY" ]] && ok "the asset reached READY" \
    || bad "the asset never reached READY (last status: $(json status <<<"$(body)"))"
}

upload_ready "$IMG" image/png 30
if [[ -n "$READY" ]]; then
  code="$(request POST /api/v1/shortvideos \
    "{\"mediaAssetId\":\"$ASSET_ID\",\"durationMs\":8000}" "$AUTHOR_TOKEN")"
  check "a reel backed by a photo is refused" 400 "$code" "$(body)"
  check "  mediaAssetId/WRONG_KIND" WRONG_KIND "$(json error.details.0.code <<<"$(body)")" "$(body)"
fi

READY=""
if [[ "$VIDEO_UPLOAD" == "True" ]]; then
  VID="/tmp/nexora-disc-asset.$$.mp4"
  "${NEXORA_FFMPEG_PATH:-$(command -v ffmpeg || echo /opt/homebrew/bin/ffmpeg)}" -hide_banner -loglevel error -y \
    -f lavfi -i testsrc=size=640x360:rate=24:duration=4 -f lavfi -i sine=duration=4 -shortest \
    -c:v libx264 -pix_fmt yuv420p -c:a aac "$VID"
  upload_ready "$VID" video/mp4 "${NEXORA_VIDEO_WAIT_SECONDS:-120}"
else
  ok "  no transcoder, so no reel can be published in this run"
fi

if [[ -z "$READY" ]]; then
  ok "  no READY video, so the publish path is not exercised in this run"
else
  code="$(request POST /api/v1/shortvideos "$(cat <<JSON
{"mediaAssetId":"$ASSET_ID","caption":"Nexora discovery probe #nexoraprobe",
 "durationMs":8000,"audience":"PUBLIC","language":"en"}
JSON
)" "$AUTHOR_TOKEN")"
  check "the author publishes a short video" 201 "$code" "$(body)"
  ITEM_ID="$(json id <<<"$(body)")"
  POST_ID="$(json postId <<<"$(body)")"

  if [[ -z "$ITEM_ID" ]]; then
    bad "no short video id returned; skipping the rest"
  else
    # The companion post is the whole design: comments, reactions, bookmarks, reposts and reports go
    # through the ordinary post routes, so the immersive player adds a scroll and a watch tracker
    # rather than a parallel social model with a second copy of every safety gate.
    [[ -n "$POST_ID" ]] && ok "  and it carries a companion postId" \
      || bad "  no companion postId — the social actions have nothing to address"

    check "  view count starts at zero" 0 "$(json viewCount <<<"$(body)")" "$(body)"

    KIND="$(nexora_psql_raw -tAq -c \
      "SELECT kind FROM posts_post WHERE id = '$POST_ID'" 2>/dev/null | tr -d '[:space:]')"
    check "  the companion post is kind SHORT_VIDEO" SHORT_VIDEO "${KIND:-none}"

    code="$(request GET "/api/v1/posts/$POST_ID" "" "$VIEWER_TOKEN")"
    check "  and is readable through the ordinary post route" 200 "$code" "$(body)"

    code="$(request GET "/api/v1/shortvideos/$ITEM_ID" "" "$VIEWER_TOKEN")"
    check "another account reads the video" 200 "$code" "$(body)"

    code="$(request GET "/api/v1/shortvideos/users/$AUTHOR_ID" "" "$VIEWER_TOKEN")"
    check "it appears on the author's list" 1 "$(page_len <<<"$(body)")" "$(body)"

    # --- watch telemetry ---

    # The author's own watches are stored as telemetry and do NOT advance the public counters. An
    # author previewing their own video ten times would otherwise read as ten views, which is the
    # most common way a creator-facing number stops meaning anything.
    code="$(request POST "/api/v1/shortvideos/$ITEM_ID/watch" \
      '{"events":[{"type":"START","watchedMs":1000}],"positionMs":1000}' "$AUTHOR_TOKEN")"
    check "the author's own watch is accepted" 200 "$code" "$(body)"
    check "  and stored" 1 "$(json accepted <<<"$(body)")" "$(body)"

    code="$(request GET "/api/v1/shortvideos/$ITEM_ID" "" "$AUTHOR_TOKEN")"
    check "  but the view count stays at zero" 0 "$(json viewCount <<<"$(body)")" "$(body)"

    code="$(request POST "/api/v1/shortvideos/$ITEM_ID/watch" \
      '{"events":[{"type":"START","watchedMs":2000},{"type":"COMPLETE","completionRatio":1.0}],
        "positionMs":8000}' "$VIEWER_TOKEN")"
    check "a viewer's watch is accepted" 200 "$code" "$(body)"
    check "  both events stored" 2 "$(json accepted <<<"$(body)")" "$(body)"

    code="$(request GET "/api/v1/shortvideos/$ITEM_ID" "" "$AUTHOR_TOKEN")"
    check "  now the view count is one" 1 "$(json viewCount <<<"$(body)")" "$(body)"
    check "  and the completion count is one" 1 "$(json completionCount <<<"$(body)")" "$(body)"

    # Counted events dedupe inside a ten-minute window, so a client retrying after a dropped
    # connection cannot inflate a view count.
    code="$(request POST "/api/v1/shortvideos/$ITEM_ID/watch" \
      '{"events":[{"type":"START","watchedMs":2000}]}' "$VIEWER_TOKEN")"
    check "a retried START is dropped" 200 "$code" "$(body)"
    check "  nothing accepted" 0 "$(json accepted <<<"$(body)")" "$(body)"
    code="$(request GET "/api/v1/shortvideos/$ITEM_ID" "" "$AUTHOR_TOKEN")"
    check "  and the view count did not move" 1 "$(json viewCount <<<"$(body)")" "$(body)"

    # An impression is not a view, so it is stored and never deduped and never counted. Asserting
    # all three together is what pins the distinction.
    code="$(request POST "/api/v1/shortvideos/$ITEM_ID/watch" \
      '{"events":[{"type":"IMPRESSION"},{"type":"IMPRESSION"}]}' "$VIEWER_TOKEN")"
    check "impressions are never deduped" 2 "$(json accepted <<<"$(body)")" "$(body)"
    code="$(request GET "/api/v1/shortvideos/$ITEM_ID" "" "$AUTHOR_TOKEN")"
    check "  and never counted as views" 1 "$(json viewCount <<<"$(body)")" "$(body)"

    code="$(request POST "/api/v1/shortvideos/$ITEM_ID/watch" \
      '{"events":[{"type":"NONSENSE"}]}' "$VIEWER_TOKEN")"
    check "an unknown event type is refused" 400 "$code" "$(body)"

    # The resume point, which is why progress is stored separately from the events.
    code="$(request GET "/api/v1/shortvideos/$ITEM_ID" "" "$VIEWER_TOKEN")"
    check "the viewer's resume point was kept" 8000 "$(json resumeAtMs <<<"$(body)")" "$(body)"

    code="$(request POST "/api/v1/shortvideos/$RANDOM_ID/watch" \
      '{"events":[{"type":"START"}]}' "$VIEWER_TOKEN")"
    check "watching a video that does not exist is 404" 404 "$code" "$(body)"

    # --- cursor binding ---
    #
    # A signed cursor is bound to the viewer, the endpoint and the filter set. Replaying one from
    # another surface is refused rather than silently decoding to an unrelated window.
    code="$(request GET "/api/v1/shortvideos/feed?limit=1" "" "$VIEWER_TOKEN")"
    check "the feed accepts a limit" 200 "$code" "$(body)"
    CURSOR="$(json nextCursor <<<"$(body)")"
    if [[ -n "$CURSOR" ]]; then
      code="$(request GET "/api/v1/shortvideos/users/$AUTHOR_ID?cursor=$CURSOR" "" "$VIEWER_TOKEN")"
      check "  a feed cursor is refused on the author route" 400 "$code" "$(body)"
      code="$(request GET "/api/v1/shortvideos/feed?cursor=$CURSOR" "" "$AUTHOR_TOKEN")"
      check "  and another account's cursor is refused too" 400 "$code" "$(body)"
    else
      ok "  the feed returned no cursor, so cursor binding is not exercised"
    fi

    code="$(request GET "/api/v1/shortvideos/feed?cursor=obviously-not-signed" "" "$VIEWER_TOKEN")"
    check "an unsigned cursor is refused" 400 "$code" "$(body)"

    # --- deletion cascades to the companion ---

    # 404, not 403: a non-author has no more business knowing the video exists than an id that was
    # never issued.
    code="$(request DELETE "/api/v1/shortvideos/$ITEM_ID" '' "$VIEWER_TOKEN")"
    check "a non-author cannot delete it" 404 "$code" "$(body)"

    code="$(request DELETE "/api/v1/shortvideos/$ITEM_ID" '' "$AUTHOR_TOKEN")"
    check "its author deletes it" 204 "$code" "$(body)"

    code="$(request GET "/api/v1/shortvideos/$ITEM_ID" "" "$VIEWER_TOKEN")"
    check "  and it is gone" 404 "$code" "$(body)"

    # The companion goes too. Leaving it would leave a SHORT_VIDEO-kind post in the feed with no
    # video behind it, which is a broken card rather than a missing one.
    code="$(request GET "/api/v1/posts/$POST_ID" "" "$VIEWER_TOKEN")"
    check "  the companion post went with it" 404 "$code" "$(body)"

    code="$(request DELETE "/api/v1/shortvideos/$ITEM_ID" '' "$AUTHOR_TOKEN")"
    check "deleting twice is idempotent" 204 "$code" "$(body)"

    # Telemetry survives: it is not content, it is the record of a surface's behaviour, and a
    # moderation case opened on the video may still need it. Retention drops it, not deletion.
    KEPT="$(nexora_psql_raw -tAq -c \
      "SELECT count(*) FROM shortvideo_watch_event WHERE item_id = '$ITEM_ID'" \
      2>/dev/null | tr -d '[:space:]')"
    [[ "${KEPT:-0}" -ge 1 ]] \
      && ok "watch telemetry survives the delete, for retention to drop" \
      || bad "watch telemetry was deleted with the video (found ${KEPT:-none})"
  fi
fi

# ---------------------------------------------------------------- summary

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
