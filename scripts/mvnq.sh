#!/usr/bin/env bash
# Quiet Maven wrapper.
#
# Maven's default console output is dominated by dependency-transfer progress
# lines, which drown out the handful of lines that actually matter. This wrapper
# writes the full log to a file and prints only the signal: warnings, errors,
# and the final build result.
#
# Usage:
#   scripts/mvnq.sh -pl api -am compile
#   NEXORA_MVN_LOG=/tmp/custom.log scripts/mvnq.sh test
#
# The full log path is printed at the end so it can be inspected on failure.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="${NEXORA_MVN_LOG:-/tmp/nexora-mvn.log}"

cd "$REPO_ROOT/backend" || exit 1

mvn -B --no-transfer-progress "$@" >"$LOG" 2>&1
status=$?

# Compiler diagnostics, test failures, and the build verdict.
grep -E '^\[(WARNING|ERROR)\]|^\[INFO\] BUILD|^Tests run|^\[INFO\] Results|^\[ERROR\] Tests run' "$LOG" \
  | grep -vE 'was cached in the local repository|Some problems were encountered' \
  | head -120

echo "----"
echo "exit=$status log=$LOG"
exit $status
