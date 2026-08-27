#!/usr/bin/env bash
# Prints the API's real route inventory, parsed from the controllers.
#
# Why this exists: docs/api/API_SPEC.md describes the target contract, and its
# paths drifted from the implementation almost immediately — the spec said
# /auth/signup while the code served /auth/register, and a client written from
# the document would have 404'd on most of the auth flow. A hand-maintained list
# of 70+ routes drifts again the week after it is corrected.
#
# So the inventory is generated. `scripts/verify-routes.sh` compares this output
# against the block committed in API_SPEC.md and fails when they differ, which
# turns doc drift into a check rather than a discovery.
#
# Source of truth is the source code, and the count is cross-checkable: the
# application logs "Authorization coverage verified: N endpoint(s) declared" at
# startup, and N must equal the TOTAL printed here.
#
# Usage:
#   scripts/list-routes.sh            # markdown table
#   scripts/list-routes.sh --plain    # "VERB path perm" lines, for diffing
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$REPO_ROOT/backend/api/src/main/java/com/nexora"
FORMAT="${1:---markdown}"

[[ -d "$SRC" ]] || { echo "cannot find controllers under $SRC" >&2; exit 1; }

FORMAT="$FORMAT" python3 - "$SRC" <<'PY'
import os, re, sys, collections

src = sys.argv[1]
fmt = os.environ.get("FORMAT", "--markdown")

MAPPING = re.compile(
    r'@(Get|Post|Put|Patch|Delete)Mapping'
    r'(?:\(\s*(?:value\s*=\s*)?"([^"]*)"[^)]*\))?')
PERM = re.compile(r'@RequiresPermission\(\s*(?:value\s*=\s*)?Permission\.([A-Z0-9_]+)')
ANON = re.compile(r'@PermitAnonymous')
CONST = re.compile(r'public\s+static\s+final\s+String\s+([A-Z0-9_]+)\s*=\s*"([^"]+)"')

# Resolve Permission.FOO -> "users:follow:write:own" so the table shows the wire
# value a reviewer can grep for in RBAC_MATRIX.md, not a Java identifier.
perm_values = {}
perm_file = os.path.join(
    src, "..", "..", "..", "..", "..", "..",
    "platform/src/main/java/com/nexora/platform/security/Permission.java")
perm_file = os.path.normpath(perm_file)
if os.path.exists(perm_file):
    for name, value in CONST.findall(open(perm_file).read()):
        perm_values[name] = value

rows = []
for dirpath, _, files in os.walk(src):
    for fn in files:
        if not fn.endswith("Controller.java"):
            continue
        path = os.path.join(dirpath, fn)
        text = open(path).read()

        base = ""
        m = re.search(r'@RequestMapping\("([^"]+)"\)', text)
        if m:
            base = m.group(1)

        module = os.path.relpath(dirpath, src).split(os.sep)[0]

        for m in MAPPING.finditer(text):
            verb = m.group(1).upper()
            route = base + (m.group(2) or "")

            # The guard annotation sits between the mapping and the method
            # signature. Bound the window at the method body so a following
            # handler's annotation is never attributed to this one.
            window = text[m.end(): m.end() + 900]
            cut = window.find("{")
            if cut != -1:
                window = window[:cut]

            pm = PERM.search(window)
            if pm:
                guard = perm_values.get(pm.group(1), pm.group(1).lower())
            elif ANON.search(window):
                guard = "anonymous"
            else:
                guard = "UNDECLARED"

            rows.append((module, verb, route, guard))

rows.sort(key=lambda r: (r[0], r[2], r[1]))

undeclared = [r for r in rows if r[3] == "UNDECLARED"]

if fmt == "--plain":
    for _, verb, route, guard in rows:
        print(f"{verb} {route} {guard}")
    print(f"TOTAL {len(rows)}")
else:
    print("| Method | Path | Permission |")
    print("| --- | --- | --- |")
    current = None
    for module, verb, route, guard in rows:
        if module != current:
            print(f"| | **`{module}`** | |")
            current = module
        shown = "_anonymous_" if guard == "anonymous" else f"`{guard}`"
        print(f"| {verb} | `{route}` | {shown} |")
    print()
    print(f"**{len(rows)} routes.** Regenerate with `scripts/list-routes.sh`.")

if undeclared:
    print(f"\nUNDECLARED GUARD on {len(undeclared)} route(s):", file=sys.stderr)
    for module, verb, route, _ in undeclared:
        print(f"  {verb} {route}  ({module})", file=sys.stderr)
    sys.exit(1)
PY
