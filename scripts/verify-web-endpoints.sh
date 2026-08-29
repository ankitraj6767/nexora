#!/usr/bin/env bash
#
# Every API path the web app calls must exist on the server.
#
# This is the check that would have caught a whole class of "fake functionality": a button wired to an
# endpoint nobody implemented. It does not test behaviour — the browser suite does that — it tests
# existence, which is cheap, needs no accounts, and catches the mistake at its source.
#
# The comparison is against `packages/contracts/openapi.json`, which is the server's own document
# rather than a hand-kept list. So this cannot drift from the API independently: if the document is
# stale, `pnpm --filter @nexora/contracts check` fails first.
#
# Usage: bash scripts/verify-web-endpoints.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOC="$ROOT/packages/contracts/openapi.json"

if [ ! -f "$DOC" ]; then
  echo "error: $DOC is missing. Run: pnpm --filter @nexora/contracts sync" >&2
  exit 1
fi

python3 - "$ROOT" "$DOC" <<'PY'
import json
import os
import re
import sys

root, doc_path = sys.argv[1], sys.argv[2]

with open(doc_path, encoding="utf8") as handle:
    document = json.load(handle)

# A server route becomes a regex: /posts/{id} -> ^/posts/[^/]+$
def to_pattern(template):
    escaped = re.escape(template)
    escaped = re.sub(r"\\\{[^}]*\\\}", "[^/]+", escaped)
    return re.compile("^" + escaped + "$")

server = [(t, to_pattern(t)) for t in document.get("paths", {})]

# Client call sites. Template holes become a single segment, the same as the server side, so
# `/posts/${id}` and `/posts/{postId}` compare equal.
CALL = re.compile(r"['\"`](/api/v1/[^'\"`]*)['\"`]")
HOLE = re.compile(r"\$\{[^}]*\}")

found = {}
for base, _, files in os.walk(os.path.join(root, "apps", "web", "src")):
    for name in files:
        if not name.endswith((".ts", ".tsx")):
            continue
        full = os.path.join(base, name)
        with open(full, encoding="utf8") as handle:
            for lineno, line in enumerate(handle, 1):
                for raw in CALL.findall(line):
                    path = raw.split("?")[0]
                    normalised = HOLE.sub("{x}", path).rstrip("/")
                    if not normalised:
                        continue
                    found.setdefault(normalised, []).append(
                        "%s:%d" % (os.path.relpath(full, root), lineno)
                    )

missing = []
for path in sorted(found):
    probe = HOLE.sub("{x}", path)
    probe = re.sub(r"\{x\}", "PLACEHOLDER", probe)
    if not any(pattern.match(probe) for _, pattern in server):
        missing.append(path)

print("web call sites:      %d distinct paths" % len(found))
print("server routes:       %d" % len(server))

if missing:
    print()
    print("MISSING on the server (%d):" % len(missing))
    for path in missing:
        print("  %s" % path)
        for site in sorted(set(found[path]))[:4]:
            print("      %s" % site)
    print()
    print("A call to an endpoint that does not exist is a control that cannot work.")
    print("Either implement the endpoint or remove the UI that calls it.")
    sys.exit(1)

print("all web call sites resolve to a declared server route")
PY
