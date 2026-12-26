#!/usr/bin/env bash
# Prepare only the locked, strict standalone Kubernetes schemas for local validation.
set -euo pipefail

if [[ $# -ne 3 || "$1" != 1.31.0 ]]; then
  echo 'Expected Kubernetes 1.31.0, cache directory and empty output directory.' >&2
  exit 1
fi
cache="$2"
output="$3"
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
lock="$root/../infrastructure/kubernetes/schema-lock/v1.31.0.sha256"
# This is the upstream commit that introduced the v1.31.0 strict Namespace schema.
# Each file below is additionally locked to its independently verified SHA-256.
commit=a64000ec7cecb7d86ae4253c596abdeb6c0c0e14
base="https://raw.githubusercontent.com/yannh/kubernetes-json-schema/$commit/v1.31.0-standalone-strict"

mkdir -p -- "$cache"
[[ -d "$output" && ! -L "$output" && -z "$(find "$output" -mindepth 1 -maxdepth 1 -print -quit)" ]]

temporary=''
cleanup() {
  if [[ -n "$temporary" ]]; then rm -f -- "$temporary"; fi
}
trap cleanup EXIT

verify() {
  printf '%s  %s\n' "$1" "$2" | sha256sum --check --status -
}

while read -r expected name extra; do
  [[ "$expected" =~ ^[0-9a-f]{64}$ && "$name" =~ ^[a-z][a-z0-9-]*\.json$ && -z "$extra" ]]
  [[ ! -e "$output/$name" && ! -L "$output/$name" ]]
  path="$cache/$name"
  if [[ ! -e "$path" && ! -L "$path" ]]; then
    temporary="$(mktemp "$cache/.schema.XXXXXX")"
    curl --fail --silent --show-error --location --retry 3 --retry-delay 2 \
      --connect-timeout 10 --max-time 30 --retry-max-time 60 \
      --output "$temporary" "$base/$name"
    verify "$expected" "$temporary" || { echo "Schema checksum mismatch: $name" >&2; exit 1; }
    mv -- "$temporary" "$path"
    temporary=''
  fi
  [[ -f "$path" && ! -L "$path" ]]
  verify "$expected" "$path" || { echo "Cached schema checksum mismatch: $name" >&2; exit 1; }
  install -m 0644 -- "$path" "$output/$name"
  verify "$expected" "$output/$name"
done < "$lock"

# Kubeconform will only consult this output, not arbitrary files restored by a cache.
echo 'Pinned strict Kubernetes schemas verified.'
