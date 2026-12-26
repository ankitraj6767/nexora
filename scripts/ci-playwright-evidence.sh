#!/usr/bin/env bash
# Run exactly the existing hosted suite, and independently verify discovery/execution evidence.
# JSON reports contain raw diagnostics: keep them only in a private temporary directory.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${CI:-}" != true ||
      -z "${RUNNER_TEMP:-}" || ! -d "$RUNNER_TEMP" ]]; then
  echo "::error::browser evidence requires the hosted CI runner"
  exit 1
fi
if [[ "$#" -lt 1 || "$#" -gt 2 ]]; then
  echo "::error::invalid browser evidence arguments"
  exit 1
fi
surface="$1"
project="${2:-chromium}"
extra=()
case "$surface:$project:$#" in
  web:chromium:2|web:mobile:2)
    package=@nexora/web
    extra=(--project="$project")
    ;;
  staff:chromium:1)
    package=@nexora/admin
    ;;
  creator:chromium:1)
    package=@nexora/creator-studio
    ;;
  *)
    echo "::error::invalid browser evidence surface/project"
    exit 1
    ;;
esac
# Do not narrow staff/studio to an explicit project: a future added project must
# be visible in discovery and cannot silently disappear from execution evidence.
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
umask 077
report_dir="$(mktemp -d "${RUNNER_TEMP%/}/nexora-playwright-evidence.XXXXXXXX")"
trap 'rm -rf -- "$report_dir"' EXIT
# Preserve the actual browser test invocation even if discovery failed; and preserve
# its original failure status. The additional evidence can only fail, never waive it.
set +e
PLAYWRIGHT_JSON_OUTPUT_FILE="$report_dir/inventory.json" \
  pnpm --filter "$package" test:e2e "${extra[@]}" --list --reporter=json
discovery_status=$?
PLAYWRIGHT_JSON_OUTPUT_FILE="$report_dir/execution.json" \
  pnpm --filter "$package" test:e2e "${extra[@]}" --reporter=github,list,json
suite_status=$?
python3 "$root/scripts/ci_playwright_evidence.py" "$report_dir/inventory.json" \
  "$report_dir/execution.json" --surface "$surface" --project "$project"
evidence_status=$?
set -e
if (( suite_status != 0 )); then exit "$suite_status"; fi
if (( discovery_status != 0 )); then exit "$discovery_status"; fi
exit "$evidence_status"
