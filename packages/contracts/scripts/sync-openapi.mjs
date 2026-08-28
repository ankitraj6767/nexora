#!/usr/bin/env node
/**
 * Refreshes `openapi.json` from a running API, or checks that the committed copy still matches it.
 *
 * <h2>Why the document is committed</h2>
 * Type generation has to work without a running backend: `next build` needs these types, and so does
 * the CI job that only installs Node. Committing the document makes generation reproducible and
 * offline. The cost is that a committed copy can go stale, which is what `--check` is for.
 *
 * <h2>Why `--check` runs where the API runs</h2>
 * A stale document is exactly as dangerous as the hand-written types this package replaced: it
 * type-checks perfectly and describes a server that no longer exists. So the CI job that already has
 * the API booted re-fetches and fails if the committed copy differs, which turns "someone forgot to
 * run sync" from a silent runtime break into a red build with an obvious fix.
 *
 * Usage:
 *   node scripts/sync-openapi.mjs            # overwrite openapi.json from the running API
 *   node scripts/sync-openapi.mjs --check    # exit non-zero if it differs, write nothing
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DOCUMENT = join(HERE, '..', 'openapi.json');

const API_URL = process.env.NEXORA_API_URL ?? 'http://localhost:8080';
const DOCUMENT_PATH = process.env.NEXORA_OPENAPI_PATH ?? '/api/v1/openapi.json';
const checkOnly = process.argv.includes('--check');

/**
 * Serialises with sorted keys and a trailing newline.
 *
 * springdoc builds the document from a hash map, so key order is not stable between boots. Without
 * normalising, `--check` would fail on a reordering that means nothing and everyone would learn to
 * ignore it.
 */
function canonical(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(value[key])]),
    );
  }
  return value;
}

async function fetchDocument() {
  const url = `${API_URL}${DOCUMENT_PATH}`;
  let response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch (cause) {
    throw new Error(
      `Could not reach ${url}. The API must be running:\n` +
        '  scripts/dev-up.sh\n' +
        '  cd backend/api && mvn spring-boot:run',
      { cause },
    );
  }

  if (!response.ok) {
    // 403 has a specific and previously non-obvious cause, so it gets a specific message.
    const hint =
      response.status === 403
        ? '\nA 403 means the authorization interceptor is denying springdoc. Framework-owned handlers ' +
          'are exempted by declaring package in FrameworkOwnedHandlers.'
        : '';
    throw new Error(`${url} returned ${response.status}.${hint}`);
  }

  return response.json();
}

const fetched = canonical(await fetchDocument());

if (checkOnly) {
  if (!existsSync(DOCUMENT)) {
    console.error('openapi.json is missing. Run: pnpm --filter @nexora/contracts sync');
    process.exit(1);
  }

  const committed = readFileSync(DOCUMENT, 'utf8');
  if (committed !== fetched) {
    console.error(
      'The committed openapi.json no longer matches the running API.\n' +
        'The API changed and the generated client was not regenerated, which is how a client type\n' +
        'silently stops describing the server.\n\n' +
        'Fix:\n' +
        '  pnpm --filter @nexora/contracts sync\n' +
        '  pnpm --filter @nexora/contracts build\n' +
        '  # then commit openapi.json and src/generated/openapi.d.ts',
    );
    process.exit(1);
  }

  console.log('openapi.json matches the running API.');
} else {
  writeFileSync(DOCUMENT, fetched);
  const parsed = JSON.parse(fetched);
  console.log(
    `openapi.json written: ${Object.keys(parsed.paths ?? {}).length} paths, ` +
      `${Object.keys(parsed.components?.schemas ?? {}).length} schemas.`,
  );
}
