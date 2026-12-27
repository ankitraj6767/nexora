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
NEXORA_GIF_POSITIVE_SCRATCH="$scratch" PLAYWRIGHT_JSON_OUTPUT_FILE="$scratch/execution.json" pnpm "${args[@]}" --output="$scratch/test-results" >"$scratch/execution.log" 2>&1
status=$?
set -e
if (( status != 0 )); then
  # Only a fixed marker may escape private diagnostics. Unknown, oversized,
  # non-regular or multi-line markers are never printed, even on failure.
  stage=RUNNER_BOOTSTRAP
  marker="$scratch/gif-positive-stage"
  if [[ -f "$marker" && ! -L "$marker" ]] &&
     bytes="$(stat -c '%s' -- "$marker" 2>/dev/null)" &&
     [[ "$bytes" =~ ^[1-9][0-9]?$ ]] && (( bytes <= 32 )) &&
     IFS= read -r candidate < "$marker" &&
     [[ "$bytes" == "$(( ${#candidate} + 1 ))" ]]; then
    case "$candidate" in
      CONFIG|ACCOUNT|POST|SIGN_IN|POST_DOCUMENT|COMPOSER|OPEN_PICKER|FILE_CHOOSER|SELECT_FILE|READY_READ|SUBMIT|CONFIRMED_ROW|NATIVE_READ|NATIVE_RECEIPT|NATIVE_RENDITIONS|RELOAD|STATIC_PREVIEW|PLAY|ORIGINAL_SRC|ORIGINAL_DECODE|PAUSE|PAUSED_SRC|COMPLETE)
        stage="$candidate" ;;
    esac
  fi
  printf '::error::positive GIF browser execution failed (%s).\n' "$stage" >&2
  exit "$status"
fi
python3 "$root/scripts/ci_gif_positive_evidence.py" "$scratch/inventory.json" "$scratch/execution.json"
