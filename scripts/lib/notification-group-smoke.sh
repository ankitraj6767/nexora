#!/usr/bin/env bash
# Explicit expected group-detail mode; positive assertions are confined to the
# dedicated disposable CI fixture. Never infer a positive expectation from a response.
nexora_notification_group_mode() {
  local mode="${NEXORA_NOTIFICATION_GROUP_LEDGER_ENABLED:-false}"
  case "$mode" in
    false) printf '%s\n' false ;;
    true)
      if [[ "${GITHUB_ACTIONS:-}" != true || "${CI:-}" != true ||
            "${GITHUB_JOB:-}" != notification-group-ledger-positive ||
            "${BASE:-}" != http://localhost:8080 ||
            "${SPRING_DATASOURCE_URL:-}" != jdbc:postgresql://localhost:5432/nexora ||
            "${SPRING_DATASOURCE_USERNAME:-}" != nexora ||
            "${SPRING_DATASOURCE_PASSWORD:-}" != nexora_ci_only ||
            "${NEXORA_PG_HOST:-}" != localhost || "${NEXORA_PG_PORT:-}" != 5432 ||
            "${NEXORA_PG_DB:-}" != nexora || "${NEXORA_PG_USER:-}" != nexora ||
            "${NEXORA_PG_PASSWORD:-}" != nexora_ci_only ||
            "${NEXORA_PG_MODE:-}" != direct ||
            "${NEXORA_REDIS_HOST:-}" != localhost || "${NEXORA_REDIS_PORT:-}" != 6379 ||
            ! "${NEXORA_PG_CONTAINER:-}" =~ ^[a-f0-9]{64}$ ||
            ! "${NEXORA_REDIS_CONTAINER:-}" =~ ^[a-f0-9]{64}$ ||
            "${NEXORA_PG_CONTAINER:-}" == "${NEXORA_REDIS_CONTAINER:-}" ]]; then
        echo 'positive group assertions require the isolated CI fixture' >&2
        return 1
      fi
      printf '%s\n' true
      ;;
    *) echo 'invalid expected notification group mode' >&2; return 1 ;;
  esac
}

# Reuse the native HTTP/check/body/json helpers from the notification smoke.
# The unproven default-off group must remain unavailable, not fabricate a count.
nexora_check_notification_group_owner() {
  local mode="$1" group="$2" token="$3" target="$4" expected="$5" label="$6"
  shift 6
  local code count actors
  code="$(request GET "/api/v1/notifications/groups/$group" "" "$token")"
  if [[ "$mode" == true ]]; then
    check "$label (owner detail)" 200 "$code" "$(body)"
    count="$(json actorCount <<<"$(body)")"
    check "$label (actorCount)" "$expected" "$count" "$(body)"
    actors="$(python3 -c '
import json,sys
try:
    value=json.load(sys.stdin)
    ids=value["recentActorIds"]
    ok=(value.get("id")==sys.argv[1] and value.get("targetId")==sys.argv[2]
        and value.get("category")=="REACTION" and value.get("targetType")=="POST"
        and type(value.get("actorCount")) is int and value["actorCount"]==int(sys.argv[3])
        and type(ids) is list and all(type(x) is str for x in ids)
        and sorted(ids)==sorted(sys.argv[4:]))
except (ValueError, TypeError, AttributeError, KeyError):
    ok=False
print("yes" if ok else "no")
' "$group" "$target" "$expected" "$@" <<<"$(body)")"
    check "$label (exact current contributors)" yes "$actors" "$(body)"
  else
    check "$label (unproven owner detail)" 404 "$code" "$(body)"
    check "$label (no actor count claim)" "" "$(json actorCount <<<"$(body)")" "$(body)"
  fi
}
