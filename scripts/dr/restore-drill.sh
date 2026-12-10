#!/usr/bin/env bash
# RDS restore drill: restore the newest recovery point into a throwaway instance, prove it holds data,
# measure what a real restore would have lost and how long it took, then delete it.
#
# docs/operations/DISASTER_RECOVERY.md §4 is the procedure this automates, and the numbers it prints
# are the ones that replace the estimates in §1 of that document.
#
# DRY-RUN BY DEFAULT. Without --execute it creates, modifies and deletes nothing: it resolves what it
# can with read-only calls (describe-db-instances, describe-db-snapshots) when credentials are present
# and prints every mutating command it would run.
#
# Usage
#   scripts/dr/restore-drill.sh --source-instance nexora-staging-postgres \
#       --db-secret-arn arn:aws:secretsmanager:...:secret:nexora-staging/database-XXXX [options]
#
#   --source-instance ID   RDS instance to restore from (terraform output database_identifier). Required.
#   --mode snapshot|pitr   snapshot (default): the newest automated snapshot.
#                          pitr: point-in-time to the latest restorable time (or --restore-time).
#   --restore-time ISO     PITR target, e.g. 2026-08-27T09:10:00Z. Implies --mode pitr.
#   --db-secret-arn ARN    Secret holding the master username/password (the data module's database
#                          secret). A restore keeps the source's master credentials. Without it, set
#                          PGUSER and PGPASSWORD in the environment, or pass --skip-sql.
#   --security-group ID    Security group for the drill instance. Default: the source's own groups,
#                          which admit PostgreSQL from the ECS task tier only — so the SQL checks must
#                          run from inside the VPC (see "Where to run it" below), or pass a group that
#                          admits the host this runs on.
#   --instance-class C     Default: the source's class. A smaller class is cheaper and slower to
#                          restore, which makes the measured RTO pessimistic rather than flattering.
#   --tables "a b c"       Tables to count. Default: flyway_schema_history identity_user posts_post
#                          security_audit_event.
#   --allow-empty          Do not fail on a table with zero rows (a fresh staging database).
#   --skip-sql             Restore and measure only; no psql.
#   --keep                 Leave the drill instance running (it is still tagged for cleanup).
#   --timeout MINUTES      Give up after 1–1440 decimal minutes (default 120).
#   --report FILE          Also write the result as JSON (for docs/operations/load-results-style records).
#   --execute              Actually do it.
#
# Where to run it
#   The restored instance lives in the isolated subnets with no internet route, by design (modules/network).
#   psql therefore has to run from something inside the VPC: an SSM session on a host in the private
#   subnets with the tasks security group, or AWS CloudShell in VPC mode on those subnets. The AWS API
#   calls work from anywhere with credentials.
#
# Exit status: 0 drill passed, 1 drill failed (restore, wait, or a check), 2 usage error.
set -euo pipefail

die() { echo "restore-drill: $*" >&2; exit 2; }
fail() { echo "restore-drill: FAILED: $*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

SOURCE=""
MODE="snapshot"
RESTORE_TIME=""
SECRET_ARN=""
SECURITY_GROUP=""
INSTANCE_CLASS=""
TABLES="flyway_schema_history identity_user posts_post security_audit_event"
ALLOW_EMPTY=0
SKIP_SQL=0
KEEP=0
TIMEOUT_MIN=120
REPORT=""
EXECUTE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --source-instance) SOURCE="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    --restore-time) RESTORE_TIME="${2:-}"; MODE="pitr"; shift 2 ;;
    --db-secret-arn) SECRET_ARN="${2:-}"; shift 2 ;;
    --security-group) SECURITY_GROUP="${2:-}"; shift 2 ;;
    --instance-class) INSTANCE_CLASS="${2:-}"; shift 2 ;;
    --tables) TABLES="${2:-}"; shift 2 ;;
    --allow-empty) ALLOW_EMPTY=1; shift ;;
    --skip-sql) SKIP_SQL=1; shift ;;
    --keep) KEEP=1; shift ;;
    --timeout)
      [[ $# -ge 2 ]] || die "--timeout must be followed by minutes"
      TIMEOUT_MIN="$2"; shift 2 ;;
    --report) REPORT="${2:-}"; shift 2 ;;
    --execute) EXECUTE=1; shift ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 0 ;;
    *) die "unknown argument: $1 (see --help)" ;;
  esac
done

[[ -n "$SOURCE" ]] || die "--source-instance is required"
valid_instance_id() {
  local LC_ALL=C
  [[ "$1" =~ ^[A-Za-z][A-Za-z0-9-]{0,62}$ && "$1" != *--* && "$1" != *- ]]
}
valid_instance_id "$SOURCE" || die "--source-instance must be a valid RDS instance identifier"
[[ "$MODE" == "snapshot" || "$MODE" == "pitr" ]] || die "--mode must be snapshot or pitr"
[[ "$TIMEOUT_MIN" =~ ^[0-9]{1,4}$ ]] || die "--timeout must be 1 to 1440 decimal minutes"
# Normalize before any cloud call. Bash otherwise treats a leading zero as octal in the wait calculation.
TIMEOUT_MIN=$((10#$TIMEOUT_MIN))
(( TIMEOUT_MIN >= 1 && TIMEOUT_MIN <= 1440 )) || die "--timeout must be 1 to 1440 decimal minutes"
for t in $TABLES; do
  # Interpolated into SQL below, so only plain identifiers are accepted.
  [[ "$t" =~ ^[a-z_][a-z0-9_]*$ ]] || die "not a plain table name: $t"
done

command -v aws > /dev/null || die "aws CLI not found"
command -v jq > /dev/null || die "jq not found"
command -v python3 > /dev/null || die "python3 not found"
if [[ $EXECUTE -eq 1 && $SKIP_SQL -eq 0 ]]; then
  command -v psql > /dev/null || die "psql not found (install postgresql-client, or pass --skip-sql)"
fi

# Mutating calls go through this. In dry-run it prints the command, shell-quoted, and runs nothing;
# executed, its JSON response is discarded (everything needed is re-read with describe calls).
mutate() {
  if [[ $EXECUTE -eq 1 ]]; then
    "$@" > /dev/null
  else
    printf 'DRY-RUN:'
    printf ' %q' "$@"
    printf '\n'
  fi
}

to_epoch() {
  # GNU date and BSD date disagree; python3 is on every runner and laptop this is run from.
  python3 -c 'import sys, datetime; print(int(datetime.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00")).timestamp()))' "$1"
}

HAVE_CREDS=0
if aws sts get-caller-identity > /dev/null 2>&1; then
  HAVE_CREDS=1
elif [[ $EXECUTE -eq 1 ]]; then
  die "no AWS credentials"
else
  log "no AWS credentials: dry-run shows the plan with placeholders"
fi

# Keep the drill suffix within RDS's 63-character limit even for a long source.
# A per-run nonce separates independent drills begun in the same minute.
DRILL_PREFIX="${SOURCE:0:31}"
DRILL_PREFIX="${DRILL_PREFIX%-}"
NONCE="$(python3 -c 'import secrets; print(secrets.token_hex(6))')"
DRILL_ID="${DRILL_PREFIX}-drill-$(date -u +%Y%m%d%H%M)-${NONCE}"
valid_instance_id "$DRILL_ID" || die "invalid generated restore target"
if (shopt -s nocasematch; [[ "$DRILL_ID" == "$SOURCE" ]]); then
  die "restore target must differ from the source"
fi
STARTED_EPOCH="$(date -u +%s)"
STARTED_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

log "drill ${DRILL_ID}: ${MODE} restore of ${SOURCE} ($([[ $EXECUTE -eq 1 ]] && echo EXECUTE || echo dry-run))"

# ---------------------------------------------------------------------------- 1. resolve the source
SUBNET_GROUP="<source-subnet-group>"
PARAM_GROUP="<source-parameter-group>"
SGS="<source-security-groups>"
CLASS="${INSTANCE_CLASS:-<source-class>}"
DB_NAME="nexora"
RESTORE_POINT_ISO=""
OBSERVED_LATEST_RESTORABLE=""

if [[ $HAVE_CREDS -eq 1 ]]; then
  src="$(aws rds describe-db-instances --db-instance-identifier "$SOURCE" --output json)" \
    || fail "cannot describe ${SOURCE}"
  SUBNET_GROUP="$(jq -r '.DBInstances[0].DBSubnetGroup.DBSubnetGroupName' <<< "$src")"
  PARAM_GROUP="$(jq -r '.DBInstances[0].DBParameterGroups[0].DBParameterGroupName' <<< "$src")"
  SGS="$(jq -r '[.DBInstances[0].VpcSecurityGroups[].VpcSecurityGroupId] | join(" ")' <<< "$src")"
  CLASS="${INSTANCE_CLASS:-$(jq -r '.DBInstances[0].DBInstanceClass' <<< "$src")}"
  DB_NAME="$(jq -r '.DBInstances[0].DBName // "nexora"' <<< "$src")"
  LATEST_RESTORABLE="$(jq -r '.DBInstances[0].LatestRestorableTime // empty' <<< "$src")"
fi
[[ -n "$SECURITY_GROUP" ]] && SGS="$SECURITY_GROUP"

# ---------------------------------------------------------------------------- 2. choose the recovery point
if [[ "$MODE" == "snapshot" ]]; then
  SNAPSHOT="<latest-automated-snapshot>"
  if [[ $HAVE_CREDS -eq 1 ]]; then
    # shellcheck disable=SC2016 # the backticks are JMESPath literals, not shell.
    snap="$(aws rds describe-db-snapshots --db-instance-identifier "$SOURCE" --snapshot-type automated \
      --query 'reverse(sort_by(DBSnapshots[?Status==`available`], &SnapshotCreateTime))[0]' --output json)"
    [[ "$snap" != "null" ]] || fail "${SOURCE} has no available automated snapshot"
    SNAPSHOT="$(jq -r '.DBSnapshotIdentifier' <<< "$snap")"
    RESTORE_POINT_ISO="$(jq -r '.SnapshotCreateTime' <<< "$snap")"
  fi
  log "recovery point: snapshot ${SNAPSHOT} (${RESTORE_POINT_ISO:-unknown time})"
  restore_cmd=(aws rds restore-db-instance-from-db-snapshot
    --db-snapshot-identifier "$SNAPSHOT" --db-instance-identifier "$DRILL_ID")
else
  if [[ -n "$RESTORE_TIME" ]]; then
    RESTORE_POINT_ISO="$RESTORE_TIME"
    restore_cmd=(aws rds restore-db-instance-to-point-in-time
      --source-db-instance-identifier "$SOURCE" --target-db-instance-identifier "$DRILL_ID" --restore-time "$RESTORE_TIME")
  else
    # RDS selects the actual point at execution; our earlier observation is not that result.
    OBSERVED_LATEST_RESTORABLE="${LATEST_RESTORABLE:-}"
    restore_cmd=(aws rds restore-db-instance-to-point-in-time
      --source-db-instance-identifier "$SOURCE" --target-db-instance-identifier "$DRILL_ID" --use-latest-restorable-time)
    if [[ -n "$OBSERVED_LATEST_RESTORABLE" ]]; then
      log "latest restorable time observed before restore: ${OBSERVED_LATEST_RESTORABLE}"
    fi
  fi
  log "recovery point: PITR to ${RESTORE_POINT_ISO:-latest restorable time}"
fi

# shellcheck disable=SC2206 # SGS is a space-separated list of ids by construction.
sg_args=($SGS)
# shellcheck disable=SC2054 # the commas are inside --tags values (Key=…,Value=…), not separators.
restore_cmd+=(
  --db-instance-class "$CLASS"
  --db-subnet-group-name "$SUBNET_GROUP"
  --db-parameter-group-name "$PARAM_GROUP"
  --vpc-security-group-ids "${sg_args[@]}"
  --no-publicly-accessible
  --no-multi-az
  --no-deletion-protection
  --tags Key=Purpose,Value=restore-drill "Key=DrillSource,Value=${SOURCE}" "Key=DrillStarted,Value=${STARTED_ISO}"
)

# ---------------------------------------------------------------------------- cleanup, armed before the restore
cleanup_drill() {
  [[ $EXECUTE -eq 1 && ${RESTORE_STARTED:-0} -eq 1 ]] || return 0
  # Consume the cleanup attempt before calling AWS, so an uncertain result is not retried.
  RESTORE_STARTED=0
  if [[ $KEEP -eq 1 ]]; then
    log "--keep: leaving ${DRILL_ID} running. Delete it with:"
    log "  aws rds delete-db-instance --db-instance-identifier ${DRILL_ID} --skip-final-snapshot --delete-automated-backups"
    return 0
  fi

  log "requesting deletion of ${DRILL_ID}"
  # Do not make another copy of the drill data by taking a final snapshot.
  if ! aws rds delete-db-instance --db-instance-identifier "$DRILL_ID" \
    --skip-final-snapshot --delete-automated-backups > /dev/null; then
    echo "restore-drill: deletion of ${DRILL_ID} was not confirmed; check its status in RDS" >&2
    return 1
  fi
  log "RDS accepted the deletion request; deletion itself may be pending"
}
on_exit() {
  local rc=$?
  trap - EXIT
  cleanup_drill || { [[ $rc -ne 0 ]] || rc=1; }
  exit "$rc"
}
trap on_exit EXIT

# ---------------------------------------------------------------------------- 3. restore and wait
RESTORE_STARTED=0
log "restoring into ${DRILL_ID} (${CLASS})"
RESTORE_START_EPOCH="$(date -u +%s)"
mutate "${restore_cmd[@]}"
[[ $EXECUTE -eq 1 ]] && RESTORE_STARTED=1
RESTORE_ACCEPTED_EPOCH="$(date -u +%s)"

ADDRESS="<drill-endpoint>"
PORT=5432
if [[ $EXECUTE -eq 1 ]]; then
  deadline=$((RESTORE_START_EPOCH + TIMEOUT_MIN * 60))
  while :; do
    status="$(aws rds describe-db-instances --db-instance-identifier "$DRILL_ID" \
      --query 'DBInstances[0].DBInstanceStatus' --output text 2> /dev/null || echo pending)"
    if [[ "$status" == "available" ]]; then
      AVAILABLE_EPOCH="$(date -u +%s)"
      break
    fi
    [[ "$status" == "failed" || "$status" == "incompatible-restore" || "$status" == "incompatible-parameters" ]] \
      && fail "${DRILL_ID} entered status ${status}"
    (( $(date -u +%s) < deadline )) || fail "${DRILL_ID} not available after ${TIMEOUT_MIN} minutes (last status: ${status})"
    log "  ${DRILL_ID}: ${status}"
    sleep 30
  done
  endpoint="$(aws rds describe-db-instances --db-instance-identifier "$DRILL_ID" \
    --query 'DBInstances[0].Endpoint' --output json)"
  ADDRESS="$(jq -r '.Address' <<< "$endpoint")"
  PORT="$(jq -r '.Port' <<< "$endpoint")"
else
  log "DRY-RUN: would poll describe-db-instances until ${DRILL_ID} is available (timeout ${TIMEOUT_MIN} min)"
fi
RESTORE_SECONDS=""
if [[ $EXECUTE -eq 1 ]]; then
  RESTORE_SECONDS=$((AVAILABLE_EPOCH - RESTORE_START_EPOCH))
  log "available at ${ADDRESS}:${PORT} after ${RESTORE_SECONDS}s"
fi

# ---------------------------------------------------------------------------- 4. row counts
# JSON object of table → count, built with jq. Not an associative array: macOS still ships bash 3.2.
COUNTS_JSON="{}"
if [[ $SKIP_SQL -eq 1 ]]; then
  log "--skip-sql: no row-count checks"
elif [[ $EXECUTE -eq 0 ]]; then
  for t in $TABLES; do
    log "DRY-RUN: would run: SELECT count(*) FROM ${t}"
  done
else
  if [[ -n "$SECRET_ARN" ]]; then
    creds="$(aws secretsmanager get-secret-value --secret-id "$SECRET_ARN" --query SecretString --output text)"
    PGUSER="$(jq -r '.username' <<< "$creds")"
    PGPASSWORD="$(jq -r '.password' <<< "$creds")"
    unset creds
  fi
  [[ -n "${PGUSER:-}" && -n "${PGPASSWORD:-}" ]] || fail "no database credentials: pass --db-secret-arn or set PGUSER/PGPASSWORD"
  export PGUSER PGPASSWORD
  # The parameter group forces TLS (rds.force_ssl), so the drill connects the way the application does.
  conn="host=${ADDRESS} port=${PORT} dbname=${DB_NAME} sslmode=require connect_timeout=10"

  SQL_STARTED_EPOCH="$(date -u +%s)"
  bad=0
  for t in $TABLES; do
    if ! n="$(psql "$conn" -XAtq -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM ${t}" 2>&1)"; then
      echo "  ✗ ${t}: query failed: ${n}" >&2
      bad=1
      continue
    fi
    COUNTS_JSON="$(jq --arg t "$t" --argjson n "$n" '. + {($t): $n}' <<< "$COUNTS_JSON")"
    if [[ "$n" -eq 0 && $ALLOW_EMPTY -eq 0 ]]; then
      echo "  ✗ ${t}: 0 rows" >&2
      bad=1
    else
      echo "  ✓ ${t}: ${n} rows"
    fi
  done
  flyway_head="$(psql "$conn" -XAtq -c "SELECT max(version) FROM flyway_schema_history WHERE success" 2> /dev/null || true)"
  log "flyway head in the restore: V${flyway_head:-?}"
  unset PGPASSWORD
  [[ $bad -eq 0 ]] || fail "row-count checks failed"
  SQL_FINISHED_EPOCH="$(date -u +%s)"
fi

# ---------------------------------------------------------------------------- 5. report
cleanup_drill || fail "no completed drill report: deletion was not confirmed"

POINT_AGE_SECONDS=""
if [[ $EXECUTE -eq 1 && -n "$RESTORE_POINT_ISO" ]]; then
  POINT_AGE_SECONDS=$((STARTED_EPOCH - $(to_epoch "$RESTORE_POINT_ISO")))
fi
RESTORE_REQUEST_SECONDS=""
DATABASE_READY_SECONDS=""
DATABASE_CHECK_SECONDS=""
if [[ $EXECUTE -eq 1 ]]; then
  RESTORE_REQUEST_SECONDS=$((RESTORE_ACCEPTED_EPOCH - RESTORE_START_EPOCH))
  DATABASE_READY_SECONDS="$RESTORE_SECONDS"
  [[ $SKIP_SQL -eq 1 ]] || DATABASE_CHECK_SECONDS=$((SQL_FINISHED_EPOCH - SQL_STARTED_EPOCH))
fi

echo
echo "Restore drill ${DRILL_ID}"
echo "  mode            ${MODE}"
echo "  source          ${SOURCE}"
echo "  recovery point  ${RESTORE_POINT_ISO:-unknown}"
if [[ -n "$POINT_AGE_SECONDS" ]]; then
  printf '  selected point age %dm %02ds (timestamp only; not verified data loss)\n'     $((POINT_AGE_SECONDS / 60)) $((POINT_AGE_SECONDS % 60))
fi
if [[ $EXECUTE -eq 0 ]]; then
  echo "  achieved RPO    not measured (dry run)"
elif [[ "$MODE" == "pitr" && -z "$RESTORE_TIME" ]]; then
  echo "  achieved RPO    unknown (RDS chooses the actual recovery time)"
else
  echo "  achieved RPO    unknown (recovered transactions were not independently verified)"
fi
if [[ -n "$DATABASE_READY_SECONDS" ]]; then
  printf '  database ready  %dm %02ds (submission to available; not app recovery)\n'     $((DATABASE_READY_SECONDS / 60)) $((DATABASE_READY_SECONDS % 60))
fi
echo "  executed        $([[ $EXECUTE -eq 1 ]] && echo yes || echo 'no (dry-run; pass --execute)')"

if [[ -n "$REPORT" ]]; then
  jq -n \
    --arg drill "$DRILL_ID" --arg mode "$MODE" --arg source "$SOURCE" --arg started "$STARTED_ISO" \
    --arg point "$RESTORE_POINT_ISO" --arg observedLatest "$OBSERVED_LATEST_RESTORABLE" \
    --arg age "$POINT_AGE_SECONDS" --arg request "$RESTORE_REQUEST_SECONDS" --arg restore "$DATABASE_READY_SECONDS" \
    --arg check "$DATABASE_CHECK_SECONDS" \
    --argjson executed "$([[ $EXECUTE -eq 1 ]] && echo true || echo false)" --argjson counts "$COUNTS_JSON" \
    'def seconds: if . == "" then null else tonumber end;
    {drill: $drill, mode: $mode, source: $source, started: $started, recoveryPoint: $point,
      observedLatestRestorableTime: ($observedLatest | if . == "" then null else . end),
      selectedPointAgeSeconds: ($age | seconds), achievedRpoSeconds: null,
      restoreRequestSeconds: ($request | seconds), restoreSeconds: ($restore | seconds),
      databaseChecksSeconds: ($check | seconds), executed: $executed, rowCounts: $counts}' > "$REPORT"
  log "report written to ${REPORT}"
fi
