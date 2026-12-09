#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
tmp=$(mktemp -d)
container=''
cleanup() {
  if [[ -n "$container" ]]; then docker rm "$container" >/dev/null 2>&1 || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
# Public registry inspection only. Do not publish images or use repository write credentials.
for pair in 'java:java21-debian13' 'node:nodejs22-debian13'; do
  kind=${pair%%:*}
  repo="gcr.io/distroless/${pair#*:}"
  docker buildx imagetools inspect "$repo:nonroot" >"$tmp/index.txt"
  digest=$(awk '/^Digest:[[:space:]]*/ {print $2}' "$tmp/index.txt")
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  ref="$repo@$digest"
  cosign verify --certificate-oidc-issuer https://accounts.google.com \
    --certificate-identity keyless@distroless.iam.gserviceaccount.com "$ref" >"$tmp/signature.json"
  for arch in amd64 arm64; do
    platform="linux/$arch"
    docker pull --platform "$platform" "$ref" >"$tmp/pull.log"
    container=$(docker create --platform "$platform" "$ref" /this-check-does-not-run-containers)
    [[ "$container" =~ ^[0-9a-f]{64}$ ]]
    image_id=$(docker container inspect --format '{{.Image}}' "$container")
    [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]
    docker image inspect --format '{"architecture":{{json .Architecture}},"os":{{json .Os}},"config":{"User":{{json .Config.User}}}}' "$image_id" >"$tmp/config.json"
    docker export --output "$tmp/rootfs.tar" "$container"
    python3 "$script_dir/ci-inspect-distroless-rootfs.py" "$kind" "$arch" "$tmp/rootfs.tar" "$tmp/config.json"
    docker rm "$container" >/dev/null
    container=''
    rm -- "$tmp/rootfs.tar"
  done
  printf 'Verified official patched base: %s\n' "$ref"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf -- '- Verified official patched base: `%s` (linux/amd64 and linux/arm64)\n' "$ref" >>"$GITHUB_STEP_SUMMARY"
  fi
done
