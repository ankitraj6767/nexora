#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 3 ]] || fail "Expected exact product checkout, reviewed image lock, and sanitizer."
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${RUNNER_OS:-} == Linux && ${RUNNER_ARCH:-} == X64 && $(uname -m) == x86_64 ]] ||
  fail "This probe is restricted to the disposable Linux x64 hosted job."
[[ ${GITHUB_RUN_ID:-} =~ ^[0-9]+$ && ${GITHUB_RUN_ATTEMPT:-} =~ ^[0-9]+$ ]] || fail "Missing run identity."
product=$(realpath -- "$1")
lock=$(realpath -- "$2")
sanitizer=$(realpath -- "$3")
[[ -f "$lock" ]] || fail "Require a reviewed digest lock. Fixture tags are not approved inputs."
[[ $(git -C "$product" rev-parse HEAD) == 30fa347c755b44fd9840e11957d6cb4fc2742b0f &&
   $(git -C "$product" rev-parse 'HEAD^{tree}') == 1088cb7b5e817493fdaebf57363b286cf39374f3 &&
   -z $(git -C "$product" status --porcelain --untracked-files=all) ]] || fail "Product pin or tree mismatch."
[[ $(git -C "$product" hash-object infrastructure/docker/docker-compose.yml) == 1ca1fe35197b5a03f7b8577132e284afabb75cd6 ]] ||
  fail "Unexpected canonical Compose file."
[[ -z $(find "$product" -path "$product/.git" -prune -o \
        \( -name '.env' -o \( -name '.env.*' ! -name '*.example' \) -o \
           -name '.aws' -o -name '.kube' -o -name '.netrc' -o -name 'credentials.json' \
           -o -name 'id_rsa' -o -name 'id_ed25519' -o -name '*.p12' -o -name '*.jks' \) \
        -print -quit) ]] || fail "Unexpected environment or credential file."
[[ -z $(env | cut -d= -f1 | grep -E '^(AWS_|AZURE_|ARM_|VERCEL_|NEXORA_|GCP_|GOOGLE_APPLICATION_CREDENTIALS$|GOOGLE_CREDENTIALS$|PULUMI_|TF_VAR_|COMPOSE_|DOCKER_|GH_TOKEN$|GITHUB_TOKEN$|ACTIONS_ID_TOKEN_)' || :) ]] ||
  fail "Unexpected credential, provider or Compose environment."
[[ -S /var/run/docker.sock ]] || fail "Expected local Docker socket."
project="nexora-readiness-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
tmp=$(mktemp -d)
mkdir -p "$tmp/home" "$tmp/docker"
phase=preflight
teardown=0
dock() { env -i PATH=/usr/bin:/bin:/usr/local/bin HOME="$tmp/home" DOCKER_CONFIG="$tmp/docker" \
          docker --host unix:///var/run/docker.sock "$@"; }
dc() { dock compose --env-file /dev/null --project-name "$project" -f "$tmp/safe.json" "$@"; }
cleanup() {
  rc=$?
  trap - EXIT
  if (( teardown )); then
    if ! dc down --volumes --timeout 15 >/dev/null 2>&1; then
      printf '%s\n' "Disposable project teardown failed; runner disposal is the fallback." >&2
      rc=1
    fi
  fi
  rm -rf -- "$tmp"
  if (( rc )); then printf 'Packaged readiness stopped at phase: %s\n' "$phase" >&2; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
dock compose --env-file /dev/null --profile apps -f "$product/infrastructure/docker/docker-compose.yml" \
  config --no-env-resolution --format json > "$tmp/raw.json" 2>/dev/null
python3 -I -B "$sanitizer" "$tmp/raw.json" "$lock" "$project" "$product" > "$tmp/safe.json"
dc config --quiet >/dev/null 2>&1

phase=fixture-pulls
jq -er 'if (type == "object" and length == 4) then .[] else error("unexpected fixture lock") end' \
  "$lock" > "$tmp/fixture-refs" 2>/dev/null
while IFS= read -r image; do
  dock pull --quiet --platform linux/amd64 "$image" >/dev/null 2>&1
  dock image inspect "$image" --format '{{json .}}' 2>/dev/null |
    jq -e '.Os == "linux" and .Architecture == "amd64"' >/dev/null 2>&1
done < "$tmp/fixture-refs"
phase=exact-package-builds
# Public build dependency downloads only, before the isolated network exists; never mount secrets or tokens.
for c in api realtime workers; do
  dock buildx build --load --platform linux/amd64 --file "$product/infrastructure/docker/Dockerfile.$c" \
    --tag "$project:$c" "$product" >/dev/null 2>&1
  dock image inspect "$project:$c" --format '{{json .}}' | jq -e \
    '.Os == "linux" and .Architecture == "amd64" and .Config.User == "65532:65532"
     and .Config.Entrypoint == ["java","org.springframework.boot.loader.launch.JarLauncher"]' >/dev/null
done

phase=local-fixtures
teardown=1
dc up --detach --no-build --pull never --wait --wait-timeout 150 postgres redis minio >/dev/null 2>&1
dock network inspect "${project}_default" --format '{{json .}}' 2>/dev/null | jq -e '.Internal and .Driver == "bridge"' >/dev/null 2>&1
# The image initializes on a temporary socket. Verify the synthetic app login over TCP before migration.
app_login() { dc exec -T postgres env PGPASSWORD=nexora_api_local_only \
  psql -X -w --no-align --tuples-only -v ON_ERROR_STOP=1 -h postgres -U nexora_api -d nexora "$@"; }
for ((retry=0; retry<15; retry++)); do
  if [[ $(app_login -c "SELECT current_user || ':' || rolsuper::text FROM pg_roles WHERE rolname = current_user" 2>/dev/null) == nexora_api:false ]]; then break; fi
  sleep 2
done
(( retry < 15 ))
phase=migration-and-minio-init
dc up --detach --no-deps --no-build --pull never migrate minio-init >/dev/null 2>&1
for job in migrate minio-init; do
  id=$(dc ps --all --quiet "$job" 2>/dev/null)
  [[ "$id" =~ ^[0-9a-f]{12,64}$ ]]
  [[ $(timeout 180s env -i PATH=/usr/bin:/bin:/usr/local/bin HOME="$tmp/home" DOCKER_CONFIG="$tmp/docker" \
          docker --host unix:///var/run/docker.sock wait "$id" 2>/dev/null) == 0 ]]
done
# The canonical init script may return zero despite a bucket setup failure; independently assert all buckets.
dc run --rm --no-deps --entrypoint /bin/sh minio-init -ec \
  'mc alias set local http://minio:9000 nexora_minio nexora_minio_local_only >/dev/null;
   for b in nexora-uploads nexora-media nexora-exports; do mc stat "local/$b" >/dev/null; done' >/dev/null 2>&1

phase=packaged-readiness
# Poll the checked-in backend-ready healthcheck, which gates all three real isolated applications.
dc up --detach --no-deps --no-build --pull never api realtime workers >/dev/null 2>&1
dc up --detach --no-deps --no-build --pull never backend-ready >/dev/null 2>&1
probe_id=$(dc ps --quiet backend-ready 2>/dev/null)
[[ "$probe_id" =~ ^[0-9a-f]{12,64}$ ]]
for ((retry=0; retry<84; retry++)); do
  state=$(dock inspect --format '{{.State.Health.Status}}' "$probe_id" 2>/dev/null)
  [[ $state == healthy ]] && break
  [[ $state != unhealthy ]] || exit 1
  sleep 5
done
(( retry < 84 ))
for n in postgres redis minio minio-init migrate api realtime workers backend-ready; do
  id=$(dc ps --all --quiet "$n" 2>/dev/null)
  [[ "$id" =~ ^[0-9a-f]{12,64}$ ]]
  dock inspect --format '{{json .}}' "$id" | jq -e --arg net "${project}_default" --arg svc "$n" '
    ((.HostConfig.PortBindings // {}) | length) == 0 and
    ((.NetworkSettings.Networks | keys) == [$net]) and
    .HostConfig.LogConfig.Type == "none" and (if ($svc == "api" or $svc == "realtime" or $svc == "workers" or $svc == "migrate")
    then .Config.User == "65532:65532" and .HostConfig.ReadonlyRootfs and
         (.HostConfig.CapDrop | map(ascii_upcase) | index("ALL") != null) and
         (.HostConfig.SecurityOpt | any(. == "no-new-privileges:true")) and
         ([.Mounts[]? | select(.Type == "volume" or .Type == "bind")] | length) == 0
    else true end)' >/dev/null
done
[[ $(dc ps --status running --services 2>/dev/null | LC_ALL=C sort | paste -sd ' ') == \
   "api backend-ready minio postgres realtime redis workers" ]]
for pair in api:8080 realtime:8081 workers:8090; do
  dc exec -T backend-ready wget -q -T 5 -O - "http://$pair/actuator/health/readiness" 2>/dev/null |
    jq -e -s 'length == 1 and .[0].status == "UP"' >/dev/null 2>&1
done
printf '%s\n' "Packaged API, realtime and workers: exact in-network readiness returned UP."
printf '%s\n' "Canonical migration exited zero; isolated non-owner PostgreSQL login, Redis and MinIO fixtures passed."
