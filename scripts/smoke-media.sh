#!/usr/bin/env bash
# End-to-end proof that the media pipeline works and that its authorization holds.
#
# This suite is the only thing that can tell a working media pipeline from a
# plausible-looking one, because almost every step happens outside the API:
#
#   - the ticket must produce a URL that object storage actually accepts, with the
#     pinned headers and no others;
#   - the pin must be real — the SAME ticket must be REFUSED for a different length
#     and a different content type, which is the whole security property of adr/0004
#     and is invisible to any test that only ever sends the correct bytes;
#   - completion must compare what storage holds against what we authorised, not
#     against what the client claims;
#   - the worker must transition UPLOADED -> READY and produce renditions, so a
#     spinner that never resolves is caught here rather than by a user;
#   - a rendition URL must be a working, short-lived capability — fetching it must
#     return image bytes, because a signed URL that 403s is the failure that looks
#     most like success in a JSON response;
#   - re-encoding must strip metadata, proven by uploading a file with an EXIF-shaped
#     comment and checking it is gone from the rendition;
#   - an asset must be readable and attachable only by its owner;
#   - a post must carry its media in the author's order.
#
# Usage:
#   scripts/smoke-media.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nexora-api.log}"
SUFFIX="$(date +%s)"
PASSWORD="media-pipeline-check-${SUFFIX}"

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-56s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-56s expected %s, got %s\n' "$label" "$expected" "$actual"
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

body() { cat /tmp/nexora-media-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-media-body.json -w '%{http_code}'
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
{"handle":"$handle","displayName":"Media Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1991-07-04","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  [[ "$code" == "202" ]] || { echo "    register $handle failed: $code $(body)" >&2; return 1; }
  sleep 1
  local otp
  # Address-scoped, so a mail sent to another account cannot be picked up here. See
  # nexora_mail_variable in scripts/lib/nexora-lib.sh for why a grep is not enough.
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "    no verification code for $handle in $APP_LOG" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "    verify $handle failed: $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

# ---------------------------------------------------------------------------
# Test images, generated rather than committed.
#
# A real PNG, written by hand in python's stdlib so the suite needs no Pillow and
# no binary fixture in the repository. `make_png` produces a deterministic gradient
# at any size, which matters because the rendition ladder is only exercised when the
# source is larger than a variant target — a 64x64 fixture would produce one variant
# and prove nothing about scaling.
#
# `make_png_with_comment` embeds a tEXt chunk. That is the metadata-stripping probe:
# the string must be present in the upload and absent from every rendition, which is
# what proves renditions are re-encoded from pixels rather than copied.
# ---------------------------------------------------------------------------
PY_PNG='
import struct, sys, zlib

def chunk(kind, data):
    return (struct.pack(">I", len(data)) + kind + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))

def png(width, height, comment=None):
    raw = bytearray()
    for y in range(height):
        raw.append(0)                       # filter type 0
        for x in range(width):
            raw += bytes(((x * 255) // max(width - 1, 1),
                          (y * 255) // max(height - 1, 1),
                          128))
    out = b"\x89PNG\r\n\x1a\n"
    out += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    if comment:
        out += chunk(b"tEXt", b"Comment\x00" + comment.encode())
    out += chunk(b"IDAT", zlib.compress(bytes(raw), 6))
    out += chunk(b"IEND", b"")
    return out

w, h = int(sys.argv[1]), int(sys.argv[2])
c = sys.argv[3] if len(sys.argv) > 3 else None
sys.stdout.buffer.write(png(w, h, c))
'

make_png() { python3 -c "$PY_PNG" "$1" "$2"; }
make_png_with_comment() { python3 -c "$PY_PNG" "$1" "$2" "$3"; }

# upload_bytes <file> <url> <content-type> — PUTs exactly the pinned headers.
upload_bytes() {
  local file="$1" url="$2" ctype="$3"
  curl -s -m 30 -o /dev/null -w '%{http_code}' -X PUT "$url" \
       -H "Content-Type: $ctype" --data-binary "@$file"
}

echo "Nexora media smoke test"
echo "  base     : $BASE"
echo "  app log  : $APP_LOG"
echo "  postgres : $(nexora_pg_describe)"
echo

# --- accounts --------------------------------------------------------------

echo "accounts"
HANDLE_A="mediaowner_${SUFFIX}"
HANDLE_B="mediaother_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "mediaowner_${SUFFIX}@nexora.test")" || exit 1
TOKEN_B="$(register_account "$HANDLE_B" "mediaother_${SUFFIX}@nexora.test")" || exit 1
[[ -n "$TOKEN_A" ]] && ok "owner account registered and verified" || bad "owner account"
[[ -n "$TOKEN_B" ]] && ok "second account registered and verified" || bad "second account"
echo

# --- ticket validation refuses before it signs anything --------------------

echo "ticket validation"
code="$(request POST /api/v1/media/tickets \
    '{"contentType":"image/svg+xml","byteSize":1024}' "$TOKEN_A")"
check "SVG refused (script container, never rasterised here)" 415 "$code" "$(body)"

code="$(request POST /api/v1/media/tickets \
    '{"contentType":"application/zip","byteSize":1024}' "$TOKEN_A")"
check "arbitrary type refused" 415 "$code" "$(body)"

code="$(request POST /api/v1/media/tickets \
    '{"contentType":"image/heic","byteSize":1024}' "$TOKEN_A")"
check "HEIC refused (no decoder, so refuse before the upload)" 415 "$code" "$(body)"

code="$(request POST /api/v1/media/tickets \
    '{"contentType":"video/mp4","byteSize":1024}' "$TOKEN_A")"
check "video returns 501, not a stuck PROCESSING asset" 501 "$code" "$(body)"

code="$(request POST /api/v1/media/tickets \
    '{"contentType":"image/png","byteSize":99999999999}' "$TOKEN_A")"
check "oversized declaration refused" 413 "$code" "$(body)"

code="$(request POST /api/v1/media/tickets \
    '{"contentType":"image/png","byteSize":0}' "$TOKEN_A")"
check "zero length refused (an unpinned length pins nothing)" 400 "$code" "$(body)"

code="$(request POST /api/v1/media/tickets '{"contentType":"image/png","byteSize":100}')"
check "anonymous ticket refused" 401 "$code" "$(body)"
echo

# --- the happy path, end to end -------------------------------------------

echo "upload and processing"
# 1400x900 is chosen, not arbitrary. The ladder targets 160/480/1080/2048, so this
# source exercises three downscales plus ORIGINAL and leaves LARGE correctly absent —
# which is what makes the "never upscale" assertion below meaningful. A 900px source
# would skip MEDIUM too and prove less; a 3000px one would produce every variant and
# stop testing the skip at all.
IMG=/tmp/nexora-media-src.png
make_png_with_comment 1400 900 "nexora-exif-probe-${SUFFIX}" > "$IMG"
SIZE="$(wc -c < "$IMG" | tr -d ' ')"
[[ "$SIZE" -gt 1000 ]] && ok "generated a $((SIZE / 1024)) KiB 1400x900 test PNG" \
                        || bad "test PNG generation"

code="$(request POST /api/v1/media/tickets \
    "{\"contentType\":\"image/png\",\"byteSize\":$SIZE}" "$TOKEN_A")"
check "ticket issued" 201 "$code" "$(body)"
TICKET="$(body)"
ASSET_ID="$(json assetId <<<"$TICKET")"
UPLOAD_URL="$(json url <<<"$TICKET")"

# Fail fast rather than continuing without a subject. Every later assertion depends on
# these two, so carrying on produces twenty confusing failures in place of one clear
# one — and the twenty hide which of them was the cause.
if [[ -z "$ASSET_ID" || -z "$UPLOAD_URL" ]]; then
  bad "could not read assetId/url from the ticket response"
  printf '        raw response: %s\n' "${TICKET:0:600}"
  printf 'passed: %d   failed: %d\n' "$pass" "$fail"
  exit 1
fi
ok "ticket carries an assetId"
[[ "$UPLOAD_URL" == *"X-Amz-Signature"* ]] && ok "upload URL is genuinely presigned" \
                                           || bad "upload URL has no signature"
[[ "$UPLOAD_URL" != *"$BASE"* ]] && ok "upload URL points at storage, not at the API" \
                                 || bad "upload URL points back at the API"

# The pin is the security property. Prove it by misusing the same signed URL first:
# a shorter body and a different content type must both be refused by storage.
head -c 200 "$IMG" > /tmp/nexora-media-short.png
code="$(upload_bytes /tmp/nexora-media-short.png "$UPLOAD_URL" "image/png")"
[[ "$code" != "200" ]] && ok "storage refuses a shorter body for the same ticket ($code)" \
                       || bad "storage ACCEPTED a shorter body: Content-Length is not pinned"

code="$(upload_bytes "$IMG" "$UPLOAD_URL" "text/html")"
[[ "$code" != "200" ]] && ok "storage refuses a different content type ($code)" \
                       || bad "storage ACCEPTED text/html: Content-Type is not pinned"

code="$(upload_bytes "$IMG" "$UPLOAD_URL" "image/png")"
check "correct bytes accepted by storage" 200 "$code"

code="$(request POST "/api/v1/media/$ASSET_ID/complete" '' "$TOKEN_A")"
check "completion accepted" 200 "$code" "$(body)"
STATUS="$(json status <<<"$(body)")"
[[ "$STATUS" == "UPLOADED" || "$STATUS" == "PROCESSING" || "$STATUS" == "READY" ]] \
  && ok "asset is $STATUS after completion" || bad "unexpected status after completion: $STATUS"

code="$(request POST "/api/v1/media/$ASSET_ID/complete" '' "$TOKEN_A")"
check "completion is idempotent" 200 "$code" "$(body)"

# The worker polls every 2s. Wait for READY rather than sleeping a fixed amount, so a
# slow machine does not produce a spurious failure and a fast one does not waste time.
echo "  …waiting for the processing worker"
READY=""
for _ in $(seq 1 30); do
  request GET "/api/v1/media/$ASSET_ID" '' "$TOKEN_A" >/dev/null
  STATUS="$(json status <<<"$(body)")"
  if [[ "$STATUS" == "READY" ]]; then READY=yes; break; fi
  if [[ "$STATUS" == "REJECTED" ]]; then
    bad "asset was REJECTED: $(json failureCode <<<"$(body)")"
    break
  fi
  sleep 1
done
[[ -n "$READY" ]] && ok "asset reached READY" || bad "asset never reached READY (last: $STATUS)"

ASSET_VIEW="$(body)"
check "probed width recorded" 1400 "$(json width <<<"$ASSET_VIEW")"
check "probed height recorded" 900 "$(json height <<<"$ASSET_VIEW")"

PLACEHOLDER="$(json blurhash <<<"$ASSET_VIEW")"
[[ "$PLACEHOLDER" == g4x3:* ]] \
  && ok "placeholder carries its scheme prefix (not passed off as a BlurHash)" \
  || bad "placeholder missing or unprefixed: $PLACEHOLDER"

# The exact set, not a count. A count passes when the ladder produces the wrong
# variants in the right number, which is the failure a rendition ladder actually has.
# LARGE targets 2048 and the source is 1400 wide, so it must be absent: a ladder that
# upscales spends storage and egress to deliver a blurrier picture than the source.
RENDITIONS="$(python3 -c "
import json,sys
d=json.load(sys.stdin)
print(','.join(sorted(r['variant'] for r in (d.get('renditions') or []))))" <<<"$ASSET_VIEW")"
check "exact rendition ladder for a 1400px source" "MEDIUM,ORIGINAL,SMALL,THUMB" "$RENDITIONS"

python3 -c "
import json,sys
d=json.load(sys.stdin)
bad=[r for r in (d.get('renditions') or [])
     if max(r['width'], r['height']) > 1400]
sys.exit(0 if not bad else 1)" <<<"$ASSET_VIEW" \
  && ok "no rendition is larger than the source" \
  || bad "a rendition was upscaled beyond the 1400px source"

python3 -c "
import json,sys
d=json.load(sys.stdin)
rs=d.get('renditions') or []
edges=[max(r['width'], r['height']) for r in rs]
sys.exit(0 if edges == sorted(edges) else 1)" <<<"$ASSET_VIEW" \
  && ok "renditions are ordered smallest first" || bad "renditions are not size-ordered"

THUMB_URL="$(python3 -c "
import json,sys
d=json.load(sys.stdin)
for r in (d.get('renditions') or []):
    if r['variant']=='THUMB': print(r['url']); break" <<<"$ASSET_VIEW")"
[[ -n "$THUMB_URL" ]] && ok "THUMB rendition present" || bad "no THUMB rendition"

# A signed read URL that does not work is the failure most likely to pass a
# JSON-shape assertion and reach a user as a broken image.
if [[ -n "$THUMB_URL" ]]; then
  code="$(curl -s -m 20 -o /tmp/nexora-media-thumb.bin -w '%{http_code}' "$THUMB_URL")"
  check "signed rendition URL actually serves bytes" 200 "$code"
  ctype="$(python3 -c "
import sys
b=open('/tmp/nexora-media-thumb.bin','rb').read(8)
print('jpeg' if b[:2]==b'\xff\xd8' else 'png' if b[:8]==b'\x89PNG\r\n\x1a\n' else 'other')")"
  [[ "$ctype" == "jpeg" ]] \
    && ok "THUMB is JPEG (source has no alpha, so JPEG is correct)" \
    || bad "THUMB is $ctype, expected jpeg"

  if grep -aq "nexora-exif-probe-${SUFFIX}" /tmp/nexora-media-thumb.bin; then
    bad "the tEXt comment SURVIVED into the rendition: renditions are not re-encoded"
  else
    ok "source metadata stripped by re-encoding (tEXt comment absent)"
  fi
fi
echo

# --- authorization --------------------------------------------------------

echo "authorization"
code="$(request GET "/api/v1/media/$ASSET_ID" '' "$TOKEN_B")"
check "another account cannot read the asset (404, not 403)" 404 "$code" "$(body)"

code="$(request PATCH "/api/v1/media/$ASSET_ID/alt-text" \
    '{"altText":"hijacked"}' "$TOKEN_B")"
check "another account cannot set its alt text" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/media/$ASSET_ID" '' "$TOKEN_B")"
check "another account cannot delete it" 404 "$code" "$(body)"

code="$(request PATCH /api/v1/users/me/profile "{\"avatarMediaId\":\"$ASSET_ID\"}" "$TOKEN_B")"
check "another account cannot use it as their avatar" 403 "$code" "$(body)"

# Attaching somebody else's asset is not a stale id, so unlike the omissions below
# it must be refused loudly rather than silently dropped.
code="$(request POST /api/v1/posts \
    "{\"body\":\"not mine\",\"audience\":\"PUBLIC\",\"mediaAssetIds\":[\"$ASSET_ID\"]}" \
    "$TOKEN_B")"
check "attaching another account's asset is refused" 403 "$code" "$(body)"

code="$(request GET "/api/v1/media/00000000-0000-7000-8000-000000000000" '' "$TOKEN_A")"
check "unknown asset id is 404" 404 "$code" "$(body)"
echo

# --- alt text -------------------------------------------------------------

echo "alt text"
code="$(request PATCH "/api/v1/media/$ASSET_ID/alt-text" \
    '{"altText":"A blue-green gradient test image."}' "$TOKEN_A")"
check "owner sets alt text" 200 "$code" "$(body)"
check "alt text stored" "A blue-green gradient test image." "$(json altText <<<"$(body)")"

code="$(request PATCH "/api/v1/media/$ASSET_ID/alt-text" '{"altText":"   "}' "$TOKEN_A")"
check "blank clears rather than storing whitespace" 200 "$code" "$(body)"
[[ -z "$(json altText <<<"$(body)")" ]] \
  && ok "cleared alt text is absent, not a generated substitute" \
  || bad "alt text was replaced rather than cleared"

LONG="$(python3 -c "print('x' * 1001)")"
code="$(request PATCH "/api/v1/media/$ASSET_ID/alt-text" \
    "{\"altText\":\"$LONG\"}" "$TOKEN_A")"
check "over-long alt text refused" 400 "$code" "$(body)"

code="$(request PATCH "/api/v1/media/$ASSET_ID/alt-text" \
    '{"altText":"Gradient test image."}' "$TOKEN_A")"
check "alt text restored for the post below" 200 "$code" "$(body)"
echo

# --- attachment to a post -------------------------------------------------

echo "post attachment"
# A second asset, so gallery ordering has something to be wrong about.
IMG2=/tmp/nexora-media-src2.png
make_png 400 400 > "$IMG2"
SIZE2="$(wc -c < "$IMG2" | tr -d ' ')"
request POST /api/v1/media/tickets \
    "{\"contentType\":\"image/png\",\"byteSize\":$SIZE2}" "$TOKEN_A" >/dev/null
ASSET_ID2="$(json assetId <<<"$(body)")"
UPLOAD_URL2="$(json url <<<"$(body)")"
upload_bytes "$IMG2" "$UPLOAD_URL2" "image/png" >/dev/null
request POST "/api/v1/media/$ASSET_ID2/complete" '' "$TOKEN_A" >/dev/null
[[ -n "$ASSET_ID2" ]] && ok "second asset uploaded" || bad "second asset"

# Deliberately second-then-first, so a post that renders in id order rather than in
# the author's order fails this assertion.
code="$(request POST /api/v1/posts \
    "{\"body\":\"Two pictures.\",\"audience\":\"PUBLIC\",\
\"mediaAssetIds\":[\"$ASSET_ID2\",\"$ASSET_ID\"]}" "$TOKEN_A")"
check "post created with two assets" 201 "$code" "$(body)"
POST_VIEW="$(body)"
POST_ID="$(json id <<<"$POST_VIEW")"
check "kind is GALLERY for two assets" "GALLERY" "$(json kind <<<"$POST_VIEW")"
check "media count on the view" 2 "$(python3 -c "
import json,sys; print(len(json.load(sys.stdin).get('media') or []))" <<<"$POST_VIEW")"
check "first slot is the id the author put first" "$ASSET_ID2" \
    "$(json media.0.id <<<"$POST_VIEW")"
check "second slot is the other one" "$ASSET_ID" "$(json media.1.id <<<"$POST_VIEW")"

# Read it back as a different account: order must survive the round trip, and the
# alt text must be readable by a viewer since that is what it is for.
code="$(request GET "/api/v1/posts/$POST_ID" '' "$TOKEN_B")"
check "another account can read the public post" 200 "$code" "$(body)"
check "gallery order survives the round trip" "$ASSET_ID2" "$(json media.0.id <<<"$(body)")"

code="$(request GET "/api/v1/posts/$POST_ID")"
check "anonymous reader sees the public post" 200 "$code" "$(body)"
ANON_MEDIA_URL="$(json media.1.renditions.0.url <<<"$(body)")"
[[ -n "$ANON_MEDIA_URL" ]] && ok "anonymous reader gets a signed rendition URL" \
                           || bad "anonymous reader got no rendition URL"

# A single asset must be IMAGE, not GALLERY: gallery chrome around one photo is a
# visible bug and the kind is derived from what actually attached.
IMG3=/tmp/nexora-media-src3.png
make_png 300 200 > "$IMG3"
SIZE3="$(wc -c < "$IMG3" | tr -d ' ')"
request POST /api/v1/media/tickets \
    "{\"contentType\":\"image/png\",\"byteSize\":$SIZE3}" "$TOKEN_A" >/dev/null
ASSET_ID3="$(json assetId <<<"$(body)")"
upload_bytes "$IMG3" "$(json url <<<"$(body)")" "image/png" >/dev/null
request POST "/api/v1/media/$ASSET_ID3/complete" '' "$TOKEN_A" >/dev/null
code="$(request POST /api/v1/posts \
    "{\"audience\":\"PUBLIC\",\"mediaAssetIds\":[\"$ASSET_ID3\"]}" "$TOKEN_A")"
check "media-only post needs no caption" 201 "$code" "$(body)"
check "one asset yields kind IMAGE" "IMAGE" "$(json kind <<<"$(body)")"

# The race the web composer hits on every photo post: alt text and attachment are written while the
# worker still holds the asset mid-decode. The worker used to save its whole stale row afterwards and
# revert both. Asserted after READY, which is the moment the revert happened.
request PATCH "/api/v1/media/$ASSET_ID3/alt-text" '{"altText":"race probe"}' "$TOKEN_A" >/dev/null
for _ in $(seq 1 30); do
  request GET "/api/v1/media/$ASSET_ID3" '' "$TOKEN_A" >/dev/null
  [[ "$(json status <<<"$(body)")" == "READY" ]] && break
  sleep 1
done
check "alt text set during processing survives the worker" "race probe" "$(json altText <<<"$(body)")"
attached="$(nexora_psql_raw -tAq -c \
  "SELECT coalesce(attached_to_type,'NONE') FROM media_asset WHERE id = '$ASSET_ID3'" \
  2>/dev/null | tr -d '[:space:]')"
check "attachment made during processing survives the worker" "POST" "$attached"

code="$(request POST /api/v1/posts '{"audience":"PUBLIC"}' "$TOKEN_A")"
check "neither body nor media is refused" 400 "$code" "$(body)"

# A stale id must be dropped rather than failing the post: a composer retry must not
# lose the words somebody wrote.
code="$(request POST /api/v1/posts \
    "{\"body\":\"Words plus a stale id.\",\"audience\":\"PUBLIC\",\
\"mediaAssetIds\":[\"00000000-0000-7000-8000-00000000dead\"]}" "$TOKEN_A")"
check "unknown asset id does not fail the post" 201 "$code" "$(body)"
check "post with only a stale id is TEXT" "TEXT" "$(json kind <<<"$(body)")"
check "no media on the resulting view" 0 "$(python3 -c "
import json,sys; print(len(json.load(sys.stdin).get('media') or []))" <<<"$(body)")"

# Re-attaching an asset already claimed by another post must be omitted, not moved.
code="$(request POST /api/v1/posts \
    "{\"body\":\"Trying to reuse.\",\"audience\":\"PUBLIC\",\
\"mediaAssetIds\":[\"$ASSET_ID3\"]}" "$TOKEN_A")"
check "reusing an attached asset is accepted" 201 "$code" "$(body)"
check "the already-attached asset is omitted" 0 "$(python3 -c "
import json,sys; print(len(json.load(sys.stdin).get('media') or []))" <<<"$(body)")"
echo

# --- deletion -------------------------------------------------------------

echo "deletion"
DELETE_TARGET="$ASSET_ID3"
code="$(request DELETE "/api/v1/media/$DELETE_TARGET" '' "$TOKEN_A")"
check "owner deletes their asset" 204 "$code" "$(body)"
code="$(request GET "/api/v1/media/$DELETE_TARGET" '' "$TOKEN_A")"
check "deleted asset is gone even to its owner" 404 "$code" "$(body)"

remaining="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM media_asset WHERE id = '$DELETE_TARGET' AND deleted_at IS NOT NULL" \
  2>/dev/null | tr -d '[:space:]')"
[[ "$remaining" == "1" ]] \
  && ok "row survives the delete, so an appeal can still restore it" \
  || bad "row was hard-deleted (found $remaining soft-deleted rows)"
echo

# --- recorded pipeline state ----------------------------------------------

echo "recorded state"
verdict="$(nexora_psql_raw -tAq -c \
  "SELECT coalesce(scan_verdict,'(null)') FROM media_asset WHERE id = '$ASSET_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "scan verdict recorded as UNSCANNED, never as CLEAN" "UNSCANNED" "$verdict"

attempts="$(nexora_psql_raw -tAq -c \
  "SELECT processing_attempts FROM media_asset WHERE id = '$ASSET_ID'" \
  2>/dev/null | tr -d '[:space:]')"
[[ "${attempts:-0}" -ge 1 ]] \
  && ok "processing attempt counted at claim time ($attempts)" \
  || bad "processing_attempts is ${attempts:-unset}: retries are unbounded"

sha="$(nexora_psql_raw -tAq -c \
  "SELECT length(sha256) FROM media_asset WHERE id = '$ASSET_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "sha256 stored (32 bytes)" 32 "$sha"

# The uploads-bucket original must be gone: that is the moment raw client bytes stop
# existing anywhere, since every rendition is our own encode.
uploads_key="$(nexora_psql_raw -tAq -c \
  "SELECT storage_key FROM media_asset WHERE id = '$ASSET_ID'" 2>/dev/null \
  | tr -d '[:space:]')"
if [[ -n "$uploads_key" ]]; then
  code="$(curl -s -m 10 -o /dev/null -w '%{http_code}' \
      "http://localhost:9000/nexora-uploads/$uploads_key")"
  [[ "$code" != "200" ]] \
    && ok "uploads-bucket original removed after promotion ($code)" \
    || bad "raw client bytes are still in the uploads bucket"
fi

variant_count="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM media_variant WHERE asset_id = '$ASSET_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "variant rows persisted, one per rendition" 4 "${variant_count:-0}"

ticket_consumed="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM media_upload_ticket
    WHERE asset_id = '$ASSET_ID' AND consumed_at IS NOT NULL" \
  2>/dev/null | tr -d '[:space:]')"
check "ticket marked consumed" 1 "$ticket_consumed"
echo

# --- summary --------------------------------------------------------------

echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
