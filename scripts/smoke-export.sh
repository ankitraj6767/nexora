#!/usr/bin/env bash
# End-to-end proof that a data-export request actually produces an archive.
#
# This suite exists because the thing it tests was, until it was written, a black
# hole. POST /users/me/export recorded a row, answered 202, showed the person a
# queued request, and produced nothing — forever. DataRequestRepository had
# findDueExports and findExpiredExports and neither was called by anything, and
# AccountLifecycleService's own class comment named a DataExportWorker that did not
# exist. A right that appears to work is one nobody escalates.
#
# So the central assertion here is not a status code. It is that a real ZIP comes
# back from object storage, that its manifest lists datasets, and that a post the
# account wrote before asking is inside one of them. Anything less would pass
# against the black hole.
#
# What this proves that a unit test cannot:
#   - the worker is scheduled and reachable, not merely present;
#   - the archive is genuinely in the exports bucket and genuinely downloadable;
#   - the manifest's SHA-256 of a dataset matches the bytes actually shipped;
#   - the password confirmation is enforced, so a stolen token is not enough;
#   - one account cannot download another's archive, and gets 404 rather than 403;
#   - the omissions are present and non-empty, because an archive that states
#     nothing is missing while withholding blocks would be lying.
#
# Usage:
#   scripts/smoke-export.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot8.log}"
SUFFIX="$(date +%s)"
PASSWORD="export-check-passphrase-${SUFFIX}"
WORK="$(mktemp -d /tmp/nexora-export-smoke-XXXXXX)"

pass=0
fail=0
# Failures are collected as well as counted. A summary that says "1 failed" without naming
# which one sends the reader back through 50 lines of output looking for a word; the first
# run of this suite did exactly that and cost ten minutes.
failures=()

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-56s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-56s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "${body:0:300}"
    fail=$((fail + 1))
    failures+=("$label (expected $expected, got $actual)")
  fi
}

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); failures+=("$1"); }

# assert_true LABEL CONDITION_EXIT_CODE
assert() {
  local label="$1" rc="$2"
  if [[ "$rc" == "0" ]]; then ok "$label"; else bad "$label"; fi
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

body() { cat "$WORK/body.json" 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 30 -o "$WORK/body.json" -w '%{http_code}'
              -X "$method" "$BASE$path"
              -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web'
              -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

clear_rate_limits() { nexora_clear_rate_limits; }

register_account() {
  local handle="$1" email="$2"
  clear_rate_limits

  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Export Probe","email":"$email",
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
  json accessToken <<<"$(body)"
}

echo "Nexora data export smoke test"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo "  workdir : $WORK"
echo

# --- accounts --------------------------------------------------------------

echo "accounts"
HANDLE_A="exporter_${SUFFIX}"
HANDLE_B="stranger_${SUFFIX}"
TOKEN_A="$(register_account "$HANDLE_A" "exporter_${SUFFIX}@nexora.test")"
TOKEN_B="$(register_account "$HANDLE_B" "stranger_${SUFFIX}@nexora.test")"

if [[ -z "${TOKEN_A:-}" || -z "${TOKEN_B:-}" ]]; then
  echo "  FAIL  could not create both accounts; aborting"
  exit 1
fi
ok "registered and verified two accounts"

# --- data worth exporting --------------------------------------------------
#
# A marker string in a post body. The point of the whole suite is to find this
# string inside the downloaded archive: an export that produces a valid ZIP full of
# empty datasets would pass every status-code assertion and be worthless.

echo
echo "content to export"
MARKER="export-marker-${SUFFIX}"
clear_rate_limits
code="$(request POST /api/v1/posts \
  "{\"body\":\"$MARKER\",\"audience\":\"FRIENDS\"}" "$TOKEN_A")"
check "created a post to export" 201 "$code" "$(body)"
POST_ID="$(json id <<<"$(body)")"
[[ -n "$POST_ID" ]] && ok "resolved the post id" || bad "no post id returned"

# Blocking the other account, so the archive has something it must NOT contain
# from the other side: B's export must not reveal that A blocked them.
clear_rate_limits
request GET /api/v1/users/me "" "$TOKEN_B" >/dev/null
ID_B="$(json userId <<<"$(body)")"
code="$(request POST "/api/v1/graph/blocks/$ID_B" "" "$TOKEN_A")"
[[ "$code" == "201" || "$code" == "204" || "$code" == "200" ]] \
  && ok "account A blocked account B (HTTP $code)" \
  || bad "could not block (HTTP $code): $(body)"

# Interests and a followed hashtag: both are the account's own choices, so both belong in its archive.
EXPORT_TAG="exporttag${SUFFIX}"
request GET /api/v1/interests >/dev/null
INTEREST_KEY="$(python3 -c "import json,sys; d=json.load(sys.stdin); print(d[0]['key'] if d else '')" <<<"$(body)")"
code="$(request PUT /api/v1/users/me/interests "{\"keys\":[\"$INTEREST_KEY\"]}" "$TOKEN_A")"
check "account A chooses an interest" 200 "$code" "$(body)"
code="$(request PUT "/api/v1/hashtags/$EXPORT_TAG/follow" "" "$TOKEN_A")"
check "account A follows a hashtag" 200 "$code" "$(body)"

# --- requesting the export -------------------------------------------------

echo
echo "requesting an export"
clear_rate_limits
code="$(request POST /api/v1/users/me/export "" "$TOKEN_A")"
check "export accepted" 202 "$code" "$(body)"
REQUEST_ID="$(json requestId <<<"$(body)")"
CREATED="$(json created <<<"$(body)")"
[[ -n "$REQUEST_ID" ]] && ok "resolved the export request id" || bad "no request id"
check "  reported as newly created" True "$CREATED" "$(body)"

# A second request must NOT create a second row. Two exports of one account produce
# the same archive, so a duplicate would be wasted work that also burns the budget
# the person needs after actually receiving the first.
code="$(request POST /api/v1/users/me/export "" "$TOKEN_A")"
check "second request accepted" 202 "$code" "$(body)"
SECOND_ID="$(json requestId <<<"$(body)")"
SECOND_CREATED="$(json created <<<"$(body)")"
check "  returns the same request" "$REQUEST_ID" "$SECOND_ID" "$(body)"
check "  and says it created nothing" False "$SECOND_CREATED" "$(body)"

# --- the archive is not downloadable before it exists ----------------------
#
# 409 and not 404. The distinction leaks nothing here because it is the caller's own
# request, and it is the difference between a client that polls and one that shows
# an error.

echo
echo "before the worker runs"
clear_rate_limits
code="$(request POST "/api/v1/users/me/export/$REQUEST_ID/download" \
  "{\"password\":\"$PASSWORD\"}" "$TOKEN_A")"
if [[ "$code" == "409" ]]; then
  ok "download while still being produced is 409"
  err="$(json error.code <<<"$(body)")"
  check "  error code" CONFLICT "$err" "$(body)"
elif [[ "$code" == "200" ]]; then
  # The worker is fast and may already have finished. Not a failure — but say so,
  # rather than reporting a pass for an assertion that did not run.
  printf '  skip  worker already finished; the 409 window was missed\n'
else
  bad "unexpected status before production: $code ($(body))"
fi

# --- wait for the worker ---------------------------------------------------

echo
echo "waiting for DataExportWorker"
DOWNLOADABLE=""
for attempt in $(seq 1 40); do
  request GET /api/v1/users/me/data-requests "" "$TOKEN_A" >/dev/null
  DOWNLOADABLE="$(python3 -c "
import json,sys
rows = json.load(sys.stdin)
for r in rows:
    if r.get('requestId') == sys.argv[1]:
        print('yes' if r.get('downloadable') else (r.get('status') or ''))
        break
" "$REQUEST_ID" <<<"$(body)" 2>/dev/null)"
  [[ "$DOWNLOADABLE" == "yes" ]] && break
  sleep 3
done
check "the request reports a downloadable archive" yes "$DOWNLOADABLE" "$(body)"

if [[ "$DOWNLOADABLE" != "yes" ]]; then
  echo
  echo "  The worker did not finish. Failure reason from the API, if any:"
  request GET /api/v1/users/me/data-requests "" "$TOKEN_A" >/dev/null
  python3 -c "
import json,sys
for r in json.load(sys.stdin):
    if r.get('requestId') == sys.argv[1]:
        print('   status:', r.get('status'), '| reason:', r.get('failureReason'))
" "$REQUEST_ID" <<<"$(body)" 2>/dev/null
  echo
  echo "  $pass passed, $fail failed"
  exit 1
fi

# --- the password is a real control ---------------------------------------

echo
echo "download authorisation"
clear_rate_limits
code="$(request POST "/api/v1/users/me/export/$REQUEST_ID/download" \
  "{\"password\":\"not-the-password\"}" "$TOKEN_A")"
check "wrong password is refused" 401 "$code" "$(body)"
err="$(json error.code <<<"$(body)")"
check "  error code" INVALID_CREDENTIALS "$err" "$(body)"

# Account B holds a valid session and its own correct password, and still must not
# reach A's archive. 404 rather than 403: the lookup is scoped to the caller, so a
# foreign request id is indistinguishable from one that does not exist.
clear_rate_limits
code="$(request POST "/api/v1/users/me/export/$REQUEST_ID/download" \
  "{\"password\":\"$PASSWORD\"}" "$TOKEN_B")"
check "another account cannot download it" 404 "$code" "$(body)"

clear_rate_limits
code="$(request POST "/api/v1/users/me/export/$REQUEST_ID/download" \
  "{\"password\":\"$PASSWORD\"}")"
check "anonymous cannot download it" 401 "$code" "$(body)"

# --- the download ---------------------------------------------------------

echo
echo "downloading the archive"
clear_rate_limits
code="$(request POST "/api/v1/users/me/export/$REQUEST_ID/download" \
  "{\"password\":\"$PASSWORD\"}" "$TOKEN_A")"
check "download URL issued" 200 "$code" "$(body)"
URL="$(json url <<<"$(body)")"
MANIFEST_SHA="$(json manifestSha256 <<<"$(body)")"
ARCHIVE_EXPIRES="$(json archiveExpiresAt <<<"$(body)")"
URL_EXPIRES="$(json urlExpiresAt <<<"$(body)")"

[[ -n "$URL" ]] && ok "response carries a signed URL" || bad "no URL in the response"
[[ -n "$MANIFEST_SHA" ]] && ok "response carries the manifest digest" || bad "no manifest digest"
[[ -n "$ARCHIVE_EXPIRES" ]] && ok "response carries the archive expiry" || bad "no archive expiry"
[[ -n "$URL_EXPIRES" ]] && ok "response carries the URL expiry" || bad "no URL expiry"

# The two expiries must differ: minutes for the link, days for the archive. A
# client that showed the URL expiry to the person would tell them their data is
# about to be deleted in fifteen minutes.
[[ "$URL_EXPIRES" != "$ARCHIVE_EXPIRES" ]] \
  && ok "URL expiry and archive expiry are different values" \
  || bad "URL expiry equals archive expiry; one of them is wrong"

http_code="$(curl -s -m 60 -o "$WORK/export.zip" -w '%{http_code}' "$URL")"
check "signed URL serves the archive" 200 "$http_code"

python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).testzip()" "$WORK/export.zip" 2>/dev/null
assert "the downloaded bytes are a valid ZIP" "$?"

# --- what is inside it ---------------------------------------------------

echo
echo "archive contents"
python3 - "$WORK/export.zip" > "$WORK/report.txt" 2>"$WORK/report.err" <<'PY'
import json, sys, zipfile, hashlib

path = sys.argv[1]
zf = zipfile.ZipFile(path)
names = set(zf.namelist())
out = {}

out['has_readme'] = 'README.txt' in names
out['has_index'] = 'index.html' in names
out['has_manifest'] = 'manifest.json' in names

manifest = json.loads(zf.read('manifest.json'))
out['manifest_sha256'] = hashlib.sha256(zf.read('manifest.json')).hexdigest()
out['schema_version'] = manifest.get('schemaVersion')
out['product'] = manifest.get('product')
out['dataset_count'] = len(manifest.get('datasets', []))
out['omission_count'] = len(manifest.get('omissions', []))
out['total_rows'] = manifest.get('totalRows')

# Every dataset the manifest names must be present, and its recorded SHA-256 must
# match the bytes actually in the archive. This is the property the manifest exists
# for; a manifest nobody checks is decoration.
mismatches = []
missing = []
for dataset in manifest.get('datasets', []):
    name = dataset['file']
    if name not in names:
        missing.append(name)
        continue
    actual = hashlib.sha256(zf.read(name)).hexdigest()
    if actual != dataset['sha256']:
        mismatches.append(name)
out['missing_files'] = missing
out['hash_mismatches'] = mismatches

# Every dataset file must be valid NDJSON: one JSON object per line.
bad_lines = []
for dataset in manifest.get('datasets', []):
    name = dataset['file']
    if name not in names:
        continue
    for lineno, line in enumerate(zf.read(name).decode('utf-8').splitlines(), 1):
        if not line.strip():
            continue
        try:
            json.loads(line)
        except Exception:
            bad_lines.append(f'{name}:{lineno}')
out['bad_ndjson'] = bad_lines[:5]

# The datasets that must exist by name, because each is a distinct participant
# having actually run.
out['dataset_names'] = sorted(d['name'] for d in manifest.get('datasets', []))

blob = b'\n'.join(zf.read(n) for n in names if n.startswith('data/'))
out['blob'] = blob.decode('utf-8', 'replace')
out['readme'] = zf.read('README.txt').decode('utf-8') if out['has_readme'] else ''
out['index'] = zf.read('index.html').decode('utf-8') if out['has_index'] else ''

print(json.dumps(out))
PY

if [[ ! -s "$WORK/report.txt" ]]; then
  bad "could not read the archive: $(cat "$WORK/report.err" 2>/dev/null | tail -3)"
  echo
  echo "  $pass passed, $fail failed"
  exit 1
fi

field() { python3 -c "
import json,sys
print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$WORK/report.txt" "$2" 2>/dev/null; }

R="$WORK/report.txt"
rfield() { python3 -c "
import json,sys
v = json.load(open('$R'))[sys.argv[1]]
print(v if not isinstance(v, list) else ','.join(map(str, v)))" "$1"; }

check "README.txt present" True "$(rfield has_readme)"
check "index.html present" True "$(rfield has_index)"
check "manifest.json present" True "$(rfield has_manifest)"
# 2 since multi-part exports (ExportArchiveBuilder.ARCHIVE_SCHEMA_VERSION): a manifest describes one part
# and carries a `files` array mapping media asset ids to their paths.
check "manifest schema version" 2 "$(rfield schema_version)"

# The digest the API returned must be the digest of the manifest actually shipped.
# This is the whole verifiability claim: without it, the hash in the response is a
# number we made up.
check "API digest matches the shipped manifest" "$MANIFEST_SHA" "$(rfield manifest_sha256)"

check "no dataset named in the manifest is missing" "" "$(rfield missing_files)"
check "every dataset matches its recorded SHA-256" "" "$(rfield hash_mismatches)"
check "every dataset line is valid JSON" "" "$(rfield bad_ndjson)"

DATASETS="$(rfield dataset_count)"
[[ "$DATASETS" -ge 20 ]] \
  && ok "manifest lists $DATASETS datasets" \
  || bad "manifest lists only $DATASETS datasets; participants are missing"

OMISSIONS="$(rfield omission_count)"
[[ "$OMISSIONS" -ge 10 ]] \
  && ok "manifest states $OMISSIONS omissions" \
  || bad "manifest states only $OMISSIONS omissions; an archive that claims nothing is missing is lying"

ROWS="$(rfield total_rows)"
[[ "$ROWS" -gt 0 ]] && ok "manifest counts $ROWS rows" || bad "manifest counts zero rows"

# --- the assertion the whole suite is for --------------------------------
#
# The post body must be inside the archive. Everything above could pass against a
# worker that produced a beautifully structured set of empty files.

echo
echo "the data is actually in there"
if grep -q "$MARKER" <<<"$(rfield blob)"; then
  ok "the post written before the request is in the archive"
else
  bad "the post body is NOT in the archive — datasets are empty or the wrong account was read"
fi

for name in identity_account posts_posts privacy_settings auth_sign_in_history \
            socialgraph_blocks_you_made messaging_conversations media_uploads \
            profiles_interests posts_followed_hashtags messaging_message_attachments; do
  if grep -q "\"$name\"" <<<"$(python3 -c "
import json; print(json.dumps(json.load(open('$R'))['dataset_names']))")"; then
    ok "dataset present: $name"
  else
    bad "dataset missing: $name"
  fi
done

if grep -q "$EXPORT_TAG" <<<"$(rfield blob)"; then
  ok "the followed hashtag is in the archive"
else
  bad "the followed hashtag is missing from the archive"
fi

# The block A made must be in A's own archive: it is A's data and the product shows
# it to them.
if grep -q "$ID_B" <<<"$(rfield blob)"; then
  ok "the account A blocked appears in A's own archive"
else
  bad "A's own block list is empty in A's archive"
fi

# --- honesty of the README ----------------------------------------------

echo
echo "README states its own boundaries"
README="$(rfield readme)"
for phrase in "cannot show the archive is" "Not included" "expires"; do
  if grep -qi "$phrase" <<<"$README"; then
    ok "README covers: $phrase"
  else
    bad "README does not mention: $phrase"
  fi
done

# The README must NOT claim the hash proves completeness. That is the exact
# overclaim the archive is built to avoid making.
if grep -qi "proves.*complete\|guarantees.*complete" <<<"$README"; then
  bad "README overclaims: it says the checksum proves completeness"
else
  ok "README does not claim the checksum proves completeness"
fi

# --- B's archive must not reveal the block ------------------------------
#
# The safety property. A blocked account filing an export must not learn it was
# blocked, or the export becomes a way around the invisibility that makes blocking
# usable.

echo
echo "the other account's archive does not reveal the block"
clear_rate_limits
code="$(request POST /api/v1/users/me/export "" "$TOKEN_B")"
check "B's export accepted" 202 "$code" "$(body)"
REQUEST_B="$(json requestId <<<"$(body)")"

DOWNLOADABLE_B=""
for attempt in $(seq 1 40); do
  request GET /api/v1/users/me/data-requests "" "$TOKEN_B" >/dev/null
  DOWNLOADABLE_B="$(python3 -c "
import json,sys
for r in json.load(sys.stdin):
    if r.get('requestId') == sys.argv[1]:
        print('yes' if r.get('downloadable') else (r.get('status') or ''))
        break
" "$REQUEST_B" <<<"$(body)" 2>/dev/null)"
  [[ "$DOWNLOADABLE_B" == "yes" ]] && break
  sleep 3
done
check "B's archive is produced" yes "$DOWNLOADABLE_B" "$(body)"

if [[ "$DOWNLOADABLE_B" == "yes" ]]; then
  clear_rate_limits
  request POST "/api/v1/users/me/export/$REQUEST_B/download" \
    "{\"password\":\"$PASSWORD\"}" "$TOKEN_B" >/dev/null
  URL_B="$(json url <<<"$(body)")"
  curl -s -m 60 -o "$WORK/export-b.zip" "$URL_B"

  request GET /api/v1/users/me "" "$TOKEN_A" >/dev/null
  ID_A="$(json userId <<<"$(body)")"

  BLOB_B="$(python3 -c "
import sys, zipfile
zf = zipfile.ZipFile('$WORK/export-b.zip')
print(b'\n'.join(zf.read(n) for n in zf.namelist() if n.startswith('data/'))
      .decode('utf-8','replace'))")"

  # B's archive legitimately contains A's id — B was told about nothing here, but a
  # follow or a conversation could name A. What it must not contain is a blocks
  # dataset row naming A as the blocker. Assert on the dataset, not the id.
  BLOCK_ROWS="$(python3 -c "
import zipfile
zf = zipfile.ZipFile('$WORK/export-b.zip')
try:
    data = zf.read('data/socialgraph_blocks_you_made.ndjson').decode()
except KeyError:
    data = ''
print(len([l for l in data.splitlines() if l.strip()]))")"
  check "B's own block list is empty" 0 "$BLOCK_ROWS"

  if grep -q '"blocker_id"' <<<"$BLOB_B"; then
    bad "B's archive contains a blocker_id column; it could name who blocked them"
  else
    ok "no blocker_id column anywhere in B's archive"
  fi
fi

# --- the archive is in the exports bucket, not the media bucket ----------
#
# A CDN-backed bucket is world-readable by design. An archive there would be a
# disclosure that looks exactly like a working feature.

echo
echo "storage placement"
if [[ "$URL" == *"nexora-exports"* ]]; then
  ok "the signed URL points at the exports bucket"
elif [[ "$URL" == *"nexora-media"* ]]; then
  bad "the archive is in the CDN-backed media bucket"
else
  printf '  skip  cannot tell the bucket from the URL (%s)\n' "${URL:0:60}"
fi

echo
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
echo "  $pass passed, $fail failed"
if [[ "$fail" -gt 0 ]]; then
  echo
  echo "  failed:"
  for entry in "${failures[@]}"; do
    printf '    - %s\n' "$entry"
  done
  exit 1
fi
