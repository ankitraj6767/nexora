#!/usr/bin/env bash
# Exact opt-in browser witness, isolated from the ordinary default-off browser projects.
# Positive artifacts and diagnostic logs can contain short-lived synthetic capabilities;
# keep them private, emit only fixed status markers and remove them on every exit.
set -euo pipefail
if [[ $# != 0 || ${GITHUB_ACTIONS:-} != true || ${CI:-} != true ||
      ${GITHUB_JOB:-} != browser-projects || ${NEXORA_GIF_COMMENTS_E2E:-} != 1 ||
      -z ${RUNNER_TEMP:-} || ! -d ${RUNNER_TEMP:-} || -n ${PLAYWRIGHT_BASE_URL:-} ||
      ${NEXORA_API_URL:-} != http://localhost:8080 || ${NEXORA_WEB_BASE_URL:-} != http://localhost:3100 ||
      ${SPRING_DATASOURCE_URL:-} != jdbc:postgresql://localhost:5432/nexora ||
      ${SPRING_DATASOURCE_USERNAME:-} != nexora || ${SPRING_DATASOURCE_PASSWORD:-} != nexora_ci_only ||
      ${NEXORA_REDIS_HOST:-} != localhost || ${NEXORA_REDIS_PORT:-} != 6379 ||
      ! ${NEXORA_PG_CONTAINER:-} =~ ^[a-f0-9]{64}$ || ! ${NEXORA_REDIS_CONTAINER:-} =~ ^[a-f0-9]{64}$ ||
      ${NEXORA_PG_CONTAINER:-} == ${NEXORA_REDIS_CONTAINER:-} ||
      ${NEXORA_STORAGE_PROVIDER:-} != s3 || ${NEXORA_S3_ENDPOINT:-} != http://127.0.0.1:9000 ]]; then
  echo '::error::positive GIF evidence requires the explicit isolated browser fixture' >&2
  exit 1
fi
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
umask 077
scratch="$(mktemp -d "${RUNNER_TEMP%/}/nexora-gif-positive.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
args=(--filter @nexora/web test:e2e e2e/comment-gif-opt-in.spec.ts --project=chromium --retries=0 --reporter=json)
# Validate the only intended source case before permitting any synthetic test mutation.
set +e
PLAYWRIGHT_JSON_OUTPUT_FILE="$scratch/inventory.json" pnpm "${args[@]}" --list >"$scratch/discovery.log" 2>&1
status=$?
set -e
if (( status != 0 )); then
  echo '::error::positive GIF exact browser discovery failed' >&2
  exit "$status"
fi
python3 "$root/scripts/ci_gif_positive_evidence.py" "$scratch/inventory.json"
set +e
PLAYWRIGHT_JSON_OUTPUT_FILE="$scratch/execution.json" pnpm "${args[@]}" --output="$scratch/test-results" >"$scratch/execution.log" 2>&1
status=$?
set -e
if (( status != 0 )); then
  echo '::error::positive GIF browser execution failed' >&2
  exit "$status"
fi
python3 "$root/scripts/ci_gif_positive_evidence.py" "$scratch/inventory.json" "$scratch/execution.json"
