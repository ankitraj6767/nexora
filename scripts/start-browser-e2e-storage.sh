#!/usr/bin/env bash
# Ephemeral GitHub web/creator browser jobs only. Same pinned releases as the verify job.
set -euo pipefail
# GITHUB_JOB is the workflow job id, not the display name. Bind the actual test origin
# to its exact job so a caller cannot turn the private fixture into an arbitrary CORS relay.
if [[ ${GITHUB_ACTIONS:-} != true ]]; then
  echo 'Browser test storage requires an isolated GitHub browser job.' >&2
  exit 1
fi
case "${GITHUB_JOB:-}" in
  browser-projects)
    [[ ${NEXORA_WEB_BASE_URL:-} == http://localhost:3100 ]]
    ;;
  studio-e2e)
    [[ ${NEXORA_WEB_BASE_URL:-} == http://localhost:3301 &&
       ${PLAYWRIGHT_STUDIO_PORT:-} == 3301 ]]
    ;;
  *)
    echo 'Browser test storage requires an isolated web or Creator Studio job.' >&2
    exit 1
    ;;
esac
[[ ${NEXORA_STORAGE_PROVIDER:-} == s3 && ${NEXORA_S3_ENDPOINT:-} == http://127.0.0.1:9000 ]]
[[ ${NEXORA_S3_ACCESS_KEY:-} == nexora_ci_minio && ${NEXORA_S3_SECRET_KEY:-} == nexora_ci_minio_only ]]

docker run -d --name nexora-browser-ci-storage \
  -p 127.0.0.1:9000:9000 \
  -e MINIO_ROOT_USER="$NEXORA_S3_ACCESS_KEY" \
  -e MINIO_ROOT_PASSWORD="$NEXORA_S3_SECRET_KEY" \
  -e MINIO_API_CORS_ALLOW_ORIGIN="$NEXORA_WEB_BASE_URL" \
  pgsty/minio:RELEASE.2026-08-04T00-00-00Z server /data >/dev/null

ready=false
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 http://127.0.0.1:9000/minio/health/ready >/dev/null; then
    ready=true
    break
  fi
  sleep 1
done
if [[ $ready != true ]]; then
  echo 'Browser test object storage did not become ready.' >&2
  exit 1
fi

docker run --rm --network host \
  -e NEXORA_S3_ACCESS_KEY -e NEXORA_S3_SECRET_KEY \
  --entrypoint /bin/sh pgsty/mc:RELEASE.2026-09-16T00-00-00Z -c '
    mc alias set ci http://127.0.0.1:9000 "$NEXORA_S3_ACCESS_KEY" "$NEXORA_S3_SECRET_KEY" &&
    mc mb --ignore-existing ci/nexora-uploads &&
    mc mb --ignore-existing ci/nexora-media &&
    mc mb --ignore-existing ci/nexora-exports
  ' >/dev/null

# Assert CORS for the real browser's origin without making an object public.
preflight=$(curl -fsS --max-time 5 -D - -o /dev/null -X OPTIONS \
  -H "Origin: $NEXORA_WEB_BASE_URL" \
  -H 'Access-Control-Request-Method: PUT' -H 'Access-Control-Request-Headers: content-type' \
  http://127.0.0.1:9000/nexora-uploads/synthetic-preflight)
grep -Fxi "access-control-allow-origin: $NEXORA_WEB_BASE_URL" <<<"$(tr -d '\r' <<<"$preflight")" >/dev/null
for bucket in nexora-uploads nexora-media nexora-exports; do
  status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' \
    "http://127.0.0.1:9000/$bucket?list-type=2")
  if [[ $status != 403 ]]; then
    echo 'Browser test storage must refuse anonymous listing.' >&2
    exit 1
  fi
done
