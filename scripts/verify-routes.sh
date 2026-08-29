#!/usr/bin/env bash
# Fails when the generated route block in docs/api/API_SPEC.md disagrees with the source.
#
# The spec's hand-written endpoint sections drifted from the implementation within
# days — it documented /auth/signup while the code served /auth/register. Correcting
# a 76-row table by hand only resets the clock; the drift returns. So the block is
# generated, and this script is what makes a stale block a failure instead of
# something a reader discovers by getting a 404.
#
# Usage:
#   scripts/verify-routes.sh          # check
#   scripts/verify-routes.sh --fix    # regenerate the block in place
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPEC="$REPO_ROOT/docs/api/API_SPEC.md"
BEGIN='<!-- BEGIN GENERATED ROUTES -->'
END='<!-- END GENERATED ROUTES -->'

RED=$'\033[31m'; GREEN=$'\033[32m'; RESET=$'\033[0m'

[[ -f "$SPEC" ]] || { printf '%s✗%s %s not found\n' "$RED" "$RESET" "$SPEC"; exit 1; }

generated="$(bash "$REPO_ROOT/scripts/list-routes.sh")" || {
    printf '%s✗%s a route is missing its authorization declaration (see above)\n' "$RED" "$RESET"
    exit 1
}

if [[ "${1:-}" == "--fix" ]]; then
    BEGIN="$BEGIN" END="$END" GENERATED="$generated" python3 - "$SPEC" <<'PY'
import os, sys
spec = sys.argv[1]
begin, end = os.environ["BEGIN"], os.environ["END"]
text = open(spec).read()
i, j = text.index(begin), text.index(end)
open(spec, "w").write(text[:i + len(begin)] + "\n" + os.environ["GENERATED"] + "\n" + text[j:])
print("regenerated")
PY
    printf '%s✓%s route block regenerated in %s\n' "$GREEN" "$RESET" "${SPEC#"$REPO_ROOT"/}"
    exit 0
fi

BEGIN="$BEGIN" END="$END" GENERATED="$generated" python3 - "$SPEC" <<'PY'
import os, sys, difflib
spec = sys.argv[1]
begin, end = os.environ["BEGIN"], os.environ["END"]
text = open(spec).read()

if begin not in text or end not in text:
    print(f"the generated-routes markers are missing from {spec}")
    sys.exit(1)

committed = text[text.index(begin) + len(begin): text.index(end)].strip()
generated = os.environ["GENERATED"].strip()


def normalise(block):
    """Compare the inventory, not its whitespace.

    This generator emits unpadded Markdown tables (`| GET | /path | perm |`) and Prettier pads them
    into aligned columns. Comparing raw text therefore made these two gates mutually exclusive: run
    `--fix` and `format:check` failed; run `pnpm format` and this check failed. Whichever ran last
    won, so `main` always had one of the two red and it looked like an unrelated oversight each time.

    The subject of this check is which routes exist and what each one requires. Column padding is
    Prettier's business, so it is normalised away here rather than fought over. A separator row is
    reduced to its cell count so `| --- |` and `| ------ |` are the same row.
    """
    rows = []
    for line in block.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("|"):
            cells = [cell.strip() for cell in stripped.strip("|").split("|")]
            # A separator row is all dashes/colons; keep only how many columns it declares.
            if cells and all(set(cell) <= set("-:") and cell for cell in cells):
                rows.append(f"<sep:{len(cells)}>")
            else:
                rows.append(" | ".join(cells))
        else:
            rows.append(" ".join(stripped.split()))
    return rows


committed_rows = normalise(committed)
generated_rows = normalise(generated)

if committed_rows == generated_rows:
    print("ok")
    sys.exit(0)

print("the committed route block is stale. Run scripts/verify-routes.sh --fix\n")
diff = difflib.unified_diff(
    committed_rows, generated_rows,
    fromfile="API_SPEC.md (committed)", tofile="source (generated)", lineterm="")
for line in list(diff)[:60]:
    print(line)
sys.exit(1)
PY
status=$?

if [[ "$status" -eq 0 ]]; then
    printf '%s✓%s route inventory in API_SPEC.md matches the source\n' "$GREEN" "$RESET"
else
    printf '%s✗%s route inventory is stale\n' "$RED" "$RESET"
fi
exit "$status"
