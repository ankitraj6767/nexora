#!/usr/bin/env bash
# Asserts the structural invariants of the Nexora schema against a live database.
#
# What happened to scripts/apply-migrations.sh
# --------------------------------------------
# It applied the migration files with psql and kept its own history table. Once
# Flyway runs at application boot, that is a second migration path with different
# checksums: a database built by the script is one Flyway then refuses to validate,
# and the two drift in ways nobody notices until a deploy. Flyway is now the only
# thing that applies migrations. This script only *checks* the result, so there is
# one writer and one verifier rather than two writers.
#
# Checked here:
#   1. Every migration in database/migrations/ was applied and succeeded.
#   2. No foreign key crosses a module prefix (MODULE_BOUNDARIES.md rule 3).
#   3. Every table carries a known module prefix.
#   4. security_audit_event is append-only: no UPDATE or DELETE grant.
#
# Usage:
#   scripts/verify-schema.sh                     # against the nexora-postgres container
#   NEXORA_PG_CONTAINER=other scripts/verify-schema.sh
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${NEXORA_PG_CONTAINER:-nexora-postgres}"
DB="${NEXORA_PG_DB:-nexora}"
DB_USER="${NEXORA_PG_USER:-nexora}"
MIGRATIONS_DIR="$REPO_ROOT/database/migrations"

RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RESET=$'\033[0m'
failures=0

q() {
  docker exec -i "$CONTAINER" psql -tAq -U "$DB_USER" -d "$DB" -c "$1" 2>/dev/null | tr -d '\r'
}

expect_zero() {
  local label="$1" sql="$2" detail_sql="${3:-}"
  local value
  value="$(q "$sql")"
  if [[ "$value" == "0" ]]; then
    printf '%s✓%s %s\n' "$GREEN" "$RESET" "$label"
  else
    printf '%s✗%s %s (found %s)\n' "$RED" "$RESET" "$label" "${value:-?}"
    failures=$((failures + 1))
    if [[ -n "$detail_sql" ]]; then
      docker exec -i "$CONTAINER" psql -U "$DB_USER" -d "$DB" -c "$detail_sql" 2>/dev/null | sed 's/^/    /'
    fi
  fi
}

if ! docker exec "$CONTAINER" pg_isready -U "$DB_USER" -d "$DB" >/dev/null 2>&1; then
  printf '%s✗%s cannot reach database %s in container %s\n' "$RED" "$RESET" "$DB" "$CONTAINER"
  printf '  start the stack with: scripts/dev-up.sh\n'
  exit 1
fi

echo "Verifying schema in $CONTAINER/$DB"
echo

# --- 1. every migration applied -------------------------------------------

if [[ "$(q "SELECT to_regclass('public.flyway_schema_history') IS NOT NULL")" != "t" ]]; then
  printf '%s✗%s flyway_schema_history is missing - the application has never migrated this database\n' \
      "$RED" "$RESET"
  printf '  boot the API once against it: eval "$(scripts/dev-up.sh --print)" && (cd backend/api && mvn spring-boot:run)\n'
  exit 1
fi

on_disk="$(find "$MIGRATIONS_DIR" -name 'V*.sql' | wc -l | tr -d ' ')"
applied="$(q "SELECT count(*) FROM flyway_schema_history WHERE success AND type = 'SQL'")"
if [[ "$on_disk" == "$applied" ]]; then
  printf '%s✓%s all %s migration(s) applied and successful\n' "$GREEN" "$RESET" "$applied"
else
  printf '%s✗%s %s migration file(s) on disk, %s applied successfully\n' \
      "$RED" "$RESET" "$on_disk" "$applied"
  failures=$((failures + 1))
fi

expect_zero "no failed migrations" \
  "SELECT count(*) FROM flyway_schema_history WHERE NOT success"

# --- 2. no cross-module foreign keys --------------------------------------
#
# The rule that keeps module extraction possible: a foreign key from posts_* to
# identity_* would make the two tables one unit forever. Cross-module references are
# bare uuids, and referential integrity for them is the deletion saga's job.

expect_zero "no foreign key crosses a module prefix" "
  SELECT count(*)
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON tc.constraint_name = ccu.constraint_name
     AND tc.table_schema    = ccu.table_schema
   WHERE tc.constraint_type = 'FOREIGN KEY'
     AND tc.table_schema    = 'public'
     AND split_part(tc.table_name, '_', 1) <> split_part(ccu.table_name, '_', 1)" "
  SELECT tc.table_name AS referencing, ccu.table_name AS referenced, tc.constraint_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON tc.constraint_name = ccu.constraint_name
     AND tc.table_schema    = ccu.table_schema
   WHERE tc.constraint_type = 'FOREIGN KEY'
     AND tc.table_schema    = 'public'
     AND split_part(tc.table_name, '_', 1) <> split_part(ccu.table_name, '_', 1)
   ORDER BY 1"

# --- 3. every table has a known module prefix ----------------------------

expect_zero "every table carries a known module prefix" "
  SELECT count(*)
    FROM pg_tables
   WHERE schemaname = 'public'
     AND tablename <> 'flyway_schema_history'
     AND split_part(tablename, '_', 1) NOT IN (
         'identity','auth','profiles','users','privacy','socialgraph','media','posts',
         'comments','reactions','feed','notifications','messaging','moderation',
         'security','communities','pages','events','stories','shortvideo','search',
         'recommendations','analytics','featureflags','admin','platform')" "
  SELECT tablename
    FROM pg_tables
   WHERE schemaname = 'public'
     AND tablename <> 'flyway_schema_history'
     AND split_part(tablename, '_', 1) NOT IN (
         'identity','auth','profiles','users','privacy','socialgraph','media','posts',
         'comments','reactions','feed','notifications','messaging','moderation',
         'security','communities','pages','events','stories','shortvideo','search',
         'recommendations','analytics','featureflags','admin','platform')
   ORDER BY 1"

# --- 4. the audit log is append-only -------------------------------------
#
# Tested by attempting the mutation, not by reading grants.
#
# Reading grants was the first attempt and it was wrong. REVOKE UPDATE, DELETE does
# nothing against the table's *owner*, and the application connects as the owner in
# every environment today - so the grant layer reported "violated" while the table was
# in fact immutable, and would have reported "holds" on a database where the trigger
# had been dropped. Both directions of wrong.
#
# Running the actual UPDATE and DELETE inside a rolled-back transaction tests the
# property rather than one of its four implementations (grants, BEFORE trigger, hash
# chain, off-account object lock). The trigger is FOR EACH ROW, so a row has to exist
# for the test to mean anything - an empty table would pass trivially.
check_audit_append_only() {
  local label="security_audit_event refuses UPDATE and DELETE"
  local out
  out="$(docker exec -i "$CONTAINER" psql -tAq -U "$DB_USER" -d "$DB" 2>&1 <<'SQL'
BEGIN;
INSERT INTO security_audit_event (
    id, occurred_at, shard_key, sequence_no, actor_id, actor_roles, actor_type,
    request_id, action, outcome, prev_hash, row_hash)
VALUES (
    gen_random_uuid(), now(), 0, -1, gen_random_uuid(), ARRAY['USER'], 'USER',
    'verify-schema', 'verify.append-only', 'ALLOWED',
    '\x00'::bytea, '\x00'::bytea);

SAVEPOINT probe;
DO $$
BEGIN
    UPDATE security_audit_event SET action = 'tampered' WHERE sequence_no = -1;
    RAISE NOTICE 'UPDATE_SUCCEEDED';
EXCEPTION WHEN others THEN
    RAISE NOTICE 'UPDATE_BLOCKED';
END $$;
ROLLBACK TO SAVEPOINT probe;

DO $$
BEGIN
    DELETE FROM security_audit_event WHERE sequence_no = -1;
    RAISE NOTICE 'DELETE_SUCCEEDED';
EXCEPTION WHEN others THEN
    RAISE NOTICE 'DELETE_BLOCKED';
END $$;
ROLLBACK;
SQL
)"

  if grep -q 'UPDATE_BLOCKED' <<<"$out" && grep -q 'DELETE_BLOCKED' <<<"$out"; then
    printf '%s✓%s %s\n' "$GREEN" "$RESET" "$label"
  else
    printf '%s✗%s %s\n' "$RED" "$RESET" "$label"
    sed 's/^/    /' <<<"$out"
    failures=$((failures + 1))
  fi
}
check_audit_append_only

# The grant layer is a defence in depth that only binds a non-owner role. The
# application currently connects as the table owner, so it is not in force. Reported
# rather than asserted, because claiming it is active would be false.
audit_grants="$(q "
  SELECT count(*)
    FROM information_schema.role_table_grants
   WHERE table_schema = 'public'
     AND table_name   = 'security_audit_event'
     AND privilege_type IN ('UPDATE','DELETE')")"
if [[ "$audit_grants" != "0" ]]; then
  printf '%s!%s security_audit_event still grants UPDATE/DELETE to %s role(s).\n' \
      "$YELLOW" "$RESET" "$audit_grants"
  printf '    The grant layer of the append-only design is NOT in force: the application\n'
  printf '    connects as the table owner, and an owner cannot be revoked from. The trigger\n'
  printf '    above is what actually enforces immutability today. Closing this needs a\n'
  printf '    dedicated non-owner application role - tracked in TODO.md.\n'
fi

# --- shape summary -------------------------------------------------------

echo
echo "Tables per module (partitions counted with their parent):"
docker exec -i "$CONTAINER" psql -U "$DB_USER" -d "$DB" <<'SQL' 2>/dev/null | sed 's/^/  /'
\pset border 2
SELECT split_part(tablename, '_', 1) AS module,
       count(*)                      AS tables
  FROM pg_tables
 WHERE schemaname = 'public'
   AND tablename <> 'flyway_schema_history'
   AND tablename NOT SIMILAR TO '%_p[0-9]+'
 GROUP BY 1
 ORDER BY 2 DESC, 1;
SQL

echo
if [[ "$failures" -eq 0 ]]; then
  printf '%s✓%s schema invariants hold\n' "$GREEN" "$RESET"
else
  printf '%s✗%s %s invariant(s) violated\n' "$RED" "$RESET" "$failures"
fi
exit "$failures"
