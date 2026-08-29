#!/usr/bin/env bash
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
for i in 1 2 3; do
  pnpm exec prettier --write TODO.md >/dev/null 2>&1
  if pnpm exec prettier --check TODO.md >/dev/null 2>&1; then
    echo "TODO.md converged after pass $i"
    break
  fi
  echo "pass $i: still unformatted"
done
echo "--- whole repo ---"
pnpm exec prettier --check "**/*.{ts,tsx,js,jsx,json,md,yml,yaml,css}" 2>&1 | tail -10
