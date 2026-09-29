#!/usr/bin/env bash
# Fails when the product name is hardcoded in user-facing client code (brief §2).
#
# The rule: the string "Nexora" appears in exactly one place per client —
# packages/design-tokens/src/brand.ts for the web apps, apps/mobile/lib/src/theme/brand.dart for
# Flutter — and everything user-facing reads it from there (`brand.name`, `Brand.name`) or through a
# `{brand}` / `{productName}` placeholder in a message catalogue. A rename that needs a grep is a
# rename nobody finishes; the residue shows up in the least-visited screens.
#
# What is scanned
#   - message catalogues: apps/web/src/i18n/messages/*.json (every string value) and
#     apps/mobile/lib/src/l10n/app_*.arb (every message; `@key` metadata is not user-facing)
#   - source: apps/{web,admin,creator-studio}/src/**/*.{ts,tsx} and apps/mobile/lib/**/*.dart,
#     with comments stripped first — a comment is documentation, not UI
#
# What is not branding, and so is never flagged
#   - header names (`X-Nexora-Platform`, …): wire protocol, renaming them is an API change
#   - identifiers (`NexoraApp`, `@nexora/…`, `NEXORA_API_URL`, `nexora.limits…`): the match is
#     case-sensitive and whole-word, so none of these hit
#   - generated code (`l10n/generated/`, `.next/`, `node_modules/`)
#
# Allowlist
#   ALLOW below lists the files that are the single source; add to it only for a string that is
#   genuinely not user-facing and cannot be expressed otherwise, and say why next to the entry.
#
# Usage: scripts/check-branding.sh   (exit 0 clean, 1 with a file:line list of offenders)
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RED=$'\033[31m'; GREEN=$'\033[32m'; RESET=$'\033[0m'

command -v node >/dev/null 2>&1 || { printf '%s✗%s node is required\n' "$RED" "$RESET"; exit 1; }

REPO_ROOT="$REPO_ROOT" node - <<'JS'
const fs = require('fs');
const path = require('path');

const root = process.env.REPO_ROOT;

/** The single sources, relative to the repo root. */
const ALLOW = new Set([
  'packages/design-tokens/src/brand.ts',
  'apps/mobile/lib/src/theme/brand.dart',
]);

const SKIP_DIRS = new Set(['node_modules', '.next', 'generated', 'build', '.dart_tool', 'test-results']);

const BRAND = /\bNexora\b/g;
/** Header names are protocol, not branding. */
const HEADER = /X-Nexora-[A-Za-z-]+/g;

function walk(dir, accept, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, accept, out);
    } else if (accept(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Blanks comments (keeping newlines, so line numbers survive) in C-family source: TS, TSX, Dart.
 * String and template literals are tracked so `https://…` inside a string is not taken for a comment.
 * Regex literals are not tracked; none of the scanned code puts the product name in one.
 */
function stripComments(text) {
  let out = '';
  let i = 0;
  let state = 'code';
  let quote = '';
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && next === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        state = 'string';
        quote = c;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'string') {
      if (c === '\\') {
        out += c + (next ?? '');
        i += 2;
        continue;
      }
      if (c === quote) state = 'code';
      else if (c === '\n' && quote !== '`') state = 'code';
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      }
      i += 1;
      continue;
    }
    // block
    if (c === '*' && next === '/') {
      state = 'code';
      i += 2;
      continue;
    }
    if (c === '\n') out += c;
    i += 1;
  }
  return out;
}

const offenders = [];

function report(file, lineNo, line) {
  offenders.push(`${path.relative(root, file)}:${lineNo}: ${line.trim().slice(0, 160)}`);
}

function scanLines(file, text) {
  text.split('\n').forEach((line, index) => {
    const cleaned = line.replace(HEADER, '');
    if (BRAND.test(cleaned)) report(file, index + 1, line);
    BRAND.lastIndex = 0;
  });
}

/** Every string leaf of a JSON catalogue, with the line it is on for the report. */
function scanCatalogue(file, skipMetadata) {
  const text = fs.readFileSync(file, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    offenders.push(`${path.relative(root, file)}: not valid JSON (${error.message})`);
    return;
  }
  const lines = text.split('\n');
  const visit = (node, key) => {
    if (typeof node === 'string') {
      if (BRAND.test(node.replace(HEADER, ''))) {
        const needle = JSON.stringify(node).slice(1, 40);
        const at = lines.findIndex((line) => line.includes(`"${key}"`) && line.includes(needle));
        report(file, at + 1, at >= 0 ? lines[at] : `${key}: ${node}`);
      }
      BRAND.lastIndex = 0;
      return;
    }
    if (node && typeof node === 'object') {
      for (const [child, value] of Object.entries(node)) {
        if (skipMetadata && child.startsWith('@')) continue;
        visit(value, child);
      }
    }
  };
  visit(parsed, '');
}

// Catalogues.
for (const file of walk(path.join(root, 'apps/web/src/i18n/messages'), (n) => n.endsWith('.json'))) {
  scanCatalogue(file, false);
}
for (const file of walk(path.join(root, 'apps/mobile/lib/src/l10n'), (n) => /^app_.*\.arb$/.test(n))) {
  scanCatalogue(file, true);
}

// Source.
const sources = [
  ...['apps/web/src', 'apps/admin/src', 'apps/creator-studio/src'].flatMap((dir) =>
    walk(path.join(root, dir), (n) => /\.(ts|tsx)$/.test(n) && !n.endsWith('.d.ts')),
  ),
  ...walk(path.join(root, 'apps/mobile/lib'), (n) => n.endsWith('.dart') && !n.endsWith('.g.dart')),
];
for (const file of sources) {
  if (ALLOW.has(path.relative(root, file))) continue;
  scanLines(file, stripComments(fs.readFileSync(file, 'utf8')));
}

if (offenders.length > 0) {
  console.log(offenders.join('\n'));
  console.log(
    `\n${offenders.length} hardcoded product name(s). Use brand.name (web: @nexora/design-tokens; ` +
      'mobile: Brand.name) or a {brand} / {productName} placeholder in the catalogue.',
  );
  process.exit(1);
}
JS
status=$?
if [[ $status -ne 0 ]]; then
  printf '%s✗%s user-facing strings hardcode the product name (see above)\n' "$RED" "$RESET"
  exit 1
fi
printf '%s✓%s no hardcoded product name in user-facing client strings\n' "$GREEN" "$RESET"
