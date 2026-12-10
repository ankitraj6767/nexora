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
# Bind the descriptor and config to the exact signed index. Docker can
# otherwise resolve an index inspect through the host architecture.
descriptor() {
  python3 - "$@" <<'PYINDEX'
import hashlib,json,pathlib,re,sys
path,digest,kind,arch=sys.argv[1:]
raw=pathlib.Path(path).read_bytes()
if len(raw)>2*1024*1024: raise SystemExit("manifest exceeds verification limit")
def hash_bytes(b): return "sha256:"+hashlib.sha256(b).hexdigest()
if hash_bytes(raw)!=digest:
    if raw.endswith(b"\n") and hash_bytes(raw[:-1])==digest:
        raw=raw[:-1]
    else: raise SystemExit("manifest bytes do not match sealed digest")
def obj(pairs):
    result={}
    for k,v in pairs:
        if k in result: raise ValueError("duplicate manifest field")
        result[k]=v
    return result
o=json.loads(raw,object_pairs_hook=obj)
if type(o) is not dict or o.get("schemaVersion")!=2: raise SystemExit("unexpected manifest schema")
indexes={"application/vnd.oci.image.index.v1+json","application/vnd.docker.distribution.manifest.list.v2+json"}
images={"application/vnd.oci.image.manifest.v1+json","application/vnd.docker.distribution.manifest.v2+json"}
configs={"application/vnd.oci.image.config.v1+json","application/vnd.docker.container.image.v1+json"}
if kind=="index":
    if o.get("mediaType") not in indexes or type(o.get("manifests")) is not list: raise SystemExit("expected signed image index")
    matches=[]
    for desc in o["manifests"]:
        platform=desc.get("platform",{})
        if platform.get("os")=="linux" and platform.get("architecture")==arch:
            if desc.get("mediaType") not in images or platform.get("variant","") not in (("", "v8") if arch=="arm64" else ("",)):
                raise SystemExit("unexpected matching platform descriptor")
            matches.append(desc)
    if len(matches)!=1: raise SystemExit("signed index lacks exactly one requested platform")
    desc=matches[0]
else:
    if kind!="child" or o.get("mediaType") not in images or type(o.get("layers")) is not list or not o["layers"]:
        raise SystemExit("expected concrete image manifest")
    desc=o["config"]
    if desc.get("mediaType") not in configs: raise SystemExit("unexpected image configuration media type")
value=desc.get("digest")
if type(value) is not str or not re.fullmatch(r"sha256:[0-9a-f]{64}",value): raise SystemExit("invalid descriptor digest")
if type(desc.get("size")) is not int or desc["size"]<1: raise SystemExit("invalid descriptor size")
print(value)
PYINDEX
}
# A containerd image store names a concrete image by its manifest digest.
# When available, the engine's platform-specific manifest descriptor must
# agree with the signed child; a classic store instead names the config.
check_container() {
  python3 - "$@" <<'PYCONTAINER'
import json,pathlib,sys
file,child_ref,expected_config=sys.argv[1:]
sealed_child=child_ref.rsplit("@",1)[1]
observed=json.loads(pathlib.Path(file).read_bytes())
if observed.get("requested")!=child_ref: raise SystemExit("created image reference differs from signed child")
manifest=observed.get("manifest")
if manifest is None:
    if observed.get("image")!=expected_config: raise SystemExit("classic store image ID differs from signed configuration")
else:
    if manifest.get("digest")!=sealed_child: raise SystemExit("container platform descriptor differs from signed child")
    if observed.get("image") not in (sealed_child,expected_config): raise SystemExit("container image ID differs from signed child and configuration")
PYCONTAINER
}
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
  docker buildx imagetools inspect --raw "$ref" >"$tmp/signed-index.json"
  declare -A child_refs=() expected_configs=()
  for arch in amd64 arm64; do
    child=$(descriptor "$tmp/signed-index.json" "$digest" index "$arch")
    child_refs[$arch]="$repo@$child"
    docker buildx imagetools inspect --raw "${child_refs[$arch]}" >"$tmp/child.json"
    expected_configs[$arch]=$(descriptor "$tmp/child.json" "$child" child "$arch")
  done
  for arch in amd64 arm64; do
    platform="linux/$arch"
    child_ref=${child_refs[$arch]}
    expected_config=${expected_configs[$arch]}
    docker pull --platform "$platform" "$child_ref" >"$tmp/pull.log"
    container=$(docker create --platform "$platform" "$child_ref" /this-check-does-not-run-containers)
    [[ "$container" =~ ^[0-9a-f]{64}$ ]]
    docker container inspect --format '{"image":{{json .Image}},"requested":{{json .Config.Image}},"manifest":{{json .ImageManifestDescriptor}}}' "$container" >"$tmp/container.json"
    check_container "$tmp/container.json" "$child_ref" "$expected_config"
    docker image inspect --format '{"architecture":{{json .Architecture}},"os":{{json .Os}},"config":{"User":{{json .Config.User}}}}' "$child_ref" >"$tmp/config.json"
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
