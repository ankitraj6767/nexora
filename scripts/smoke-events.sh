#!/usr/bin/env bash
# End-to-end proof that events work, hide what they should, and withhold the join link.
#
# The assertions are chosen to catch the failures that look like successes:
#
#   - a PRIVATE event answers 404 to somebody who was not invited, and the same 404 to an
#     anonymous reader. Not 403: the event's existence is the thing being withheld, and
#     confirming it to somebody who guessed an id would defeat the visibility choice entirely;
#   - the online join URL is null for everybody except the host, a co-host, and a viewer whose
#     own answer is exactly GOING. INTERESTED does not get it — a link handed to everybody who
#     clicked a button is a link handed to everybody;
#   - the roster is 404 to a non-manager who CAN see the event, while editing that same event is
#     403. Two different refusals in one module, deliberately: the roster is not a resource whose
#     existence is worth confirming, whereas an obviously-visible event you cannot edit should
#     say so rather than making a client reload;
#   - a co-host can invite and edit but CANNOT add another co-host. A co-host who could would
#     dilute the host's control over their own event and the recovery path is a support ticket;
#   - a fresh event's goingCount is 1, not 0. The host attends their own event, in the create
#     transaction — otherwise the count starts at zero for an event its host is plainly at, and
#     the reminder path (which keys off the attendee row) would never remind the host;
#   - a cancelled event stays readable with its reason, refuses edits, RSVPs and invitations, and
#     drops its unsent reminders. An event that vanishes tells its attendees nothing;
#   - PATCH ignores every venue field unless `relocate` is true, because "clear the venue" and
#     "leave the venue alone" are both spelled with nulls and they are different instructions;
#   - coordinates come back rounded to three decimals. An event must never publish a precise
#     home address, so the rounding is asserted rather than assumed.
#
# Every `events:*` permission is granted to the plain USER role, so no route here is refused by
# the permission gate. That is the point of several assertions below: every refusal has to come
# from EventGate or EventService, which is where the interesting decisions live.
#
# The suite creates well under MAX_PER_DAY (20) events per account. Going over turns into a 409
# from the per-day cap, which reads as a broken assertion rather than an exhausted quota.
#
# Usage:
#   scripts/smoke-events.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nx-api2.log}"
SUFFIX="$(date +%s)"
PASSWORD="events-visibility-rsvp-check-${SUFFIX}"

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
    if isinstance(d, list):
        try: d = d[int(part)]
        except Exception: d = None
        continue
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

# Length of a bare JSON array, or of the `items` array in a Page envelope. Events uses both
# shapes: /events is a Page, /communities/{id}/events is a bare list.
arr_len() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(0); sys.exit(0)
if isinstance(d, dict): d = d.get('items') or []
print(len(d) if isinstance(d, list) else 0)"
}

# How many ids are in an invite receipt's `invited` array. Counting words in the Python list repr
# happened to work for 0 and 1 and silently miscounts above that, so it is parsed properly.
invited_len() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(-1); sys.exit(0)
v = d.get('invited') if isinstance(d, dict) else None
print(len(v) if isinstance(v, list) else -1)"
}

# Whether an id appears in a Page envelope or a bare array.
has_id() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: print(''); sys.exit(0)
if isinstance(d, dict): d = d.get('items') or []
print('yes' if any(isinstance(i, dict) and i.get('id') == sys.argv[1] for i in d) else '')" "$1"
}

BODY_FILE="/tmp/nexora-events-body.$$.json"
trap 'rm -f "$BODY_FILE"' EXIT

body() { cat "$BODY_FILE" 2>/dev/null; }

# Whether discovery lists an id anywhere, following the cursor. Discovery is soonest-first, so on a
# database other suites have filled with events, the probe's event can sit past the first page — and a
# single-page "is it absent" check would then pass without having looked.
discovery_has() {
  local id="$1" token="${2:-}" cursor="" page=0 found="" next
  while (( page < 40 )); do
    local path="/api/v1/events?limit=50"
    [[ -n "$cursor" ]] && path="$path&cursor=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$cursor")"
    [[ "$(request GET "$path" "" "$token")" == 200 ]] || { echo "error"; return; }
    found="$(has_id "$id" <<<"$(body)")"
    [[ -n "$found" ]] && { echo yes; return; }
    next="$(json nextCursor <<<"$(body)")"
    [[ -z "$next" || "$next" == "None" ]] && break
    cursor="$next"; page=$((page + 1))
  done
  echo ""
}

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
{"handle":"$handle","displayName":"Event Probe","email":"$email",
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

# ISO-8601 instants relative to now, in the UTC form the API accepts. `date` differs between
# BSD and GNU, so python does the arithmetic — a suite that only ran on one of the two would
# fail in CI for a reason that has nothing to do with events.
at() {
  python3 -c "import datetime,sys
d = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=int(sys.argv[1]))
print(d.strftime('%Y-%m-%dT%H:%M:%SZ'))" "$1"
}

SOON="$(at 150)"          # 2.5h out: past the 60-minute reminder lead, short of the 1440 one
SOON_END="$(at 240)"
LATER="$(at 3000)"

printf '\n\033[1mNexora events\033[0m\n'
printf '  base     %s\n' "$BASE"
printf '  postgres %s\n' "$(nexora_pg_describe)"
printf '  redis    %s\n\n' "$(nexora_redis_describe)"

nexora_pg_isready || { echo "postgres unreachable"; exit 1; }

# ---------------------------------------------------------------- accounts

printf '\033[33mAccounts\033[0m\n'

HOST_HANDLE="evthost${SUFFIX}"
COHOST_HANDLE="evtcoh${SUFFIX}"
GUEST_HANDLE="evtgst${SUFFIX}"
OUTSIDER_HANDLE="evtout${SUFFIX}"

HOST_TOKEN="$(register_account "$HOST_HANDLE" "${HOST_HANDLE}@events.test")" || exit 1
COHOST_TOKEN="$(register_account "$COHOST_HANDLE" "${COHOST_HANDLE}@events.test")" || exit 1
GUEST_TOKEN="$(register_account "$GUEST_HANDLE" "${GUEST_HANDLE}@events.test")" || exit 1
OUTSIDER_TOKEN="$(register_account "$OUTSIDER_HANDLE" "${OUTSIDER_HANDLE}@events.test")" || exit 1
ok "four accounts registered and verified"

for pair in "HOST:$HOST_TOKEN" "COHOST:$COHOST_TOKEN" "GUEST:$GUEST_TOKEN" \
            "OUTSIDER:$OUTSIDER_TOKEN"; do
  name="${pair%%:*}"; token="${pair#*:}"
  request GET /api/v1/users/me "" "$token" >/dev/null
  declare "${name}_ID=$(json userId <<<"$(body)")"
done
[[ -n "$HOST_ID" && -n "$COHOST_ID" && -n "$GUEST_ID" && -n "$OUTSIDER_ID" ]] \
  || { echo "could not resolve user ids"; exit 1; }
ok "user ids resolved"

# Every events:* permission is on the USER role, so an anonymous caller is refused by
# authentication rather than by permission — and only on the routes that are not anonymous-OK.
code="$(request GET /api/v1/events/mine)"
check "an anonymous caller cannot list their own events" 401 "$code" "$(body)"

code="$(request POST /api/v1/events "{\"title\":\"Anon\",\"startsAt\":\"$SOON\"}")"
check "nor create one" 401 "$code" "$(body)"

# ---------------------------------------------------------------- creation

printf '\n\033[33mCreation\033[0m\n'

code="$(request POST /api/v1/events "$(cat <<JSON
{"title":"Nexora Probe Meetup","description":"Created by the smoke suite.",
 "visibility":"PUBLIC","startsAt":"$SOON","endsAt":"$SOON_END",
 "timezone":"Asia/Kolkata","online":true,"onlineUrl":"https://meet.example.test/probe",
 "locationName":"Somewhere","locationLat":12.34567,"locationLon":77.98765}
JSON
)" "$HOST_TOKEN")"
check "a plain USER creates a public event" 201 "$code" "$(body)"
EVENT_ID="$(json id <<<"$(body)")"
[[ -n "$EVENT_ID" ]] || { echo "no event id"; exit 1; }

check "it is SCHEDULED" SCHEDULED "$(json state <<<"$(body)")" "$(body)"
check "the host manages it" True "$(json canManage <<<"$(body)")" "$(body)"

# The host attends their own event, written in the create transaction. A zero here would mean
# the count starts wrong for an event its host is plainly at, and — worse — that the host has no
# attendee row, which is what the reminder scheduler keys off.
check "goingCount starts at 1, because the host attends" 1 \
  "$(json goingCount <<<"$(body)")" "$(body)"
check "the host's own answer is GOING" GOING "$(json viewerRsvp <<<"$(body)")" "$(body)"
check "interestedCount starts at 0" 0 "$(json interestedCount <<<"$(body)")" "$(body)"

# Rounded to three decimals, about 110 m. An event must never publish a precise home address,
# and 12.34567 arriving back unchanged would mean the rounding was dropped.
check "latitude is rounded to three decimals" 12.346 \
  "$(json locationLat <<<"$(body)")" "$(body)"
check "longitude too" 77.988 "$(json locationLon <<<"$(body)")" "$(body)"

check "the timezone the host sent is kept" Asia/Kolkata \
  "$(json timezone <<<"$(body)")" "$(body)"

# --- timing refusals ---

code="$(request POST /api/v1/events \
  "{\"title\":\"Yesterday\",\"startsAt\":\"$(at -120)\"}" "$HOST_TOKEN")"
check "an event in the past is refused" 400 "$code" "$(body)"
check "  startsAt/IN_THE_PAST" IN_THE_PAST "$(json error.details.0.code <<<"$(body)")" "$(body)"

code="$(request POST /api/v1/events \
  "{\"title\":\"Three years out\",\"startsAt\":\"$(at 1600000)\"}" "$HOST_TOKEN")"
check "an event beyond the two-year horizon is refused" 400 "$code" "$(body)"
check "  startsAt/TOO_FAR_AHEAD" TOO_FAR_AHEAD \
  "$(json error.details.0.code <<<"$(body)")" "$(body)"

code="$(request POST /api/v1/events \
  "{\"title\":\"Backwards\",\"startsAt\":\"$SOON\",\"endsAt\":\"$(at 60)\"}" "$HOST_TOKEN")"
check "an end before the start is refused" 400 "$code" "$(body)"
check "  endsAt/BEFORE_START" BEFORE_START \
  "$(json error.details.0.code <<<"$(body)")" "$(body)"

code="$(request POST /api/v1/events "{\"title\":\"  \",\"startsAt\":\"$SOON\"}" "$HOST_TOKEN")"
check "a blank title is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/events "{\"title\":\"No time\"}" "$HOST_TOKEN")"
check "an event with no start time is refused" 400 "$code" "$(body)"

# A community id with a non-COMMUNITY visibility is refused rather than ignored: storing a
# community_id no gate reads would leave the event world-readable while looking scoped.
code="$(request POST /api/v1/events "$(cat <<JSON
{"title":"Mismatched","visibility":"PUBLIC","communityId":"$(python3 -c 'import uuid;print(uuid.uuid4())')",
 "startsAt":"$SOON"}
JSON
)" "$HOST_TOKEN")"
check "a community id with PUBLIC visibility is refused" 400 "$code" "$(body)"
check "  visibility/COMMUNITY_REQUIRES_VISIBILITY" COMMUNITY_REQUIRES_VISIBILITY \
  "$(json error.details.0.code <<<"$(body)")" "$(body)"

code="$(request POST /api/v1/events \
  "{\"title\":\"No community\",\"visibility\":\"COMMUNITY\",\"startsAt\":\"$SOON\"}" "$HOST_TOKEN")"
check "COMMUNITY visibility with no community is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/events "$(cat <<JSON
{"title":"Bad zone","startsAt":"$SOON","timezone":"Mars/Olympus_Mons"}
JSON
)" "$HOST_TOKEN")"
check "an unparseable timezone is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/events \
  "{\"title\":\"Online nowhere\",\"startsAt\":\"$SOON\",\"online\":true}" "$HOST_TOKEN")"
check "an online event with no join url is refused" 400 "$code" "$(body)"

# ---------------------------------------------------------------- the join link

printf '\n\033[33mThe join link\033[0m\n'

# The single most leakable field in the module. Managers and people who said GOING, nobody else.
code="$(request GET "/api/v1/events/$EVENT_ID" "" "$HOST_TOKEN")"
check "the host sees the join url" https://meet.example.test/probe \
  "$(json onlineUrl <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/events/$EVENT_ID")"
check "a public event opens anonymously" 200 "$code" "$(body)"
check "  but the join url is withheld" "" "$(json onlineUrl <<<"$(body)")" "$(body)"
check "  and there is no RSVP context" "" "$(json viewerRsvp <<<"$(body)")" "$(body)"
check "  and canManage is false" False "$(json canManage <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/events/$EVENT_ID" "" "$GUEST_TOKEN")"
check "a signed-in stranger reads it" 200 "$code" "$(body)"
check "  and the join url is still withheld" "" "$(json onlineUrl <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/rsvp" '{"status":"INTERESTED"}' "$GUEST_TOKEN")"
check "the guest says INTERESTED" 200 "$code" "$(body)"
check "  interestedCount is 1" 1 "$(json interestedCount <<<"$(body)")" "$(body)"
# The assertion this whole section exists for. "Interested" is a click, not a commitment.
check "  INTERESTED still does not get the join url" "" \
  "$(json onlineUrl <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/rsvp" '{"status":"GOING"}' "$GUEST_TOKEN")"
check "the guest switches to GOING" 200 "$code" "$(body)"
check "  now the join url is disclosed" https://meet.example.test/probe \
  "$(json onlineUrl <<<"$(body)")" "$(body)"
check "  goingCount is 2" 2 "$(json goingCount <<<"$(body)")" "$(body)"
# The interested count has to come back down, or every switch inflates it permanently.
check "  interestedCount fell back to 0" 0 "$(json interestedCount <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/rsvp" '{"status":"GOING"}' "$GUEST_TOKEN")"
check "answering the same way twice is idempotent" 200 "$code" "$(body)"
check "  and does not double-count" 2 "$(json goingCount <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/rsvp" '{"status":"NOT_GOING"}' "$GUEST_TOKEN")"
check "declining is recorded rather than deleted" 200 "$code" "$(body)"
check "  goingCount back to 1" 1 "$(json goingCount <<<"$(body)")" "$(body)"
check "  and the join url is withdrawn again" "" "$(json onlineUrl <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/rsvp" '{"status":"WHATEVER"}' "$GUEST_TOKEN")"
check "an unknown RSVP status is refused" 400 "$code" "$(body)"

# Back to GOING so the co-host promotion below has an attending target.
request POST "/api/v1/events/$EVENT_ID/rsvp" '{"status":"GOING"}' "$COHOST_TOKEN" >/dev/null
ok "the prospective co-host says GOING"

# ---------------------------------------------------------------- reminders

printf '\n\033[33mReminders\033[0m\n'

# Lead times are 0, 15, 60 and 1440 minutes, and a lead already in the past is skipped. The
# event starts 150 minutes out, so the day-before reminder is already past and must NOT exist —
# a reminder due before it was created fires on the next pass, which is a notification about
# something the person just did.
REM="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_reminder WHERE event_id = '$EVENT_ID' AND user_id = '$HOST_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "the host has three reminders, not four" 3 "${REM:-x}"

REM_PAST="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_reminder
    WHERE event_id = '$EVENT_ID' AND lead_minutes = 1440" 2>/dev/null | tr -d '[:space:]')"
check "the day-before lead was skipped as already past" 0 "${REM_PAST:-x}"

# The guest's last answer was NOT_GOING, so their reminders are gone. This is the reason a decline
# is stored rather than deleted: the row is what stops them being reminded, and deleting it would
# make "no" indistinguishable from "hasn't answered" — which is the state that gets reminded.
REM_DECLINED="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_reminder WHERE event_id = '$EVENT_ID' AND user_id = '$GUEST_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "a declining guest has no reminders" 0 "${REM_DECLINED:-x}"

REM_COHOST="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_reminder WHERE event_id = '$EVENT_ID' AND user_id = '$COHOST_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "while an attending one has three" 3 "${REM_COHOST:-x}"

# ---------------------------------------------------------------- co-hosts

printf '\n\033[33mCo-hosts\033[0m\n'

code="$(request POST "/api/v1/events/$EVENT_ID/cohosts" \
  "{\"userId\":\"$OUTSIDER_ID\"}" "$HOST_TOKEN")"
check "somebody who is not attending cannot co-host" 400 "$code" "$(body)"
check "  userId/NOT_ATTENDING" NOT_ATTENDING \
  "$(json error.details.0.code <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/cohosts" \
  "{\"userId\":\"$HOST_ID\"}" "$HOST_TOKEN")"
check "the host cannot co-host their own event" 422 "$code" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/cohosts" \
  "{\"userId\":\"$COHOST_ID\"}" "$GUEST_TOKEN")"
check "a non-host cannot add a co-host" 403 "$code" "$(body)"

# 200, not 201: the response is the event, not a new addressable resource.
code="$(request POST "/api/v1/events/$EVENT_ID/cohosts" \
  "{\"userId\":\"$COHOST_ID\"}" "$HOST_TOKEN")"
check "the host adds a co-host" 200 "$code" "$(body)"
check "  the co-host is listed" yes \
  "$(python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: d = {}
print('yes' if sys.argv[1] in (d.get('cohostIds') or []) else '')" "$COHOST_ID" <<<"$(body)")"

code="$(request POST "/api/v1/events/$EVENT_ID/cohosts" \
  "{\"userId\":\"$COHOST_ID\"}" "$HOST_TOKEN")"
check "adding the same co-host again is idempotent" 200 "$code" "$(body)"

code="$(request GET "/api/v1/events/$EVENT_ID" "" "$COHOST_TOKEN")"
check "a co-host manages the event" True "$(json canManage <<<"$(body)")" "$(body)"
check "  and sees the join url" https://meet.example.test/probe \
  "$(json onlineUrl <<<"$(body)")" "$(body)"

# The asymmetry that keeps an event the host's. A co-host who could appoint co-hosts could
# dilute the host's control, and the recovery path is a support ticket.
code="$(request POST "/api/v1/events/$EVENT_ID/cohosts" \
  "{\"userId\":\"$GUEST_ID\"}" "$COHOST_TOKEN")"
check "a co-host cannot appoint another co-host" 403 "$code" "$(body)"

# ---------------------------------------------------------------- manage gates

printf '\n\033[33mWho can manage\033[0m\n'

# 403, not 404: the caller can plainly see the event, so pretending it is absent would make
# them reload rather than understand.
code="$(request PATCH "/api/v1/events/$EVENT_ID" '{"title":"Hijacked"}' "$GUEST_TOKEN")"
check "a visible event you don't manage is 403 to edit" 403 "$code" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/cancel" \
  '{"reason":"not mine to cancel"}' "$GUEST_TOKEN")"
check "and 403 to cancel" 403 "$code" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$OUTSIDER_ID\"]}" "$GUEST_TOKEN")"
check "and 403 to invite from" 403 "$code" "$(body)"

# But the roster is 404 — the one deliberate exception in this module. A 403 would tell a viewer
# there is a list of people to be seen.
code="$(request GET "/api/v1/events/$EVENT_ID/attendees" "" "$GUEST_TOKEN")"
check "yet the roster is 404, not 403" 404 "$code" "$(body)"

code="$(request GET "/api/v1/events/$EVENT_ID/attendees" "" "$HOST_TOKEN")"
check "the host reads the roster" 200 "$code" "$(body)"
check "  three answers so far" 3 "$(arr_len <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/events/$EVENT_ID/attendees?status=GOING" "" "$COHOST_TOKEN")"
check "a co-host reads the roster too" 200 "$code" "$(body)"
# Two, not three: the guest's last answer above was NOT_GOING, and a decline is stored rather than
# deleted. The unfiltered roster is three and this is two, which is the pair of numbers that shows
# the decline was kept as a row instead of removing the person.
check "  filtered to GOING: the host and the co-host" 2 "$(arr_len <<<"$(body)")" "$(body)"

# The roster pages: one per page, three pages, then the end.
code="$(request GET "/api/v1/events/$EVENT_ID/attendees?limit=1" "" "$HOST_TOKEN")"
check "the roster pages by cursor" 200 "$code" "$(body)"
ROSTER_P1="$(json items.0.userId <<<"$(body)")"
ROSTER_CUR="$(json nextCursor <<<"$(body)")"
[[ -n "$ROSTER_CUR" ]] && ok "  a one-row page of three carries a cursor" || bad "  no roster cursor"
code="$(request GET "/api/v1/events/$EVENT_ID/attendees?limit=1&cursor=$ROSTER_CUR" "" "$HOST_TOKEN")"
ROSTER_P2="$(json items.0.userId <<<"$(body)")"
[[ -n "$ROSTER_P2" && "$ROSTER_P2" != "$ROSTER_P1" ]] && ok "  page two is a different person" \
    || bad "  page two repeated page one ($ROSTER_P1 / $ROSTER_P2)"
code="$(request GET "/api/v1/events/$EVENT_ID/attendees?limit=1&cursor=$ROSTER_CUR&status=GOING" "" "$HOST_TOKEN")"
check "  a cursor cannot be reused with a different filter" 400 "$code" "$(body)"
code="$(request GET "/api/v1/events/$EVENT_ID/attendees?limit=1&cursor=$ROSTER_CUR" "" "$COHOST_TOKEN")"
check "  nor by another account" 400 "$code" "$(body)"

code="$(request GET "/api/v1/events/$EVENT_ID/attendees")"
check "the roster is 401 anonymously, not 404" 401 "$code" "$(body)"

# A co-host CAN edit and invite, even though they cannot appoint co-hosts.
code="$(request PATCH "/api/v1/events/$EVENT_ID" \
  '{"description":"Edited by the co-host."}' "$COHOST_TOKEN")"
check "a co-host edits the event" 200 "$code" "$(body)"

# ---------------------------------------------------------------- updates

printf '\n\033[33mUpdates\033[0m\n'

code="$(request PATCH "/api/v1/events/$EVENT_ID" '{"title":"Nexora Probe Meetup v2"}' "$HOST_TOKEN")"
check "the host retitles it" 200 "$code" "$(body)"
check "  the new title is returned" "Nexora Probe Meetup v2" \
  "$(json title <<<"$(body)")" "$(body)"

code="$(request PATCH "/api/v1/events/$EVENT_ID" '{"title":"   "}' "$HOST_TOKEN")"
check "a blank title is refused on update" 400 "$code" "$(body)"

# `relocate` is an explicit opt-in. Without it the venue fields in the body are ignored
# entirely, which is the behaviour that makes "clear the venue" expressible at all.
code="$(request PATCH "/api/v1/events/$EVENT_ID" \
  '{"locationName":"Ignored without relocate"}' "$HOST_TOKEN")"
check "a venue change without relocate is accepted" 200 "$code" "$(body)"
check "  and silently ignored" Somewhere "$(json locationName <<<"$(body)")" "$(body)"

code="$(request PATCH "/api/v1/events/$EVENT_ID" "$(cat <<'JSON'
{"relocate":true,"online":true,"onlineUrl":"https://meet.example.test/moved",
 "locationName":"Elsewhere","locationLat":19.07283,"locationLon":72.88261}
JSON
)" "$HOST_TOKEN")"
check "with relocate the venue moves" 200 "$code" "$(body)"
check "  the join url changed" https://meet.example.test/moved \
  "$(json onlineUrl <<<"$(body)")" "$(body)"
check "  and the new latitude is rounded too" 19.073 \
  "$(json locationLat <<<"$(body)")" "$(body)"

code="$(request PATCH "/api/v1/events/$EVENT_ID" \
  '{"relocate":true,"online":true,"onlineUrl":""}' "$HOST_TOKEN")"
check "relocating to online with no url is refused" 400 "$code" "$(body)"

# A reschedule rewrites the reminders in the same transaction, so a moved event cannot keep one
# pointing at its old time.
code="$(request PATCH "/api/v1/events/$EVENT_ID" \
  "{\"startsAt\":\"$LATER\"}" "$HOST_TOKEN")"
check "the host reschedules it" 200 "$code" "$(body)"
STALE="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_reminder r JOIN events_event e ON e.id = r.event_id
    WHERE r.event_id = '$EVENT_ID' AND r.due_at <> e.starts_at - (r.lead_minutes * interval '1 minute')" \
  2>/dev/null | tr -d '[:space:]')"
check "no reminder still points at the old time" 0 "${STALE:-x}"

# The event is now 50 hours out, so the day-before lead is in the future and gets written.
REM_AFTER="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_reminder
    WHERE event_id = '$EVENT_ID' AND lead_minutes = 1440" 2>/dev/null | tr -d '[:space:]')"
[[ "${REM_AFTER:-0}" -ge 1 ]] \
  && ok "the day-before lead exists now that it is in the future" \
  || bad "rescheduling did not revive the day-before lead (got ${REM_AFTER:-none})"

# ---------------------------------------------------------------- invitations

printf '\n\033[33mInvitations\033[0m\n'

# An invitation is gated on the INVITEE's own `privacy.events.who_can_invite`, which defaults to
# friends-of-friends. The host and the outsider have no relationship at all, so the first invite is
# refused — and refused by being SKIPPED, with a 200 and a shorter list, rather than by failing.
#
# This is the assertion that proves event-invite spam is not a free channel. It is easy to read the
# empty `invited` here as a bug; it is the control working, and the next block proves the same call
# succeeds once the invitee opens the door.
code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$OUTSIDER_ID\"]}" "$HOST_TOKEN")"
check "inviting a stranger is accepted but skipped" 200 "$code" "$(body)"
check "  nobody was invited" 0 "$(invited_len <<<"$(body)")" "$(body)"
check "  and they are reported skipped" 1 "$(json skipped <<<"$(body)")" "$(body)"
NOROW="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_invite WHERE event_id = '$EVENT_ID' AND invitee_id = '$OUTSIDER_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "  and no invite row was written" 0 "${NOROW:-x}"

# The invitee opens it up. Their setting, not the host's — the question is "who may reach me", and
# only the person being reached gets to answer it.
code="$(request PATCH /api/v1/privacy/settings \
  '{"changes":{"privacy.events.who_can_invite":"EVERYONE"}}' "$OUTSIDER_TOKEN")"
check "the outsider opens event invitations to everyone" 200 "$code" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$OUTSIDER_ID\"]}" "$HOST_TOKEN")"
check "now the same invite lands" 200 "$code" "$(body)"
check "  one invited" 1 "$(invited_len <<<"$(body)")" "$(body)"
check "  none skipped" 0 "$(json skipped <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$OUTSIDER_ID\"]}" "$HOST_TOKEN")"
check "inviting them again is idempotent" 200 "$code" "$(body)"
check "  and reports them skipped" 1 "$(json skipped <<<"$(body)")" "$(body)"
DUPES="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_invite WHERE event_id = '$EVENT_ID' AND invitee_id = '$OUTSIDER_ID'" \
  2>/dev/null | tr -d '[:space:]')"
check "  with no duplicate row" 1 "${DUPES:-x}"

# A friend is admitted by the default, with no setting change. Both halves matter: a default that
# refused friends too would make the feature unusable rather than safe.
code="$(request POST "/api/v1/graph/friend-requests/$GUEST_ID" '' "$HOST_TOKEN")"
check "the host sends the guest a friend request" 201 "$code" "$(body)"
REQ_ID="$(json requestId <<<"$(body)")"
code="$(request POST "/api/v1/graph/friend-requests/$REQ_ID/accept" '' "$GUEST_TOKEN")"
check "the guest accepts" 204 "$code" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$GUEST_ID\"]}" "$HOST_TOKEN")"
check "a friend is invitable under the default setting" 200 "$code" "$(body)"
check "  one invited, no setting change needed" 1 "$(invited_len <<<"$(body)")" "$(body)"

# The inviter is skipped rather than invited. Inviting yourself is not an error worth failing a
# batch of twenty over.
code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$HOST_ID\"]}" "$HOST_TOKEN")"
check "the host cannot invite themselves" 200 "$code" "$(body)"
check "  they are skipped, not invited" 1 "$(json skipped <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/invites" '{"inviteeIds":[]}' "$HOST_TOKEN")"
check "an empty invitee list is refused by validation" 400 "$code" "$(body)"

code="$(request GET /api/v1/events/invitations "" "$OUTSIDER_TOKEN")"
check "the invitee sees the invitation" 200 "$code" "$(body)"
check "  and the event is in it" yes "$(has_id "$EVENT_ID" <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/events/$EVENT_ID" "" "$OUTSIDER_TOKEN")"
check "viewerInvited is true for them" True "$(json viewerInvited <<<"$(body)")" "$(body)"

# A co-host CAN reach the invite route, unlike appointing co-hosts and unlike a plain viewer, who
# got a 403 above. The invitee is already invited so the receipt is a skip — the status is the
# assertion here, not the outcome.
code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$OUTSIDER_ID\"]}" "$COHOST_TOKEN")"
check "a co-host can reach the invite route" 200 "$code" "$(body)"

# ---------------------------------------------------------------- private events

printf '\n\033[33mA PRIVATE event is invisible\033[0m\n'

code="$(request POST /api/v1/events "$(cat <<JSON
{"title":"Nexora Probe Private","visibility":"PRIVATE","startsAt":"$SOON",
 "online":true,"onlineUrl":"https://meet.example.test/private"}
JSON
)" "$HOST_TOKEN")"
check "the host creates a PRIVATE event" 201 "$code" "$(body)"
PRIVATE_ID="$(json id <<<"$(body)")"
[[ -n "$PRIVATE_ID" ]] || { echo "no private event id"; exit 1; }

# 404 rather than 403 throughout. The existence of the event is the thing being withheld, and a
# 403 would confirm it to anybody who guessed an id.
code="$(request GET "/api/v1/events/$PRIVATE_ID" "" "$GUEST_TOKEN")"
check "an uninvited account gets 404" 404 "$code" "$(body)"
check "  EVENT_NOT_FOUND" EVENT_NOT_FOUND "$(json error.code <<<"$(body)")" "$(body)"

code="$(request GET "/api/v1/events/$PRIVATE_ID")"
check "an anonymous reader gets the same 404" 404 "$code" "$(body)"

RANDOM_ID="$(python3 -c 'import uuid;print(uuid.uuid4())')"
code="$(request GET "/api/v1/events/$RANDOM_ID" "" "$GUEST_TOKEN")"
check "an id that was never issued is indistinguishable" 404 "$code" "$(body)"

code="$(request POST "/api/v1/events/$PRIVATE_ID/rsvp" '{"status":"GOING"}' "$GUEST_TOKEN")"
check "an uninvited account cannot RSVP either" 404 "$code" "$(body)"

code="$(request GET /api/v1/events "" "$GUEST_TOKEN")"
check "discovery lists events" 200 "$code" "$(body)"
check "  and a PRIVATE event is not in it" "" "$(discovery_has "$PRIVATE_ID" "$GUEST_TOKEN")"
check "  while the public one is" yes "$(discovery_has "$EVENT_ID" "$GUEST_TOKEN")"

code="$(request GET /api/v1/events)"
check "discovery works anonymously" 200 "$code" "$(body)"
check "  and still withholds the PRIVATE event" "" "$(discovery_has "$PRIVATE_ID")"

# An invitation is the audience for a PRIVATE event, so it is also the read grant.
code="$(request POST "/api/v1/events/$PRIVATE_ID/invites" \
  "{\"inviteeIds\":[\"$GUEST_ID\"]}" "$HOST_TOKEN")"
check "the host invites the guest to it" 200 "$code" "$(body)"

code="$(request GET "/api/v1/events/$PRIVATE_ID" "" "$GUEST_TOKEN")"
check "now the guest can read it" 200 "$code" "$(body)"
check "  but the join url is still withheld until they say GOING" "" \
  "$(json onlineUrl <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$PRIVATE_ID/rsvp" '{"status":"GOING"}' "$GUEST_TOKEN")"
check "and they can RSVP" 200 "$code" "$(body)"
check "  which discloses the join url" https://meet.example.test/private \
  "$(json onlineUrl <<<"$(body)")" "$(body)"

# Still not discoverable, even to somebody invited: a PRIVATE event is not a public listing.
code="$(request GET /api/v1/events "" "$GUEST_TOKEN")"
check "an invited PRIVATE event is still not in discovery" "" \
  "$(discovery_has "$PRIVATE_ID" "$GUEST_TOKEN")"

code="$(request GET /api/v1/events/mine "" "$GUEST_TOKEN")"
check "but it is in their own list" yes "$(has_id "$PRIVATE_ID" <<<"$(body)")" "$(body)"

# ---------------------------------------------------------------- followers-only

printf '\n\033[33mA FOLLOWERS event follows the graph\033[0m\n'

code="$(request POST /api/v1/events \
  "{\"title\":\"Nexora Probe Followers\",\"visibility\":\"FOLLOWERS\",\"startsAt\":\"$SOON\"}" \
  "$HOST_TOKEN")"
check "the host creates a FOLLOWERS event" 201 "$code" "$(body)"
FOLLOWERS_ID="$(json id <<<"$(body)")"

code="$(request GET "/api/v1/events/$FOLLOWERS_ID" "" "$OUTSIDER_TOKEN")"
check "a non-follower gets 404" 404 "$code" "$(body)"

code="$(request GET "/api/v1/events/$FOLLOWERS_ID")"
check "and an anonymous reader gets 404" 404 "$code" "$(body)"

code="$(request POST "/api/v1/graph/follows/$HOST_ID" '' "$OUTSIDER_TOKEN")"
check "the outsider follows the host" 200 "$code" "$(body)"

code="$(request GET "/api/v1/events/$FOLLOWERS_ID" "" "$OUTSIDER_TOKEN")"
check "now they can read the event" 200 "$code" "$(body)"

# The graph is the audience, so withdrawing from it withdraws the read.
code="$(request DELETE "/api/v1/graph/follows/$HOST_ID" '' "$OUTSIDER_TOKEN")"
check "they unfollow" 204 "$code" "$(body)"

code="$(request GET "/api/v1/events/$FOLLOWERS_ID" "" "$OUTSIDER_TOKEN")"
check "and the event is 404 again" 404 "$code" "$(body)"

# ---------------------------------------------------------------- cancellation

printf '\n\033[33mCancellation\033[0m\n'

code="$(request POST "/api/v1/events/$EVENT_ID/cancel" '{"reason":""}' "$HOST_TOKEN")"
check "cancelling with no reason is refused" 400 "$code" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/cancel" \
  '{"reason":"The venue fell through."}' "$HOST_TOKEN")"
check "the host cancels it" 200 "$code" "$(body)"
check "  the state is CANCELLED" CANCELLED "$(json state <<<"$(body)")" "$(body)"
check "  and the reason is kept" "The venue fell through." \
  "$(json cancelReason <<<"$(body)")" "$(body)"

# Not a delete. The people who said they were going need to find out, and an event that vanishes
# tells them nothing.
code="$(request GET "/api/v1/events/$EVENT_ID" "" "$GUEST_TOKEN")"
check "a cancelled event is still readable" 200 "$code" "$(body)"
check "  with its reason" "The venue fell through." \
  "$(json cancelReason <<<"$(body)")" "$(body)"

code="$(request PATCH "/api/v1/events/$EVENT_ID" '{"title":"Un-cancel"}' "$HOST_TOKEN")"
check "a cancelled event cannot be edited" 400 "$code" "$(body)"
check "  state/CANCELLED" CANCELLED "$(json error.details.0.code <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/rsvp" '{"status":"GOING"}' "$OUTSIDER_TOKEN")"
check "and cannot be RSVPed to" 400 "$code" "$(body)"
check "  state/CLOSED" CLOSED "$(json error.details.0.code <<<"$(body)")" "$(body)"

code="$(request POST "/api/v1/events/$EVENT_ID/invites" \
  "{\"inviteeIds\":[\"$OUTSIDER_ID\"]}" "$HOST_TOKEN")"
check "nor invited to" 400 "$code" "$(body)"

# The worst notification in the product is a reminder for a cancelled event.
UNSENT="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM events_reminder WHERE event_id = '$EVENT_ID' AND sent_at IS NULL" \
  2>/dev/null | tr -d '[:space:]')"
check "unsent reminders were dropped" 0 "${UNSENT:-x}"

code="$(request POST "/api/v1/events/$EVENT_ID/cancel" \
  '{"reason":"again"}' "$HOST_TOKEN")"
check "cancelling twice is idempotent" 200 "$code" "$(body)"
check "  and keeps the first reason" "The venue fell through." \
  "$(json cancelReason <<<"$(body)")" "$(body)"

code="$(request GET /api/v1/events "" "$GUEST_TOKEN")"
check "a cancelled event leaves discovery" "" "$(discovery_has "$EVENT_ID" "$GUEST_TOKEN")"

# There is deliberately no delete route for an event with attendees.
code="$(request DELETE "/api/v1/events/$EVENT_ID" '' "$HOST_TOKEN")"
[[ "$code" == "404" || "$code" == "405" ]] \
  && ok "there is no delete route for an event                       $code" \
  || bad "DELETE /events/{id} answered $code — an event with attendees must not be deletable"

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
