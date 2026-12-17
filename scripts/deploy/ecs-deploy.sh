#!/usr/bin/env bash
# Roll ECS services to a new image tag, verify they actually converged on it, and roll them back.
#
# Used by .github/workflows/deploy.yml; runnable by hand with the same AWS credentials.
#
#   ecs-deploy.sh deploy   --cluster C --registry R --namespace N --tag T --services "api realtime" --state F
#   ecs-deploy.sh rollback --cluster C --state F
#
# deploy
#   For each service: read the task definition it is running now, register a new revision identical except for the
#   service's own container image (<registry>/<namespace>/<service>:<tag>), record the prior revision
#   in the state file, and then point the service at the new revision. Then wait until every service has converged — see wait_for.
#
#   Starting from the *running* revision rather than a template in the repository is deliberate:
#   Terraform owns the task definition's shape (secrets, volumes, sizing), the pipeline owns only the
#   image. A template here would be a second copy of the task definition that drifts from the first.
#
# rollback
#   Points every service in the state file back at the revision it was running before this deploy,
#   and waits for that to converge. Explicit rather than left to the circuit breaker: the breaker only
#   fires when tasks fail to start, and the failure that needs a rollback is usually a task that
#   starts fine and then fails the smoke test.
#
# Why not `aws ecs wait services-stable`
#   It reports success after the deployment circuit breaker has rolled a service back — the service
#   *is* stable, on the old revision. A deploy step that trusted it would pass a failed deploy. wait_for
#   checks that the PRIMARY deployment is the revision this run registered.
set -euo pipefail

die() {
  echo "ecs-deploy: $*" >&2
  exit 1
}

command -v aws > /dev/null || die "aws CLI not found"
command -v jq > /dev/null || die "jq not found"

cmd="${1:-}"
[[ -n "$cmd" ]] || die "usage: ecs-deploy.sh deploy|rollback [options]"
shift

CLUSTER=""
REGISTRY=""
NAMESPACE=""
TAG=""
SERVICES=""
STATE=""
TIMEOUT="${ECS_DEPLOY_TIMEOUT:-900}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cluster) CLUSTER="$2"; shift 2 ;;
    --registry) REGISTRY="$2"; shift 2 ;;
    --namespace) NAMESPACE="$2"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --services) SERVICES="$2"; shift 2 ;;
    --state) STATE="$2"; shift 2 ;;
    --timeout)
      [[ $# -ge 2 ]] || die "--timeout requires a value in seconds"
      TIMEOUT="$2"; shift 2 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[[ -n "$CLUSTER" ]] || die "--cluster is required"
[[ -n "$STATE" ]] || die "--state is required"

# Validate before any AWS call or state-file write, and avoid Bash's octal/arithmetic parsing.
[[ "$TIMEOUT" =~ ^[0-9]{1,5}$ ]] || die "timeout must be 1 to 86400 whole seconds"
TIMEOUT=$((10#$TIMEOUT))
(( TIMEOUT >= 1 && TIMEOUT <= 86400 )) || die "timeout must be 1 to 86400 whole seconds"

# Waits until every "<service> <task-definition-arn>" pair in $1 has converged: the PRIMARY deployment
# is that revision, its rollout COMPLETED, no other deployment is still draining, and running equals
# desired. Fails fast on a FAILED rollout or when the circuit breaker has put a different revision back.
wait_for() {
  local targets="$1"
  local deadline=$((SECONDS + TIMEOUT))
  local pending

  while :; do
    pending=0
    # fd 3, so nothing inside the loop (the aws CLI included) can consume the list from stdin.
    while read -r -u 3 svc want; do
      [[ -z "$svc" ]] && continue
      local desc
      desc="$(aws ecs describe-services --cluster "$CLUSTER" --services "$svc" --output json)"
      local primary state running desired count
      primary="$(jq -r '.services[0].deployments[] | select(.status == "PRIMARY") | .taskDefinition' <<< "$desc")"
      state="$(jq -r '.services[0].deployments[] | select(.status == "PRIMARY") | .rolloutState // "UNKNOWN"' <<< "$desc")"
      running="$(jq -r '.services[0].runningCount' <<< "$desc")"
      desired="$(jq -r '.services[0].desiredCount' <<< "$desc")"
      count="$(jq -r '.services[0].deployments | length' <<< "$desc")"

      if [[ "$primary" != "$want" ]]; then
        die "${svc}: PRIMARY deployment is ${primary}, not ${want} — the circuit breaker rolled it back, or another deploy replaced it"
      fi
      if [[ "$state" == "FAILED" ]]; then
        die "${svc}: rollout FAILED on ${want}: $(jq -r '.services[0].deployments[] | select(.status == "PRIMARY") | .rolloutStateReason // ""' <<< "$desc")"
      fi
      if [[ "$state" != "COMPLETED" || "$count" != "1" || "$running" != "$desired" ]]; then
        echo "  ${svc}: ${state}, ${running}/${desired} running, ${count} deployment(s)"
        pending=1
      fi
    done 3< "$targets"

    [[ $pending -eq 0 ]] && return 0
    if (( SECONDS >= deadline )); then
      die "timed out after ${TIMEOUT}s waiting for services to converge"
    fi
    sleep 15
  done
}

deploy() {
  [[ -n "$REGISTRY" && -n "$NAMESPACE" && -n "$TAG" && -n "$SERVICES" ]] \
    || die "deploy needs --registry, --namespace, --tag and --services"
  [[ "$TAG" != "latest" ]] || die "refusing to deploy \`latest\`; use a commit SHA"

  local work targets
  work="$(mktemp -d)"
  targets="${work}/targets"
  : > "$targets"
  touch "$STATE"

  for svc in ${SERVICES//,/ }; do
    local current image new
    current="$(aws ecs describe-services --cluster "$CLUSTER" --services "$svc" \
      --query 'services[0].taskDefinition' --output text)"
    [[ -n "$current" && "$current" != "None" ]] || die "${svc}: no such service in ${CLUSTER}"

    image="${REGISTRY}/${NAMESPACE}/${svc}:${TAG}"
    aws ecs describe-task-definition --task-definition "$current" \
      --query taskDefinition --output json > "${work}/current.json"

    jq -e --arg name "$svc" 'any(.containerDefinitions[]; .name == $name)' "${work}/current.json" > /dev/null \
      || die "${svc}: task definition ${current} has no container named ${svc}"

    # Only the fields register-task-definition accepts; the read-only ones (revision, status,
    # registeredAt, …) make it refuse the document.
    jq --arg name "$svc" --arg image "$image" '
      {family, taskRoleArn, executionRoleArn, networkMode, containerDefinitions, volumes,
       placementConstraints, requiresCompatibilities, cpu, memory, runtimePlatform,
       ephemeralStorage, pidMode, ipcMode, proxyConfiguration}
      | with_entries(select(.value != null))
      | .containerDefinitions |= map(if .name == $name then .image = $image else . end)
    ' "${work}/current.json" > "${work}/next.json"

    new="$(aws ecs register-task-definition --cli-input-json "file://${work}/next.json" \
      --query taskDefinition.taskDefinitionArn --output text)"
    echo "${svc}: ${current##*/} -> ${new##*/} (${image})"

    # Record only before the service mutation is dispatched. Preparation failures
    # leave this service untouched; an ambiguous update response still needs rollback.
    printf '%s %s\n' "$svc" "$current" >> "$STATE"
    aws ecs update-service --cluster "$CLUSTER" --service "$svc" --task-definition "$new" > /dev/null
    printf '%s %s\n' "$svc" "$new" >> "$targets"
  done

  echo "waiting for ${SERVICES} to converge (timeout ${TIMEOUT}s)"
  wait_for "$targets"
  echo "deployed"
  rm -rf "$work"
}

rollback() (
  if [[ ! -s "$STATE" ]]; then
    echo "nothing to roll back: ${STATE} is empty or missing"
    return 0
  fi

  # The first recorded revision per service is the one it ran before this workflow touched it.
  local work previous accepted failures=0
  work="$(mktemp -d)"
  trap 'rm -rf -- "$work"' EXIT
  previous="${work}/previous"
  accepted="${work}/accepted"
  : > "$accepted"
  awk '!seen[$1]++' "$STATE" > "$previous"

  while read -r -u 3 svc prev; do
    [[ -z "$svc" ]] && continue
    echo "${svc}: rolling back to ${prev##*/}"
    # A failed CLI response is inconclusive. Do not retry the mutation or skip the other services.
    if aws ecs update-service --cluster "$CLUSTER" --service "$svc" --task-definition "$prev" > /dev/null; then
      printf '%s %s\n' "$svc" "$prev" >> "$accepted"
    else
      echo "ecs-deploy: ${svc}: rollback request not confirmed" >&2
      failures=$((failures + 1))
    fi
  done 3< "$previous"

  if [[ -s "$accepted" ]]; then
    echo "waiting for confirmed rollback requests to converge (timeout ${TIMEOUT}s)"
    wait_for "$accepted"
  fi
  (( failures == 0 )) || die "rollback incomplete: ${failures} request(s) not confirmed"
  echo "rolled back"
)

case "$cmd" in
  deploy) deploy ;;
  rollback) rollback ;;
  *) die "unknown command: ${cmd}" ;;
esac
