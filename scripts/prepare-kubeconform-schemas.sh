#!/usr/bin/env bash
# Prepare the vendored, locked, strict standalone Kubernetes schemas offline.
set -euo pipefail

if [[ $# -ne 2 || "$1" != 1.31.0 ]]; then
  echo 'Expected Kubernetes 1.31.0 and an empty output directory.' >&2
  exit 1
fi
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
python3 - "$root/../infrastructure/kubernetes/schema-lock" "$2" <<'PY'
import hashlib
import pathlib
import re
import sys
import tarfile

root, output = map(pathlib.Path, sys.argv[1:])
archive = root / "v1.31.0-standalone-strict.tar.gz"
lock = root / "v1.31.0.sha256"
# The archive itself and every uncompressed file are pinned independently.
archive_sha = "cc0cf748a0c4b2e3ead24657d6c53f93358abcf0487a8c95597d3d349abbb7c6"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


require(output.is_dir() and not output.is_symlink() and not any(output.iterdir()),
        "Expected an empty verified schema directory.")
require(archive.is_file() and not archive.is_symlink() and archive.stat().st_size == 171031
        and sha(archive.read_bytes()) == archive_sha, "Vendored schema archive checksum mismatch.")
expected = {}
for line in lock.read_text(encoding="utf-8").splitlines():
    match = re.fullmatch(r"([0-9a-f]{64})  ([a-z][a-z0-9-]*\.json)", line)
    require(match is not None and match[2] not in expected, "Invalid or duplicate schema lock row.")
    expected[match[2]] = match[1]
require(len(expected) == 9, "Incomplete strict schema lock.")

schemas = {}
with tarfile.open(archive, mode="r:gz") as pack:
    for member in pack.getmembers():
        require(member.isfile() and member.name in expected and member.name not in schemas
                and 0 < member.size <= 1024 * 1024, "Unexpected vendored schema archive member.")
        with pack.extractfile(member) as stream:
            data = stream.read(1024 * 1024 + 1)
        require(len(data) == member.size and sha(data) == expected[member.name],
                "Vendored schema checksum mismatch.")
        schemas[member.name] = data
require(schemas.keys() == expected.keys(), "Missing vendored strict schema.")
# Write only locked regular files; never extract tar paths or use a network fallback.
for name, data in schemas.items():
    with (output / name).open("xb") as stream:
        stream.write(data)
    require(sha((output / name).read_bytes()) == expected[name], "Verified schema copy mismatch.")
print("Pinned strict Kubernetes schemas verified offline.")
PY
